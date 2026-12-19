/**
 * 项目详情页与整体框架优化 —— 端到端验收（CDP 无头浏览器）。
 *
 * 覆盖验收文档 docs/验收/2026-12-18-项目详情与框架优化-验收文档.md 的 R1–R8 与回归项：
 *   R1 记事本标题未失焦点外部仍保存（含失败留在弹窗）
 *   R2 记事本弹窗右/下/右下角拖拽调整大小 + 后端持久化 + 校验
 *   R3 新增提示词默认打开「提示词内容」弹窗
 *   R4 模块弹窗 1/3 宽 + 两行多行输入框 + 模块列宽翻倍
 *   R5 提炼总结列宽缩为约 1/3
 *   R6 左右卡片化框架 + 顶栏最左侧唯一收起按钮
 *   R7 提示条去掉左侧蓝条并移到顶部中间
 *   R8 状态列（默认待处理 + 6 个选项）
 *
 * 用法：node docs/tools/verify-project-detail.mjs [baseUrl] [chromePath]
 * 前置：本地服务已启动（默认 http://127.0.0.1:42433），数据为项目 12「OctopusDev-20250517」。
 * 脚本会自动恢复被测试修改的数据（记事本标题/尺寸、提示词模块/状态、临时提示词与临时项目）。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://127.0.0.1:42433';
const CHROME = process.argv[3] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

async function loginLocalAccount(base, key, email = 'owner@example.com') {
  const headers = { 'Content-Type': 'application/json', 'x-pd-key': key };
  const cRes = await fetch(`${base}/api/auth/code`, { method: 'POST', headers, body: JSON.stringify({ email }) });
  const c = await cRes.json();
  if (!cRes.ok) throw new Error(`auth/code ${cRes.status} ${JSON.stringify(c)}`);
  const lRes = await fetch(`${base}/api/auth/email`, { method: 'POST', headers, body: JSON.stringify({ email, code: c.code }) });
  const l = await lRes.json();
  if (!lRes.ok) throw new Error(`auth/email ${lRes.status} ${JSON.stringify(l)}`);
  return l.token;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-18.json');
const SHOT_PREFIX = process.env.PD_VERIFY_PREFIX || '';
const BASELINE_FILE = join(ROOT, 'docs', '验收', '基线-2026-12-18.json');
const DEBUG_PORT = 9342;
const PROJECT_ID = 12;
const NOTEBOOK_ID = 23;
const NOTEBOOK_NAME = '记事本 4';
const OTHER_NOTEBOOK_NAME = '记事本 5';
const OUTSIDE = { x: 800, y: 20 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 客户端宿主启动后，/api 需要会话 Cookie 或 x-pd-key。
 * 从运行中实例的 runtime.json 读取本次启动密钥（PD_HOME 可指定客户端目录）。
 */
function readRuntime() {
  const candidates = [];
  if (process.env.PD_HOME) candidates.push(join(process.env.PD_HOME, 'runtime.json'));
  candidates.push(join(homedir(), '.promptdesk', 'runtime.json'));
  for (const file of candidates) {
    try {
      const rt = JSON.parse(readFileSync(file, 'utf8'));
      if (rt?.app === 'promptdesk' && rt.key) return rt;
    } catch {
      /* 继续找下一个 */
    }
  }
  return null;
}
const RUNTIME = readRuntime();
const ACCOUNT_TOKEN = RUNTIME?.key ? await loginLocalAccount(BASE, RUNTIME.key) : '';
const AUTH_HEADERS = {
  ...(RUNTIME?.key ? { 'x-pd-key': RUNTIME.key } : {}),
  ...(ACCOUNT_TOKEN ? { 'x-pd-account': ACCOUNT_TOKEN } : {}),
};
const ENTRY_URL = RUNTIME?.key ? `${BASE}/?key=${encodeURIComponent(RUNTIME.key)}` : `${BASE}/`;

const baseline = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) : null;
const results = { startedAt: new Date().toISOString(), assertions: [], screenshots: [], fatal: null };
const assert = (id, name, pass, detail) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};

/* ------------------------------------------------------------------ 接口 */

async function api(path, init) {
  const res = await fetch(`${BASE}/api${path}`, {
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    ...init,
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}
async function apiJson(path, init) {
  const r = await api(path, init);
  if (r.status >= 400) throw new Error(`API ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const patchNotebook = (id, body) => api(`/notebooks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
const patchPrompt = (id, body) => api(`/prompts/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
const listPrompts = () => apiJson(`/projects/${PROJECT_ID}/prompts`);
const listNotebooks = () => apiJson(`/projects/${PROJECT_ID}/notebooks`);

async function waitFor(fn, timeout = 8000, interval = 120, label = 'condition') {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 160)}）`);
}

/* ------------------------------------------------------------------ CDP */

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let id = 0;
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id !== undefined) {
      const p = pending.get(m.id);
      if (p) {
        pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    }
  });
  return {
    ready: new Promise((r) => ws.addEventListener('open', r)),
    close: () => ws.close(),
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const mid = ++id;
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params }));
      }),
  };
}

const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-verify-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--no-proxy-server',
  '--proxy-bypass-list=*',
  '--hide-scrollbars',
  '--window-size=1600,900',
  `--remote-debugging-port=${DEBUG_PORT}`,
  `--user-data-dir=${profile}`,
  ENTRY_URL,
]);

let cdp = null;

async function ev(expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(`EVAL_FAIL: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text} :: ${expression.slice(0, 140)}`);
  }
  return r.result.value;
}
async function evJson(expression) {
  const raw = await ev(`JSON.stringify(${expression})`);
  return raw === undefined ? undefined : JSON.parse(raw);
}
async function setViewport(width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}
async function pressKey(key, modifiers = 0) {
  const map = {
    Escape: { code: 'Escape', vk: 27 },
    Enter: { code: 'Enter', vk: 13 },
    Backspace: { code: 'Backspace', vk: 8 },
    a: { code: 'KeyA', vk: 65 },
  };
  const info = map[key] ?? { code: key, vk: 0 };
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', {
      type,
      key,
      code: info.code,
      windowsVirtualKeyCode: info.vk,
      nativeVirtualKeyCode: info.vk,
      modifiers,
    });
  }
}
async function insertText(text) {
  await cdp.send('Input.insertText', { text });
}
async function mouseClick(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
async function mouseDblClick(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 });
}
async function mouseDrag(x1, y1, x2, y2, steps = 8) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i += 1) {
    const x = x1 + ((x2 - x1) * i) / steps;
    const y = y1 + ((y2 - y1) * i) / steps;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
}
/** 找到元素（可选按文本过滤），滚入视口并返回中心坐标 */
async function locate(selector, options = {}) {
  const { index = 0, text = null, visibleOnly = false } = options;
  const raw = await ev(`(() => {
    let els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    ${text ? `els = els.filter((el) => (el.textContent || '').includes(${JSON.stringify(text)}));` : ''}
    ${visibleOnly ? `els = els.filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed');` : ''}
    const el = els[${index}];
    if (!el) return JSON.stringify(null);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom, text: (el.textContent || '').trim().slice(0, 40) });
  })()`);
  return raw && raw !== 'null' ? JSON.parse(raw) : null;
}
async function click(selector, options) {
  const pos = await waitFor(() => locate(selector, options), 6000, 100, `元素 ${selector}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await mouseClick(pos.x, pos.y);
  return pos;
}
async function dblclick(selector, options) {
  const pos = await waitFor(() => locate(selector, options), 6000, 100, `元素 ${selector}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await mouseDblClick(pos.x, pos.y);
  return pos;
}
async function shot(name) {
  const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = join(ROOT, 'docs', '验收', SHOT_PREFIX + name);
  writeFileSync(file, Buffer.from(s.data, 'base64'));
  results.screenshots.push(name);
}
/** 清掉工作台 localStorage 快照：验收需要每次加载都拿到服务端最新数据，避免 5 秒缓存窗口干扰时序 */
async function clearSnapshotCache() {
  await ev(`(() => {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('promptdesk.cache.')) localStorage.removeItem(k);
    }
    return true;
  })()`).catch(() => undefined);
}
async function waitForPage(path, readyExpr = `!!document.querySelector('[data-cell$="-module"]')`, timeout = 12000) {
  await clearSnapshotCache();
  await cdp.send('Page.navigate', { url: `${BASE}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), timeout, 150, `页面加载 ${path}`);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, `页面就绪 ${path}`);
  await sleep(250);
}
async function reloadAndWait(readyExpr = `!!document.querySelector('[data-cell$="-module"]')`) {
  await clearSnapshotCache();
  await cdp.send('Page.reload');
  await sleep(200);
  await waitFor(() => ev(readyExpr).catch(() => false), 12000, 150, '页面重载');
  await sleep(250);
}
const dialogSel = '[role="dialog"][aria-modal="false"][aria-label^="编辑记事本"]';
const popoverPanelExpr = `(() => {
  const panel = document.querySelector('[data-slot="dialog-content"][data-cell-editor]');
  if (!panel) return null;
  const r = panel.getBoundingClientRect();
  return {
    title: panel.querySelector('span.truncate')?.textContent?.trim() || '',
    width: Math.round(r.width * 10) / 10,
    height: Math.round(r.height * 10) / 10,
    text: (panel.innerText || '').slice(0, 120),
    hasEditor: !!panel.querySelector('.rt-content'),
  };
})()`;
async function popoverInfo() {
  return evJson(popoverPanelExpr);
}
async function waitPopover(timeout = 8000, requireEditor = false) {
  const found = await waitFor(async () => {
    const info = await popoverInfo();
    if (!info) return null;
    if (requireEditor && !info.hasEditor) return null;
    return info;
  }, timeout, 120, '编辑弹窗出现');
  // 等 Popover 的入场缩放动画结束再重新测量几何
  await sleep(280);
  return (await popoverInfo()) ?? found;
}
async function waitPopoverClosed(timeout = 6000) {
  await waitFor(async () => !(await popoverInfo()), timeout, 100, '编辑弹窗关闭');
}
async function openNotebook(name = NOTEBOOK_NAME) {
  await click('[data-notebooks-bar] button', { text: name });
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(dialogSel)})`), 6000, 100, '记事本弹窗打开');
  await sleep(300);
}
async function closeNotebook() {
  const exists = await ev(`!!document.querySelector(${JSON.stringify(dialogSel)})`);
  if (!exists) return;
  await click(`${dialogSel} button[aria-label="关闭"]`);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(dialogSel)})`), 6000, 100, '记事本弹窗关闭');
  await sleep(150);
}
async function notebookRect() {
  return evJson(`(() => {
    const el = document.querySelector(${JSON.stringify(dialogSel)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, radius: s.borderRadius, borderWidth: s.borderTopWidth };
  })()`);
}

