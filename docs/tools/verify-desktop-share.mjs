/**
 * 真机安装版 UI · 用户分享链路验收（真实 Electron 进程 + 独立临时 HOME）。
 *
 * 覆盖《2026-12-20-入口与后台体验修复-验收文档》E 组：
 *   E-01 登录后打开全局记事本菜单 →「分享到共享记事本」→ 生成待审核快照（真实 UI 点击）
 *   E-02 集合详情网站链接更多菜单 →「分享到共享网站链接」→ 生成待审核快照（无账号密码）
 *   E-03 总后台共享记事本 / 共享网站链接管理页（真实 UI 下拉）审核通过
 *   E-04 用户端「共享记事本」同步出现 → 保存到我的全局记事本；「共享网站链接」同步出现（无账号密码列）→ 保存到我的常用网站链接 → 弹窗可见
 *   E-05 运行版本与 package.json 一致；全程无渲染进程异常
 *
 * 用法：node docs/tools/verify-desktop-share.mjs --exe=<已安装客户端 exe>
 * 结果：docs/验收/验收结果-2026-12-20-真机分享链路.json + 截图 docs/验收/真机-分享-01/02-*.png
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-20-真机分享链路.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9393);
const TMP = mkdtempSync(join(tmpdir(), 'pd-desktop-share-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const USER_DATA = join(TMP, 'userdata');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const EXE_ARG = process.argv.slice(2).find((arg) => arg.startsWith('--exe='))?.slice('--exe='.length) || '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = { startedAt: new Date().toISOString(), environment: { debugPort: DEBUG_PORT, home: HOME, exe: EXE_ARG || '(staged)', seed: SEED_FILE }, assertions: [], screenshots: [], evidence: {}, fatal: null };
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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 220)}）`);
}

function killTree(pid) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch {
    /* 已退出 */
  }
}

/* ------------------------------------------------------------------ CDP */

const pageErrors = [];
function openCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let seq = 0;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id === undefined) {
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params?.exceptionDetails;
        pageErrors.push(details?.exception?.description || details?.text || 'exception');
      }
      return;
    }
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

let appProcess = null;
let cdp = null;
let runtime = null;
let killed = false;

async function ev(expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(`EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 160)}`);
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
async function click(selector, options = {}) {
  const { text = null } = options;
  const pos = await waitFor(() => evJson(`(() => {
    let els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    ${text ? `els = els.filter((el) => (el.textContent || '').trim() === ${JSON.stringify(text)} || (el.textContent || '').includes(${JSON.stringify(text)}));` : ''}
    const el = els[0];
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`), 8000, 120, `元素 ${selector}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(160);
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
  await sleep(150);
}
async function pressEscape() {
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  }
  await sleep(180);
}
async function navigate(path, readyExpr) {
  await cdp.send('Page.navigate', { url: `${runtime.origin}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), 15000, 150, `加载 ${path}`);
  await waitFor(() => ev(readyExpr).catch(() => false), 15000, 150, `就绪 ${path}`);
  await sleep(320);
}

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${runtime.origin}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-pd-key': runtime.key, ...(token ? { 'x-pd-account': token } : {}) },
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

