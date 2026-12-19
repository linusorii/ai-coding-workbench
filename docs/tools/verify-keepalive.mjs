/**
 * 网站登录态保活 · 真机端到端验收（Electron + 本地模拟站点）。
 *
 * 验证目标（对应产品需求）：
 *   S-01 数据层：app-settings 与 website-links 的保活字段白名单校验；
 *   S-02 自动探测：登录后按站点 Cookie 有效期的一半得出保活间隔；
 *   S-03 保活成功：用同一分区发请求、回写 last_at/last_result/last_result=ok；
 *   S-04 空闲超时：服务端会话作废 → 判定 login_required 并把 active 降级为 expired；
 *   S-05 重新登录后保活成功可把 expired 拉回 active；
 *   S-06 会话级 Cookie 重写为持久 Cookie（重写前探测不到、重写后能探测到）；
 *   S-07 托盘常驻：关闭到托盘后按设置跳过/继续后台保活。
 *
 * 用法：node docs/tools/verify-keepalive.mjs
 */
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';
import { stageApp } from '../../desktop/scripts/stage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-19-保活.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9392);
const SITE_PORT = Number(process.env.PD_VERIFY_SITE_PORT || 42896);
const TMP = mkdtempSync(join(tmpdir(), 'pd-keepalive-'));
const HOME = join(TMP, 'home');
const USER_DATA = join(TMP, 'userdata');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

mkdirSync(join(HOME, 'data'), { recursive: true });
writeFileSync(join(HOME, 'data', 'db.json'), JSON.stringify({ meta: { version: 1 } }));

const results = { startedAt: new Date().toISOString(), environment: { debugPort: DEBUG_PORT, sitePort: SITE_PORT, home: HOME }, assertions: [], evidence: {}, fatal: null };
const assert = (id, name, pass, detail) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${detail === undefined ? '' : JSON.stringify(detail)}`);
};

async function waitFor(fn, timeout = 12000, interval = 150, label = 'condition') {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（最后状态：${String(last).slice(0, 200)}）`);
}

/* ------------------------------------------------------------------ 本地站点（模拟空闲超时） */
let activeSid = '';
let sessionExpiresAt = 0;
let sidSeq = 0;
/** 秒；null = 下发会话级 Cookie（无 Max-Age，退出即丢） */
let sessionMaxAge = 600;
let sessionTtlMs = 60 * 60 * 1000;
let appHits = 0;

