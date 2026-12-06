'use strict';

/**
 * 下载任务管理器。
 *
 * 核心职责：
 * - 队列与并发：最多同时 maxConcurrent 个任务，其余 waiting；
 * - 启动 N_m3u8DL-RE 子进程，解析进度，写任务日志；
 * - 停止 / 重试 / 删除 / 清空；
 * - 应用停止时终止进程并把任务标记为 interrupted；
 * - 应用启动时把上次的 running/waiting 标记为 interrupted（不续传）。
 */

const fs = require('fs');
const path = require('path');

const {
  STATUS,
  TERMINAL_STATUSES,
  MEDIA_EXTENSIONS,
  STOP_GRACE_MS,
  SHUTDOWN_GRACE_MS,
  PROGRESS_PERSIST_MS,
} = require('./config');
const store = require('./store');
const n18 = require('./n18');
const dirs = require('./dirs');
const { timestamp } = require('./logger');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class TaskManager {
  constructor({ settings, logger }) {
    this.settings = settings;
    this.logger = logger;

    this.tasks = new Map();
    this.queue = [];
    this.running = new Set();

    this.shuttingDown = false;
    this.paused = false;
  }

  // -------------------------------------------------------------------------
  // 初始化
  // -------------------------------------------------------------------------

  init() {
    store.ensureDataDirs();

    for (const id of store.listTaskIds()) {
      const task = store.loadTask(id);
      if (!task) continue;

      // 上次进程退出时仍在运行/等待的任务：标记中断，不自动续传
      if (task.status === STATUS.RUNNING || task.status === STATUS.WAITING) {
        task.status = STATUS.INTERRUPTED;
        task.error = '应用重启，任务已中断';
        task.finishedAt = new Date().toISOString();
        task.pid = null;
        this._save(task);
      }

      this.tasks.set(task.id, task);
    }

    this.logger.info(`已加载 ${this.tasks.size} 个历史任务`);
    this.pump();
  }

  // -------------------------------------------------------------------------
  // 创建任务
  // -------------------------------------------------------------------------

  /**
   * 创建一组任务（一次“开始下载”）。
   * input 已经过 validate.js 校验：{ items, threads, dir, folder }
   */
  createTasks(input, user) {
    if (this.shuttingDown) throw new Error('应用正在退出，请稍后重试');

    const prepared = dirs.prepareOutDir(input.dir, input.folder, this.settings);
    const createdAt = new Date().toISOString();

    const existing = new Set(this.tasks.keys());
    const gid = store.newId('g', new Set([...this.tasks.values()].map((t) => t.gid)));

    const created = [];
    let seq = 1;

    for (const item of input.items) {
      const task = this._createTaskRecord({
        gid,
        seq,
        url: item.url,
        name: item.name,
        threads: input.threads,
        dir: prepared.baseDir,
        folder: input.folder,
        outDir: prepared.outDir,
        retryOf: '',
        createdAt,
        existing,
      });
      seq += 1;
      created.push(task);
    }

    this.logger.info(`用户 ${user} 创建任务组 ${gid}，共 ${created.length} 个任务`);
    this.pump();

    return {
      gid,
      tasks: created.map((task) => this._publicTask(task)),
    };
  }

  _createTaskRecord({
    gid, seq, url, name, threads, dir, folder, outDir,
    retryOf, createdAt, existing,
  }) {
    const id = store.newId('t', existing);
    existing.add(id);

    const taskDir = store.taskDir(id);
    const tmpDir = store.taskTmpDir(id);
    fs.mkdirSync(taskDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });

    const task = {
      id,
      gid,
      seq,
      url,
      name,
      threads,
      dir,
      folder,
      outDir,
      tmpDir,
      status: STATUS.WAITING,
      createdAt: createdAt || new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      pid: null,
      progress: { pct: 0, seg: '', totalSeg: '' },
      totalSegments: 0,
      files: [],
      error: '',
      retryOf: retryOf || '',
    };

    // 运行期字段（不写盘）
    task.child = null;
    task.stopRequested = false;
    task.stopping = false;
    task.finished = false;
    task.deleted = false;
    task.lastPersist = 0;
    task.finishPromise = null;
    task.finishResolve = null;

    fs.writeFileSync(store.taskLogFile(id), '', { encoding: 'utf8', mode: 0o600 });
    this._event(task, `任务创建，ID=${id}，组=${gid}`);
    this._event(task, `URL：${url}`);
    this._event(task, `保存目录：${outDir}`);
    this._event(task, `临时目录：${tmpDir}`);
    this._event(task, `线程数：${threads}`);
    if (name) this._event(task, `保存名：${name}`);
    if (retryOf) this._event(task, `重试自：${retryOf}`);

    this.tasks.set(id, task);
    this.queue.push(id);
    this._save(task);

    return task;
  }

  // -------------------------------------------------------------------------
  // 队列
  // -------------------------------------------------------------------------

  pump() {
    if (this.shuttingDown || this.paused) return;

    while (this.running.size < this.settings.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift();
      const task = this.tasks.get(id);
      if (!task || task.status !== STATUS.WAITING) continue;
      this._startTask(task);
    }
  }

  _startTask(task) {
    if (this.shuttingDown || this.running.has(task.id)) return;

    this.running.add(task.id);

    task.status = STATUS.RUNNING;
    task.startedAt = new Date().toISOString();
    task.finishedAt = null;
    task.exitCode = null;
    task.error = '';
    task.progress = { pct: 0, seg: '', totalSeg: '' };
    task.totalSegments = 0;
    task.files = [];
    task.stopRequested = false;
    task.stopping = false;
    task.finished = false;
    task.deleted = false;
    task.lastPersist = Date.now();
    task.finishPromise = new Promise((resolve) => {
      task.finishResolve = resolve;
    });

    // 记录开始前目录里已有的媒体文件，结束后只认“新增/被改写”的文件。
    // 这样重试同一目录时不会把上次的旧文件当成本次成功。
    task.baselineFiles = new Map(
      this._collectMediaFiles(task.outDir).map((file) => [file.relative, file.mtimeMs]),
    );

    this._event(task, `开始下载（线程 ${task.threads}）`);
    this._save(task);

    try {
      task.child = n18.spawnTask(task, {
        onLine: (line) => this._onOutput(task, line),
        onProgress: (progress) => this._onProgress(task, progress),
        onError: (err) => this._finalize(task, {
          error: `启动下载器失败：${err.message}`,
        }),
        onExit: (code, signal) => this._finalize(task, { code, signal }),
      });
      task.pid = task.child.pid || null;
      this._save(task);
    } catch (err) {
      this._finalize(task, { error: `启动下载器失败：${err.message}` });
    }
  }

  _onOutput(task, line) {
    // 任务已被删除时不再写日志/进度，避免产生 ENOENT 噪音
    if (task.deleted) return;

    // N_m3u8DL-RE 在非 TTY 下会把几百次进度重绘拼成一行。
    // 进度已由 onProgress 实时处理，这类超长行不再写进日志，避免日志膨胀。
    if (line.length > 300 && n18.countProgressMatches(line) > 1) return;

    this._appendLog(task, line);
  }

  _onProgress(task, progress) {
    if (task.deleted || !progress) return;

    if (progress.totalSeg) {
      task.totalSegments = Number(progress.totalSeg) || task.totalSegments;
    }

    const current = task.progress || { pct: 0, seg: '', totalSeg: '' };
    const pct = Math.max(current.pct, progress.pct);
    const seg = progress.seg || current.seg;
    const totalSeg = progress.totalSeg || current.totalSeg;

    if (pct === current.pct && seg === current.seg && totalSeg === current.totalSeg) {
      return;
    }

    task.progress = { pct, seg, totalSeg };

    const now = Date.now();
    if (pct >= 100 || now - task.lastPersist >= PROGRESS_PERSIST_MS) {
      task.lastPersist = now;
      this._save(task);
    }
  }

  // -------------------------------------------------------------------------
  // 结束判定
  // -------------------------------------------------------------------------

  _finalize(task, { code = null, signal = null, error = '' } = {}) {
    if (task.finished) return;
    task.finished = true;
    task.pid = null;
    if (typeof code === 'number') task.exitCode = code;

    this.running.delete(task.id);

    if (task.deleted) {
      // deleteTask() 会负责删除目录和 map 记录
      if (task.finishResolve) task.finishResolve();
      return;
    }

    if (this.shuttingDown) {
      task.status = STATUS.INTERRUPTED;
      task.error = '应用停止，任务已中断';
    } else if (task.stopRequested) {
      task.status = STATUS.STOPPED;
      task.error = '用户停止';
    } else if (error) {
      task.status = STATUS.FAILED;
      task.error = error;
    } else if (code === 0) {
      task.files = this._scanOutputFiles(task.outDir, task.baselineFiles);
      if (task.files.length > 0) {
        task.status = STATUS.DONE;
        task.error = '';
        task.progress.pct = 100;
        if (task.totalSegments > 0) {
          task.progress.seg = `${task.totalSegments}/${task.totalSegments}`;
          task.progress.totalSeg = String(task.totalSegments);
        }
      } else {
        task.status = STATUS.FAILED;
        task.error = '下载器退出码 0，但输出目录没有媒体文件'
          + `（临时分片在 ${task.tmpDir}，可能是 ffmpeg 合并失败或输出目录结构异常）`;
      }
    } else {
      task.status = STATUS.FAILED;
      const suffix = signal ? `（信号 ${signal}）` : '';
      task.error = `下载器退出码 ${code}${suffix}`;
    }

    // 失败时把日志最后几行拼进错误提示，方便直接在卡片上看到原因
    if (task.status === STATUS.FAILED && !error) {
      const tail = this.readErrorTail(task.id);
      if (tail) task.error = `${task.error}；${tail.slice(0, 800)}`;
    }

    task.finishedAt = new Date().toISOString();
    task.stopping = false;

    this._event(task, `任务结束：${task.status}${task.files.length ? `，输出 ${task.files.length} 个文件` : ''}`);
    this._save(task);

    if (task.finishResolve) task.finishResolve();
    setImmediate(() => this.pump());
  }

  /**
   * 递归收集输出目录里的媒体文件。
   * N_m3u8DL-RE 可能按流/保存名创建子目录，旧版只扫一层会漏掉已下载好的文件。
   */
  _collectMediaFiles(dir, depth = 0, prefix = '') {
    if (depth > 4) return [];

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      return [];
    }

    const files = [];

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        files.push(...this._collectMediaFiles(full, depth + 1, relative));
        continue;
      }

      if (!entry.isFile()) continue;
      if (!MEDIA_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())) continue;

      try {
        files.push({ relative, mtimeMs: fs.statSync(full).mtimeMs });
      } catch (err) {
        /* 文件在扫描过程中消失，忽略 */
      }
    }

    return files;
  }

  /**
   * 返回本次任务真正产生的媒体文件：
   * - 开始前不存在的相对路径；
   * - 或开始前存在、但修改时间变了的文件（被本次重写）。
   */
  _scanOutputFiles(dir, baseline) {
    const all = this._collectMediaFiles(dir);

    if (!(baseline instanceof Map)) {
      return all.map((file) => file.relative).sort();
    }

    return all
      .filter((file) => {
        const oldMtime = baseline.get(file.relative);
        return oldMtime === undefined || file.mtimeMs > oldMtime;
      })
      .map((file) => file.relative)
      .sort();
  }

  /** 错误提示只取有意义的日志行，过滤进度重绘 */
  readErrorTail(id) {
    const text = this.readTaskLog(id, 80);
    const useful = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !(line.length > 200 && /\d+\/\d+\s+[\d.]+%/.test(line)))
      .filter((line) => !/^\d+\/\d+\s+[\d.]+%/.test(line));

    return useful.slice(-4).join(' | ');
  }

  // -------------------------------------------------------------------------
  // 停止 / 重试 / 删除
  // -------------------------------------------------------------------------

  async stopTask(id, reason = '用户停止') {
    const task = this.tasks.get(id);
    if (!task) throw new Error('任务不存在');

    if (task.status === STATUS.WAITING) {
      this.queue = this.queue.filter((item) => item !== id);
      task.status = STATUS.STOPPED;
      task.error = reason;
      task.finishedAt = new Date().toISOString();
      this._event(task, `任务在排队中被停止：${reason}`);
      this._save(task);
      this.pump();
      return this._publicTask(task);
    }

    if (task.status !== STATUS.RUNNING) {
      return this._publicTask(task);
    }

    if (task.stopping) return this._publicTask(task);

    task.stopping = true;
    task.stopRequested = true;
    this._event(task, `收到停止请求：${reason}`);
    this._save(task);

    if (task.child) {
      n18.killTree(task.child, 'SIGTERM');
      setTimeout(() => {
        if (!task.finished && task.child) {
          n18.killTree(task.child, 'SIGKILL');
        }
      }, STOP_GRACE_MS).unref();
    }

    return this._publicTask(task);
  }

  retryTask(id, user) {
    const original = this.tasks.get(id);
    if (!original) throw new Error('任务不存在');
    if (![STATUS.FAILED, STATUS.STOPPED, STATUS.INTERRUPTED].includes(original.status)) {
      throw new Error('只有失败 / 已停止 / 已中断的任务可以重试');
    }
    if (this.shuttingDown) throw new Error('应用正在退出，请稍后重试');

    const prepared = dirs.prepareOutDir(original.dir, original.folder, this.settings);
    const existing = new Set(this.tasks.keys());
    const gid = store.newId('g', new Set([...this.tasks.values()].map((t) => t.gid)));

    const task = this._createTaskRecord({
      gid,
      seq: 1,
      url: original.url,
      name: original.name,
      threads: original.threads,
      dir: prepared.baseDir,
      folder: original.folder,
      outDir: prepared.outDir,
      retryOf: original.id,
      createdAt: new Date().toISOString(),
      existing,
    });

    this.logger.info(`用户 ${user} 重试任务 ${original.id} → ${task.id}`);
    this.pump();
    return this._publicTask(task);
  }

  async deleteTask(id) {
    const task = this.tasks.get(id);
    if (!task) return false;

    this.queue = this.queue.filter((item) => item !== id);

    if (task.status === STATUS.RUNNING) {
      task.deleted = true;
      task.stopRequested = true;
      task.stopping = true;
      this._event(task, '删除任务：正在停止下载器');
      if (task.child) n18.killTree(task.child, 'SIGTERM');

      if (task.finishPromise) {
        await Promise.race([task.finishPromise, sleep(Math.max(7000, STOP_GRACE_MS + 2000))]);
      }

      if (!task.finished && task.child) {
        n18.killTree(task.child, 'SIGKILL');
        await sleep(500);
      }
    }

    this.tasks.delete(id);
    this.running.delete(id);
    store.removeTaskDir(id);
    this.pump();
    return true;
  }

  async deleteGroup(gid) {
    const ids = [...this.tasks.values()]
      .filter((task) => task.gid === gid)
      .map((task) => task.id);

    let removed = 0;
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      if (await this.deleteTask(id)) removed += 1;
    }
    return removed;
  }

  clearFinished() {
    const ids = [...this.tasks.values()]
      .filter((task) => TERMINAL_STATUSES.includes(task.status))
      .map((task) => task.id);

    let removed = 0;
    for (const id of ids) {
      this.tasks.delete(id);
      store.removeTaskDir(id);
      removed += 1;
    }
    return removed;
  }

  async clearAll() {
    this.paused = true;
    const ids = [...this.tasks.keys()];
    let removed = 0;

    try {
      for (const id of ids) {
        // eslint-disable-next-line no-await-in-loop
        if (await this.deleteTask(id)) removed += 1;
      }
    } finally {
      this.paused = false;
      this.queue = [];
    }

    return removed;
  }

  // -------------------------------------------------------------------------
  // 应用退出
  // -------------------------------------------------------------------------

  async shutdown() {
    this.shuttingDown = true;
    this.queue = [];

    const waiters = [];

    for (const task of this.tasks.values()) {
      if (task.status === STATUS.WAITING) {
        task.status = STATUS.INTERRUPTED;
        task.error = '应用停止，任务已中断';
        task.finishedAt = new Date().toISOString();
        this._event(task, '应用停止：排队任务标记为已中断');
        this._save(task);
        continue;
      }

      if (task.status === STATUS.RUNNING) {
        task.stopRequested = false;
        if (task.child) n18.killTree(task.child, 'SIGTERM');
        waiters.push(this._waitFinish(task, SHUTDOWN_GRACE_MS));
      }
    }

    await Promise.all(waiters);

    // 超时仍未退出的，强制 KILL 并标记中断
    for (const task of this.tasks.values()) {
      if (task.status === STATUS.RUNNING && !task.finished) {
        if (task.child) n18.killTree(task.child, 'SIGKILL');
        task.finished = true;
        task.status = STATUS.INTERRUPTED;
        task.error = '应用停止，任务已中断';
        task.pid = null;
        task.finishedAt = new Date().toISOString();
        this._event(task, '应用停止：强制终止下载器');
        this._save(task);
        if (task.finishResolve) task.finishResolve();
      }
    }

    this.running.clear();
  }

  _waitFinish(task, ms) {
    if (!task.finishPromise) return Promise.resolve();
    return Promise.race([task.finishPromise, sleep(ms)]);
  }

  // -------------------------------------------------------------------------
  // 设置 / 查询
  // -------------------------------------------------------------------------

  updateSettings(settings) {
    const previous = this.settings.maxConcurrent;
    this.settings = settings;
    if (settings.maxConcurrent > previous) this.pump();
  }

  getPublicTasks() {
    const queueIndex = new Map(this.queue.map((id, index) => [id, index]));

    return [...this.tasks.values()]
      .map((task) => {
        const item = this._publicTask(task);
        item.queuePosition = task.status === STATUS.WAITING
          ? (queueIndex.get(task.id) ?? 0) + 1
          : 0;
        return item;
      })
      .sort((a, b) => {
        const timeDiff = String(b.createdAt).localeCompare(String(a.createdAt));
        if (timeDiff !== 0) return timeDiff;
        return (b.seq || 0) - (a.seq || 0);
      });
  }

  getTask(id) {
    const task = this.tasks.get(id);
    return task ? this._publicTask(task) : null;
  }

  getSummary() {
    const summary = {
      total: this.tasks.size,
      waiting: 0,
      running: 0,
      done: 0,
      failed: 0,
      stopped: 0,
      interrupted: 0,
      maxConcurrent: this.settings.maxConcurrent,
    };
    for (const task of this.tasks.values()) {
      if (summary[task.status] !== undefined) summary[task.status] += 1;
    }
    return summary;
  }

  readTaskLog(id, lines) {
    try {
      const text = fs.readFileSync(store.taskLogFile(id), 'utf8');
      const all = text.split(/\r?\n/).filter((line) => line !== '');
      return all.slice(-Math.max(1, lines)).join('\n');
    } catch (err) {
      if (err.code === 'ENOENT') return '';
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // 内部工具
  // -------------------------------------------------------------------------

  _publicTask(task) {
    const plain = store.plainTask(task);
    plain.stopping = Boolean(task.stopping);
    plain.queuePosition = 0;
    return plain;
  }

  _save(task) {
    try {
      store.saveTask(task);
    } catch (err) {
      this.logger.error(`保存任务 ${task.id} 失败：${err.message}`);
    }
  }

  _appendLog(task, line) {
    try {
      fs.appendFileSync(store.taskLogFile(task.id), `${line}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch (err) {
      this.logger.error(`写入任务 ${task.id} 日志失败：${err.message}`);
    }
  }

  _event(task, message) {
    this._appendLog(task, `[${timestamp()}] ${message}`);
  }
}

module.exports = {
  TaskManager,
};
