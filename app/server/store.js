'use strict';

/**
 * JSON 持久化。
 *
 * - 设置：TRIM_PKGVAR/settings.json
 * - 任务：TRIM_PKGVAR/tasks/<id>/task.json
 * - 写入采用“临时文件 + rename”，避免断电/崩溃留下半个 JSON。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  DATA_DIR,
  TASKS_DIR,
  SETTINGS_FILE,
  DEFAULT_SETTINGS,
  LIMITS,
  STATUS,
} = require('./config');
const { createLogger } = require('./logger');

const appLogger = createLogger('app');
const STATUS_VALUES = new Set(Object.values(STATUS));

function ensureDataDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  fs.mkdirSync(TASKS_DIR, { recursive: true, mode: 0o700 });
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isInteger(number)) return fallback;
  return Math.min(Math.max(number, min), max);
}

/** 防止用户手改 settings.json 写出 0 并发、300 线程之类的危险值 */
function sanitizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    schemaVersion: 1,
    defaultThreads: clampInt(
      source.defaultThreads,
      LIMITS.threads.min,
      LIMITS.threads.max,
      DEFAULT_SETTINGS.defaultThreads,
    ),
    maxConcurrent: clampInt(
      source.maxConcurrent,
      LIMITS.concurrent.min,
      LIMITS.concurrent.max,
      DEFAULT_SETTINGS.maxConcurrent,
    ),
    refreshSeconds: clampInt(
      source.refreshSeconds,
      LIMITS.refresh.min,
      LIMITS.refresh.max,
      DEFAULT_SETTINGS.refreshSeconds,
    ),
    defaultDir: typeof source.defaultDir === 'string' ? source.defaultDir : '',
  };
}

function loadSettings() {
  try {
    const text = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(text);
    return sanitizeSettings(parsed);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { ...DEFAULT_SETTINGS };
    }

    const backup = `${SETTINGS_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(SETTINGS_FILE, backup);
    } catch (renameErr) {
      appLogger.error(`设置文件损坏且备份失败：${renameErr.message}`);
    }
    appLogger.error(`设置文件解析失败，已备份为 ${backup}：${err.message}`);
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings) {
  atomicWrite(SETTINGS_FILE, settings);
}

// ---------------------------------------------------------------------------
// 任务
// ---------------------------------------------------------------------------

function taskDir(id) {
  return path.join(TASKS_DIR, id);
}

function taskFile(id) {
  return path.join(taskDir(id), 'task.json');
}

function taskLogFile(id) {
  return path.join(taskDir(id), 'log.txt');
}

function taskTmpDir(id) {
  return path.join(taskDir(id), 'tmp');
}

/** 只把这些字段写盘；child/logStream 等运行期对象不能序列化 */
function plainTask(task) {
  return {
    id: task.id,
    gid: task.gid,
    seq: task.seq,
    url: task.url,
    name: task.name,
    threads: task.threads,
    dir: task.dir,
    folder: task.folder,
    outDir: task.outDir,
    status: task.status,
    createdAt: task.createdAt,
    startedAt: task.startedAt || null,
    finishedAt: task.finishedAt || null,
    exitCode: typeof task.exitCode === 'number' ? task.exitCode : null,
    pid: task.pid || null,
    progress: task.progress || { pct: 0, seg: '', totalSeg: '' },
    files: Array.isArray(task.files) ? task.files : [],
    error: task.error || '',
    retryOf: task.retryOf || '',
  };
}

function saveTask(task) {
  atomicWrite(taskFile(task.id), plainTask(task));
}

function normalizeTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!raw.id || !raw.gid || !raw.url) return null;

  const progress = raw.progress && typeof raw.progress === 'object'
    ? {
      pct: Math.min(100, Math.max(0, Number(raw.progress.pct) || 0)),
      seg: raw.progress.seg || '',
      totalSeg: raw.progress.totalSeg || '',
    }
    : { pct: 0, seg: '', totalSeg: '' };

  return {
    ...raw,
    name: typeof raw.name === 'string' ? raw.name : '',
    threads: clampInt(raw.threads, LIMITS.threads.min, LIMITS.threads.max, DEFAULT_SETTINGS.defaultThreads),
    dir: typeof raw.dir === 'string' ? raw.dir : '',
    folder: typeof raw.folder === 'string' ? raw.folder : '',
    outDir: typeof raw.outDir === 'string' ? raw.outDir : '',
    // tmpDir 不写盘，按任务 id 推导，避免迁移/重装后路径过期
    tmpDir: taskTmpDir(raw.id),
    status: STATUS_VALUES.has(raw.status) ? raw.status : STATUS.INTERRUPTED,
    createdAt: raw.createdAt || new Date().toISOString(),
    startedAt: raw.startedAt || null,
    finishedAt: raw.finishedAt || null,
    exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
    pid: raw.pid || null,
    progress,
    totalSegments: Number(progress.totalSeg) || 0,
    files: Array.isArray(raw.files) ? raw.files.filter((f) => typeof f === 'string') : [],
    error: typeof raw.error === 'string' ? raw.error : '',
    retryOf: typeof raw.retryOf === 'string' ? raw.retryOf : '',
  };
}

function loadTask(id) {
  try {
    const text = fs.readFileSync(taskFile(id), 'utf8');
    return normalizeTask(JSON.parse(text));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const file = taskFile(id);
      const backup = `${file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(file, backup);
      } catch (renameErr) {
        appLogger.error(`任务文件损坏且备份失败：${renameErr.message}`);
      }
      appLogger.error(`任务 ${id} 解析失败，已备份为 ${backup}：${err.message}`);
    }
    return null;
  }
}

function listTaskIds() {
  let entries;
  try {
    entries = fs.readdirSync(TASKS_DIR, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(taskFile(name)));
}

function removeTaskDir(id) {
  fs.rmSync(taskDir(id), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// ID 生成
// ---------------------------------------------------------------------------

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
    + `_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** 生成 t_YYYYMMDD_HHMMSS_xxxx / g_...，并避开已有 id */
function newId(prefix, existing) {
  for (let i = 0; i < 20; i += 1) {
    const id = `${prefix}_${stamp()}_${crypto.randomBytes(2).toString('hex')}`;
    if (!existing || !existing.has(id)) return id;
  }
  // 极端情况下加长随机位
  return `${prefix}_${stamp()}_${crypto.randomBytes(6).toString('hex')}`;
}

module.exports = {
  ensureDataDirs,
  loadSettings,
  saveSettings,
  taskDir,
  taskFile,
  taskLogFile,
  taskTmpDir,
  plainTask,
  saveTask,
  loadTask,
  listTaskIds,
  removeTaskDir,
  newId,
};
