/**
 * 共享记事本 / 共享网站链接 / 常用网站链接 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 覆盖 docs/验收/2026-12-20-共享记事本与共享网站链接-验收文档.md 的 N / L / A / S / R 用例：
 *   - 顶栏形态（projects：共享记事本 + 全局记事本；websites：共享网站链接 + 常用网站链接；其它页面保留全局记事本）
 *   - 记事本菜单「分享到共享记事本」→ 待审核快照（附件物化为内联图片）→ 总后台审核通过 → 用户端同步可见
 *   - 网站链接菜单「分享到共享网站链接」→ 待审核 → 审核通过 → 共享网站链接弹窗（与集合页同列/同风格、只读）
 *   - 保存到我的全局记事本 / 保存到我的常用网站链接
 *   - 总后台两页：搜索 / 来源分类 / 审核状态筛选；平台分享新建、编辑、状态流转（含删除）
 *   - 增量同步（since 游标、墓碑移除）、每小时自动同步（interval=3600000）
 *   - 权限边界（非管理员 403、未通过审核不可保存/不可见、跨用户不可删改）
 *
 * 用法：node docs/tools/verify-shared-content.mjs [chromePath]
 * 结果：docs/验收/验收结果-2026-12-20-共享内容.json + 截图 docs/验收/共享-*.png
 * 全程使用临时 PD_HOME + 种子 data/backups/db-2026-12-18.json，不触碰用户真实数据。
 */
