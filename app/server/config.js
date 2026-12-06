'use strict';

/**
 * 全局常量与运行期路径。
 *
 * 设计原则：
 * - 路径、默认值、范围、状态值集中在这一个文件，避免各处写魔法数字；
 * - fnOS 安装路径通过环境变量注入，其他模块不关心具体盘符/卷名。
 */

const path = require('path');

const APP_NAME = 'fn-daen-m3u8';

// 统一网关前缀。cmd/main 启动时也会传入同样的值。
const GATEWAY_PREFIX = process.env.GATEWAY_PREFIX || `/app/${APP_NAME}`;

// cmd/main 从 manifest 读取版本号后通过环境变量传入
const APP_VERSION = process.env.APP_VERSION || '1.0.0';

const SERVER_DIR = __dirname;
const PUBLIC_DIR = path.join(SERVER_DIR, 'public');

// 生产环境是 TRIM_APPDEST；本地开发回退到 app/server/..（即 app/）
const APP_ROOT = process.env.TRIM_APPDEST || path.join(SERVER_DIR, '..');
const BIN_ROOT = path.join(APP_ROOT, 'bin');
const RUN_WRAPPER = path.join(BIN_ROOT, 'run_n18.sh');

// TRIM_PKGVAR 由 fnOS 注入；本地开发回退到 server/data
const DATA_DIR = process.env.DATA_DIR || path.join(SERVER_DIR, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const TASKS_DIR = path.join(DATA_DIR, 'tasks');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ENV_FILE = path.join(DATA_DIR, 'app_env.conf');

// 安装到 fnOS 后监听 Unix Socket；本地开发用 PORT
const SOCKET_PATH = process.env.SOCKET_PATH || '';
const PORT = Number(process.env.PORT || 5018);

// 两份二进制目录；运行时按 process.arch 选择
const ARCH_DIR = process.arch === 'x64'
  ? 'linux-x64'
  : (process.arch === 'arm64' ? 'linux-arm64' : '');

const STATUS = {
  WAITING: 'waiting',
  RUNNING: 'running',
  DONE: 'done',
  FAILED: 'failed',
  STOPPED: 'stopped',
  INTERRUPTED: 'interrupted',
};

const TERMINAL_STATUSES = [
  STATUS.DONE,
  STATUS.FAILED,
  STATUS.STOPPED,
  STATUS.INTERRUPTED,
];

const DEFAULT_SETTINGS = {
  schemaVersion: 1,
  defaultThreads: 20,
  maxConcurrent: 5,
  refreshSeconds: 2,
  defaultDir: '',
};

const LIMITS = {
  threads: { min: 1, max: 64 },
  concurrent: { min: 1, max: 10 },
  refresh: { min: 1, max: 300 },
};

const MAX_URLS_PER_SUBMISSION = 50;
const MAX_URL_LENGTH = 2048;
const MAX_NAME_LENGTH = 200;
const MAX_FOLDER_LENGTH = 100;

const MEDIA_EXTENSIONS = [
  '.mp4', '.mkv', '.ts', '.m4a', '.flv', '.webm',
  '.aac', '.srt', '.ass', '.vtt',
];

// 应用日志：1MB 轮转，保留 1 份备份
const LOG_MAX_BYTES = 1024 * 1024;
const LOG_BACKUP_COUNT = 1;

// 任务日志接口默认返回的尾部行数
const DEFAULT_LOG_LINES = 1000;
const MAX_LOG_LINES = 5000;

const MAX_BODY_BYTES = 1024 * 1024;

// 任务 id / 组 id 只允许安全字符，防止路径穿越
const TASK_ID_RE = /^t_\d{8}_\d{6}_[0-9a-f]{4}$/;
const GROUP_ID_RE = /^g_\d{8}_\d{6}_[0-9a-f]{4}$/;

// 进程停止/退出等待时间
const STOP_GRACE_MS = 5000;
const SHUTDOWN_GRACE_MS = 3000;

// 进度写盘节流
const PROGRESS_PERSIST_MS = 2000;

// ffmpeg 检测缓存
const FFMPEG_CACHE_MS = 60 * 1000;

module.exports = {
  APP_NAME,
  APP_VERSION,
  GATEWAY_PREFIX,
  SERVER_DIR,
  PUBLIC_DIR,
  APP_ROOT,
  BIN_ROOT,
  RUN_WRAPPER,
  DATA_DIR,
  LOG_DIR,
  TASKS_DIR,
  SETTINGS_FILE,
  ENV_FILE,
  SOCKET_PATH,
  PORT,
  ARCH_DIR,
  STATUS,
  TERMINAL_STATUSES,
  DEFAULT_SETTINGS,
  LIMITS,
  MAX_URLS_PER_SUBMISSION,
  MAX_URL_LENGTH,
  MAX_NAME_LENGTH,
  MAX_FOLDER_LENGTH,
  MEDIA_EXTENSIONS,
  LOG_MAX_BYTES,
  LOG_BACKUP_COUNT,
  DEFAULT_LOG_LINES,
  MAX_LOG_LINES,
  MAX_BODY_BYTES,
  TASK_ID_RE,
  GROUP_ID_RE,
  STOP_GRACE_MS,
  SHUTDOWN_GRACE_MS,
  PROGRESS_PERSIST_MS,
  FFMPEG_CACHE_MS,
};
