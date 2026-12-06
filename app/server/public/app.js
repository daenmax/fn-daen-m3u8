'use strict';

/**
 * Daen的m3u8 前端逻辑。
 *
 * - 新建任务：多行 URL、名称$地址、目录/文件夹/线程；
 * - 任务组卡片：进度、状态、日志、停止/重试/删除；
 * - 每 refreshSeconds 秒轮询一次，页面隐藏时暂停；
 * - 不引入框架和 CDN，所有用户输入用 textContent 渲染。
 */

const API_BASE = '/app/fn-daen-m3u8';
const COLLAPSE_KEY = 'fn-daen-m3u8.collapsedGroups';

const STATUS_TEXT = {
  waiting: '等待中',
  running: '下载中',
  done: '已完成',
  failed: '失败',
  stopped: '已停止',
  interrupted: '已中断',
};

const TERMINAL_STATUSES = ['done', 'failed', 'stopped', 'interrupted'];

const state = {
  system: null,
  settings: null,
  dirs: [],
  defaultDir: '',
  tasks: [],
  summary: null,
  collapsed: new Set(),
  logTaskId: null,
  pollTimer: null,
  polling: false,
  confirmResolver: null,
  openModals: [],
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(API_BASE + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });

  let payload = null;
  try {
    payload = await res.json();
  } catch (err) {
    payload = null;
  }

  if (!res.ok || !payload || payload.ok === false) {
    const message = (payload && payload.error && payload.error.message)
      || `请求失败（HTTP ${res.status}）`;
    const error = new Error(message);
    error.status = res.status;
    throw error;
  }

  return payload.data;
}

async function apiText(path) {
  const res = await fetch(API_BASE + path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`请求失败（HTTP ${res.status}）`);
  return res.text();
}

function formatTime(iso, withSeconds = true) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return withSeconds ? `${base}:${pad(d.getSeconds())}` : base;
}

function toast(message, type = '', timeout = 3200) {
  const wrap = $('#toastWrap');
  const el = document.createElement('div');
  el.className = `toast ${type}`.trim();
  el.textContent = message;
  wrap.appendChild(el);

  while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild);

  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 180);
  }, timeout);
}

function setBusy(button, busy, busyText) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.disabled = true;
    if (busyText) button.textContent = busyText;
  } else {
    button.disabled = false;
    if (button.dataset.label) {
      button.textContent = button.dataset.label;
      delete button.dataset.label;
    }
  }
}

async function copyText(text) {
  if (!text) {
    toast('内容为空', 'error');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制', 'success', 1600);
  } catch (err) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      toast('已复制', 'success', 1600);
    } catch (copyErr) {
      toast('复制失败，请手动选择', 'error');
    }
    area.remove();
  }
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

// ---------------------------------------------------------------------------
// 弹窗
// ---------------------------------------------------------------------------

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = false;
  if (!state.openModals.includes(id)) state.openModals.push(id);
  document.body.classList.add('modal-open');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
  state.openModals = state.openModals.filter((item) => item !== id);
  if (state.openModals.length === 0) document.body.classList.remove('modal-open');
}

function closeTopModal() {
  const id = state.openModals[state.openModals.length - 1];
  if (!id) return;
  if (id === 'confirmModal') {
    finishConfirm(false);
    return;
  }
  closeModal(id);
}

function finishConfirm(value) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  closeModal('confirmModal');
  if (resolver) resolver(value);
}

function confirmDialog({ title = '确认', message, confirmText = '确定', danger = true }) {
  return new Promise((resolve) => {
    state.confirmResolver = resolve;
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    const ok = $('#confirmOk');
    ok.textContent = confirmText;
    ok.className = `btn ${danger ? 'danger' : 'primary'}`;
    $('#confirmCancel').hidden = false;
    openModal('confirmModal');
    setTimeout(() => ok.focus(), 30);
  });
}

function messageDialog(title, message) {
  return new Promise((resolve) => {
    state.confirmResolver = resolve;
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    const ok = $('#confirmOk');
    ok.textContent = '知道了';
    ok.className = 'btn primary';
    $('#confirmCancel').hidden = true;
    openModal('confirmModal');
    setTimeout(() => ok.focus(), 30);
  });
}

// ---------------------------------------------------------------------------
// 数据加载
// ---------------------------------------------------------------------------

