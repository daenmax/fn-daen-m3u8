'use strict';

/**
 * 应用日志（不是单个下载任务的日志）。
 *
 * 任务日志由 task-manager 写到 TRIM_PKGVAR/tasks/<id>/log.txt，
 * 这里只记录服务生命周期、队列、用户操作等应用级信息。
 */

const fs = require('fs');
const path = require('path');
const {
  LOG_DIR,
  LOG_MAX_BYTES,
  LOG_BACKUP_COUNT,
} = require('./config');

function ensureLogDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
}

/** 本地时间，便于在 NAS 上对照 */
function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function toSingleLine(message) {
  return String(message).replace(/\r?\n/g, ' | ');
}

function rotateIfNeeded(file) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (size < LOG_MAX_BYTES) return;

  for (let i = LOG_BACKUP_COUNT; i >= 1; i -= 1) {
    const from = i === 1 ? file : `${file}.${i - 1}`;
    const to = `${file}.${i}`;
    try {
      if (i === LOG_BACKUP_COUNT) fs.rmSync(to, { force: true });
      fs.renameSync(from, to);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
}

function writeLine(name, level, message) {
  ensureLogDir();
  const file = path.join(LOG_DIR, `${name}.log`);
  rotateIfNeeded(file);
  const line = `[${timestamp()}] [${level}] ${toSingleLine(message)}\n`;
  fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
}

function createLogger(name) {
  return {
    info: (msg) => writeLine(name, 'INFO', msg),
    warn: (msg) => writeLine(name, 'WARN', msg),
    error: (msg) => writeLine(name, 'ERROR', msg),
  };
}

function readTail(name, lines) {
  const file = path.join(LOG_DIR, `${name}.log`);
  try {
    const content = fs.readFileSync(file, 'utf8');
    const all = content.split(/\r?\n/).filter((line) => line !== '');
    return all.slice(-Math.max(1, lines)).join('\n');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

module.exports = {
  createLogger,
  readTail,
  timestamp,
};