import { spawn } from 'node:child_process';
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
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-20-共享内容.json');
const PORT = Number(process.env.PD_VERIFY_PORT || 42872);
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9382);
const PROJECT_ID = 12;
const TMP = mkdtempSync(join(tmpdir(), 'pd-shared-content-'));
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
let admin = null;
let member = null;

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
  const pos = await waitFor(() => locate(selector, options), 8000, 100, `元素 ${selector}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await mouseClick(pos.x, pos.y);
  return pos;
}
async function dblclick(selector, options) {
  const pos = await waitFor(() => locate(selector, options), 8000, 100, `元素 ${selector}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await mouseDblClick(pos.x, pos.y);
  return pos;
}
async function setNativeValue(selector, value) {
  const ok = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`setNativeValue 找不到元素：${selector}`);
  await sleep(120);
}
async function goto(path, readyExpr = `document.readyState === 'complete' && !!document.querySelector('[data-app-content]')`, timeout = 15000) {
  await ev(`(() => { for (let i = localStorage.length - 1; i >= 0; i -= 1) { const k = localStorage.key(i); if (k && k.startsWith('promptdesk.cache.')) localStorage.removeItem(k); } return true; })()`).catch(() => undefined);
  await cdp.send('Page.navigate', { url: `${BASE}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), timeout, 150, `页面加载 ${path}`);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, `页面就绪 ${path}`);
  await sleep(320);
}

/* ------------------------------------------------------------------ API */

async function api(path, { method = 'GET', body, token = admin.token, key = RUNTIME.key } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-pd-key': key, ...(token ? { 'x-pd-account': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}
async function login(email) {
  const code = await fetch(`${BASE}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email }),
  }).then((r) => r.json());
  const res = await fetch(`${BASE}/api/auth/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
    body: JSON.stringify({ email, code: code.code }),
  });
  const data = await res.json();
  if (!res.ok || !data.token) throw new Error(`登录失败 ${email}: ${JSON.stringify(data)}`);
  return data;
}
async function listGlobalNotebooks() {
  return (await api('/notebooks/global')).data ?? [];
}
async function adminSharedNotebooks() {
  return (await api('/admin/shared-notebooks')).data ?? [];
}
async function adminSharedLinks() {
  return (await api('/admin/shared-website-links')).data ?? [];
}
async function syncNotebooks(since = null) {
  const q = since ? `?since=${encodeURIComponent(since)}` : '';
  return (await api(`/shared-notebooks/sync${q}`)).data;
}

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

  /* 2. 两个账号：首个登录账号 = 管理员并接管种子数据；第二个 = 普通用户 */
  admin = await login('owner@example.com');
  member = await login('member@example.com');
  if (!admin.account.is_admin || member.account.is_admin) throw new Error('账号角色不符合预期');
  const ENTRY_URL = `${BASE}/?key=${encodeURIComponent(RUNTIME.key)}`;

  /* 3. 准备个人内容：全局记事本（含附件图片）、项目记事本、网站集合与链接 */
  const gn = (await api('/notebooks/global', { method: 'POST', body: { name: '验收全局记事本' } })).data;
  const pn = (await api(`/projects/${PROJECT_ID}/notebooks`, { method: 'POST', body: { name: '验收项目记事本' } })).data;
  if (!gn?.id || !pn?.id) throw new Error('创建记事本失败');

  /* 上传一张附件图片到全局记事本，然后写进正文（验证分享时物化为内联图片） */
  const pngBytes = Buffer.from(PNG_BASE64, 'base64');
  const uploadRes = await fetch(
    `${BASE}/api/files?notebook_id=${gn.id}&name=${encodeURIComponent('分享内图.png')}&mime=image/png`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-pd-key': RUNTIME.key, 'x-pd-account': admin.token },
      body: pngBytes,
    },
  );
  const uploaded = await uploadRes.json();
  if (!uploadRes.ok || !uploaded.id) throw new Error(`上传附件失败：${JSON.stringify(uploaded)}`);
  const attachmentAnchor =
    `<a data-attachment="" data-file="${uploaded.id}" data-name="${uploaded.name}" data-size="${uploaded.size}" data-mime="${uploaded.mime}" data-kind="${uploaded.kind}" data-url="${uploaded.url}" data-path="${uploaded.storage_path}" data-code="${uploaded.code}" href="${uploaded.url}">${uploaded.name}</a>`;
  const gnContent = `<p>全局记事本正文 <strong>加粗</strong></p><p>${attachmentAnchor}</p>`;
  await api(`/notebooks/${gn.id}`, { method: 'PATCH', body: { content: gnContent } });
  await api(`/notebooks/${pn.id}`, { method: 'PATCH', body: { content: '<p>项目记事本内容</p>' } });

  const col = (await api('/website-collections', { method: 'POST', body: { name: '验收集合' } })).data;
  const link = (await api(`/website-collections/${col.id}/links`, { method: 'POST', body: { sort_order: 1 } })).data;
  await api(`/website-links/${link.id}`, {
    method: 'PATCH',
    body: {
      name: '验收站点',
      url: 'https://example.com/tools',
      username: 'tester',
      password: 'secret-pw',
      login_status: 'active',
      keepalive_enabled: true,
      keepalive_interval_minutes: 15,
    },
  });
  if (!col?.id || !link?.id) throw new Error('创建网站链接数据失败');

  /* 4. 启动无头 Chrome + CDP（记录 setInterval 周期以验证每小时同步真实注册） */
  const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-shared-'));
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
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = targets.find((item) => item.type === 'page');
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.bringToFront').catch(() => undefined);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(admin.token)}); } catch (e) {}
      window.__pdIntervals = [];
      const __origSetInterval = window.setInterval.bind(window);
      window.setInterval = (fn, delay, ...rest) => { window.__pdIntervals.push(Number(delay)); return __origSetInterval(fn, delay, ...rest); };
      /* 共享同步请求计数：验证「每次打开弹窗同步一次」而不必观察网络面板 */
      window.__pdSharedSyncCalls = 0;
      const __origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/shared-notebooks/sync') || url.includes('/shared-website-links/sync')) window.__pdSharedSyncCalls += 1;
        return __origFetch(input, init);
      };
      window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));`,
  });
  await setViewport(1600, 900);
  await cdp.send('Page.navigate', { url: ENTRY_URL });
  await waitFor(
    () => ev(`document.readyState === 'complete' && !!document.querySelector('[data-app-shell], [data-app-content], [data-login-gate]')`).catch(() => false),
    20000,
    200,
    '入口会话',
  );

  /* ================================================================ 顶栏形态 */
  await goto(`/projects`, `!!document.querySelector('[data-shared-notebooks-trigger]')`);
  const topProjects = await evJson(`(() => {
    const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, text: el.textContent.trim() }; };
    return { shared: rect('[data-shared-notebooks-trigger]'), global: rect('[data-global-notes-trigger]'), sharedLinks: rect('[data-shared-links-trigger]'), common: rect('[data-common-links-trigger]') };
  })()`);
  assert(
    'TOP-01',
    '/projects 顶栏：共享记事本位于全局记事本左侧，且不显示网站链接域的按钮',
    topProjects.shared && topProjects.global && topProjects.shared.right <= topProjects.global.left + 1 &&
      !topProjects.sharedLinks && !topProjects.common,
    topProjects,
  );
  /* 同步时机：不再有常驻定时器，改为「每次打开弹窗同步一次」——由 SYNC-02 在网络层验证 */
  const watcher = await evJson(`(() => {
    const el = document.querySelector('[data-shared-sync-watcher]');
    return { exists: Boolean(el), intervals: window.__pdIntervals || [] };
  })()`);
  results.evidence.syncPolicy = watcher;
  assert(
    'SYNC-01',
    '应用壳不再注册常驻同步定时器（同步时机改由弹窗打开触发）',
    !watcher.exists && !watcher.intervals.includes(3600000),
    { watcherExists: watcher.exists, hasHourly: watcher.intervals.includes(3600000) },
  );
  await goto(`/websites`, `!!document.querySelector('[data-shared-links-trigger]')`);
  const topWebsites = await evJson(`(() => {
    const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; };
    return { shared: rect('[data-shared-links-trigger]'), common: rect('[data-common-links-trigger]'), global: rect('[data-global-notes-trigger]') };
  })()`);
  assert(
    'TOP-02',
    '/websites 顶栏：共享网站链接在常用网站链接左侧，全局记事本按钮不再出现',
    topWebsites.shared && topWebsites.common && topWebsites.shared.right <= topWebsites.common.left + 1 && !topWebsites.global,
    topWebsites,
  );
  /* SYNC-02：关-开弹窗各产生一次同步请求，关着的时候不产生 */
  const syncBase = await ev(`window.__pdSharedSyncCalls || 0`);
  await click('[data-shared-links-trigger]');
  await sleep(1500);
  const openCount = await ev(`window.__pdSharedSyncCalls || 0`);
  await click('[data-shared-links-trigger]');
  await sleep(1500);
  const closedCount = await ev(`window.__pdSharedSyncCalls || 0`);
  await click('[data-shared-links-trigger]');
  await sleep(1500);
  const reopenCount = await ev(`window.__pdSharedSyncCalls || 0`);
  results.evidence.syncOnOpen = { syncBase, openCount, closedCount, reopenCount };
  assert(
    'SYNC-02',
    '共享网站链接弹窗：每次打开触发一次同步，关闭期间不重复触发',
    openCount > syncBase && closedCount === openCount && reopenCount > closedCount,
    results.evidence.syncOnOpen,
  );
  await click('[data-shared-links-trigger]');
  await sleep(600);
  await goto(`/settings`, `!!document.querySelector('[data-global-notes-trigger]')`);
  const topOther = await evJson(`({ global: !!document.querySelector('[data-global-notes-trigger]'), shared: !!document.querySelector('[data-shared-notebooks-trigger]'), common: !!document.querySelector('[data-common-links-trigger]') })`);
  assert('TOP-03', '其它页面（/settings）保留全局记事本按钮，不出现项目/网站域按钮', topOther.global && !topOther.shared && !topOther.common, topOther);

  /* ================================================================ 分享（用户端菜单） */
  await goto(`/projects`, `!!document.querySelector('[data-shared-notebooks-trigger]')`);
  await click('[data-global-notes-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-global-notes-popover]')`), 5000, 100, '全局记事本弹窗');
  const globalNotesChrome = await evJson(`(() => {
    const pop = document.querySelector('[data-global-notes-popover]');
    const bar = pop?.querySelector('[data-notebooks-bar]');
    if (!pop || !bar) return null;
    const cs = getComputedStyle(bar);
    const header = bar.firstElementChild;
    const body = header?.nextElementSibling;
    return {
      borderTopWidth: cs.borderTopWidth,
      borderTopLeftRadius: cs.borderTopLeftRadius,
      backgroundColor: cs.backgroundColor,
      headerBorderBottomWidth: header ? getComputedStyle(header).borderBottomWidth : null,
      bodyBorderTopWidth: body ? getComputedStyle(body).borderTopWidth : null,
      hasWrapper: !!bar.parentElement,
    };
  })()`);
  results.evidence.globalNotesChrome = globalNotesChrome;
  assert(
    'U-01',
    '全局记事本弹窗内嵌记事本栏：不再有内层边框/圆角/底色与多余分隔线（去掉框中框）',
    Boolean(globalNotesChrome) &&
      globalNotesChrome.borderTopWidth === '0px' &&
      globalNotesChrome.borderTopLeftRadius === '0px' &&
      (globalNotesChrome.backgroundColor === 'rgba(0, 0, 0, 0)' || globalNotesChrome.backgroundColor === 'transparent') &&
      globalNotesChrome.headerBorderBottomWidth === '0px' &&
      globalNotesChrome.bodyBorderTopWidth === '0px',
    globalNotesChrome,
  );
  await click('[data-global-notes-popover] button[aria-label="记事本菜单：验收全局记事本"]');
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-action="share"]')`), 3000, 80, '记事本分享菜单项');
  const shareMenuText = await ev(`document.querySelector('[data-notebook-action="share"]')?.textContent.trim()`);
  await click('[data-notebook-action="share"]');
  const sharedGn = await waitFor(async () => {
    const rows = await adminSharedNotebooks();
    return rows.find((row) => row.name === '验收全局记事本' && row.review_status === 'pending') ?? null;
  }, 6000, 200, '分享全局记事本生成待审核快照');
  results.evidence.shareNotebook = { shareMenuText, code: sharedGn.code, did: sharedGn.did, sourceScope: sharedGn.source_scope, context: sharedGn.source_context, status: sharedGn.review_status };
  assert(
    'N-02a',
    '全局记事本菜单含「分享到共享记事本」；分享生成独立快照（用户分享 / 待审核 / 全局记事本 / SN 编号 / did）',
    shareMenuText === '分享到共享记事本' &&
      sharedGn.source_kind === 'user' && sharedGn.review_status === 'pending' &&
      sharedGn.source_scope === 'global' && sharedGn.source_context === '全局记事本' &&
      /^SN-\d{4}$/.test(sharedGn.code) && /^shnb_[0-9a-f]+$/.test(sharedGn.did),
    results.evidence.shareNotebook,
  );
  assert(
    'N-03a',
    '分享快照为复制：内容自包含（附件物化为 data URL 内联图片，不残留 /api/files 或 data-attachment 引用）',
    String(sharedGn.content).includes('全局记事本正文') &&
      String(sharedGn.content).includes('<img src="data:image/png;base64,') &&
      !String(sharedGn.content).includes('/api/files/') &&
      !String(sharedGn.content).includes('data-attachment'),
    { snippet: String(sharedGn.content).slice(0, 180) },
  );
  await pressKey('Escape');
  await sleep(250);

  /* 项目记事本：直接走接口（同一条服务端分享链路），并断言项目上下文 */
  const sharedPn = (await api('/shared-notebooks', { method: 'POST', body: { notebook_id: pn.id } })).data;
  assert(
    'N-02b',
    '项目记事本分享：source_scope=project、source_context=项目名、待审核',
    sharedPn && sharedPn.source_scope === 'project' && sharedPn.source_context === 'OctopusDev-20250517' && sharedPn.review_status === 'pending',
    sharedPn ? { code: sharedPn.code, scope: sharedPn.source_scope, context: sharedPn.source_context } : null,
  );
  /* 空内容记事本拒绝分享 */
  const emptyNb = (await api('/notebooks/global', { method: 'POST', body: { name: '空记事本' } })).data;
  const emptyShare = await api('/shared-notebooks', { method: 'POST', body: { notebook_id: emptyNb.id } });
  assert('N-02c', '空内容记事本拒绝分享（400）并给出明确原因', emptyShare.status === 400 && /内容为空/.test(emptyShare.data?.error ?? ''), emptyShare);

  /* 网站链接分享（集合页菜单） */
  await goto(`/websites/${col.id}`, `!!document.querySelector('[data-website-link-row="${link.id}"]')`);
  await click(`[data-more-actions="${link.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-link-action="share"]')`), 3000, 80, '链接分享菜单项');
  const linkShareText = await ev(`document.querySelector('[data-link-action="share"]')?.textContent.trim()`);
  await click('[data-link-action="share"]');
  const sharedLink = await waitFor(async () => {
    const rows = await adminSharedLinks();
    return rows.find((row) => row.name === '验收站点' && row.review_status === 'pending') ?? null;
  }, 6000, 200, '分享网站链接生成待审核快照');
  results.evidence.shareLink = { linkShareText, code: sharedLink.code, did: sharedLink.did, status: sharedLink.review_status, collection: sharedLink.source_collection_name, loginStatus: sharedLink.login_status, keys: Object.keys(sharedLink), hasUsername: 'username' in sharedLink, hasPassword: 'password' in sharedLink };
  assert(
    'L-02',
    '集合页网站链接菜单含「分享到共享网站链接」；快照只复制名称/网址，不含账号密码，不继承登录态与保活（SL 编号 / did）',
    linkShareText === '分享到共享网站链接' &&
      sharedLink.source_kind === 'user' && sharedLink.review_status === 'pending' &&
      sharedLink.source_collection_name === '验收集合' && sharedLink.login_status === 'not_logged_in' &&
      sharedLink.name === '验收站点' && sharedLink.url === 'https://example.com/tools' &&
      !('username' in sharedLink) && !('password' in sharedLink) &&
      JSON.stringify(sharedLink).indexOf('secret-pw') === -1 && JSON.stringify(sharedLink).indexOf('tester') === -1 &&
      /^SL-\d{4}$/.test(sharedLink.code) && /^shwl_[0-9a-f]+$/.test(sharedLink.did),
    results.evidence.shareLink,
  );

  /* 快照复制而非引用：改/删源记录不影响共享快照 */
  await api(`/notebooks/${pn.id}`, { method: 'PATCH', body: { content: '<p>源记事本已被修改</p>' } });
  await api(`/notebooks/${pn.id}`, { method: 'DELETE' });
  await api(`/website-links/${link.id}`, { method: 'PATCH', body: { name: '源链接已改名', url: 'https://changed.example.com/' } });
  const afterSourceEdit = {
    notebook: (await adminSharedNotebooks()).find((row) => row.id === sharedPn.id),
    link: (await adminSharedLinks()).find((row) => row.id === sharedLink.id),
  };
  assert(
    'N-03b',
    '快照与源数据解耦：修改/删除原记事本、修改原网站链接后，共享快照内容保持不变',
    afterSourceEdit.notebook && String(afterSourceEdit.notebook.content).includes('项目记事本内容') && !String(afterSourceEdit.notebook.content).includes('已被修改') &&
      afterSourceEdit.link && afterSourceEdit.link.name === '验收站点' && afterSourceEdit.link.url === 'https://example.com/tools',
    { notebookContent: String(afterSourceEdit.notebook?.content).slice(0, 60), linkName: afterSourceEdit.link?.name },
  );

  /* 未审核通过用户端不可见；同步接口仅返回 approved；非管理员访问后台接口 403 */
  const pendingSync = await syncNotebooks();
  assert('N-04a', '未审核通过（pending）的共享记事本不出现在用户端同步结果中', pendingSync.items.every((item) => item.review_status === 'approved') && pendingSync.items.length === 0, { count: pendingSync.items.length, full: pendingSync.full });
  const memberAdmin = await api('/admin/shared-notebooks', { token: member.token });
  const memberReview = await api(`/admin/shared-notebooks/${sharedGn.id}`, { method: 'PATCH', token: member.token, body: { review_status: 'approved' } });
  const memberShareOther = await api('/shared-notebooks', { method: 'POST', token: member.token, body: { notebook_id: gn.id } });
  assert('A-01a', '普通用户访问总后台审核接口 403，且不能分享他人记事本（404）', memberAdmin.status === 403 && memberReview.status === 403 && memberShareOther.status === 404, { memberAdmin: memberAdmin.status, memberReview: memberReview.status, memberShareOther: memberShareOther.status });
  const noModifyRoute = await api(`/shared-notebooks/${sharedGn.id}`, { method: 'PATCH', token: admin.token, body: { content: 'x' } });
  const noDeleteRoute = await api(`/shared-notebooks/${sharedGn.id}`, { method: 'DELETE', token: admin.token });
  const savePending = await api(`/shared-notebooks/${sharedGn.id}/save`, { method: 'POST', token: admin.token, body: {} });
  assert('N-04b', '用户端没有修改/删除共享内容的接口（PATCH/DELETE 404）；未通过审核的共享内容不可保存到我的', noModifyRoute.status === 404 && noDeleteRoute.status === 404 && savePending.status === 404, { patch: noModifyRoute.status, del: noDeleteRoute.status, savePending: savePending.status });

  /* ================================================================ 总后台：共享记事本 */
  await cdp.send('Page.navigate', { url: `${BASE}/admin/shared-notebooks` });
  await waitFor(() => ev(`location.pathname === '/admin/shared-notebooks' && !!document.querySelector('.padmin-root') && document.querySelectorAll('[data-admin-shared-row]').length >= 2`), 15000, 200, '后台共享记事本页');
  const adminNav = await evJson(`([...document.querySelectorAll('.padmin-root aside a')].map((a) => a.textContent.trim()))`);
  const navItems = adminNav;
  assert('A-01b', '总后台侧边栏新增「共享记事本」「共享网站链接」两项', navItems.includes('共享记事本') && navItems.includes('共享网站链接') && navItems.length === 5, navItems);
  /* 首行默认待审核（新分享）；下拉已改为自绘控件，读可见文字 */
  const pendingRowStatus = await ev(`document.querySelector('[data-shared-review-select="${sharedGn.id}"] button .truncate')?.textContent.trim() ?? null`);
  /* 后台浮层靠遮罩关闭：点 body 不会收起，必须点遮罩，否则多个面板同时打开会让选项串台 */
  const closeCustom = async () => {
    await ev(`document.querySelector('[data-ptc-floating="mask"]')?.click()`);
    await sleep(250);
  };
  const customOptions = async (root) => {
    await closeCustom();
    await ev(`document.querySelector('${root} button')?.click()`);
    await sleep(400);
    const list = await evJson(`([...document.querySelectorAll('[data-ptc-floating="panel"] [role="option"]')].map((o) => o.textContent.trim()))`);
    await closeCustom();
    return list;
  };
  const customPick = async (root, labelText) => {
    await closeCustom();
    await ev(`document.querySelector('${root} button')?.click()`);
    await sleep(400);
    await ev(`(() => { const o = [...document.querySelectorAll('[data-ptc-floating="panel"] [role="option"]')].find((x) => x.textContent.trim() === ${JSON.stringify(labelText)}); if (o) o.click(); })()`);
    await sleep(400);
    await closeCustom();
  };
  const statusOptions = await customOptions('[data-admin-shared-status]');
  const sourceOptions = await customOptions('[data-admin-shared-source]');
  const reviewOptions = await customOptions(`[data-shared-review-select="${sharedGn.id}"]`);
  const hasSearch = await ev(`!!document.querySelector('[data-admin-shared-search]')`);
  const nativeSelects = await ev(`document.querySelectorAll('.padmin-root select').length`);
  const filterOptions = { statusOptions, sourceOptions, reviewOptions, hasSearch, nativeSelects, pendingRowStatus };
  assert(
    'A-02',
    '列表上方有搜索框、来源分类与审核状态筛选（全部自绘下拉，无原生 select；状态不含删除），行内状态默认待审核且只可选四种审核状态',
    filterOptions.hasSearch &&
      filterOptions.nativeSelects === 0 &&
      JSON.stringify(sourceOptions) === JSON.stringify(['全部来源', '用户分享', '平台分享']) &&
      JSON.stringify(statusOptions) === JSON.stringify(['全部状态', '待审核', '审核通过', '无效', '异议']) &&
      pendingRowStatus === '待审核' &&
      JSON.stringify(reviewOptions) === JSON.stringify(['待审核', '审核通过', '无效', '异议']),
    filterOptions,
  );
  /* 筛选交互：状态 / 来源 / 搜索 */
  await customPick('[data-admin-shared-status]', '审核通过');
  await sleep(250);
  const approvedFilterRows = await ev(`document.querySelectorAll('[data-admin-shared-row]').length`);
  await customPick('[data-admin-shared-status]', '全部状态');
  await customPick('[data-admin-shared-source]', '平台分享');
  await sleep(250);
  const platformFilterRows = await ev(`document.querySelectorAll('[data-admin-shared-row]').length`);
  await customPick('[data-admin-shared-source]', '用户分享');
  await sleep(250);
  const userFilterRows = await ev(`document.querySelectorAll('[data-admin-shared-row]').length`);
  await customPick('[data-admin-shared-source]', '全部来源');
  await setNativeValue('[data-admin-shared-search]', '验收项目记事本');
  await sleep(150);
  const searchRows = await ev(`document.querySelectorAll('[data-admin-shared-row]').length`);
  await setNativeValue('[data-admin-shared-search]', '不存在的关键词xyz');
  await sleep(150);
  const searchEmpty = await ev(`document.querySelector('[data-admin-shared-row]') === null && document.body.innerText.includes('没有匹配的共享记事本')`);
  await setNativeValue('[data-admin-shared-search]', '');
  await sleep(200);
  assert(
    'A-03a',
    '管理页筛选：状态/来源/搜索均按预期过滤（当前无审核通过/平台分享，对应结果为 0；搜索命中 1 条、无匹配时显示空态）',
    approvedFilterRows === 0 && platformFilterRows === 0 && userFilterRows === 2 && searchRows === 1 && searchEmpty,
    { approvedFilterRows, platformFilterRows, userFilterRows, searchRows, searchEmpty },
  );

  /* 审核通过（UI 状态下拉） */
  await customPick(`[data-shared-review-select="${sharedGn.id}"]`, '审核通过');
  await waitFor(async () => {
    const rows = await adminSharedNotebooks();
    return rows.find((row) => row.id === sharedGn.id)?.review_status === 'approved';
  }, 5000, 180, '共享记事本审核通过');
  const reviewed = (await adminSharedNotebooks()).find((row) => row.id === sharedGn.id);
  assert('A-03b', '审核通过：状态改为 approved，写入审核人与审核时间', reviewed.review_status === 'approved' && Boolean(reviewed.reviewed_by) && Boolean(reviewed.reviewed_at), { reviewed_by: reviewed.reviewed_by, reviewed_at: reviewed.reviewed_at });

  /* 新建平台分享（UI） */
  await click('[data-admin-shared-create]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"]')`), 5000, 100, '新建平台分享弹窗');
  await setNativeValue('[data-admin-shared-name]', '平台共享模板');
  const editorPos = await locate('[role="dialog"] .rt-content');
  await mouseClick(editorPos.x, editorPos.y);
  await cdp.send('Input.insertText', { text: '平台分享正文' });
  await sleep(250);
  await click('[data-admin-shared-submit]');
  const platformNb = await waitFor(async () => {
    const rows = await adminSharedNotebooks();
    return rows.find((row) => row.name === '平台共享模板') ?? null;
  }, 6000, 200, '平台共享记事本创建');
  assert(
    'A-04a',
    '新建平台分享记事本：来源分类=平台分享、状态直接审核通过、来源上下文=平台分享',
    platformNb.source_kind === 'platform' && platformNb.review_status === 'approved' && platformNb.source_scope === 'platform' && platformNb.source_context === '平台分享' && String(platformNb.content).includes('平台分享正文'),
    { code: platformNb.code, source: platformNb.source_kind, status: platformNb.review_status },
  );
  /* 编辑平台分享名称 */
  await waitFor(() => ev(`!document.querySelector('[role="dialog"]')`), 4000, 100, '弹窗关闭');
  await click(`[data-admin-shared-edit="${platformNb.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"]')`), 5000, 100, '编辑共享记事本弹窗');
  await setNativeValue('[data-admin-shared-name]', '平台共享模板-已编辑');
  await click('[data-admin-shared-submit]');
  const editedNb = await waitFor(async () => {
    const rows = await adminSharedNotebooks();
    const row = rows.find((item) => item.id === platformNb.id);
    return row?.name === '平台共享模板-已编辑' ? row : null;
  }, 6000, 200, '平台共享记事本编辑保存');
  assert('A-04b', '编辑共享记事本：总后台可修改平台分享名称并保存', editedNb.name === '平台共享模板-已编辑', { name: editedNb.name });

  await waitFor(() => ev(`!document.querySelector('[role="dialog"]')`), 4000, 100, '弹窗关闭');
  await sleep(320);
  await shot('共享-06-后台共享记事本.png');
  /* 批准项目记事本分享 + 后续状态流转（API，覆盖 异议/无效/删除 与墓碑同步） */
  await api(`/admin/shared-notebooks/${sharedPn.id}`, { method: 'PATCH', body: { review_status: 'approved' } });

  /* ================================================================ 总后台：共享网站链接 */
  await click('.padmin-root aside a', { text: '共享网站链接' });
  await waitFor(() => ev(`location.pathname === '/admin/shared-website-links' && document.querySelectorAll('[data-admin-shared-website-row]').length >= 1`), 12000, 180, '后台共享网站链接页');
  const sharedLinkRow = await ev(`document.querySelector('[data-shared-review-select="${sharedLink.id}"] button .truncate')?.textContent.trim() ?? null`);
  assert('A-05a', '共享网站链接管理页展示用户分享待审核快照（来源集合=验收集合）', sharedLinkRow === '待审核', { status: sharedLinkRow });
  await customPick(`[data-shared-review-select="${sharedLink.id}"]`, '审核通过');
  await waitFor(async () => (await adminSharedLinks()).find((row) => row.id === sharedLink.id)?.review_status === 'approved', 5000, 180, '共享网站链接审核通过');
  /* 平台新建 */
  await click('[data-admin-shared-website-create]');
  await waitFor(() => ev(`!!document.querySelector('[data-admin-shared-website-url]')`), 5000, 100, '新建平台分享网站链接弹窗');
  await setNativeValue('[data-admin-shared-website-name]', '平台推荐站点');
  await setNativeValue('[data-admin-shared-website-url]', 'https://platform.example.com/guide');
  const adminFormCredentialInputs = await ev(`document.querySelectorAll('[data-admin-shared-website-username], [data-admin-shared-website-password]').length`);
  const adminHeaderLabels = await evJson(`([...document.querySelectorAll('.padmin-root table thead th')].map((el) => el.textContent.trim()))`);
  const adminHasCredentialColumn = adminHeaderLabels.some((label) => label.includes('账号') || label.includes('密码'));
  await click('[data-admin-shared-website-submit]');
  const platformLink = await waitFor(async () => {
    const rows = await adminSharedLinks();
    return rows.find((row) => row.name === '平台推荐站点') ?? null;
  }, 6000, 200, '平台共享网站链接创建');
  assert(
    'A-04',
    '总后台共享网站链接页无「账号/密码」列、平台新建表单无账密输入框；新建平台分享只保存名称/网址/登录状态',
    adminFormCredentialInputs === 0 && !adminHasCredentialColumn &&
      platformLink.source_kind === 'platform' && platformLink.review_status === 'approved' &&
      platformLink.url === 'https://platform.example.com/guide' &&
      !('username' in platformLink) && !('password' in platformLink),
    { code: platformLink.code, source: platformLink.source_kind, status: platformLink.review_status, adminFormCredentialInputs, adminHeaderLabels },
  );
  assert(
    'A-05b',
    '新建平台分享网站链接：来源=平台分享、直接审核通过、网址保存',
    platformLink.source_kind === 'platform' && platformLink.review_status === 'approved' && platformLink.url === 'https://platform.example.com/guide',
    { code: platformLink.code, source: platformLink.source_kind, status: platformLink.review_status },
  );
  await sleep(300);
  await shot('共享-05-后台共享网站链接.png');

  /* ================================================================ 用户端：共享记事本弹窗 */
  await goto(`/projects`, `!!document.querySelector('[data-shared-notebooks-trigger]')`);
  await click('[data-shared-notebooks-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-popover]')`), 5000, 100, '共享记事本弹窗');
  const popRect = await evJson(`(() => { const p = document.querySelector('[data-shared-notebooks-popover]'); const r = p.getBoundingClientRect(); return { width: r.width, height: r.height, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, hasSyncBtn: !!p.querySelector('[data-shared-sync-button]') }; })()`);
  assert('N-01', '共享记事本弹窗宽度明显大于全局记事本（实际约 817–860px，全局为 560px），右上角有「同步云端数据」按钮', popRect.width >= 780 && popRect.width <= 870 && popRect.hasSyncBtn && popRect.left >= 0 && popRect.right <= popRect.vw, popRect);

  /* 手动同步：首轮新增 3 条已审核（GN、PN、平台模板） */
  await click('[data-shared-sync-button]');
  await waitFor(() => ev(`document.querySelectorAll('[data-shared-notebook-card]').length === 3`), 8000, 180, '手动同步后出现 3 条共享记事本');
  const firstSyncCards = await evJson(`(() => [...document.querySelectorAll('[data-shared-notebook-card]')].map((el) => ({ id: Number(el.getAttribute('data-shared-notebook-card')), text: el.innerText.slice(0, 120), source: el.querySelector('[data-shared-source]')?.getAttribute('data-shared-source'), hasActions: !!el.querySelector('[data-shared-notebook-view]') && !!el.querySelector('[data-shared-notebook-more]'), hasEdit: !!el.querySelector('[data-shared-notebook-action="edit"], [data-shared-notebook-action="delete"]') })))()`);
  const firstSyncText = await ev(`document.querySelector('[data-shared-notebooks-count]')?.textContent.trim()`);
  results.evidence.firstSyncCards = firstSyncCards;
  assert(
    'N-04c',
    '同步后展示 3 条审核通过的共享记事本；卡片与全局记事本同款——仅「标题 + 更多操作下拉」，无来源标签、无编辑/删除入口',
    firstSyncCards.length === 3 &&
      firstSyncCards.every((c) => !c.hasEdit && c.hasActions && !c.source) &&
      firstSyncText === '3',
    { cards: firstSyncCards.map((c) => ({ source: c.source, text: c.text })), count: firstSyncText },
  );
  await shot('共享-01-共享记事本弹窗.png');

  /* 查看只读弹窗 */
  await click(`[data-shared-notebook-view="${sharedGn.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebook-viewer]')`), 5000, 100, '共享记事本查看弹窗');
  const viewer = await evJson(`(() => {
    const dialog = document.querySelector('[data-shared-notebook-viewer]');
    if (!dialog) return null;
    const root = dialog.querySelector('[data-shared-notebook-readonly] .rt-view');
    return {
      hasEditor: !!dialog.querySelector('.rt-content[contenteditable="true"], .ProseMirror'),
      html: root?.innerHTML.slice(0, 300) || '',
      text: root?.textContent || '',
      hasInlineImage: (root?.innerHTML || '').includes('data:image/png;base64,'),
      hasApiLink: (root?.innerHTML || '').includes('/api/files/'),
      actionButtons: [...dialog.querySelectorAll('button')].map((b) => b.innerText.trim()).filter((t) => /编辑|删除/.test(t)),
    };
  })()`);
  results.evidence.viewer = viewer;
  assert(
    'N-04d',
    '查看共享记事本为只读弹窗：无富文本编辑器、图片已内联、无附件引用，界面无编辑/删除按钮',
    viewer && !viewer.hasEditor && viewer.text.includes('全局记事本正文') && viewer.hasInlineImage && !viewer.hasApiLink && viewer.actionButtons.length === 0,
    { ...viewer, html: undefined },
  );
  await pressKey('Escape');
  await waitFor(() => ev(`!document.querySelector('[data-shared-notebook-viewer]')`), 4000, 100, '查看弹窗关闭');
  await sleep(300);
  if (!(await ev(`!!document.querySelector('[data-shared-notebooks-popover]')`))) {
    await click('[data-shared-notebooks-trigger]');
    await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-popover]')`), 4000, 100, '共享记事本弹窗重开');
  }

  /* 保存到我的全局记事本 */
  const globalBefore = (await listGlobalNotebooks()).length;
  await click(`[data-shared-notebook-more="${sharedGn.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebook-action="save"]')`), 3000, 80, '保存到我的全局记事本菜单项');
  const saveLabel = await ev(`document.querySelector('[data-shared-notebook-action="save"]')?.textContent.trim()`);
  await click('[data-shared-notebook-action="save"]');
  const savedGlobal = await waitFor(async () => {
    const list = await listGlobalNotebooks();
    if (list.length !== globalBefore + 1) return null;
    return list.find((item) => item.name === '验收全局记事本' && item.id !== gn.id) ?? null;
  }, 7000, 200, '保存到全局记事本');
  assert(
    'N-05',
    '卡片菜单「保存到我的全局记事本」复制为新的全局记事本（含内联图快照，不引用源记事本）',
    saveLabel === '保存到我的全局记事本' && String(savedGlobal.content).includes('全局记事本正文') && String(savedGlobal.content).includes('data:image/png;base64,') && savedGlobal.project_id === null,
    { name: savedGlobal.name, newId: savedGlobal.id, contentLength: String(savedGlobal.content).length },
  );

  /* 关闭再打开弹窗，确保右键菜单层级（Radix）完全退出 */
  await pressKey('Escape');
  await sleep(260);
  if (await ev(`!!document.querySelector('[data-shared-notebooks-popover]')`)) {
    await pressKey('Escape');
    await sleep(200);
  }
  await click('[data-shared-notebooks-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-popover]')`), 5000, 100, '共享记事本弹窗重新打开');

  /* 增量同步：新增一条已审核 + 一条被改为「异议」→ 同步后新增 1、移除 1 */
  const nb2 = (await api('/notebooks/global', { method: 'POST', body: { name: '增量分享记事本' } })).data;
  const nb2Patch = await api(`/notebooks/${nb2.id}`, { method: 'PATCH', body: { content: '<p>增量内容</p>' } });
  const sharedNb2Res = await api('/shared-notebooks', { method: 'POST', body: { notebook_id: nb2.id } });
  const sharedNb2 = sharedNb2Res.data;
  const nb2Approve = await api(`/admin/shared-notebooks/${sharedNb2.id}`, { method: 'PATCH', body: { review_status: 'approved' } });
  const pnDispute = await api(`/admin/shared-notebooks/${sharedPn.id}`, { method: 'PATCH', body: { review_status: 'disputed' } });
  results.evidence.incSetup = { nb2: nb2?.id, patch: nb2Patch.status, share: sharedNb2Res.status, sharedId: sharedNb2?.id, approve: nb2Approve.status, dispute: pnDispute.status };
  if (!sharedNb2?.id || sharedNb2Res.status !== 200) throw new Error(`增量分享准备失败：${JSON.stringify(results.evidence.incSetup)}`);
  await click('[data-shared-sync-button]');
  try {
    await waitFor(async () => {
      const cards = await evJson(`([...document.querySelectorAll('[data-shared-notebook-card]')].map((el) => Number(el.getAttribute('data-shared-notebook-card'))))`);
      return cards.includes(sharedNb2.id) && !cards.includes(sharedPn.id);
    }, 8000, 200, '第二次增量同步：新增 1 移除 1');
  } catch (error) {
    results.evidence.incFail = {
      cards: await evJson(`([...document.querySelectorAll('[data-shared-notebook-card]')].map((el) => Number(el.getAttribute('data-shared-notebook-card'))))`),
      toast: await ev(`([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`),
      popoverOpen: await ev(`!!document.querySelector('[data-shared-notebooks-popover]')`),
      syncBtnDisabled: await ev(`document.querySelector('[data-shared-sync-button]')?.disabled`),
      syncBtnText: await ev(`document.querySelector('[data-shared-sync-button]')?.textContent.trim()`),
    };
    throw error;
  }
  const secondCards = await evJson(`([...document.querySelectorAll('[data-shared-notebook-card]')].map((el) => Number(el.getAttribute('data-shared-notebook-card'))))`);
  const secondToast = await ev(`([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`);
  assert(
    'N-06',
    '手动「同步云端数据」走增量：新增的审核通过项出现、改为「异议」的项被移除（新增 1 / 移除 1）',
    secondCards.includes(sharedNb2.id) && !secondCards.includes(sharedPn.id) && secondCards.length === 3 && /新增 1/.test(secondToast) && /移除 1/.test(secondToast),
    { cards: secondCards, toast: secondToast },
  );

  /* 后端增量契约（Node 侧）：since 游标只返回变化行（含墓碑） */
  const syncFull = await syncNotebooks();
  const cursor = syncFull.server_time;
  await sleep(25);
  const nb3 = (await api('/notebooks/global', { method: 'POST', body: { name: '游标测试记事本' } })).data;
  await api(`/notebooks/${nb3.id}`, { method: 'PATCH', body: { content: '<p>游标内容</p>' } });
  const sharedNb3 = (await api('/shared-notebooks', { method: 'POST', body: { notebook_id: nb3.id } })).data;
  const deltaPending = await syncNotebooks(cursor);
  await api(`/admin/shared-notebooks/${sharedNb3.id}`, { method: 'PATCH', body: { review_status: 'approved' } });
  const deltaApproved = await syncNotebooks(cursor);
  await api(`/admin/shared-notebooks/${sharedNb3.id}`, { method: 'PATCH', body: { review_status: 'deleted' } });
  const deltaDeleted = await syncNotebooks(cursor);
  await sleep(20);
  const noChange = await syncNotebooks(deltaDeleted.server_time);
  results.evidence.delta = {
    fullCount: syncFull.items.length,
    pendingStatus: deltaPending.items.find((i) => i.id === sharedNb3.id)?.review_status,
    approvedStatus: deltaApproved.items.find((i) => i.id === sharedNb3.id)?.review_status,
    deletedStatus: deltaDeleted.items.find((i) => i.id === sharedNb3.id)?.review_status,
    noChangeCount: noChange.items.length,
    leakedEmail: deltaApproved.items.some((item) => 'source_owner_email' in item),
  };
  assert(
    'S-01',
    '增量同步契约：since 后仅返回变化行（pending tombstone / approved / deleted 均可见），无变化时返回空；用户端响应不含分享者邮箱',
    deltaPending.items.some((i) => i.id === sharedNb3.id && i.review_status === 'pending') &&
      deltaApproved.items.some((i) => i.id === sharedNb3.id && i.review_status === 'approved') &&
      deltaDeleted.items.some((i) => i.id === sharedNb3.id && i.review_status === 'deleted') &&
      noChange.items.length === 0 && !results.evidence.delta.leakedEmail,
    results.evidence.delta,
  );
  await pressKey('Escape');
  await sleep(200);

  /* ================================================================ 用户端：共享网站链接弹窗 */
  await goto(`/websites`, `!!document.querySelector('[data-shared-links-trigger]')`);
  await click('[data-shared-links-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-links-popover]')`), 5000, 100, '共享网站链接弹窗');
  await click('[data-shared-links-sync-button]');
  await waitFor(() => ev(`document.querySelectorAll('[data-shared-link-row]').length === 2`), 8000, 200, '同步后出现 2 条共享网站链接');
  const sharedList = await evJson(`(() => {
    const pop = document.querySelector('[data-shared-links-popover]');
    const header = pop.querySelector('[data-shared-links-header]');
    const row = pop.querySelector('[data-shared-link-row]');
    const cs = row ? getComputedStyle(row) : null;
    const hs = header ? getComputedStyle(header) : null;
    return {
      headerLabels: header ? [...header.children].map((el) => el.textContent.trim()) : [],
      rowGrid: cs?.gridTemplateColumns,
      headerGrid: hs?.gridTemplateColumns,
      rows: [...pop.querySelectorAll('[data-shared-link-row]')].map((el) => el.innerText),
      sources: [...pop.querySelectorAll('[data-shared-link-source]')].map((el) => el.getAttribute('data-shared-link-source')),
      editOrDeleteButtons: pop.querySelectorAll('[data-shared-link-action="edit"], [data-shared-link-action="delete"], [data-link-action="edit"], [data-link-action="delete"]').length,
      leakedCredential: ['secret-pw', 'platform-pw', 'tester', '••••••••'].some((token) => (pop.innerText || '').includes(token)),
      syncBtn: !!pop.querySelector('[data-shared-links-sync-button]'),
    };
  })()`);
  results.evidence.sharedList = { ...sharedList, rows: sharedList.rows.map((t) => t.slice(0, 120)) };
  assert(
    'A-03',
    '共享网站链接弹窗列头为 #/登录状态/名称/网站链接/操作（无账号密码列）；只读无编辑删除、不泄露凭据；右上角有同步按钮',
    JSON.stringify(sharedList.headerLabels) === JSON.stringify(['#', '登录状态', '名称', '网站链接', '操作']) &&
      sharedList.rowGrid === sharedList.headerGrid &&
      sharedList.rows.length === 2 && sharedList.rows.some((t) => t.includes('验收站点')) && sharedList.rows.some((t) => t.includes('平台推荐站点')) &&
      sharedList.sources.includes('user') && sharedList.sources.includes('platform') &&
      sharedList.editOrDeleteButtons === 0 && !sharedList.leakedCredential && sharedList.syncBtn,
    results.evidence.sharedList,
  );
  await shot('共享-03-共享网站链接弹窗.png');

  /* 保存到我的常用网站链接 */
  await click(`[data-shared-link-more="${sharedLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-link-action="save"]')`), 3000, 80, '保存到常用网站链接菜单项');
  const saveLinkLabel = await ev(`document.querySelector('[data-shared-link-action="save"]')?.textContent.trim()`);
  await click('[data-shared-link-action="save"]');
  const commonSaved = await waitFor(async () => {
    const list = (await api('/common-website-links')).data ?? [];
    return list.find((item) => item.name === '验收站点') ?? null;
  }, 7000, 200, '保存到常用网站链接');
  assert(
    'A-05',
    '「保存到我的常用网站链接」复制链接（URL/名称；账号密码为空；collection_id=null；登录态重置为未登录；独立 WL 编号）',
    saveLinkLabel === '保存到我的常用网站链接' &&
      commonSaved.url === 'https://example.com/tools' && commonSaved.username === null && commonSaved.password === null &&
      commonSaved.collection_id === null && commonSaved.login_status === 'not_logged_in' && /^WL-\d{4}$/.test(commonSaved.code),
    { id: commonSaved.id, code: commonSaved.code, collection: commonSaved.collection_id, status: commonSaved.login_status, username: commonSaved.username, password: commonSaved.password },
  );
  await pressKey('Escape');
  await sleep(260);
  if (await ev(`!!document.querySelector('[data-shared-links-popover]')`)) {
    await click('[data-shared-links-trigger]');
    await waitFor(() => ev(`!document.querySelector('[data-shared-links-popover]')`), 4000, 100, '共享网站链接弹窗关闭');
  }
  await sleep(4200);

  /* ================================================================ 常用网站链接弹窗 */
  await click('[data-common-links-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-common-links-popover]')`), 5000, 100, '常用网站链接弹窗');
  await waitFor(() => ev(`!!document.querySelector('[data-common-links-popover] [data-website-link-row="${commonSaved.id}"]')`), 5000, 120, '常用链接行出现');
  const commonPanel = await evJson(`(() => {
    const pop = document.querySelector('[data-common-links-popover]');
    const header = pop.querySelector('[data-website-table-header]');
    const row = pop.querySelector('[data-website-link-row="${commonSaved.id}"]');
    return {
      headerLabels: header ? [...header.children].map((el) => el.textContent.trim()) : [],
      rowText: row?.innerText.slice(0, 140),
      hasMore: !!row?.querySelector('[data-more-actions]'),
      hasOpen: !!row?.querySelector('[data-open-website]'),
      hasAdd: !!pop.querySelector('[data-action="add-common-website-link"]'),
    };
  })()`);
  results.evidence.commonPanel = commonPanel;
  assert(
    'L-05',
    '常用网站链接弹窗复用集合页网站链接表：同列头、出现保存进来的链接、可新增/编辑/打开/更多',
    JSON.stringify(commonPanel.headerLabels) === JSON.stringify(['#', '登录状态', '名称', '网站链接', '账号密码', '操作']) &&
      commonPanel.rowText.includes('验收站点') && !commonPanel.rowText.includes('secret-pw') &&
      commonPanel.hasMore && commonPanel.hasOpen && commonPanel.hasAdd,
    commonPanel,
  );
  const commonHeaderChrome = await evJson(`(() => {
    const header = document.querySelector('[data-common-links-popover] [data-common-links-header]');
    if (!header) return null;
    const cs = getComputedStyle(header);
    return { borderBottomWidth: cs.borderBottomWidth, borderBottomStyle: cs.borderBottomStyle };
  })()`);
  results.evidence.commonHeaderChrome = commonHeaderChrome;
  assert(
    'U-04',
    '常用网站链接弹窗头部与列表之间不再有分割线（border-bottom 为 0）',
    Boolean(commonHeaderChrome) && commonHeaderChrome.borderBottomWidth === '0px',
    commonHeaderChrome,
  );
  await sleep(400);
  await shot('共享-04-常用网站链接弹窗.png');

  /* 常用链接编辑：双击名称单元格 → 自动保存 → API 读回 */
  await dblclick(`[data-common-links-popover] [data-cell="${commonSaved.id}-name"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-website-cell-editor]')`), 5000, 100, '常用链接名称编辑弹窗');
  await setNativeValue('[data-website-cell-editor] input', '我的常用站');
  await click('[data-website-cell-editor] button[aria-label="关闭"]');
  await waitFor(() => ev(`!document.querySelector('[data-website-cell-editor]')`), 5000, 100, '名称编辑弹窗关闭');
  const commonEdited = await waitFor(async () => {
    const list = (await api('/common-website-links')).data ?? [];
    return list.find((item) => item.id === commonSaved.id && item.name === '我的常用站') ?? null;
  }, 6000, 200, '常用链接名称保存');
  assert('L-05b', '常用网站链接可在弹窗内直接编辑（双击名称 → 自动保存 → API 读回）', commonEdited?.name === '我的常用站', { name: commonEdited?.name });

  /* 常用链接新增 */
  const commonBefore = ((await api('/common-website-links')).data ?? []).length;
  await click('[data-action="add-common-website-link"]');
  await waitFor(async () => ((await api('/common-website-links')).data ?? []).length === commonBefore + 1, 6000, 200, '新增常用网站链接');
  const commonAfterAdd = (await api('/common-website-links')).data ?? [];
  results.evidence.commonAdd = { before: commonBefore, after: commonAfterAdd.length, newCode: commonAfterAdd[0]?.code };
  assert('L-05c', '常用网站链接弹窗可新增（独立编号、不写入任何集合）', commonAfterAdd.length === commonBefore + 1 && commonAfterAdd.every((item) => item.collection_id === null), results.evidence.commonAdd);
  await pressKey('Escape');
  await sleep(250);

  /* 集合看板计数不受常用链接影响 */
  const collectionsAfter = (await api('/website-collections')).data ?? [];
  const collectionCount = collectionsAfter.find((item) => item.id === col.id)?.links?.[0]?.count;
  assert('L-07', '常用网站链接不计入网站集合看板的链接数量（集合仍为原计数）', collectionsAfter.length === 1 && collectionCount === 1, { collections: collectionsAfter.length, collectionCount });

  /* 权限：普通用户可直接保存/同步但不能审核；管理员审计包含共享审核动作 */
  const audit = (await api('/admin/audit')).data ?? [];
  const auditActions = [...new Set(audit.map((item) => item.action))];
  assert(
    'A-05c',
    '管理员审计记录包含共享内容分享/审核/平台新建动作',
    ['shared_notebook.share', 'shared_notebook.review', 'shared_notebook.create_platform', 'shared_website_link.share', 'shared_website_link.review', 'shared_website_link.create_platform'].every((action) => auditActions.includes(action)),
    auditActions,
  );
  const memberSync = await api('/shared-notebooks/sync', { token: member.token });
  const memberSave = await api(`/shared-notebooks/${sharedGn.id}/save`, { method: 'POST', token: member.token, body: {} });
  assert('N-04e', '其他登录用户可读取已审核通过池并保存到自己的全局记事本（独立副本）', memberSync.status === 200 && memberSave.status === 200 && memberSave.data.owner_id === member.account.id && memberSave.data.project_id === null, { syncStatus: memberSync.status, saveStatus: memberSave.status, owner: memberSave.data?.owner_id });

  /* 导出/导入包含共享表 & 缓存隔离 */
  const exported = (await api('/export')).data ?? {};
  results.evidence.exportCounts = { sharedNotebooks: Array.isArray(exported.shared_notebooks) ? exported.shared_notebooks.length : null, sharedLinks: Array.isArray(exported.shared_website_links) ? exported.shared_website_links.length : null };
  assert('S-03', '整库导出快照包含 shared_notebooks 与 shared_website_links 两张共享表', Array.isArray(exported.shared_notebooks) && exported.shared_notebooks.length >= 3 && Array.isArray(exported.shared_website_links) && exported.shared_website_links.length >= 2, results.evidence.exportCounts);
  const exportedSharedWithCreds = (exported.shared_website_links ?? []).filter((row) => 'username' in row || 'password' in row || JSON.stringify(row).includes('secret-pw'));
  assert('A-06', '导出快照中的 shared_website_links 每行都不含 username/password 字段与凭据明文', exportedSharedWithCreds.length === 0 && (exported.shared_website_links ?? []).length >= 2, { rows: (exported.shared_website_links ?? []).length, withCreds: exportedSharedWithCreds.length });

  const pageErrors = await ev(`window.__errs || []`);
  assert('R-05', '全程无页面运行期错误与未处理 Promise 拒绝', pageErrors.length === 0, { pageErrors });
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
