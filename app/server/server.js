'use strict';

/**
 * 应用入口。
 *
 * - 启动 HTTP 服务（fnOS 上是 Unix Socket，本地开发是 TCP 端口）；
 * - 托管前端静态文件；
 * - 处理 /api/*；
 * - 初始化任务管理器，进程退出时优雅停止下载。
 */

const fs = require('fs');
const http = require('http');
const path = require('path');

const {
  APP_VERSION,
  GATEWAY_PREFIX,
  PUBLIC_DIR,
  SOCKET_PATH,
  PORT,
  DATA_DIR,
} = require('./config');
const store = require('./store');
const { createLogger } = require('./logger');
const { TaskManager } = require('./task-manager');
const { handleApi, ApiError, sendJson } = require('./api');
const n18 = require('./n18');

const appLogger = createLogger('app');

// 设置与任务管理器
const settings = store.loadSettings();
const taskManager = new TaskManager({ settings, logger: appLogger });
taskManager.init();

const ctx = {
  version: APP_VERSION,
  settings,
  saveSettings: store.saveSettings,
  taskManager,
  logger: appLogger,
};

// ---------------------------------------------------------------------------
// 静态文件
// ---------------------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "connect-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let relative = pathname;
  if (relative === '/' || relative === '') relative = '/index.html';
  if (relative.endsWith('/')) relative += 'index.html';

  const root = path.resolve(PUBLIC_DIR);
  let file = path.resolve(root, `.${relative}`);

  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  let stat = null;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    stat = null;
  }

  if (stat && stat.isDirectory()) {
    file = path.join(file, 'index.html');
    try {
      stat = fs.statSync(file);
    } catch (err) {
      stat = null;
    }
  }

  if (!stat) {
    if (path.extname(relative)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    file = path.join(root, 'index.html');
    try {
      stat = fs.statSync(file);
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
  }

  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------------------
// HTTP 服务
// ---------------------------------------------------------------------------

async function onRequest(req, res) {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value);
  }

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (pathname === GATEWAY_PREFIX) {
    res.writeHead(302, { Location: `${GATEWAY_PREFIX}/` });
    res.end();
    return;
  }
  if (pathname.startsWith(`${GATEWAY_PREFIX}/`)) {
    pathname = pathname.slice(GATEWAY_PREFIX.length);
  }

  if (pathname.startsWith('/api/')) {
    try {
      const handled = await handleApi(req, res, pathname, url.searchParams, ctx);
      if (!handled) {
        sendJson(res, 404, {
          ok: false,
          error: { code: 'NOT_FOUND', message: '接口不存在' },
        });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        sendJson(res, err.status, {
          ok: false,
          error: { code: err.code, message: err.message, field: err.field },
        });
        return;
      }

      appLogger.error(`API 异常：${err.stack || err.message}`);
      sendJson(res, 500, {
        ok: false,
        error: { code: 'INTERNAL', message: '服务器内部错误' },
      });
    }
    return;
  }

  serveStatic(req, res, pathname);
}

const server = http.createServer((req, res) => {
  onRequest(req, res).catch((err) => {
    appLogger.error(`请求处理异常：${err.stack || err.message}`);
    if (!res.headersSent) {
      sendJson(res, 500, {
        ok: false,
        error: { code: 'INTERNAL', message: '服务器内部错误' },
      });
    } else {
      res.end();
    }
  });
});

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  appLogger.info(`收到 ${signal}，准备退出`);

  try {
    await taskManager.shutdown();
  } catch (err) {
    appLogger.error(`停止下载任务时出错：${err.stack || err.message}`);
  }

  server.close(() => {
    appLogger.info('HTTP 服务已关闭');
    process.exit(0);
  });

  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

process.on('unhandledRejection', (reason) => {
  appLogger.error(`未处理的 Promise 拒绝：${reason && reason.stack ? reason.stack : reason}`);
});

process.on('uncaughtException', (err) => {
  appLogger.error(`未捕获异常：${err.stack || err.message}`);
  void shutdown('uncaughtException');
});

server.on('error', (err) => {
  appLogger.error(`HTTP 服务错误：${err.stack || err.message}`);
  process.exitCode = 1;
});

function boot() {
  const binary = n18.binaryInfo();
  const ffmpeg = n18.ffmpegInfo();

  appLogger.info(
    `服务启动 v${APP_VERSION}，Node ${process.version}，架构 ${process.arch}，数据目录 ${DATA_DIR}`,
  );
  appLogger.info(
    `下载器：${binary.supported ? binary.path : '当前架构不支持'}`
    + `（${binary.exists ? '存在' : '缺失'}）；`
    + `ffmpeg：${ffmpeg.found ? ffmpeg.version : '未检测到'}`,
  );

  if (SOCKET_PATH) {
    try {
      fs.rmSync(SOCKET_PATH, { force: true });
    } catch (err) {
      appLogger.warn(`清理旧 Socket 失败：${err.message}`);
    }

    server.listen(SOCKET_PATH, () => {
      appLogger.info(`监听 Unix Socket：${SOCKET_PATH}，网关前缀 ${GATEWAY_PREFIX}`);
    });
  } else {
    server.listen(PORT, '0.0.0.0', () => {
      appLogger.info(`本地监听：http://127.0.0.1:${PORT}${GATEWAY_PREFIX}/`);
    });
  }
}

boot();
