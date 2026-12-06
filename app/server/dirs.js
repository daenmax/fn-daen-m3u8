'use strict';

/**
 * 下载目录与授权范围。
 *
 * 目录来源（按顺序合并、去重）：
 *   1. TRIM_DATA_SHARE_PATHS：data-share 共享目录（用户在文件管理器可见）
 *   2. TRIM_DATA_ACCESSIBLE_PATHS：用户在“应用设置 → 访问权限”里授权的目录
 *   3. 都没有时回退到 TRIM_PKGVAR/downloads
 *
 * CGI 时代需要把 TRIM_* 写进 app_env.conf 是因为 CGI 拿不到环境变量；
 * 新架构虽然 Node 启动时有环境，但用户改授权目录后运行中的进程不会自动更新，
 * 所以每次列目录/创建任务都重新读 app_env.conf，保证即时生效。
 */

const fs = require('fs');
const path = require('path');

const {
  DATA_DIR,
  ENV_FILE,
} = require('./config');

function readEnvFile() {
  let text;
  try {
    text = fs.readFileSync(ENV_FILE, 'utf8');
  } catch (err) {
    return {};
  }

  const result = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith("'") && value.endsWith("'"))
      || (value.startsWith('"') && value.endsWith('"'))) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/** 文件里的值优先（它是最新持久化的）；没有时回退进程环境 */
function getEnv(key) {
  const fileEnv = readEnvFile();
  if (Object.prototype.hasOwnProperty.call(fileEnv, key)) return fileEnv[key];
  return process.env[key] || '';
}

/**
 * 按 ':' 拆分路径列表。
 * Linux 上路径一般不含冒号；Windows 本地开发时盘符形如 C:/...，
 * 这里做一个兼容：如果冒号前只有一个字母且后面紧跟 / 或 \，视为盘符而不是分隔符。
 */
function splitPaths(value) {
  const text = String(value || '');
  const parts = [];
  let current = '';

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === ':') {
      const isDriveLetter = current.length === 1
        && /[A-Za-z]/.test(current)
        && (text[i + 1] === '/' || text[i + 1] === '\\');
      if (isDriveLetter) {
        current += ch;
        continue;
      }
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);

  return parts
    .map((item) => item.trim())
    .filter(Boolean);
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (err) {
    return false;
  }
}

function dedupe(list) {
  const seen = new Set();
  const result = [];
  for (const item of list) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

/**
 * 返回当前可用目录（去重后的原始路径）。
 * 目录必须真实存在；不存在的授权路径直接跳过。
 */
function getAllowedDirs() {
  const shared = splitPaths(getEnv('TRIM_DATA_SHARE_PATHS'));
  const accessible = splitPaths(getEnv('TRIM_DATA_ACCESSIBLE_PATHS'));

  let dirs = dedupe([...shared, ...accessible]).filter(isDirectory);

  if (dirs.length === 0) {
    const fallback = path.join(getEnv('TRIM_PKGVAR') || DATA_DIR, 'downloads');
    try {
      fs.mkdirSync(fallback, { recursive: true, mode: 0o700 });
    } catch (err) {
      // 创建失败时仍然返回路径，让创建任务时报出更具体的错误
    }
    dirs = [fallback];
  }

  return dirs;
}

/** 默认目录：设置里的 defaultDir > 以 /data 结尾的共享目录 > 第一个 */
function getDefaultDir(settings, dirs = getAllowedDirs()) {
  if (settings && settings.defaultDir && dirs.includes(settings.defaultDir)) {
    return settings.defaultDir;
  }
  const dataDir = dirs.find((dir) => dir.replace(/\/+$/, '').endsWith('/data'));
  if (dataDir) return dataDir;
  return dirs[0] || '';
}

function realpathOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch (err) {
    return null;
  }
}

/**
 * 校验用户选的目录在授权范围内，并返回真实路径。
 * 用 realpath 比较，防止通过符号链接逃逸到授权目录之外。
 */
function resolveAllowedDir(inputDir, settings) {
  const dirs = getAllowedDirs();
  const desired = String(inputDir || '').trim() || getDefaultDir(settings, dirs);
  if (!desired) {
    throw new Error('没有可用的下载目录，请先在应用设置里授权目录');
  }

  const real = realpathOrNull(desired);
  if (!real) throw new Error(`下载目录不存在：${desired}`);
  if (!isDirectory(real)) throw new Error(`下载目录不是文件夹：${desired}`);

  const allowed = dirs.map(realpathOrNull).filter(Boolean);
  if (!allowed.includes(real)) {
    throw new Error(`下载目录不在授权范围内：${desired}`);
  }

  return real;
}

/**
 * 计算并创建最终输出目录。
 * folder 的合法性由 validate.js 保证（不含分隔符、不 ..）。
 */
function prepareOutDir(inputDir, folder, settings) {
  const baseDir = resolveAllowedDir(inputDir, settings);
  const name = String(folder || '').trim();

  const outDir = name ? path.join(baseDir, name) : baseDir;

  let stat = null;
  try {
    stat = fs.lstatSync(outDir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  if (stat) {
    if (stat.isSymbolicLink()) {
      throw new Error('目标文件夹是符号链接，已拒绝');
    }
    if (!stat.isDirectory()) {
      throw new Error('目标路径不是文件夹');
    }
  } else {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const realOut = realpathOrNull(outDir);
  if (!realOut) throw new Error('无法解析目标文件夹');
  if (realOut !== baseDir && !realOut.startsWith(baseDir + path.sep)) {
    throw new Error('目标文件夹越出了授权目录');
  }

  return { baseDir, outDir: realOut };
}

function getDirsPayload(settings) {
  const dirs = getAllowedDirs();
  return {
    dirs,
    defaultDir: getDefaultDir(settings, dirs),
  };
}

module.exports = {
  getEnv,
  splitPaths,
  getAllowedDirs,
  getDefaultDir,
  resolveAllowedDir,
  prepareOutDir,
  getDirsPayload,
};
