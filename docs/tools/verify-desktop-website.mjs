/**
 * 资源 › 网站链接 —— 桌面客户端内嵌浏览 / 自动登录 / 登录态持久化 验收（真实 Electron 进程）。
 *
 * 用本地测试站点（登录表单 → Cookie 会话）验证：
 *   E-01 打开网站菜单在桌面端两项可用；点击「直接打开」出现全屏内嵌浏览弹窗（非 iframe）
 *   E-02 原生 WebContentsView 尺寸与弹窗视口对齐（通过 guest 目标 innerWidth/innerHeight 断言）
 *   E-03 保存的账号密码在同源登录页自动填写并提交 → 登录成功「已自动登录」，主页面文本不泄露密码
 *   E-04 登录状态自动回写为「登录态正常」；关闭弹窗重开不重复提交登录表单（持久化会话 Cookie）
 *   E-05 跨源跳转的登录页绝不注入凭据（无 POST），原「登录态正常」自动回写「登录态失效」
 *   E-06 重启桌面客户端后首次打开即处于已登录状态（persist:website-links 分区持久化）
 *   E-07 在默认浏览器打开（PD_OPEN_EXTERNAL_DRY_RUN=1 只校验不弹窗）
 *
 * 用法：node docs/tools/verify-desktop-website.mjs
 * 结果：docs/验收/验收结果-2026-12-18-桌面网站链接.json
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageApp } from '../../desktop/scripts/stage.mjs';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-18-桌面网站链接.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9391);
const SITE_PORT = Number(process.env.PD_VERIFY_SITE_PORT || 42895);
const TMP = mkdtempSync(join(tmpdir(), 'pd-desktop-website-'));
const HOME = join(TMP, 'home');
const USER_DATA = join(TMP, 'userdata');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const PASSWORD = 'secret-pass!';
const USERNAME = 'demo@example.com';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = { startedAt: new Date().toISOString(), environment: { debugPort: DEBUG_PORT, sitePort: SITE_PORT, home: HOME }, assertions: [], evidence: {}, fatal: null };
const assert = (id, name, pass, detail) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};
async function waitFor(fn, timeout = 12000, interval = 150, label = 'condition') {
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

/* ------------------------------------------------------------------ 本地测试站点 */

const siteLog = [];
function sendHtml(res, html, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}
function loginPage(message = '', action = '/login') {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Test Site Login</title></head><body>
    <main style="margin:80px auto;width:320px;font-family:sans-serif">
      <h1>Test Site</h1>
      ${message ? `<p id="error" style="color:#b92d28">${message}</p>` : ''}
      <form method="POST" action="${action}">
        <label>Username <input name="username" type="text" autocomplete="off" /></label><br/>
        <label>Password <input name="password" type="password" autocomplete="off" /></label><br/>
        <button type="submit">Sign in</button>
      </form>
    </main></body></html>`;
}
const site = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    siteLog.push({ method: req.method, path: url.pathname, host: req.headers.host, cookie: req.headers.cookie || '', body });
    const cookies = Object.fromEntries(
      String(req.headers.cookie || '')
        .split(';')
        .map((part) => part.trim().split('='))
        .filter((pair) => pair.length === 2),
    );
    if (url.pathname === '/login' && req.method === 'GET') {
      // 持久化会话存在时，登录页直接跳转到已登录首页（与真实站点行为一致）
      if (cookies.sid === 'ok') {
        res.writeHead(302, { Location: '/dashboard' });
        res.end();
        return;
      }
      return sendHtml(res, loginPage(''));
    }
    if (url.pathname === '/login' && req.method === 'POST') {
      const params = new URLSearchParams(body);
      if (params.get('username') === USERNAME && params.get('password') === PASSWORD) {
        res.writeHead(302, { Location: '/dashboard', 'Set-Cookie': 'sid=ok; Path=/; Max-Age=86400; HttpOnly' });
        res.end();
        return;
      }
      return sendHtml(res, loginPage('Invalid credentials'));
    }
    if (url.pathname === '/dashboard') {
      if (cookies.sid === 'ok') {
        return sendHtml(res, '<!doctype html><html><head><meta charset="utf-8"><title>Dashboard</title></head><body><h1>Welcome demo@example.com</h1><p>Signed in session</p></body></html>');
      }
      res.writeHead(302, { Location: '/login' });
      res.end();
      return;
    }
    if (url.pathname === '/redirect-cross') {
      res.writeHead(302, { Location: `http://localhost:${SITE_PORT}/login-cross` });
      res.end();
      return;
    }
    if (url.pathname === '/login-cross') {
      if (req.method === 'POST') return sendHtml(res, '<h1>Cross-origin credentials received</h1>');
      return sendHtml(res, loginPage('', '/login-cross'));
    }
    res.writeHead(404);
    res.end('not found');
  });
});

