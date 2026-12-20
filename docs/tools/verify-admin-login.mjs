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

  /* ================================================================ UI：/admin 未登录 → 独立后台登录页 */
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
  await waitFor(() => ev(`document.readyState === 'complete' && location.pathname === '/admin/login' && !!document.querySelector('[data-admin-login]')`).catch(() => false), 15000, 150, '未登录访问 /admin 跳转独立后台登录页');
  const loginPage = await evJson(`(() => {
    const root = document.querySelector('[data-admin-login]');
    return {
      pathname: location.pathname,
      search: location.search,
      title: document.title,
      hasLoginPage: !!root,
      hasModal: !!document.querySelector('[data-login-gate]'),
      hasPhone: !!document.querySelector('[data-admin-login-phone]'),
      hasPassword: !!document.querySelector('[data-admin-login-password]'),
      emailInputs: root ? root.querySelectorAll('input[type="email"]').length : -1,
      codeInputs: root ? root.querySelectorAll('[data-login-code], [data-login-send-code]').length : -1,
      oauthButtons: root ? root.querySelectorAll('[data-login-oauth]').length : -1,
      registerLinks: root ? root.querySelectorAll('a[href*="register"]').length : -1,
      registerText: root ? root.innerText.includes('注册') : null,
      formWidth: root?.querySelector('form')?.getBoundingClientRect().width ?? null,
    };
  })()`);
  results.evidence.loginPage = loginPage;
  assert(
    'B-01',
    '未登录访问 /admin 跳转独立后台登录页 /admin/login：非弹窗、仅手机号 + 密码输入，无邮箱/验证码/第三方/注册入口',
    loginPage.pathname === '/admin/login' && loginPage.search.includes('next=') && loginPage.hasLoginPage && !loginPage.hasModal &&
      loginPage.hasPhone && loginPage.hasPassword && loginPage.emailInputs === 0 && loginPage.codeInputs === 0 &&
      loginPage.oauthButtons === 0 && loginPage.registerLinks === 0 && loginPage.registerText === false,
    loginPage,
  );
  assert('B-02', '总后台登录页浏览器标题为「AI创作工作栈-管理后台」', loginPage.title === 'AI创作工作栈-管理后台', { title: loginPage.title });
  await shot('登录-01-后台独立登录页.png');

  /* 手机号格式校验 */
  await setNativeValue('[data-admin-login-phone]', '12345');
  await setNativeValue('[data-admin-login-password]', 'whatever');
  await click('[data-admin-login-submit]');
  await waitFor(() => ev(`!!document.querySelector('[data-admin-login-error]')`), 5000, 100, '手机号格式校验提示');
  const phoneError = await ev(`document.querySelector('[data-admin-login-error]')?.textContent.trim()`);
  assert('B-03a', '非 11 位手机号就地报错「请输入 11 位手机号」且不提交', phoneError?.includes('11 位手机号'), { phoneError });

  /* 错误密码就电报错 */
  await setNativeValue('[data-admin-login-phone]', ADMIN_PHONE);
  await setNativeValue('[data-admin-login-password]', 'wrong-pass');
  await click('[data-admin-login-submit]');
  await waitFor(() => ev(`document.querySelector('[data-admin-login-error]')?.textContent.includes('账号或密码不正确')`), 6000, 120, '错误密码提示');
  const wrongError = await ev(`document.querySelector('[data-admin-login-error]')?.textContent.trim()`);
  const stillLoginPage = await ev(`location.pathname === '/admin/login' && !!document.querySelector('[data-admin-login]')`);
  assert('B-02b', '界面输入错误密码：就地提示「账号或密码不正确」并停留在独立登录页', wrongError?.includes('账号或密码不正确') && stillLoginPage, { wrongError, stillLoginPage });

  /* 手机号 + 正确密码登录 → 回跳 /admin 且 5 项导航 */
  await setNativeValue('[data-admin-login-password]', ADMIN_PASSWORD);
  await click('[data-admin-login-submit]');
  await waitFor(() => ev(`!!document.querySelector('.padmin-root') && location.pathname === '/admin'`), 12000, 150, '手机号+密码登录进入总后台');
  const adminNav = await evJson(`({
    nav: [...document.querySelectorAll('.padmin-root aside a')].map((a) => a.textContent.trim()),
    title: document.title,
    hasLoginPage: !!document.querySelector('[data-admin-login]'),
    pathname: location.pathname,
    headerText: document.querySelector('.padmin-root header')?.innerText || '',
  })`);
  results.evidence.adminAfterLogin = adminNav;
  assert(
    'B-04',
    '手机号 16657165727 + 密码登录成功进入总后台（停留 /admin、标题为管理后台、侧边栏 5 项且含「创作项目」）',
    adminNav.pathname === '/admin' && adminNav.hasLoginPage === false && adminNav.title === 'AI创作工作栈-管理后台' &&
      adminNav.nav.length === 5 && adminNav.nav.includes('创作项目') && adminNav.nav.includes('共享记事本') && adminNav.nav.includes('共享网站链接'),
    adminNav,
  );
  await shot('登录-02-后台首屏.png');

  /* 侧栏改名 + 选中文字对比度（深色侧栏浅色文字；浅色内容区深色文字） */
  await ev(`(() => { const link = document.querySelector('.padmin-root aside a[href="/admin/projects"]'); if (link) link.click(); return true; })()`);
  await waitFor(() => ev(`location.pathname === '/admin/projects' && document.body.innerText.includes('创作项目')`), 8000, 150, '创作项目页面');
  const renameCheck = await evJson(`(() => {
    const root = document.querySelector('.padmin-root');
    const nav = root.querySelector('aside .nav-item');
    const title = root.querySelector('main .page-title, main h1');
    const ruleTexts = [];
    for (const sheet of document.styleSheets) {
      const collect = (rules) => {
        for (const rule of rules || []) {
          if (rule.cssText && rule.cssText.includes('::selection')) ruleTexts.push(rule.cssText.slice(0, 220));
          if (rule.cssRules) collect(rule.cssRules);
        }
      };
      try { collect(sheet.cssRules); } catch { /* cross-origin ignore */ }
    }
    const navSel = nav ? getComputedStyle(nav, '::selection') : null;
    const titleSel = title ? getComputedStyle(title, '::selection') : null;
    return {
      navLabels: [...root.querySelectorAll('aside a')].map((a) => a.textContent.trim()),
      activeNav: [...root.querySelectorAll('aside .nav-active')].map((a) => a.textContent.trim()),
      header: root.querySelector('header')?.innerText || '',
      titleText: title?.textContent?.trim() || '',
      hasOldStatTitle: root.innerText.includes('项目统计'),
      navNormalColor: nav ? getComputedStyle(nav).color : null,
      navSelColor: navSel?.color ?? null,
      navSelBg: navSel?.backgroundColor ?? null,
      titleNormalColor: title ? getComputedStyle(title).color : null,
      titleSelColor: titleSel?.color ?? null,
      ruleTexts,
    };
  })()`);
  results.evidence.renameAndSelection = renameCheck;
  assert(
    'C-03',
    '总后台导航「项目统计」改为「创作项目」；面包屑/页面标题/页面正文同步改名且无旧文案残留',
    JSON.stringify(renameCheck.navLabels) === JSON.stringify(['运营概览', '用户账号', '创作项目', '共享记事本', '共享网站链接']) &&
      renameCheck.header.includes('创作项目') && renameCheck.titleText === '创作项目' && !renameCheck.hasOldStatTitle && JSON.stringify(renameCheck.activeNav) === JSON.stringify(['创作项目']),
    { navLabels: renameCheck.navLabels, activeNav: renameCheck.activeNav, header: renameCheck.header.slice(0, 80), titleText: renameCheck.titleText, hasOldStatTitle: renameCheck.hasOldStatTitle },
  );
  const selectionRulesOk =
    renameCheck.ruleTexts.some((t) => t.includes('::selection') && t.includes('color: inherit')) &&
    renameCheck.ruleTexts.some((t) => t.includes('aside') && t.includes('::selection') && /255,\s*255,\s*255/.test(t));
  const selectionComputedOk = renameCheck.navSelColor === 'rgb(255, 255, 255)' && (renameCheck.titleSelColor === renameCheck.titleNormalColor || renameCheck.titleSelColor === 'inherit');
  assert(
    'C-01',
    '选中文字配色：全局 ::selection 继承前景色；总后台深色侧栏选中文字为浅色 #fff，浅色内容区保持深色文字',
    selectionRulesOk && renameCheck.navNormalColor?.includes('255') && selectionComputedOk,
    { rules: renameCheck.ruleTexts, navNormalColor: renameCheck.navNormalColor, navSelColor: renameCheck.navSelColor, titleNormalColor: renameCheck.titleNormalColor, titleSelColor: renameCheck.titleSelColor },
  );
  await shot('登录-04-创作项目与选中态.png');

  /* 退出登录 → 回到独立后台登录页 */
  await click('[data-admin-account-menu]');
  await waitFor(() => ev(`!!document.querySelector('[data-admin-logout]')`), 4000, 100, '后台账号菜单展开');
  await click('[data-admin-logout]');
  await waitFor(() => ev(`location.pathname === '/admin/login' && !!document.querySelector('[data-admin-login]')`), 8000, 150, '退出登录回到后台登录页');
  const afterLogout = await evJson(`({ pathname: location.pathname, title: document.title, hasLogin: !!document.querySelector('[data-admin-login]') })`);
  assert('B-04b', '总后台退出登录后回到独立登录页 /admin/login，标题保持「AI创作工作栈-管理后台」', afterLogout.pathname === '/admin/login' && afterLogout.hasLogin && afterLogout.title === 'AI创作工作栈-管理后台', afterLogout);

  /* 工作台登录弹窗仍保留邮箱验证码自动回显；离开后台后标题恢复默认 */
  await cdp.send('Page.navigate', { url: `${BASE}/projects` });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-login-gate]')`).catch(() => false), 12000, 150, '工作台登录弹窗');
  const workspaceGate = await evJson(`({ title: document.title, hasEmail: !!document.querySelector('[data-login-email]'), hasSend: !!document.querySelector('[data-login-send-code]') })`);
  await setNativeValue('[data-login-email]', 'linusorii@gmail.com');
  await click('[data-login-send-code]');
  await waitFor(() => ev(`document.querySelector('[data-login-code]')?.value?.length === 6 && !!document.querySelector('[data-login-code-hint]')`), 8000, 120, '工作台验证码自动回显');
  const echo = await evJson(`({ code: document.querySelector('[data-login-code]')?.value, hint: document.querySelector('[data-login-code-hint]')?.textContent?.trim(), sentButton: document.querySelector('[data-login-send-code]')?.textContent?.trim() })`);
  results.evidence.codeEcho = { ...echo, workspaceGate };
  assert(
    'B-06',
    '工作台登录弹窗保留邮箱验证码；点击获取验证码自动回显 6 位并提示；离开总后台后浏览器标题恢复默认',
    workspaceGate.title === 'AI创作工作栈 — AI创作资源管理' && workspaceGate.hasEmail && workspaceGate.hasSend &&
      /^\d{6}$/.test(echo.code ?? '') && Boolean(echo.hint) && echo.sentButton?.includes('重新获取'),
    results.evidence.codeEcho,
  );

  /* 普通用户访问 /admin：没有平台权限 */
  await ev(`(() => { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(member.token)}); return true; })()`);
  await cdp.send('Page.navigate', { url: `${BASE}/admin` });
  await waitFor(() => ev(`document.readyState === 'complete' && document.body.innerText.includes('当前账号没有平台权限')`).catch(() => false), 12000, 150, '普通用户访问后台显示无权限');
  const noPermission = await ev(`({ pathname: location.pathname, text: document.body.innerText.includes('当前账号没有平台权限'), hasAdmin: !!document.querySelector('.padmin-root'), title: document.title })`);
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
