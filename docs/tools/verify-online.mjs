/**
 * 线上实例 UI 验收（真实无头 Chrome + 线上域名）。
 *
 * 与 `verify-admin-login.mjs` 的区别：那个验本机宿主（带启动密钥），这个验**公网域名**：
 *   · 托管层用 sharecode 换 Cookie，SPA 路由不再需要重复带 sharecode；
 *   · 未登录访问 /admin 必须落到独立登录页，而不是 401 门禁页；
 *   · 浏览器标题必须是「AI创作工作栈-管理后台」；
 *   · 登录后侧栏 5 项、当前项「创作项目」高亮、首屏有数据。
 *
 * 用法：node docs/tools/verify-online.mjs [--base=https://…] [--sharecode=…]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, fallback) => process.argv.slice(2).find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const BASE = arg('base', 'https://ai-coding-workbench.app.workbuddy.host');
const SHARECODE = arg('sharecode', 'UPK3TDTJT7');
const PORT = Number(arg('cdp', '9705'));
const SHOT_DIR = join(ROOT, 'docs', '验收');
const OUT = join(SHOT_DIR, '验收结果-2026-12-20-线上UI.json');
const PHONE = '16657165727';
const PASSWORD = 'lw123456@';

const results = { suite: 'online-ui', base: BASE, assertions: [], fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--window-size=1440,960',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(process.env.TEMP ?? '/tmp', `pd-online-${Date.now()}`)}`,
  'about:blank',
], { stdio: 'ignore' });
process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch { /* 已退出 */ } });

const waitFor = async (fn, timeout, step, label) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await sleep(step);
  }
};

let ws = null;
let seq = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`CDP 超时：${method}`));
    }, 30000);
  });

const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? 'evaluate 失败');
  return res.result?.value;
};
const shot = async (name) => {
  const data = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(SHOT_DIR, name);
  writeFileSync(file, Buffer.from(data.data, 'base64'));
  return file;
};

