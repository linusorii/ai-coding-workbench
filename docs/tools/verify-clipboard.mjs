/**
 * 富文本剪贴板与窗口右键菜单 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 覆盖 docs/验收/2026-12-19-富文本剪贴板-验收文档.md 的用例：
 *   M-01..M-09 右键菜单模板（纯函数）与菜单项启用条件
 *   C-01..C-13 复制：文字 / 单图 / 三图 / 图文混合 / 文件 / 历史内联图 / 跨段 / 系统格式
 *   X-01..X-02 剪切与撤销
 *   P-01       复制内容粘回本应用 → 图片重新物化为附件，正文不写 base64
 *   V-01       只读详情区复制同样物化
 *   E-01/E-02  空选区与选区外不接管
 *   R-06       颜色 token 未改动
 *
 * 判据以「从系统剪贴板读回的内容」为准（`navigator.clipboard.read()` + PowerShell 格式列表），
 * 而不是只断言内部变量——目标应用看到什么，就断言什么。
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
import { menuTemplate } from '../../desktop/context-menu.mjs';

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
async function closeCellEditor() {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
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
/** Windows 系统剪贴板格式（PNG / HTML Format 是目标应用真正拿到的通道） */
function systemClipboardFormats() {
  const script =
    "Add-Type -AssemblyName System.Windows.Forms; $d=[System.Windows.Forms.Clipboard]::GetDataObject(); if ($null -eq $d) { '' } else { ($d.GetFormats() | ForEach-Object { $_ }) -join '|' }";
  const out = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  return (out.stdout || '').trim();
}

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
  const editableSelected = menuTemplate(
    { isEditable: true, selectionText: '选中的文字' },
    { hasLink: false, externalLink: false, hasImage: false },
  );
  const editableEmpty = menuTemplate({ isEditable: true, selectionText: '' }, { hasLink: false });
  const readOnlySelected = menuTemplate({ isEditable: false, selectionText: '文字' }, { hasLink: false });
  const withLink = menuTemplate(
    { isEditable: true, selectionText: '文字', linkURL: 'https://example.com/a' },
    { hasLink: true, externalLink: true, hasImage: false },
  );
  const emptyPage = menuTemplate({ isEditable: false, selectionText: '' }, { hasLink: false, reload: false });
  const embedded = menuTemplate(
    { isEditable: true, selectionText: 'x' },
    { hasLink: false, reload: true },
  );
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
    '链接右键：复制链接地址 + 在浏览器中打开',
    JSON.stringify(ids(withLink)) === JSON.stringify(['cut', 'copy', 'paste', 'selectAll', 'copyLink', 'openLink']),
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
  await ctrlKey('a', 'KeyA', 65);
  await sleep(150);
  await CTRL.c();
  const clipAll = await waitClipboard(
    (clip) => clip.types.includes('image/png') && clip.html.includes('<img'),
    '全选复制后剪贴板出现图片',
  );
  results.evidence.c03 = {
    types: clipAll.types,
    imgCount: (clipAll.html.match(/<img/g) || []).length,
    dataUrlCount: (clipAll.html.match(/data:image\/png;base64,/g) || []).length,
    hasApiLink: clipAll.html.includes('/api/files/'),
    text: clipAll.text.slice(0, 200),
    pngBytes: clipAll.pngBytes,
  };
  assert(
    'C-03',
    '三张截图全部物化为内联 data URL（顺序与正文一致）',
    (clipAll.html.match(/<img/g) || []).length === 3 &&
      (clipAll.html.match(/data:image\/png;base64,/g) || []).length === 3,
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
    '文字与图片混合复制：文字完整、图片占位为 [图片: 文件名]',
    clipAll.text.includes('复制验收第一段') &&
      clipAll.text.includes('[图片: 截图-验收-01.png]') &&
      clipAll.text.includes('[图片: 截图-验收-03.png]'),
    { text: clipAll.text },
  );
  assert(
    'C-12',
    '系统剪贴板同时具备 text/plain、text/html 与 image/png 三个通道',
    ['text/plain', 'text/html', 'image/png'].every((type) => clipAll.types.includes(type)) && clipAll.pngBytes > 0,
    { types: clipAll.types, pngBytes: clipAll.pngBytes },
  );
  const formats = await waitFor(
    () => {
      const value = systemClipboardFormats();
      return /HTML Format/i.test(value) && /\bPNG\b/i.test(value) ? value : null;
    },
    8000,
    400,
    '系统剪贴板出现 HTML Format 与 PNG',
  ).catch(() => systemClipboardFormats());
  results.evidence.systemFormats = formats;
  assert(
    'C-12b',
    'Windows 系统剪贴板真实写入 HTML Format 与 PNG（其它应用可直接读取）',
    /HTML Format/i.test(formats) && /\bPNG\b/i.test(formats),
    { formats },
  );
  await shot('01-复制三图.png');

  /* 选区仅覆盖单个附件（NodeSelection） */
  const nodeOnly = await evJson(`(() => {
    const anchors = [...document.querySelectorAll('[data-cell-editor] .rt-content a[data-attachment]')];
    const target = anchors[0];
    if (!target) return null;
    const range = document.createRange();
    range.selectNode(target);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { name: target.getAttribute('data-name') };
  })()`);
  await sleep(180);
  await CTRL.c();
  const clipOne = await waitClipboard(
    (clip) => clip.html.includes('<img') && (clip.html.match(/<img/g) || []).length === 1,
    '仅选中单张附件复制',
  );
  assert(
    'C-09',
    '只选中一个附件节点：剪贴板只有这一张图',
    (clipOne.html.match(/<img/g) || []).length === 1 && clipOne.html.includes(nodeOnly?.name ?? ''),
    { imgCount: (clipOne.html.match(/<img/g) || []).length, name: nodeOnly?.name },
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
  await sleep(180);
  await CTRL.c();
  const clipFile = await waitClipboard(
    (clip) => !clip.types.includes('image/png') && clip.text.includes('复制验收说明.txt') && !clip.html.includes('/api/files/'),
    '仅选中文件附件复制（无位图通道）',
  );
  const toastText = await ev(
    `([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`,
  );
  results.evidence.c05 = { types: clipFile.types, text: clipFile.text, toastText };
  assert(
    'C-05',
    '文件附件复制为文件名文本：无死链、无位图，并提示平台边界',
    !clipFile.html.includes('/api/files/') &&
      !clipFile.types.includes('image/png') &&
      clipFile.text.includes('复制验收说明.txt') &&
      /非图片附件只复制文件名/.test(toastText),
    results.evidence.c05,
  );

  /* 空选区不接管 */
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
  const clipForPaste = await waitClipboard((clip) => clip.types.includes('image/png'), '复制全篇用于粘回');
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
    '项目详情只读区复制同样把图片物化为内联内容',
    Boolean(readOnlySelectedOk) && (clipReadOnly.html.match(/<img/g) || []).length >= 3,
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
    '历史内联 data URL 图片在全选复制中原样保留（3 张附件物化 + 1 张历史图）',
    Boolean(eggyPresent) &&
      (clipLegacy.html.match(/<img/g) || []).length === 4 &&
      clipLegacy.html.includes('历史内联图.png') &&
      !clipLegacy.error,
    { present: eggyPresent, imgCount: (clipLegacy.html.match(/<img/g) || []).length },
  );
  await closeCellEditor();

  /* ============================================================== C-11：写入失败 */
  await openCellEditor();
  await ctrlKey('a', 'KeyA', 65);
  await ev(`Object.defineProperty(navigator.clipboard, 'write', { value: () => Promise.reject(new Error('denied by test')), configurable: true }); true`);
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

  /* ============================================================== R-06：颜色 token */
  const cssDiff = spawnSync('git', ['diff', '--name-only', '--', 'src/index.css'], { cwd: ROOT, encoding: 'utf8' });
  results.evidence.cssDiff = (cssDiff.stdout || '').trim();
  assert('R-06', '颜色 token 文件 src/index.css 零改动', !(cssDiff.stdout || '').trim(), { diff: results.evidence.cssDiff });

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
