/**
 * 富文本剪贴板、窗口右键菜单与标签选中态 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 覆盖 docs/验收/2026-12-19-富文本剪贴板-验收文档.md 与 2026-12-20-剪贴板绝对路径与右键菜单-验收文档.md：
 *   M-01..M-12 右键菜单模板（纯函数）+ pageContext / resolveMenuState 真实代码路径
 *   C/P        复制：文字 / 单图位图 / 多图无位图 / 图文混合 / 文件绝对路径 / 历史内联图
 *   B-00..B-02 附件标签选中态：边框 2px + padding 1px、无 outline、盒尺寸不变、取消选中恢复
 *   X-01..X-02 剪切与撤销
 *   P-01       复制内容粘回本应用 → 图片重新物化为附件，正文不写 base64
 *   V-01       只读详情区复制同样物化
 *   E-01       空选区不接管
 *   R-04       src/index.css 只改选中态、颜色 token 零改动
 *
 * 判据以「从剪贴板读回的内容」为准（`navigator.clipboard.read()`），而不是只断言内部变量。
 * Windows 系统剪贴板格式由 Electron 真机验收覆盖（无头 Chrome 的写入不进系统剪贴板）。
 *
 * 用法：node docs/tools/verify-clipboard.mjs [chromePath]
 * 结果：docs/验收/验收结果-2026-12-19-剪贴板.json + 截图 docs/验收/剪贴板-*.png
 * 全程使用临时 PD_HOME（种子 data/backups/db-2026-12-18.json），不触碰用户真实数据。
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { menuTemplate, pageContext, resolveMenuState } from '../../desktop/context-menu.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHROME = process.argv[2] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-19-剪贴板.json');
const SHOT_PREFIX = process.env.PD_VERIFY_PREFIX ?? '剪贴板-';
const PORT = Number(process.env.PD_VERIFY_PORT || 42851);
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9381);
const PROJECT_ID = 12;
const TMP = mkdtempSync(join(tmpdir(), 'pd-clipboard-'));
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
  evidence: {},
  screenshots: [],
  fatal: null,
};
const assert = (id, name, pass, detail = {}) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};
async function waitFor(fn, timeout = 10000, interval = 150, label = 'condition') {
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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 200)}）`);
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
let promptId = 0;
/** 验收创建的资源，结束后删除 */
const created = { promptId: 0, files: [] };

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
async function shot(name) {
  const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = SHOT_PREFIX + name;
  writeFileSync(join(ROOT, 'docs', '验收', file), Buffer.from(data.data, 'base64'));
  results.screenshots.push(file);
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
  await mouseClick(x, y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 });
}
async function locate(selector, options = {}) {
  const { index = 0 } = options;
  const raw = await ev(`(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = els[${index}];
    if (!el) return JSON.stringify(null);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  })()`);
  return raw && raw !== 'null' ? JSON.parse(raw) : null;
}
async function click(selector, options) {
  const pos = await locate(selector, options);
  if (!pos) throw new Error(`未找到可点击元素：${selector}`);
  await mouseClick(pos.x, pos.y);
  await sleep(120);
}
async function dblclick(selector) {
  const pos = await locate(selector);
  if (!pos) throw new Error(`未找到可双击元素：${selector}`);
  await mouseDblClick(pos.x, pos.y);
  await sleep(160);
}
/** Ctrl + 字母（modifiers: 2 = Ctrl） */
async function ctrlKey(key, code, vk) {
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', {
      type,
      modifiers: 2,
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
  }
}
const CTRL = {
  c: () => ctrlKey('c', 'KeyC', 67),
  x: () => ctrlKey('x', 'KeyX', 88),
  v: () => ctrlKey('v', 'KeyV', 86),
  a: () => ctrlKey('a', 'KeyA', 65),
  z: () => ctrlKey('z', 'KeyZ', 90),
  end: async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', {
        type,
        key: 'End',
        code: 'End',
        windowsVirtualKeyCode: 35,
        nativeVirtualKeyCode: 35,
        modifiers: 2,
      });
    }
  },
};