function applySettings(settings) {
  if (settings) state.settings = settings;
}

function fillDirSelect(select, { includeAuto, selected }) {
  select.replaceChildren();

  if (includeAuto) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '自动（第一个可用目录）';
    select.appendChild(option);
  }

  if (state.dirs.length === 0) {
    if (!includeAuto) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '（无可用目录，请先在应用设置中授权）';
      select.appendChild(option);
    }
    select.disabled = true;
    return;
  }

  select.disabled = false;
  for (const dir of state.dirs) {
    const option = document.createElement('option');
    option.value = dir;
    option.textContent = dir;
    select.appendChild(option);
  }

  const wanted = selected && state.dirs.includes(selected) ? selected : '';
  if (wanted) {
    select.value = wanted;
  } else if (!includeAuto) {
    select.value = state.dirs.includes(state.defaultDir) ? state.defaultDir : state.dirs[0];
  }
}

function fillDirSelects() {
  const current = $('#dirSelect').value;
  fillDirSelect($('#dirSelect'), {
    includeAuto: false,
    selected: state.dirs.includes(current) ? current : state.defaultDir,
  });

  const settings = state.settings || {};
  fillDirSelect($('#defaultDir'), {
    includeAuto: true,
    selected: settings.defaultDir || '',
  });

  $('#startBtn').disabled = state.dirs.length === 0;
  $('#startBtn').title = state.dirs.length === 0 ? '请先在应用设置中授权下载目录' : '';
}

function setThreadsDefault(force = false) {
  const input = $('#threads');
  const value = state.settings ? state.settings.defaultThreads : 20;
  if (force || !input.value) input.value = value;
}

async function loadSystem() {
  state.system = await api('/api/system/info');
  const info = state.system;
  $('#footerInfo').textContent = `Node ${info.node} · ${info.arch}`;
  renderSystemInfo();
}

async function loadDirs() {
  const payload = await api('/api/dirs');
  state.dirs = Array.isArray(payload.dirs) ? payload.dirs : [];
  state.defaultDir = payload.defaultDir || '';
  applySettings(payload.settings);
  fillDirSelects();
  return payload;
}

async function refreshTasks() {
  if (state.polling) return;
  state.polling = true;

  try {
    const payload = await api('/api/tasks');
    state.tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    state.summary = payload.summary || null;
    render();
  } catch (err) {
    // 轮询失败保持安静，避免网络抖动时不断弹提示
  } finally {
    state.polling = false;
  }
}

function startPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  const seconds = state.settings ? Number(state.settings.refreshSeconds) || 2 : 2;
  const interval = Math.min(Math.max(seconds, 1), 300) * 1000;
  state.pollTimer = setInterval(() => {
    if (!document.hidden) refreshTasks();
  }, interval);
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

function taskPct(task) {
  if (task.status === 'done') return 100;
  const pct = task.progress ? Number(task.progress.pct) : 0;
  return Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
}

function groupSummary(list) {
  const summary = {
    total: list.length,
    done: 0,
    failed: 0,
    running: 0,
    waiting: 0,
    stopped: 0,
    interrupted: 0,
    pct: 0,
  };

  let sum = 0;
  for (const task of list) {
    sum += taskPct(task);
    if (summary[task.status] !== undefined) summary[task.status] += 1;
  }
  summary.pct = list.length ? Math.round((sum / list.length) * 10) / 10 : 0;
  return summary;
}

function groupStatus(summary) {
  if (summary.running > 0) return 'running';
  if (summary.waiting > 0) return 'waiting';
  if (summary.failed > 0) return 'failed';
  if (summary.interrupted > 0) return 'interrupted';
  if (summary.stopped > 0) return 'stopped';
  return 'done';
}

function groupStatsText(summary) {
  const parts = [];
  if (summary.done) parts.push(`${summary.done} 完成`);
  if (summary.failed) parts.push(`${summary.failed} 失败`);
  if (summary.running) parts.push(`${summary.running} 下载中`);
  if (summary.waiting) parts.push(`${summary.waiting} 等待中`);
  if (summary.stopped) parts.push(`${summary.stopped} 已停止`);
  if (summary.interrupted) parts.push(`${summary.interrupted} 已中断`);
  return parts.join(' · ');
}

