/**
 * 弹窗居中 + 富文本粘贴文件/截图落盘与标签交互 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 覆盖验收文档 docs/验收/2026-12-18-弹窗居中与富文本文件粘贴-验收文档.md 的 M / P / H / A 与回归项：
 *   M-01..10 单元格五列弹窗 / 记事本 / 详情 / 其它弹窗上下左右居中、小视口、最大化
 *   P-01..14 粘贴（快捷键 / 右键式同一 paste 事件）截图与文件 → 项目专属文件夹 → 元数据不再内嵌 base64
 *             → 链接标签（存储名+后缀）→ 同名去重 / 多文件 / 失败回滚 / 刷新保持 / 记事本 / 删除清理 / 迁移导出
 *   H-01..10 图片标签 hover 缩略图 + 点击原图弹窗（Esc 仅关预览）；文件标签 hover 信息且点击无动作；
 *             只读详情与旧 <span data-attachment> 兼容；深色模式与英文短语
 *   A-01..11 上传接口归属校验、目录隔离、did/业务编号唯一、鉴权、路径清洗、20MB 上限、统计、导出/导入/备份、附件定位
 *
 * 用法：node docs/tools/verify-modal-files.mjs [chromePath]
 * 结果：docs/验收/验收结果-2026-12-18-弹窗与粘贴.json + 截图 docs/验收/弹窗-*.png / 粘贴-*.png
 * 全程使用临时 PD_HOME / DATA 目录（种子：data/backups/db-2026-12-18.json），不触碰用户真实数据。
 */
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHROME = process.argv[2] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-18-弹窗与粘贴.json');
const SHOT_PREFIX = process.env.PD_VERIFY_PREFIX || '';
const PORT = Number(process.env.PD_VERIFY_PORT || 42841);
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9371);
const PROJECT_ID = 12;
const TMP = mkdtempSync(join(tmpdir(), 'pd-modal-files-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = {
  startedAt: new Date().toISOString(),
  environment: { port: PORT, home: HOME, seed: SEED_FILE, chrome: CHROME },
  assertions: [],
  screenshots: [],
  evidence: {},
  fatal: null,
};
const assert = (id, name, pass, detail) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};

async function waitFor(fn, timeout = 8000, interval = 120, label = 'condition') {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 180)}）`);
}

/* ------------------------------------------------------------------ CDP */

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let id = 0;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id === undefined) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });
  return {
    ready: new Promise((resolve) => ws.addEventListener('open', resolve)),
    close: () => ws.close(),
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const mid = ++id;
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params }));
      }),
  };
}

let cdp = null;
let host = null;
let chrome = null;
let BASE = '';
let RUNTIME = null;
let ACCOUNT_TOKEN = '';
let ACCOUNT_ID = '';
let AUTH_HEADERS = {};

async function ev(expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(
      `EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 140)}`,
    );
  }
  return result.result.value;
}
async function evJson(expression) {
  const raw = await ev(`Promise.resolve(${expression}).then((value) => JSON.stringify(value))`);
  return raw === undefined ? undefined : JSON.parse(raw);
}
// 返回 Promise 的表达式经 evJson 统一等待后取 JSON
async function shot(name) {
  const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ROOT, 'docs', '验收', SHOT_PREFIX + name), Buffer.from(data.data, 'base64'));
  results.screenshots.push(name);
}
async function setViewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}
async function moveMouse(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
}
async function mouseClick(x, y) {
  await moveMouse(x, y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
async function mouseDblClick(x, y) {
  await moveMouse(x, y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 });
}
async function pressKey(key) {
  const map = { Escape: { code: 'Escape', vk: 27 }, Enter: { code: 'Enter', vk: 13 } };
  const info = map[key] ?? { code: key, vk: 0 };
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', {
      type,
      key,
      code: info.code,
      windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk,
    });
  }
}
async function locate(selector, options = {}) {
  const { index = 0, text = null } = options;
  const raw = await ev(`(() => {
    let els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    ${text ? `els = els.filter((el) => (el.textContent || '').includes(${JSON.stringify(text)}));` : ''}
    const el = els[${index}];
    if (!el) return JSON.stringify(null);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom, text: (el.textContent || '').trim().slice(0, 60) });
  })()`);
  return raw && raw !== 'null' ? JSON.parse(raw) : null;
}
async function click(selector, options) {
  const pos = await waitFor(() => locate(selector, options), 7000, 100, `元素 ${selector}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await mouseClick(pos.x, pos.y);
  return pos;
}
async function dblclick(selector, options) {
  const pos = await waitFor(() => locate(selector, options), 7000, 100, `元素 ${selector}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await mouseDblClick(pos.x, pos.y);
  return pos;
}
async function clearSnapshotCache() {
  await ev(`(() => {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('promptdesk.cache.')) localStorage.removeItem(k);
    }
    return true;
  })()`).catch(() => undefined);
}
async function waitForPage(path, readyExpr = `document.readyState === 'complete' && !!document.querySelector('[data-app-content]')`, timeout = 14000) {
  await clearSnapshotCache();
  await cdp.send('Page.navigate', { url: `${BASE}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), timeout, 150, `页面加载 ${path}`);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, `页面就绪 ${path}`);
  await sleep(300);
}
async function reloadAndWait(readyExpr = `document.readyState === 'complete' && !!document.querySelector('[data-app-content]')`, timeout = 14000) {
  await clearSnapshotCache();
  await cdp.send('Page.reload');
  await sleep(200);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, '页面重载');
  await sleep(300);
}
const CELL_DIALOG = '[data-slot="dialog-content"][data-cell-editor]';
const NOTEBOOK_DIALOG = '[role="dialog"][aria-modal="false"][aria-label^="编辑"]';
const DETAIL_DIALOG = '[role="dialog"][data-prompt-detail-dialog]';

async function measureCenter(selector) {
  return evJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      role: el.getAttribute('role'),
      label: el.getAttribute('aria-label'),
      left: Math.round(r.left * 10) / 10,
      top: Math.round(r.top * 10) / 10,
      right: Math.round(r.right * 10) / 10,
      bottom: Math.round(r.bottom * 10) / 10,
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
      dx: Math.round(Math.abs((r.left + r.right) / 2 - innerWidth / 2) * 10) / 10,
      dy: Math.round(Math.abs((r.top + r.bottom) / 2 - innerHeight / 2) * 10) / 10,
      vw: innerWidth,
      vh: innerHeight,
    };
  })()`);
}
const centeredOk = (rect, tolerance = 1) =>
  Boolean(rect && rect.dx <= tolerance && rect.dy <= tolerance && rect.left >= -0.5 && rect.top >= -0.5 && rect.right <= rect.vw + 0.5 && rect.bottom <= rect.vh + 0.5);

async function waitCellDialog(timeout = 7000) {
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(CELL_DIALOG)})`), timeout, 100, '单元格弹窗出现');
  await sleep(280);
  return measureCenter(CELL_DIALOG);
}
async function waitCellDialogClosed(timeout = 6000) {
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(CELL_DIALOG)})`), timeout, 100, '单元格弹窗关闭');
  await sleep(120);
}
async function closeCellDialog() {
  await click(`${CELL_DIALOG} button[aria-label="关闭"]`);
  await waitCellDialogClosed();
}
async function waitForPageWithTempRow() {
  await waitForPage(
    `/projects/${PROJECT_ID}`,
    `!!document.querySelector('[data-cell="__TEMP_ID__-module"]')`.replace('__TEMP_ID__', String(tempPrompt.id)),
  );
}

/* ------------------------------------------------------------------ API / 文件 */

async function api(path, options = {}) {
  const { method = 'GET', body, headers } = options;
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...AUTH_HEADERS,
      ...(headers || {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: res.status, body: payload };
}
async function apiUpload({ promptId, projectId, notebookId, name, mime, buffer, extraHeaders = null }) {
  const params = new URLSearchParams();
  if (promptId !== undefined) params.set('prompt_id', String(promptId));
  if (projectId !== undefined) params.set('project_id', String(projectId));
  if (notebookId !== undefined) params.set('notebook_id', String(notebookId));
  if (name !== undefined) params.set('name', name);
  if (mime !== undefined) params.set('mime', mime);
  const res = await fetch(`${BASE}/api/files?${params.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...(extraHeaders === null ? AUTH_HEADERS : extraHeaders),
    },
    body: buffer,
  });
  const text = await res.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: res.status, body: payload };
}
const readDb = () => JSON.parse(readFileSync(join(DATA_DIR, 'db.json'), 'utf8'));
const diskPath = (relative) => join(DATA_DIR, ...String(relative).split('/'));
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const base64 = (buffer) => Buffer.from(buffer).toString('base64');
const PF_CODE = /^PF-\d{6}$/;
const DID_RE = /^fil_[0-9a-f]{24}$/;

let tempPrompt = null;
let tempProject = null;
let tempNotebook = null;
let tempGlobalNotebook = null;
let imageRecord = null;
let fileRecord = null;
let rightClickRecord = null;

async function waitDbFile(predicate, timeout = 8000) {
  return waitFor(() => {
    const db = readDb();
    return db.prompt_files.find(predicate) || null;
  }, timeout, 150, '等待 prompt_files 记录');
}
async function waitPromptContent(promptId, predicate, timeout = 9000) {
  return waitFor(async () => {
    const res = await api(`/projects/${PROJECT_ID}/prompts`);
    const row = (res.body || []).find((item) => item.id === promptId);
    return row && predicate(row) ? row : null;
  }, timeout, 220, '等待提示词内容自动保存');
}

/* ------------------------------------------------------------------ 页面内粘贴辅助 */

async function dispatchSyntheticPaste(specs, { text = null, targetSelector = `${CELL_DIALOG} .rt-content` } = {}) {
  return evJson(`(async () => {
    const specs = ${JSON.stringify(specs)};
    async function makeFile(spec) {
      if (spec.png) {
        const canvas = document.createElement('canvas');
        canvas.width = spec.png.w; canvas.height = spec.png.h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = spec.png.color || '#006b73';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#ffffff';
        ctx.font = '16px sans-serif';
        ctx.fillText(spec.png.label || 'PNG', 10, 28);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        return new File([blob], spec.name, { type: 'image/png' });
      }
      return new File([spec.text ?? ''], spec.name, { type: spec.type || 'application/octet-stream' });
    }
    const target = document.querySelector(${JSON.stringify(targetSelector)});
    if (!target) return { ok: false, error: 'editor target not found' };
    target.focus();
    const dt = new DataTransfer();
    const textValue = ${JSON.stringify(text)};
    if (textValue !== null) dt.setData('text/plain', textValue);
    for (const spec of specs) dt.items.add(await makeFile(spec));
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    target.dispatchEvent(event);
    return { ok: true, defaultPrevented: event.defaultPrevented, target: target.className };
  })()`);
}

async function tagSnapshot(scopeSelector = `${CELL_DIALOG} .rt-content`) {
  return evJson(`(() => {
    const root = document.querySelector(${JSON.stringify(scopeSelector)});
    if (!root) return [];
    return [...root.querySelectorAll('[data-attachment]')].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || '').trim(),
        href: el.getAttribute('href'),
        dataUrl: el.getAttribute('data-url'),
        file: Number(el.getAttribute('data-file') || 0),
        kind: el.getAttribute('data-kind'),
        name: el.getAttribute('data-name'),
        mime: el.getAttribute('data-mime'),
        path: el.getAttribute('data-path'),
        code: el.getAttribute('data-code'),
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    });
  })()`);
}
async function waitTagCount(expected, scopeSelector = `${CELL_DIALOG} .rt-content`, timeout = 9000) {
  const tagSelector = `${scopeSelector} [data-attachment]`;
  await waitFor(
    () => ev(`document.querySelectorAll(${JSON.stringify(tagSelector)}).length === ${expected}`),
    timeout,
    150,
    `标签数量 ${expected}`,
  );
  await sleep(120);
  return tagSnapshot(scopeSelector);
}

