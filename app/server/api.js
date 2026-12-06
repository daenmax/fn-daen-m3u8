'use strict';

/**
 * HTTP API。
 *
 * 统一响应：
 *   { ok: true, data }
 *   { ok: false, error: { code, message, field? } }
 */

const {
  MAX_BODY_BYTES,
  DEFAULT_LOG_LINES,
  MAX_LOG_LINES,
  STATUS,
} = require('./config');
const n18 = require('./n18');
const dirs = require('./dirs');
const {
  validateCreateBody,
  validateSettings,
  validateTaskId,
  validateGroupId,
} = require('./validate');

class ApiError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendData(res, data, status = 200) {
  sendJson(res, status, { ok: true, data });
}

function sendText(res, text, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function getUser(req) {
  const raw = req.headers['x-trim-username'];
  if (!raw) return 'local';
  return String(raw).replace(/[\r\n\t]/g, ' ').slice(0, 64) || 'local';
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.includes('application/json')) {
      reject(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求必须是 application/json'));
      return;
    }

    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new ApiError(400, 'BAD_JSON', 'JSON 格式不正确'));
      }
    });

    req.on('error', reject);
  });
}

function firstFieldError(errors) {
  return errors.length > 0 ? errors[0].field : undefined;
}

function joinErrors(errors) {
  return errors.map((item) => item.message).join('；');
}

async function handleApi(req, res, pathname, searchParams, ctx) {
  if (!pathname.startsWith('/api/')) return false;

  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site') {
    throw new ApiError(403, 'FORBIDDEN', '不允许跨站请求');
  }

  const parts = pathname.split('/').filter(Boolean); // api / tasks / id / action
  const method = req.method;
  const user = getUser(req);
  const manager = ctx.taskManager;

  // ---- 系统信息 ----
  if (parts[1] === 'system' && parts[2] === 'info') {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 GET');
    sendData(res, {
      version: ctx.version,
      node: process.version,
      arch: process.arch,
      binary: n18.binaryInfo(),
      ffmpeg: n18.ffmpegInfo(),
    });
    return true;
  }

  // ---- 目录 ----
  if (parts[1] === 'dirs' && !parts[2]) {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 GET');
    sendData(res, {
      ...dirs.getDirsPayload(ctx.settings),
      settings: ctx.settings,
    });
    return true;
  }

  // ---- 设置 ----
  if (parts[1] === 'settings' && !parts[2]) {
    if (method === 'GET') {
      sendData(res, ctx.settings);
      return true;
    }

    if (method === 'PUT') {
      const body = await readJson(req);
      const result = validateSettings(body.settings || body, ctx.settings, dirs.getAllowedDirs());
      if (!result.ok) {
        throw new ApiError(400, 'VALIDATION', joinErrors(result.errors), firstFieldError(result.errors));
      }

      ctx.saveSettings(result.value);
      ctx.settings = result.value;
      manager.updateSettings(result.value);
      ctx.logger.info(`用户 ${user} 保存了设置`);
      sendData(res, result.value);
      return true;
    }

    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '不支持的方法');
  }

  // ---- 任务组 ----
  if (parts[1] === 'groups' && parts[2]) {
    if (method !== 'DELETE') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 DELETE');
    if (!validateGroupId(parts[2])) throw new ApiError(400, 'VALIDATION', '任务组 ID 不合法');
    const removed = await manager.deleteGroup(parts[2]);
    ctx.logger.info(`用户 ${user} 删除任务组 ${parts[2]}，共 ${removed} 个任务`);
    sendData(res, { removed });
    return true;
  }

  // ---- 任务 ----
  if (parts[1] === 'tasks') {
    // 固定动作要放在 id 解析之前
    if (parts[2] === 'clear-finished') {
      if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      const removed = manager.clearFinished();
      ctx.logger.info(`用户 ${user} 清空已结束任务，共 ${removed} 个`);
      sendData(res, { removed });
      return true;
    }

    if (parts[2] === 'clear-all') {
      if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      const removed = await manager.clearAll();
      ctx.logger.info(`用户 ${user} 清空全部任务，共 ${removed} 个`);
      sendData(res, { removed });
      return true;
    }

    if (!parts[2]) {
      if (method === 'GET') {
        sendData(res, {
          tasks: manager.getPublicTasks(),
          summary: manager.getSummary(),
        });
        return true;
      }

      if (method === 'POST') {
        const body = await readJson(req);
        const result = validateCreateBody(body, ctx.settings);
        if (!result.ok) {
          throw new ApiError(400, 'VALIDATION', joinErrors(result.errors), firstFieldError(result.errors));
        }

        let created;
        try {
          created = manager.createTasks(result.value, user);
        } catch (err) {
          throw new ApiError(400, 'CREATE_FAILED', err.message);
        }
        sendData(res, created);
        return true;
      }

      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '不支持的方法');
    }

    const id = parts[2];
    const action = parts[3] || '';

    if (!validateTaskId(id)) throw new ApiError(400, 'VALIDATION', '任务 ID 不合法');

    if (action === 'stop') {
      if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      const task = await manager.stopTask(id, '用户停止');
      ctx.logger.info(`用户 ${user} 停止任务 ${id}`);
      sendData(res, task);
      return true;
    }

    if (action === 'retry') {
      if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 POST');
      const original = manager.getTask(id);
      if (!original) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
      if (![STATUS.FAILED, STATUS.STOPPED, STATUS.INTERRUPTED].includes(original.status)) {
        throw new ApiError(400, 'INVALID_STATE', '只有失败 / 已停止 / 已中断的任务可以重试');
      }
      const task = manager.retryTask(id, user);
      sendData(res, task);
      return true;
    }

    if (action === 'log') {
      if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '只支持 GET');
      if (!manager.getTask(id)) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
      const requested = Number(searchParams.get('lines') || DEFAULT_LOG_LINES);
      const lines = Number.isFinite(requested)
        ? Math.min(Math.max(Math.trunc(requested), 1), MAX_LOG_LINES)
        : DEFAULT_LOG_LINES;
      sendText(res, manager.readTaskLog(id, lines));
      return true;
    }

    if (!action && method === 'DELETE') {
      const removed = await manager.deleteTask(id);
      if (!removed) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
      ctx.logger.info(`用户 ${user} 删除任务 ${id}`);
      sendData(res, { removed: 1 });
      return true;
    }

    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }

  throw new ApiError(404, 'NOT_FOUND', '接口不存在');
}

module.exports = {
  ApiError,
  handleApi,
  sendJson,
};