function badge(status, stopping = false) {
  const el = document.createElement('span');
  el.className = `badge ${stopping ? 'stopped' : status}`;
  el.textContent = stopping ? '停止中' : (STATUS_TEXT[status] || status);
  return el;
}

function groupTasks() {
  const map = new Map();
  for (const task of state.tasks) {
    const gid = task.gid || task.id;
    if (!map.has(gid)) map.set(gid, []);
    map.get(gid).push(task);
  }

  const groups = [...map.entries()].map(([gid, list]) => {
    list.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    const newest = list.reduce(
      (max, task) => Math.max(max, new Date(task.createdAt || 0).getTime() || 0),
      0,
    );
    return { gid, list, newest };
  });

  groups.sort((a, b) => b.newest - a.newest);
  return groups;
}

function isCollapsed(gid) {
  return state.collapsed.has(gid);
}

function setCollapsed(gid, collapsed) {
  if (collapsed) state.collapsed.add(gid);
  else state.collapsed.delete(gid);
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...state.collapsed]));
  } catch (err) {
    /* localStorage 不可用时忽略 */
  }
}

function render() {
  const summary = state.summary || { total: 0, running: 0, waiting: 0 };
  const groups = groupTasks();

  const parts = [`${summary.total || 0} 个任务`];
  if (summary.running) parts.push(`${summary.running} 下载中`);
  if (summary.waiting) parts.push(`${summary.waiting} 等待中`);
  $('#taskCount').textContent = state.tasks.length ? `（${groups.length} 个任务组，${parts.join('，')}）` : '';
  $('#refreshHint').textContent = `每 ${(state.settings && state.settings.refreshSeconds) || 2} 秒刷新一次`;

  $('#emptyState').hidden = state.tasks.length > 0;
  const list = $('#groupList');
  list.replaceChildren();

  const alive = new Set(groups.map((group) => group.gid));
  let collapsedChanged = false;
  for (const gid of [...state.collapsed]) {
    if (!alive.has(gid)) {
      state.collapsed.delete(gid);
      collapsedChanged = true;
    }
  }
  if (collapsedChanged) {
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...state.collapsed]));
    } catch (err) {
      /* 忽略 */
    }
  }

  for (const group of groups) list.appendChild(groupCard(group));
}

function groupCard(group) {
  const summary = groupSummary(group.list);
  const status = groupStatus(summary);
  const collapsed = isCollapsed(group.gid);
  const first = group.list[0];

  const card = makeEl('div', 'group-card');
  card.dataset.gid = group.gid;

  const head = makeEl('div', 'group-head');

  const toggle = makeEl('button', 'group-toggle', collapsed ? '▸' : '▾');
  toggle.type = 'button';
  toggle.title = collapsed ? '展开任务' : '收起任务';
  toggle.addEventListener('click', () => {
    setCollapsed(group.gid, !isCollapsed(group.gid));
    render();
  });

  const title = makeEl('div', 'group-title');
  const name = makeEl('span', 'group-name', `任务组 ${formatTime(first && first.createdAt, false) || group.gid}`);
  title.append(name, badge(status));
  const stats = makeEl('span', 'group-stat', groupStatsText(summary));
  title.appendChild(stats);
  title.addEventListener('click', () => {
    setCollapsed(group.gid, !isCollapsed(group.gid));
    render();
  });

  const actions = makeEl('div', 'group-actions');

  const refresh = makeEl('button', 'btn small', '刷新');
  refresh.type = 'button';
  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    await refreshTasks();
    refresh.disabled = false;
    toast('已刷新', 'success', 1500);
  });

  const del = makeEl('button', 'btn small danger', '删除任务组');
  del.type = 'button';
  del.addEventListener('click', () => deleteGroup(group));

  actions.append(refresh, del);
  head.append(toggle, title, actions);

  const progress = makeEl('div', 'group-progress');
  const bar = makeEl('div', 'bar');
  const fill = makeEl('div', `bar-fill ${status}`);
  fill.style.width = `${summary.pct}%`;
  bar.appendChild(fill);
  const pct = makeEl('span', 'pct-text', `${summary.pct}%`);
  const count = makeEl('span', 'group-count', `${summary.done + summary.failed}/${summary.total}`);
  progress.append(bar, pct, count);

  card.append(head, progress);

  if (!collapsed) {
    const body = makeEl('div', 'group-body');
    for (const task of group.list) body.appendChild(taskCard(task));
    card.appendChild(body);
  }

  return card;
}