/* ------------------------------------------------------------------ 主流程 */

try {
  /* 1. 隔离数据目录 + 种子 */
  mkdirSync(DATA_DIR, { recursive: true });
  copyFileSync(SEED_FILE, join(DATA_DIR, 'db.json'));
  host = spawn(process.execPath, ['server/local-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PD_HOME: HOME, PORT: String(PORT), PD_NO_BROWSER: '1', PD_REVEAL_DRY_RUN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let hostOutput = '';
  host.stdout.on('data', (chunk) => (hostOutput += chunk.toString('utf8')));
  host.stderr.on('data', (chunk) => (hostOutput += chunk.toString('utf8')));
  RUNTIME = await waitFor(() => {
    const file = join(HOME, 'runtime.json');
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }, 20000, 150, 'runtime.json');
  if (RUNTIME.port !== PORT) throw new Error(`验收需要固定端口 ${PORT}，实际 ${RUNTIME.port}：${hostOutput.slice(-240)}`);

  /* 2. 登录（首个账号接管种子数据） */
  const codeRes = await fetch(`${BASE || RUNTIME.origin}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email: 'owner@example.com' }),
  });
  const codeBody = await codeRes.json();
  const loginRes = await fetch(`${RUNTIME.origin}/api/auth/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email: 'owner@example.com', code: codeBody.code }),
  });
  const login = await loginRes.json();
  if (!loginRes.ok || !login.token) throw new Error(`登录失败：${JSON.stringify(login)}`);
  ACCOUNT_TOKEN = login.token;
  ACCOUNT_ID = login.account?.id ?? login.profile?.owner_id ?? '';
  BASE = RUNTIME.origin;
  AUTH_HEADERS = { 'x-pd-key': RUNTIME.key, 'x-pd-account': ACCOUNT_TOKEN };
  const ENTRY_URL = `${BASE}/?key=${encodeURIComponent(RUNTIME.key)}`;

  const projectList = (await api('/projects')).body || [];
  if (!projectList.some((p) => p.id === PROJECT_ID)) throw new Error('种子数据缺少项目 12');

  /* 3. 创建临时资源（测试结束删除） */
  tempProject = (await api('/projects', { method: 'POST', body: { name: '验收临时项目-附件隔离' } })).body;
  tempPrompt = (await api(`/projects/${PROJECT_ID}/prompts`, { method: 'POST', body: { sort_order: 999 } })).body;
  tempNotebook = (await api(`/projects/${PROJECT_ID}/notebooks`, { method: 'POST', body: { name: '验收临时记事本' } })).body;
  tempGlobalNotebook = (await api('/notebooks/global', { method: 'POST', body: { name: '验收临时全局记事本' } })).body;
  if (!tempProject?.id || !tempPrompt?.id || !tempNotebook?.id || !tempGlobalNotebook?.id) {
    throw new Error('创建临时验收资源失败');
  }

  /* 4. 启动 Chrome + CDP */
  const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-modal-'));
  chrome = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--no-proxy-server',
    '--proxy-bypass-list=*',
    '--hide-scrollbars',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--window-size=1600,900',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    ENTRY_URL,
  ]);
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).ok;
    } catch {
      return false;
    }
  }, 15000, 250, 'CDP 调试端口');
  const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = list.find((item) => item.type === 'page');
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.bringToFront').catch(() => undefined);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(ACCOUNT_TOKEN)}); } catch (e) {}
      window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  });
  await setViewport(1600, 900);
  await cdp.send('Page.navigate', { url: ENTRY_URL });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-app-shell], [data-login-gate], [data-app-content]')`).catch(() => false), 15000, 150, '入口会话 Cookie');

  /* ================================================================ R1 弹窗居中 */
  await waitForPageWithTempRow();

  const fieldSpecs = [
    { key: 'module', label: '模块', width: 293 },
    { key: 'content', label: '提示词内容', width: 880 },
    { key: 'refined_summary', label: '提炼总结', width: 880 },
    { key: 'tool', label: '使用工具', width: 293 },
    { key: 'model', label: '使用模型', width: 293 },
  ];
  for (const spec of fieldSpecs) {
    await dblclick(`[data-cell="${tempPrompt.id}-${spec.key}"]`);
    const rect = await waitCellDialog();
    if (spec.key === 'content') await shot('弹窗-01-单元格内容弹窗居中.png');
    assert(
      `M-01-${spec.key}`,
      `双击「${spec.label}」单元格：弹窗在页面中上下左右居中且宽度 ${spec.width}px`,
      rect && rect.role === 'dialog' && rect.label === `编辑${spec.label}` && centeredOk(rect) && Math.abs(rect.width - spec.width) <= 2,
      rect,
    );
    await closeCellDialog();
  }

  // M-02 记事本弹窗居中（默认尺寸）
  await click('[data-notebooks-bar] button', { text: tempNotebook.name });
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗打开');
  await sleep(300);
  const notebookRect = await measureCenter(NOTEBOOK_DIALOG);
  assert(
    'M-02',
    '记事本弹窗（默认尺寸）在页面中上下左右居中，宽度 880px',
    centeredOk(notebookRect) && Math.abs(notebookRect.width - 880) <= 1,
    notebookRect,
  );
  await shot('弹窗-02-记事本弹窗居中.png');

  // M-05 记事本最大化（四边 44px 对称居中）与还原
  await click(`${NOTEBOOK_DIALOG} button[aria-label="最大化"]`);
  await sleep(300);
  const maximized = await measureCenter('[role="dialog"][aria-modal="true"][aria-label^="编辑"]');
  assert(
    'M-05',
    '记事本最大化四边 44px 对称居中，还原后恢复居中与尺寸',
    maximized &&
      Math.abs(maximized.left - 44) <= 1 && Math.abs(maximized.top - 44) <= 1 &&
      Math.abs(maximized.right - (maximized.vw - 44)) <= 1 && Math.abs(maximized.bottom - (maximized.vh - 44)) <= 1 &&
      centeredOk(maximized),
    maximized,
  );
  await click('[role="dialog"][aria-modal="true"][aria-label^="编辑"] button[aria-label="还原"]');
  await sleep(300);
  const restored = await measureCenter(NOTEBOOK_DIALOG);
  assert('M-05b', '记事本还原后回到上下左右居中', centeredOk(restored) && Math.abs(restored.width - 880) <= 1, restored);

  // M-02b 保存自定义尺寸后仍居中
  await click(`${NOTEBOOK_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗关闭');
  await api(`/notebooks/${tempNotebook.id}`, { method: 'PATCH', body: { panel_width: 700, panel_height: 500 } });
  await waitForPageWithTempRow();
  await click('[data-notebooks-bar] button', { text: tempNotebook.name });
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗重新打开');
  await sleep(300);
  const notebookCustom = await measureCenter(NOTEBOOK_DIALOG);
  assert(
    'M-02b',
    '记事本弹窗按保存尺寸 700×500 渲染且仍上下左右居中',
    centeredOk(notebookCustom) && Math.abs(notebookCustom.width - 700) <= 1 && Math.abs(notebookCustom.height - 500) <= 1,
    notebookCustom,
  );
  await click(`${NOTEBOOK_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗关闭');
  await api(`/notebooks/${tempNotebook.id}`, { method: 'PATCH', body: { panel_width: null, panel_height: null } });

  // M-04 其它弹窗居中
  // 整条编辑弹窗（shadcn Dialog）
  await waitForPageWithTempRow();
  const rowAction = async (id, text) => {
    const pos = await evJson(`(() => {
      const row = document.querySelector('[data-prompt-row="${id}"]');
      if (!row) return null;
      const want = ${JSON.stringify(text)};
      const btn = want === '更多' || want === 'More'
        ? row.querySelector('[data-prompt-more]')
        : [...row.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === want);
      if (!btn) return null;
      btn.scrollIntoView({ block: 'center', inline: 'center' });
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pos) throw new Error(`行操作按钮未找到：${text}`);
    await mouseClick(pos.x, pos.y);
  };
  await ev(`document.querySelector('[data-prompt-row="${tempPrompt.id}"]')?.scrollIntoView({ block: 'center' })`);
  await sleep(150);
  await rowAction(tempPrompt.id, '更多');
  await sleep(180);
  await click('[data-prompt-action="edit"]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][data-slot="dialog-content"]:not([data-cell-editor])')`), 6000, 100, '整条编辑弹窗');
  await sleep(280);
  const editRect = await measureCenter('[role="dialog"][data-slot="dialog-content"]:not([data-cell-editor])');
  assert('M-04-edit', '整条编辑弹窗（shadcn Dialog）上下左右居中', centeredOk(editRect), editRect);
  await pressKey('Escape');
  await waitFor(() => ev(`!document.querySelector('[role="dialog"][data-slot="dialog-content"]:not([data-cell-editor])')`), 5000, 100, '整条编辑弹窗关闭');

  // 行操作删除确认弹窗居中（取消）
  await rowAction(tempPrompt.id, '更多');
  await sleep(180);
  await click('[data-prompt-action="delete"]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][aria-label="确认删除提示词"]')`), 5000, 100, '删除确认弹窗');
  await sleep(320);
  const deleteConfirmRect = await measureCenter('[role="dialog"][aria-label="确认删除提示词"]');
  assert('M-04-delete', '行删除确认弹窗上下左右居中', centeredOk(deleteConfirmRect, 2), deleteConfirmRect);
  await click('[role="dialog"][aria-label="确认删除提示词"] button', { text: '取消' });
  await waitFor(() => ev(`!document.querySelector('[role="dialog"][aria-label="确认删除提示词"]')`), 5000, 100, '删除确认关闭');

  // 新建项目弹窗居中
  await waitForPage('/projects', `!!document.querySelector('[data-action="new-project"]')`);
  await click('[data-action="new-project"]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '新建项目弹窗');
  await sleep(280);
  const newProjectRect = await measureCenter('[data-slot="dialog-content"]');
  assert('M-04-project', '新建项目弹窗（shadcn Dialog）上下左右居中', centeredOk(newProjectRect), newProjectRect);
  await pressKey('Escape');
  await waitFor(() => ev(`!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '新建项目弹窗关闭');

  // 数据页确认弹窗居中
  await waitForPage('/data', `!!document.querySelector('[data-action="quit-client"]')`);
  await click('[data-action="quit-client"]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '关闭服务确认弹窗');
  await sleep(280);
  const dataDialogRect = await measureCenter('[data-slot="dialog-content"]');
  assert('M-04-data', '数据与备份页确认弹窗上下左右居中', centeredOk(dataDialogRect), dataDialogRect);
  await click('[data-slot="dialog-content"] button', { text: '取消' });
  await waitFor(() => ev(`!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '数据页弹窗关闭');

  // 后台账号页弹窗居中
  await waitForPage('/admin/accounts', `!!document.querySelector('.padmin-root') && (document.body.innerText || '').includes('用户账号')`);
  await click('.padmin-root button', { text: '查看' });
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"]')`), 5000, 100, '后台详情弹窗');
  await sleep(320);
  const adminDialogRect = await measureCenter('[role="dialog"]');
  assert('M-04-admin', '后台账号详情弹窗上下左右居中', centeredOk(adminDialogRect), adminDialogRect);
  await click('[role="dialog"] button[title="关闭"]');
  await waitFor(() => ev(`!document.querySelector('[role="dialog"]')`), 5000, 100, '后台弹窗关闭');

  /* ================================================================ 粘贴：截图 / 文件 → 项目文件夹 */
  await waitForPageWithTempRow();
  await dblclick(`[data-cell="${tempPrompt.id}-content"]`);
  await waitCellDialog();
  await click(`${CELL_DIALOG} .rt-content`);
  await sleep(200);

  // P-01 优先尝试真实系统剪贴板 + Ctrl+V；无头环境不可用时退化为同一 paste 事件并如实记录
  let shortcutMethod = 'synthetic-paste-event';
  let shortcutTagInfo = null;
  try {
    await cdp.send('Browser.grantPermissions', {
      origin: BASE,
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    }).catch(() => undefined);
    const clip = await evJson(`(async () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 160; canvas.height = 90;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#006b73'; ctx.fillRect(0, 0, 160, 90);
        ctx.fillStyle = '#ffffff'; ctx.font = '16px sans-serif'; ctx.fillText('Shortcut PNG', 10, 30);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return { ok: true, size: blob.size };
      } catch (error) {
        return { ok: false, error: String(error?.message || error) };
      }
    })()`);
    if (clip.ok) {
      await click(`${CELL_DIALOG} .rt-content`);
      await sleep(150);
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        modifiers: 2,
        key: 'v',
        code: 'KeyV',
        windowsVirtualKeyCode: 86,
        nativeVirtualKeyCode: 86,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        modifiers: 2,
        key: 'v',
        code: 'KeyV',
        windowsVirtualKeyCode: 86,
        nativeVirtualKeyCode: 86,
      });
      try {
        await waitFor(() => ev(`document.querySelectorAll('${CELL_DIALOG} .rt-content [data-attachment]').length > 0`), 6000, 200, 'Ctrl+V 粘贴');
        shortcutMethod = 'real-ctrl-v';
      } catch {
        shortcutMethod = 'synthetic-paste-event';
      }
    }
  } catch {
    shortcutMethod = 'synthetic-paste-event';
  }
  if (shortcutMethod !== 'real-ctrl-v') {
    const pasteResult = await dispatchSyntheticPaste([
      { name: 'Clipboard_Screenshot.png', png: { w: 160, h: 90, color: '#006b73', label: 'Shortcut PNG' } },
    ]);
    results.evidence.p01PasteEvent = pasteResult;
  }
  await waitTagCount(1);
  await sleep(450);
  let tags = await tagSnapshot();
  shortcutTagInfo = tags[0];
  const imgId = Number(shortcutTagInfo.file);
  imageRecord = await waitDbFile((file) => file.id === imgId);
  results.evidence.p01PasteMethod = shortcutMethod;
  const imageDisk = diskPath(imageRecord.storage_path);
  const imageBytes = existsSync(imageDisk) ? readFileSync(imageDisk) : Buffer.alloc(0);
  const imageRawRes = await fetch(`${BASE}/api/files/${imgId}/raw`, { headers: AUTH_HEADERS });
  const imageRawBytes = Buffer.from(await imageRawRes.arrayBuffer());
  const imageMetaRes = await api(`/files/${imgId}`);
  // ProseMirror 会在行内 atom 旁插入 <img class="ProseMirror-separator">（无 src，仅光标占位），不算内联图片
  const noInlineImg = await ev(`document.querySelectorAll('${CELL_DIALOG} .rt-content img:not(.ProseMirror-separator)').length`);
  const inlineImgsHtml = await evJson(`[...document.querySelectorAll('${CELL_DIALOG} .rt-content img:not(.ProseMirror-separator)')].map((img) => img.outerHTML.slice(0, 220))`);
  results.evidence.p01InlineImgs = inlineImgsHtml;
  assert(
    'P-01',
    `粘贴 PNG 截图：落盘到项目专属文件夹并生成链接标签（触发方式：${shortcutMethod === 'real-ctrl-v' ? '真实剪贴板 Ctrl+V' : 'ClipboardEvent paste'}）`,
    Boolean(imageRecord) &&
      imageRecord.project_id === PROJECT_ID &&
      imageRecord.prompt_id === tempPrompt.id &&
      imageRecord.kind === 'image' &&
      imageRecord.mime === 'image/png' &&
      imageRecord.name.toLowerCase().endsWith('.png') &&
      imageRecord.folder === `projects/${PROJECT_ID}/files` &&
      imageRecord.storage_path === `projects/${PROJECT_ID}/files/${basename(imageRecord.name)}` &&
      DID_RE.test(imageRecord.did) && PF_CODE.test(imageRecord.code) &&
      Boolean(imageRecord.created_at) && Boolean(imageRecord.updated_at) &&
      existsSync(imageDisk) && imageBytes.length === imageRecord.size && sha256(imageBytes) === sha256(imageRawBytes) &&
      imageRawRes.status === 200 && imageRawRes.headers.get('content-type') === 'image/png' &&
      imageMetaRes.status === 200 && imageMetaRes.body?.storage_path === imageRecord.storage_path,
    {
      method: shortcutMethod,
      record: imageRecord,
      diskExists: existsSync(imageDisk),
      diskSize: imageBytes.length,
      rawStatus: imageRawRes.status,
      inlineImgsHtml,
    },
  );
  assert(
    'P-01-label',
    '标签为 <a data-attachment> 链接：文本等于存储文件名+后缀，href 指向原始文件链接，正文无内联图片',
    shortcutTagInfo.tag === 'a' &&
      shortcutTagInfo.text === imageRecord.name &&
      shortcutTagInfo.href === `/api/files/${imgId}/raw` &&
      shortcutTagInfo.dataUrl === `/api/files/${imgId}/raw` &&
      shortcutTagInfo.kind === 'image' &&
      shortcutTagInfo.name === imageRecord.name &&
      shortcutTagInfo.path === imageRecord.storage_path &&
      shortcutTagInfo.code === imageRecord.code &&
      noInlineImg === 0,
    { tag: shortcutTagInfo, inlineImages: noInlineImg, recordName: imageRecord.name },
  );
  const tagBox = await evJson(`(() => {
    const el = document.querySelector('${CELL_DIALOG} .rt-content [data-attachment]');
    if (!el) return null;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const p = el.closest('p') || el.parentElement;
    const ps = getComputedStyle(p);
    return {
      paddingTop: s.paddingTop, paddingRight: s.paddingRight, paddingBottom: s.paddingBottom, paddingLeft: s.paddingLeft,
      verticalAlign: s.verticalAlign,
      height: Math.round(r.height * 10) / 10,
      width: Math.round(r.width * 10) / 10,
      parentLineHeight: ps.lineHeight,
      parentFontSize: ps.fontSize,
      top: Math.round(r.top * 10) / 10,
      bottom: Math.round(r.bottom * 10) / 10,
    };
  })()`);
  assert(
    'P-01-style',
    '标签内边距四周均为 2px；vertical-align:text-bottom 让标签底边与同行文字底部对齐（不再偏上）',
    tagBox &&
      tagBox.paddingTop === '2px' && tagBox.paddingRight === '2px' &&
      tagBox.paddingBottom === '2px' && tagBox.paddingLeft === '2px' &&
      tagBox.verticalAlign === 'text-bottom',
    tagBox,
  );
  const savedWithImage = await waitPromptContent(tempPrompt.id, (row) => row.content.includes(`/api/files/${imgId}/raw`));
  assert(
    'P-01-save',
    '自动保存后提示词 content 含 <a data-attachment> 标签与 /api/files/:id/raw 链接（不再内联 base64）',
    savedWithImage.content.includes('data-attachment') &&
      savedWithImage.content.includes(`href="/api/files/${imgId}/raw"`) &&
      !savedWithImage.content.includes('data:image/'),
    { snippet: savedWithImage.content.slice(0, 260) },
  );

  // P-04 右键式粘贴（同一 paste 事件路径）：命名 PNG
  const rcPaste = await dispatchSyntheticPaste([
    { name: '右键粘贴.png', png: { w: 80, h: 60, color: '#7c3aed', label: 'Right' } },
  ]);
  await waitTagCount(2);
  await sleep(300);
  tags = await tagSnapshot();
  rightClickRecord = await waitDbFile((file) => file.name === '右键粘贴.png');
  assert(
    'P-04',
    '右键菜单式粘贴（同一 paste 事件）同样识别图片并落盘插入标签',
    rcPaste.ok === true && rcPaste.defaultPrevented === true &&
      rightClickRecord?.kind === 'image' && rightClickRecord?.prompt_id === tempPrompt.id &&
      tags[1].text === '右键粘贴.png' && existsSync(diskPath(rightClickRecord.storage_path)),
    { pasteEvent: rcPaste, record: rightClickRecord, tagText: tags[1]?.text },
  );

  // P-02 普通文件
  const txtV1 = '验收文件内容 v1\n第二行';
  const filePaste = await dispatchSyntheticPaste([{ name: '验收说明.txt', type: 'text/plain', text: txtV1 }]);
  await waitTagCount(3);
  await sleep(300);
  tags = await tagSnapshot();
  fileRecord = await waitDbFile((file) => file.name === '验收说明.txt');
  assert(
    'P-02',
    '粘贴普通文件：落盘到同一项目文件夹，kind=file，标签文本为存储文件名+后缀',
    filePaste.defaultPrevented === true &&
      fileRecord?.kind === 'file' && fileRecord?.mime === 'text/plain' &&
      fileRecord?.prompt_id === tempPrompt.id && fileRecord?.project_id === PROJECT_ID &&
      tags[2].tag === 'a' && tags[2].text === '验收说明.txt' && tags[2].href === `/api/files/${fileRecord.id}/raw` &&
      existsSync(diskPath(fileRecord.storage_path)) &&
      readFileSync(diskPath(fileRecord.storage_path), 'utf8') === txtV1,
    { record: fileRecord, tag: tags[2] },
  );

  // P-05 同名去重
  const txtV2 = '验收文件内容 v2（同名）';
  await dispatchSyntheticPaste([{ name: '验收说明.txt', type: 'text/plain', text: txtV2 }]);
  await waitTagCount(4);
  await sleep(300);
  tags = await tagSnapshot();
  const fileDupRecord = await waitDbFile((file) => file.id !== fileRecord.id && file.name === '验收说明 (2).txt');
  assert(
    'P-05',
    '同名文件再次粘贴：存储名递增为「验收说明 (2).txt」，磁盘两份文件与标签一致',
    fileDupRecord?.prompt_id === tempPrompt.id &&
      fileDupRecord?.kind === 'file' && PF_CODE.test(fileDupRecord.code) && fileDupRecord.code !== fileRecord.code &&
      didsUnique([imageRecord.did, rightClickRecord.did, fileRecord.did, fileDupRecord.did]) &&
      tags[3].text === '验收说明 (2).txt' &&
      existsSync(diskPath(fileRecord.storage_path)) &&
      existsSync(diskPath(fileDupRecord.storage_path)) &&
      readFileSync(diskPath(fileRecord.storage_path), 'utf8') === txtV1 &&
      readFileSync(diskPath(fileDupRecord.storage_path), 'utf8') === txtV2,
    { first: fileRecord.name, second: fileDupRecord?.name, diskFiles: readdirSync(diskPath(fileRecord.folder)) },
  );

  // P-03 + P-06 多文件 + 伴生文本只插标签
  const multiPaste = await dispatchSyntheticPaste(
    [
      { name: '甲.md', type: 'text/markdown', text: '# 甲' },
      { name: '乙.bin', type: 'application/octet-stream', text: 'binary-ish' },
    ],
    { text: '伴随文本不应出现' },
  );
  await waitTagCount(6);
  await sleep(350);
  tags = await tagSnapshot();
  const multiRecords = await waitFor(() => {
    const db = readDb();
    const a = db.prompt_files.find((f) => f.name === '甲.md');
    const b = db.prompt_files.find((f) => f.name === '乙.bin');
    return a && b ? [a, b] : null;
  }, 8000, 150, '多文件记录');
  const editorTextHasCompanion = await ev(`(document.querySelector('${CELL_DIALOG} .rt-content')?.innerText || '').includes('伴随文本不应出现')`);
  assert(
    'P-03',
    '粘贴同时含文件与纯文本：只插入文件标签，不重复插入伴生文本',
    multiPaste.defaultPrevented === true && editorTextHasCompanion === false &&
      tags.length === 6 && !tags.map((t) => t.text).join('|').includes('伴随文本不应出现'),
    { defaultPrevented: multiPaste.defaultPrevented, editorTextHasCompanion },
  );
  assert(
    'P-06',
    '一次粘贴两个文件：按顺序生成标签与磁盘文件',
    multiRecords[0].kind === 'file' && multiRecords[1].kind === 'file' &&
      tags[4].text === '甲.md' && tags[5].text === '乙.bin' &&
      existsSync(diskPath(multiRecords[0].storage_path)) && existsSync(diskPath(multiRecords[1].storage_path)),
    { names: tags.map((t) => t.text), records: multiRecords.map((r) => ({ name: r.name, code: r.code, path: r.storage_path })) },
  );

  // P-08 超限失败：无脏标签、已有正文不受影响
  const beforeFailCount = tags.length;
  const dbBeforeFail = readDb().prompt_files.length;
  const overLimit = await evJson(`(async () => {
    const target = document.querySelector('${CELL_DIALOG} .rt-content');
    target.focus();
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(21 * 1024 * 1024)], '超大文件.bin', { type: 'application/octet-stream' }));
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    target.dispatchEvent(event);
    return { ok: true, defaultPrevented: event.defaultPrevented };
  })()`);
  await sleep(700);
  const tagsAfterFail = await tagSnapshot();
  const toastText = await evJson(`[...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | ')`);
  await waitPromptContent(tempPrompt.id, (row) => (row.content.match(/data-attachment/g) || []).length === 6);
  assert(
    'P-08',
    '粘贴超过 20MB 的文件： toast 明确报错，不插入标签、不产生记录、已有内容不受影响',
    overLimit.defaultPrevented === true &&
      tagsAfterFail.length === beforeFailCount &&
      readDb().prompt_files.length === dbBeforeFail &&
      tagsAfterFail.every((t) => t.text !== '超大文件.bin') &&
      /超过|无法粘贴/.test(String(toastText)),
    { tagsAfterFail: tagsAfterFail.length, dbFilesBefore: dbBeforeFail, dbFilesAfter: readDb().prompt_files.length, toastText },
  );
  // 让错误提示自然消失后再截图，避免验收截图带着上一步的错误 toast
  await waitFor(() => ev(`!document.querySelector('[data-sonner-toast]')`), 9000, 200, '错误提示自动消失');

  /* ================================================================ 标签交互 H-01..H-06 */
  // H-01 图片标签 hover 显示缩略图
  const firstImageTag = await locate(`${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]`, { index: 0 });
  await moveMouse(firstImageTag.x, firstImageTag.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-hover][data-hover-kind="image"] img')`), 5000, 120, '缩略图浮层出现');
  await waitFor(() => ev(`(() => { const img = document.querySelector('[data-attachment-hover][data-hover-kind="image"] img'); return img && img.complete && img.naturalWidth > 0; })()`), 8000, 150, '缩略图加载');
  const hoverImage = await evJson(`(() => {
    const card = document.querySelector('[data-attachment-hover][data-hover-kind="image"]');
    const wrapper = card.parentElement;
    const r = card.getBoundingClientRect();
    const tag = document.querySelector('${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]');
    const tr = tag.getBoundingClientRect();
    const img = card.querySelector('img');
    const separated = r.right <= tr.left + 1 || r.left >= tr.right - 1 || r.bottom <= tr.top - 1 || r.top >= tr.bottom - 1;
    const gapX = Math.max(0, Math.max(tr.left - r.right, r.left - tr.right));
    const gapY = Math.max(0, Math.max(tr.top - r.bottom, r.top - tr.bottom));
    return {
      left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
      pointerEvents: getComputedStyle(wrapper).pointerEvents,
      withinViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      separated, gapX, gapY,
      naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
      src: img.src.slice(0, 5),
      text: card.innerText,
      tagRect: { left: tr.left, top: tr.top, right: tr.right, bottom: tr.bottom },
    };
  })()`);
  await shot('粘贴-01-图片标签缩略图.png');
  assert(
    'H-01',
    '图片标签 hover：在标签旁显示缩略图（已加载、不遮挡标签、在视口内、不拦截鼠标）',
    hoverImage.pointerEvents === 'none' && hoverImage.withinViewport && hoverImage.separated &&
      hoverImage.gapX <= 40 && hoverImage.gapY <= 24 &&
      hoverImage.naturalWidth === 160 && hoverImage.naturalHeight === 90 &&
      hoverImage.src === 'blob:' && hoverImage.text.includes(imageRecord.name),
    hoverImage,
  );
  await moveMouse(6, 6);
  await waitFor(() => ev(`!document.querySelector('[data-attachment-hover]')`), 4000, 100, '移出后缩略图消失');

  // H-02 点击图片标签 → 居中弹窗看原图
  const beforeUrl = await ev('location.href');
  const imgTagPos = await locate(`${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]`, { index: 0 });
  await mouseClick(imgTagPos.x, imgTagPos.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, '原图弹窗出现');
  await waitFor(() => ev(`(() => { const img = document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]'); return img && img.complete && img.naturalWidth > 0; })()`), 8000, 150, '原图加载');
  results.evidence.lbVisibility = await ev('document.visibilityState');
  let lastLightboxRect = null;
  try {
    await waitFor(async () => {
      lastLightboxRect = await measureCenter('[data-attachment-lightbox]');
      return lastLightboxRect && lastLightboxRect.dx <= 1 && lastLightboxRect.dy <= 1 ? lastLightboxRect : null;
    }, 2500, 120, '原图弹窗居中');
  } catch (waitError) {
    results.evidence.lightboxDebug = {
      rect: lastLightboxRect,
      style: await evJson(`(() => { const el = document.querySelector('[data-attachment-lightbox]'); if (!el) return null; const s = getComputedStyle(el); const outer = document.querySelector('[data-cell-editor]'); return { className: el.className, transform: s.transform, top: s.top, left: s.left, position: s.position, width: s.width, maxWidth: s.maxWidth, animations: el.getAnimations().map((a) => ({ currentTime: a.currentTime, playState: a.playState, timing: a.effect.getComputedTiming(), frames: a.effect.getKeyframes().map((k) => k.transform) })), outerTransform: outer ? getComputedStyle(outer).transform : null, outerAnimations: outer ? outer.getAnimations().map((a) => ({ currentTime: a.currentTime, playState: a.playState })) : null }; })()`),
    };
    throw waitError;
  }
  await sleep(80);
  const lightbox = await evJson(`(() => {
    const dlg = document.querySelector('[data-attachment-lightbox]');
    const r = dlg.getBoundingClientRect();
    const img = dlg.querySelector('img[data-lightbox-image]');
    const overlap = document.querySelectorAll('[data-slot="dialog-content"]').length;
    const dialog = document.querySelector('${CELL_DIALOG}');
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return {
      dx: Math.abs((r.left + r.right) / 2 - innerWidth / 2),
      dy: Math.abs((r.top + r.bottom) / 2 - innerHeight / 2),
      left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
      vw: innerWidth, vh: innerHeight,
      z: getComputedStyle(dlg).zIndex,
      dialogZ: dialog ? getComputedStyle(dialog).zIndex : null,
      hitSelf: Boolean(hit && dlg.contains(hit)),
      naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, src: img.src.slice(0, 5),
      url: location.href,
      editorOpen: !!document.querySelector('${CELL_DIALOG}'),
      text: dlg.innerText,
      dialogCount: overlap,
    };
  })()`);
  await shot('粘贴-02-原图弹窗.png');
  assert(
    'H-02',
    '点击图片标签：居中弹窗显示原图（160×90、Blob URL），不跳转、下层编辑弹窗保持打开',
    lightbox.dx <= 1 && lightbox.dy <= 1 &&
      Number(lightbox.z) > 160 && Number(lightbox.z) > Number(lightbox.dialogZ) && lightbox.hitSelf === true &&
      lightbox.naturalWidth === 160 && lightbox.naturalHeight === 90 && lightbox.src === 'blob:' &&
      lightbox.url === beforeUrl && lightbox.editorOpen === true &&
      lightbox.text.includes(imageRecord.name) &&
      lightbox.left >= 0 && lightbox.top >= 0 && lightbox.right <= lightbox.vw && lightbox.bottom <= lightbox.vh,
    lightbox,
  );

  // H-03 Esc 只关闭原图弹窗
  await pressKey('Escape');
  await waitFor(() => ev(`!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, 'Esc 关闭原图弹窗');
  await sleep(150);
  const afterEsc = await evJson(`({ editorOpen: !!document.querySelector('${CELL_DIALOG}'), lightbox: !!document.querySelector('[data-attachment-lightbox]') })`);
  assert('H-03', '原图弹窗按 Esc：仅关闭预览弹窗，下层编辑弹窗保持打开', afterEsc.editorOpen === true && afterEsc.lightbox === false, afterEsc);

  // H-04 点击遮罩关闭；点击图片本体不关闭；关闭按钮有效
  const imgTagPos2 = await locate(`${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]`, { index: 0 });
  await mouseClick(imgTagPos2.x, imgTagPos2.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]')`), 6000, 100, '再次打开原图弹窗');
  await waitFor(async () => {
    const r = await measureCenter('[data-attachment-lightbox]');
    return r && r.dx <= 1 && r.dy <= 1 ? r : null;
  }, 3000, 120, '原图弹窗居中（第二次）');
  const backdropTarget = await evJson(`(() => {
    const el = document.elementFromPoint(80, 450);
    return el ? { tag: el.tagName, slot: el.getAttribute('data-slot'), lightbox: el.hasAttribute('data-attachment-lightbox'), cls: String(el.className).slice(0, 90) } : null;
  })()`);
  await mouseClick(80, 450);
  await waitFor(() => ev(`!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, '点击遮罩关闭原图弹窗');
  await sleep(150);
  const afterBackdrop = await evJson(`({ editorOpen: !!document.querySelector('${CELL_DIALOG}'), lightbox: !!document.querySelector('[data-attachment-lightbox]') })`);
  const imgTagPos3 = await locate(`${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]`, { index: 0 });
  await mouseClick(imgTagPos3.x, imgTagPos3.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]')`), 6000, 100, '第三次打开原图弹窗');
  await sleep(250);
  const lbImgPos = await locate('[data-attachment-lightbox] img[data-lightbox-image]');
  await mouseClick(lbImgPos.x, lbImgPos.y);
  await sleep(250);
  const stillOpenAfterImgClick = await ev(`!!document.querySelector('[data-attachment-lightbox]')`);
  await click('[data-attachment-lightbox] button[aria-label="关闭原图预览"]');
  await waitFor(() => ev(`!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, '关闭按钮关闭原图弹窗');
  const afterCloseBtn = await evJson(`({ editorOpen: !!document.querySelector('${CELL_DIALOG}'), lightbox: !!document.querySelector('[data-attachment-lightbox]') })`);
  assert(
    'H-04',
    '原图弹窗：点击遮罩关闭且不关下层；点击图片本体不关闭；关闭按钮关闭',
    afterBackdrop.editorOpen === true && afterBackdrop.lightbox === false &&
      stillOpenAfterImgClick === true && afterCloseBtn.editorOpen === true && afterCloseBtn.lightbox === false,
    { afterBackdrop, stillOpenAfterImgClick, afterCloseBtn, backdropTarget },
  );

  // H-05 / H-06 文件标签 hover 信息、点击无动作
  const fileTagPos = await locate(`${CELL_DIALOG} .rt-content a[data-attachment][data-kind="file"]`, { index: 0 });
  await moveMouse(fileTagPos.x, fileTagPos.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-hover][data-hover-kind="file"]')`), 5000, 120, '文件信息浮层出现');
  const hoverFile = await evJson(`(() => {
    const card = document.querySelector('[data-attachment-hover][data-hover-kind="file"]');
    const wrapper = card.parentElement;
    const r = card.getBoundingClientRect();
    return {
      left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      withinViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      pointerEvents: getComputedStyle(wrapper).pointerEvents,
      text: card.innerText,
    };
  })()`);
  await shot('粘贴-03-文件标签信息.png');
  assert(
    'H-05',
    '文件标签 hover：显示名称、类型、大小、业务编号与存储位置，并提示可点击定位，浮层在视口内',
    hoverFile.pointerEvents === 'none' && hoverFile.withinViewport &&
      hoverFile.text.includes(fileRecord.name) &&
      hoverFile.text.includes('text/plain') &&
      hoverFile.text.includes(fileRecord.code) &&
      hoverFile.text.includes(fileRecord.storage_path) &&
      hoverFile.text.includes('点击标签打开所在文件夹并选中该文件') &&
      /\d/.test(hoverFile.text),
    hoverFile,
  );
  // H-09 标签文本严格等于存储文件名+后缀
  const allTagsNow = await tagSnapshot();
  const labelNames = allTagsNow.map((t) => t.text);
  const dbNames = readDb().prompt_files.filter((f) => f.prompt_id === tempPrompt.id).map((f) => f.name);
  assert(
    'H-09',
    '所有标签文本严格等于对应存储文件名+后缀（与磁盘文件一致）',
    allTagsNow.every((t) => t.tag === 'a' && t.text === t.name && databaseNameMatches(t.text, dbNames) && isPlainFileName(t.text)),
    { labelNames, dbNames },
  );
  // 点击前安装探测：React 阻止默认跳转 + 请求宿主定位文件 + 不出现任何弹窗/下载/导航
  await ev(`(() => {
    window.__lastAttachmentClick = null;
    window.__revealCalls = [];
    if (!window.__revealProbe) {
      window.__revealProbe = true;
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
        if (/\\/api\\/files\\/\\d+\\/reveal$/.test(url)) {
          window.__revealCalls.push({ url, method: String((init && init.method) || 'GET').toUpperCase() });
        }
        return originalFetch(input, init);
      };
    }
    if (!window.__attachProbe) {
      window.__attachProbe = true;
      const report = (event) => {
        const anchor = event.target && event.target.closest ? event.target.closest('[data-attachment]') : null;
        if (anchor) window.__lastAttachmentClick = { defaultPrevented: event.defaultPrevented, kind: anchor.getAttribute('data-kind'), file: anchor.getAttribute('data-file'), phase: event.eventPhase };
      };
      // React 的合成事件监听在容器（body / root）上，文件标签里调用 stopPropagation 后事件不会到达 document，
      // 所以把探针挂在同一层的 body 冒泡阶段（晚于 React 已注册监听），才能读到 preventDefault 结果。
      document.body.addEventListener('click', report);
    }
    return true;
  })()`);
  const dialogCountBeforeFileClick = await ev(`document.querySelectorAll('[role="dialog"]').length`);
  const urlBeforeFileClick = await ev('location.href');
  const dbCountBeforeFileClick = readDb().prompt_files.length;
  await mouseClick(fileTagPos.x, fileTagPos.y);
  await sleep(400);
  const fileClick = await evJson(`({
    probe: window.__lastAttachmentClick,
    reveals: window.__revealCalls,
    lightbox: !!document.querySelector('[data-attachment-lightbox]'),
    dialogCount: document.querySelectorAll('[role="dialog"]').length,
    url: location.href,
    editorOpen: !!document.querySelector('${CELL_DIALOG}'),
  })`);
  const dbCountAfterFileClick = readDb().prompt_files.length;
  assert(
    'H-06',
    '文件标签点击：阻止链接跳转并请求宿主在文件夹中选中该文件（无弹窗、无导航、无记录变化）',
    fileClick.probe?.defaultPrevented === true &&
      fileClick.probe?.kind === 'file' &&
      Number(fileClick.probe?.file) === fileRecord.id &&
      Array.isArray(fileClick.reveals) && fileClick.reveals.length === 1 &&
      fileClick.reveals[0].method === 'POST' &&
      String(fileClick.reveals[0].url).endsWith(`/api/files/${fileRecord.id}/reveal`) &&
      fileClick.lightbox === false &&
      fileClick.dialogCount === dialogCountBeforeFileClick &&
      fileClick.url === urlBeforeFileClick &&
      fileClick.editorOpen === true &&
      dbCountAfterFileClick === dbCountBeforeFileClick,
    { probe: fileClick.probe, reveals: fileClick.reveals, lightbox: fileClick.lightbox, dialogBefore: dialogCountBeforeFileClick, dialogAfter: fileClick.dialogCount, dbBefore: dbCountBeforeFileClick, dbAfter: dbCountAfterFileClick },
  );
  // A-11 定位接口：返回数据目录内存活文件的绝对路径（dry-run 不弹资源管理器），不存在的附件 404
  const revealRes = await api(`/files/${fileRecord.id}/reveal`, { method: 'POST' });
  const ghostReveal = await api('/files/999999/reveal', { method: 'POST' });
  assert(
    'A-11',
    '文件标签定位接口：返回数据目录内真实存在的文件绝对路径（dry-run），不存在附件返回 404',
    revealRes.status === 200 && revealRes.body?.ok === true && revealRes.body?.dry_run === true &&
      typeof revealRes.body?.path === 'string' && existsSync(revealRes.body.path) &&
      revealRes.body.path.startsWith(HOME) && revealRes.body.path.endsWith(fileRecord.name) &&
      ghostReveal.status === 404,
    { status: revealRes.status, path: revealRes.body?.path, ghostStatus: ghostReveal.status },
  );
  await moveMouse(6, 6);
  await sleep(200);

  /* ================================================================ P-09 刷新保持 / P-07 拖入 */
  await closeCellDialog();
  await waitPromptContent(tempPrompt.id, (row) => (row.content.match(/data-attachment/g) || []).length === 6);
  await reloadAndWait(`!!document.querySelector('[data-cell="${tempPrompt.id}-content"]')`);
  await dblclick(`[data-cell="${tempPrompt.id}-content"]`);
  await waitCellDialog();
  await sleep(300);
  const tagsAfterReload = await waitTagCount(6);
  const dbAfterReload = readDb().prompt_files.filter((f) => f.prompt_id === tempPrompt.id);
  assert(
    'P-09',
    '刷新页面重新打开：6 个标签、顺序、存储文件名与文件链接保持，磁盘文件仍可读取',
    tagsAfterReload.length === 6 &&
      tagsAfterReload.every((t, i) => t.tag === 'a' && t.href === `/api/files/${dbAfterReload.find((f) => f.id === Number(t.file))?.id}/raw` && t.text === dbAfterReload.find((f) => f.id === Number(t.file))?.name) &&
      tagsAfterReload.map((t) => t.text).join('|') === dbNames.join('|') &&
      dbAfterReload.every((f) => existsSync(diskPath(f.storage_path))),
    { tags: tagsAfterReload.map((t) => t.text), diskFiles: dbAfterReload.map((f) => f.name) },
  );

  // P-07 拖入文件走同一落盘与标签逻辑
  const dropResult = await evJson(`(async () => {
    const target = document.querySelector('${CELL_DIALOG} .rt-content');
    const rect = target.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.items.add(new File(['拖入内容'], '拖入说明.md', { type: 'text/markdown' }));
    const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.left + 30, clientY: rect.top + 30 });
    target.dispatchEvent(event);
    return { defaultPrevented: event.defaultPrevented };
  })()`);
  await waitTagCount(7);
  await sleep(300);
  const dropRecord = await waitDbFile((file) => file.name === '拖入说明.md');
  const tagsAfterDrop = await tagSnapshot();
  assert(
    'P-07',
    '拖入文件到编辑器：同样落盘到项目文件夹并插入标签（不退化）',
    dropResult.defaultPrevented === true &&
      dropRecord?.prompt_id === tempPrompt.id && dropRecord?.kind === 'file' &&
      tagsAfterDrop[6].text === '拖入说明.md' &&
      existsSync(diskPath(dropRecord.storage_path)),
    { dropResult, record: dropRecord?.name, tagText: tagsAfterDrop[6]?.text },
  );
  await closeCellDialog();
  await waitPromptContent(tempPrompt.id, (row) => (row.content.match(/data-attachment/g) || []).length === 7);

  /* ================================================================ P-11 记事本粘贴（项目 / 全局） */
  await click('[data-notebooks-bar] button', { text: tempNotebook.name });
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '临时记事本弹窗打开');
  await sleep(280);
  await click(`${NOTEBOOK_DIALOG} .rt-content`);
  await sleep(150);
  await dispatchSyntheticPaste(
    [{ name: '记事本截图.png', png: { w: 120, h: 80, color: '#0e8a93', label: 'Notebook' } }],
    { targetSelector: `${NOTEBOOK_DIALOG} .rt-content` },
  );
  await waitTagCount(1, `${NOTEBOOK_DIALOG} .rt-content`);
  const notebookRecord = await waitDbFile((file) => file.name === '记事本截图.png');
  // 记事本（自建居中弹窗）内的原图预览：Esc / 遮罩只关预览，不连带关记事本
  const nbTagPos = await locate(`${NOTEBOOK_DIALOG} .rt-content [data-attachment]`);
  await mouseClick(nbTagPos.x, nbTagPos.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]')`), 6000, 100, '记事本内原图弹窗');
  await waitFor(async () => {
    const r = await measureCenter('[data-attachment-lightbox]');
    return r && r.dx <= 1 && r.dy <= 1 ? r : null;
  }, 2500, 120, '记事本内原图居中');
  await pressKey('Escape');
  await waitFor(() => ev(`!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, '记事本内原图 Esc 关闭');
  const nbAfterEsc = await evJson(`({ notebookOpen: !!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)}), lightbox: !!document.querySelector('[data-attachment-lightbox]') })`);
  const nbTagPos2 = await locate(`${NOTEBOOK_DIALOG} .rt-content [data-attachment]`);
  await mouseClick(nbTagPos2.x, nbTagPos2.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]')`), 6000, 100, '记事本内再次打开原图');
  await waitFor(async () => {
    const r = await measureCenter('[data-attachment-lightbox]');
    return r && r.dx <= 1 && r.dy <= 1 ? r : null;
  }, 2500, 120, '记事本内原图居中（第二次）');
  const nbBackdropTarget = await evJson(`(() => { const el = document.elementFromPoint(80, 450); return el ? { slot: el.getAttribute('data-slot') } : null; })()`);
  await mouseClick(80, 450);
  await waitFor(() => ev(`!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, '记事本内原图遮罩关闭');
  await sleep(150);
  const nbAfterBackdrop = await evJson(`({ notebookOpen: !!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)}), lightbox: !!document.querySelector('[data-attachment-lightbox]') })`);
  assert(
    'H-03b',
    '记事本弹窗内的原图预览：Esc 与遮罩只关闭预览，不关闭记事本',
    nbAfterEsc.notebookOpen === true && nbAfterEsc.lightbox === false &&
      nbBackdropTarget?.slot === 'dialog-overlay' &&
      nbAfterBackdrop.notebookOpen === true && nbAfterBackdrop.lightbox === false,
    { nbAfterEsc, nbBackdropTarget, nbAfterBackdrop },
  );
  await click(`${NOTEBOOK_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗关闭');
  const notebookSaved = await waitFor(async () => {
    const res = await api(`/projects/${PROJECT_ID}/notebooks`);
    const row = (res.body || []).find((n) => n.id === tempNotebook.id);
    return row && row.content && row.content.includes(`/api/files/${notebookRecord?.id}/raw`) ? row : null;
  }, 8000, 200, '记事本内容保存标签');
  assert(
    'P-11-project',
    '项目记事本粘贴截图：写入项目文件夹，记录 notebook_id 归属，正文保存标签',
    notebookRecord?.notebook_id === tempNotebook.id && notebookRecord?.prompt_id === null &&
      notebookRecord?.project_id === PROJECT_ID &&
      notebookRecord?.storage_path.startsWith(`projects/${PROJECT_ID}/files/`) &&
      existsSync(diskPath(notebookRecord.storage_path)) &&
      notebookSaved.content.includes('data-attachment'),
    { record: notebookRecord, savedSnippet: notebookSaved.content.slice(0, 200) },
  );
  // 全局记事本：直接接口验证写入 global/files
  const globalBytes = Buffer.from('global notebook attachment');
  const globalUpload = await apiUpload({
    notebookId: tempGlobalNotebook.id,
    name: '全局记事本附件.txt',
    mime: 'text/plain',
    buffer: globalBytes,
  });
  const globalRecord = globalUpload.body;
  assert(
    'P-11-global',
    '全局记事本附件写入 global/files（不属于任何项目），元数据标记 notebook_id',
    globalUpload.status === 200 && globalRecord?.project_id === null &&
      globalRecord?.notebook_id === tempGlobalNotebook.id &&
      globalRecord?.folder === 'global/files' &&
      globalRecord?.storage_path === `global/files/${globalRecord?.name}` &&
      existsSync(diskPath(globalRecord.storage_path)),
    { status: globalUpload.status, record: globalRecord },
  );

  /* ================================================================ A 系列接口与数据契约 */
  // A-01 归属校验
  const a01MissingPrompt = await apiUpload({ promptId: 999999, name: 'x.txt', mime: 'text/plain', buffer: Buffer.from('x') });
  const a01MissingProject = await apiUpload({ projectId: 999999, name: 'x.txt', mime: 'text/plain', buffer: Buffer.from('x') });
  const a01Mismatch = await apiUpload({ promptId: tempPrompt.id, projectId: tempProject.id, name: 'x.txt', mime: 'text/plain', buffer: Buffer.from('x') });
  const a01Both = await apiUpload({ promptId: tempPrompt.id, notebookId: tempNotebook.id, name: 'x.txt', mime: 'text/plain', buffer: Buffer.from('x') });
  const a01NotebookMismatch = await apiUpload({ notebookId: tempNotebook.id, projectId: tempProject.id, name: 'x.txt', mime: 'text/plain', buffer: Buffer.from('x') });
  assert(
    'A-01',
    '上传归属校验：不存在的提示词/项目、提示词与项目冲突、提示词与记事本混挂均被拒绝且不落盘',
    a01MissingPrompt.status === 404 && a01MissingProject.status === 404 &&
      a01Mismatch.status === 400 && a01Both.status === 400 && a01NotebookMismatch.status === 400 &&
      !existsSync(diskPath(`projects/${tempProject.id}/files/x.txt`)),
    { missingPrompt: a01MissingPrompt.status, missingProject: a01MissingProject.status, mismatch: a01Mismatch.status, both: a01Both.status, notebookMismatch: a01NotebookMismatch.status },
  );

  // A-02 二进制字节一致（非 UTF-8）
  const binaryBytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x7f, 0x80, 0x10, 0x0a, 0x0d]);
  const a02 = await apiUpload({ projectId: tempProject.id, name: '二进制样本.bin', mime: 'application/octet-stream', buffer: binaryBytes });
  const a02Record = a02.body;
  assert(
    'A-02',
    '上传二进制文件：落盘路径在项目文件夹内，磁盘字节 sha256 与上传一致',
    a02.status === 200 && a02Record?.project_id === tempProject.id &&
      a02Record?.storage_path === `projects/${tempProject.id}/files/二进制样本.bin` &&
      existsSync(diskPath(a02Record.storage_path)) &&
      sha256(readFileSync(diskPath(a02Record.storage_path))) === sha256(binaryBytes),
    { status: a02.status, record: a02Record, sha: sha256(binaryBytes) },
  );

  // A-03 并发上传：did / 业务编号唯一
  const concurrent = await Promise.all([1, 2, 3].map((i) => apiUpload({
    projectId: tempProject.id,
    name: `并发-${i}.txt`,
    mime: 'text/plain',
    buffer: Buffer.from(`concurrent ${i}`),
  })));
  const concurrentRecords = concurrent.map((r) => r.body);
  const codes = concurrentRecords.map((r) => r.code);
  const dids = concurrentRecords.map((r) => r.did);
  const ids = concurrentRecords.map((r) => r.id);
  assert(
    'A-03',
    '并发上传 3 个文件：id/did/业务编号全部唯一，编号格式 PF-xxxxxx，时间戳完整',
    concurrent.every((r) => r.status === 200) &&
      new Set(ids).size === 3 && new Set(dids).size === 3 && new Set(codes).size === 3 &&
      dids.every((d) => DID_RE.test(d)) && codes.every((c) => PF_CODE.test(c)) &&
      concurrentRecords.every((r) => !Number.isNaN(Date.parse(r.created_at)) && !Number.isNaN(Date.parse(r.updated_at))),
    { ids, codes, dids },
  );

  // A-04 鉴权 / 404 / raw headers
  const noAccountRaw = await fetch(`${BASE}/api/files/${a02Record.id}/raw`, { headers: { 'x-pd-key': RUNTIME.key } });
  const badAccountRaw = await fetch(`${BASE}/api/files/${a02Record.id}/raw`, { headers: { 'x-pd-key': RUNTIME.key, 'x-pd-account': 'invalid-token' } });
  const missingMeta = await api('/files/999999');
  const rawHeadersRes = await fetch(`${BASE}/api/files/${a02Record.id}/raw`, { headers: AUTH_HEADERS });
  const rawHeadersBody = Buffer.from(await rawHeadersRes.arrayBuffer());
  assert(
    'A-04',
    '附件读取鉴权：未登录/错误账号 401，不存在 404，raw 返回正确类型/长度/nosniff',
    noAccountRaw.status === 401 && badAccountRaw.status === 401 && missingMeta.status === 404 &&
      rawHeadersRes.status === 200 &&
      rawHeadersRes.headers.get('content-type') === 'application/octet-stream' &&
      rawHeadersRes.headers.get('content-length') === String(binaryBytes.length) &&
      rawHeadersRes.headers.get('x-content-type-options') === 'nosniff' &&
      rawHeadersBody.equals(binaryBytes),
    { noAccount: noAccountRaw.status, badAccount: badAccountRaw.status, missing: missingMeta.status, headers: { ct: rawHeadersRes.headers.get('content-type'), len: rawHeadersRes.headers.get('content-length'), nosniff: rawHeadersRes.headers.get('x-content-type-options') } },
  );

  // A-05 文件名清洗 / 路径安全
  const dirtyNames = ['../../evil<>.txt', 'a/b\\c.png', 'CON.txt', `${'x'.repeat(150)}.txt`];
  const dirtyExpected = ['evil__.txt', 'c.png', '_CON.txt', 'x'.repeat(116) + '.txt'];
  const dirtyUploads = [];
  for (const name of dirtyNames) {
    const res = await apiUpload({ projectId: tempProject.id, name, mime: 'text/plain', buffer: Buffer.from(name) });
    dirtyUploads.push(res);
  }
  const projectDir = diskPath(`projects/${tempProject.id}/files`);
  const dirtyOk = dirtyUploads.every((res, i) => {
    const rec = res.body;
    return res.status === 200 && rec?.name === dirtyExpected[i] &&
      rec?.storage_path === `projects/${tempProject.id}/files/${dirtyExpected[i]}` &&
      existsSync(diskPath(rec.storage_path));
  });
  const escaped = existsSync(join(DATA_DIR, 'evil__.txt')) || existsSync(join(DATA_DIR, 'projects', 'evil__.txt'));
  assert(
    'A-05',
    '文件名清洗：路径穿越/分隔符/非法字符/保留设备名/超长名被安全化并保留扩展名，不能逃出项目文件夹',
    dirtyOk && !escaped &&
      dirtyUploads[3].body.name.length <= 120 && dirtyUploads[3].body.name.endsWith('.txt'),
    { actual: dirtyUploads.map((r) => r.body?.name), expected: dirtyExpected, escaped },
  );

  // A-06 20MB 上限 / 空文件
  const dbBeforeBig = readDb().prompt_files.length;
  const oversizeRes = await apiUpload({ projectId: tempProject.id, name: 'too-big.bin', mime: 'application/octet-stream', buffer: Buffer.alloc(20 * 1024 * 1024 + 1, 1) });
  await sleep(200);
  const emptyRes = await apiUpload({ projectId: tempProject.id, name: 'empty.txt', mime: 'text/plain', buffer: Buffer.alloc(0) });
  const emptyRaw = emptyRes.body?.id ? await fetch(`${BASE}/api/files/${emptyRes.body.id}/raw`, { headers: AUTH_HEADERS }) : null;
  const emptyRawBytes = emptyRaw ? Buffer.from(await emptyRaw.arrayBuffer()) : Buffer.alloc(1);
  assert(
    'A-06',
    '上传 20MB+1 返回 413 且不落盘不留记录；空文件可上传并原样读回',
    oversizeRes.status === 413 &&
      readDb().prompt_files.length === dbBeforeBig + 1 &&
      !existsSync(join(projectDir, 'too-big.bin')) &&
      emptyRes.status === 200 && emptyRes.body?.size === 0 &&
      emptyRaw?.status === 200 && emptyRawBytes.length === 0 &&
      existsSync(diskPath(emptyRes.body.storage_path)),
    { oversize: oversizeRes.status, dbBeforeBig, dbAfter: readDb().prompt_files.length, emptyStatus: emptyRes.status, emptyRawStatus: emptyRaw?.status },
  );

  /* ================================================================ 旧 span 兼容 + 详情弹窗居中/只读交互 */
  const promptNow = (await api(`/projects/${PROJECT_ID}/prompts`)).body.find((p) => p.id === tempPrompt.id);
  const legacyHtml =
    `<p><span data-attachment data-file="${imageRecord.id}" data-name="${imageRecord.name}" data-size="${imageRecord.size}" data-mime="image/png">${imageRecord.name}</span></p>` +
    `<p><span data-attachment data-file="${fileRecord.id}" data-name="${fileRecord.name}" data-size="${fileRecord.size}" data-mime="text/plain">${fileRecord.name}</span></p>`;
  await api(`/prompts/${tempPrompt.id}`, { method: 'PATCH', body: { content: `${promptNow.content}${legacyHtml}` } });

  await reloadAndWait(`!!document.querySelector('[data-prompt-row="${tempPrompt.id}"]')`);
  await rowAction(tempPrompt.id, '更多');
  await sleep(200);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 6000, 100, '提示词详情弹窗出现');
  await sleep(280);
  const detailRect = await measureCenter(DETAIL_DIALOG);
  const detailTags = await tagSnapshot(`${DETAIL_DIALOG} .rt-view`);
  const hasLegacySpan = detailTags.some((t) => t.tag === 'span');
  assert(
    'M-03',
    '提示词详情弹窗上下左右居中（含长内容时仍居中且不裁切）',
    centeredOk(detailRect) && detailRect.left >= 0 && detailRect.top >= 0,
    detailRect,
  );
  await shot('弹窗-03-详情弹窗居中.png');
  assert(
    'H-07',
    '只读详情（RichView）中 7 个新标签 + 2 个旧 span 均保留渲染，标签文本等于存储文件名',
    detailTags.length === 9 &&
      detailTags.filter((t) => t.tag === 'a').length === 7 &&
      detailTags.filter((t) => t.tag === 'span').length === 2 &&
      detailTags.every((t) => /\.(png|txt|md|bin)$/i.test(t.text)),
    { count: detailTags.length, types: detailTags.map((t) => `${t.tag}:${t.text}`) },
  );

  // H-08 旧 span 按 mime 推断：图片缩略图 + 原图；文件信息
  const legacyImageSelector = `${DETAIL_DIALOG} .rt-view span[data-attachment][data-file="${imageRecord.id}"]`;
  const legacyFileSelector = `${DETAIL_DIALOG} .rt-view span[data-attachment][data-file="${fileRecord.id}"]`;
  const legacyImgPos = await locate(legacyImageSelector, { index: 0 });
  await moveMouse(legacyImgPos.x, legacyImgPos.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-hover][data-hover-kind="image"] img')`), 6000, 120, '旧 span 图片缩略图');
  await waitFor(() => ev(`(() => { const img = document.querySelector('[data-attachment-hover][data-hover-kind="image"] img'); return img && img.complete && img.naturalWidth === 160; })()`), 6000, 150, '旧 span 缩略图加载');
  await mouseClick(legacyImgPos.x, legacyImgPos.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]')`), 6000, 100, '旧 span 原图弹窗');
  await waitFor(() => ev(`(() => { const img = document.querySelector('[data-attachment-lightbox] img[data-lightbox-image]'); return img && img.complete && img.naturalWidth === 160; })()`), 6000, 150, '旧 span 原图加载');
  const legacyLbOpen = await ev(`!!document.querySelector('[data-attachment-lightbox]')`);
  await pressKey('Escape');
  await waitFor(() => ev(`!document.querySelector('[data-attachment-lightbox]')`), 5000, 100, '旧 span 原图关闭');
  const detailStillOpen = await ev(`!!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`);
  const legacyFilePos = await locate(legacyFileSelector, { index: 0 });
  await moveMouse(legacyFilePos.x, legacyFilePos.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-hover][data-hover-kind="file"]')`), 5000, 120, '旧 span 文件信息');
  const legacyFileHoverText = await ev(`document.querySelector('[data-attachment-hover][data-hover-kind="file"]').innerText`);
  assert(
    'H-08',
    '旧 <span data-attachment> 缺 data-kind 时按 mime 推断：image 可缩略图/原图预览，file 显示文件信息',
    hasLegacySpan && legacyLbOpen === true && detailStillOpen === true &&
      legacyFileHoverText.includes(fileRecord.name) && legacyFileHoverText.includes('text/plain'),
    { legacyLbOpen, detailStillOpen, legacyFileHoverText },
  );

  // 详情中新建标签与旧标签互动后，关闭详情
  await moveMouse(6, 6);
  await click(`${DETAIL_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 5000, 100, '详情弹窗关闭');

  /* ================================================================ M-07 小视口 */
  await waitForPageWithTempRow();
  await setViewport(1280, 720);
  await reloadAndWait(`!!document.querySelector('[data-cell="${tempPrompt.id}-content"]')`);
  await dblclick(`[data-cell="${tempPrompt.id}-content"]`);
  const smallRect = await waitCellDialog();
  assert(
    'M-07',
    '1280×720 视口下单元格弹窗仍居中且不溢出视口',
    centeredOk(smallRect) && smallRect.width <= 1280 && smallRect.height <= 720 && Math.abs(smallRect.width - 880) <= 2,
    smallRect,
  );
  await closeCellDialog();
  await setViewport(390, 844);
  await reloadAndWait(`!!document.querySelector('[data-cell="${tempPrompt.id}-content"]')`);
  await dblclick(`[data-cell="${tempPrompt.id}-content"]`);
  const mobileRect = await waitCellDialog();
  assert(
    'M-07-mobile',
    '390×844 移动视口下单元格弹窗仍居中且不超出视口（宽度 ≤ 366）',
    centeredOk(mobileRect, 1.5) && mobileRect.width <= 366 && mobileRect.left >= 0 && mobileRect.right <= 390,
    mobileRect,
  );
  await closeCellDialog();
  await setViewport(1600, 900);
  await reloadAndWait(`!!document.querySelector('[data-cell="${tempPrompt.id}-content"]')`);

  /* ================================================================ M-09 / H-10 深色 + 英文 */
  await click('[data-theme-toggle]');
  await sleep(450);
  await dblclick(`[data-cell="${tempPrompt.id}-content"]`);
  await waitCellDialog();
  const darkModeState = await evJson(`({ cls: document.documentElement.className, theme: document.documentElement.getAttribute('data-theme') })`);
  const darkImgTag = await locate(`${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]`, { index: 0 });
  await moveMouse(darkImgTag.x, darkImgTag.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-hover][data-hover-kind="image"] img')`), 5000, 120, '深色缩略图');
  await sleep(500);
  await shot('粘贴-04-深色模式标签.png');
  const darkTagStyle = await evJson(`(() => {
    const tag = document.querySelector('${CELL_DIALOG} .rt-content a[data-attachment][data-kind="image"]');
    const s = getComputedStyle(tag);
    const card = document.querySelector('[data-attachment-hover][data-hover-kind="image"]');
    const cs = getComputedStyle(card);
    return { tagBg: s.backgroundColor, tagColor: s.color, cardBg: cs.backgroundColor, cardBorder: cs.borderTopColor };
  })()`);
  assert(
    'M-09',
    '深色模式：弹窗/标签/缩略图浮层使用既有深色语义 token，正常可见（不改颜色变量）',
    /dark/.test(darkModeState.cls) &&
      darkTagStyle.cardBg === 'rgb(32, 32, 32)' &&
      darkTagStyle.cardBorder !== '' && darkTagStyle.tagBg !== '',
    { darkModeState, darkTagStyle },
  );
  await moveMouse(6, 6);
  await closeCellDialog();
  await click('[data-theme-toggle]');
  await sleep(400);

  // 英文界面下新文案（H-10 / M-10）
  await ev(`localStorage.setItem('vantage-language', 'en'); true`);
  await waitForPage('/projects/' + PROJECT_ID, `!!document.querySelector('[data-prompt-row="${tempPrompt.id}"]')`);
  await rowAction(tempPrompt.id, 'More');
  await sleep(200);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 6000, 100, '英文详情弹窗');
  await sleep(250);
  const enLegacyFile = await locate(legacyFileSelector, { index: 0 });
  await moveMouse(enLegacyFile.x, enLegacyFile.y);
  await waitFor(() => ev(`!!document.querySelector('[data-attachment-hover][data-hover-kind="file"]')`), 5000, 120, '英文文件信息');
  const enHoverText = await ev(`document.querySelector('[data-attachment-hover][data-hover-kind="file"]').innerText`);
  assert(
    'H-10',
    '英文界面：文件信息浮层使用英文短语（Type/Size/Storage location/Code + 定位提示），无中文残留',
    enHoverText.includes('Type') && enHoverText.includes('Size') &&
      enHoverText.includes('Storage location') && enHoverText.includes('Code') &&
      enHoverText.includes('reveal it in its folder') &&
      !/类型|大小|存储位置|编号|点击标签/.test(enHoverText),
    { enHoverText },
  );
  await moveMouse(6, 6);
  await click(`${DETAIL_DIALOG} button[aria-label="关闭"], ${DETAIL_DIALOG} button[aria-label="Close"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 5000, 100, '英文详情弹窗关闭');
  await ev(`localStorage.setItem('vantage-language', 'zh'); true`);
  await reloadAndWait(`!!document.querySelector('[data-prompt-row="${tempPrompt.id}"]')`);

  /* ================================================================ A-07 统计 */
  const statsRes = await api('/stats');
  const dbNow = readDb();
  assert(
    'A-07',
    '/api/stats 的 files 计数等于当前账号全部附件记录数（含提示词与记事本附件）',
    statsRes.status === 200 && statsRes.body?.files === dbNow.prompt_files.filter((f) => f.owner_id === ACCOUNT_ID).length && statsRes.body.files >= 9,
    { statsFiles: statsRes.body?.files, dbFiles: dbNow.prompt_files.length },
  );

  /* ================================================================ P-14 / A-08 导出/导入/备份/旧 base64 物化 */
  const exportRes = await api('/export');
  const exported = exportRes.body;
  const exportedImage = exported.prompt_files.find((f) => f.id === imageRecord.id);
  const exportedHasData = Boolean(exportedImage?.data) && exportedImage.data === base64(readFileSync(diskPath(imageRecord.storage_path)));
  assert(
    'P-14-export',
    '导出备份快照：磁盘附件以 base64 内嵌进 prompt_files[].data（导出不丢附件内容）',
    exportRes.status === 200 && exportedHasData,
    { exportedFileId: exportedImage?.id, dataLength: exportedImage?.data?.length ?? 0, diskLength: statSize(diskPath(imageRecord.storage_path)) },
  );

  // 导入前删除一个文件，再导入含 data 的快照，验证物化恢复
  const restoreTarget = exported.prompt_files.find((f) => f.id === a02Record.id);
  const restoreBytes = binaryBytes;
  const delBeforeImport = await api(`/files/${a02Record.id}`, { method: 'DELETE' });
  const goneBeforeImport = !existsSync(diskPath(restoreTarget.storage_path));
  // 另一个附件保持记录存在但磁盘内容被篡改：导入时快照内嵌 data 是权威内容，应恢复原字节
  writeFileSync(diskPath(imageRecord.storage_path), Buffer.from('corrupted-before-import', 'utf8'));
  const corruptBeforeImport = sha256(readFileSync(diskPath(imageRecord.storage_path))) !== sha256(imageBytes);
  const importRes = await api('/import', { method: 'POST', body: exported });
  await sleep(300);
  const afterImportDb = readDb();
  const restoredRecord = afterImportDb.prompt_files.find((f) => f.id === a02Record.id);
  const restoredRaw = await fetch(`${BASE}/api/files/${a02Record.id}/raw`, { headers: AUTH_HEADERS });
  const restoredRawBytes = restoredRaw.ok ? Buffer.from(await restoredRaw.arrayBuffer()) : Buffer.alloc(1);
  const restoredImageRaw = await fetch(`${BASE}/api/files/${imageRecord.id}/raw`, { headers: AUTH_HEADERS });
  const restoredImageBytes = restoredImageRaw.ok ? Buffer.from(await restoredImageRaw.arrayBuffer()) : Buffer.alloc(1);
  assert(
    'P-14-import',
    '导入含附件内容的备份快照：缺失文件重建、被篡改文件以快照为准覆盖恢复，记录不再保留 base64',
    delBeforeImport.status === 200 && goneBeforeImport && corruptBeforeImport &&
      importRes.status === 200 &&
      Boolean(restoredRecord) && !('data' in restoredRecord) &&
      restoredRecord.storage_path === restoreTarget.storage_path &&
      existsSync(diskPath(restoredRecord.storage_path)) &&
      restoredRaw.status === 200 && restoredRawBytes.equals(restoreBytes) &&
      restoredImageRaw.status === 200 && restoredImageBytes.equals(imageBytes) &&
      readFileSync(diskPath(imageRecord.storage_path)).equals(imageBytes),
    { deleteStatus: delBeforeImport.status, importStatus: importRes.status, restoredPath: restoredRecord?.storage_path, hasDataField: restoredRecord && 'data' in restoredRecord, rawStatus: restoredRaw.status, corruptBeforeImport, imageRestored: restoredImageBytes.equals(imageBytes) },
  );

  // 旧版 base64 记录（无 did/code/project_id/storage_path）经导入物化（P-13 / A-08）
  const legacyBytes = Buffer.from('旧版 base64 附件内容', 'utf8');
  const legacyId = Math.max(...exported.prompt_files.map((f) => f.id), 0) + 1000;
  const legacyPayload = {
    ...exported,
    prompt_files: [
      ...exported.prompt_files,
      {
        id: legacyId,
        owner_id: ACCOUNT_ID,
        prompt_id: tempPrompt.id,
        name: '旧版附件.txt',
        mime: 'text/plain',
        size: legacyBytes.length,
        data: base64(legacyBytes),
        created_at: new Date().toISOString(),
      },
    ],
  };
  const legacyImport = await api('/import', { method: 'POST', body: legacyPayload });
  await sleep(300);
  const legacyRecord = readDb().prompt_files.find((f) => f.id === legacyId);
  const legacyDisk = legacyRecord?.storage_path ? diskPath(legacyRecord.storage_path) : '';
  const legacyRaw = await fetch(`${BASE}/api/files/${legacyId}/raw`, { headers: AUTH_HEADERS });
  const legacyRawBytes = legacyRaw.ok ? Buffer.from(await legacyRaw.arrayBuffer()) : Buffer.alloc(1);
  assert(
    'P-13',
    '旧版 base64 附件记录经加载/导入物化为项目文件，补齐 did/业务编号/kind/project_id/storage_path/updated_at，并清除 data',
    legacyImport.status === 200 && Boolean(legacyRecord) &&
      !('data' in legacyRecord) &&
      legacyRecord.did && DID_RE.test(legacyRecord.did) &&
      legacyRecord.code && PF_CODE.test(legacyRecord.code) &&
      legacyRecord.kind === 'file' && legacyRecord.project_id === PROJECT_ID &&
      legacyRecord.storage_path === `projects/${PROJECT_ID}/files/旧版附件.txt` &&
      existsSync(legacyDisk) && readFileSync(legacyDisk).equals(legacyBytes) &&
      legacyRaw.status === 200 && legacyRawBytes.equals(legacyBytes),
    { legacyRecord },
  );

  // 按天快照 + 恢复后附件仍可读
  const backupCreate = await api('/backups', { method: 'POST', body: {} });
  const backupName = backupCreate.body?.created;
  const restoreBackup = await api('/backups/restore', { method: 'POST', body: { name: backupName } });
  await sleep(200);
  const afterRestoreRaw = await fetch(`${BASE}/api/files/${imageRecord.id}/raw`, { headers: AUTH_HEADERS });
  const afterRestoreBytes = afterRestoreRaw.ok ? Buffer.from(await afterRestoreRaw.arrayBuffer()) : Buffer.alloc(1);
  const afterRestoreDb = readDb();
  const afterRestoreImage = afterRestoreDb.prompt_files.find((f) => f.id === imageRecord.id);
  assert(
    'A-08',
    '按天快照备份与恢复：快照保持轻量（不含 base64），恢复后附件记录与磁盘文件仍可读取',
    backupCreate.status === 200 && Boolean(backupName) && restoreBackup.status === 200 &&
      Boolean(afterRestoreImage) && !('data' in afterRestoreImage) &&
      existsSync(diskPath(afterRestoreImage.storage_path)) &&
      afterRestoreRaw.status === 200 && afterRestoreBytes.equals(imageBytes),
    { backupName, restoreStatus: restoreBackup.status, hasDataField: afterRestoreImage && 'data' in afterRestoreImage, rawStatus: afterRestoreRaw.status },
  );

  /* ================================================================ P-12 删除清理 */
  // 项目 12 保留样本：验证删除临时项目时不会误删其它项目的文件
  const keepProject12Record = (await apiUpload({
    projectId: PROJECT_ID,
    name: '项目12保留样本.txt',
    mime: 'text/plain',
    buffer: Buffer.from('project 12 keep'),
  })).body;
  // 单文件删除已在 A-09 / P-14 路径验证：追加一次独立断言
  const solo = await apiUpload({ projectId: tempProject.id, name: '待删除单个.txt', mime: 'text/plain', buffer: Buffer.from('solo') });
  const soloPath = diskPath(solo.body.storage_path);
  const soloDel1 = await api(`/files/${solo.body.id}`, { method: 'DELETE' });
  const soloDel2 = await api(`/files/${solo.body.id}`, { method: 'DELETE' });
  assert(
    'A-09',
    'DELETE /api/files/:id：记录与磁盘文件同时删除，重复删除返回 404',
    soloDel1.status === 200 && !existsSync(soloPath) &&
      !readDb().prompt_files.some((f) => f.id === solo.body.id) &&
      soloDel2.status === 404,
    { first: soloDel1.status, second: soloDel2.status, diskExists: existsSync(soloPath) },
  );

  // 删除提示词：关联文件清理，记事本文件保留
  const beforePromptDelete = readDb();
  const promptFileIds = beforePromptDelete.prompt_files
    .filter((f) => f.prompt_id === tempPrompt.id || f.notebook_id === null && f.id === legacyId)
    .map((f) => f.id);
  const promptFilePaths = beforePromptDelete.prompt_files
    .filter((f) => promptFileIds.includes(f.id))
    .map((f) => f.storage_path);
  const notebookFilePath = notebookRecord.storage_path;
  const delPrompt = await api(`/prompts/${tempPrompt.id}`, { method: 'DELETE' });
  const afterPromptDelete = readDb();
  assert(
    'P-12-prompt',
    '删除提示词：其附件记录与磁盘文件全部清理，不误删项目记事本附件',
    delPrompt.status === 200 &&
      promptFileIds.every((id) => !afterPromptDelete.prompt_files.some((f) => f.id === id)) &&
      promptFilePaths.every((rel) => !existsSync(diskPath(rel))) &&
      existsSync(diskPath(notebookFilePath)) &&
      afterPromptDelete.prompt_files.some((f) => f.id === notebookRecord.id),
    { deletedIds: promptFileIds.length, deletedPaths: promptFilePaths.length, notebookFileKept: existsSync(diskPath(notebookFilePath)) },
  );

  // 删除记事本：附件清理
  const delNotebook = await api(`/notebooks/${tempNotebook.id}`, { method: 'DELETE' });
  const delGlobalNotebook = await api(`/notebooks/${tempGlobalNotebook.id}`, { method: 'DELETE' });
  const afterNotebookDelete = readDb();
  assert(
    'P-12-notebook',
    '删除记事本：其附件记录与磁盘文件清理（项目记事本与全局记事本均生效）',
    delNotebook.status === 200 && !existsSync(diskPath(notebookFilePath)) &&
      delGlobalNotebook.status === 200 && !existsSync(diskPath(globalRecord.storage_path)) &&
      !afterNotebookDelete.prompt_files.some((f) => f.id === notebookRecord.id || f.id === globalRecord.id),
    { notebookDeleted: delNotebook.status, globalDeleted: delGlobalNotebook.status, notebookFileExists: existsSync(diskPath(notebookFilePath)), globalFileExists: existsSync(diskPath(globalRecord.storage_path)) },
  );

  // 删除项目：项目文件夹内附件清理
  const projectRecordsBefore = readDb().prompt_files.filter((f) => f.project_id === tempProject.id);
  const projectPaths = projectRecordsBefore.map((f) => f.storage_path);
  const delProject = await api(`/projects/${tempProject.id}`, { method: 'DELETE' });
  const afterProjectDelete = readDb();
  assert(
    'P-12-project',
    '删除项目：项目附件记录与磁盘文件清理，其它项目（项目 12）文件不受影响',
    delProject.status === 200 &&
      !afterProjectDelete.prompt_files.some((f) => f.project_id === tempProject.id) &&
      projectPaths.every((rel) => !existsSync(diskPath(rel))) &&
      afterProjectDelete.prompt_files.some((f) => f.id === keepProject12Record.id) &&
      existsSync(diskPath(keepProject12Record.storage_path)),
    { deletedRecords: projectRecordsBefore.length, remainingProject12Files: afterProjectDelete.prompt_files.filter((f) => f.project_id === PROJECT_ID).length },
  );

  /* ================================================================ 运行期错误 */
  const errs = await evJson(`window.__errs || []`);
  results.runtimeErrors = errs;
  assert('G-06', '运行期控制台 0 错误、无未捕获异常', Array.isArray(errs) && errs.length === 0, { errors: errs });

  results.finishedAt = new Date().toISOString();
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    cdp?.close();
  } catch {}
  try {
    chrome?.kill();
  } catch {}
  try {
    host?.kill();
  } catch {}
  await sleep(300);
  const failed = results.assertions.filter((item) => !item.pass);
  results.summary = {
    total: results.assertions.length,
    passed: results.assertions.length - failed.length,
    failed: failed.map((item) => `${item.id} ${item.name}`),
    fatal: results.fatal,
  };
  writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {}
  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(results.summary, null, 2));
  if (results.fatal || failed.length > 0) process.exitCode = 1;
}

/* ------------------------------------------------------------------ 小工具 */

function didsUnique(list) {
  return new Set(list).size === list.length;
}
function databaseNameMatches(label, names) {
  return names.includes(label);
}
function isPlainFileName(name) {
  return Boolean(name) && !/[\\/]/.test(name) && /\.[a-z0-9]+$/i.test(name) && !name.includes(' · ');
}
function statSize(file) {
  try {
    return readFileSync(file).length;
  } catch {
    return 0;
  }
}