function sendHtml(res, html, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}
function loginHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Keepalive Site Login</title></head><body>
    <main><h1>Test Site</h1>
    <form method="POST" action="/login">
      <input name="username" type="text" autocomplete="off" />
      <input name="password" type="password" autocomplete="off" />
      <button type="submit">Sign in</button>
    </form></main></body></html>`;
}

const site = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const cookies = Object.fromEntries(
    String(req.headers.cookie || '')
      .split(';')
      .map((part) => part.trim().split('='))
      .filter((pair) => pair.length === 2),
  );
  if (url.pathname === '/login' && url.searchParams.get('fresh') === '1') {
    sidSeq += 1;
    activeSid = `s${sidSeq}`;
    sessionExpiresAt = Date.now() + sessionTtlMs;
    const cookie = [`sid=${activeSid}`, 'Path=/', 'HttpOnly'];
    if (sessionMaxAge !== null) cookie.push(`Max-Age=${sessionMaxAge}`);
    res.writeHead(302, { Location: '/app', 'Set-Cookie': cookie.join('; ') });
    res.end();
    return;
  }
  if (url.pathname === '/login') {
    sendHtml(res, loginHtml());
    return;
  }
  if (url.pathname === '/app') {
    const ok = Boolean(activeSid && cookies.sid === activeSid && Date.now() < sessionExpiresAt);
    if (!ok) {
      res.writeHead(302, { Location: '/login' });
      res.end();
      return;
    }
    sessionExpiresAt = Date.now() + sessionTtlMs;
    appHits += 1;
    sendHtml(res, '<!doctype html><html><head><meta charset="utf-8"><title>Keepalive App</title></head><body><h1>Signed in</h1></body></html>');
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
const siteSockets = new Set();
site.on('connection', (socket) => {
  siteSockets.add(socket);
  socket.on('close', () => siteSockets.delete(socket));
});

/* ------------------------------------------------------------------ CDP 与启动辅助 */
function killTree(pid) {
  if (!pid) return;
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* 进程已退出 */
  }
}
function openCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id === undefined) return;
    const slot = pending.get(message.id);
    if (!slot) return;
    pending.delete(message.id);
    if (message.error) slot.reject(new Error(JSON.stringify(message.error)));
    else slot.resolve(message.result);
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
async function evIn(target, expression) {
  const result = await target.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function evJsonIn(target, expression) {
  const value = await evIn(target, `Promise.resolve(${expression}).then((v) => JSON.stringify(v))`);
  return value === undefined ? undefined : JSON.parse(value);
}
async function listTargets() {
  try {
    const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(1500) });
    return await response.json();
  } catch {
    return [];
  }
}

let appProcess = null;
let cdp = null;
let runtime = null;
let token = '';

async function launchApp() {
  const env = { ...process.env, PD_HOME: HOME, PD_USER_DATA: USER_DATA, PD_DEBUG_PORT: String(DEBUG_PORT), PD_OPEN_EXTERNAL_DRY_RUN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  let output = '';
  appProcess = spawn(ensureElectron(), [stageApp().stageDir], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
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
}

async function stopApp() {
  try {
    await evIn(cdp, 'window.promptdeskNative?.quit?.()');
  } catch {
    /* 页面可能已销毁 */
  }
  await waitFor(() => !appProcess || appProcess.exitCode !== null, 8000, 150, '应用退出').catch(() => undefined);
  try {
    cdp?.close();
  } catch {
    /* 忽略 */
  }
  if (appProcess && appProcess.exitCode === null) killTree(appProcess.pid);
  await sleep(400);
}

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
  const { method = 'GET', body } = options;
  const response = await fetch(`${runtime.origin}/api${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      'x-pd-key': runtime.key,
      'x-pd-account': token,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  return { status: response.status, body: payload };
}

const keepalive = {
  probe: (url) => evJsonIn(cdp, `window.promptdeskDesktop.keepalive.probe(${JSON.stringify(url)})`),
  run: () => evJsonIn(cdp, `window.promptdeskDesktop.keepalive.run()`),
  state: () => evJsonIn(cdp, `window.promptdeskDesktop.keepalive.state()`),
};

