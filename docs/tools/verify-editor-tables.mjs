/**
 * 富文本编辑器表格支持 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 覆盖 docs/验收/2026-12-20-富文本表格支持-验收文档.md 的 A / B / C / D / E / F 用例：
 *   A 清洗与摘要：table/th/td/colspan 保留、script/style/onclick/外部图片剥离、looksRich 识别表格、richToText 行列分隔
 *   B 粘贴：外部 HTML 表格、合并单元格、含内联图片的表格（重新上传为附件）、Excel 风格（表格 + 位图文件优先表格）
 *   C 工具栏：位置/高度/未在表格内禁用、5×8 网格插入（40 格铺满、z-index 160 压过弹窗、选中仅边框变色）、上下插入行、左右插入列、删行删列、合并/拆分、表头切换、删除表格
 *   D 多入口与只读：提示词内容、提炼总结、记事本自动保存、项目详情只读渲染与 computed style
 *   E 复制闭环：复制含表格内容 → HTML 含 table、文本单元格 Tab 分隔；粘回仍为表格且图片重新物化
 *   F 回归：src/index.css 只新增不删改
 *
 * 用法：node docs/tools/verify-editor-tables.mjs [chromePath]
 * 结果：docs/验收/验收结果-2026-12-20-富文本表格.json + 截图 docs/验收/表格-*.png
 * 全程使用临时 PD_HOME + 种子 data/backups/db-2026-12-18.json，不触碰用户真实数据。
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHROME = process.argv[2] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-20-富文本表格.json');
const PORT = Number(process.env.PD_VERIFY_PORT || 42862);
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9376);
const PROJECT_ID = 12;
const TMP = mkdtempSync(join(tmpdir(), 'pd-editor-tables-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 220)}）`);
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
let AUTH_HEADERS = {};
let tempPrompt = null;
let tempNotebook = null;
let tempNotebookB = null;
let tempGlobalNotebook = null;

async function ev(expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(
      `EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 160)}`,
    );
  }
  return result.result.value;
}
async function evJson(expression) {
  const raw = await ev(`Promise.resolve(${expression}).then((value) => JSON.stringify(value))`);
  return raw === undefined ? undefined : JSON.parse(raw);
}
async function shot(name) {
  const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ROOT, 'docs', '验收', name), Buffer.from(data.data, 'base64'));
  results.screenshots.push(name);
}
async function setViewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}
async function moveMouse(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
}
async function mouseClick(x, y, modifiers = 0) {
  await moveMouse(x, y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers });
}
async function mouseDblClick(x, y) {
  await moveMouse(x, y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 });
}
async function dispatchKey({ key, code, vk, modifiers = 0, commands }) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(commands ? { commands } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
const escKey = () => dispatchKey({ key: 'Escape', code: 'Escape', vk: 27 });
const ctrlKey = (key, code, vk, commands) => dispatchKey({ key, code, vk, modifiers: 2, commands });
const ctrlA = () => ctrlKey('a', 'KeyA', 65);
const ctrlC = () => ctrlKey('c', 'KeyC', 67);
const ctrlV = () => ctrlKey('v', 'KeyV', 86, ['paste']);
const ctrlEnd = () => ctrlKey('End', 'End', 35);
const backspace = () => dispatchKey({ key: 'Backspace', code: 'Backspace', vk: 8 });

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
async function waitForPage(path, readyExpr, timeout = 14000) {
  await clearSnapshotCache();
  await cdp.send('Page.navigate', { url: `${BASE}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), timeout, 150, `页面加载 ${path}`);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, `页面就绪 ${path}`);
  await sleep(320);
}

/* ------------------------------------------------------------------ API */

async function api(path, options = {}) {
  const response = await fetch(`${BASE}/api${path}`, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* empty body */
  }
  return { status: response.status, body };
}
async function readPrompt() {
  const res = await api(`/projects/${PROJECT_ID}/prompts`);
  const row = (res.body || []).find((item) => item.id === tempPrompt.id);
  return row || {};
}
async function waitPromptContent(predicate, label, timeout = 7000) {
  return waitFor(async () => {
    const row = await readPrompt();
    return predicate(String(row.content ?? '')) ? row : null;
  }, timeout, 220, label);
}

/* ------------------------------------------------------------------ 选择器 */

const CELL_DIALOG = '[data-slot="dialog-content"][data-cell-editor]';
const CELL_EDITOR = `${CELL_DIALOG} .rt-content`;
const CELL_TRIGGER = `${CELL_DIALOG} [data-table-menu-trigger]`;
const EDIT_DIALOG = '[data-slot="dialog-content"]:has([data-prompt-field="content"])';
const NOTEBOOK_DIALOG = '[role="dialog"][aria-modal="false"][aria-label^="编辑"]';
/** 记事本编辑弹窗：普通（非模态）与最大化（FloatingLayer aria-modal=true）共用同一 aria-label 前缀 */
const NB_ANY = '[role="dialog"][aria-label^="编辑"]:not([data-cell-editor]):not([data-prompt-detail-dialog])';
const DETAIL_DIALOG = '[role="dialog"][data-prompt-detail-dialog]';

async function runCase(id, name, body) {
  try {
    const outcome = await body();
    assert(id, name, Boolean(outcome?.pass), outcome?.detail);
    return outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert(id, name, false, { error: message });
    return { pass: false, error: message };
  }
}

async function closeNotebookIfOpen() {
  if (await ev(`!!document.querySelector('[data-table-popover]')`).catch(() => false)) {
    await escKey();
    await sleep(180);
  }
  if (await ev(`!!document.querySelector(${JSON.stringify(NB_ANY)})`).catch(() => false)) {
    await click(`${NB_ANY} button[aria-label="关闭"]`);
    await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NB_ANY)})`), 6000, 120, '记事本弹窗关闭');
    await sleep(180);
  }
}

async function openNotebook(name) {
  await closeNotebookIfOpen();
  await click('[data-notebooks-bar] button', { text: name });
  await waitFor(
    () => ev(`!!document.querySelector(${JSON.stringify(NB_ANY)}) && !!document.querySelector(${JSON.stringify(`${NB_ANY} .rt-content`)})`),
    6000,
    100,
    '记事本弹窗及编辑器就绪',
  );
  await sleep(380);
}

async function openCellEditor() {
  await dblclick(`[data-cell="${tempPrompt.id}-content"]`);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(CELL_DIALOG)})`), 10000, 120, '内容编辑弹窗');
  await sleep(350);
}
async function closeCellEditor() {
  if (await ev(`!!document.querySelector('[data-table-popover]')`).catch(() => false)) {
    await escKey();
    await sleep(120);
  }
  await click(`${CELL_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(CELL_DIALOG)})`), 6000, 120, '内容编辑弹窗关闭');
  await sleep(150);
}

/* ------------------------------------------------------------------ 编辑器动作 */

