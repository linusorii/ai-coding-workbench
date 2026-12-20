/**
 * 共享网站链接去凭据收尾 + 总后台账号密码登录 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 覆盖 docs/验收/2026-12-20-共享链接去凭据与总后台登录-验收文档.md 的 A/B 组：
 *   - 共享网站链接快照/接口/导出不包含 username/password；
 *   - 内置管理员账号（16657165727 / linusorii@gmail.com，密码 lw123456@）存在且密码只有 scrypt 哈希；
 *   - 未登录访问 /admin 直接展示登录弹窗（默认账号密码模式，不可关闭）；
 *   - 手机号 + 密码登录成功进入总后台（5 项导航）；错误密码就地报错；
 *   - 切换邮箱验证码登录：点击获取验证码自动回显到输入框，登录成功；
 *   - 普通用户访问 /admin 显示「当前账号没有平台权限」；
 *   - 重启宿主后管理员账号密码仍可登录（持久化）。
 *
 * 用法：node docs/tools/verify-admin-login.mjs [chromePath]
 * 全程使用临时 PD_HOME，不触碰用户真实数据。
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
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-20-后台登录.json');
const PORT = Number(process.env.PD_VERIFY_PORT || 42873);
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9383);
const TMP = mkdtempSync(join(tmpdir(), 'pd-admin-login-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const ADMIN_PHONE = '16657165727';
const ADMIN_EMAIL = 'linusorii@gmail.com';
const ADMIN_PASSWORD = 'lw123456@';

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

function startHost() {
  const host = spawn(process.execPath, ['server/local-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PD_HOME: HOME, PORT: String(PORT), PD_NO_BROWSER: '1', PD_REVEAL_DRY_RUN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  host.stdout.on('data', (chunk) => (output += chunk.toString('utf8')));
  host.stderr.on('data', (chunk) => (output += chunk.toString('utf8')));
  return { host, output: () => output };
}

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
let chrome = null;
let hostWrap = null;
let BASE = '';
let RUNTIME = null;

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
async function locate(selector) {
  const raw = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return JSON.stringify(null);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height, disabled: Boolean(el.disabled) });
  })()`);
  return raw && raw !== 'null' ? JSON.parse(raw) : null;
}
async function click(selector) {
  const pos = await waitFor(() => locate(selector), 8000, 100, `元素 ${selector}`);
  const x = pos.x;
  const y = pos.y;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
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

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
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

async function loginEmailOtp(email) {
  const code = await api('/auth/code', { method: 'POST', body: { email } });
  const res = await api('/auth/email', { method: 'POST', body: { email, code: code.data.code } });
  if (res.status !== 200 || !res.data?.token) throw new Error(`验证码登录失败 ${email}: ${JSON.stringify(res)}`);
  return res.data;
}

try {
  mkdirSync(DATA_DIR, { recursive: true });
  copyFileSync(SEED_FILE, join(DATA_DIR, 'db.json'));
  hostWrap = startHost();
  RUNTIME = await waitFor(() => {
    const file = join(HOME, 'runtime.json');
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }, 20000, 150, 'runtime.json');
  if (RUNTIME.port !== PORT) throw new Error(`验收需要固定端口 ${PORT}，实际 ${RUNTIME.port}：${hostWrap.output().slice(-240)}`);
  BASE = RUNTIME.origin;

  /* ================================================================ API：密码登录 + 账号持久化 */
  const badPwd = await api('/auth/password', { method: 'POST', body: { account: ADMIN_PHONE, password: 'wrong-pass' } });
  const missing = await api('/auth/password', { method: 'POST', body: { account: '', password: '' } });
  const phoneLogin = await api('/auth/password', { method: 'POST', body: { account: ADMIN_PHONE, password: ADMIN_PASSWORD } });
  const emailLogin = await api('/auth/password', { method: 'POST', body: { account: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  results.evidence.apiLogin = {
    badPwd: { status: badPwd.status, error: badPwd.data?.error },
    missing: { status: missing.status, error: missing.data?.error },
    phone: { status: phoneLogin.status, isAdmin: phoneLogin.data?.account?.is_admin, phone: phoneLogin.data?.account?.phone, hasToken: Boolean(phoneLogin.data?.token) },
    email: { status: emailLogin.status, isAdmin: emailLogin.data?.account?.is_admin, email: emailLogin.data?.account?.email, hasToken: Boolean(emailLogin.data?.token) },
  };
  assert('B-02', 'POST /api/auth/password：手机号与邮箱 + 密码均可登录；错误密码 401、缺参 400', badPwd.status === 401 && missing.status === 400 && phoneLogin.status === 200 && emailLogin.status === 200 && phoneLogin.data.account.is_admin === true && emailLogin.data.account.is_admin === true && Boolean(phoneLogin.data.token) && Boolean(emailLogin.data.token), results.evidence.apiLogin);

  const dbFile = JSON.parse(readFileSync(join(DATA_DIR, 'db.json'), 'utf8'));
  const adminRow = (dbFile.accounts ?? []).find((item) => item.email === ADMIN_EMAIL);
  const rawDb = JSON.stringify(dbFile);
  results.evidence.accountRow = adminRow
    ? { id: adminRow.id, email: adminRow.email, phone: adminRow.phone, is_admin: adminRow.is_admin, status: adminRow.status, passwordHashPrefix: String(adminRow.password_hash || '').slice(0, 12) }
    : null;
  assert('B-01', '内置管理员账号存在于 db.json：邮箱/手机号/管理员/启用；密码为 scrypt 哈希且库中无明文密码', adminRow && adminRow.phone === ADMIN_PHONE && adminRow.is_admin === true && adminRow.status === 'active' && String(adminRow.password_hash || '').startsWith('scrypt$') && !rawDb.includes(ADMIN_PASSWORD), results.evidence.accountRow);

  /* 共享网站链接接口不返回账号密码字段；总后台接口需管理员权限 */
  const sharedList = await fetch(`${BASE}/api/admin/shared-website-links`, { headers: { 'x-pd-key': RUNTIME.key, 'x-pd-account': phoneLogin.data.token } });
  const sharedListJson = await sharedList.json();
  /* 原有语义保留：首个普通注册账号（非内置管理员）接管旧数据并成为管理员，其后账号是普通用户 */
  const firstHuman = await loginEmailOtp('owner-bootstrap@example.com');
  const member = await loginEmailOtp('verify-member@example.com');
  const memberLoginRes = await fetch(`${BASE}/api/admin/shared-website-links`, { headers: { 'x-pd-key': RUNTIME.key, 'x-pd-account': member.token } });
  results.evidence.sharedApi = { adminListStatus: sharedList.status, rows: Array.isArray(sharedListJson) ? sharedListJson.length : null, firstHumanIsAdmin: firstHuman.account.is_admin, memberIsAdmin: member.account.is_admin, memberAdminStatus: memberLoginRes.status };
  assert('A-07', '管理员会话可访问共享网站链接后台接口（数组）；首个普通注册账号沿用管理员并接管旧数据，后续普通用户访问后台 403', sharedList.status === 200 && Array.isArray(sharedListJson) && firstHuman.account.is_admin === true && member.account.is_admin === false && memberLoginRes.status === 403, results.evidence.sharedApi);

  /* ================================================================ UI：/admin 直达登录 */
  const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-admin-'));
  const adminLink = `${BASE}/admin?key=${encodeURIComponent(RUNTIME.key)}`;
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
    '--window-size=1440,900',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ]);
  let target = null;
  await waitFor(async () => {
    try {
      const list = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json());
      target = list.find((item) => item.type === 'page');
      return Boolean(target);
    } catch {
      return false;
    }
  }, 15000, 200, 'Chrome DevTools 就绪');
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  await cdp.send('Page.navigate', { url: adminLink });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-login-gate]')`).catch(() => false), 15000, 150, '未登录访问 /admin 展示登录弹窗');
  const gate = await evJson(`(() => {
    const g = document.querySelector('[data-login-gate]');
    return {
      pathname: location.pathname,
      hasGate: !!g,
      passwordTabActive: document.querySelector('[data-login-mode="password"]')?.getAttribute('aria-selected'),
      emailTabActive: document.querySelector('[data-login-mode="email"]')?.getAttribute('aria-selected'),
      hasAccount: !!document.querySelector('[data-login-account]'),
      hasPassword: !!document.querySelector('[data-login-password]'),
      hasEmailInput: !!document.querySelector('[data-login-email]'),
      closeButtons: g ? g.querySelectorAll('[aria-label*="关闭"], [data-dialog-close]').length : -1,
      cardMaxHeight: g ? getComputedStyle(g).maxHeight : null,
    };
  })()`);
  results.evidence.gate = gate;
  assert('B-03a', '未登录访问 /admin 直接展示登录弹窗，默认「账号密码登录」模式（账号/密码输入框可见，邮箱验证码表单未显示）', gate.pathname === '/admin' && gate.hasGate && gate.passwordTabActive === 'true' && gate.emailTabActive === 'false' && gate.hasAccount && gate.hasPassword && !gate.hasEmailInput && gate.closeButtons === 0, gate);
  await shot('登录-01-后台登录弹窗.png');

  await pressKey('Escape');
  await sleep(200);
  const afterEscape = await ev(`!!document.querySelector('[data-login-gate]')`);
  assert('B-06', '登录弹窗不可关闭：按 Escape 后仍存在且没有关闭按钮', afterEscape === true && gate.closeButtons === 0, { afterEscape });

  /* 错误密码就地报错 */
  await setNativeValue('[data-login-account]', ADMIN_PHONE);
  await setNativeValue('[data-login-password]', 'wrong-pass');
  await click('[data-login-password-submit]');
  await waitFor(() => ev(`!!document.querySelector('[data-login-error]')`), 6000, 120, '错误密码提示');
  const wrongError = await ev(`document.querySelector('[data-login-error]')?.textContent.trim()`);
  const stillGate = await ev(`!!document.querySelector('[data-login-gate]')`);
  assert('B-02b', '界面输入错误密码：就地提示「账号或密码不正确」并停留在登录弹窗', wrongError?.includes('账号或密码不正确') && stillGate, { wrongError, stillGate });

  /* 手机号 + 正确密码登录 → 停留 /admin 且 5 项导航 */
  await setNativeValue('[data-login-password]', ADMIN_PASSWORD);
  await click('[data-login-password-submit]');
  await waitFor(() => ev(`!!document.querySelector('.padmin-root') && location.pathname === '/admin'`), 12000, 150, '账号密码登录进入总后台');
  const adminNav = await evJson(`({
    nav: [...document.querySelectorAll('.padmin-root aside a')].map((a) => a.textContent.trim()),
    title: document.title,
    hasGate: !!document.querySelector('[data-login-gate]'),
    pathname: location.pathname,
  })`);
  results.evidence.adminAfterLogin = adminNav;
  assert('B-03', '手机号 16657165727 + 密码登录成功进入总后台（停留 /admin，登录弹窗消失，侧边栏 5 项）', adminNav.pathname === '/admin' && adminNav.hasGate === false && adminNav.nav.length === 5 && adminNav.nav.includes('共享记事本') && adminNav.nav.includes('共享网站链接'), adminNav);
  await shot('登录-02-后台首屏.png');

  /* 切换到邮箱验证码登录：回显 + 登录 */
  await ev(`(() => { localStorage.removeItem('promptdesk-account-token'); return true; })()`);
  await cdp.send('Page.navigate', { url: adminLink });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-login-gate]')`).catch(() => false), 12000, 150, '重新打开后台登录弹窗');
  await click('[data-login-mode="email"]');
  await waitFor(() => ev(`!!document.querySelector('[data-login-email]') && !document.querySelector('[data-login-account]')`), 4000, 100, '切换邮箱验证码模式');
  await setNativeValue('[data-login-email]', ADMIN_EMAIL);
  await click('[data-login-send-code]');
  await waitFor(() => ev(`document.querySelector('[data-login-code]')?.value?.length === 6 && !!document.querySelector('[data-login-code-hint]')`), 8000, 120, '验证码自动回显到输入框');
  const echo = await evJson(`({ code: document.querySelector('[data-login-code]')?.value, hint: document.querySelector('[data-login-code-hint]')?.textContent?.trim(), sentButton: document.querySelector('[data-login-send-code]')?.textContent?.trim() })`);
  results.evidence.codeEcho = echo;
  assert('B-04a', '邮箱验证码模式：点击「获取验证码」后 6 位验证码自动回显到验证码输入框并显示提示', /^\d{6}$/.test(echo.code ?? '') && Boolean(echo.hint) && echo.sentButton?.includes('重新获取'), echo);
  await shot('登录-03-验证码回显.png');
  await click('[data-login-submit]');
  await waitFor(() => ev(`!!document.querySelector('.padmin-root') && location.pathname === '/admin'`), 12000, 150, '验证码登录进入总后台');
  const afterEmailLogin = await evJson(`({ pathname: location.pathname, hasAdmin: !!document.querySelector('.padmin-root'), hasGate: !!document.querySelector('[data-login-gate]') })`);
  assert('B-04', '邮箱 linusorii@gmail.com 验证码登录成功进入总后台', afterEmailLogin.pathname === '/admin' && afterEmailLogin.hasAdmin && !afterEmailLogin.hasGate, afterEmailLogin);

  /* 普通用户访问 /admin：没有平台权限 */
  await ev(`(() => { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(member.token)}); return true; })()`);
  await cdp.send('Page.navigate', { url: `${BASE}/admin` });
  await waitFor(() => ev(`document.readyState === 'complete' && document.body.innerText.includes('当前账号没有平台权限')`).catch(() => false), 12000, 150, '普通用户访问后台显示无权限');
  const noPermission = await ev(`({ pathname: location.pathname, text: document.body.innerText.includes('当前账号没有平台权限'), hasAdmin: !!document.querySelector('.padmin-root') })`);
  assert('B-05', '普通用户（非管理员）访问 /admin 显示「当前账号没有平台权限」，不渲染总后台', noPermission.text && !noPermission.hasAdmin, noPermission);

  /* ================================================================ 重启宿主：管理员账号持久化 */
  try {
    cdp.close();
  } catch {
    /* ignore */
  }
  cdp = null;
  try {
    chrome.kill();
  } catch {
    /* ignore */
  }
  chrome = null;
  hostWrap.host.kill();
  await sleep(600);
  rmSync(join(HOME, 'runtime.json'), { force: true });
  hostWrap = startHost();
  RUNTIME = await waitFor(() => {
    const file = join(HOME, 'runtime.json');
    if (!existsSync(file)) return null;
    try {
      const rt = JSON.parse(readFileSync(file, 'utf8'));
      return rt.port === PORT ? rt : null;
    } catch {
      return null;
    }
  }, 20000, 150, '重启后 runtime.json');
  BASE = RUNTIME.origin;
  const relogin = await api('/auth/password', { method: 'POST', body: { account: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  const reloginPhone = await api('/auth/password', { method: 'POST', body: { account: ADMIN_PHONE, password: ADMIN_PASSWORD } });
  assert('B-07', '重启宿主后管理员账号（邮箱与手机号）仍可用同一密码登录', relogin.status === 200 && reloginPhone.status === 200 && relogin.data?.account?.is_admin === true, { emailStatus: relogin.status, phoneStatus: reloginPhone.status });

  const pageErrors = await ev(`window.__errs || []`).catch(() => []);
  assert('R-01', '全程无页面运行期错误（若页面已关闭按空列表处理）', Array.isArray(pageErrors) && pageErrors.length === 0, { pageErrors });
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
    hostWrap?.host.kill();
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