try {
  mkdirSync(SHOT_DIR, { recursive: true });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok, 20000, 300, 'Chrome 调试端口');
  const target = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    return list.find((item) => item.type === 'page') ?? null;
  }, 10000, 200, '页面 target');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true });
  });
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  await send('Page.enable');
  await send('Runtime.enable');

  const url = `${BASE}/admin?sharecode=${SHARECODE}`;
  /* 先预热托管层：域名实例可能处于冷启动，首个页面请求要等容器起来 */
  await fetch(`${BASE}/api/health?sharecode=${SHARECODE}`, { signal: AbortSignal.timeout(30000) }).catch(() => null);
  await send('Page.navigate', { url });
  await sleep(2500);

  const boot = await evaluate(`({ href: location.href, path: location.pathname, title: document.title, body: document.body.innerText.slice(0, 200) })`);
  results.evidence = { boot };
  assert('O-01', '线上 /admin 可打开且不是托管层错误页', boot.path.startsWith('/admin') && !/链接不完整|403|not found/i.test(boot.body), boot);

  const loginVisible = await waitFor(async () => {
    const state = await evaluate(`(() => {
      const phone = document.querySelector('[data-admin-login-phone]');
      const submit = document.querySelector('[data-admin-login-submit]');
      return phone && submit ? { path: location.pathname, hasPhone: true, title: document.title } : null;
    })()`);
    return state;
  }, 60000, 500, '后台登录页');
  assert('O-02', '未登录访问 /admin 落到独立手机号+密码登录页', loginVisible.path === '/admin/login' && loginVisible.hasPhone, loginVisible);
  assert('O-03', '浏览器标签标题为「AI创作工作栈-管理后台」', loginVisible.title === 'AI创作工作栈-管理后台', { title: loginVisible.title });
  const loginShot = await shot('线上-01-后台登录页.png');

  await evaluate(`(() => {
    const set = (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set(document.querySelector('[data-admin-login-phone]'), ${JSON.stringify(PHONE)});
    set(document.querySelector('[data-admin-login-password]'), ${JSON.stringify(PASSWORD)});
    document.querySelector('[data-admin-login-submit]').click();
    return true;
  })()`);

  /* 登录后轮询：既等 aside 出现，也等首屏数据真正渲染（避免把「加载中…」当成已加载） */
  let home = null;
  const homeDeadline = Date.now() + 45000;
  while (Date.now() < homeDeadline) {
    home = await evaluate(`(() => {
      const aside = document.querySelector('.padmin-root aside');
      return {
        path: location.pathname,
        title: document.title,
        nav: aside ? [...aside.querySelectorAll('a')].map((a) => a.textContent.trim()) : [],
        active: aside ? [...aside.querySelectorAll('.nav-active')].map((a) => a.textContent.trim()) : [],
        rows: document.querySelectorAll('.padmin-root tbody tr').length,
        loading: /加载中/.test(document.body.innerText),
        body: document.body.innerText.slice(0, 300),
        error: document.querySelector('[data-admin-login-error]')?.textContent?.trim() ?? '',
      };
    })()`);
    if (home.nav.length > 0 && home.rows > 0) break;
    if (home.error) break;
    await sleep(700);
  }
  results.evidence.home = home;
  assert('O-04', '手机号+密码登录后进入后台首屏', home.nav.length > 0 && home.path.startsWith('/admin'), { path: home.path, error: home.error });
  assert('O-05', '后台标题仍为「AI创作工作栈-管理后台」', home.title === 'AI创作工作栈-管理后台', { title: home.title });
  assert(
    'O-06',
    '侧栏 5 项且含「创作项目」',
    home.nav.length === 5 && home.nav.includes('创作项目'),
    { nav: home.nav },
  );
  assert(
    'O-07',
    '首屏数据真正渲染完成（概览表格已有行，且不再显示「加载中…」）',
    home.rows >= 1 && home.loading === false,
    { rows: home.rows, loading: home.loading },
  );
  const homeShot = await shot('线上-02-后台首屏.png');

  await evaluate(`(() => { const link = [...document.querySelectorAll('.padmin-root aside a')].find((a) => a.textContent.trim() === '创作项目'); link?.click(); return true; })()`);
  /* 项目列表是异步查询：按行数轮询，避免用固定 sleep 把「渲染慢」误判成「没有数据」 */
  let projects = null;
  const projectDeadline = Date.now() + 30000;
  while (Date.now() < projectDeadline) {
    projects = await evaluate(`(() => {
      const aside = document.querySelector('.padmin-root aside');
      return {
        path: location.pathname,
        active: [...aside.querySelectorAll('.nav-active')].map((a) => a.textContent.trim()),
        rows: document.querySelectorAll('.padmin-root tbody tr').length,
        body: document.body.innerText.slice(0, 300),
      };
    })()`);
    if (projects.rows > 0) break;
    if (/加载失败/.test(projects.body)) break;
    await sleep(600);
  }
  results.evidence.projects = projects;
  assert('O-08', '「创作项目」可进入且当前项高亮', projects.path === '/admin/projects' && JSON.stringify(projects.active) === JSON.stringify(['创作项目']), projects);
  assert('O-09', '项目列表有数据（至少 1 行）', projects.rows >= 1, { rows: projects.rows });
  const projectsShot = await shot('线上-03-创作项目.png');

  results.screenshots = { loginShot, homeShot, projectsShot };
} catch (error) {
  results.fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try { ws?.close(); } catch { /* 忽略 */ }
  try { chrome.kill('SIGKILL'); } catch { /* 忽略 */ }
}

results.summary = {
  total: results.assertions.length,
  passed: results.assertions.filter((item) => item.ok).length,
  failed: results.assertions.filter((item) => !item.ok).length,
  fatal: Boolean(results.fatal),
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
console.log('SUMMARY', JSON.stringify(results.summary));
if (results.summary.failed > 0 || results.fatal) process.exitCode = 1;