function taskCard(task) {
  const card = makeEl('div', 'task-card');
  card.dataset.id = task.id;

  const top = makeEl('div', 'task-top');
  const name = makeEl('div', 'task-name', task.name || task.url);
  name.title = task.url;
  const stopping = Boolean(task.stopping && task.status === 'running');
  top.append(name, badge(task.status, stopping), makeEl('span', 'task-pct', `${taskPct(task)}%`));

  const meta = makeEl('div', 'task-meta');
  meta.append(
    makeEl('span', '', `任务ID：${task.id}`),
    makeEl('span', '', `线程：${task.threads}`),
    makeEl('span', '', `开始：${formatTime(task.startedAt) || '-'}`),
  );
  if (task.status === 'waiting' && task.queuePosition) {
    meta.appendChild(makeEl('span', '', `排队：第 ${task.queuePosition} 位`));
  }

  const progress = makeEl('div', 'task-progress');
  const bar = makeEl('div', 'bar');
  const fill = makeEl('div', `bar-fill ${task.status}`);
  fill.style.width = `${taskPct(task)}%`;
  bar.appendChild(fill);
  const seg = task.progress && task.progress.seg ? ` (${task.progress.seg})` : '';
  progress.append(bar, makeEl('span', 'pct-text', `${taskPct(task)}%${seg}`));

  card.append(top, meta, progress);

  if (task.status === 'done') {
    const out = makeEl('div', 'task-out');
    out.appendChild(document.createTextNode('保存位置：'));
    const code = makeEl('code', '', task.outDir || '');
    out.appendChild(code);
    if (task.files && task.files.length > 0) {
      const shown = task.files.slice(0, 5).join(', ');
      const extra = task.files.length > 5 ? ` 等 ${task.files.length} 个文件` : '';
      out.appendChild(document.createTextNode(`\n文件：${shown}${extra}`));
    }
    card.appendChild(out);
  } else if (task.status === 'failed' || task.status === 'stopped' || task.status === 'interrupted') {
    const err = makeEl('div', 'task-error', task.error || (stopping ? '正在停止…' : ''));
    if (task.error || stopping) card.appendChild(err);
  }

  const actions = makeEl('div', 'task-actions');

  const logBtn = makeEl('button', 'btn small', '查看日志');
  logBtn.type = 'button';
  logBtn.addEventListener('click', () => openLog(task));
  actions.appendChild(logBtn);

  const copyLogBtn = makeEl('button', 'btn small', '复制日志');
  copyLogBtn.type = 'button';
  copyLogBtn.addEventListener('click', () => copyLog(task.id));
  actions.appendChild(copyLogBtn);

  if (task.status === 'running' || task.status === 'waiting') {
    const stopBtn = makeEl('button', 'btn small stop', stopping ? '停止中…' : '停止');
    stopBtn.type = 'button';
    stopBtn.disabled = stopping;
    stopBtn.addEventListener('click', async () => {
      stopBtn.disabled = true;
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/stop`, { method: 'POST' });
        toast('已发送停止请求', 'success');
        await refreshTasks();
      } catch (err) {
        toast(err.message, 'error');
        stopBtn.disabled = false;
      }
    });
    actions.appendChild(stopBtn);
  }

  if (TERMINAL_STATUSES.includes(task.status) && task.status !== 'done') {
    const retryBtn = makeEl('button', 'btn small primary', '重试');
    retryBtn.type = 'button';
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      try {
        await api(`/api/tasks/${encodeURIComponent(task.id)}/retry`, { method: 'POST' });
        toast('已创建重试任务', 'success');
        await refreshTasks();
      } catch (err) {
        toast(err.message, 'error');
        retryBtn.disabled = false;
      }
    });
    actions.appendChild(retryBtn);
  }

  if (task.status === 'done' && task.outDir) {
    const copyPath = makeEl('button', 'btn small', '复制路径');
    copyPath.type = 'button';
    copyPath.addEventListener('click', () => copyText(task.outDir));
    actions.appendChild(copyPath);
  }

  const delBtn = makeEl('button', 'btn small danger', '移除任务');
  delBtn.type = 'button';
  delBtn.addEventListener('click', () => deleteTask(task));
  actions.appendChild(delBtn);

  card.appendChild(actions);

  return card;
}

// ---------------------------------------------------------------------------
// 新建任务
// ---------------------------------------------------------------------------

function parseLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;

  const index = text.indexOf('$');
  if (index > 0) {
    const name = text.slice(0, index).trim();
    let url = text.slice(index + 1).trim();
    const second = url.indexOf('$');
    if (second >= 0) url = url.slice(0, second).trim();
    return { name, url };
  }

  return { name: '', url: text };
}

function isValidUrl(url) {
  return /^https?:\/\/[^\s"'\\`$]+$/i.test(url);
}

function isValidName(name) {
  if (!name) return true;
  if (name.length > 200 || name === '.' || name === '..' || name.includes('..')) return false;
  return !/[/\\"$`*?:<>|]/.test(name);
}

function isValidFolder(folder) {
  if (!folder) return true;
  if (folder.length > 100 || folder === '.' || folder === '..' || folder.includes('..')) return false;
  return !/[/\\"$`*?:<>|]/.test(folder);
}

async function submit() {
  const errorEl = $('#formError');
  const startBtn = $('#startBtn');
  errorEl.hidden = true;

  const items = $('#urls').value
    .split('\n')
    .map(parseLine)
    .filter((item) => item !== null && item.url !== '');

  if (items.length === 0) {
    errorEl.textContent = '请至少输入一个 m3u8 地址';
    errorEl.hidden = false;
    return;
  }

  for (const item of items) {
    if (!isValidUrl(item.url)) {
      errorEl.textContent = `地址不合法：${item.url}`;
      errorEl.hidden = false;
      return;
    }
    if (!isValidName(item.name)) {
      errorEl.textContent = `保存名不合法：${item.name}`;
      errorEl.hidden = false;
      return;
    }
  }

  const threads = Math.min(Math.max(Number($('#threads').value) || 20, 1), 64);
  $('#threads').value = threads;

  const folder = $('#folderName').value.trim();
  if (!isValidFolder(folder)) {
    errorEl.textContent = '文件夹名包含非法字符（/ \\ " $ ` * ? : < > |）或 ..';
    errorEl.hidden = false;
    return;
  }

  const dir = $('#dirSelect').value;
  if (!dir) {
    errorEl.textContent = '没有可用的下载目录，请先在应用设置中授权';
    errorEl.hidden = false;
    return;
  }

  setBusy(startBtn, true, '正在创建…');

  try {
    const data = await api('/api/tasks', {
      method: 'POST',
      body: {
        urls: items,
        threads,
        dir,
        folder,
      },
    });

    $('#urls').value = '';
    if (data.gid) setCollapsed(data.gid, false);
    toast(`已创建 ${(data.tasks || []).length} 个任务`, 'success');
    await refreshTasks();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    setBusy(startBtn, false);
  }
}

// ---------------------------------------------------------------------------
// 任务操作
// ---------------------------------------------------------------------------

async function stopTask(task) {
  try {
    await api(`/api/tasks/${encodeURIComponent(task.id)}/stop`, { method: 'POST' });
    toast('已发送停止请求', 'success');
    await refreshTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function retryTask(task) {
  try {
    await api(`/api/tasks/${encodeURIComponent(task.id)}/retry`, { method: 'POST' });
    toast('已创建重试任务', 'success');
    await refreshTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function deleteTask(task) {
  const label = task.name || task.url;
  const ok = await confirmDialog({
    title: '移除任务',
    message: `确定移除「${label}」吗？\n只删除任务记录、日志和临时文件，不会删除已下载的视频。`,
    confirmText: '移除',
  });
  if (!ok) return;

  try {
    await api(`/api/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
    if (state.logTaskId === task.id) closeLog();
    toast('任务已移除', 'success');
    await refreshTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function deleteGroup(group) {
  const label = formatTime(group.list[0] && group.list[0].createdAt, false) || group.gid;
  const ok = await confirmDialog({
    title: '删除任务组',
    message: `确定删除任务组「${label}」吗？\n组内 ${group.list.length} 个任务会被停止并移除，不会删除已下载的视频。`,
    confirmText: '删除',
  });
  if (!ok) return;

  try {
    await api(`/api/groups/${encodeURIComponent(group.gid)}`, { method: 'DELETE' });
    if (state.logTaskId && group.list.some((task) => task.id === state.logTaskId)) closeLog();
    toast('任务组已删除', 'success');
    await refreshTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function clearFinished() {
  const ok = await confirmDialog({
    title: '清空已结束',
    message: '删除已完成 / 失败 / 已停止 / 已中断的任务记录、日志和临时文件。\n不会删除已下载的视频。',
    confirmText: '清空',
    danger: false,
  });
  if (!ok) return;

  try {
    const data = await api('/api/tasks/clear-finished', { method: 'POST' });
    toast(`已清理 ${data.removed || 0} 个任务`, 'success');
    await refreshTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function clearAll() {
  const ok = await confirmDialog({
    title: '清空全部任务',
    message: '将停止所有正在下载的任务，并删除全部任务记录、日志和临时文件。\n不会删除已下载的视频。确定继续吗？',
    confirmText: '全部清空',
  });
  if (!ok) return;

  try {
    const data = await api('/api/tasks/clear-all', { method: 'POST' });
    closeLog();
    toast(`已清空 ${data.removed || 0} 个任务`, 'success');
    await refreshTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------

function closeLog() {
  state.logTaskId = null;
  closeModal('logsModal');
  $('#logContent').textContent = '';
}

async function loadLog() {
  if (!state.logTaskId) return;
  const pre = $('#logContent');
  pre.textContent = '加载中…';

  try {
    const text = await apiText(`/api/tasks/${encodeURIComponent(state.logTaskId)}/log?lines=1000`);
    pre.textContent = text || '（暂无日志）';
    pre.scrollTop = pre.scrollHeight;
  } catch (err) {
    pre.textContent = `读取日志失败：${err.message}`;
  }
}

async function openLog(task) {
  state.logTaskId = task.id;
  $('#logsTitle').textContent = `任务日志：${task.name || task.url}`;
  openModal('logsModal');
  await loadLog();
}

async function copyLog(id) {
  try {
    const text = await apiText(`/api/tasks/${encodeURIComponent(id)}/log?lines=5000`);
    await copyText(text);
  } catch (err) {
    toast(`复制失败：${err.message}`, 'error');
  }
}

// ---------------------------------------------------------------------------
// 设置
// ---------------------------------------------------------------------------

function renderSystemInfo() {
  const box = $('#systemInfo');
  box.replaceChildren();

  const system = state.system;
  if (!system) {
    box.textContent = '加载中…';
    return;
  }

  const lines = [];
  const binary = system.binary || {};
  const ffmpeg = system.ffmpeg || {};

  const binaryLine = document.createElement('div');
  binaryLine.textContent = `N_m3u8DL-RE：${binary.archDir || '当前架构不支持'} · `;
  const binaryState = makeEl('span', binary.exists ? 'good' : 'bad', binary.exists ? '存在' : '缺失');
  binaryLine.appendChild(binaryState);
  lines.push(binaryLine);

  const pathLine = document.createElement('div');
  pathLine.textContent = `路径：${binary.path || '-'}`;
  lines.push(pathLine);

  const ffmpegLine = document.createElement('div');
  ffmpegLine.textContent = 'ffmpeg：';
  const ffmpegState = makeEl('span', ffmpeg.found ? 'good' : 'bad', ffmpeg.found ? '已检测到' : '未检测到');
  ffmpegLine.appendChild(ffmpegState);
  if (ffmpeg.found && ffmpeg.version) {
    ffmpegLine.appendChild(document.createTextNode(`（${ffmpeg.version}）`));
  } else {
    ffmpegLine.appendChild(document.createTextNode('（部分流可能需要 ffmpeg 合并）'));
  }
  lines.push(ffmpegLine);

  const envLine = document.createElement('div');
  envLine.textContent = `Node：${system.node} · 架构：${system.arch}`;
  lines.push(envLine);

  for (const line of lines) box.appendChild(line);
}

async function openSettings() {
  try {
    await loadDirs();
    await loadSystem();
  } catch (err) {
    toast(err.message, 'error');
    return;
  }

  const settings = state.settings || {};
  $('#defaultThreads').value = settings.defaultThreads || 20;
  $('#maxConcurrent').value = settings.maxConcurrent || 5;
  $('#refreshSeconds').value = settings.refreshSeconds || 2;
  fillDirSelect($('#defaultDir'), {
    includeAuto: true,
    selected: settings.defaultDir || '',
  });
  renderSystemInfo();
  $('#settingsError').hidden = true;
  openModal('settingsModal');
}

async function saveSettings(event) {
  event.preventDefault();

  const errorEl = $('#settingsError');
  const btn = $('#saveSettingsBtn');
  errorEl.hidden = true;

  const settings = {
    defaultThreads: Number($('#defaultThreads').value),
    maxConcurrent: Number($('#maxConcurrent').value),
    refreshSeconds: Number($('#refreshSeconds').value),
    defaultDir: $('#defaultDir').value,
  };

  const problems = [];
  if (!Number.isInteger(settings.defaultThreads) || settings.defaultThreads < 1 || settings.defaultThreads > 64) {
    problems.push('默认线程数必须是 1–64 的整数');
  }
  if (!Number.isInteger(settings.maxConcurrent) || settings.maxConcurrent < 1 || settings.maxConcurrent > 10) {
    problems.push('同时下载数必须是 1–10 的整数');
  }
  if (!Number.isInteger(settings.refreshSeconds) || settings.refreshSeconds < 1 || settings.refreshSeconds > 300) {
    problems.push('刷新间隔必须是 1–300 秒');
  }

  if (problems.length > 0) {
    errorEl.textContent = problems.join('\n');
    errorEl.hidden = false;
    return;
  }

  setBusy(btn, true, '保存中…');

  try {
    const data = await api('/api/settings', { method: 'PUT', body: { settings } });
    state.settings = data;
    setThreadsDefault(true);
    startPolling();
    await loadDirs();
    closeModal('settingsModal');
    render();
    toast('设置已保存', 'success');
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  } finally {
    setBusy(btn, false);
  }
}

// ---------------------------------------------------------------------------
// 事件绑定
// ---------------------------------------------------------------------------

function bindEvents() {
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#startBtn').addEventListener('click', submit);
  $('#refreshBtn').addEventListener('click', async () => {
    await refreshTasks();
    toast('已刷新', 'success', 1500);
  });
  $('#clearFinishedBtn').addEventListener('click', clearFinished);
  $('#clearAllBtn').addEventListener('click', clearAll);

  $('#urls').addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') submit();
  });

  $('#settingsForm').addEventListener('submit', saveSettings);

  $('#refreshLogBtn').addEventListener('click', loadLog);
  $('#copyLogBtn').addEventListener('click', () => {
    if (state.logTaskId) copyLog(state.logTaskId);
  });

  document.addEventListener('click', (event) => {
    const closer = event.target.closest('[data-close]');
    if (closer) closeModal(closer.dataset.close);
  });

  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (event) => {
      if (event.target !== backdrop) return;
      if (backdrop.id === 'confirmModal') finishConfirm(false);
      else closeModal(backdrop.id);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeTopModal();
  });

  $('#confirmOk').addEventListener('click', () => finishConfirm(true));
  $('#confirmCancel').addEventListener('click', () => finishConfirm(false));

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshTasks();
  });

  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]');
    if (Array.isArray(saved)) state.collapsed = new Set(saved);
  } catch (err) {
    state.collapsed = new Set();
  }
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

async function init() {
  bindEvents();

  try {
    const [system, dirsPayload, tasksPayload] = await Promise.all([
      api('/api/system/info'),
      api('/api/dirs'),
      api('/api/tasks'),
    ]);

    state.system = system;
    state.dirs = Array.isArray(dirsPayload.dirs) ? dirsPayload.dirs : [];
    state.defaultDir = dirsPayload.defaultDir || '';
    state.settings = dirsPayload.settings || await api('/api/settings');
    state.tasks = Array.isArray(tasksPayload.tasks) ? tasksPayload.tasks : [];
    state.summary = tasksPayload.summary || null;

    $('#appVersion').textContent = `v${system.version}`;
    $('#footerInfo').textContent = `Node ${system.node} · ${system.arch}`;

    fillDirSelects();
    setThreadsDefault();
    renderSystemInfo();
    render();
    startPolling();
  } catch (err) {
    toast(`初始化失败：${err.message}`, 'error', 6000);
  }
}

init();