async function main() {
  await new Promise((resolve) => site.listen(SITE_PORT, '127.0.0.1', resolve));
  await launchApp();
  await loginIfNeeded();
  runtime = JSON.parse(readFileSync(join(HOME, 'runtime.json'), 'utf8'));
  token = await evIn(cdp, `localStorage.getItem('promptdesk-account-token') || ''`);
  if (!token) throw new Error('未取得本机账号 token');

  const collection = (await api('/website-collections', { method: 'POST', body: { name: '保活验收', description: 'keepalive' } })).body;
  const link = (await api(`/website-collections/${collection.id}/links`, { method: 'POST', body: { sort_order: 1 } })).body;
  const appUrl = `http://127.0.0.1:${SITE_PORT}/app`;
  const freshUrl = `http://127.0.0.1:${SITE_PORT}/login?fresh=1`;
  const basePatch = await api(`/website-links/${link.id}`, {
    method: 'PATCH',
    body: { name: 'Keepalive Site', url: appUrl, username: 'demo', password: 'secret', login_status: 'not_logged_in' },
  });
  if (basePatch.status !== 200) throw new Error('准备验收站点数据失败');

  /* ================================================================ S-01 数据层校验 */
  const defaultSettings = await api('/app-settings');
  const okSettings = await api('/app-settings', { method: 'PATCH', body: { keepalive: { default_interval_minutes: 30 } } });
  const badInterval = await api('/app-settings', { method: 'PATCH', body: { keepalive: { default_interval_minutes: 4 } } });
  const badTray = await api('/app-settings', { method: 'PATCH', body: { keepalive: { tray_background: 'yes' } } });
  const okKeepalive = await api(`/website-links/${link.id}`, {
    method: 'PATCH',
    body: { keepalive_enabled: true, keepalive_interval_minutes: 5 },
  });
  const badLinkInterval = await api(`/website-links/${link.id}`, { method: 'PATCH', body: { keepalive_interval_minutes: 3 } });
  const badLinkEnabled = await api(`/website-links/${link.id}`, { method: 'PATCH', body: { keepalive_enabled: 'yes' } });
  const badLinkResult = await api(`/website-links/${link.id}`, { method: 'PATCH', body: { keepalive_last_result: 'weird' } });
  assert('S-01', '保活设置接口默认值正确、白名单校验生效（间隔 5–1440 分钟整数、开关布尔、结果枚举）',
    defaultSettings.status === 200 && defaultSettings.body?.keepalive?.default_interval_minutes === 60 &&
      defaultSettings.body?.keepalive?.tray_background === true &&
      okSettings.status === 200 && okSettings.body?.keepalive?.default_interval_minutes === 30 &&
      badInterval.status === 400 && badTray.status === 400 &&
      okKeepalive.status === 200 && okKeepalive.body?.keepalive_enabled === true && okKeepalive.body?.keepalive_interval_minutes === 5 &&
      badLinkInterval.status === 400 && badLinkEnabled.status === 400 && badLinkResult.status === 400,
    {
      default: defaultSettings.body,
      okSettings: okSettings.status,
      badInterval: badInterval.status,
      badTray: badTray.status,
      okKeepalive: okKeepalive.status,
      badLink: [badLinkInterval.status, badLinkEnabled.status, badLinkResult.status],
    });
  await api('/app-settings', { method: 'PATCH', body: { keepalive: { default_interval_minutes: 60 } } });

  /* ================================================================ S-02 自动探测间隔 */
  sessionMaxAge = 600;
  const freshLogin = await keepalive.probe(freshUrl);
  const probed = await keepalive.probe(appUrl);
  assert('S-02', '登录后自动探测：按站点持久 Cookie 剩余有效期的一半得出保活间隔（600s → 5 分钟）',
    probed?.detected === true && probed?.intervalMinutes === 5,
    { freshLogin, probed });

  /* ================================================================ S-03 保活成功 */
  appHits = 0;
  const runOk = await keepalive.run();
  const readLink = async () => ((await api(`/website-collections/${collection.id}/links`)).body || []).find((l) => l.id === link.id) || {};
  const linkAfterOk = await readLink();
  assert('S-03', '保活请求用同一分区发出并成功：last_at 有值、last_result=ok、站点确实收到请求',
    runOk?.checked === 1 && runOk?.results?.[0]?.result === 'ok' && appHits >= 1 &&
      Boolean(linkAfterOk.keepalive_last_at) && linkAfterOk.keepalive_last_result === 'ok',
    { runOk, appHits, linkAfterOk: { last_at: linkAfterOk.keepalive_last_at, result: linkAfterOk.keepalive_last_result, status: linkAfterOk.login_status } });

  /* ================================================================ S-04 空闲超时 → 失效回写 */
  activeSid = ''; /* 等价于服务端空闲 TTL 到期：会话作废 */
  await api(`/website-links/${link.id}`, { method: 'PATCH', body: { login_status: 'active' } });
  const runExpired = await keepalive.run();
  const linkAfterExpired = await readLink();
  assert('S-04', '站点空闲超时后保活判定 login_required，并把 active 降级为 expired',
    runExpired?.results?.[0]?.result === 'login_required' &&
      linkAfterExpired.keepalive_last_result === 'login_required' && linkAfterExpired.login_status === 'expired',
    { runExpired, link: { last_result: linkAfterExpired.keepalive_last_result, status: linkAfterExpired.login_status } });

  /* ================================================================ S-05 重新登录后保活恢复 active */
  sessionMaxAge = 600;
  await keepalive.probe(freshUrl); /* 重新建立服务端会话（相当于用户手动登录一次） */
  await api(`/website-links/${link.id}`, { method: 'PATCH', body: { login_status: 'expired' } });
  const runRecovered = await keepalive.run();
  const linkAfterRecover = await readLink();
  assert('S-05', '会话恢复后保活成功可把 expired 拉回 active',
    runRecovered?.results?.[0]?.result === 'ok' && linkAfterRecover.login_status === 'active',
    { runRecovered, status: linkAfterRecover.login_status });

  /* ================================================================ S-06 会话级 Cookie 重写为持久 */
  sessionMaxAge = null; /* 之后登录下发会话级 Cookie（无 Max-Age，退出即丢） */
  await keepalive.probe(freshUrl);
  const beforeRewrite = await keepalive.probe(appUrl);
  const runRewrite = await keepalive.run();
  const afterRewrite = await keepalive.probe(appUrl);
  assert('S-06', '会话级 Cookie 被重写为持久 Cookie：重写前探测不到有效期，重写后能探测到（30 天 → 上限 1440 分钟）',
    beforeRewrite?.detected === false &&
      runRewrite?.results?.[0]?.rewritten >= 1 &&
      afterRewrite?.detected === true && afterRewrite?.intervalMinutes === 1440,
    { beforeRewrite, runRewrite: runRewrite?.results, afterRewrite });

  /* ================================================================ S-07 托盘常驻开关 */
  await api('/app-settings', { method: 'PATCH', body: { keepalive: { tray_background: false } } });
  await evIn(cdp, `window.promptdeskDesktop.window.close()`);
  await sleep(400);
  const hiddenTick = await waitFor(
    async () => {
      const state = await keepalive.state();
      return state?.lastRun?.skipped === 'window-hidden' ? state : null;
    },
    50000,
    2000,
    'tray_background=false 时隐藏窗口后 tick 被跳过',
  ).catch(() => null);
  await api('/app-settings', { method: 'PATCH', body: { keepalive: { tray_background: true } } });
  await evIn(cdp, `window.promptdeskDesktop.window.show()`);
  await sleep(400);
  const resumedTick = await waitFor(
    async () => {
      const state = await keepalive.state();
      return state?.lastRun && !state.lastRun.skipped ? state : null;
    },
    50000,
    2000,
    'tray_background=true 后 tick 恢复执行',
  ).catch(() => null);
  await api('/app-settings', { method: 'PATCH', body: { keepalive: { tray_background: true } } });
  assert('S-07', '托盘常驻开关生效：关闭时窗口收进托盘跳过保活定时器，打开后恢复',
    hiddenTick !== null && resumedTick !== null,
    { hiddenTick: hiddenTick?.lastRun, resumedTick: resumedTick?.lastRun });

  results.evidence = { appHits, link: link.id, collection: collection.id };
}

main()
  .catch((error) => {
    results.fatal = error instanceof Error ? error.message : String(error);
    console.error('FATAL', results.fatal);
  })
  .finally(async () => {
    await stopApp();
    try {
      site.close();
      for (const socket of siteSockets) socket.destroy();
    } catch {
      /* 忽略 */
    }
    results.finishedAt = new Date().toISOString();
    results.summary = {
      total: results.assertions.length,
      passed: results.assertions.filter((a) => a.pass).length,
      failed: results.assertions.filter((a) => !a.pass).map((a) => a.id),
    };
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log('SUMMARY', JSON.stringify(results.summary));
    console.log('OUT', OUT);
    process.exit(results.fatal || results.summary.failed.length > 0 ? 1 : 0);
  });
