'use strict';

/**
 * 构建脚本（跨平台，由 build.bat 调用）。
 *
 * 流程：
 *   1. 从 manifest 读取 appname / version；
 *   2. 找到 fnpack 并校验版本（≥1.3.4）；
 *   3. 检查/补齐图标；
 *   4. 语法检查后端 JS；
 *   5. 组装 build/stage（含两份 N_m3u8DL-RE）；
 *   6. 调用 fnpack build --nosign，把 fpk 复制到 build/。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const STAGE_DIR = path.join(BUILD_DIR, 'stage');
const ASSET_DIR = path.join(ROOT, '素材');

const MIN_FNPACK = { major: 1, minor: 3, patch: 4 };
const FNPACK_DOWNLOAD_URL = 'https://developer.fnnas.com/docs/cli/fnpack/';
const USE_SIGNING = process.argv.includes('--sign') || process.env.FNPACK_SIGN === '1';

function log(msg) {
  console.log(`[build] ${msg}`);
}

function fail(msg) {
  console.error(`[build] 错误：${msg}`);
  process.exit(1);
}

function readManifest() {
  const file = path.join(ROOT, 'manifest');
  if (!fs.existsSync(file)) fail('找不到 manifest');

  const map = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('#') || text.startsWith(';')) continue;
    const index = text.indexOf('=');
    if (index === -1) continue;
    map[text.slice(0, index).trim()] = text.slice(index + 1).trim();
  }
  return map;
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch (err) {
    return false;
  }
}

function findFnpack() {
  const candidates = [];

  if (process.env.FNPACK) candidates.push(process.env.FNPACK);

  const names = process.platform === 'win32' ? ['fnpack.exe', 'fnpack'] : ['fnpack'];
  for (const name of names) {
    const result = spawnSync(name, ['--help'], { stdio: 'ignore' });
    if (!result.error && result.status === 0) return name;
  }

  for (const name of names) {
    candidates.push(path.join(ROOT, '..', name));
    candidates.push(path.join(ROOT, 'tools', name));
  }

  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate;
  }

  fail(
    '找不到 fnpack。请先下载最新版：\n'
    + `  ${FNPACK_DOWNLOAD_URL}\n`
    + '  Windows 下载 fnpack-<版本>-windows-amd64，把文件名改为 fnpack.exe。',
  );
  return null;
}

function readFnpackVersion(fnpack) {
  const result = spawnSync(fnpack, ['--help'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return '';
  const text = `${result.stdout || ''}\n${result.stderr || ''}`;
  const match = /Version\s+(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : '';
}

function ensureFnpackVersion(fnpack) {
  const version = readFnpackVersion(fnpack);
  if (!version) {
    log('警告：无法识别 fnpack 版本，继续尝试构建；如失败请更新到最新版');
    return;
  }

  const [major, minor, patch] = version.split('.').map(Number);
  const tooOld = major < MIN_FNPACK.major
    || (major === MIN_FNPACK.major && minor < MIN_FNPACK.minor)
    || (major === MIN_FNPACK.major && minor === MIN_FNPACK.minor && patch < MIN_FNPACK.patch);

  if (tooOld) {
    fail(
      `fnpack 版本过旧（当前 ${version}，至少需要 1.3.4）。\n`
      + `请先下载最新版：${FNPACK_DOWNLOAD_URL}\n`
      + 'Windows 下载 fnpack-<版本>-windows-amd64，把文件名改为 fnpack.exe。',
    );
  }

  log(`fnpack 版本：${version}`);
}

function ensureIcons() {
  const pairs = [
    [path.join(ASSET_DIR, 'logo_64.png'), path.join(ROOT, 'ICON.PNG')],
    [path.join(ASSET_DIR, 'logo_256.png'), path.join(ROOT, 'ICON_256.PNG')],
    [path.join(ASSET_DIR, 'logo_64.png'), path.join(ROOT, 'app', 'ui', 'images', 'icon_64.png')],
    [path.join(ASSET_DIR, 'logo_256.png'), path.join(ROOT, 'app', 'ui', 'images', 'icon_256.png')],
  ];

  for (const [from, to] of pairs) {
    if (fs.existsSync(to)) continue;
    if (!fs.existsSync(from)) {
      fail(`缺少图标文件：${path.relative(ROOT, to)}（素材目录里也没有 ${path.basename(from)}）`);
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    log(`已复制图标：${path.relative(ROOT, to)}`);
  }
}

function walkFiles(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, result);
    else result.push(full);
  }
  return result;
}

function checkSyntax() {
  const serverDir = path.join(ROOT, 'app', 'server');
  for (const file of walkFiles(serverDir)) {
    if (!file.endsWith('.js')) continue;
    const result = spawnSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    if (result.status !== 0) {
      console.error(result.stderr.toString());
      fail(`语法检查失败：${path.relative(ROOT, file)}`);
    }
  }
  log('后端 JavaScript 语法检查通过');
}

function emptyDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function copyDir(from, to, filter) {
  fs.cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      const name = path.basename(src);
      if (name === '.DS_Store' || name === 'node_modules' || name === 'data') return false;
      return filter ? filter(src) : true;
    },
  });
}

function normalizeScript(file) {
  const content = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o755 });
  try {
    fs.chmodSync(file, 0o755);
  } catch (err) {
    // Windows 上 chmod 可能无效，cmd/main 启动时会再次 chmod
  }
}

function stageApp() {
  emptyDir(STAGE_DIR);

  for (const name of ['manifest', 'ICON.PNG', 'ICON_256.PNG', 'LICENSE']) {
    const source = path.join(ROOT, name);
    if (!fs.existsSync(source)) {
      if (name === 'LICENSE') continue;
      fail(`缺少文件：${name}`);
    }
    fs.copyFileSync(source, path.join(STAGE_DIR, name));
  }

  copyDir(path.join(ROOT, 'cmd'), path.join(STAGE_DIR, 'cmd'));
  copyDir(path.join(ROOT, 'config'), path.join(STAGE_DIR, 'config'));

  fs.mkdirSync(path.join(STAGE_DIR, 'app', 'ui', 'images'), { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, 'app', 'ui', 'config'),
    path.join(STAGE_DIR, 'app', 'ui', 'config'),
  );
  for (const icon of ['icon_64.png', 'icon_256.png']) {
    fs.copyFileSync(
      path.join(ROOT, 'app', 'ui', 'images', icon),
      path.join(STAGE_DIR, 'app', 'ui', 'images', icon),
    );
  }

  copyDir(path.join(ROOT, 'app', 'server'), path.join(STAGE_DIR, 'app', 'server'));
  copyDir(path.join(ROOT, 'app', 'bin'), path.join(STAGE_DIR, 'app', 'bin'));

  // 生命周期脚本和下载包装脚本统一 LF + 0755
  for (const file of walkFiles(path.join(STAGE_DIR, 'cmd'))) {
    normalizeScript(file);
  }
  const wrapper = path.join(STAGE_DIR, 'app', 'bin', 'run_n18.sh');
  if (!fs.existsSync(wrapper)) fail('缺少 app/bin/run_n18.sh');
  normalizeScript(wrapper);

  // 两份二进制在 Windows 上可能没有执行位；cmd/main 会再次 chmod
  for (const arch of ['linux-x64', 'linux-arm64']) {
    const bin = path.join(STAGE_DIR, 'app', 'bin', arch, 'N_m3u8DL-RE');
    if (!fs.existsSync(bin)) fail(`缺少二进制：app/bin/${arch}/N_m3u8DL-RE`);
    try {
      fs.chmodSync(bin, 0o755);
    } catch (err) {
      // Windows 忽略
    }
  }

  const uiConfig = path.join(STAGE_DIR, 'app', 'ui', 'config');
  fs.writeFileSync(uiConfig, fs.readFileSync(uiConfig, 'utf8').replace(/\r\n/g, '\n'));

  log(`已组装暂存目录：${path.relative(ROOT, STAGE_DIR)}`);
}

function buildFpk(fnpack, appname) {
  const startedAt = Date.now();

  const args = ['build', '--directory', STAGE_DIR];
  if (!USE_SIGNING) args.push('--nosign');
  log(USE_SIGNING
    ? '构建模式：使用开发者证书签名'
    : '构建模式：未签名（--nosign，本地调试用）');

  const result = spawnSync(fnpack, args, { cwd: BUILD_DIR, stdio: 'inherit' });

  if (result.error) fail(`执行 fnpack 失败：${result.error.message}`);
  if (result.status !== 0) {
    const hint = USE_SIGNING
      ? '\n签名构建失败：请先运行 `fnpack cert import -key ... -crt ...` 导入证书，或去掉 --sign。'
      : '';
    fail(`fnpack build 退出码 ${result.status}${hint}`);
  }

  const candidates = [];
  for (const dir of [BUILD_DIR, STAGE_DIR, ROOT]) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.fpk')) continue;
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.mtimeMs >= startedAt - 5000) {
        candidates.push({ full, mtime: stat.mtimeMs });
      }
    }
  }

  if (candidates.length === 0) fail('fnpack 执行成功，但没有找到生成的 .fpk 文件');
  candidates.sort((a, b) => b.mtime - a.mtime);

  const source = candidates[0].full;
  const target = path.join(BUILD_DIR, `${appname}.fpk`);
  if (path.resolve(source) !== path.resolve(target)) {
    fs.copyFileSync(source, target);
    fs.rmSync(source, { force: true });
  }

  const sizeMb = (fs.statSync(target).size / 1024 / 1024).toFixed(2);
  const signed = USE_SIGNING ? '已签名' : '未签名，本地调试用';
  log(`生成安装包：${path.relative(ROOT, target)}（${sizeMb} MB，${signed}）`);
}

function main() {
  const manifest = readManifest();
  const appname = manifest.appname;
  const version = manifest.version;

  if (!appname) fail('manifest 中缺少 appname');
  if (!version) fail('manifest 中缺少 version');

  log(`应用：${appname}，版本：${version}`);

  ensureIcons();
  checkSyntax();

  const fnpack = findFnpack();
  ensureFnpackVersion(fnpack);
  log(`使用 fnpack：${fnpack}`);

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  stageApp();
  buildFpk(fnpack, appname);

  log('构建完成');
}

main();
