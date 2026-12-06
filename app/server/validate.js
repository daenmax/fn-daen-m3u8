'use strict';

/**
 * 输入校验。
 *
 * 前端只做即时提示；这里是权威校验，因为接口可以被直接调用。
 */

const {
  LIMITS,
  MAX_URLS_PER_SUBMISSION,
  MAX_URL_LENGTH,
  MAX_NAME_LENGTH,
  MAX_FOLDER_LENGTH,
  TASK_ID_RE,
  GROUP_ID_RE,
} = require('./config');
const { resolveAllowedDir } = require('./dirs');

const FORBIDDEN_NAME_CHARS = /[/\\"$`*?:<>|]/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function ok(value) {
  return { ok: true, errors: [], value };
}

function fail(errors, value) {
  return { ok: false, errors, value };
}

function validateUrl(input) {
  const url = String(input || '').trim();
  if (!url) return '地址不能为空';
  if (url.length > MAX_URL_LENGTH) return `地址过长（最多 ${MAX_URL_LENGTH} 字符）`;
  if (!/^https?:\/\//i.test(url)) return '只支持 http:// 或 https:// 地址';
  if (/[\s"'\\`$]/.test(url)) return '地址不能包含空格、引号、反斜杠、反引号或 $';
  if (CONTROL_CHARS.test(url)) return '地址包含不可见控制字符';
  try {
    // 用 URL 解析器做一次结构校验；不要求能访问
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '只支持 http/https';
  } catch (err) {
    return '地址格式不正确';
  }
  return '';
}

function validateName(input) {
  const name = String(input || '').trim();
  if (!name) return '';
  if (name.length > MAX_NAME_LENGTH) return `保存名过长（最多 ${MAX_NAME_LENGTH} 字符）`;
  if (name === '.' || name === '..' || name.includes('..')) return '保存名不能包含 ..';
  if (FORBIDDEN_NAME_CHARS.test(name)) return '保存名包含非法字符（/ \\ " $ ` * ? : < > |）';
  if (CONTROL_CHARS.test(name)) return '保存名包含不可见控制字符';
  return '';
}

function validateFolder(input) {
  const folder = String(input || '').trim();
  if (!folder) return '';
  if (folder.length > MAX_FOLDER_LENGTH) return `文件夹名过长（最多 ${MAX_FOLDER_LENGTH} 字符）`;
  if (folder === '.' || folder === '..' || folder.includes('..')) return '文件夹名不能包含 ..';
  if (FORBIDDEN_NAME_CHARS.test(folder)) return '文件夹名包含非法字符（/ \\ " $ ` * ? : < > |）';
  if (CONTROL_CHARS.test(folder)) return '文件夹名包含不可见控制字符';
  return '';
}

function validateThreads(value) {
  const threads = Number(value);
  if (!Number.isInteger(threads)
    || threads < LIMITS.threads.min
    || threads > LIMITS.threads.max) {
    return `线程数必须是 ${LIMITS.threads.min}–${LIMITS.threads.max} 的整数`;
  }
  return '';
}

function validateSettings(input, existing, dirs) {
  const errors = [];
  const source = input && typeof input === 'object' ? input : {};
  const value = { ...existing };

  const defaultThreads = Number(source.defaultThreads !== undefined
    ? source.defaultThreads
    : existing.defaultThreads);
  if (!Number.isInteger(defaultThreads)
    || defaultThreads < LIMITS.threads.min
    || defaultThreads > LIMITS.threads.max) {
    errors.push({
      field: 'defaultThreads',
      message: `默认线程数必须是 ${LIMITS.threads.min}–${LIMITS.threads.max} 的整数`,
    });
  }
  value.defaultThreads = defaultThreads;

  const maxConcurrent = Number(source.maxConcurrent !== undefined
    ? source.maxConcurrent
    : existing.maxConcurrent);
  if (!Number.isInteger(maxConcurrent)
    || maxConcurrent < LIMITS.concurrent.min
    || maxConcurrent > LIMITS.concurrent.max) {
    errors.push({
      field: 'maxConcurrent',
      message: `同时下载数必须是 ${LIMITS.concurrent.min}–${LIMITS.concurrent.max} 的整数`,
    });
  }
  value.maxConcurrent = maxConcurrent;

  const refreshSeconds = Number(source.refreshSeconds !== undefined
    ? source.refreshSeconds
    : existing.refreshSeconds);
  if (!Number.isInteger(refreshSeconds)
    || refreshSeconds < LIMITS.refresh.min
    || refreshSeconds > LIMITS.refresh.max) {
    errors.push({
      field: 'refreshSeconds',
      message: `刷新间隔必须是 ${LIMITS.refresh.min}–${LIMITS.refresh.max} 秒`,
    });
  }
  value.refreshSeconds = refreshSeconds;

  const defaultDir = String(source.defaultDir !== undefined
    ? source.defaultDir
    : existing.defaultDir).trim();
  if (defaultDir && !dirs.includes(defaultDir)) {
    errors.push({ field: 'defaultDir', message: '默认下载目录不在授权范围内' });
  }
  value.defaultDir = defaultDir && dirs.includes(defaultDir) ? defaultDir : '';

  value.schemaVersion = 1;

  return {
    ok: errors.length === 0,
    errors,
    value,
  };
}

function validateCreateBody(body, settings) {
  const errors = [];
  const source = body && typeof body === 'object' ? body : {};

  const urls = Array.isArray(source.urls) ? source.urls : [];
  if (urls.length === 0) {
    errors.push({ field: 'urls', message: '请至少输入一个 m3u8 地址' });
  }
  if (urls.length > MAX_URLS_PER_SUBMISSION) {
    errors.push({
      field: 'urls',
      message: `一次最多提交 ${MAX_URLS_PER_SUBMISSION} 个地址`,
    });
  }

  const items = [];
  urls.forEach((item, index) => {
    const entry = item && typeof item === 'object' ? item : {};
    const url = String(entry.url || '').trim();
    const name = String(entry.name || '').trim();

    const urlError = validateUrl(url);
    if (urlError) errors.push({ field: `urls[${index}].url`, message: `第 ${index + 1} 行：${urlError}` });

    const nameError = validateName(name);
    if (nameError) errors.push({ field: `urls[${index}].name`, message: `第 ${index + 1} 行：${nameError}` });

    items.push({ url, name });
  });

  const threads = Number(source.threads !== undefined ? source.threads : settings.defaultThreads);
  const threadsError = validateThreads(threads);
  if (threadsError) errors.push({ field: 'threads', message: threadsError });

  const folder = String(source.folder || '').trim();
  const folderError = validateFolder(folder);
  if (folderError) errors.push({ field: 'folder', message: folderError });

  let dir = '';
  try {
    dir = resolveAllowedDir(source.dir, settings);
  } catch (err) {
    errors.push({ field: 'dir', message: err.message });
  }

  return {
    ok: errors.length === 0,
    errors,
    value: {
      items,
      threads: Number.isInteger(threads) ? threads : settings.defaultThreads,
      folder,
      dir,
    },
  };
}

function validateTaskId(id) {
  return TASK_ID_RE.test(String(id || ''));
}

function validateGroupId(id) {
  return GROUP_ID_RE.test(String(id || ''));
}

module.exports = {
  validateUrl,
  validateName,
  validateFolder,
  validateThreads,
  validateSettings,
  validateCreateBody,
  validateTaskId,
  validateGroupId,
};