/* ------------------------------------------------------------- 宿主与页面 */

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
async function apiUpload({ promptId: scopePromptId, name, mime, buffer }) {
  const params = new URLSearchParams();
  if (scopePromptId !== undefined) params.set('prompt_id', String(scopePromptId));
  if (name !== undefined) params.set('name', name);
  if (mime !== undefined) params.set('mime', mime);
  const res = await fetch(`${BASE}/api/files?${params.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...AUTH_HEADERS },
    body: buffer,
  });
  const text = await res.text();
  const payload = text ? JSON.parse(text) : null;
  if (!res.ok || !payload) throw new Error(`上传附件失败（HTTP ${res.status}）：${text.slice(0, 160)}`);
  return payload;
}
async function gotoPrompt() {
  await cdp.send('Page.navigate', { url: `${BASE}/projects/${PROJECT_ID}` });
  await waitFor(
    () => ev(`document.readyState === 'complete' && !!document.querySelector('[data-prompt-row="${promptId}"]')`).catch(() => false),
    20000,
    200,
    '项目详情行',
  );
}
async function openCellEditor() {
  await dblclick(`[data-cell="${promptId}-content"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-cell-editor]')`), 10000, 120, '内容编辑弹窗');
  await click('[data-cell-editor] .rt-content');
  await sleep(220);
}
async function pressEscape() {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
}
async function closeCellEditor() {
  await pressEscape();
  await waitFor(() => ev(`!document.querySelector('[data-cell-editor]')`), 6000, 120, '编辑弹窗关闭');
}

/* --------------------------------------------------------------- 剪贴板 */

/** 读回系统剪贴板：目标应用看到什么，就返回什么 */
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
    out.error = String(error && error.message || error);
  }
  return out;
})()`;

function readClipboard() {
  return evJson(READ_CLIPBOARD);
}
async function waitClipboard(predicate, label, timeout = 12000) {
  return waitFor(async () => {
    const clip = await readClipboard();
    return clip && !clip.error && predicate(clip) ? clip : null;
  }, timeout, 160, label);
}
/** Windows 系统剪贴板格式由 Electron 真机验收覆盖（无头 Chrome 的写入不进系统剪贴板） */

/** 等待编辑器内的附件标签数量 */
async function waitAttachmentCount(expected, timeout = 15000) {
  return waitFor(
    () => ev(`document.querySelectorAll('[data-cell-editor] .rt-content [data-attachment]').length === ${expected}`),
    timeout,
    150,
    `附件数 ${expected}`,
  );
}

/* ------------------------------------------------------------------ 主流程 */

try {
  /* 0. 右键菜单模板（纯函数，不需要启动应用） */
  const editableSelected = menuTemplate({ editable: true, hasSelection: true });
  const editableEmpty = menuTemplate({ editable: true, hasSelection: false });
  const readOnlySelected = menuTemplate({ editable: false, hasSelection: true });
  const withLink = menuTemplate({
    editable: true,
    hasSelection: true,
    linkURL: 'https://example.com/a',
  });
  const emptyPage = menuTemplate({ editable: false, hasSelection: false });
  const embedded = menuTemplate({ editable: true, hasSelection: true }, { reload: true });
  const ids = (list) => list.filter((item) => item.type !== 'separator').map((item) => item.id);
  const enabled = (list, id) => list.find((item) => item.id === id)?.enabled;

  results.evidence.m01 = ids(editableSelected);
  assert(
    'M-01',
    '编辑器内选中右键：剪切/复制/粘贴/全选四项齐全且剪切复制可用',
    JSON.stringify(ids(editableSelected)) === JSON.stringify(['cut', 'copy', 'paste', 'selectAll']) &&
      enabled(editableSelected, 'cut') === true &&
      enabled(editableSelected, 'copy') === true,
    editableSelected,
  );
  assert(
    'M-02',
    '编辑器内无选区右键：剪切/复制置灰，粘贴/全选可用',
    enabled(editableEmpty, 'cut') === false &&
      enabled(editableEmpty, 'copy') === false &&
      enabled(editableEmpty, 'paste') === true &&
      enabled(editableEmpty, 'selectAll') === true,
    editableEmpty,
  );
  assert(
    'M-03',
    '只读区选中右键：复制/全选，无剪切',
    JSON.stringify(ids(readOnlySelected)) === JSON.stringify(['copy', 'selectAll']),
    readOnlySelected,
  );
  assert(
    'M-05',
    '页面空白处无可编辑项与选区：不弹空菜单',
    ids(emptyPage).length === 0,
    emptyPage,
  );
  assert(
    'M-06',
    '外链右键：复制链接地址 + 在浏览器中打开',
    JSON.stringify(ids(withLink)) ===
      JSON.stringify(['cut', 'copy', 'paste', 'selectAll', 'copyLink', 'openLink']),
    withLink,
  );
  assert('M-08', '内嵌网站视图右键：编辑项 + 重新加载', ids(embedded).includes('reload'), embedded);

  /* 1. 隔离数据目录 + 宿主 */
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
  RUNTIME = await waitFor(
    () => {
      const file = join(HOME, 'runtime.json');
      if (!existsSync(file)) return null;
      try {
        return JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        return null;
      }
    },
    25000,
    150,
    'runtime.json',
  );
  if (RUNTIME.port !== PORT) throw new Error(`验收需要固定端口 ${PORT}，实际 ${RUNTIME.port}：${hostOutput.slice(-240)}`);
  BASE = RUNTIME.origin;

  /* 2. 登录（首个账号接管种子数据） */
  const codeRes = await fetch(`${BASE}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email: 'clipboard@example.com' }),
  });
  const codeBody = await codeRes.json();
  const loginRes = await fetch(`${BASE}/api/auth/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email: 'clipboard@example.com', code: codeBody.code }),
  });
  const login = await loginRes.json();
  if (!loginRes.ok || !login.token) throw new Error(`登录失败：${JSON.stringify(login)}`);
  ACCOUNT_TOKEN = login.token;
  AUTH_HEADERS = { 'x-pd-key': RUNTIME.key, 'x-pd-account': ACCOUNT_TOKEN };

  const projectList = (await api('/projects')).body || [];
  if (!projectList.some((project) => project.id === PROJECT_ID)) throw new Error('种子数据缺少项目 12');

  /* 3. 固定样本：一条提示词 = 两段文字 + 三张 PNG 附件 + 一个 txt 附件 */
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pngBuffer = Buffer.from(pngBase64, 'base64');
  const temp = (await api(`/projects/${PROJECT_ID}/prompts`, { method: 'POST', body: { sort_order: 999 } })).body;
  if (!temp?.id) throw new Error('创建临时提示词失败');
  promptId = temp.id;
  created.promptId = temp.id;

  const img1 = await apiUpload({ promptId, name: '截图-验收-01.png', mime: 'image/png', buffer: pngBuffer });
  const img2 = await apiUpload({ promptId, name: '截图-验收-02.png', mime: 'image/png', buffer: pngBuffer });
  const img3 = await apiUpload({ promptId, name: '截图-验收-03.png', mime: 'image/png', buffer: pngBuffer });
  const txt = await apiUpload({
    promptId,
    name: '复制验收说明.txt',
    mime: 'text/plain',
    buffer: Buffer.from('复制验收说明正文', 'utf8'),
  });
  created.files = [img1.id, img2.id, img3.id, txt.id];

  const tag = (meta) =>
    `<a data-attachment="" data-file="${meta.id}" data-name="${meta.name}" data-size="${meta.size}" data-mime="${meta.mime}" data-kind="${meta.kind}" data-url="${meta.url}" data-path="${meta.storage_path}" data-code="${meta.code}" href="${meta.url}">${meta.name}</a>`;
  const content =
    `<p>复制验收第一段：影片域输入框聚焦后边框变亮。</p>` +
    `<p>图一${tag(img1)}图二${tag(img2)}图三${tag(img3)}附件${tag(txt)}</p>`;
  const patched = await api(`/prompts/${promptId}`, { method: 'PATCH', body: { content } });
  if (patched.status !== 200) throw new Error(`写入验收正文失败：${patched.status}`);

  /* 4. 启动 Chrome + CDP */
  const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-clip-'));
  const entryUrl = `${BASE}/?key=${encodeURIComponent(RUNTIME.key)}`;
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
    entryUrl,
  ]);
  await waitFor(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).ok;
      } catch {
        return false;
      }
    },
    20000,
    250,
    'CDP 调试端口',
  );
  const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = list.find((item) => item.type === 'page');
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.bringToFront').catch(() => undefined);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(ACCOUNT_TOKEN)}); } catch (e) {}`,
  });
  await setViewport(1600, 900);
  await cdp.send('Browser.grantPermissions', {
    origin: BASE,
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  }).catch(() => undefined);
  await cdp.send('Page.navigate', { url: entryUrl });
  await waitFor(
    () => ev(`document.readyState === 'complete' && !!document.querySelector('[data-app-shell], [data-app-content], [data-login-gate]')`).catch(() => false),
    20000,
    200,
    '入口会话',
  );
  await gotoPrompt();

  /* ================================================================ C：复制 */
  await openCellEditor();
  results.evidence.editorImages = await evJson(`(() => [...document.querySelectorAll('[data-cell-editor] .rt-content img')].map((img) => ({
    src: (img.getAttribute('src') || '').slice(0, 48),
    alt: img.getAttribute('alt'),
    className: img.className,
    parent: img.parentElement ? img.parentElement.tagName : null,
  })))()`);
  results.evidence.editorHtmlPreview = await ev(
    `(document.querySelector('[data-cell-editor] .rt-content')?.innerHTML || '').slice(0, 600)`,
  );
  const pathSep = String(DATA_DIR).includes('\\') ? '\\' : '/';
  const absOf = (storagePath) =>
    `${String(DATA_DIR).replace(/[\\/]+$/, '')}${pathSep}${String(storagePath).split('/').join(pathSep)}`;
  const img1Abs = absOf(img1.storage_path);
  const img2Abs = absOf(img2.storage_path);
  const img3Abs = absOf(img3.storage_path);
  const txtAbs = absOf(txt.storage_path);
  results.evidence.expectedPaths = { dataDir: DATA_DIR, img1Abs, img2Abs, img3Abs, txtAbs };

  /* S-01：无附件选区同步写入（零延迟、不依赖异步 API） */
  await ev(`window.__pdClipSpy = { calls: 0 }; true`);
  await ev(`(() => {
    const proto = navigator.clipboard;
    if (!proto || proto.__pdSpy) return false;
    const original = proto.write;
    proto.__pdSpy = true;
    proto.write = function (...args) { window.__pdClipSpy.calls += 1; return original.apply(this, args); };
    return true;
  })()`);
  const plainRange = await evJson(`(() => {
    const p = document.querySelector('[data-cell-editor] .rt-content p');
    if (!p) return null;
    const range = document.createRange();
    range.selectNodeContents(p);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { text: (selection.toString() || '').slice(0, 40) };
  })()`);
  await sleep(120);
  await CTRL.c();
  const clipPlain = await waitClipboard(
    (clip) => clip.text.includes('复制验收第一段') && clip.html.includes('复制验收第一段') && !clip.types.includes('image/png'),
    '纯文字选区复制',
  );
  const spyCalls = await ev(`window.__pdClipSpy.calls`);
  const syncClipboard = await evJson(`(() => {
    const data = new DataTransfer();
    const editor = document.querySelector('[data-cell-editor] .rt-content');
    const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data });
    editor.dispatchEvent(event);
    return { defaultPrevented: event.defaultPrevented, text: data.getData('text/plain').slice(0, 40), html: data.getData('text/html').slice(0, 60) };
  })()`);
  results.evidence.s01 = { plainRange, types: clipPlain.types, text: clipPlain.text.slice(0, 60), htmlLen: clipPlain.html.length, asyncWriteCalls: spyCalls, syncClipboard };
  assert(
    'S-01',
    '无附件选区复制：在 copy 事件内同步写入 text/plain + text/html（preventDefault），不调用异步 navigator.clipboard.write',
    Boolean(plainRange?.text) &&
      clipPlain.types.includes('text/plain') && clipPlain.types.includes('text/html') &&
      clipPlain.text.trim() === '复制验收第一段：影片域输入框聚焦后边框变亮。' &&
      clipPlain.html.includes('复制验收第一段') &&
      syncClipboard.defaultPrevented === true &&
      syncClipboard.text === plainRange.text &&
      syncClipboard.html.includes('复制验收第一段') &&
      spyCalls === 0,
    results.evidence.s01,
  );

  /* P-01..P-02：全选复制（图文 + 文件混合）→ text/plain 绝对路径、HTML alt 绝对路径、无死链、无位图 */
  await ctrlKey('a', 'KeyA', 65);
  await sleep(150);
  await CTRL.c();
  const clipAll = await waitClipboard(
    (clip) => (clip.html.match(/<img/g) || []).length === 3 && clip.text.includes(img1Abs),
    '全选复制后剪贴板出现三张内联图与绝对路径',
  );
  results.evidence.c03 = {
    types: clipAll.types,
    imgCount: (clipAll.html.match(/<img/g) || []).length,
    dataUrlCount: (clipAll.html.match(/data:image\/png;base64,/g) || []).length,
    hasApiLink: clipAll.html.includes('/api/files/'),
    text: clipAll.text.slice(0, 400),
    pngBytes: clipAll.pngBytes,
  };
  assert(
    'C-03',
    '三张截图全部物化为内联 data URL（alt 为绝对路径，顺序与正文一致）',
    (clipAll.html.match(/<img/g) || []).length === 3 &&
      (clipAll.html.match(/data:image\/png;base64,/g) || []).length === 3 &&
      clipAll.html.includes(`alt="${img1Abs}"`) &&
      clipAll.html.includes(`alt="${img3Abs}"`),
    results.evidence.c03,
  );
  assert(
    'C-02',
    '剪贴板 HTML 不再包含指向本地服务的附件死链',
    !clipAll.html.includes('/api/files/') && !clipAll.html.includes('data-attachment'),
    { hasApiLink: clipAll.html.includes('/api/files/') },
  );
  assert(
    'C-04',
    '文字与图片混合复制：文字完整、图片与文件均用绝对路径',
    clipAll.text.includes('复制验收第一段') &&
      clipAll.text.includes(`[图片: ${img1Abs}]`) &&
      clipAll.text.includes(`[图片: ${img2Abs}]`) &&
      clipAll.text.includes(`[图片: ${img3Abs}]`) &&
      clipAll.text.includes(txtAbs) &&
      clipAll.html.includes(txtAbs),
    { text: clipAll.text.slice(0, 400) },
  );
  assert(
    'P-05',
    '绝对路径与数据目录同源（分隔符一致、无重复斜杠）',
    !clipAll.text.includes(`${pathSep}${pathSep}`) && !clipAll.text.includes('/projects/12/files/'),
    { pathSep, sample: img1Abs },
  );
  assert(
    'C-12',
    '图文混合内容不写 image/png 位图通道（避免目标端只把一张图追加到末尾）',
    clipAll.types.includes('text/plain') &&
      clipAll.types.includes('text/html') &&
      !clipAll.types.includes('image/png'),
    { types: clipAll.types, pngBytes: clipAll.pngBytes },
  );
  /* 无头 Chrome 的写入不进 Windows 系统剪贴板，系统格式由 Electron 真机验收覆盖（见验收文档） */
  results.evidence.systemFormatsNote = 'headless-chrome-does-not-write-system-clipboard';
  await shot('01-复制三图.png');

  /* B-01：未选中时标签样式（边框 1px / 内边距 2px / 无 outline） */
  const tagExpr = (name) => `(() => {
    const el = document.querySelector('[data-cell-editor] .rt-content a[data-kind="image"][data-name="${name}"]');
    if (!el) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return JSON.stringify({
      borderTopWidth: cs.borderTopWidth, paddingTop: cs.paddingTop,
      outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth,
      width: Math.round(r.width * 100) / 100, height: Math.round(r.height * 100) / 100,
      selected: el.classList.contains('ProseMirror-selectednode'),
    });
  })()`;
  const tagBefore = JSON.parse(await ev(tagExpr('截图-验收-01.png')));
  results.evidence.tagBefore = tagBefore;
  assert(
    'B-00',
    '未选中标签：边框 1px、内边距 2px、无 outline',
    tagBefore.borderTopWidth === '1px' && tagBefore.paddingTop === '2px' && tagBefore.outlineStyle === 'none' && !tagBefore.selected,
    tagBefore,
  );

  /* 单张图片：真实点击标签 → NodeSelection（Esc 只关预览）→ 选中态样式 + 右键上下文 + 位图通道 */
  const imageTag = await evJson(`(() => {
    const el = document.querySelector('[data-cell-editor] .rt-content a[data-kind="image"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: el.getAttribute('data-name') };
  })()`);
  await moveMouse(imageTag.x, imageTag.y);
  await mouseClick(imageTag.x, imageTag.y);
  await sleep(450);
  await pressEscape(); // 只关原图预览，不改选区
  await sleep(350);

  /* B-01：选中态 = 自身边框加粗一倍（2px）+ padding 等量收回（1px），无 outline，盒尺寸不变 */
  const tagSelected = JSON.parse(await ev(tagExpr('截图-验收-01.png')));
  results.evidence.tagSelected = tagSelected;
  assert(
    'B-01',
    '选中标签：自身边框 2px、内边距 1px、无彩色外描边，盒尺寸不变',
    tagSelected.selected === true &&
      tagSelected.borderTopWidth === '2px' &&
      tagSelected.paddingTop === '1px' &&
      tagSelected.outlineStyle === 'none' &&
      Math.abs(tagSelected.width - tagBefore.width) <= 1 &&
      Math.abs(tagSelected.height - tagBefore.height) <= 1,
    { before: tagBefore, selected: tagSelected },
  );
  await shot('标签选中-01-边框加粗.png');

  /* M-11：真实 resolveMenuState 代码路径 —— Chromium 参数为「不可编辑 + 空选区 + 附件链接」，
     经页面 DOM 探针补全后应出 4 项编辑菜单且抑制附件链接项 */
  const stubContents = { executeJavaScript: (code) => evJson(code) };
  const tagParams = {
    isEditable: false,
    selectionText: '',
    linkURL: `${BASE}/api/files/${img1.id}/raw`,
    x: imageTag.x,
    y: imageTag.y,
    mediaType: 'none',
    hasImageContents: false,
  };
  const tagPageCtx = await evJson(`(${pageContext.toString()})({x: ${imageTag.x}, y: ${imageTag.y}})`);
  const resolvedTag = await resolveMenuState(stubContents, tagParams);
  const tagMenu = menuTemplate(resolvedTag);
  const tagMenuIds = tagMenu.filter((item) => item.type !== 'separator').map((item) => item.id);
  results.evidence.m11 = { tagPageCtx, resolvedTag, tagMenuIds };
  assert(
    'M-11',
    '右键附件标签：探测补全为可编辑+有选区，菜单出剪切/复制（可用）且无附件链接项',
    tagPageCtx.attachment === true &&
      tagPageCtx.editable === true &&
      tagPageCtx.hasSelection === true &&
      resolvedTag.editable === true &&
      resolvedTag.hasSelection === true &&
      resolvedTag.linkURL === '' &&
      JSON.stringify(tagMenuIds) === JSON.stringify(['cut', 'copy', 'paste', 'selectAll']) &&
      tagMenu.find((item) => item.id === 'copy')?.enabled === true &&
      tagMenu.find((item) => item.id === 'cut')?.enabled === true,
    results.evidence.m11,
  );

  /* C-01：仅一张图片 → text/plain 绝对路径 + HTML 内联图 + 位图通道（单图专属） */
  await CTRL.c();
  const clipOne = await waitClipboard(
    (clip) => clip.types.includes('image/png') && clip.html.includes('data:image/png;base64,'),
    '单张图片复制（含位图通道）',
  );
  results.evidence.c01 = {
    types: clipOne.types,
    text: clipOne.text,
    pngBytes: clipOne.pngBytes,
    altAbs: clipOne.html.includes(`alt="${img1Abs}"`),
  };
  assert(
    'C-01',
    '仅选中一张图片：含 text/plain + text/html + image/png，文本为 [图片: 绝对路径]',
    clipOne.types.includes('text/plain') &&
      clipOne.types.includes('text/html') &&
      clipOne.types.includes('image/png') &&
      clipOne.pngBytes > 0 &&
      clipOne.html.includes(`alt="${img1Abs}"`) &&
      clipOne.text.includes(`[图片: ${img1Abs}]`),
    results.evidence.c01,
  );
  /* B-02：点击文本取消选中 → 标签恢复初始样式 */
  const pRect = await evJson(`(() => {
    const p = document.querySelector('[data-cell-editor] .rt-content p');
    const r = p.getBoundingClientRect();
    return { x: r.left + 18, y: r.top + 9 };
  })()`);
  await moveMouse(pRect.x, pRect.y);
  await mouseClick(pRect.x, pRect.y);
  await sleep(300);
  const tagAfter = JSON.parse(await ev(tagExpr('截图-验收-01.png')));
  results.evidence.tagAfter = tagAfter;
  assert(
    'B-02',
    '取消选中后标签恢复：边框 1px、内边距 2px、无 outline、盒尺寸不变',
    tagAfter.selected === false &&
      tagAfter.borderTopWidth === '1px' &&
      tagAfter.paddingTop === '2px' &&
      tagAfter.outlineStyle === 'none' &&
      Math.abs(tagAfter.width - tagBefore.width) <= 1 &&
      Math.abs(tagAfter.height - tagBefore.height) <= 1,
    tagAfter,
  );

  /* M-12：文本选区右键探针（可编辑 + 有选区 + 非附件） */
  await ev(`(() => {
    const p = document.querySelector('[data-cell-editor] .rt-content p');
    const range = document.createRange();
    range.selectNodeContents(p);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  await sleep(200);
  const textPoint = await evJson(`(() => {
    const p = document.querySelector('[data-cell-editor] .rt-content p');
    const r = p.getBoundingClientRect();
    return { x: r.left + 24, y: r.top + 10 };
  })()`);
  const textCtx = await evJson(`(${pageContext.toString()})({x: ${textPoint.x}, y: ${textPoint.y}})`);
  assert(
    'M-12',
    '文本选区右键探针：editable=true、hasSelection=true、attachment=false',
    textCtx.editable === true && textCtx.hasSelection === true && textCtx.attachment === false,
    textCtx,
  );

  /* 仅选中文件附件 */
  const fileOnly = await evJson(`(() => {
    const target = document.querySelector('[data-cell-editor] .rt-content a[data-kind="file"]');
    if (!target) return null;
    const range = document.createRange();
    range.selectNode(target);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { name: target.getAttribute('data-name') };
  })()`);
  await sleep(220);
  await CTRL.c();
  const clipFile = await waitClipboard(
    (clip) =>
      !clip.types.includes('image/png') &&
      !clip.text.includes('复制验收第一段') &&
      clip.text.includes(txtAbs) &&
      !clip.html.includes('/api/files/'),
    '仅选中文件附件复制（绝对路径、无位图）',
  );
  const toastText = await ev(
    `([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`,
  );
  results.evidence.c05 = { types: clipFile.types, text: clipFile.text, html: clipFile.html.slice(0, 200), toastText };
  assert(
    'C-05',
    '文件附件复制为绝对路径：无死链、无位图，并提示文件本体位置',
    !clipFile.html.includes('/api/files/') &&
      !clipFile.types.includes('image/png') &&
      clipFile.text.trim() === txtAbs &&
      clipFile.html.includes(txtAbs) &&
      /非图片附件以绝对路径复制/.test(toastText),
    results.evidence.c05,
  );

  /* 空选区不接管：点击文本把选区折叠为空（ProseMirror 选区也为空），再触发 copy 事件 */
  const collapsePoint = await evJson(`(() => {
    const p = document.querySelector('[data-cell-editor] .rt-content p');
    const r = p.getBoundingClientRect();
    return { x: r.left + 30, y: r.top + 10 };
  })()`);
  await moveMouse(collapsePoint.x, collapsePoint.y);
  await mouseClick(collapsePoint.x, collapsePoint.y);
  await sleep(250);
  await ev(`window.getSelection().removeAllRanges(); true`);
  const defaultCopyPrevented = await evJson(`(async () => {
    const editor = document.querySelector('[data-cell-editor] .rt-content');
    if (!editor) return null;
    const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
    editor.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 60));
    return { defaultPrevented: event.defaultPrevented };
  })()`);
  assert(
    'E-01',
    '空选区复制：不拦截默认行为（不会把整篇内容塞进剪贴板）',
    defaultCopyPrevented?.defaultPrevented === false,
    defaultCopyPrevented,
  );

  /* ================================================================ X：剪切 */
  await ev(`(() => {
    const editor = document.querySelector('[data-cell-editor] .rt-content');
    const first = editor.querySelector('p');
    const range = document.createRange();
    range.selectNodeContents(first);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  })()`);
  await sleep(150);
  const beforeCut = await ev(`document.querySelectorAll('[data-cell-editor] .rt-content [data-attachment]').length`);
  await CTRL.x();
  await sleep(500);
  const afterCutText = await ev(`document.querySelector('[data-cell-editor] .rt-content').innerText`);
  const afterCutTags = await ev(`document.querySelectorAll('[data-cell-editor] .rt-content [data-attachment]').length`);
  assert(
    'X-01',
    '剪切立即从编辑器删除选区内容',
    !afterCutText.includes('复制验收第一段') && afterCutTags === beforeCut,
    { beforeCut, afterCutTags },
  );
  await CTRL.z();
  await sleep(400);
  const afterUndo = await ev(`document.querySelector('[data-cell-editor] .rt-content').innerText`);
  assert('X-02', '剪切后 Ctrl+Z 完整恢复文字与附件', afterUndo.includes('复制验收第一段'), { afterUndo: afterUndo.slice(0, 80) });

  /* ============================================================== P-01：粘回自己 */
  await ctrlKey('a', 'KeyA', 65);
  await sleep(150);
  await CTRL.c();
  const clipForPaste = await waitClipboard(
    (clip) => (clip.html.match(/<img/g) || []).length === 3 && clip.text.includes(img1Abs),
    '复制全篇用于粘回',
  );
  results.evidence.p01Clip = {
    imgCount: (clipForPaste.html.match(/<img/g) || []).length,
    dataUrlCount: (clipForPaste.html.match(/data:image\/png;base64,/g) || []).length,
    htmlLength: clipForPaste.html.length,
  };
  await click('[data-cell-editor] .rt-content');
  await ev(`(() => {
    window.__pdPasteLog = [];
    const root = document.querySelector('[data-cell-editor] .rt-content');
    if (!root || root.dataset.pasteLogged) return false;
    root.dataset.pasteLogged = '1';
    root.addEventListener('paste', (event) => {
      const data = event.clipboardData;
      const html = data ? data.getData('text/html') : '';
      window.__pdPasteLog.push({
        htmlLength: html.length,
        imgs: (html.match(/<img/g) || []).length,
        dataImgs: (html.match(/data:image/g) || []).length,
        files: data ? data.files.length : -1,
      });
    }, true);
    return true;
  })()`);
  await CTRL.end();
  await sleep(150);
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    modifiers: 2,
    key: 'v',
    code: 'KeyV',
    windowsVirtualKeyCode: 86,
    nativeVirtualKeyCode: 86,
    commands: ['paste'],
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers: 2,
    key: 'v',
    code: 'KeyV',
    windowsVirtualKeyCode: 86,
    nativeVirtualKeyCode: 86,
  });
  await sleep(1200);
  results.evidence.p01diag = await evJson(`(() => {
    const editor = document.querySelector('[data-cell-editor] .rt-content');
    return editor
      ? {
          tags: editor.querySelectorAll('[data-attachment]').length,
          dataImages: editor.querySelectorAll('img[src^="data:image/"]').length,
          textLength: editor.innerText.length,
        }
      : null;
  })()`);
  results.evidence.p01PasteLog = await evJson(`window.__pdPasteLog || []`);
  results.evidence.p01Toast = await ev(
    `([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`,
  );
  await waitAttachmentCount(7, 20000);
  const pasteState = await evJson(`(() => {
    const editor = document.querySelector('[data-cell-editor] .rt-content');
    return {
      tags: editor.querySelectorAll('[data-attachment]').length,
      dataImages: editor.querySelectorAll('img[src^="data:image/"]').length,
    };
  })()`);
  assert(
    'P-01',
    '复制内容粘回本应用：内联图片重新上传为附件，正文不写 base64',
    pasteState.tags === 7 && pasteState.dataImages === 0,
    pasteState,
  );
  await sleep(1800);
  const dbAfterPaste = JSON.parse(readFileSync(join(DATA_DIR, 'db.json'), 'utf8'));
  const saved = dbAfterPaste.prompts.find((item) => item.id === promptId)?.content ?? '';
  assert(
    'P-01b',
    '编辑后的正文里没有任何 base64 图片（附件统一落盘）',
    !saved.includes('data:image'),
    { contentLength: saved.length },
  );
  await shot('02-粘贴回自己.png');
  await CTRL.z();
  await waitAttachmentCount(4, 15000);
  await sleep(300);

  /* ============================================================== V-01：只读详情 */
  await closeCellEditor();
  await click(`[data-prompt-row="${promptId}"] [data-prompt-more]`);
  await sleep(200);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][data-prompt-detail-dialog]')`), 8000, 120, '详情弹窗');
  await sleep(300);
  const readOnlySelectedOk = await evJson(`(() => {
    const root = document.querySelector('[role="dialog"][data-prompt-detail-dialog] .rt-view');
    if (!root) return null;
    const range = document.createRange();
    range.selectNodeContents(root);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { text: (selection.toString() || '').slice(0, 60) };
  })()`);
  await sleep(150);
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', modifiers: 2, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', modifiers: 2, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67,
  });
  const clipReadOnly = await waitClipboard(
    (clip) => clip.html.includes('data:image/png;base64,') && (clip.html.match(/<img/g) || []).length >= 3,
    '只读详情区复制出内联图',
  );
  assert(
    'V-01',
    '项目详情只读区复制同样把图片物化为内联内容（alt 与文本为绝对路径）',
    Boolean(readOnlySelectedOk) &&
      (clipReadOnly.html.match(/<img/g) || []).length >= 3 &&
      clipReadOnly.html.includes(`alt="${img1Abs}"`) &&
      clipReadOnly.text.includes(`[图片: ${img1Abs}]`) &&
      clipReadOnly.text.includes(txtAbs),
    { imgCount: (clipReadOnly.html.match(/<img/g) || []).length },
  );
  await shot('03-只读复制.png');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(() => ev(`!document.querySelector('[role="dialog"][data-prompt-detail-dialog]')`), 6000, 120, '详情弹窗关闭');

  /* ============================================================== C-06：历史内联图 */
  const withLegacy = `${content}<p><img src="data:image/png;base64,${pngBase64}" alt="历史内联图.png"></p>`;
  const legacyPatch = await api(`/prompts/${promptId}`, { method: 'PATCH', body: { content: withLegacy } });
  if (legacyPatch.status !== 200) throw new Error(`写入历史内联图失败：${legacyPatch.status}`);
  await gotoPrompt();
  await openCellEditor();
  const eggyPresent = await evJson(`(() => {
    const img = document.querySelector('[data-cell-editor] .rt-content img[alt="历史内联图.png"]');
    return img ? { src: (img.getAttribute('src') || '').slice(0, 32) } : null;
  })()`);
  results.evidence.c06Present = eggyPresent;
  await ctrlKey('a', 'KeyA', 65);
  await sleep(140);
  await CTRL.c();
  const clipLegacy = await waitClipboard(
    (clip) => clip.html.includes('历史内联图.png') && (clip.html.match(/<img/g) || []).length === 4,
    '历史内联图复制',
  );
  assert(
    'C-06',
    '历史内联 data URL 图片原样保留（无磁盘路径，alt 保持原名）；附件图 alt 仍为绝对路径',
    Boolean(eggyPresent) &&
      (clipLegacy.html.match(/<img/g) || []).length === 4 &&
      clipLegacy.html.includes('alt="历史内联图.png"') &&
      clipLegacy.text.trim().endsWith('[图片: 历史内联图.png]') &&
      clipLegacy.html.includes(`alt="${img1Abs}"`) &&
      !clipLegacy.error,
    {
      present: eggyPresent,
      imgCount: (clipLegacy.html.match(/<img/g) || []).length,
      legacyText: clipLegacy.text.slice(-160),
    },
  );
  await closeCellEditor();

  /* ============================================================== C-11：写入失败 */
  await openCellEditor();
  await ctrlKey('a', 'KeyA', 65);
  await ev(`Object.defineProperty(navigator.clipboard, 'write', { value: () => Promise.reject(new Error('denied by test')), configurable: true }); true`);
  await ev(`delete window.promptdeskDesktop; true`);
  await CTRL.c();
  await waitFor(
    () => ev(`([...document.querySelectorAll('[data-sonner-toast]')].some((el) => /复制失败/.test(el.innerText)))`),
    8000,
    150,
    '复制失败提示',
  );
  const failToast = await ev(`([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`);
  assert('C-11', '剪贴板写入失败时显式报错，不静默', /复制失败/.test(failToast), { failToast });
  await closeCellEditor();

  /* ============================================================== R-04：样式只改选中态，不动颜色 token */
  const cssDiff = spawnSync('git', ['diff', '--', 'src/index.css'], { cwd: ROOT, encoding: 'utf8' });
  const cssPatch = cssDiff.stdout || '';
  const plusLines = cssPatch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
  const minusLines = cssPatch.split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---'));
  const cssSource = readFileSync(join(ROOT, 'src', 'index.css'), 'utf8');
  const selectedRule =
    /\[data-attachment\]\.ProseMirror-selectednode\s*\{([^}]*)\}/.exec(cssSource)?.[1] ?? '';
  results.evidence.cssDiff = { patch: cssPatch.slice(0, 600), selectedRule: selectedRule.trim() };
  assert(
    'R-04',
    'src/index.css 标签选中态为 border-width 2px + padding 1px 且无 outline；工作区改动未新增/删除任何颜色 token 定义',
    /border-width:\s*2px/.test(selectedRule) &&
      /padding:\s*1px/.test(selectedRule) &&
      !/outline/.test(selectedRule) &&
      !plusLines.some((line) => /--[\w-]+\s*:/.test(line)) &&
      !minusLines.some((line) => /--[\w-]+\s*:/.test(line)),
    results.evidence.cssDiff,
  );

  results.finishedAt = new Date().toISOString();
} catch (error) {
  results.fatal = String(error && error.stack || error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    if (created.files.length) {
      for (const id of created.files) await fetch(`${BASE}/api/files/${id}`, { method: 'DELETE', headers: AUTH_HEADERS });
    }
    if (created.promptId) await fetch(`${BASE}/api/prompts/${created.promptId}`, { method: 'DELETE', headers: AUTH_HEADERS });
  } catch {
    /* 清理失败不影响验收结论 */
  }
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
  mkdirSync(dirname(OUT), { recursive: true });
  const passed = results.assertions.filter((row) => row.pass).length;
  results.summary = { total: results.assertions.length, passed, failed: results.assertions.length - passed };
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log(`\n结果：${passed}/${results.assertions.length} 通过 → ${OUT}`);
  if (results.fatal) process.exitCode = 1;
  else if (passed !== results.assertions.length) process.exitCode = 2;
}