const siteSockets = new Set();
site.on('connection', (socket) => {
  siteSockets.add(socket);
  socket.on('close', () => siteSockets.delete(socket));
});
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch {
    /* 已退出 */
  }
}

/* ------------------------------------------------------------------ CDP */

function openCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;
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
    ready: new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', reject);
    }),
    close: () => ws.close(),
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      }),
  };
}
async function evIn(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(`EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 140)}`);
  }
  return result.result.value;
}
async function evJsonIn(cdp, expression) {
  const raw = await evIn(cdp, `Promise.resolve(${expression}).then((value) => JSON.stringify(value))`);
  return raw === undefined ? undefined : JSON.parse(raw);
}
async function listTargets() {
  try {
    return await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(1500) })).json();
  } catch {
    return [];
  }
}

let appProcess = null;
let cdp = null;
let launchExe = null;
let launchArgs = [];
let runtime = null;

async function launchApp() {
  const env = {
    ...process.env,
    PD_HOME: HOME,
    PD_USER_DATA: USER_DATA,
    PD_DEBUG_PORT: String(DEBUG_PORT),
    PD_OPEN_EXTERNAL_DRY_RUN: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let output = '';
  appProcess = spawn(launchExe, launchArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  appProcess.stdout.on('data', (chunk) => { output += chunk; });
  appProcess.stderr.on('data', (chunk) => { output += chunk; });
  let exited = false;
  appProcess.on('exit', () => { exited = true; });
  const target = await waitFor(async () => {
    if (exited) throw new Error(`客户端提前退出：${output.slice(-500)}`);
    const list = await listTargets();
    return list.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1')) || null;
  }, 45000, 300, '桌面窗口与调试端口');
  cdp = openCdp(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return output;
}
async function stopApp() {
  try {
    await evIn(cdp, `window.promptdeskNative?.quit?.()`);
  } catch {
    /* 页面可能已销毁 */
  }
  await waitFor(() => !appProcess || appProcess.exitCode !== null || killed, 8000, 150, '应用退出').catch(() => undefined);
  try {
    cdp?.close();
  } catch {}
  if (appProcess && appProcess.exitCode === null) killTree(appProcess.pid);
  await sleep(500);
}
let killed = false;

async function loginIfNeeded() {
  await waitFor(() => evIn(cdp, `document.readyState === 'complete' && (!!document.querySelector('[data-login-gate]') || !!document.querySelector('[data-app-shell]'))`).catch(() => false), 20000, 200, '登录门槛或工作台');
  if (await evIn(cdp, `!!document.querySelector('[data-login-gate]')`)) {
    await evIn(cdp, `(() => { const el = document.querySelector('[data-login-email]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'owner@example.com'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(120);
    await evIn(cdp, `document.querySelector('[data-login-send-code]').click()`);
    await waitFor(() => evIn(cdp, `document.querySelector('[data-login-code]')?.value?.length === 6`), 8000, 120, '验证码回显');
    await evIn(cdp, `document.querySelector('[data-login-submit]').click()`);
    await waitFor(() => evIn(cdp, `!document.querySelector('[data-login-gate]') && !!document.querySelector('[data-app-shell]')`), 15000, 200, '登录后进入工作台');
  }
  await sleep(400);
}

async function api(path, options = {}) {
  const { method = 'GET', body, token } = options;
  const res = await fetch(`${runtime.origin}/api${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { 'x-pd-key': runtime.key, 'x-pd-account': token } : { 'x-pd-key': runtime.key }),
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

async function clickSelector(selector, options = {}) {
  const { text = null, sleepMs = 120 } = options;
  const pos = await waitFor(() => evJsonIn(cdp, `(() => {
    let els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    ${text ? `els = els.filter((el) => (el.textContent || '').includes(${JSON.stringify(text)}));` : ''}
    const el = els[0];
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`), 8000, 120, `元素 ${selector}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(sleepMs);
}

async function waitBrowserStatus(states, timeout = 20000, label = '内嵌浏览状态') {
  let last = '';
  try {
    return await waitFor(async () => {
      const info = await evJsonIn(cdp, `(() => {
        const el = document.querySelector('[data-website-browser]');
        if (!el) return { modal: false, state: '' };
        const status = el.querySelector('[data-website-browser-status]');
        return { modal: true, state: status?.getAttribute('data-website-browser-status') || '', text: status?.textContent?.trim() || '' };
      })()`);
      last = info ? `${info.state}${info.modal ? '' : '(no modal)'}` : 'unknown';
      return info && states.includes(info.state) ? info.state : null;
    }, timeout, 180, label);
  } catch (error) {
    throw new Error(`${error.message}; lastState=${last}; siteLog=${JSON.stringify(siteLog.slice(-8).map((r) => `${r.method} ${r.path}`))}`);
  }
}

async function openDirect(linkId) {
  await clickSelector(`[data-open-website="${linkId}"]`, { sleepMs: 220 });
  await waitFor(() => evIn(cdp, `!!document.querySelector('[data-open-direct]')`), 5000, 100, '打开网站菜单');
  await clickSelector('[data-open-direct]', { sleepMs: 260 });
  await waitFor(() => evIn(cdp, `!!document.querySelector('[data-website-browser] [data-website-viewport]')`), 6000, 120, '内嵌浏览弹窗');
}

async function closeBrowser() {
  const open = await evIn(cdp, `!!document.querySelector('[data-website-browser]')`);
  if (!open) return;
  await clickSelector('[data-browser-action="close"]', { sleepMs: 260 });
  await waitFor(() => evIn(cdp, `!document.querySelector('[data-website-browser]')`), 5000, 120, '内嵌浏览弹窗关闭');
  await sleep(260);
}

async function navigateToCollection(collectionId) {
  await clickSelector('a[href="/websites"]', { sleepMs: 300 });
  await waitFor(() => evIn(cdp, `location.pathname === '/websites' && !!document.querySelector('[data-website-card][data-collection-id="${collectionId}"]')`), 10000, 150, '我的网站链接卡片');
  await clickSelector(`[data-website-card][data-collection-id="${collectionId}"]`, { sleepMs: 400 });
  await waitFor(() => evIn(cdp, `location.pathname === '/websites/${collectionId}' && document.querySelectorAll('[data-website-link-row]').length >= 2`), 10000, 150, '集合详情表格');
  await sleep(350);
}

/* ------------------------------------------------------------------ 主流程 */

try {
  mkdirSync(join(HOME, 'data'), { recursive: true });
  copyFileSync(SEED_FILE, join(HOME, 'data', 'db.json'));
  await new Promise((resolve) => site.listen(SITE_PORT, '127.0.0.1', resolve));

  const { stageDir } = stageApp();
  launchExe = ensureElectron();
  launchArgs = [stageDir];

  /* ================================================================ 第一次启动 */
  await launchApp();
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  });
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await loginIfNeeded();

  runtime = JSON.parse(readFileSync(join(HOME, 'runtime.json'), 'utf8'));
  const token = await evIn(cdp, `localStorage.getItem('promptdesk-account-token') || ''`);
  results.evidence.accountTokenPresent = Boolean(token);
  if (!token) throw new Error('未取得本机账号 token');

  const collection = (await api('/website-collections', {
    method: 'POST',
    token,
    body: { name: 'Desktop Sites', description: 'Embedded browser verification' },
  })).body;
  const linkLogin = (await api(`/website-collections/${collection.id}/links`, {
    method: 'POST',
    token,
    body: { sort_order: 1 },
  })).body;
  const linkCross = (await api(`/website-collections/${collection.id}/links`, {
    method: 'POST',
    token,
    body: { sort_order: 2 },
  })).body;
  const patchLogin = await api(`/website-links/${linkLogin.id}`, {
    method: 'PATCH',
    token,
    body: {
      name: 'Demo Login',
      url: `http://127.0.0.1:${SITE_PORT}/login`,
      username: USERNAME,
      password: PASSWORD,
      login_status: 'not_logged_in',
    },
  });
  const patchCross = await api(`/website-links/${linkCross.id}`, {
    method: 'PATCH',
    token,
    body: {
      name: 'Cross Origin',
      url: `http://127.0.0.1:${SITE_PORT}/redirect-cross`,
      username: USERNAME,
      password: PASSWORD,
      login_status: 'active',
    },
  });
  if (patchLogin.status !== 200 || patchCross.status !== 200) throw new Error('准备验收链接数据失败');

  await navigateToCollection(collection.id);

  /* E-01 桌面菜单两项可用 */
  await clickSelector(`[data-open-website="${linkLogin.id}"]`, { sleepMs: 240 });
  await waitFor(() => evIn(cdp, `!!document.querySelector('[data-open-direct]')`), 5000, 100, '打开网站菜单');
  const desktopMenu = await evJsonIn(cdp, `(() => {
    const direct = document.querySelector('[data-open-direct]');
    const external = document.querySelector('[data-open-external]');
    return {
      items: [...document.querySelectorAll('[data-open-website-menu] [role="menuitem"]')].map((i) => i.textContent.trim()),
      directDisabled: direct?.getAttribute('aria-disabled') === 'true' || direct?.hasAttribute('data-disabled'),
      directText: direct?.textContent?.trim() || '',
      externalText: external?.textContent?.trim() || '',
      bridge: typeof window.promptdeskDesktop?.website?.open,
    };
  })()`);
  await evIn(cdp, `(() => {
    window.__browserStates = [];
    const record = () => {
      const s = document.querySelector('[data-website-browser-status]')?.getAttribute('data-website-browser-status');
      if (s && window.__browserStates[window.__browserStates.length - 1] !== s) window.__browserStates.push(s);
    };
    window.__browserObs?.disconnect?.();
    const obs = new MutationObserver(record);
    obs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-website-browser-status'] });
    window.__browserObs = obs;
    return true;
  })()`);
  await clickSelector('[data-open-direct]', { sleepMs: 260 });
  await waitFor(() => evIn(cdp, `!!document.querySelector('[data-website-browser]')`), 6000, 120, '全屏内嵌浏览弹窗');
  const modalInfo = await evJsonIn(cdp, `(() => {
    const modal = document.querySelector('[data-website-browser]');
    const rect = modal.getBoundingClientRect();
    const hasIframe = modal.querySelectorAll('iframe').length;
    const viewport = modal.querySelector('[data-website-viewport]').getBoundingClientRect();
    return {
      fullscreen: Math.round(rect.width) === innerWidth && Math.round(rect.height) === innerHeight && rect.left === 0 && rect.top === 0,
      hasIframe,
      viewport: { x: viewport.left, y: viewport.top, width: viewport.width, height: viewport.height },
      bodyText: document.body.innerText,
    };
  })()`);
  assert('E-01', '桌面端「打开网站」菜单两项均可用；点击直接打开出现全屏内嵌浏览弹窗且无 iframe', (
    desktopMenu.items.length === 2 && !desktopMenu.directDisabled && desktopMenu.directText === '直接打开' &&
    desktopMenu.externalText === '在默认浏览器中打开' && desktopMenu.bridge === 'function' &&
    modalInfo.fullscreen && modalInfo.hasIframe === 0 && modalInfo.viewport.width > 400 && modalInfo.viewport.height > 400
  ), { desktopMenu, modalInfo: { fullscreen: modalInfo.fullscreen, hasIframe: modalInfo.hasIframe, viewport: modalInfo.viewport } });

  /* E-02 / E-03 自动登录 + 状态事件 + 视图尺寸 */
  const finalLoginState = await waitBrowserStatus(['logged-in', 'autologin-failed', 'error'], 20000, '自动登录结果');
  const observedStates = await evJsonIn(cdp, `window.__browserStates || []`);
  const loginRequests = siteLog.filter((r) => r.method === 'POST' && r.path === '/login');
  const dashboardWithCookie = siteLog.filter((r) => r.path === '/dashboard' && /(?:^|;\s*)sid=ok/.test(r.cookie));
  const autologinStatus = (await api(`/website-collections/${collection.id}/links`, { token })).body.find((l) => l.id === linkLogin.id)?.login_status;
  const mainText = await evJsonIn(cdp, `({ text: document.body.innerText, statusText: document.querySelector('[data-website-browser-status]')?.textContent?.trim() || '' })`);
  assert('E-02', '同源登录页自动填写并提交：POST /login 携带账号密码，跳转 /dashboard 带会话 Cookie，状态「已自动登录」', (
    finalLoginState === 'logged-in' && loginRequests.length === 1 &&
    decodeURIComponent(loginRequests[0].body).includes(`username=${USERNAME}`) &&
    decodeURIComponent(loginRequests[0].body).includes(`password=${PASSWORD}`) &&
    dashboardWithCookie.length >= 1 && mainText.statusText === '已自动登录' &&
    observedStates.includes('logging-in') && observedStates.includes('logged-in')
  ), { finalLoginState, observedStates, loginPosts: loginRequests.length, dashboardHits: dashboardWithCookie.length, statusText: mainText.statusText });

  // guest 视图尺寸与占位区域对齐
  const guestTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((item) => /\/dashboard/.test(item.url) && !item.url.startsWith(`http://127.0.0.1:${new URL(runtime.origin).port}`)) || null;
  }, 8000, 200, 'guest 目标');
  const guestCdp = openCdp(guestTarget.webSocketDebuggerUrl);
  await guestCdp.ready;
  /* 视图 attach 到窗口后 guest 才拿得到屏幕坐标；先等它非 0，避免把时序毛刺误判成未对齐 */
  await waitFor(() => evJsonIn(guestCdp, `window.screenX`).then((v) => v > 0), 5000, 120, 'guest 视图获得屏幕坐标');
  const guestInfo = await evJsonIn(guestCdp, `({ href: location.href, width: innerWidth, height: innerHeight, screenX, screenY, text: document.body.innerText, ua: navigator.userAgent })`);
  const mainPos = await evJsonIn(cdp, `({ screenX: window.screenX, screenY: window.screenY })`);
  guestCdp.close();
  assert('E-03', '原生视图与占位区域对齐：guest 视口宽高 = 弹窗视口，页面显示 Welcome，UA 去 Electron 标识', (
    Math.abs(guestInfo.width - modalInfo.viewport.width) <= 2 &&
    Math.abs(guestInfo.height - modalInfo.viewport.height) <= 2 &&
    Math.abs(guestInfo.screenX - mainPos.screenX - modalInfo.viewport.x) <= 4 &&
    guestInfo.text.includes('Welcome demo@example.com') && !/Electron/i.test(guestInfo.ua)
  ), { guest: { width: guestInfo.width, height: guestInfo.height, screenX: guestInfo.screenX, href: guestInfo.href, ua: guestInfo.ua }, viewport: modalInfo.viewport, mainPos });
  assert('E-04', '主页面不泄露密码；自动登录成功回写登录状态为「登录态正常」', (
    !mainText.text.includes(PASSWORD) && autologinStatus === 'active'
  ), { passwordLeaked: mainText.text.includes(PASSWORD), loginStatus: autologinStatus });

  /* E-05 关闭重开：持久化会话，不再提交登录表单 */
  await closeBrowser();
  const rowsAfterClose = await evJsonIn(cdp, `({ modal: !!document.querySelector('[data-website-browser]'), statusBadge: document.querySelector('[data-cell="${linkLogin.id}-login_status"] [data-status-badge]')?.getAttribute('data-status-badge') })`);
  siteLog.length = 0;
  await openDirect(linkLogin.id);
  const reopenState = await waitBrowserStatus(['ready', 'logged-in', 'login-required', 'autologin-failed', 'error'], 15000, '重开状态');
  await waitFor(() => siteLog.some((r) => r.path === '/dashboard'), 8000, 150, '重开后访问 dashboard');
  const reopenPosts = siteLog.filter((r) => r.method === 'POST');
  const reopenDash = siteLog.filter((r) => r.path === '/dashboard' && /(?:^|;\s*)sid=ok/.test(r.cookie));
  assert('E-05', '关闭弹窗后重开：直接以持久化 Cookie 进入已登录页面，无任何登录 POST；登录状态保持正常', (
    rowsAfterClose.modal === false && rowsAfterClose.statusBadge === 'active' &&
    reopenState === 'ready' && reopenPosts.length === 0 && reopenDash.length >= 1
  ), { rowsAfterClose, reopenState, posts: reopenPosts.length, dashboardWithCookie: reopenDash.length });
  await closeBrowser();

  /* E-06 在默认浏览器打开（dry-run） */
  const dryRun = await evJsonIn(cdp, `window.promptdeskDesktop.website.openExternal('https://example.com/')`);
  results.evidence.openExternalDryRun = dryRun;
  await clickSelector(`[data-open-website="${linkLogin.id}"]`, { sleepMs: 240 });
  await waitFor(() => evIn(cdp, `!!document.querySelector('[data-open-external]')`), 5000, 100, '打开网站菜单（外链）');
  await clickSelector('[data-open-external]', { sleepMs: 300 });
  const menuAfterExternal = await evIn(cdp, `!!document.querySelector('[data-open-external]')`);
  assert('E-06', '在默认浏览器中打开：dry-run 仅校验并返回 URL；UI 点击菜单项后无异常', (
    dryRun?.opened === true && dryRun?.dryRun === true && dryRun?.url === 'https://example.com/' && menuAfterExternal === false
  ), { dryRun, menuAfterExternal });

  /* E-07 跨源登录页绝不注入凭据 + 登录态自动失效 */
  siteLog.length = 0;
  await openDirect(linkCross.id);
  const crossState = await waitBrowserStatus(['login-required', 'logged-in', 'autologin-failed', 'error'], 15000, '跨源登录状态');
  await waitFor(() => siteLog.some((r) => r.path === '/login-cross'), 8000, 150, '跨源登录页加载');
  await sleep(1200);
  const crossPosts = siteLog.filter((r) => r.method === 'POST');
  const crossGets = siteLog.filter((r) => r.path === '/login-cross' && r.method === 'GET');
  const crossStatus = (await api(`/website-collections/${collection.id}/links`, { token })).body.find((l) => l.id === linkCross.id)?.login_status;
  const crossMainText = await evIn(cdp, `document.body.innerText`);
  assert('E-07', '跨源跳转的登录页不注入凭据（无 POST）；原登录态正常自动回写为登录态失效', (
    crossState === 'login-required' && crossGets.length >= 1 && crossPosts.length === 0 && crossStatus === 'expired' &&
    !crossMainText.includes(PASSWORD)
  ), { crossState, crossGets: crossGets.length, crossPosts: crossPosts.length, crossStatus });
  await closeBrowser();

  /* E-08 重启客户端后登录态持久化 */
  await stopApp();
  killed = true;
  await launchApp();
  killed = false;
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  });
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(500);
  await loginIfNeeded();
  runtime = JSON.parse(readFileSync(join(HOME, 'runtime.json'), 'utf8'));
  const token2 = await evIn(cdp, `localStorage.getItem('promptdesk-account-token') || ''`);
  if (!token2) throw new Error('重启后未恢复账号会话');
  await navigateToCollection(collection.id);
  siteLog.length = 0;
  await openDirect(linkLogin.id);
  const restartState = await waitBrowserStatus(['ready', 'logged-in', 'login-required', 'autologin-failed', 'error'], 15000, '重启后打开状态');
  await waitFor(() => siteLog.some((r) => r.path === '/dashboard'), 9000, 150, '重启后访问 dashboard');
  const restartPosts = siteLog.filter((r) => r.method === 'POST');
  const restartDash = siteLog.filter((r) => r.path === '/dashboard' && /(?:^|;\s*)sid=ok/.test(r.cookie));
  const restartLinkStatus = (await api(`/website-collections/${collection.id}/links`, { token: token2 })).body.find((l) => l.id === linkLogin.id)?.login_status;
  assert('E-08', '重启桌面客户端后首次打开仍为已登录（持久化分区 Cookie 生效，无登录 POST）', (
    restartState === 'ready' && restartPosts.length === 0 && restartDash.length >= 1 && restartLinkStatus === 'active'
  ), { restartState, posts: restartPosts.length, dashboardWithCookie: restartDash.length, status: restartLinkStatus });
  await closeBrowser();

  /* E-10 点击列表中的网站链接：与「打开网站 → 直接打开」相同的内嵌全屏逻辑 + 顶栏高度 / 竖分割线 */
  await clickSelector(`[data-link-url="${linkLogin.id}"]`, { sleepMs: 220 });
  await waitFor(() => evIn(cdp, `!!document.querySelector('[data-website-browser]')`), 6000, 120, '点击网站链接打开全屏内嵌浏览');
  const clickLinkState = await waitBrowserStatus(['ready', 'logged-in', 'login-required', 'autologin-failed', 'error'], 15000, '点击链接打开状态');
  const linkModalInfo = await evJsonIn(cdp, `(async () => {
    const info = await window.promptdeskDesktop.info();
    const modal = document.querySelector('[data-website-browser]');
    const rect = modal.getBoundingClientRect();
    const header = modal.querySelector('[data-website-browser-header]');
    const hr = header.getBoundingClientRect();
    const titlebarEl = document.querySelector('[data-app-titlebar]');
    const viewport = modal.querySelector('[data-website-viewport]');
    const vr = viewport.getBoundingClientRect();
    const closeBtn = header.querySelector('[data-browser-action="close"]');
    const divider = header.querySelector('[data-browser-caption-divider]');
    const closeIcon = closeBtn?.querySelector('svg');
    const dr = divider?.getBoundingClientRect();
    const ds = divider ? getComputedStyle(divider) : null;
    return {
      fullscreen: Math.round(rect.width) === innerWidth && Math.round(rect.height) === innerHeight && rect.left === 0 && rect.top === 0,
      editorOpen: !!document.querySelector('[data-website-cell-editor]'),
      nativeTitleBarHeight: info.titleBarHeight,
      titlebarElHeight: titlebarEl ? Math.round(titlebarEl.getBoundingClientRect().height) : null,
      headerHeight: Math.round(hr.height),
      headerTop: Math.round(hr.top),
      viewport: { top: Math.round(vr.top), height: Math.round(vr.height) },
      innerHeight: Math.round(innerHeight),
      divider: divider ? { height: Math.round(dr.height * 10) / 10, width: Math.round(dr.width * 10) / 10, left: dr.left, right: dr.right, bg: ds.backgroundColor } : null,
      closeIcon: closeIcon ? { height: Math.round(closeIcon.getBoundingClientRect().height), right: Math.round(closeBtn.getBoundingClientRect().right * 10) / 10 } : null,
      headerPaddingRight: getComputedStyle(header).paddingRight,
      headerPadLeft: getComputedStyle(header).paddingLeft,
    };
  })()`);
  assert('E-10', '点击列表中的网站链接：按「打开网站 → 直接打开」同一内嵌逻辑打开全屏弹窗（不打开编辑弹窗）；顶栏高度等于原生标题栏（主进程 titleBarHeight，与 [data-app-titlebar] 同高），网页区域紧贴顶栏；右上三个按钮右侧有与图标等高（16px）的浅色竖分割线', (
    clickLinkState && linkModalInfo.fullscreen && linkModalInfo.editorOpen === false &&
    typeof linkModalInfo.nativeTitleBarHeight === 'number' &&
    linkModalInfo.headerHeight === linkModalInfo.nativeTitleBarHeight &&
    linkModalInfo.titlebarElHeight === linkModalInfo.nativeTitleBarHeight &&
    linkModalInfo.headerTop === 0 &&
    linkModalInfo.viewport.top === linkModalInfo.headerHeight &&
    linkModalInfo.viewport.height === linkModalInfo.innerHeight - linkModalInfo.headerHeight &&
    linkModalInfo.divider && linkModalInfo.divider.height === 16 && linkModalInfo.divider.width === 1 &&
    linkModalInfo.closeIcon && linkModalInfo.divider.height === linkModalInfo.closeIcon.height &&
    linkModalInfo.divider.left >= linkModalInfo.closeIcon.right &&
    linkModalInfo.headerPaddingRight === '160px'
  ), { clickLinkState, ...linkModalInfo });

  /* E-11 内嵌视图的浏览器指纹与 Google 登录前提：
     · UA-CH brands 必须含 Google Chrome（否则 Google 直接 /signin/rejected「not be secure」）；
     · window.chrome.loadTimes / csi / app 必须存在（真实 Chrome 有，Electron 默认没有）；
     · 平台认证器探测返回不可用（否则 Google 弹 passkey，拉起 Windows Security 对话框）；
     · 右上「关闭内嵌浏览」左缘与系统窗口按钮保持安全间距，不会被误点成系统最小化。 */
  const clientHints = await evJsonIn(cdp, `(async () => {
    const header = document.querySelector('[data-website-browser-header]');
    const closeBtn = header.querySelector('[data-browser-action="close"]');
    const cr = closeBtn.getBoundingClientRect();
    return {
      closeRight: Math.round(cr.right),
      viewportWidth: innerWidth,
      reserved: Math.round(innerWidth - cr.right),
    };
  })()`);
  const guestTargets = (await listTargets()).filter((t) => t.type === 'page' && !t.url.startsWith(`http://127.0.0.1:${new URL(runtime.origin).port}`) && !t.url.startsWith('devtools') && !t.url.startsWith('chrome-extension'));
  let guestFingerprint = { ok: false, reason: 'no guest target' };
  if (guestTargets.length > 0) {
    const target = guestTargets[0];
      const gc = openCdp(target.webSocketDebuggerUrl);
      await gc.ready;
      await gc.send('Runtime.enable');
      guestFingerprint = await evJsonIn(gc, `(async () => {
        const brands = navigator.userAgentData?.brands ?? [];
        const chromeObj = window.chrome || {};
        return {
          ok: true,
          brands: brands.map((b) => b.brand),
          hasGoogleChrome: brands.some((b) => b.brand === 'Google Chrome'),
          hasLoadTimes: typeof chromeObj.loadTimes === 'function',
          hasCsi: typeof chromeObj.csi === 'function',
          hasApp: typeof chromeObj.app === 'object',
          platformAuth: navigator.credentials && window.PublicKeyCredential
            ? await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
            : null,
        };
      })()`);
      gc.close();
  }
  await closeBrowser();
  assert('E-11', '内嵌视图具备 Google 登录前提：UA-CH 含 Google Chrome、window.chrome 三件套存在、平台认证器不可用；关闭按钮距右侧 ≥150px 不会被误点成系统最小化', (
    guestFingerprint.ok && guestFingerprint.hasGoogleChrome &&
    guestFingerprint.hasLoadTimes && guestFingerprint.hasCsi && guestFingerprint.hasApp &&
    guestFingerprint.platformAuth === false &&
    clientHints.reserved >= 150
  ), { guestFingerprint, clientHints });
  await closeBrowser();

  /* 运行期错误 */
  const errs = await evJsonIn(cdp, `window.__errs || []`);
  results.runtimeErrors = errs;
  assert('E-09', '桌面端运行期控制台 0 错误、无未捕获异常', Array.isArray(errs) && errs.length === 0, { errors: errs });

  await stopApp();
  results.finishedAt = new Date().toISOString();
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  results.evidence.siteLogAtFailure = siteLog.slice(-12).map((r) => `${r.method} ${r.path} cookie=${r.cookie}`);
  console.error('FATAL', results.fatal);
} finally {
  try {
    cdp?.close();
  } catch {}
  if (appProcess && appProcess.exitCode === null) killTree(appProcess.pid);
  for (const socket of siteSockets) {
    try {
      socket.destroy();
    } catch {}
  }
  try {
    site.close();
  } catch {}
  await sleep(400);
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
  process.exit(results.fatal || failed.length > 0 ? 1 : 0);
}