const TABLE_INFO_EXPR = (rootSel) => `(() => {
  const root = document.querySelector(${JSON.stringify(rootSel)});
  if (!root) return null;
  const tables = [...root.querySelectorAll('table')];
  const t = tables[0];
  if (!t) return { count: 0 };
  const rows = [...t.querySelectorAll('tr')].map((tr) => [...tr.children].map((cell) => ({
    tag: cell.tagName.toLowerCase(),
    colspan: Number(cell.getAttribute('colspan') || 1),
    rowspan: Number(cell.getAttribute('rowspan') || 1),
    text: (cell.textContent || '').trim().slice(0, 30),
  })));
  const cols = rows.reduce((max, row) => Math.max(max, row.reduce((n, cell) => n + cell.colspan, 0)), 0);
  return { count: tables.length, rows, rowCount: rows.length, colCount: cols, th: t.querySelectorAll('th').length, td: t.querySelectorAll('td').length };
})()`;
async function tableInfo(rootSel) {
  return evJson(TABLE_INFO_EXPR(rootSel));
}
async function focusEditorAtEnd(rootSel) {
  const pos = await evJson(`(() => {
    const root = document.querySelector(${JSON.stringify(rootSel)});
    if (!root) return null;
    const p = root.querySelector('p');
    const target = p || root;
    target.scrollIntoView({ block: 'center' });
    const r = target.getBoundingClientRect();
    return { x: Math.min(r.left + 24, r.right - 2), y: r.top + r.height / 2 };
  })()`);
  if (!pos) throw new Error(`找不到编辑器 ${rootSel}`);
  await mouseClick(pos.x, pos.y);
  await sleep(120);
  await ctrlEnd();
  await sleep(80);
}
async function setNativeValue(selector, value) {
  const ok = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`setNativeValue 找不到元素：${selector}`);
  await sleep(120);
}
async function clearEditor(rootSel) {
  await focusEditorAtEnd(rootSel);
  await ctrlA();
  await sleep(80);
  await backspace();
  await sleep(260);
  await waitFor(() => ev(`(() => { const root = document.querySelector(${JSON.stringify(rootSel)}); return root && !root.querySelector('table'); })()`), 4000, 100, '编辑器清空');
  await focusEditorAtEnd(rootSel);
}
async function cellPoint(rootSel, rowIndex, cellIndex) {
  return evJson(`(() => {
    const root = document.querySelector(${JSON.stringify(rootSel)});
    const t = root && root.querySelector('table');
    if (!t) return null;
    const tr = t.querySelectorAll('tr')[${rowIndex}];
    const cell = tr && tr.children[${cellIndex}];
    if (!cell) return null;
    cell.scrollIntoView({ block: 'center' });
    const r = cell.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
}
async function clickCell(rootSel, rowIndex, cellIndex, modifiers = 0) {
  const point = await waitFor(() => cellPoint(rootSel, rowIndex, cellIndex), 3000, 80, `单元格 ${rowIndex}-${cellIndex}`);
  if (!point) throw new Error(`找不到单元格 ${rowIndex}-${cellIndex}`);
  await mouseClick(point.x, point.y, modifiers);
  await sleep(160);
}
async function openTableMenu(triggerSel) {
  await click(triggerSel);
  await waitFor(() => ev(`!!document.querySelector('[data-table-popover]')`), 3000, 80, '表格菜单打开');
  await sleep(150);
}
async function clickTableAction(triggerSel, action) {
  await openTableMenu(triggerSel);
  const disabled = await ev(`document.querySelector('[data-table-popover] [data-table-action="${action}"]')?.disabled`);
  await click(`[data-table-popover] [data-table-action="${action}"]`);
  await waitFor(() => ev(`!document.querySelector('[data-table-popover]')`), 3000, 80, '表格菜单关闭');
  await sleep(240);
  return disabled;
}
async function insertTableByGrid(triggerSel, rows, cols) {
  await openTableMenu(triggerSel);
  const targetSel = `[data-table-popover] [data-table-cell="${rows}-${cols}"]`;
  const cell = await locate(targetSel);
  await moveMouse(cell.x, cell.y);
  await sleep(120);
  const label = await ev(`document.querySelector('[data-table-size-label]')?.textContent || ''`);
  await mouseClick(cell.x, cell.y);
  await waitFor(() => ev(`!document.querySelector('[data-table-popover]')`), 3000, 80, '表格菜单关闭');
  await sleep(320);
  return label;
}

/* ------------------------------------------------------------------ 剪贴板 */

const READ_CLIPBOARD = `(async () => {
  const out = { types: [], html: '', text: '', pngBytes: 0, error: null };
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      out.types.push(...item.types);
      if (item.types.includes('text/html')) out.html = await (await item.getType('text/html')).text();
      if (item.types.includes('text/plain')) out.text = await (await item.getType('text/plain')).text();
      if (item.types.includes('image/png')) out.pngBytes = (await item.getType('image/png')).size;
    }
  } catch (error) {
    out.error = String((error && error.message) || error);
  }
  return out;
})()`;
async function readClipboard() {
  return evJson(READ_CLIPBOARD);
}
async function waitClipboard(predicate, label, timeout = 9000) {
  return waitFor(async () => {
    const clip = await readClipboard();
    return !clip.error && predicate(clip) ? clip : null;
  }, timeout, 220, label);
}
async function writeClipboard({ html, text, pngBase64 = null }) {
  const expression = `(async () => {
    const data = {};
    ${html !== null && html !== undefined ? `data['text/html'] = new Blob([${JSON.stringify(html)}], { type: 'text/html' });` : ''}
    ${text !== null && text !== undefined ? `data['text/plain'] = new Blob([${JSON.stringify(text)}], { type: 'text/plain' });` : ''}
    ${
      pngBase64
        ? `const bin = atob(${JSON.stringify(pngBase64)}); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i); data['image/png'] = new Blob([bytes], { type: 'image/png' });`
        : ''
    }
    await navigator.clipboard.write([new ClipboardItem(data)]);
    return Object.keys(data);
  })()`;
  return evJson(expression);
}
async function pasteClipboard() {
  await ctrlV();
  await sleep(700);
}

function sampleTableHtml({ withInlineImage = false } = {}) {
  const image = withInlineImage
    ? '<p><img src="data:image/png;base64,' + PNG_BASE64 + '" alt="表内图.png"></p>'
    : '';
  return [
    '<table style="border-collapse: collapse; width: 100%">',
    '<thead><tr>',
    '<th style="background: rgb(240,240,240); color: red">名称</th>',
    '<th>类型</th>',
    '<th>说明</th>',
    '</tr></thead>',
    '<tbody>',
    '<tr><td>模块 A</td><td>文本</td><td>第一行</td></tr>',
    '<tr><td>模块 B</td><td>代码</td><td>第二行' + image + '</td></tr>',
    '</tbody></table>',
  ].join('');
}

const MERGED_TABLE_HTML =
  '<table><tbody><tr><th>标题甲</th><th>标题乙</th></tr>' +
  '<tr><td colspan="2">跨两列</td></tr>' +
  '<tr><td rowspan="2">跨两行</td><td>普通格</td></tr>' +
  '<tr><td>下一行格</td></tr></tbody></table>';

const CLEAN_TABLE_HTML =
  '<table><tbody><tr><th>列一</th><th>列二</th></tr>' +
  '<tr><td>值一</td><td>值二</td></tr></tbody></table>';

const MALICIOUS_TABLE_HTML =
  '<p>安全样本</p>' +
  '<table><tbody><tr><th>列一</th><th>列二</th></tr>' +
  '<tr><td colspan="2" onclick="window.__xss=1" style="color:red">合并<script>window.__xss=1<\/script><strong>粗体</strong></td></tr>' +
  '</tbody></table>' +
  '<img src="https://example.com/x.png" onerror="window.__xss=2" alt="外链图">';

/* ------------------------------------------------------------------ 主流程 */

try {
  /* 1. 隔离数据 + 宿主 */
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
  BASE = RUNTIME.origin;

  /* 2. 登录 owner 账号（种子数据归属） */
  const codeRes = await fetch(`${BASE}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email: 'owner@example.com' }),
  });
  const codeBody = await codeRes.json();
  const loginRes = await fetch(`${BASE}/api/auth/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email: 'owner@example.com', code: codeBody.code }),
  });
  const login = await loginRes.json();
  if (!loginRes.ok || !login.token) throw new Error(`登录失败：${JSON.stringify(login)}`);
  ACCOUNT_TOKEN = login.token;
  AUTH_HEADERS = { 'x-pd-key': RUNTIME.key, 'x-pd-account': ACCOUNT_TOKEN };
  const ENTRY_URL = `${BASE}/?key=${encodeURIComponent(RUNTIME.key)}`;

  /* 3. 临时提示词 + 记事本 */
  tempPrompt = (await api(`/projects/${PROJECT_ID}/prompts`, { method: 'POST', body: { sort_order: 999 } })).body;
  if (!tempPrompt?.id) throw new Error('创建临时提示词失败');
  await api(`/prompts/${tempPrompt.id}`, { method: 'PATCH', body: { content: '<p>起点</p>' } });
  tempNotebook = (await api(`/projects/${PROJECT_ID}/notebooks`, { method: 'POST', body: { name: '验收临时记事本-表格', content: '<p>记事本起点</p>' } })).body;
  if (!tempNotebook?.id) throw new Error('创建临时记事本失败');
  tempNotebookB = (await api(`/projects/${PROJECT_ID}/notebooks`, { method: 'POST', body: { name: '验收临时记事本-切换目标', content: '<p>切换目标起点</p>' } })).body;
  if (!tempNotebookB?.id) throw new Error('创建第二个临时记事本失败');
  tempGlobalNotebook = (await api('/notebooks/global', { method: 'POST', body: { name: '验收临时全局记事本-表格', content: '<p>全局记事本起点</p>' } })).body;
  if (!tempGlobalNotebook?.id) throw new Error('创建临时全局记事本失败');

  /* 4. 启动无头 Chrome + CDP */
  const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-tables-'));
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
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));`,
  });
  await setViewport(1600, 900);
  await cdp.send('Browser.grantPermissions', {
    origin: BASE,
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  }).catch(() => undefined);
  await cdp.send('Page.navigate', { url: ENTRY_URL });
  await waitFor(
    () => ev(`document.readyState === 'complete' && !!document.querySelector('[data-app-shell], [data-app-content], [data-login-gate]')`).catch(() => false),
    20000,
    200,
    '入口会话',
  );
  const ROW_READY = `!!document.querySelector('[data-cell="${tempPrompt.id}-content"]')`;
  await waitForPage(`/projects/${PROJECT_ID}`, ROW_READY);
  const projectNotebookCard = await evJson(`(() => {
    const bar = document.querySelector('[data-notebooks-bar]');
    if (!bar) return null;
    const cs = getComputedStyle(bar);
    return {
      borderTopWidth: cs.borderTopWidth,
      borderTopLeftRadius: cs.borderTopLeftRadius,
      backgroundColor: cs.backgroundColor,
      bodyBorderTopWidth: bar.firstElementChild?.nextElementSibling
        ? getComputedStyle(bar.firstElementChild.nextElementSibling).borderTopWidth
        : null,
    };
  })()`);
  results.evidence.u03 = projectNotebookCard;
  assert(
    'U-03',
    '项目详情页独立记事本卡片仍保留 1px 边框、圆角与 surface 底色（内嵌变体不影响卡片形态）',
    Boolean(projectNotebookCard) &&
      projectNotebookCard.borderTopWidth === '1px' &&
      projectNotebookCard.borderTopLeftRadius !== '0px' &&
      projectNotebookCard.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      projectNotebookCard.bodyBorderTopWidth === '1px',
    projectNotebookCard,
  );

  /* ================================================================ B：粘贴外部表格 */
  await openCellEditor();
  await clearEditor(CELL_EDITOR);
  await writeClipboard({ html: sampleTableHtml(), text: '名称\t类型\t说明\n模块 A\t文本\t第一行\n模块 B\t代码\t第二行' });
  await pasteClipboard();
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 4000, 120, '粘贴后出现表格');
  const pasted = await tableInfo(CELL_EDITOR);
  results.evidence.b01 = pasted;
  assert(
    'B-01',
    '粘贴外部 HTML 表格：解析为 1 个表格、3 行 3 列、逐格文字正确，不退化为段落文本',
    pasted.count === 1 && pasted.rowCount === 3 && pasted.colCount === 3 &&
      pasted.rows[0].every((cell) => cell.tag === 'th') &&
      pasted.rows[1][0].text === '模块 A' && pasted.rows[2][2].text === '第二行',
    pasted,
  );
  await shot('表格-01-粘贴表格.png');

  await sleep(400);
  await closeCellEditor();
  const savedB01 = await waitPromptContent((content) => content.includes('<table') && content.includes('模块 B'), 'B-01 保存读回');
  const savedB01Text = String(savedB01.content);
  results.evidence.b05 = { savedLength: savedB01Text.length, hasTable: savedB01Text.includes('<table'), hasTh: savedB01Text.includes('<th'), escaped: savedB01Text.includes('&lt;table') };
  assert(
    'B-05',
    '粘贴表格保存后 API 读回保留 <table>/<th>/单元格文字（未被清洗转义）',
    savedB01Text.includes('<table') && savedB01Text.includes('<th') && savedB01Text.includes('模块 B') && !savedB01Text.includes('&lt;table'),
    results.evidence.b05,
  );
  assert(
    'A-03',
    'looksRich 识别以表格开头的富文本（保存后未退化成转义纯文本）',
    !savedB01Text.includes('&lt;table') && !savedB01Text.includes('&lt;tr'),
    { sample: savedB01Text.slice(0, 120) },
  );

  /* 重新打开：刷新后表格仍在 */
  await waitForPage(`/projects/${PROJECT_ID}`, ROW_READY);
  await openCellEditor();
  const reopened = await tableInfo(CELL_EDITOR);
  assert(
    'B-05b',
    '刷新页面重新打开弹窗：表格结构与 3×3 内容仍在',
    reopened.count === 1 && reopened.rowCount === 3 && reopened.colCount === 3 &&
      reopened.rows[2][1].text === '代码',
    reopened,
  );

  /* B-02：合并单元格（colspan/rowspan） */
  await clearEditor(CELL_EDITOR);
  await writeClipboard({ html: MERGED_TABLE_HTML, text: '标题甲\t标题乙\n跨两列\n跨两行\t普通格\n下一行格' });
  await pasteClipboard();
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 4000, 120, '粘贴合并单元格表格');
  const mergedPaste = await tableInfo(CELL_EDITOR);
  const mergedCells = mergedPaste.rows.flat().filter((cell) => cell.colspan === 2 || cell.rowspan === 2);
  results.evidence.b02 = { rows: mergedPaste.rows.map((row) => row.map((cell) => `${cell.tag}:${cell.colspan}/${cell.rowspan}:${cell.text}`)) };
  assert(
    'B-02',
    '粘贴含合并单元格的表格：保留 colspan=2 与 rowspan=2，行列文字正确',
    mergedPaste.count === 1 &&
      mergedPaste.rows[0][0].tag === 'th' &&
      mergedPaste.rows[1].length === 1 && mergedPaste.rows[1][0].colspan === 2 &&
      mergedPaste.rows[2][0].rowspan === 2 &&
      Boolean(mergedCells.length >= 2),
    results.evidence.b02,
  );

  /* B-03：表格内含内联 data:image → 图片上传为附件，表格结构保留 */
  await clearEditor(CELL_EDITOR);
  await writeClipboard({ html: sampleTableHtml({ withInlineImage: true }), text: '名称\t类型\t说明\n模块 A\t文本\t第一行\n模块 B\t代码\t第二行表内图.png' });
  await pasteClipboard();
  await waitFor(async () => {
    const info = await tableInfo(CELL_EDITOR);
    const tags = await ev(`document.querySelectorAll('[data-cell-editor] .rt-content [data-attachment]').length`);
    return info?.count === 1 && tags >= 1;
  }, 9000, 180, '表格内联图片物化为附件');
  const b03 = await evJson(`(() => {
    const root = document.querySelector(${JSON.stringify(CELL_EDITOR)});
    const table = root.querySelector('table');
    return {
      tables: root.querySelectorAll('table').length,
      rows: table.querySelectorAll('tr').length,
      attachments: root.querySelectorAll('[data-attachment]').length,
      attachmentInTable: Boolean(table.querySelector('[data-attachment]')),
      hasBase64: (root.innerHTML || '').includes('data:image'),
    };
  })()`);
  results.evidence.b03 = b03;
  assert(
    'B-03',
    '粘贴含内联 data URL 图片的表格：表格保留（3×3），单元格内图片上传为附件标签，正文无 base64',
    b03.tables === 1 && b03.rows === 3 && b03.attachments === 1 && b03.attachmentInTable && !b03.hasBase64,
    b03,
  );

  /* B-04：Excel 风格剪贴板（HTML 表格 + 位图文件同时存在）优先表格 */
  await clearEditor(CELL_EDITOR);
  await writeClipboard({
    html: '<table><tbody><tr><th>A1</th><th>B1</th></tr><tr><td>A2</td><td>B2</td></tr></tbody></table>',
    text: 'A1\tB1\nA2\tB2',
    pngBase64: PNG_BASE64,
  });
  await pasteClipboard();
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 4000, 120, 'Excel 风格粘贴出现表格');
  const b04 = await evJson(`(() => {
    const root = document.querySelector(${JSON.stringify(CELL_EDITOR)});
    return {
      tables: root.querySelectorAll('table').length,
      rows: root.querySelectorAll('table tr').length,
      attachments: root.querySelectorAll('[data-attachment]').length,
      cellText: (root.querySelector('table td')?.textContent || '').trim(),
    };
  })()`);
  results.evidence.b04 = b04;
  assert(
    'B-04',
    'Excel 风格剪贴板（HTML 表格 + image/png 文件）：优先保留表格，未被位图文件分支吞掉',
    b04.tables === 1 && b04.rows === 2 && b04.attachments === 0 && b04.cellText === 'A2',
    b04,
  );

  /* ================================================================ C：工具栏操作 */
  await clearEditor(CELL_EDITOR);
  const toolbar = await evJson(`(() => {
    const dialog = document.querySelector(${JSON.stringify(CELL_DIALOG)});
    const rect = (selector) => { const el = dialog.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, height: r.height, width: r.width }; };
    return {
      bold: rect('button[aria-label="加粗"]'),
      quote: rect('button[aria-label="引用"]'),
      table: rect('[data-table-menu-trigger]'),
      eraser: rect('button[aria-label="清除格式"]'),
      pressed: dialog.querySelector('[data-table-menu-trigger]')?.getAttribute('aria-pressed'),
    };
  })()`);
  results.evidence.c01 = toolbar;
  assert(
    'C-01',
    '工具栏表格按钮位于引用之后、清除格式之前，与其它工具同高 28px，初始未激活',
    toolbar.table && toolbar.quote && toolbar.eraser &&
      toolbar.quote.right <= toolbar.table.left + 1 &&
      toolbar.table.right <= toolbar.eraser.left + 1 &&
      Math.abs(toolbar.table.height - 28) <= 1 &&
      Math.abs(toolbar.table.height - toolbar.bold.height) <= 1 &&
      toolbar.pressed === 'false',
    toolbar,
  );

  await openTableMenu(CELL_TRIGGER);
  const popoverState = await evJson(`(() => {
    const pop = document.querySelector('[data-table-popover]');
    if (!pop) return null;
    const r = pop.getBoundingClientRect();
    const disabled = {};
    for (const el of pop.querySelectorAll('[data-table-action]')) disabled[el.getAttribute('data-table-action')] = el.disabled;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 120));
    const dialog = pop.closest('[data-cell-editor]') || document.querySelector('[data-cell-editor]');
    return {
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight },
      cells: pop.querySelectorAll('[data-table-cell]').length,
      disabled,
      hint: pop.textContent.includes('将光标置于表格内'),
      zIndex: getComputedStyle(pop).zIndex,
      dialogZ: dialog ? getComputedStyle(dialog).zIndex : null,
      hitInsidePopover: hit ? pop.contains(hit) : false,
      hitTag: hit ? hit.tagName : null,
    };
  })()`);
  const gridCell24 = await locate('[data-table-popover] [data-table-cell="2-4"]');
  await moveMouse(gridCell24.x, gridCell24.y);
  await sleep(150);
  const sizeLabel = await ev(`document.querySelector('[data-table-size-label]')?.textContent || ''`);
  results.evidence.c02 = { popoverState, sizeLabel };
  assert(
    'C-02',
    '表格菜单：5×8 网格（40 格）、面板在视口内、不在表格内时各项操作禁用并给出提示',
    popoverState &&
      popoverState.cells === 40 &&
      popoverState.rect.left >= 0 && popoverState.rect.top >= 0 &&
      popoverState.rect.right <= popoverState.rect.vw && popoverState.rect.bottom <= popoverState.rect.vh &&
      popoverState.hint === true &&
      popoverState.disabled.addRowAfter === true &&
      popoverState.disabled.mergeCells === true &&
      popoverState.disabled.deleteTable === true &&
      popoverState.disabled.toggleHeaderRow === true,
    results.evidence.c02,
  );
  assert(
    'C-02z',
    '表格下拉浮层位于弹窗之上（层级由 layerStack 按嵌套深度分配：高于弹窗且 ≥ 基准 160，elementFromPoint 命中浮层内部）',
    Boolean(popoverState) &&
      Number(popoverState.zIndex) > Number(popoverState.dialogZ) &&
      Number(popoverState.zIndex) >= 160 &&
      popoverState.hitInsidePopover === true,
    { zIndex: popoverState?.zIndex, dialogZ: popoverState?.dialogZ, hitInsidePopover: popoverState?.hitInsidePopover, hitTag: popoverState?.hitTag },
  );
  const cellSelectionStyle = await evJson(`(() => {
    const active = document.querySelector('[data-table-popover] [data-table-cell="2-4"]');
    const inactive = document.querySelector('[data-table-popover] [data-table-cell="4-7"]');
    const read = (el) => {
      const cs = getComputedStyle(el);
      return { borderTopColor: cs.borderTopColor, outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor, boxShadow: cs.boxShadow, backgroundColor: cs.backgroundColor };
    };
    return active && inactive ? { active: read(active), inactive: read(inactive) } : null;
  })()`);
  results.evidence.c02s = cellSelectionStyle;
  assert(
    'C-02s',
    '网格方块选中态只改边框色（brand ≠ 默认），不出现 outline / box-shadow / 背景高亮',
    Boolean(cellSelectionStyle) &&
      cellSelectionStyle.active.borderTopColor !== cellSelectionStyle.inactive.borderTopColor &&
      (cellSelectionStyle.active.outlineStyle === 'none' || cellSelectionStyle.active.outlineColor === 'rgba(0, 0, 0, 0)') &&
      cellSelectionStyle.active.outlineColor === cellSelectionStyle.inactive.outlineColor &&
      cellSelectionStyle.active.boxShadow === 'none' &&
      cellSelectionStyle.active.backgroundColor === cellSelectionStyle.inactive.backgroundColor,
    cellSelectionStyle,
  );
  assert('C-02b', '悬停网格显示尺寸提示「2 行 × 4 列」', sizeLabel.includes('2 行') && sizeLabel.includes('4 列'), { sizeLabel });
  const gridMetrics = await evJson(`(() => {
    const grid = document.querySelector('[data-table-popover] [data-table-grid]');
    const pop = document.querySelector('[data-table-popover]');
    if (!grid || !pop) return null;
    const cs = getComputedStyle(grid);
    const popRect = pop.getBoundingClientRect();
    const popCs = getComputedStyle(pop);
    const popContentRight = popRect.right - parseFloat(popCs.borderRightWidth || '0') - parseFloat(popCs.paddingRight || '0');
    const popContentWidth = popRect.width - parseFloat(popCs.borderLeftWidth || '0') - parseFloat(popCs.borderRightWidth || '0') - parseFloat(popCs.paddingLeft || '0') - parseFloat(popCs.paddingRight || '0');
    const gridRect = grid.getBoundingClientRect();
    const cells = [...grid.children].map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const round = (v) => Math.round(v * 10) / 10;
    const firstRow = cells.slice(0, 8);
    const colGaps = firstRow.slice(1).map((c, i) => round(c.x - (firstRow[i].x + firstRow[i].w)));
    const rowGaps = [8, 16, 24, 32].map((start) => round(cells[start].y - (cells[start - 8].y + cells[start - 8].h)));
    const lastCell = cells[cells.length - 1];
    return {
      gridTemplateColumns: cs.gridTemplateColumns,
      rowGap: cs.rowGap,
      columnGap: cs.columnGap,
      cellWidths: firstRow.map((c) => round(c.w)),
      cellHeights: cells.slice(0, 8).map((c) => round(c.h)),
      colGaps,
      rowGaps,
      gridWidth: round(gridRect.width),
      gridRightInset: round(popContentRight - gridRect.right),
      lastCellRightGap: round(gridRect.right - (lastCell.x + lastCell.w)),
      popInnerWidth: round(popContentWidth),
    };
  })()`);
  results.evidence.g01 = gridMetrics;
  assert(
    'G-01',
    '插入网格 5 行 × 8 列（40 格）、8 列等宽等高（正方形 ≥18px）、gap 4px、横向铺满菜单内容区（右侧无留白）',
    gridMetrics &&
      gridMetrics.gridTemplateColumns.split(' ').length === 8 &&
      new Set(gridMetrics.gridTemplateColumns.split(' ')).size === 1 &&
      gridMetrics.cellWidths.length === 8 && gridMetrics.cellWidths.every((w) => w >= 18) &&
      gridMetrics.cellWidths.every((w, i) => Math.abs(w - gridMetrics.cellHeights[i]) <= 0.5) &&
      gridMetrics.rowGap === '4px' && gridMetrics.columnGap === '4px' &&
      gridMetrics.colGaps.every((gap) => Math.abs(gap - 4) <= 0.2) && gridMetrics.rowGaps.every((gap) => Math.abs(gap - 4) <= 0.2) &&
      Math.abs(gridMetrics.gridRightInset) <= 0.6 && Math.abs(gridMetrics.lastCellRightGap - 4) <= 0.6 &&
      Math.abs(gridMetrics.gridWidth - gridMetrics.popInnerWidth) <= 1.2,
    gridMetrics,
  );
  await shot('表格-02-工具栏菜单.png');

  await mouseClick(gridCell24.x, gridCell24.y);
  await waitFor(() => ev(`!document.querySelector('[data-table-popover]')`), 3000, 80, '表格菜单关闭');
  await sleep(320);
  const inserted = await tableInfo(CELL_EDITOR);
  const pressedAfterInsert = await ev(`document.querySelector(${JSON.stringify(CELL_TRIGGER)})?.getAttribute('aria-pressed')`);
  results.evidence.c03 = { inserted, pressedAfterInsert };
  assert(
    'C-03',
    '网格选择 2×4 插入：生成 2 行 4 列、首行为表头（4 个 th），表格按钮进入激活态',
    inserted.count === 1 && inserted.rowCount === 2 && inserted.colCount === 4 &&
      inserted.rows[0].length === 4 && inserted.rows[0].every((cell) => cell.tag === 'th') &&
      inserted.rows[1].length === 4 && inserted.rows[1].every((cell) => cell.tag === 'td') &&
      pressedAfterInsert === 'true',
    results.evidence.c03,
  );

  /* C-04 行增删 */
  await clickCell(CELL_EDITOR, 1, 0);
  await clickTableAction(CELL_TRIGGER, 'addRowAfter');
  const afterAddRowAfter = await tableInfo(CELL_EDITOR);
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'addRowBefore');
  const afterAddRowBefore = await tableInfo(CELL_EDITOR);
  results.evidence.c04 = { afterAddRowAfter: { rows: afterAddRowAfter.rowCount, cols: afterAddRowAfter.colCount }, afterAddRowBefore: { rows: afterAddRowBefore.rowCount, cols: afterAddRowBefore.colCount } };
  assert(
    'C-04',
    '下方插入行 → 3 行；上方插入行 → 4 行；行结构完整（每行 4 格）',
    afterAddRowAfter.rowCount === 3 && afterAddRowAfter.rows.every((row) => row.length === 4) &&
      afterAddRowBefore.rowCount === 4 && afterAddRowBefore.rows.every((row) => row.length === 4),
    results.evidence.c04,
  );

  /* C-05 列增 */
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'addColumnAfter');
  const afterAddColAfter = await tableInfo(CELL_EDITOR);
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'addColumnBefore');
  const afterAddColBefore = await tableInfo(CELL_EDITOR);
  results.evidence.c05 = { afterAddColAfter: { rows: afterAddColAfter.rowCount, cols: afterAddColAfter.colCount }, afterAddColBefore: { rows: afterAddColBefore.rowCount, cols: afterAddColBefore.colCount } };
  assert(
    'C-05',
    '右侧插入列 → 5 列；左侧插入列 → 6 列；所有行保持同列数',
    afterAddColAfter.colCount === 5 && afterAddColAfter.rowCount === 4 &&
      afterAddColBefore.colCount === 6 && afterAddColBefore.rowCount === 4 &&
      afterAddColBefore.rows.every((row) => row.reduce((n, cell) => n + cell.colspan, 0) === 6),
    results.evidence.c05,
  );

  /* C-06 行删 / 列删 */
  await clickCell(CELL_EDITOR, 3, 0);
  await clickTableAction(CELL_TRIGGER, 'deleteRow');
  const afterDeleteRow = await tableInfo(CELL_EDITOR);
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'deleteColumn');
  const afterDeleteColumn = await tableInfo(CELL_EDITOR);
  results.evidence.c06 = { afterDeleteRow: { rows: afterDeleteRow.rowCount, cols: afterDeleteRow.colCount }, afterDeleteColumn: { rows: afterDeleteColumn.rowCount, cols: afterDeleteColumn.colCount } };
  assert(
    'C-06',
    '删除行 → 3 行；删除列 → 5 列',
    afterDeleteRow.rowCount === 3 && afterDeleteRow.colCount === 6 &&
      afterDeleteColumn.rowCount === 3 && afterDeleteColumn.colCount === 5,
    results.evidence.c06,
  );

  /* C-07 合并 / 拆分 */
  await clearEditor(CELL_EDITOR);
  const insertedForMerge = await insertTableByGrid(CELL_TRIGGER, 2, 2);
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 3000, 100, '插入 2×2 表格');
  await clickCell(CELL_EDITOR, 0, 0);
  await clickCell(CELL_EDITOR, 0, 1, 8);
  const selectedCells = await ev(`document.querySelectorAll('[data-cell-editor] .rt-content .selectedCell').length`);
  const mergeDisabled = await clickTableAction(CELL_TRIGGER, 'mergeCells');
  await waitFor(async () => {
    const info = await tableInfo(CELL_EDITOR);
    return info.count === 1 && info.rows[0].length === 1 && info.rows[0][0].colspan === 2;
  }, 4000, 120, '合并单元格生效');
  const afterMerge = await tableInfo(CELL_EDITOR);
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'splitCell');
  await waitFor(async () => {
    const info = await tableInfo(CELL_EDITOR);
    return info.count === 1 && info.rows[0].length === 2 && info.rows[0].every((cell) => cell.colspan === 1);
  }, 4000, 120, '拆分单元格生效');
  const afterSplit = await tableInfo(CELL_EDITOR);
  results.evidence.c07 = { selectedCells, mergeDisabled, afterMergeRows: afterMerge.rows[0], afterSplitRows: afterSplit.rows[0] };
  assert(
    'C-07',
    'Shift+点击选中相邻两格 → 合并单元格可用并生成 colspan=2；再拆分恢复两格',
    selectedCells >= 2 && mergeDisabled === false &&
      afterMerge.rows[0].length === 1 && afterMerge.rows[0][0].colspan === 2 &&
      afterSplit.rows[0].length === 2,
    results.evidence.c07,
  );

  /* C-08 表头行切换 */
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'toggleHeaderRow');
  const afterHeaderOff = await tableInfo(CELL_EDITOR);
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'toggleHeaderRow');
  const afterHeaderOn = await tableInfo(CELL_EDITOR);
  results.evidence.c08 = { afterHeaderOff: { th: afterHeaderOff.th, firstRowTags: afterHeaderOff.rows[0].map((cell) => cell.tag) }, afterHeaderOn: { th: afterHeaderOn.th, firstRowTags: afterHeaderOn.rows[0].map((cell) => cell.tag) } };
  assert(
    'C-08',
    '切换表头行：th 2 → 0（首行变 td）→ 再切回 2（首行恢复 th）',
    afterHeaderOff.th === 0 && afterHeaderOff.rows[0].every((cell) => cell.tag === 'td') &&
      afterHeaderOn.th === 2 && afterHeaderOn.rows[0].every((cell) => cell.tag === 'th'),
    results.evidence.c08,
  );

  /* C-09 删除表格 */
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'deleteTable');
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 0, 3000, 100, '删除表格');
  const pressedAfterDelete = await ev(`document.querySelector(${JSON.stringify(CELL_TRIGGER)})?.getAttribute('aria-pressed')`);
  results.evidence.c09 = { tables: (await tableInfo(CELL_EDITOR)).count, pressedAfterDelete };
  assert(
    'C-09',
    '删除表格：表格节点完全移除，表格按钮退出激活态',
    results.evidence.c09.tables === 0 && pressedAfterDelete === 'false',
    results.evidence.c09,
  );

  /* G-03 / G-02：自定义行列数（越界禁用 → 4 行 × 7 列插入） */
  await openTableMenu(CELL_TRIGGER);
  const customInvalid = {};
  await setNativeValue('[data-table-popover] [data-table-custom-rows]', '0');
  customInvalid.rows0 = await ev(`document.querySelector('[data-table-popover] [data-table-custom-insert]')?.disabled`);
  await setNativeValue('[data-table-popover] [data-table-custom-rows]', '51');
  customInvalid.rows51 = await ev(`document.querySelector('[data-table-popover] [data-table-custom-insert]')?.disabled`);
  await setNativeValue('[data-table-popover] [data-table-custom-rows]', '4');
  await setNativeValue('[data-table-popover] [data-table-custom-cols]', '21');
  customInvalid.cols21 = await ev(`document.querySelector('[data-table-popover] [data-table-custom-insert]')?.disabled`);
  await setNativeValue('[data-table-popover] [data-table-custom-cols]', '7');
  customInvalid.validDisabled = await ev(`document.querySelector('[data-table-popover] [data-table-custom-insert]')?.disabled`);
  results.evidence.g03 = customInvalid;
  assert(
    'G-03',
    '自定义行列输入：0 行 / 51 行 / 21 列等越界值禁用「插入」，合法值 4 行 × 7 列启用',
    customInvalid.rows0 === true && customInvalid.rows51 === true && customInvalid.cols21 === true && customInvalid.validDisabled === false,
    customInvalid,
  );
  await click('[data-table-popover] [data-table-custom-insert]');
  await waitFor(() => ev(`!document.querySelector('[data-table-popover]')`), 3000, 80, '自定义插入后菜单关闭');
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 3000, 100, '自定义 4×7 表格出现');
  const customInserted = await tableInfo(CELL_EDITOR);
  results.evidence.g02 = customInserted;
  assert(
    'G-02',
    '自定义行列数插入 4 行 × 7 列（小于 5×8 网格）：行数 4、列数 7、首行 7 个表头单元格',
    customInserted.rowCount === 4 && customInserted.colCount === 7 && customInserted.th === 7 && customInserted.rows.every((row) => row.length === 7),
    { rowCount: customInserted.rowCount, colCount: customInserted.colCount, th: customInserted.th },
  );
  await clickCell(CELL_EDITOR, 0, 0);
  await clickTableAction(CELL_TRIGGER, 'deleteTable');
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 0, 3000, 100, '清空自定义表格');

  /* C-10 菜单可反复开关 */
  const insertedSmall = await insertTableByGrid(CELL_TRIGGER, 1, 1);
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 3000, 100, '插入 1×1 表格');
  await openTableMenu(CELL_TRIGGER);
  const openAgain = await ev(`!!document.querySelector('[data-table-popover]')`);
  await escKey();
  await waitFor(() => ev(`!document.querySelector('[data-table-popover]')`), 3000, 80, 'Esc 关闭表格菜单');
  const closedByEsc = await ev(`!document.querySelector('[data-table-popover]')`);
  results.evidence.c10 = { label: insertedSmall, openAgain, closedByEsc };
  assert('C-10', '表格菜单可反复打开，Esc 可关闭且无残留', openAgain && closedByEsc, results.evidence.c10);

  /* ================================================================ D-02 提炼总结（PromptEditDialog） */
  await clearEditor(CELL_EDITOR);
  await writeClipboard({ html: CLEAN_TABLE_HTML, text: '列一\t列二\n值一\t值二' });
  await focusEditorAtEnd(CELL_EDITOR);
  await pasteClipboard();
  await waitFor(async () => (await tableInfo(CELL_EDITOR))?.count === 1, 4000, 120, '内容区粘贴表格');
  await sleep(500);
  await closeCellEditor();

  await click(`[data-prompt-row="${tempPrompt.id}"] [data-prompt-more]`);
  await sleep(220);
  await click('[data-prompt-action="edit"]');
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(EDIT_DIALOG)})`), 8000, 120, '编辑弹窗打开');
  await sleep(400);
  const REFINED_EDITOR = `${EDIT_DIALOG} [data-prompt-field="refined_summary"] .rt-content`;
  const REFINED_TRIGGER = `${EDIT_DIALOG} [data-prompt-field="refined_summary"] [data-table-menu-trigger]`;
  const hasRefinedTrigger = await ev(`!!document.querySelector(${JSON.stringify(REFINED_TRIGGER)})`);
  await clearEditor(REFINED_EDITOR);
  await insertTableByGrid(REFINED_TRIGGER, 2, 2);
  await waitFor(async () => (await tableInfo(REFINED_EDITOR))?.count === 1, 3000, 100, '提炼总结插入表格');
  const refinedInfo = await tableInfo(REFINED_EDITOR);
  await click(`${EDIT_DIALOG} button[type="submit"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(EDIT_DIALOG)})`), 8000, 120, '编辑弹窗保存关闭');
  const afterEdit = await readPrompt();
  results.evidence.d02raw = { refined: String(afterEdit.refined_summary ?? '').slice(0, 240), content: String(afterEdit.content ?? '').slice(0, 120) };
  const savedRefined = await waitFor(async () => {
    const row = await readPrompt();
    return String(row.refined_summary ?? '').includes('<table') ? row : null;
  }, 6000, 220, '提炼总结保存读回');
  results.evidence.d02 = { hasRefinedTrigger, refinedInfo, savedHasTable: String(savedRefined.refined_summary).includes('<table') };
  assert(
    'D-02',
    '提炼总结编辑器同样有表格菜单：插入 2×2 表格并保存，API 读回 refined_summary 含 <table>',
    hasRefinedTrigger && refinedInfo.count === 1 && refinedInfo.rowCount === 2 && refinedInfo.colCount === 2 &&
      String(savedRefined.refined_summary).includes('<table'),
    results.evidence.d02,
  );

  /* ================================================================ D-03 记事本 */
  await sleep(500);
  await click('[data-notebooks-bar] button', { text: tempNotebook.name });
  await sleep(450);
  if (!(await ev(`!!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`).catch(() => false))) {
    await click('[data-notebooks-bar] button', { text: tempNotebook.name });
  }
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗打开');
  await sleep(400);
  const NB_EDITOR = `${NOTEBOOK_DIALOG} .rt-content`;
  const NB_TRIGGER = `${NOTEBOOK_DIALOG} [data-table-menu-trigger]`;
  await clearEditor(NB_EDITOR);
  await writeClipboard({ html: CLEAN_TABLE_HTML, text: '列一\t列二\n值一\t值二' });
  await focusEditorAtEnd(NB_EDITOR);
  await pasteClipboard();
  await waitFor(async () => (await tableInfo(NB_EDITOR))?.count === 1, 4000, 120, '记事本粘贴表格');
  const notebookInfo = await tableInfo(NB_EDITOR);
  await click(`${NOTEBOOK_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗关闭');
  const savedNotebook = await waitFor(async () => {
    const res = await api(`/projects/${PROJECT_ID}/notebooks`);
    const row = (res.body || []).find((item) => item.id === tempNotebook.id);
    return row && String(row.content ?? '').includes('<table') ? row : null;
  }, 8000, 250, '记事本自动保存表格');
  await click('[data-notebooks-bar] button', { text: tempNotebook.name });
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本重新打开');
  await sleep(400);
  const notebookReopen = await tableInfo(NB_EDITOR);
  await click(`${NOTEBOOK_DIALOG} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NOTEBOOK_DIALOG)})`), 6000, 100, '记事本弹窗关闭');
  results.evidence.d03 = { notebookInfo, savedHasTable: String(savedNotebook.content).includes('<table'), reopen: notebookReopen };
  assert(
    'D-03',
    '记事本粘贴表格：关闭后自动保存 API 读回含 <table>，重开弹窗表格仍在（2×2）',
    notebookInfo.count === 1 && String(savedNotebook.content).includes('<table') &&
      notebookReopen.count === 1 && notebookReopen.rowCount === 2 && notebookReopen.colCount === 2,
    { notebookInfoRows: notebookInfo.rowCount, reopenRows: notebookReopen.rowCount },
  );

  /* ================================================================ N：记事本弹窗表格菜单与浮层关闭
   * 回归用户报告：单击记事本打开的富文本弹窗（非最大化）里，表格下拉菜单的拖选方格与自定义「插入」
   * 点击后下拉与编辑弹窗同时消失、表格未插入；而单元格双击弹窗（Radix Dialog）正常。
   * 每条用例独立记录，失败不中断后续用例（便于红→绿对照）。 */
  {
    const N_EDITOR = `${NB_ANY} .rt-content`;
    const N_TRIGGER = `${NB_ANY} [data-table-menu-trigger]`;
    const N_POPOVER = '[data-table-popover]';
    const isPopoverOpen = () => ev(`!!document.querySelector(${JSON.stringify(N_POPOVER)})`);
    const isNotebookOpen = () => ev(`!!document.querySelector(${JSON.stringify(NB_ANY)})`);
    const notebookLabel = () => ev(`document.querySelector(${JSON.stringify(NB_ANY)})?.getAttribute('aria-label') || ''`);
    const insertTwoByTwo = async () => {
      await insertTableByGrid(N_TRIGGER, 2, 2);
      await waitFor(async () => (await tableInfo(N_EDITOR))?.count === 1, 3000, 100, '记事本插入 2×2 表格');
    };

    await runCase(
      'N-01',
      '单击记事本弹窗：表格菜单拖选网格（悬停 2 行 × 3 列 → 点击）插入 2 行 3 列表格，菜单关闭但编辑弹窗保持打开',
      async () => {
        await openNotebook(tempNotebook.name);
        await clearEditor(N_EDITOR);
        await openTableMenu(N_TRIGGER);
        const gridCount = await ev(`document.querySelectorAll('[data-table-popover] [data-table-cell]').length`);
        const cell = await locate('[data-table-popover] [data-table-cell="2-3"]');
        if (!cell) throw new Error('找不到 2-3 网格');
        await moveMouse(cell.x, cell.y);
        await sleep(150);
        const label = await ev(`document.querySelector('[data-table-size-label]')?.textContent || ''`);
        const style = await evJson(`(() => {
          const pop = document.querySelector('[data-table-popover]');
          const dialog = document.querySelector(${JSON.stringify(NB_ANY)});
          if (!pop || !dialog) return null;
          const active = pop.querySelector('[data-table-cell="2-3"]');
          const inactive = pop.querySelector('[data-table-cell="4-6"]');
          const r = pop.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 60);
          return {
            popZ: Number(getComputedStyle(pop).zIndex),
            dialogZ: Number(getComputedStyle(dialog).zIndex),
            hitInside: Boolean(hit && pop.contains(hit)),
            activeBorder: getComputedStyle(active).borderTopColor,
            inactiveBorder: getComputedStyle(inactive).borderTopColor,
          };
        })()`);
        await mouseClick(cell.x, cell.y);
        await sleep(600);
        const menuClosed = !(await isPopoverOpen());
        const editorStillOpen = await isNotebookOpen();
        const info = await tableInfo(N_EDITOR);
        return {
          pass: gridCount === 40 && label.includes('2 行') && label.includes('3 列') &&
            Boolean(style) && style.popZ > style.dialogZ && style.hitInside &&
            style.activeBorder !== style.inactiveBorder &&
            menuClosed && editorStillOpen &&
            info?.count === 1 && info.rowCount === 2 && info.colCount === 3,
          detail: { gridCount, label, style, menuClosed, editorStillOpen, info: info && { count: info.count, rows: info.rowCount, cols: info.colCount } },
        };
      },
    );

    await runCase(
      'N-02',
      '单击记事本弹窗：表格菜单自定义行列数（2 行 × 4 列）点击「插入」生效，菜单关闭且编辑弹窗保持打开',
      async () => {
        await openNotebook(tempNotebook.name);
        await clearEditor(N_EDITOR);
        await openTableMenu(N_TRIGGER);
        await setNativeValue('[data-table-popover] [data-table-custom-rows]', '2');
        await setNativeValue('[data-table-popover] [data-table-custom-cols]', '4');
        const disabled = await ev(`document.querySelector('[data-table-popover] [data-table-custom-insert]')?.disabled`);
        await click('[data-table-popover] [data-table-custom-insert]');
        await sleep(600);
        const menuClosed = !(await isPopoverOpen());
        const editorStillOpen = await isNotebookOpen();
        const info = await tableInfo(N_EDITOR);
        return {
          pass: disabled === false && menuClosed && editorStillOpen &&
            info?.count === 1 && info.rowCount === 2 && info.colCount === 4,
          detail: { disabled, menuClosed, editorStillOpen, info: info && { count: info.count, rows: info.rowCount, cols: info.colCount } },
        };
      },
    );

    await runCase(
      'N-03',
      '单击记事本弹窗：自定义列数输入框按 Enter 插入 1 行 × 2 列表格，编辑弹窗保持打开',
      async () => {
        await openNotebook(tempNotebook.name);
        await clearEditor(N_EDITOR);
        await openTableMenu(N_TRIGGER);
        await setNativeValue('[data-table-popover] [data-table-custom-rows]', '1');
        await setNativeValue('[data-table-popover] [data-table-custom-cols]', '2');
        await ev(`document.querySelector('[data-table-popover] [data-table-custom-cols]')?.focus()`);
        await sleep(80);
        await dispatchKey({ key: 'Enter', code: 'Enter', vk: 13 });
        await sleep(600);
        const menuClosed = !(await isPopoverOpen());
        const editorStillOpen = await isNotebookOpen();
        const info = await tableInfo(N_EDITOR);
        return {
          pass: menuClosed && editorStillOpen &&
            info?.count === 1 && info.rowCount === 1 && info.colCount === 2,
          detail: { menuClosed, editorStillOpen, info: info && { count: info.count, rows: info.rowCount, cols: info.colCount } },
        };
      },
    );

    await runCase(
      'N-04',
      '单击记事本弹窗：表格菜单打开时 Esc 只关闭菜单不关闭编辑弹窗；再按 Esc 才关闭编辑弹窗',
      async () => {
        await openNotebook(tempNotebook.name);
        await openTableMenu(N_TRIGGER);
        await escKey();
        await sleep(320);
        const menuAfterFirst = await isPopoverOpen();
        const editorAfterFirst = await isNotebookOpen();
        await escKey();
        await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NB_ANY)})`), 4000, 120, '第二次 Esc 关闭记事本弹窗').catch(() => false);
        const editorAfterSecond = await isNotebookOpen();
        return {
          pass: menuAfterFirst === false && editorAfterFirst === true && editorAfterSecond === false,
          detail: { menuAfterFirst, editorAfterFirst, editorAfterSecond },
        };
      },
    );

    await runCase(
      'N-05',
      '单击记事本弹窗：表格菜单内增删行/列、切换表头、删除表格逐项生效且每次菜单关闭后编辑弹窗保持打开',
      async () => {
        await openNotebook(tempNotebook.name);
        await clearEditor(N_EDITOR);
        await insertTwoByTwo();
        const steps = {};
        const action = async (key, actionId, row, col) => {
          if (row !== undefined) await clickCell(N_EDITOR, row, col ?? 0);
          const disabled = await clickTableAction(N_TRIGGER, actionId);
          await sleep(220);
          const info = await tableInfo(N_EDITOR);
          steps[key] = {
            disabled,
            open: await isNotebookOpen(),
            tables: info?.count ?? 0,
            rows: info?.rowCount ?? 0,
            cols: info?.colCount ?? 0,
            th: info?.th ?? 0,
          };
        };
        await action('addRowAfter', 'addRowAfter', 0, 0);
        await action('addColumnAfter', 'addColumnAfter', 0, 0);
        await action('toggleHeaderRowOff', 'toggleHeaderRow', 0, 0);
        await action('toggleHeaderRowOn', 'toggleHeaderRow', 0, 0);
        await action('deleteRow', 'deleteRow', 1, 0);
        await action('deleteColumn', 'deleteColumn', 0, 1);
        await action('deleteTable', 'deleteTable', 0, 0);
        const pass =
          steps.addRowAfter?.open && steps.addRowAfter.rows === 3 && steps.addRowAfter.cols === 2 &&
          steps.addColumnAfter?.open && steps.addColumnAfter.rows === 3 && steps.addColumnAfter.cols === 3 &&
          steps.toggleHeaderRowOff?.open && steps.toggleHeaderRowOff.th === 0 &&
          steps.toggleHeaderRowOn?.open && steps.toggleHeaderRowOn.th === 3 &&
          steps.deleteRow?.open && steps.deleteRow.rows === 2 && steps.deleteRow.cols === 3 &&
          steps.deleteColumn?.open && steps.deleteColumn.rows === 2 && steps.deleteColumn.cols === 2 &&
          steps.deleteTable?.open && steps.deleteTable.tables === 0;
        return { pass, detail: steps };
      },
    );

    await runCase(
      'N-06',
      '单击记事本弹窗：点击弹窗外部空白处仍能关闭弹窗并触发保存，重新打开后网格插入的表格仍在（2×2）',
      async () => {
        await openNotebook(tempNotebook.name);
        await clearEditor(N_EDITOR);
        await insertTwoByTwo();
        const point = await evJson(`(() => {
          const panel = document.querySelector(${JSON.stringify(NB_ANY)});
          if (!panel) return null;
          const r = panel.getBoundingClientRect();
          const x = r.left > 48 ? r.left - 28 : Math.min(window.innerWidth - 12, r.right + 28);
          const y = r.top + Math.min(r.height / 2, 140);
          return { x, y };
        })()`);
        if (!point) throw new Error('无法计算弹窗外坐标');
        await mouseClick(point.x, point.y);
        await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NB_ANY)})`), 6000, 120, '点击外部关闭记事本弹窗');
        const saved = await waitFor(async () => {
          const res = await api(`/projects/${PROJECT_ID}/notebooks`);
          const row = (res.body || []).find((item) => item.id === tempNotebook.id);
          return row && String(row.content ?? '').includes('<table') ? row : null;
        }, 8000, 250, '关闭后自动保存表格');
        await openNotebook(tempNotebook.name);
        const reopened = await tableInfo(N_EDITOR);
        return {
          pass: String(saved.content).includes('<table') &&
            reopened?.count === 1 && reopened.rowCount === 2 && reopened.colCount === 2,
          detail: { savedHasTable: String(saved.content).includes('<table'), reopened: reopened && { rows: reopened.rowCount, cols: reopened.colCount, count: reopened.count } },
        };
      },
    );

    await runCase(
      'N-07',
      '单击记事本弹窗：点击记事本栏内另一个标签直接切换编辑对象（目标记事本内容加载、弹窗保持打开）；切回后表格仍在',
      async () => {
        await openNotebook(tempNotebook.name);
        await click('[data-notebooks-bar] button', { text: tempNotebookB.name });
        await waitFor(async () => (await notebookLabel()).includes(tempNotebookB.name), 4000, 120, '切换到第二个记事本');
        await sleep(420);
        const switchedOpen = await isNotebookOpen();
        const switchedLabel = await notebookLabel();
        const switchedInfo = await tableInfo(N_EDITOR);
        await click('[data-notebooks-bar] button', { text: tempNotebook.name });
        await waitFor(async () => (await notebookLabel()).includes(tempNotebook.name), 4000, 120, '切回第一个记事本');
        await sleep(420);
        const switchedBackOpen = await isNotebookOpen();
        const backInfo = await tableInfo(N_EDITOR);
        return {
          pass: switchedOpen && switchedLabel.includes(tempNotebookB.name) && switchedInfo?.count === 0 &&
            switchedBackOpen && backInfo?.count === 1 && backInfo.rowCount === 2 && backInfo.colCount === 2,
          detail: { switchedOpen, switchedLabel, switchedTables: switchedInfo?.count, switchedBackOpen, backTables: backInfo?.count, backRows: backInfo?.rowCount },
        };
      },
    );

    await runCase(
      'N-08',
      '单击记事本弹窗：最大化后表格菜单网格插入 2 行 × 2 列表格正常且保持最大化；还原后表格仍在',
      async () => {
        await openNotebook(tempNotebook.name);
        await click(`${NB_ANY} button[aria-label="最大化"]`);
        await waitFor(
          () => ev(`!!document.querySelector('[role="dialog"][aria-modal="true"][aria-label^="编辑"] .rt-content')`),
          4000,
          120,
          '记事本弹窗最大化',
        );
        await sleep(350);
        await clearEditor(N_EDITOR);
        await insertTwoByTwo();
        const expandedOpen = await ev(`!!document.querySelector('[role="dialog"][aria-modal="true"][aria-label^="编辑"]')`);
        const expandedInfo = await tableInfo(N_EDITOR);
        await click(`${NB_ANY} button[aria-label="还原"]`);
        await waitFor(
          () => ev(`!!document.querySelector('[role="dialog"][aria-modal="false"][aria-label^="编辑"] .rt-content')`),
          4000,
          120,
          '记事本弹窗还原',
        );
        await sleep(350);
        const normalInfo = await tableInfo(N_EDITOR);
        return {
          pass: expandedOpen && expandedInfo?.count === 1 && expandedInfo.rowCount === 2 && expandedInfo.colCount === 2 &&
            normalInfo?.count === 1 && normalInfo.rowCount === 2 && normalInfo.colCount === 2,
          detail: { expandedOpen, expanded: expandedInfo && { count: expandedInfo.count, rows: expandedInfo.rowCount, cols: expandedInfo.colCount }, normal: normalInfo && { count: normalInfo.count, rows: normalInfo.rowCount, cols: normalInfo.colCount } },
        };
      },
    );

    await runCase(
      'N-09',
      '顶栏全局记事本弹窗 → 单击全局记事本 → 表格菜单网格插入 2 行 × 2 列正常，编辑器与外层 Popover 均保持打开',
      async () => {
        await closeNotebookIfOpen();
        await click('[data-global-notes-trigger]');
        await waitFor(() => ev(`!!document.querySelector('[data-global-notes-popover]')`), 4000, 120, '全局记事本弹窗打开');
        await sleep(280);
        await click('[data-global-notes-popover] button', { text: tempGlobalNotebook.name });
        await waitFor(
          () => ev(`!!document.querySelector(${JSON.stringify(NB_ANY)}) && !!document.querySelector(${JSON.stringify(`${NB_ANY} .rt-content`)})`),
          6000,
          120,
          '全局记事本编辑器打开',
        );
        await sleep(400);
        await clearEditor(N_EDITOR);
        await insertTwoByTwo();
        const editorOpen = await isNotebookOpen();
        const outerOpen = await ev(`!!document.querySelector('[data-global-notes-popover]')`);
        const info = await tableInfo(N_EDITOR);
        await click(`${NB_ANY} button[aria-label="关闭"]`);
        await waitFor(() => ev(`!document.querySelector(${JSON.stringify(NB_ANY)})`), 6000, 120, '全局记事本编辑器关闭');
        await sleep(200);
        const outerAfterEditorClose = await ev(`!!document.querySelector('[data-global-notes-popover]')`);
        await escKey();
        await waitFor(() => ev(`!document.querySelector('[data-global-notes-popover]')`), 4000, 120, '全局记事本外层弹窗关闭').catch(() => false);
        const outerAfterEsc = await ev(`!!document.querySelector('[data-global-notes-popover]')`);
        return {
          pass: editorOpen && outerOpen && info?.count === 1 && info.rowCount === 2 && info.colCount === 2 &&
            outerAfterEditorClose === true && outerAfterEsc === false,
          detail: { editorOpen, outerOpen, tables: info?.count, rows: info?.rowCount, cols: info?.colCount, outerAfterEditorClose, outerAfterEsc },
        };
      },
    );
  }

  /* ================================================================ D-04 只读详情渲染表格 */
  await click(`[data-prompt-row="${tempPrompt.id}"] [data-prompt-more]`);
  await sleep(220);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 8000, 120, '详情弹窗打开');
  await sleep(350);
  const detailStyle = await evJson(`(() => {
    const root = document.querySelector('[role="dialog"][data-prompt-detail-dialog] .rt-view');
    if (!root) return null;
    const table = root.querySelector('table');
    if (!table) return { tables: 0 };
    const td = table.querySelector('td');
    const th = table.querySelector('th');
    const ts = getComputedStyle(table);
    const tds = td ? getComputedStyle(td) : null;
    const ths = th ? getComputedStyle(th) : null;
    return {
      tables: root.querySelectorAll('table').length,
      rows: table.querySelectorAll('tr').length,
      borderCollapse: ts.borderCollapse,
      tdBorderStyle: tds ? tds.borderTopStyle : null,
      tdBorderWidth: tds ? tds.borderTopWidth : null,
      tdPadding: tds ? tds.paddingTop : null,
      thFontWeight: ths ? ths.fontWeight : null,
      thBackground: ths ? ths.backgroundColor : null,
      cellText: td ? td.textContent.trim() : null,
    };
  })()`);
  results.evidence.d04 = detailStyle;
  assert(
    'D-04',
    '项目详情只读区渲染表格：border-collapse、单元格 1px 实线边框、表头加粗浅底',
    detailStyle && detailStyle.tables >= 1 && detailStyle.rows === 2 &&
      detailStyle.borderCollapse === 'collapse' &&
      detailStyle.tdBorderStyle === 'solid' && detailStyle.tdBorderWidth === '1px' &&
      Number(detailStyle.thFontWeight) >= 600 && detailStyle.thBackground !== 'rgba(0, 0, 0, 0)',
    detailStyle,
  );
  await shot('表格-03-只读详情.png');
  await escKey();
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 6000, 120, '详情弹窗关闭');

  /* ================================================================ A-02 安全清洗 */
  const maliciousPatch = await api(`/prompts/${tempPrompt.id}`, { method: 'PATCH', body: { content: MALICIOUS_TABLE_HTML } });
  if (maliciousPatch.status !== 200) throw new Error(`写入安全样本失败 ${maliciousPatch.status}`);
  await waitForPage(`/projects/${PROJECT_ID}`, ROW_READY);
  await click(`[data-prompt-row="${tempPrompt.id}"] [data-prompt-more]`);
  await sleep(220);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 8000, 120, '安全样本详情打开');
  await sleep(350);
  const sanitized = await evJson(`(() => {
    const root = document.querySelector('[role="dialog"][data-prompt-detail-dialog] .rt-view');
    if (!root) return null;
    const td = root.querySelector('td');
    return {
      hasTable: Boolean(root.querySelector('table')),
      hasColspan: td ? td.getAttribute('colspan') === '2' : false,
      hasScript: Boolean(root.querySelector('script')),
      hasOnclick: Boolean(td && td.hasAttribute('onclick')),
      hasInlineStyle: Boolean(td && td.hasAttribute('style')),
      hasStrong: Boolean(td && td.querySelector('strong')),
      imgSrcs: [...root.querySelectorAll('img')].map((img) => img.getAttribute('src')).filter(Boolean),
      xss: typeof window.__xss === 'undefined' ? null : window.__xss,
      html: root.innerHTML.slice(0, 500),
    };
  })()`);
  results.evidence.a02 = sanitized;
  assert(
    'A-02',
    'sanitizeRich 保留表格结构与 colspan/粗体，剥离 script、onclick、内联 style 与外链图片',
    sanitized && sanitized.hasTable && sanitized.hasColspan && sanitized.hasStrong &&
      !sanitized.hasScript && !sanitized.hasOnclick && !sanitized.hasInlineStyle &&
      sanitized.imgSrcs.length === 0 && sanitized.xss === null,
    { ...sanitized, html: undefined },
  );
  await escKey();
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(DETAIL_DIALOG)})`), 6000, 120, '详情弹窗关闭');

  /* ================================================================ E：复制闭环 */
  const copyContent = `<p>复制验收起点</p>${CLEAN_TABLE_HTML}<p><img src="data:image/png;base64,${PNG_BASE64}" alt="复制图.png"></p>`;
  await api(`/prompts/${tempPrompt.id}`, { method: 'PATCH', body: { content: copyContent } });
  await waitForPage(`/projects/${PROJECT_ID}`, ROW_READY);
  await openCellEditor();
  await focusEditorAtEnd(CELL_EDITOR);
  await ctrlA();
  await sleep(120);
  await ctrlC();
  let clipTable;
  try {
    clipTable = await waitClipboard(
      (clip) =>
        clip.html.includes('<table') &&
        clip.html.includes('data:image/png;base64,') &&
        clip.text.includes('复制验收起点') &&
        clip.text.includes('列一'),
      '复制含表格内容的剪贴板',
      5000,
    );
  } catch (error) {
    results.evidence.e01fail = await readClipboard();
    results.evidence.e01editor = await ev(`document.querySelector(${JSON.stringify(CELL_EDITOR)})?.innerHTML.slice(0, 400) || ''`);
    results.evidence.e01toast = await ev(`([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`);
    throw error;
  }
  results.evidence.e01 = { types: clipTable.types, text: clipTable.text, htmlLength: clipTable.html.length, hasTable: clipTable.html.includes('<table'), hasImage: clipTable.html.includes('data:image/png;base64,') };
  assert(
    'E-01',
    '复制含表格与图片的选区：HTML 保留 <table> 与内联图；纯文本单元格以 Tab 分隔、行换行',
    clipTable.html.includes('<table') && clipTable.html.includes('data:image/png;base64,') &&
      clipTable.text.includes('复制验收起点') &&
      clipTable.text.includes('列一\t列二') &&
      clipTable.text.includes('值一\t值二') &&
      clipTable.text.includes('复制图.png'),
    results.evidence.e01,
  );

  /* E-02 粘回自己 */
  await ctrlA();
  await sleep(80);
  await backspace();
  await sleep(300);
  await waitFor(() => ev(`(() => { const root = document.querySelector(${JSON.stringify(CELL_EDITOR)}); return root && !root.querySelector('table'); })()`), 4000, 100, '清空编辑器');
  await focusEditorAtEnd(CELL_EDITOR);
  await pasteClipboard();
  await waitFor(async () => {
    const info = await tableInfo(CELL_EDITOR);
    const tags = await ev(`document.querySelectorAll('[data-cell-editor] .rt-content [data-attachment]').length`);
    return info?.count === 1 && tags >= 1;
  }, 10000, 180, '粘回自己恢复表格与附件');
  const pastedBack = await tableInfo(CELL_EDITOR);
  const pasteBackState = await evJson(`(() => {
    const root = document.querySelector(${JSON.stringify(CELL_EDITOR)});
    return {
      tables: root.querySelectorAll('table').length,
      rows: root.querySelectorAll('table tr').length,
      attachments: root.querySelectorAll('[data-attachment]').length,
      hasBase64: (root.innerHTML || '').includes('data:image'),
    };
  })()`);
  results.evidence.e02 = { pastedBack, pasteBackState };
  assert(
    'E-02',
    '复制内容粘回编辑器：表格保持 2×2；内联图重新上传为附件，正文无 base64、无重复表格',
    pastedBack.count === 1 && pastedBack.rowCount === 2 && pastedBack.colCount === 2 &&
      pastedBack.rows[1][0].text === '值一' &&
      pasteBackState.attachments === 1 && !pasteBackState.hasBase64,
    results.evidence.e02,
  );
  await sleep(600);
  await closeCellEditor();
  const savedE02 = await waitPromptContent((content) => content.includes('<table') && content.includes('data-attachment'), 'E-02 保存读回');
  results.evidence.e02Saved = { hasTable: String(savedE02.content).includes('<table'), hasBase64: String(savedE02.content).includes('data:image') };
  assert(
    'E-02b',
    '粘回后保存：数据库正文含 <table> 与附件引用，不含 base64',
    String(savedE02.content).includes('<table') && String(savedE02.content).includes('data-attachment') && !String(savedE02.content).includes('data:image'),
    results.evidence.e02Saved,
  );

  /* ================================================================ F：样式 token 未改 */
  const cssDiff = spawnSync('git', ['diff', '-U0', '--', 'src/index.css'], { cwd: ROOT, encoding: 'utf8' });
  const droppedCss = (cssDiff.stdout || '').split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---'));
  const removedTokenDefs = droppedCss.filter((line) => /--[\w-]+\s*:/.test(line));
  results.evidence.f03 = { droppedCss, removedTokenDefs };
  assert('F-03', 'src/index.css 未删除/改写任何颜色 token 定义（::selection 前景色改为继承属于选中态修复）', removedTokenDefs.length === 0, results.evidence.f03);

  /* 页面运行期错误 */
  const pageErrors = await ev(`window.__errs || []`);
  results.evidence.pageErrors = pageErrors;
  assert('F-04', '全程无页面运行期错误与未处理 Promise 拒绝', pageErrors.length === 0, { pageErrors });
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    cdp?.close();
  } catch {
    /* ignore */
  }
  try {
    chrome?.kill();
  } catch {
    /* ignore */
  }
  try {
    host?.kill();
  } catch {
    /* ignore */
  }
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
  } catch {
    /* ignore */
  }
  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(results.summary, null, 2));
  if (results.fatal || failed.length > 0) process.exitCode = 1;
}
