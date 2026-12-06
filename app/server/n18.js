'use strict';

/**
 * N_m3u8DL-RE 封装。
 *
 * 负责：
 * - 按 CPU 架构选择 linux-x64 / linux-arm64 二进制；
 * - 检测二进制与 ffmpeg 是否存在；
 * - 拼装下载参数；
 * - 通过 app/bin/run_n18.sh 启动子进程（保留 ulimit 修复）；
 * - 解析进度、剥离 ANSI、按行切分输出。
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const {
  ARCH_DIR,
  BIN_ROOT,
  RUN_WRAPPER,
  FFMPEG_CACHE_MS,
} = require('./config');

let ffmpegCache = null;

function binaryInfo() {
  if (!ARCH_DIR) {
    return {
      arch: process.arch,
      archDir: '',
      path: '',
      exists: false,
      supported: false,
    };
  }

  const binPath = path.join(BIN_ROOT, ARCH_DIR, 'N_m3u8DL-RE');
  let exists = false;
  try {
    exists = fs.statSync(binPath).isFile();
  } catch (err) {
    exists = false;
  }

  return {
    arch: process.arch,
    archDir: ARCH_DIR,
    path: binPath,
    exists,
    supported: true,
  };
}

function checkBinary() {
  const info = binaryInfo();
  if (!info.supported) {
    throw new Error(`当前 CPU 架构不受支持：${process.arch}`);
  }
  if (!info.exists) {
    throw new Error(`找不到下载器：${info.path}`);
  }
  if (!fs.existsSync(RUN_WRAPPER)) {
    throw new Error(`找不到启动包装脚本：${RUN_WRAPPER}`);
  }
  return info;
}

/** ffmpeg 检测结果缓存 1 分钟，避免每次请求都 spawn */
function ffmpegInfo() {
  const now = Date.now();
  if (ffmpegCache && now - ffmpegCache.at < FFMPEG_CACHE_MS) {
    return ffmpegCache.value;
  }

  let value = { found: false, path: '', version: '' };
  try {
    const result = spawnSync('ffmpeg', ['-version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    if (!result.error && result.status === 0) {
      const text = `${result.stdout || ''}\n${result.stderr || ''}`;
      const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || '';
      value = {
        found: true,
        path: 'ffmpeg',
        version: firstLine.trim(),
      };
    }
  } catch (err) {
    value = { found: false, path: '', version: '' };
  }

  ffmpegCache = { at: now, value };
  return value;
}

/** 参数顺序与旧版 run_task.sh 保持一致 */
function buildArgs(task) {
  const args = [task.url];

  if (task.name) {
    args.push('--save-name', task.name);
  }

  args.push(
    '--save-dir', task.outDir,
    '--tmp-dir', task.tmpDir,
    '--thread-count', String(task.threads),
    '--no-ansi-color',
    '--no-log',
    '--disable-update-check',
    '--use-ffmpeg-concat-demuxer',
    '--ui-language', 'zh-CN',
    '--log-level', 'INFO',
    '--del-after-done',
  );

  return args;
}

function stripAnsi(text) {
  // CSI / OSC 等常见 ANSI 控制序列
  return String(text)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '');
}

/**
 * 把 chunk 切成完整行。
 * N_m3u8DL-RE 的进度条用 \r 刷新，所以 \r 也要当作行分隔符。
 */
class LineSplitter {
  constructor() {
    this.buffer = '';
  }

  push(chunk) {
    this.buffer += String(chunk);

    // 防止非 TTY 下进度重绘一直不换行导致 buffer 无限增长
    if (this.buffer.length > 512 * 1024) {
      this.buffer = this.buffer.slice(-4096);
    }

    const parts = this.buffer.split(/\r\n|\n|\r/);
    this.buffer = parts.pop() || '';
    return parts
      .map((line) => stripAnsi(line))
      .filter((line) => line.trim() !== '');
  }

  flush() {
    const rest = this.buffer;
    this.buffer = '';
    const line = stripAnsi(rest);
    return line.trim() ? [line] : [];
  }
}

/**
 * 从一段文本中提取“已完成/总数 百分比”。
 *
 * 注意：N_m3u8DL-RE 在没有 TTY 时会把多次进度重绘拼成一大段文本，
 * 中间没有 \r / \n。这里必须取**最后一个**匹配，否则永远停在 0/N。
 */
function parseProgress(text) {
  const pattern = /(\d+)\/(\d+)\s+([\d.]+)%/g;
  const source = String(text);
  let match;
  let last = null;

  while ((match = pattern.exec(source)) !== null) {
    last = match;
  }

  if (!last) return null;

  const done = Number(last[1]);
  const total = Number(last[2]);
  const pct = Number(last[3]);
  if (!Number.isFinite(done) || !Number.isFinite(total) || !Number.isFinite(pct)) {
    return null;
  }

  return {
    pct: Math.max(0, Math.min(100, pct)),
    seg: `${done}/${total}`,
    totalSeg: String(total),
    done,
    total,
  };
}

/** 一段文本里出现多少次进度重绘；用于判断是否是巨大的进度拼接行 */
function countProgressMatches(text) {
  const pattern = /(\d+)\/(\d+)\s+([\d.]+)%/g;
  const source = String(text);
  let count = 0;
  while (pattern.exec(source) !== null) count += 1;
  return count;
}

/**
 * 启动下载器。
 * 使用 detached 让子进程成为进程组组长，停止时可以整组杀掉（含 ffmpeg）。
 */
function spawnTask(task, { onLine, onProgress = () => {}, onExit, onError }) {
  const info = checkBinary();
  const args = [RUN_WRAPPER, info.path, ...buildArgs(task)];

  const child = spawn('bash', args, {
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: task.outDir,
    env: {
      ...process.env,
      // N_m3u8DL-RE 的进度渲染会调用 tput；没有 TERM 时会告警并影响显示
      TERM: process.env.TERM || 'xterm-256color',
    },
  });

  const attach = (stream) => {
    stream.setEncoding('utf8');
    const splitter = new LineSplitter();
    // 进度重绘之间可能没有换行，单独保留一段尾部文本，每个 chunk 都解析一次
    let progressTail = '';

    stream.on('data', (chunk) => {
      progressTail = (progressTail + chunk).slice(-8192);
      const progress = parseProgress(progressTail);
      if (progress) onProgress(progress);

      for (const line of splitter.push(chunk)) onLine(line);
    });

    stream.on('end', () => {
      for (const line of splitter.flush()) onLine(line);
    });

    stream.on('error', () => {
      /* 输出流异常不影响任务结束判定 */
    });
  };

  attach(child.stdout);
  attach(child.stderr);

  child.on('error', (err) => onError(err));
  child.on('close', (code, signal) => onExit(code, signal));

  return child;
}

/** 杀掉整个进程组；Linux 上 detached 的子进程组 id 等于 pid */
function killTree(child, signal = 'SIGTERM') {
  if (!child || !child.pid) return false;

  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch (err) {
      // 进程组不存在时退回到单进程
    }
  }

  try {
    child.kill(signal);
    return true;
  } catch (err) {
    return false;
  }
}

module.exports = {
  binaryInfo,
  checkBinary,
  ffmpegInfo,
  buildArgs,
  stripAnsi,
  LineSplitter,
  parseProgress,
  countProgressMatches,
  spawnTask,
  killTree,
};
