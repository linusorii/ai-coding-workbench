/**
 * 客户端「退出登录」二次确认真机验收（staged Electron + CDP）。
 *
 * 对应 docs/验收/2026-12-21-退出登录二次确认-验收文档.md 的 SO-01 ~ SO-07：
 *   SO-01 本机账号菜单有「退出登录」，且排在「检查更新」之后
 *   SO-02 点击后出现二次确认，文案含三要素（不删数据 / 同一账号重登 / 换账号只看自己）与当前邮箱
 *   SO-03 「取消」不退出：弹窗关闭、token 不变、仍在工作台
 *   SO-04 「退出登录」后出现登录门槛，本地 token 被清除
 *   SO-05 用同一账号重新登录：项目数与提示词数与退出前一致
 *   SO-06 换另一个账号登录：看不到原账号的项目；原账号数据仍在
 *   SO-07 全流程无渲染进程异常
 *
 * 用法：node docs/tools/verify-signout.mjs（需先 npm run build）
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';
import { stageApp } from '../../desktop/scripts/stage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-21-退出登录.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9399);
const SEED = join(ROOT, 'data', 'backups', 'db-2026-12-18.json');
const TMP = mkdtempSync(join(tmpdir(), 'pd-signout-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const USER_DATA = join(TMP, 'userdata');

const results = { suite: 'signout', assertions: [], evidence: {}, fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}  ${detail ? JSON.stringify(detail).slice(0, 260) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(DATA_DIR, { recursive: true });
if (existsSync(SEED)) copyFileSync(SEED, join(DATA_DIR, 'db.json'));

const { stageDir } = stageApp();
const exe = ensureElectron();
const env = { ...process.env, PD_HOME: HOME, PD_NO_BROWSER: '1', PD_DEBUG_PORT: String(DEBUG_PORT), PD_USER_DATA: USER_DATA };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, [stageDir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const logs = [];
child.stdout.on('data', (c) => logs.push(String(c)));
child.stderr.on('data', (c) => logs.push(String(c)));

let ws = null;
let seq = 0;
const pending = new Map();
const pageErrors = [];
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`CDP 超时：${method}`));
    }, 25000);
  });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval 失败');
  return r.result?.value;
};
const waitFor = async (fn, timeout, step, label) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await sleep(step);
  }
};
/** 真实鼠标点击：Radix 的 trigger / item 监听 pointerdown，element.click() 打不开 */
const clickAt = async (selector) => {
  const box = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  if (!box) return false;
  const base = { x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base, buttons: 0 });
  return true;
};
/** 指针序列点击：用真实事件驱动 Radix 菜单项（不可用 element.click() 代替） */
const radixClick = async (selector) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const base = { bubbles: true, cancelable: true, view: window, button: 0, clientX: Math.round(rect.left + rect.width / 2), clientY: Math.round(rect.top + rect.height / 2) };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', base));
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
    return true;
  })()`);
/** 该点命中的最上层元素是否属于它（判断是否被遮挡） */
const hitSelf = async (selector) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const point = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(rect.height / 2, 60));
    return Boolean(point && (el === point || el.contains(point)));
  })()`);

const TOKEN_KEY = 'promptdesk-account-token';
const token = () => ev(`localStorage.getItem(${JSON.stringify(TOKEN_KEY)})`);

/** 页面内直接调接口（带当前 token），用于取真实数据量与校验数据归属 */
const apiGet = async (path, withToken = true) =>
  ev(`(async () => {
    const t = ${withToken ? `localStorage.getItem(${JSON.stringify(TOKEN_KEY)}) || ''` : "''"};
    const res = await fetch('/api${path}', { headers: { 'Content-Type': 'application/json', 'x-pd-account': t } });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  })()`);

/** 统计当前账号的项目数与提示词总数（走真实接口，不读页面文字） */
const counts = async () =>
  ev(`(async () => {
    const t = localStorage.getItem(${JSON.stringify(TOKEN_KEY)}) || '';
    const h = { 'Content-Type': 'application/json', 'x-pd-account': t };
    const projects = await (await fetch('/api/projects', { headers: h })).json().catch(() => []);
    const list = Array.isArray(projects) ? projects : [];
    const promptCounts = await Promise.all(list.map(async (p) => {
      const rows = await (await fetch('/api/projects/' + p.id + '/prompts', { headers: h })).json().catch(() => []);
      return Array.isArray(rows) ? rows.length : 0;
    }));
    return { projects: list.length, prompts: promptCounts.reduce((a, b) => a + b, 0) };
  })()`);