/* ------------------------------------------------------------------ 主流程 */

const cleanup = {
  originalName: NOTEBOOK_NAME,
  tempPromptIds: [],
  tempProjectIds: [],
  originalFirstPrompt: null,
  globalNotebookId: null,
};

try {
  await waitFor(async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      return res.ok;
    } catch {
      return false;
    }
  }, 15000, 250, 'CDP 调试端口');
  const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = list.find((x) => x.type === 'page');
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(ACCOUNT_TOKEN)}); } catch (e) {}
      window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  });
  await setViewport(1600, 900);
  /* 先明确走一遍带 key 的入口，等宿主下发会话 Cookie，再导航业务页面（避免首屏 302 竞态） */
  await cdp.send('Page.navigate', { url: ENTRY_URL });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-app-shell], [data-login-gate]')`).catch(() => false), 15000, 150, '入口会话 Cookie');

  // 记录原始数据，供最后恢复
  const originalNotebooks = await listNotebooks();
  const originalNotebook = originalNotebooks.find((n) => n.id === NOTEBOOK_ID);
  const originalPrompts = await listPrompts();
  cleanup.originalName = originalNotebook?.name ?? NOTEBOOK_NAME;
  cleanup.originalFirstPrompt = {
    id: originalPrompts[0]?.id,
    module: originalPrompts[0]?.module ?? null,
    status: originalPrompts[0]?.status ?? 'pending',
  };
  const globals = await apiJson('/notebooks/global');
  cleanup.globalNotebookId = globals[0]?.id ?? null;

  /* ============================================================ R6 布局 / 折叠 / 滚动 */
  await waitForPage(`/projects/${PROJECT_ID}`);
  await shot('验收-01-卡片化布局.png');

  const layout = await evJson(`(() => {
    const sidebar = document.querySelector('[data-app-sidebar]');
    const content = document.querySelector('[data-app-content]');
    const main = document.querySelector('[data-app-main]');
    const topbar = document.querySelector('[data-app-topbar]');
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: Math.round(b.left * 10) / 10, top: Math.round(b.top * 10) / 10, right: Math.round(b.right * 10) / 10, bottom: Math.round(b.bottom * 10) / 10, width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 }; };
    const s = (el) => { const c = getComputedStyle(el); return { radius: parseFloat(c.borderTopLeftRadius), borderWidth: parseFloat(c.borderTopWidth), bg: c.backgroundColor, overflowY: c.overflowY }; };
    return { w: innerWidth, h: innerHeight, sidebar: r(sidebar), sidebarStyle: s(sidebar), content: r(content), contentStyle: s(content), main: r(main), mainStyle: s(main), topbar: r(topbar), outerBg: getComputedStyle(document.querySelector('[data-app-shell]')).backgroundColor };
  })()`);

  assert('T6.1', '左侧导航与右侧内容区为圆角卡片且与画布分离', (
    layout.sidebar.left >= 8 && layout.sidebar.top >= 8 && layout.sidebar.bottom <= layout.h - 8 &&
    layout.sidebarStyle.radius >= 12 && layout.sidebarStyle.borderWidth === 1 &&
    layout.contentStyle.radius >= 12 && layout.contentStyle.borderWidth === 1 &&
    layout.content.left - layout.sidebar.right >= 8 &&
    layout.mainStyle.overflowY === 'auto' &&
    layout.outerBg !== layout.contentStyle.bg &&
    layout.topbar.left >= layout.content.left && layout.topbar.left - layout.content.left <= 1 &&
    Math.abs(layout.topbar.width - (layout.content.width - 2)) <= 1
  ), { sidebar: layout.sidebar, sidebarStyle: layout.sidebarStyle, content: layout.content, contentStyle: layout.contentStyle, main: layout.main, topbar: layout.topbar, outerBg: layout.outerBg, contentBg: layout.contentStyle.bg });

  const toggleInfo = await evJson(`(() => {
    const topbar = document.querySelector('[data-app-topbar]');
    const firstVisible = [...topbar.querySelectorAll('button')].filter((b) => b.offsetParent !== null)[0];
    const sidebar = document.querySelector('[data-app-sidebar]');
    const allToggles = [...document.querySelectorAll('button')].filter((b) => /收起侧边栏|展开侧边栏/.test(b.getAttribute('aria-label') || ''));
    return {
      firstLabel: firstVisible?.getAttribute('aria-label') || null,
      firstTitle: firstVisible?.getAttribute('title') || null,
      sidebarHasToggle: !!sidebar.querySelector('button[aria-label*="收起"], button[aria-label*="展开"]'),
      sidebarHasText: (sidebar.innerText || '').includes('收起'),
      allToggleCount: allToggles.length,
    };
  })()`);
  assert('T6.2', '顶栏最左侧为唯一展开/收起按钮，侧边栏内无收起按钮', (
    toggleInfo.firstLabel === '收起侧边栏' && toggleInfo.firstTitle === '收起侧边栏' &&
    toggleInfo.sidebarHasToggle === false && toggleInfo.sidebarHasText === false && toggleInfo.allToggleCount === 1
  ), toggleInfo);

  await click('[data-app-topbar] button[aria-label="收起侧边栏"]');
  await sleep(420);
  const widthCollapsed = await evJson(`document.querySelector('[data-app-sidebar]').getBoundingClientRect().width`);
  await click('[data-app-topbar] button[aria-label="展开侧边栏"]');
  await sleep(420);
  const widthExpanded = await evJson(`document.querySelector('[data-app-sidebar]').getBoundingClientRect().width`);
  await click('[data-app-topbar] button[aria-label="收起侧边栏"]');
  await sleep(300);
  await reloadAndWait();
  const widthAfterReload = await evJson(`document.querySelector('[data-app-sidebar]').getBoundingClientRect().width`);
  const labelAfterReload = await evJson(`document.querySelector('[data-app-topbar] button[aria-label="展开侧边栏"]') ? '展开侧边栏' : null`);
  await click('[data-app-topbar] button[aria-label="展开侧边栏"]');
  await sleep(420);
  const widthRestored = await evJson(`document.querySelector('[data-app-sidebar]').getBoundingClientRect().width`);
  assert('T6.3', '收起/展开切换宽度 185↔48，刷新后保持折叠状态', (
    Math.round(widthCollapsed) === 48 && Math.round(widthExpanded) === 185 && Math.round(widthAfterReload) === 48 &&
    labelAfterReload === '展开侧边栏' && Math.round(widthRestored) === 185
  ), { widthCollapsed, widthExpanded, widthAfterReload, labelAfterReload, widthRestored });

  const scrollInfo = await evJson(`(() => {
    const main = document.querySelector('[data-app-main]');
    const topbarBefore = document.querySelector('[data-app-topbar]').getBoundingClientRect().top;
    main.scrollTop = 320;
    const after = main.scrollTop;
    const topbarAfter = document.querySelector('[data-app-topbar]').getBoundingClientRect().top;
    return { scrollHeight: main.scrollHeight, clientHeight: main.clientHeight, after, topbarBefore, topbarAfter, windowScrollY: window.scrollY, docScrollTop: document.documentElement.scrollTop };
  })()`);
  await ev(`document.querySelector('[data-app-main]').scrollTop = 0`);
  assert('T6.5', '仅内容区主区内部滚动，顶栏固定、页面整体不滚动', (
    scrollInfo.scrollHeight > scrollInfo.clientHeight && scrollInfo.after > 0 &&
    Math.abs(scrollInfo.topbarBefore - scrollInfo.topbarAfter) <= 1 &&
    scrollInfo.windowScrollY === 0 && scrollInfo.docScrollTop === 0
  ), scrollInfo);

  /* ============================================================ R8 / R5 列宽与状态列 */
  const columns = await evJson(`(() => {
    const cell = document.querySelector('[data-cell$="-module"]');
    const row = cell.closest('.grid');
    const header = row.parentElement.previousElementSibling;
    const rect = (el) => { const r = el.getBoundingClientRect(); return { width: Math.round(r.width * 10) / 10, left: Math.round(r.left * 10) / 10 }; };
    return {
      labels: [...header.children].map((el) => (el.textContent || '').trim()),
      header: [...header.children].map(rect),
      row: [...row.children].map(rect),
    };
  })()`);
  const expectedLabels = ['#', '状态', '模块', '提示词内容', '提炼总结', '使用工具', '使用模型', '操作'];
  const aligned = columns.header.every((h, i) => Math.abs(h.left - columns.row[i].left) <= 1 && Math.abs(h.width - columns.row[i].width) <= 1);
  const contentWidth = columns.header[3].width;
  const refinedWidth = columns.header[4].width;
  const refinedBase = baseline?.columns?.header?.['提炼总结']?.width ?? 298.7;
  const refinedRatio = refinedWidth / refinedBase;
  const tableScroll = await evJson(`(() => {
    const header = document.querySelector('[data-prompt-table-header]');
    const rowsBox = header.nextElementSibling;
    const tableRoot = header.parentElement;
    const main = document.querySelector('[data-app-main]');
    return {
      noCodeCell: !document.querySelector('[data-cell$="-code"]'),
      overflowX: getComputedStyle(tableRoot).overflowX,
      tableScrollWidth: tableRoot.scrollWidth,
      tableClientWidth: tableRoot.clientWidth,
      rowsScrollWidth: rowsBox.scrollWidth,
      rowsClientWidth: rowsBox.clientWidth,
      mainScrollWidth: main.scrollWidth,
      mainClientWidth: main.clientWidth,
    };
  })()`);
  assert('T8.1', '列表去掉编号列后共 8 列、顺序正确、表头与数据行对齐、状态列宽 88px、操作列 45px（原 136px 的三分之一）', (
    JSON.stringify(columns.labels) === JSON.stringify(expectedLabels) &&
    aligned && Math.abs(columns.header[1].width - 88) <= 1 &&
    Math.abs(columns.header[7].width - 45) <= 1 && tableScroll.noCodeCell === true
  ), { labels: columns.labels, header: columns.header, noCodeCell: tableScroll.noCodeCell, actionWidth: columns.header[7].width });
  assert('T4.3', '模块列宽 150px（原 224px 减少约三分之一）', Math.abs(columns.header[2].width - 150) <= 1, { moduleWidth: columns.header[2].width });
  assert('T5.1', '提炼总结列约为改前 1/3，提示词内容列为最宽列且 ≥ 3.8 倍提炼总结', (
    refinedRatio >= 0.28 && refinedRatio <= 0.38 && contentWidth >= refinedWidth * 3.8 &&
    columns.header.every((c, i) => i === 3 || c.width <= contentWidth + 0.5)
  ), { contentWidth, refinedWidth, refinedBase, refinedRatio: Math.round(refinedRatio * 1000) / 1000 });
  assert('T5.2', '表头与数据行各列左边界逐列对齐', aligned, { header: columns.header.map((c) => c.left), row: columns.row.map((c) => c.left) });
  assert('T5.3', '表格不出现横向滚动条：容器与主区 scrollWidth 均不超过 clientWidth', (
    tableScroll.overflowX !== 'auto' && tableScroll.overflowX !== 'scroll' &&
    tableScroll.tableScrollWidth <= tableScroll.tableClientWidth + 1 &&
    tableScroll.rowsScrollWidth <= tableScroll.rowsClientWidth + 1 &&
    tableScroll.mainScrollWidth <= tableScroll.mainClientWidth + 1
  ), tableScroll);

  const badgesBefore = await evJson(`[...document.querySelectorAll('[data-status-badge]')].map((el) => el.getAttribute('data-status-badge'))`);
  assert('T8.7', '现有提示词无状态字段时统一规范为 pending（待处理）', (
    badgesBefore.length === originalPrompts.length && badgesBefore.every((v) => v === 'pending')
  ), { count: badgesBefore.length, values: [...new Set(badgesBefore)] });

  /* ---------------------------------------------------------- 新增提示词：默认内容弹窗 + 提示条 */
  const beforeIds = new Set((await listPrompts()).map((p) => p.id));
  const toastObserved = { first: null, two: null };
  await click('[data-app-main] header button', { text: '新增提示词' });
  const firstDialog = await waitPopover(8000, true);
  await shot('验收-02-新增内容弹窗与顶部提示条.png');
  // 提示条：新增成功的 toast 此时已出现
  await sleep(120);
  toastObserved.first = await evJson(`(() => {
    const toaster = document.querySelector('[data-sonner-toaster]');
    const toasts = [...document.querySelectorAll('[data-sonner-toast]')];
    const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
    return {
      toaster: toaster ? rect(toaster) : null,
      toasts: toasts.map((el) => { const s = getComputedStyle(el); return { rect: rect(el), borderLeftWidth: s.borderLeftWidth, borderLeftColor: s.borderLeftColor, borderTopWidth: s.borderTopWidth, borderTopColor: s.borderTopColor, text: (el.innerText || '').slice(0, 50) }; }),
      vw: innerWidth,
    };
  })()`);
  assert('T3.1', '点击新增提示词默认弹出「提示词内容」弹窗（非模块）', (
    firstDialog.title === '提示词内容' && firstDialog.hasEditor === true
  ), firstDialog);
  const t1 = toastObserved.first;
  const toastCenterDelta = t1.toaster ? Math.abs((t1.toaster.left + t1.toaster.width / 2) - t1.vw / 2) : 999;
  const toastItem = t1.toasts[0];
  assert('T7.1', '提示条左侧无 3px 蓝色标记（左边框与其它边框一致）', (
    !!toastItem && toastItem.borderLeftWidth !== '3px' &&
    parseFloat(toastItem.borderLeftWidth) === parseFloat(toastItem.borderTopWidth) &&
    toastItem.borderLeftColor === toastItem.borderTopColor
  ), toastItem ? { borderLeftWidth: toastItem.borderLeftWidth, borderLeftColor: toastItem.borderLeftColor, borderTopWidth: toastItem.borderTopWidth, borderTopColor: toastItem.borderTopColor } : { toast: null });
  assert('T7.2', '提示条出现在页面顶部中间', (
    !!toastItem && toastItem.rect.top >= 8 && toastItem.rect.top <= 40 && toastCenterDelta <= 2 &&
    Math.abs((toastItem.rect.left + toastItem.rect.right) / 2 - t1.vw / 2) <= 2
  ), { toaster: t1.toaster, toast: toastItem?.rect, vw: t1.vw, toastCenterDelta });

  // 关闭弹窗并立刻再新增一条，验证两条提示条顶部纵向堆叠
  await click('[data-slot="dialog-content"][data-cell-editor] button[aria-label="关闭"]');
  await waitPopoverClosed();
  await click('[data-app-main] header button', { text: '新增提示词' });
  const secondDialog = await waitPopover(8000, true);
  await sleep(150);
  toastObserved.two = await evJson(`(() => {
    const toasts = [...document.querySelectorAll('[data-sonner-toast]')];
    const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
    return { vw: innerWidth, toasts: toasts.map(rect) };
  })()`);
  const twoToasts = toastObserved.two.toasts;
  const stackedOk = twoToasts.length >= 2 &&
    twoToasts.every((t) => Math.abs((t.left + t.right) / 2 - toastObserved.two.vw / 2) <= 2 && t.top >= 8 && t.top <= 120) &&
    twoToasts.every((t, i) => i === 0 || twoToasts.slice(0, i).every((prev) => t.top >= prev.bottom - 1 || t.bottom <= prev.top + 1));
  assert('T7.3', '两条提示条在顶部中间纵向堆叠、互不重叠', stackedOk, toastObserved.two);

  // 第二个新增弹窗关闭；记录两个新增 id 并清理
  await click('[data-slot="dialog-content"][data-cell-editor] button[aria-label="关闭"]');
  await waitPopoverClosed();
  const added1 = (await listPrompts()).filter((p) => !beforeIds.has(p.id)).map((p) => p.id);
  cleanup.tempPromptIds.push(...added1);
  const newId = added1[0];
  await waitForPage(`/projects/${PROJECT_ID}`);
  const newPrompt = (await listPrompts()).find((p) => p.id === newId);
  assert('T3.1b', '第二个新增弹窗同样默认「提示词内容」', secondDialog.title === '提示词内容' && secondDialog.hasEditor, secondDialog);
  /* 倒序展示：两次新增都在最上方，序号列从总数递减 */
  const descPromptRows = await evJson(`(() => {
    const rows = [...document.querySelectorAll('[data-prompt-row]')];
    return {
      ids: rows.map((r) => Number(r.getAttribute('data-prompt-row'))),
      numbers: rows.map((r) => (r.querySelector('[data-row-number]')?.textContent || '').trim()),
      total: rows.length,
    };
  })()`);
  assert('T3.6', '列表倒序展示：最新新增在最上方、序号列从总数递减（顶部为最大号）', (
    descPromptRows.total === beforeIds.size + 2 &&
    added1.includes(descPromptRows.ids[0]) && added1.includes(descPromptRows.ids[1]) &&
    descPromptRows.numbers[0] === String(descPromptRows.total).padStart(2, '0') &&
    descPromptRows.numbers[1] === String(descPromptRows.total - 1).padStart(2, '0')
  ), descPromptRows);
  assert('T8.2', '新建提示词默认状态为 pending（待处理）', (
    newPrompt?.status === 'pending' &&
    (await evJson(`document.querySelector('[data-cell="${newId}-status"] [data-status-badge]')?.getAttribute('data-status-badge')`)) === 'pending' &&
    (await evJson(`document.querySelector('[data-cell="${newId}-status"]')?.textContent?.trim()`)) === '待处理'
  ), { status: newPrompt?.status });

  /* ---------------------------------------------------------- T3.4 自动保存 + T8.3/T8.4 状态编辑 */
  await dblclick(`[data-cell="${newId}-content"]`);
  await waitPopover(8000, true);
  await click('[data-slot="dialog-content"][data-cell-editor] .rt-content');
  await insertText('验收临时内容');
  await waitFor(async () => {
    const row = (await listPrompts()).find((p) => p.id === newId);
    return row && row.content.includes('验收临时内容');
  }, 8000, 200, '内容自动保存');
  await click('[data-slot="dialog-content"][data-cell-editor] button[aria-label="关闭"]');
  await waitPopoverClosed();
  const cellText = await evJson(`document.querySelector('[data-cell="${newId}-content"]')?.textContent?.trim()`);
  assert('T3.4', '新增弹窗内输入内容自动保存，关闭后单元格显示', String(cellText || '').includes('验收临时内容'), { cellText });

  await dblclick(`[data-cell="${newId}-status"]`);
  const statusDialog = await waitPopover();
  await shot('验收-03-状态列与状态弹窗.png');
  const statusOptions = await evJson(`(() => {
    const panel = document.querySelector('[data-slot="dialog-content"][data-cell-editor]');
    if (!panel) return null;
    const opts = [...panel.querySelectorAll('[data-status-option]')].map((el) => ({ value: el.getAttribute('data-status-option'), label: el.textContent.trim(), selected: el.getAttribute('aria-selected') === 'true' }));
    return { title: panel.querySelector('span.truncate')?.textContent?.trim() || '', width: Math.round(panel.getBoundingClientRect().width * 10) / 10, opts };
  })()`);
  const expectedStatusLabels = ['待处理', '待使用', '进行中', '已完成', '暂停', '无效'];
  assert('T8.3', '状态弹窗为紧凑宽度（293px），列出 6 个选项且当前值高亮', (
    statusDialog.title === '状态' && Math.abs(statusDialog.width - 293) <= 2 &&
    statusOptions?.opts?.length === 6 &&
    JSON.stringify(statusOptions.opts.map((o) => o.label)) === JSON.stringify(expectedStatusLabels) &&
    statusOptions.opts.find((o) => o.value === 'pending')?.selected === true
  ), statusOptions);

  await click('[data-status-option="done"]');
  await waitPopoverClosed();
  await waitFor(async () => (await listPrompts()).find((p) => p.id === newId)?.status === 'done', 6000, 150, '状态保存为 done');
  const doneBadge = await evJson(`(() => {
    const el = document.querySelector('[data-cell="${newId}-status"] [data-status-badge]');
    if (!el) return null;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const row = el.closest('.grid');
    return { value: el.getAttribute('data-status-badge'), text: el.textContent.trim(), radius: parseFloat(s.borderTopLeftRadius), bg: s.backgroundColor, height: r.height, rowHeight: row.getBoundingClientRect().height, whiteSpace: s.whiteSpace };
  })()`);
  assert('T8.4', '点击「已完成」立即保存并关闭弹窗，单元格显示已完成', (
    doneBadge?.value === 'done' && doneBadge?.text === '已完成' && doneBadge?.height === 20
  ), doneBadge);
  assert('T8.10', '状态标签为胶囊形、有语义背景色、不换行不撑高行', (
    doneBadge && doneBadge.radius >= 8 && doneBadge.bg !== 'rgba(0, 0, 0, 0)' && doneBadge.whiteSpace === 'nowrap' && doneBadge.rowHeight <= 54
  ), doneBadge);

  // 依次切换其余选项，最后停在 done
  const cycle = ['ready', 'in_progress', 'paused', 'invalid', 'pending', 'done'];
  let cycleOk = true;
  const cycleLog = [];
  for (const value of cycle) {
    await dblclick(`[data-cell="${newId}-status"]`);
    await waitPopover();
    await click(`[data-status-option="${value}"]`);
    await waitPopoverClosed();
    try {
      await waitFor(async () => (await listPrompts()).find((p) => p.id === newId)?.status === value, 5000, 120, `状态 ${value}`);
    } catch {
      cycleOk = false;
    }
    const badge = await evJson(`document.querySelector('[data-cell="${newId}-status"] [data-status-badge]')?.getAttribute('data-status-badge')`);
    if (badge !== value) cycleOk = false;
    cycleLog.push({ value, badge });
  }
  assert('T8.5', '6 个状态选项逐一切换均保存并同步单元格', cycleOk, cycleLog);

  // 刷新后仍为已完成
  await reloadAndWait();
  const afterReloadBadge = await evJson(`document.querySelector('[data-cell="${newId}-status"] [data-status-badge]')?.getAttribute('data-status-badge')`);
  assert('T8.4b', '刷新页面后状态仍为已完成', afterReloadBadge === 'done', { afterReloadBadge });

  /* ---------------------------------------------------------- T8.8 搜索 + T3.5 搜索下新增 */
  const searchInput = 'input[placeholder^="搜索模块"]';
  const totalBeforeSearch = await evJson(`document.querySelectorAll('[data-cell$="-module"]').length`);
  await click(searchInput);
  await pressKey('a', 2);
  await insertText('已完成');
  await waitFor(
    () => ev(`document.querySelectorAll('[data-cell$="-module"]').length < ${totalBeforeSearch} && !!document.querySelector('[data-cell="${newId}-status"]')`),
    4000,
    100,
    '搜索过滤生效且新行命中',
  );
  const searchHit = await evJson(`(() => {
    const rows = [...document.querySelectorAll('[data-cell$="-module"]')];
    return { count: rows.length, hasNew: !!document.querySelector('[data-cell="${newId}-status"]') };
  })()`);
  assert('T8.8', '搜索「已完成」可匹配状态为已完成的提示词（过滤生效且新行命中）', (
    searchHit.hasNew === true && searchHit.count > 0 && searchHit.count < totalBeforeSearch
  ), { searchHit, totalBeforeSearch });

  // 搜索过滤状态下新增：清空搜索并默认打开内容弹窗
  await click(searchInput);
  await pressKey('a', 2);
  await insertText('待处理');
  await sleep(350);
  const filteredBeforeAdd = await evJson(`document.querySelectorAll('[data-cell$="-module"]').length`);
  const beforeIds2 = new Set((await listPrompts()).map((p) => p.id));
  await click('[data-app-main] header button', { text: '新增提示词' });
  const filteredAddDialog = await waitPopover(8000, true);
  const searchValueAfterAdd = await evJson(`document.querySelector('${searchInput}')?.value`);
  await click('[data-slot="dialog-content"][data-cell-editor] button[aria-label="关闭"]');
  await waitPopoverClosed();
  const added2 = (await listPrompts()).filter((p) => !beforeIds2.has(p.id)).map((p) => p.id);
  cleanup.tempPromptIds.push(...added2);
  assert('T3.5', '搜索过滤状态下新增会清空搜索并默认打开「提示词内容」弹窗', (
    filteredAddDialog.title === '提示词内容' && searchValueAfterAdd === ''
  ), { title: filteredAddDialog.title, searchValueAfterAdd });

  /* ---------------------------------------------------------- T8.9 详情 / 整条编辑含状态 */
  await waitForPage(`/projects/${PROJECT_ID}`);
  await click(`[data-cell="${newId}-content"]`, { index: 0 });
  await sleep(100);
  const morePos = await evJson(`(() => {
    const cell = document.querySelector('[data-cell="${newId}-content"]');
    const row = cell.closest('.grid');
    const btn = row.querySelector('[data-prompt-more]');
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return {
      x: r.left + r.width / 2, y: r.top + r.height / 2,
      label: btn.getAttribute('aria-label') || '', text: (btn.textContent || '').trim(),
      hasSvg: !!btn.querySelector('svg'), width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10,
      standaloneTextButtons: [...row.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).filter((t) => t === '详情'),
    };
  })()`);
  await mouseClick(morePos.x, morePos.y);
  await sleep(220);
  const promptMenuItems = await evJson(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((b) => ({ text: b.textContent.trim(), action: b.getAttribute('data-prompt-action') }))`);
  const standaloneDetail = await evJson(`(() => { const cell = document.querySelector('[data-cell="${newId}-content"]'); const row = cell.closest('.grid'); return [...row.querySelectorAll('button')].some((b) => (b.textContent || '').includes('详情')); })()`);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][aria-label="提示词详情"]')`), 4000, 100, '提示词详情弹窗');
  await sleep(300);
  const detailText = await evJson(`document.querySelector('[role="dialog"][aria-label="提示词详情"]')?.innerText || ''`);
  const detailHasStatus = /状态\s*已完成/.test(detailText.replace(/\n/g, ' '));
  const detailHasCode = detailText.includes('PM-');
  await click('[role="dialog"][aria-label="提示词详情"] button[aria-label="关闭"]');
  await sleep(250);
  // 更多 → 编辑
  await mouseClick(morePos.x, morePos.y);
  await sleep(220);
  await click('[data-prompt-action="edit"]');
  await waitFor(() => ev(`!!document.querySelector('[data-prompt-edit-dialog]')`), 4000, 100, '提示词编辑弹窗');
  await sleep(300);
  const editInfo = await evJson(`(() => {
    const dlg = document.querySelector('[data-slot="dialog-content"]');
    if (!dlg) return null;
    const desc = dlg.querySelector('[data-slot="dialog-description"]')?.textContent?.trim() || '';
    const labels = [...dlg.querySelectorAll('label > span:first-child')].map((s) => s.textContent.trim());
    const codeInputs = [...dlg.querySelectorAll('input')].filter((i) => /^PM-\\d{4}$/.test(i.value)).length;
    const trigger = dlg.querySelector('[data-prompt-status-select]');
    return {
      desc,
      labels,
      codeInputs,
      trigger: !!trigger,
      triggerText: trigger?.textContent?.trim() || '',
      nativeSelects: [...dlg.querySelectorAll('select')].filter((s) => !s.hasAttribute('aria-hidden')).length,
      fields: [...dlg.querySelectorAll('[data-prompt-field]')].map((el) => el.getAttribute('data-prompt-field')),
      width: Math.round(dlg.getBoundingClientRect().width * 10) / 10,
      toolPlaceholder: dlg.querySelector('[data-prompt-field="tool"] input')?.getAttribute('placeholder') ?? null,
      modelPlaceholder: dlg.querySelector('[data-prompt-field="model"] input')?.getAttribute('placeholder') ?? null,
    };
  })()`);
  await click('[data-prompt-status-select]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="select-content"]')`), 5000, 100, '状态下拉展开');
  await sleep(200);
  const editOptions = await evJson(`[...document.querySelectorAll('[data-slot="select-content"] [role="option"]')].map((o) => ({ value: o.getAttribute('data-status-option'), text: o.textContent.trim() }))`);
  await pressKey('Escape');
  await sleep(150);
  await pressKey('Escape');
  await sleep(350);
  assert('T8.9', '操作列为三点图标「更多操作」下拉菜单（与网站链接一致），菜单项 详情/编辑/删除 且详情在编辑上方；详情/编辑弹窗均不显示编号；编辑弹窗字段顺序与表格列对齐（880px）、工具/模型无默认提示', (
    JSON.stringify(promptMenuItems.map((i) => i.action)) === JSON.stringify(['detail', 'edit', 'delete']) &&
    promptMenuItems[0].text.includes('详情') && promptMenuItems[1].text.includes('编辑') &&
    standaloneDetail === false && detailHasStatus && detailHasCode === false &&
    morePos && morePos.label === '更多操作' && morePos.text === '' && morePos.hasSvg === true &&
    morePos.standaloneTextButtons.length === 0 && Math.abs(morePos.width - 28) <= 1 &&
    editInfo?.desc === '保存后立即生效，表格中的单元格会同步更新。' && editInfo.codeInputs === 0 &&
    !editInfo.labels.includes('编号') && editInfo.nativeSelects === 0 && editInfo.trigger &&
    editInfo.triggerText === '已完成' && editOptions.length === 6 &&
    editOptions.some((o) => o.value === 'done' && o.text === '已完成') &&
    JSON.stringify(editInfo.fields) === JSON.stringify(['status', 'module', 'content', 'refined_summary', 'tool', 'model']) &&
    Math.abs(editInfo.width - 880) <= 1 && editInfo.toolPlaceholder === null && editInfo.modelPlaceholder === null
  ), { morePos, promptMenuItems, standaloneDetail, detailHasStatus, detailHasCode, editInfo, editOptions });

  /* ---------------------------------------------------------- T3.3 列表底部新增 */
  const beforeIds3 = new Set((await listPrompts()).map((p) => p.id));
  const bottomAdd = await evJson(`(() => {
    const btns = [...document.querySelectorAll('button')].filter((b) => (b.textContent || '').trim() === '新增提示词');
    const last = btns[btns.length - 1];
    if (!last) return null;
    last.scrollIntoView({ block: 'center' });
    const r = last.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, count: btns.length };
  })()`);
  await mouseClick(bottomAdd.x, bottomAdd.y);
  const bottomDialog = await waitPopover(8000, true);
  await click('[data-slot="dialog-content"][data-cell-editor] button[aria-label="关闭"]');
  await waitPopoverClosed();
  const added3 = (await listPrompts()).filter((p) => !beforeIds3.has(p.id)).map((p) => p.id);
  cleanup.tempPromptIds.push(...added3);
  assert('T3.3', '列表底部「新增提示词」同样默认打开「提示词内容」弹窗', (
    bottomDialog.title === '提示词内容' && bottomDialog.hasEditor === true && bottomAdd.count >= 2
  ), { title: bottomDialog.title, buttonCount: bottomAdd.count });

  // 清理临时提示词并刷新
  for (const id of cleanup.tempPromptIds) await api(`/prompts/${id}`, { method: 'DELETE' });
  cleanup.tempPromptIds = [];
  await waitForPage(`/projects/${PROJECT_ID}`);

  /* ---------------------------------------------------------- T3.2 空项目新增第一条 */
  const tempProject = await apiJson('/projects', { method: 'POST', body: JSON.stringify({ name: '验收临时项目' }) });
  cleanup.tempProjectIds.push(tempProject.id);
  await waitForPage(`/projects/${tempProject.id}`, `!!document.body && (document.body.innerText || '').includes('新增第一条提示词')`);
  await click('button', { text: '新增第一条提示词' });
  const emptyDialog = await waitPopover(8000, true);
  await click('[data-slot="dialog-content"][data-cell-editor] button[aria-label="关闭"]');
  await waitPopoverClosed();
  await api(`/projects/${tempProject.id}`, { method: 'DELETE' });
  cleanup.tempProjectIds = [];
  assert('T3.2', '空状态「新增第一条提示词」默认打开「提示词内容」弹窗', emptyDialog.title === '提示词内容' && emptyDialog.hasEditor, emptyDialog);

  await waitForPage(`/projects/${PROJECT_ID}`);

  /* ============================================================ R1 记事本标题保存 */
  await openNotebook(NOTEBOOK_NAME);
  const titleBtnSel = `${dialogSel} button[title="点击修改标题"]`;
  const titleInputSel = 'input[aria-label="记事本标题"]';
  const renameInApi = (name) => waitFor(async () => (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID)?.name === name, 6000, 150, `标题落库 ${name}`);

  // T1.2 失焦但不关闭
  await click(titleBtnSel);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(titleInputSel)})`), 3000, 80, '标题输入框');
  await insertText('记事本 4-验收A');
  await click(`${dialogSel} .rt-content`);
  await renameInApi('记事本 4-验收A');
  await waitFor(
    () => ev(`document.querySelector(${JSON.stringify(titleBtnSel)})?.textContent?.trim() === '记事本 4-验收A'`),
    3000,
    80,
    '标题显示新值',
  );
  const titleAfterBlur = await evJson(`document.querySelector(${JSON.stringify(titleBtnSel)})?.textContent?.trim()`);
  const dialogStillOpen = await evJson(`!!document.querySelector(${JSON.stringify(dialogSel)})`);
  assert('T1.2', '标题修改后失焦（点弹窗内）即保存且弹窗不关闭', (
    titleAfterBlur === '记事本 4-验收A' && dialogStillOpen === true
  ), { titleAfterBlur, dialogStillOpen });

  // T1.3 回车保存
  await click(titleBtnSel);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(titleInputSel)})`), 3000, 80, '标题输入框');
  await insertText('记事本 4-验收B');
  await pressKey('Enter');
  await renameInApi('记事本 4-验收B');
  assert('T1.3', '标题修改后按回车保存', true, { name: '记事本 4-验收B' });

  // T1.4 Esc 取消（且不关闭弹窗）
  await click(titleBtnSel);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(titleInputSel)})`), 3000, 80, '标题输入框');
  await insertText('不应保存');
  await pressKey('Escape');
  await sleep(300);
  const afterEsc = await evJson(`(() => ({
    inputExists: !!document.querySelector(${JSON.stringify(titleInputSel)}),
    title: document.querySelector(${JSON.stringify(titleBtnSel)})?.textContent?.trim(),
    dialogOpen: !!document.querySelector(${JSON.stringify(dialogSel)}),
  }))()`);
  const apiAfterEsc = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID)?.name;
  assert('T1.4', '标题编辑按 Esc 取消且不关闭弹窗、不保存', (
    afterEsc.inputExists === false && afterEsc.title === '记事本 4-验收B' && afterEsc.dialogOpen === true && apiAfterEsc === '记事本 4-验收B'
  ), { ...afterEsc, apiAfterEsc });

  // T1.5 空标题不保存
  await click(titleBtnSel);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(titleInputSel)})`), 3000, 80, '标题输入框');
  await pressKey('a', 2);
  await pressKey('Backspace');
  await mouseClick(OUTSIDE.x, OUTSIDE.y);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(dialogSel)})`), 5000, 100, '点击外部关闭');
  await sleep(250);
  const apiAfterEmpty = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID)?.name;
  assert('T1.5', '清空标题后点击弹窗外不保存空名，保持原名', apiAfterEmpty === '记事本 4-验收B', { apiAfterEmpty });

  // T1.1 核心：未失焦点击弹窗外，弹窗关闭但标题已保存
  await openNotebook('记事本 4-验收B');
  await click(titleBtnSel);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(titleInputSel)})`), 3000, 80, '标题输入框');
  await insertText('记事本 4-验收C');
  await mouseClick(OUTSIDE.x, OUTSIDE.y);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(dialogSel)})`), 5000, 100, '点击外部关闭');
  await renameInApi('记事本 4-验收C');
  await openNotebook('记事本 4-验收C');
  const reopenedTitle = await evJson(`document.querySelector(${JSON.stringify(titleBtnSel)})?.textContent?.trim()`);
  await closeNotebook();
  await reloadAndWait();
  await openNotebook('记事本 4-验收C');
  const reloadedTitle = await evJson(`document.querySelector(${JSON.stringify(titleBtnSel)})?.textContent?.trim()`);
  await closeNotebook();
  assert('T1.1', '标题未失焦点击弹窗外：弹窗关闭且标题已保存，重开/刷新后仍为新标题', (
    reopenedTitle === '记事本 4-验收C' && reloadedTitle === '记事本 4-验收C'
  ), { reopenedTitle, reloadedTitle });

  // T1.6 标题保存失败：留在弹窗、保留草稿、提示失败；恢复后重试成功
  await openNotebook('记事本 4-验收C');
  await ev(`(() => {
    window.__origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/api/notebooks/${NOTEBOOK_ID}') && init && init.method === 'PATCH') {
        return Promise.resolve(new Response(JSON.stringify({ error: '模拟标题保存失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
      }
      return window.__origFetch(input, init);
    };
    return true;
  })()`);
  await click(titleBtnSel);
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(titleInputSel)})`), 3000, 80, '标题输入框');
  await insertText('失败标题');
  await mouseClick(OUTSIDE.x, OUTSIDE.y);
  await sleep(900);
  const afterFail = await evJson(`(() => ({
    dialogOpen: !!document.querySelector(${JSON.stringify(dialogSel)}),
    inputValue: document.querySelector(${JSON.stringify(titleInputSel)})?.value ?? null,
    toastText: [...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '),
  }))()`);
  await ev(`window.fetch = window.__origFetch`);
  await mouseClick(OUTSIDE.x, OUTSIDE.y);
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(dialogSel)})`), 6000, 100, '恢复后关闭');
  await renameInApi('失败标题');
  assert('T1.6', '标题保存失败时留在弹窗并保留草稿，恢复后重试可成功保存', (
    afterFail.dialogOpen === true && afterFail.inputValue === '失败标题' && afterFail.toastText.includes('模拟标题保存失败')
  ), afterFail);

  // 恢复原标题并刷新缓存
  await patchNotebook(NOTEBOOK_ID, { name: cleanup.originalName });
  await waitForPage(`/projects/${PROJECT_ID}`);

  /* ============================================================ R2 弹窗拖拽调整大小 */
  await openNotebook(NOTEBOOK_NAME);
  const initialRect = await notebookRect();
  const handles = await evJson(`(() => {
    const out = {};
    for (const edge of ['e', 's', 'se']) {
      const el = document.querySelector('[data-resize-handle="' + edge + '"]');
      if (!el) { out[edge] = null; continue; }
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      out[edge] = { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, cursor: s.cursor, bg: s.backgroundColor, borderWidth: s.borderTopWidth, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    return out;
  })()`);
  assert('T2.1', '右/下/右下角热区透明无边框，cursor 正确，弹窗边框保持 12px 圆角与 1px 细线', (
    handles.e && handles.s && handles.se &&
    handles.e.cursor === 'col-resize' && handles.s.cursor === 'row-resize' && handles.se.cursor === 'nwse-resize' &&
    [handles.e, handles.s, handles.se].every((h) => h.bg === 'rgba(0, 0, 0, 0)' && parseFloat(h.borderWidth) === 0) &&
    initialRect.radius === '12px' && initialRect.borderWidth === '1px'
  ), { initialRect, handles });

  // T2.2 拖右边 +120 → 宽 +240，高不变
  await mouseDrag(handles.e.x, handles.e.y, handles.e.x + 120, handles.e.y, 8);
  await sleep(300);
  const rectE = await notebookRect();
  await waitFor(async () => (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID)?.panel_width === Math.round(rectE.width), 6000, 150, 'panel_width 落库');
  const nbE = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID);
  assert('T2.2', '拖右边 120px：宽度 +240、右缘跟手 120px、高度不变，panel_width 落库', (
    Math.abs(rectE.width - initialRect.width - 240) <= 4 &&
    Math.abs(rectE.right - initialRect.right - 120) <= 4 &&
    Math.abs(rectE.height - initialRect.height) <= 1 &&
    nbE.panel_width === Math.round(rectE.width) && nbE.panel_height === null
  ), { initialRect, rectE, panel_width: nbE.panel_width, panel_height: nbE.panel_height });

  // T2.3 拖下边 +100 → 弹窗保持居中：高 +200，下缘跟手 100，顶边上移 100
  const sHandle = await locate('[data-resize-handle="s"]');
  await mouseDrag(sHandle.x, sHandle.y, sHandle.x, sHandle.y + 100, 8);
  await sleep(300);
  const rectS = await notebookRect();
  await waitFor(async () => (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID)?.panel_height === Math.round(rectS.height), 6000, 150, 'panel_height 落库');
  const nbS = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID);
  assert('T2.3', '拖下边 100px：高度 +200、下缘跟手 100、中心不变，panel_height 落库', (
    Math.abs(rectS.height - rectE.height - 200) <= 4 &&
    Math.abs(rectS.bottom - rectE.bottom - 100) <= 4 &&
    Math.abs(rectS.top - (rectE.top - 100)) <= 4 &&
    Math.abs((rectS.top + rectS.bottom) / 2 - (rectE.top + rectE.bottom) / 2) <= 1 &&
    Math.abs(rectS.width - rectE.width) <= 1 && nbS.panel_height === Math.round(rectS.height) &&
    nbS.panel_width === Math.round(rectS.width)
  ), { rectE, rectS, panel_width: nbS.panel_width, panel_height: nbS.panel_height });

  // T2.4 拖右下角 (+60, +80) → 居中对称：宽 +120，高 +160
  const seHandle = await locate('[data-resize-handle="se"]');
  await mouseDrag(seHandle.x, seHandle.y, seHandle.x + 60, seHandle.y + 80, 8);
  await sleep(300);
  const rectSE = await notebookRect();
  await waitFor(async () => {
    const n = (await listNotebooks()).find((x) => x.id === NOTEBOOK_ID);
    return n?.panel_width === Math.round(rectSE.width) && n?.panel_height === Math.round(rectSE.height);
  }, 6000, 150, '宽高同时落库');
  const nbSE = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID);
  await shot('验收-04-记事本弹窗调整大小.png');
  assert('T2.4', '拖右下角 (60,80)：宽 +120、高 +160，中心不变，两字段同时落库', (
    Math.abs(rectSE.width - rectS.width - 120) <= 4 && Math.abs(rectSE.height - rectS.height - 160) <= 4 &&
    Math.abs((rectSE.top + rectSE.bottom) / 2 - (rectS.top + rectS.bottom) / 2) <= 1 &&
    nbSE.panel_width === Math.round(rectSE.width) && nbSE.panel_height === Math.round(rectSE.height)
  ), { rectS, rectSE, panel_width: nbSE.panel_width, panel_height: nbSE.panel_height });

  // T2.12 拖到弹窗外：不选中文本、不关闭弹窗，宽度 clamp 到最小值 420
  const eHandle2 = await locate('[data-resize-handle="e"]');
  await mouseDrag(eHandle2.x, eHandle2.y, 30, 600, 8);
  await sleep(350);
  const rectClamped = await notebookRect();
  const afterOutsideDrag = await evJson(`(() => ({
    selection: (window.getSelection() || '').toString(),
    dialogOpen: !!document.querySelector(${JSON.stringify(dialogSel)}),
    bodyUserSelect: document.body.style.userSelect,
    bodyCursor: document.body.style.cursor,
  }))()`);
  await waitFor(async () => (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID)?.panel_width === Math.round(rectClamped.width), 6000, 150, 'clamp 后落库');
  const nbClamped = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID);
  assert('T2.12', '拖出弹窗外松开：不选中文本、不关闭弹窗、最小宽度 420 生效', (
    afterOutsideDrag.selection === '' && afterOutsideDrag.dialogOpen === true &&
    afterOutsideDrag.bodyUserSelect === '' && afterOutsideDrag.bodyCursor === '' &&
    Math.abs(rectClamped.width - 420) <= 2 && nbClamped.panel_width === Math.round(rectClamped.width)
  ), { rectClamped, afterOutsideDrag, panel_width: nbClamped.panel_width });

  const finalW = Math.round(rectClamped.width);
  const finalH = Math.round(rectClamped.height);

  // T2.6 关闭重开保持
  await closeNotebook();
  await openNotebook(NOTEBOOK_NAME);
  const rectReopen = await notebookRect();
  assert('T2.6', '关闭后重新打开，弹窗保持调整后的宽高', (
    Math.abs(rectReopen.width - finalW) <= 1 && Math.abs(rectReopen.height - finalH) <= 1
  ), { finalW, finalH, rectReopen });

  // T2.7 清空 localStorage 并刷新后仍保持（来自后端）
  await closeNotebook();
  await ev(`localStorage.clear()`);
  await reloadAndWait();
  await openNotebook(NOTEBOOK_NAME);
  const rectReload = await notebookRect();
  const lsKeys = await evJson(`Object.keys(localStorage).filter((k) => /panel|notebook.*size/i.test(k))`);
  assert('T2.7', '清空 localStorage 并刷新后尺寸仍保持（后端持久化，不依赖本地存储）', (
    Math.abs(rectReload.width - finalW) <= 1 && Math.abs(rectReload.height - finalH) <= 1 && lsKeys.length === 0
  ), { finalW, finalH, rectReload, lsKeys });

  // T2.8 其他记事本不受影响 + 全局记事本可独立持久化
  await closeNotebook();
  await openNotebook(OTHER_NOTEBOOK_NAME);
  const rectOther = await notebookRect();
  await closeNotebook();
  let globalOk = true;
  if (cleanup.globalNotebookId) {
    const gid = cleanup.globalNotebookId;
    await patchNotebook(gid, { panel_width: 700, panel_height: 500 });
    const gRow = (await apiJson('/notebooks/global')).find((n) => n.id === gid);
    globalOk = gRow?.panel_width === 700 && gRow?.panel_height === 500;
    await patchNotebook(gid, { panel_width: null, panel_height: null });
  }
  assert('T2.8', '其他记事本保持默认宽度 880，不受影响；全局记事本尺寸同样可持久化', (
    Math.abs(rectOther.width - 880) <= 1 && globalOk
  ), { otherWidth: rectOther.width, globalOk });

  // T2.9 最大化/还原
  await openNotebook(NOTEBOOK_NAME);
  await click(`${dialogSel} button[aria-label="最大化"]`);
  await sleep(350);
  const expandedInfo = await evJson(`(() => {
    const el = document.querySelector('[role="dialog"][aria-modal="true"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, handles: document.querySelectorAll('[data-resize-handle]').length, w: innerWidth, h: innerHeight };
  })()`);
  await click('[role="dialog"][aria-modal="true"] button[aria-label="还原"]');
  await sleep(350);
  const rectRestored = await notebookRect();
  assert('T2.9', '最大化时四边 44px 且无拖拽热区，还原后恢复保存尺寸', (
    expandedInfo && Math.abs(expandedInfo.left - 44) <= 1 && Math.abs(expandedInfo.top - 44) <= 1 &&
    Math.abs(expandedInfo.right - (expandedInfo.w - 44)) <= 1 && Math.abs(expandedInfo.bottom - (expandedInfo.h - 44)) <= 1 &&
    expandedInfo.handles === 0 &&
    Math.abs(rectRestored.width - finalW) <= 1 && Math.abs(rectRestored.height - finalH) <= 1
  ), { expandedInfo, rectRestored, finalW, finalH });
  await closeNotebook();

  // T2.11 保存超大尺寸后在 1280×720 下不溢出视口
  await patchNotebook(NOTEBOOK_ID, { panel_width: 2400, panel_height: 1800 });
  await setViewport(1280, 720);
  await reloadAndWait();
  await openNotebook(NOTEBOOK_NAME);
  const rectSmallVp = await notebookRect();
  assert('T2.11', '超大保存尺寸在 1280×720 视口下被约束在视口内（≤1248×664）', (
    rectSmallVp.width <= 1248 + 1 && rectSmallVp.height <= 664 + 1 &&
    Math.abs(rectSmallVp.width - 1248) <= 2 && Math.abs(rectSmallVp.height - 664) <= 2
  ), rectSmallVp);
  await closeNotebook();
  await setViewport(1600, 900);

  // T2.10 后端校验非法尺寸
  const bad1 = await patchNotebook(NOTEBOOK_ID, { panel_width: -1 });
  const bad2 = await patchNotebook(NOTEBOOK_ID, { panel_width: 'abc' });
  const bad3 = await patchNotebook(NOTEBOOK_ID, { panel_height: 99999 });
  const stillBig = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID);
  assert('T2.10', '后端拒绝非法尺寸（负数/非数字/超范围）返回 400 且数据不变', (
    bad1.status === 400 && bad2.status === 400 && bad3.status === 400 &&
    stillBig.panel_width === 2400 && stillBig.panel_height === 1800
  ), { bad1: bad1.status, bad2: bad2.status, bad3: bad3.status, stillBig: { w: stillBig.panel_width, h: stillBig.panel_height } });

  await patchNotebook(NOTEBOOK_ID, { panel_width: null, panel_height: null });
  await waitForPage(`/projects/${PROJECT_ID}`);

  /* ============================================================ R4 模块弹窗与模块列 */
  const firstModuleCell = await locate('[data-cell$="-module"]');
  await mouseDblClick(firstModuleCell.x, firstModuleCell.y);
  const moduleDialog = await waitPopover();
  await shot('验收-05-模块弹窗.png');
  const moduleInput = await evJson(`(() => {
    const panel = document.querySelector('[data-slot="dialog-content"][data-cell-editor]');
    if (!panel) return null;
    const ta = panel.querySelector('textarea');
    if (!ta) return { tag: panel.querySelector('input')?.tagName || null };
    const r = ta.getBoundingClientRect();
    const s = getComputedStyle(ta);
    return { tag: 'TEXTAREA', rows: ta.rows, height: Math.round(r.height * 10) / 10, lineHeight: parseFloat(s.lineHeight), paddingTop: parseFloat(s.paddingTop), paddingBottom: parseFloat(s.paddingBottom), borderWidth: parseFloat(s.borderTopWidth), value: ta.value };
  })()`);
  assert('T4.1', '模块弹窗宽度 293px（880 的 1/3）', Math.abs(moduleDialog.width - 293) <= 2 && moduleDialog.title === '模块', moduleDialog);
  assert('T4.2', '模块输入为多行 textarea，rows=2，默认高度约两行（56–64px）', (
    moduleInput?.tag === 'TEXTAREA' && moduleInput.rows === 2 && moduleInput.height >= 56 && moduleInput.height <= 64
  ), moduleInput);

  // 输入两行并自动保存
  await click('[data-slot="dialog-content"][data-cell-editor] textarea');
  await pressKey('a', 2);
  await pressKey('Backspace');
  await insertText('验收第一行\n验收第二行');
  const firstPromptId = cleanup.originalFirstPrompt.id;
  await waitFor(async () => {
    const row = (await listPrompts()).find((p) => p.id === firstPromptId);
    return row && row.module && row.module.includes('验收第一行') && row.module.includes('验收第二行');
  }, 8000, 200, '模块两行内容保存');
  const savedModule = (await listPrompts()).find((p) => p.id === firstPromptId)?.module;
  await pressKey('Escape');
  await waitPopoverClosed();
  assert('T4.2b', '模块多行内容可换行并自动保存（两行均落库）', (
    typeof savedModule === 'string' && savedModule.includes('验收第一行') && savedModule.includes('验收第二行') && savedModule.includes('\n')
  ), { savedModule });
  await patchPrompt(firstPromptId, { module: cleanup.originalFirstPrompt.module });
  await waitForPage(`/projects/${PROJECT_ID}`);

  // T4.4 编号列已移除；使用工具 / 使用模型弹窗为 293px 紧凑单行且无默认提示文案
  const codeAbsent = await evJson(`(() => ({ codeCell: !!document.querySelector('[data-cell$="-code"]'), headerText: document.querySelector('[data-prompt-table-header]')?.innerText || '' }))()`);
  const toolCell = await locate('[data-cell$="-tool"]');
  await mouseDblClick(toolCell.x, toolCell.y);
  const toolDialog = await waitPopover();
  const toolInput = await evJson(`(() => { const panel = document.querySelector('[data-slot="dialog-content"][data-cell-editor]'); const input = panel?.querySelector('input'); return { tag: input?.tagName || null, placeholder: input?.getAttribute('placeholder') ?? null, textarea: !!panel?.querySelector('textarea'), originDx: getComputedStyle(document.documentElement).getPropertyValue('--pd-origin-dx').trim(), originDy: getComputedStyle(document.documentElement).getPropertyValue('--pd-origin-dy').trim(), animation: panel ? getComputedStyle(panel).animationName : '' }; })()`);
  await pressKey('Escape');
  await waitPopoverClosed();
  const modelCell = await locate('[data-cell$="-model"]');
  await mouseDblClick(modelCell.x, modelCell.y);
  const modelDialog = await waitPopover();
  const modelInput = await evJson(`(() => { const panel = document.querySelector('[data-slot="dialog-content"][data-cell-editor]'); const input = panel?.querySelector('input'); return { tag: input?.tagName || null, placeholder: input?.getAttribute('placeholder') ?? null }; })()`);
  await pressKey('Escape');
  await waitPopoverClosed();
  assert('T4.4', '编号列已从列表移除；使用工具 / 使用模型弹窗 293px 紧凑单行、无默认提示文案', (
    codeAbsent.codeCell === false && !codeAbsent.headerText.includes('编号') &&
    Math.abs(toolDialog.width - 293) <= 1 && toolDialog.title === '使用工具' &&
    toolInput.tag === 'INPUT' && toolInput.textarea === false && toolInput.placeholder === null &&
    Math.abs(modelDialog.width - 293) <= 1 && modelDialog.title === '使用模型' &&
    modelInput.tag === 'INPUT' && modelInput.placeholder === null
  ), { codeAbsent, toolDialog, toolInput, modelDialog, modelInput });
  assert('T4.5', '弹窗从触发点展开：根级写入 --pd-origin-dx/dy 且弹窗使用 v-dialog-in 动画（不再从右下角滑入）', (
    toolInput.originDx !== '' && toolInput.originDy !== '' &&
    (parseFloat(toolInput.originDx) !== 0 || parseFloat(toolInput.originDy) !== 0) &&
    toolInput.animation === 'v-dialog-in'
  ), { originDx: toolInput.originDx, originDy: toolInput.originDy, animation: toolInput.animation });

  /* ============================================================ R6 移动端 / 深色 / 演示页 / 其他页 */
  await setViewport(390, 844);
  await reloadAndWait();
  const mobile = await evJson(`(() => {
    const sidebar = document.querySelector('[data-app-sidebar]');
    const topbar = document.querySelector('[data-app-topbar]');
    const firstVisible = [...topbar.querySelectorAll('button')].filter((b) => b.offsetParent !== null)[0];
    return {
      sidebarDisplay: getComputedStyle(sidebar).display,
      firstLabel: firstVisible?.getAttribute('aria-label') || null,
      toggles: [...document.querySelectorAll('button')].filter((b) => /收起侧边栏|展开侧边栏/.test(b.getAttribute('aria-label') || '') && b.offsetParent !== null).length,
    };
  })()`);
  await click('[data-app-topbar] button[aria-label="打开菜单"]');
  await waitFor(() => ev(`!!document.querySelector('[data-app-drawer]')`), 4000, 100, '移动端抽屉打开');
  await sleep(600); // 等 spring 入场动画结束，避免点到移动中的按钮
  await shot('验收-06-移动端抽屉.png');
  const drawerRect = await evJson(`(() => { const el = document.querySelector('[data-app-drawer]'); const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
  await click('[data-app-drawer] button[aria-label="关闭菜单"]');
  await waitFor(() => ev(`!document.querySelector('[data-app-drawer]')`), 4000, 120, '移动端抽屉关闭');
  assert('T6.6', '移动端侧边栏隐藏，顶栏最左侧为打开菜单按钮，抽屉可开可关且无重复收起按钮', (
    mobile.sidebarDisplay === 'none' && mobile.firstLabel === '打开菜单' && mobile.toggles === 0 &&
    Math.abs(drawerRect.width - 185) <= 1 && drawerRect.left >= 8 && drawerRect.top >= 8
  ), { mobile, drawerRect });

  await setViewport(1600, 900);
  await reloadAndWait();
  // 深色模式
  await click('[data-theme-toggle]');
  await sleep(450);
  const dark = await evJson(`(() => {
    const content = document.querySelector('[data-app-content]');
    const sidebar = document.querySelector('[data-app-sidebar]');
    return { isDark: document.documentElement.classList.contains('dark'), contentBg: getComputedStyle(content).backgroundColor, sidebarBg: getComputedStyle(sidebar).backgroundColor, contentBorder: getComputedStyle(content).borderTopColor };
  })()`);
  await shot('验收-07-深色模式.png');
  await click('[data-theme-toggle]');
  await sleep(450);
  const lightBg = await evJson(`getComputedStyle(document.querySelector('[data-app-content]')).backgroundColor`);
  assert('T6.7', '深色模式下地面/侧栏/内容卡片使用 openfilm 深色令牌（panel / raised），浅色内容卡仍为 raised', (
    dark.isDark === true && dark.contentBg === 'rgb(32, 32, 32)' && dark.sidebarBg === 'rgb(25, 25, 25)' && lightBg === 'rgb(255, 255, 255)'
  ), { dark, lightBg });

  // T6.8 演示页 sticky 筛选栏
  await waitForPage('/demo/analytics', `!!document.querySelector('[data-app-main]') && (document.body.innerText || '').includes('Analytics')`);
  const stickyInfo = await evJson(`(() => {
    const main = document.querySelector('[data-app-main]');
    main.scrollTop = 240;
    const bar = main.querySelector('.sticky');
    if (!bar) return { found: false };
    const b = bar.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    return { found: true, scrollTop: main.scrollTop, barTop: b.top, mainTop: m.top, offset: b.top - m.top };
  })()`);
  assert('T6.8', '演示页筛选栏在内容区滚动容器内吸附顶部（不出现 64px 空白）', (
    stickyInfo.found === true && stickyInfo.scrollTop > 0 && stickyInfo.offset >= -2 && stickyInfo.offset <= 30
  ), stickyInfo);

  // T6.9 其他页面
  await waitForPage('/projects', `!!document.querySelector('[data-app-main]') && (document.body.innerText || '').includes('我的项目')`);
  const projectsOk = await evJson(`(document.querySelectorAll('[data-app-sidebar]').length === 1 && document.querySelectorAll('[data-app-content]').length === 1)`);
  await waitForPage('/demo/overview', `!!document.querySelector('[data-app-main]') && (document.body.innerText || '').length > 100`);
  const overviewOk = await evJson(`(document.querySelectorAll('[data-app-sidebar]').length === 1)`);
  await cdp.send('Page.navigate', { url: `${BASE}/admin` });
  await waitFor(() => ev(`document.readyState === 'complete' && location.pathname === '/admin' && !!document.querySelector('.padmin-root') && (document.body.innerText || '').includes('运营概览')`), 12000, 200, '本地客户端 /admin 进入平台总后台');
  const adminOk = await evJson(`location.pathname === '/admin' && !!document.querySelector('.padmin-root') && (document.body.innerText || '').includes('运营概览')`);
  assert('T6.9', '/projects、/demo/overview、/admin（本地模式进入平台总后台：账号与统计）均正常渲染', projectsOk === true && overviewOk === true && adminOk === true, { projectsOk, overviewOk, adminOk });

  /* ============================================================ 运行期错误 */
  const errs = await evJson(`window.__errs || []`);
  results.runtimeErrors = errs;
  assert('G2', '运行期控制台 0 错误、无未捕获异常', Array.isArray(errs) && errs.length === 0, { errors: errs });

  results.finishedAt = new Date().toISOString();
} catch (err) {
  results.fatal = err instanceof Error ? err.stack || err.message : String(err);
  console.error('FATAL', results.fatal);
} finally {
  // 恢复被测试改动的数据
  try {
    const origNb = (await listNotebooks()).find((n) => n.id === NOTEBOOK_ID);
    if (origNb && (origNb.name !== cleanup.originalName || origNb.panel_width !== null || origNb.panel_height !== null)) {
      await patchNotebook(NOTEBOOK_ID, { name: cleanup.originalName, panel_width: null, panel_height: null });
    }
    if (cleanup.originalFirstPrompt?.id) {
      const cur = (await listPrompts()).find((p) => p.id === cleanup.originalFirstPrompt.id);
      if (cur && (cur.module !== cleanup.originalFirstPrompt.module || cur.status !== cleanup.originalFirstPrompt.status)) {
        await patchPrompt(cleanup.originalFirstPrompt.id, {
          module: cleanup.originalFirstPrompt.module,
          status: cleanup.originalFirstPrompt.status,
        });
      }
    }
    for (const id of cleanup.tempPromptIds) await api(`/prompts/${id}`, { method: 'DELETE' });
    for (const id of cleanup.tempProjectIds) await api(`/projects/${id}`, { method: 'DELETE' });
    if (cleanup.globalNotebookId) await patchNotebook(cleanup.globalNotebookId, { panel_width: null, panel_height: null });
  } catch (e) {
    results.cleanupError = e instanceof Error ? e.message : String(e);
  }
  try {
    cdp?.close();
  } catch {}
  chrome.kill();
  const failed = results.assertions.filter((a) => !a.pass);
  results.summary = {
    total: results.assertions.length,
    passed: results.assertions.length - failed.length,
    failed: failed.map((a) => `${a.id} ${a.name}`),
    fatal: results.fatal,
  };
  writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(results.summary, null, 2));
  if (results.fatal || failed.length > 0) process.exitCode = 1;
}