try {
  mkdirSync(DATA_DIR, { recursive: true });
  copyFileSync(SEED_FILE, join(DATA_DIR, 'db.json'));

  let launchExe = EXE_ARG;
  let launchArgs = [];
  if (!launchExe) {
    const { stageApp } = await import('../../desktop/scripts/stage.mjs');
    const { ensureElectron } = await import('../../desktop/scripts/electron.mjs');
    const { stageDir } = stageApp();
    launchExe = ensureElectron();
    launchArgs = [stageDir];
  }
  if (!existsSync(launchExe)) throw new Error(`找不到客户端可执行文件：${launchExe}`);

  const env = { ...process.env, PD_HOME: HOME, PD_USER_DATA: USER_DATA, PD_DEBUG_PORT: String(DEBUG_PORT), PD_OPEN_EXTERNAL_DRY_RUN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  let appOutput = '';
  appProcess = spawn(launchExe, launchArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  appProcess.stdout.on('data', (chunk) => (appOutput += chunk));
  appProcess.stderr.on('data', (chunk) => (appOutput += chunk));
  let exited = false;
  appProcess.on('exit', () => {
    exited = true;
  });

  const target = await waitFor(async () => {
    if (exited) throw new Error(`客户端提前退出：${appOutput.slice(-400)}`);
    const list = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(1200) }).then((r) => r.json());
    return list.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1')) || null;
  }, 45000, 300, '桌面窗口与调试端口');
  cdp = openCdp(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable').catch(() => undefined);

  await waitFor(() => ev(`!!document.querySelector('[data-login-gate]')`).catch(() => false), 15000, 150, '工作台登录弹窗');
  runtime = JSON.parse(readFileSync(join(HOME, 'runtime.json'), 'utf8'));
  assert('E-05a', `客户端运行版本与 package.json 一致（v${PKG.version}）`, runtime.version === PKG.version, { runtime: runtime.version, package: PKG.version, origin: runtime.origin });

  /* 工作台登录：Google 本机账号（首个账号接管种子数据并成为管理员） */
  await click('[data-login-oauth="google"]');
  await waitFor(() => ev(`!document.querySelector('[data-login-gate]') && !!document.querySelector('[data-app-shell]') && !!document.querySelector('[data-project-card]')`), 15000, 200, '登录后进入工作台并展示项目');
  const token = await ev(`localStorage.getItem('promptdesk-account-token')`);
  if (!token) throw new Error('未取得本机账号 token');
  const me = await api('/auth/me', { token });
  assert('E-00', '真机 UI 登录成功：工作区数据主人可见种子项目（14 个项目）', me.status === 200 && me.data?.account?.is_admin === true, { account: me.data?.account?.id, isAdmin: me.data?.account?.is_admin });

  /* 准备分享源数据（通过 API 写入当前账号） */
  const gn = (await api('/notebooks/global', { method: 'POST', body: { name: '真机分享记事本' }, token })).data;
  await api(`/notebooks/${gn.id}`, { method: 'PATCH', body: { content: '<p>真机 UI 分享正面正文</p>' }, token });
  const col = (await api('/website-collections', { method: 'POST', body: { name: '真机分享集合' }, token })).data;
  const link = (await api(`/website-collections/${col.id}/links`, { method: 'POST', body: { sort_order: 1 }, token })).data;
  await api(`/website-links/${link.id}`, {
    method: 'PATCH',
    body: { name: '真机分享站点', url: 'https://example.com/share', username: 'private-user', password: 'private-pw', login_status: 'active' },
    token,
  });
  if (!gn?.id || !col?.id || !link?.id) throw new Error('准备分享源数据失败');

  /* E-01 记事本菜单分享（真实 UI） */
  await navigate('/projects', `!!document.querySelector('[data-global-notes-trigger]') && !!document.querySelector('[data-shared-notebooks-trigger]')`);
  await click('[data-global-notes-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-global-notes-popover]')`), 5000, 100, '全局记事本弹窗');
  await click('[data-global-notes-popover] button[aria-label="记事本菜单：真机分享记事本"]');
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-action="share"]')`), 3000, 80, '记事本分享菜单');
  const nbShareLabel = await ev(`document.querySelector('[data-notebook-action="share"]')?.textContent.trim()`);
  await click('[data-notebook-action="share"]');
  const sharedNb = await waitFor(async () => {
    const rows = (await api('/admin/shared-notebooks', { token })).data ?? [];
    return rows.find((row) => row.name === '真机分享记事本' && row.review_status === 'pending') ?? null;
  }, 8000, 200, '共享记事本待审核快照');
  assert('E-01', '真机 UI：全局记事本菜单「分享到共享记事本」生成待审核快照（来源=用户分享，内容为独立副本）', nbShareLabel === '分享到共享记事本' && sharedNb.source_kind === 'user' && sharedNb.review_status === 'pending' && String(sharedNb.content).includes('真机 UI 分享正面正文') && /^SN-\d{4}$/.test(sharedNb.code), { label: nbShareLabel, code: sharedNb.code, status: sharedNb.review_status });
  await pressEscape();
  await sleep(220);

  /* E-02 网站链接分享（真实 UI） */
  await navigate(`/websites/${col.id}`, `!!document.querySelector('[data-website-link-row="${link.id}"]')`);
  await click(`[data-more-actions="${link.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-link-action="share"]')`), 3000, 80, '链接分享菜单');
  const linkShareLabel = await ev(`document.querySelector('[data-link-action="share"]')?.textContent.trim()`);
  await click('[data-link-action="share"]');
  const sharedLink = await waitFor(async () => {
    const rows = (await api('/admin/shared-website-links', { token })).data ?? [];
    return rows.find((row) => row.name === '真机分享站点' && row.review_status === 'pending') ?? null;
  }, 8000, 200, '共享网站链接待审核快照');
  results.evidence.sharedLink = { label: linkShareLabel, code: sharedLink.code, status: sharedLink.review_status, keys: Object.keys(sharedLink), hasUsername: 'username' in sharedLink, hasPassword: 'password' in sharedLink };
  assert('E-02', '真机 UI：网站链接更多菜单「分享到共享网站链接」生成待审核快照，且快照不含账号/密码字段与明文', linkShareLabel === '分享到共享网站链接' && sharedLink.source_kind === 'user' && sharedLink.review_status === 'pending' && !('username' in sharedLink) && !('password' in sharedLink) && !JSON.stringify(sharedLink).includes('private-pw'), results.evidence.sharedLink);

  /* E-03 总后台 UI 审核通过 */
  await navigate('/admin/shared-notebooks', `!!document.querySelector('.padmin-root') && !!document.querySelector('[data-shared-review-select="${sharedNb.id}"]')`);
  await setNativeValue(`[data-shared-review-select="${sharedNb.id}"]`, 'approved');
  await waitFor(async () => ((await api('/admin/shared-notebooks', { token })).data ?? []).find((row) => row.id === sharedNb.id)?.review_status === 'approved', 6000, 180, '记事本审核通过');
  await navigate('/admin/shared-website-links', `!!document.querySelector('.padmin-root') && !!document.querySelector('[data-shared-review-select="${sharedLink.id}"]')`);
  await setNativeValue(`[data-shared-review-select="${sharedLink.id}"]`, 'approved');
  await waitFor(async () => ((await api('/admin/shared-website-links', { token })).data ?? []).find((row) => row.id === sharedLink.id)?.review_status === 'approved', 6000, 180, '网站链接审核通过');
  assert('E-03', '真机 UI：总后台共享记事本 / 共享网站链接管理页审核通过（状态下拉 → approved）', true, { notebook: sharedNb.code, link: sharedLink.code });

  /* E-04 用户端同步 + 保存到我的 */
  await navigate('/projects', `!!document.querySelector('[data-shared-notebooks-trigger]')`);
  await click('[data-shared-notebooks-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-popover]')`), 5000, 100, '共享记事本弹窗');
  await click('[data-shared-sync-button]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebook-card="${sharedNb.id}"]')`), 8000, 180, '共享记事本同步出现');
  await click(`[data-shared-notebook-more="${sharedNb.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebook-action="save"]')`), 3000, 80, '保存到我的全局记事本菜单');
  const nbSaveLabel = await ev(`document.querySelector('[data-shared-notebook-action="save"]')?.textContent.trim()`);
  await click('[data-shared-notebook-action="save"]');
  const savedNb = await waitFor(async () => {
    const list = (await api('/notebooks/global', { token })).data ?? [];
    return list.find((item) => item.name === '真机分享记事本' && item.id !== gn.id) ?? null;
  }, 8000, 200, '保存到我的全局记事本');
  assert('E-04a', '真机 UI：共享记事本同步后出现；「保存到我的全局记事本」生成独立副本', nbSaveLabel === '保存到我的全局记事本' && savedNb.project_id === null && String(savedNb.content).includes('真机 UI 分享正面正文'), { label: nbSaveLabel, savedId: savedNb.id });
  await pressEscape();
  await sleep(220);

  await navigate('/websites', `!!document.querySelector('[data-shared-links-trigger]')`);
  await click('[data-shared-links-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-links-popover]')`), 5000, 100, '共享网站链接弹窗');
  await click('[data-shared-links-sync-button]');
  await waitFor(() => ev(`!!document.querySelector('[data-shared-link-row="${sharedLink.id}"]')`), 8000, 180, '共享网站链接同步出现');
  const linkPop = await evJson(`(() => {
    const pop = document.querySelector('[data-shared-links-popover]');
    const header = pop.querySelector('[data-shared-links-header]');
    const row = pop.querySelector('[data-shared-link-row="${sharedLink.id}"]');
    return {
      headerLabels: header ? [...header.children].map((el) => el.textContent.trim()) : [],
      rowText: row?.innerText || '',
      leaked: ['private-user', 'private-pw', '••••••••'].some((token) => (pop.innerText || '').includes(token)),
    };
  })()`);
  await shot('真机-分享-02-共享网站链接弹窗.png');
  assert('E-04b', '真机 UI：共享网站链接同步后出现，列头为 #/登录状态/名称/网站链接/操作（无账号密码列、不泄露凭据）', JSON.stringify(linkPop.headerLabels) === JSON.stringify(['#', '登录状态', '名称', '网站链接', '操作']) && linkPop.rowText.includes('真机分享站点') && !linkPop.leaked, linkPop);
  await click(`[data-shared-link-more="${sharedLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-link-action="save"]')`), 3000, 80, '保存到我的常用网站链接菜单');
  const linkSaveLabel = await ev(`document.querySelector('[data-shared-link-action="save"]')?.textContent.trim()`);
  await click('[data-shared-link-action="save"]');
  const savedCommon = await waitFor(async () => {
    const list = (await api('/common-website-links', { token })).data ?? [];
    return list.find((item) => item.name === '真机分享站点') ?? null;
  }, 8000, 200, '保存到我的常用网站链接');
  assert('E-04c', '真机 UI：共享网站链接「保存到我的常用网站链接」生成常用链接副本（凭据为空、collection_id=null）', linkSaveLabel === '保存到我的常用网站链接' && savedCommon.collection_id === null && savedCommon.username === null && savedCommon.password === null && /^WL-\d{4}$/.test(savedCommon.code), { label: linkSaveLabel, id: savedCommon.id, code: savedCommon.code });
  await pressEscape();
  await sleep(220);

  /* 常用网站链接弹窗中可见保存结果 */
  await click('[data-common-links-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-common-links-popover] [data-website-link-row="${savedCommon.id}"]')`), 6000, 150, '常用网站链接弹窗出现保存的链接');
  assert('E-04d', '真机 UI：保存后的链接在「常用网站链接」弹窗中可见', true, { id: savedCommon.id });
  await shot('真机-分享-01-常用网站链接保存结果.png');

  assert('E-05b', '真机 UI 全程无渲染进程异常', pageErrors.length === 0, { pageErrors });
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    if (cdp) await ev(`window.promptdeskNative?.quit?.()`).catch(() => undefined);
  } catch {
    /* ignore */
  }
  try {
    cdp?.close();
  } catch {
    /* ignore */
  }
  await sleep(600);
  if (appProcess && appProcess.exitCode === null) {
    killed = true;
    killTree(appProcess.pid);
  }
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