const loginAs = async (email) => {
  const result = await ev(`(async () => {
    const codeRes = await fetch('/api/auth/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ${JSON.stringify(email)} }) });
    const codeData = await codeRes.json().catch(() => ({}));
    const res = await fetch('/api/auth/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ${JSON.stringify(email)}, code: codeData.code }) });
    const data = await res.json().catch(() => ({}));
    if (data.token) localStorage.setItem(${JSON.stringify(TOKEN_KEY)}, data.token);
    return { email: ${JSON.stringify(email)}, status: res.status, hasToken: Boolean(data.token), account: data.account?.email ?? null };
  })()`);
  await send('Page.reload', { ignoreCache: true });
  await sleep(2800);
  await waitFor(() => ev(`!!document.querySelector('[data-account-menu]')`), 30000, 400, '账号菜单');
  return result;
};

try {
  await waitFor(
    async () => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find((t) => t.type === 'page') ?? null,
    45000,
    400,
    'Electron 渲染进程',
  );
  const target = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find((t) => t.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.addEventListener('open', ok, { once: true });
    ws.addEventListener('error', no, { once: true });
  });
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params?.exceptionDetails?.text ?? 'exception');
    if (!m.id) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await sleep(2500);

  /* 前置：种子库是「有数据、无账号」的旧库，首个登录者接管数据 */
  const first = await loginAs('owner@example.com');
  assert('SO-00', '前置：本机账号登录后进入工作台', first.hasToken === true, first);
  const baseline = await counts();
  results.evidence.baseline = baseline;
  assert('SO-00a', '前置：种子数据已被该账号接管（项目数 > 0）', baseline.projects > 0, baseline);

  /* ---------------- SO-01：菜单项存在且位于「检查更新」之后 ---------------- */
  await clickAt('[data-account-menu]');
  await waitFor(() => ev(`document.querySelectorAll('[data-account-menu] ~ * [role="menuitem"], [role="menuitem"]').length > 0`), 8000, 200, '账号菜单展开');
  await sleep(400);
  const menu = await ev(`(() => {
    const items = [...document.querySelectorAll('[role="menuitem"]')].filter((i) => i.closest('[data-radix-menu-content], [role="menu"]'));
    const order = items.map((i) => (i.hasAttribute('data-signout') ? 'signout' : i.hasAttribute('data-update-check') ? 'update' : (i.textContent || '').trim()));
    const signout = items.find((i) => i.hasAttribute('data-signout'));
    return {
      order,
      hasSignout: Boolean(signout),
      signoutLabel: signout ? (signout.textContent || '').trim() : null,
      updateIndex: order.indexOf('update'),
      signoutIndex: order.indexOf('signout'),
    };
  })()`);
  results.evidence.menu = menu;
  assert(
    'SO-01',
    '本机账号菜单包含「退出登录」，且排在「检查更新」之后',
    menu.hasSignout &&
      menu.signoutLabel === '退出登录' &&
      menu.updateIndex >= 0 &&
      menu.signoutIndex === menu.order.length - 1 &&
      menu.signoutIndex > menu.updateIndex,
    menu,
  );

  /* ---------------- SO-02：二次确认弹窗与文案三要素 ---------------- */
  await radixClick('[data-signout]');
  await waitFor(() => ev(`!!document.querySelector('[data-signout-confirm]')`), 8000, 200, '退出确认弹窗');
  await sleep(400);
  const dialog = await ev(`(() => {
    const el = document.querySelector('[data-signout-confirm]');
    if (!el) return null;
    const text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    return {
      role: el.getAttribute('role'),
      z: Number(getComputedStyle(el).zIndex) || 0,
      text,
      account: (el.querySelector('[data-signout-account]')?.textContent || '').trim(),
      hasSaveLine: text.includes('退出不会删除任何数据'),
      hasSameAccountLine: text.includes('同一个账号重新登录'),
      hasSwitchLine: text.includes('只会看到那个账号自己的内容'),
      hasCancel: Boolean(el.querySelector('[data-signout-cancel]')),
      hasConfirm: Boolean(el.querySelector('[data-signout-confirm-action]')),
    };
  })()`);
  const dialogHit = await hitSelf('[data-signout-confirm]');
  results.evidence.dialog = { ...dialog, hitSelf: dialogHit };
  assert(
    'SO-02',
    '二次确认弹窗说明必要性：不删数据 / 需同一账号重登 / 换账号只看到自己，并显示当前账号',
    Boolean(dialog) &&
      dialog.role === 'alertdialog' &&
      dialog.hasSaveLine &&
      dialog.hasSameAccountLine &&
      dialog.hasSwitchLine &&
      dialog.account === 'owner@example.com' &&
      dialog.hasCancel &&
      dialog.hasConfirm &&
      dialogHit === true &&
      dialog.z > 0,
    { ...dialog, hitSelf: dialogHit },
  );

  /* ---------------- SO-03：「取消」不退出 ---------------- */
  const tokenBefore = await token();
  await radixClick('[data-signout-cancel]');
  await sleep(800);
  const afterCancel = await ev(`({
    dialogGone: !document.querySelector('[data-signout-confirm]'),
    gate: !!document.querySelector('[data-login-gate]'),
  })`);
  const tokenAfterCancel = await token();
  assert(
    'SO-03',
    '点「取消」后弹窗关闭，仍处于登录态（token 未变、无登录门槛）',
    afterCancel.dialogGone && !afterCancel.gate && tokenAfterCancel === tokenBefore && Boolean(tokenAfterCancel),
    { ...afterCancel, tokenSame: tokenAfterCancel === tokenBefore },
  );

  /* ---------------- SO-04：确认退出 → 登录门槛，token 清除 ---------------- */
  await clickAt('[data-account-menu]');
  await waitFor(() => ev(`!!document.querySelector('[data-signout]')`), 8000, 200, '账号菜单再次展开');
  await sleep(300);
  await radixClick('[data-signout]');
  await waitFor(() => ev(`!!document.querySelector('[data-signout-confirm-action]')`), 8000, 200, '退出确认弹窗');
  await sleep(300);
  await radixClick('[data-signout-confirm-action]');
  await waitFor(() => ev(`!!document.querySelector('[data-login-gate]')`), 15000, 250, '登录门槛');
  await sleep(500);
  const afterSignOut = await ev(`({
    gate: !!document.querySelector('[data-login-gate]'),
    gateRole: document.querySelector('[data-login-gate]')?.getAttribute('role') ?? null,
    dialogGone: !document.querySelector('[data-signout-confirm]'),
    token: localStorage.getItem(${JSON.stringify(TOKEN_KEY)}),
  })`);
  results.evidence.afterSignOut = afterSignOut;
  assert(
    'SO-04',
    '确认退出后弹窗关闭、出现不可关闭的登录门槛，本地会话 token 已清除',
    afterSignOut.gate && afterSignOut.dialogGone && afterSignOut.token === null,
    afterSignOut,
  );

  /* ---------------- SO-05：同一账号重新登录，数据回来 ---------------- */
  const relogin = await loginAs('owner@example.com');
  await waitFor(() => ev(`!document.querySelector('[data-login-gate]')`), 30000, 300, '登录门槛消失');
  const afterRelogin = await counts();
  results.evidence.afterRelogin = afterRelogin;
  assert(
    'SO-05',
    '用同一账号重新登录后，项目数与提示词数与退出前完全一致',
    relogin.hasToken === true &&
      afterRelogin.projects === baseline.projects &&
      afterRelogin.prompts === baseline.prompts,
    { baseline, afterRelogin },
  );

  /* ---------------- SO-06：换另一个账号，看不到原账号数据 ---------------- */
  const other = await loginAs('other.user@example.com');
  await waitFor(() => ev(`!document.querySelector('[data-login-gate]')`), 30000, 300, '登录门槛消失（新账号）');
  const otherCounts = await counts();
  const otherUi = await ev(`(() => document.body.innerText.includes('还没有项目'))()`);
  results.evidence.otherAccount = { ...other, counts: otherCounts, emptyHint: otherUi };
  assert(
    'SO-06a',
    '换另一个账号登录后看不到原账号的项目（0 个项目，页面提示还没有项目）',
    other.hasToken === true && otherCounts.projects === 0 && otherCounts.prompts === 0 && otherUi === true,
    { counts: otherCounts, emptyHint: otherUi },
  );

  const back = await loginAs('owner@example.com');
  const backCounts = await counts();
  assert(
    'SO-06b',
    '原账号数据未被退出与换账号影响：重新登录后项目数与提示词数不变',
    back.hasToken === true && backCounts.projects === baseline.projects && backCounts.prompts === baseline.prompts,
    { baseline, backCounts },
  );

  /* ---------------- SO-07：无渲染进程异常 ---------------- */
  assert('SO-07', '全流程无渲染进程异常', pageErrors.length === 0, { pageErrors });
} catch (cause) {
  results.fatal = cause instanceof Error ? cause.message : String(cause);
  console.log('FATAL', results.fatal);
  if (logs.length) console.log('HOST LOG TAIL\n' + logs.join('').split('\n').slice(-25).join('\n'));
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  child.kill();
  const passed = results.assertions.filter((a) => a.ok).length;
  results.summary = { total: results.assertions.length, passed };
  writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\n${passed}/${results.assertions.length} 通过${results.fatal ? '（有致命错误）' : ''}`);
  console.log('结果：' + OUT);
  if (results.fatal || passed !== results.assertions.length) process.exitCode = 1;
}
