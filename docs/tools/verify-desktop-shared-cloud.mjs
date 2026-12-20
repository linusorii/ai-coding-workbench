/**
 * 桌面客户端「共享池直连线上」真机验收（staged Electron + CDP）。
 *
 * 验的是用户明确的产品边界：只有共享记事本 / 共享网站链接上云，其余数据留在本机。
 *   S-01 共享记事本弹窗出现云端账号登录条（桌面端才有）
 *   S-02 用线上账号（手机号+密码）登录成功，登录条显示账号名
 *   S-03 从本地记事本菜单分享 → 线上后台**新增**一条 pending 快照（按分享前后差集精确锁定）
 *   S-04 全流程无渲染进程异常
 *   S-05 线上后台审核通过（approved）
 *   S-06 客户端同步后，共享记事本弹窗出现该条（数据来自线上共享池）
 *   S-07 「保存到我的全局记事本」把云端内容落到本地库（本地记事本 +1）
 *
 * 用法：node docs/tools/verify-desktop-shared-cloud.mjs
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';
import { stageApp } from '../../desktop/scripts/stage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-20-客户端共享直连.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9398);
const CLOUD = JSON.parse(readFileSync(join(ROOT, 'product.json'), 'utf8')).cloud;
const TMP = mkdtempSync(join(tmpdir(), 'pd-dsc-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const USER_DATA = join(TMP, 'userdata');
const SEED = join(ROOT, 'data', 'backups', 'db-2026-12-18.json');
const PHONE = '16657165727';
const PASSWORD = 'lw123456@';

const results = { suite: 'desktop-shared-cloud', assertions: [], evidence: {}, fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}  ${detail ? JSON.stringify(detail).slice(0, 220) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync(DATA_DIR, { recursive: true });
if (existsSync(SEED)) copyFileSync(SEED, join(DATA_DIR, 'db.json'));

const { stageDir } = stageApp();
const exe = ensureElectron();
const env = { ...process.env, PD_HOME: HOME, PD_NO_BROWSER: '1', PD_DEBUG_PORT: String(DEBUG_PORT), PD_USER_DATA: USER_DATA };
/* Electron 若带着 ELECTRON_RUN_AS_NODE 启动会退化成纯 Node（连 WebContentsView 都没有） */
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
/**
 * 真实鼠标点击（CDP Input）：Radix 的 DropdownMenuTrigger 监听 pointerdown，
 * `element.click()` 只派发 click，菜单不会打开——必须走真实指针事件链。
 */
const clickAt = async (selector) => {
  const box = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  if (!box) return false;
  const base = { x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 };
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base, buttons: 0 });
  return true;
};

const cloud = async (path, init = {}) => {
  const token = results.evidence.cloudToken;
  const url = `${CLOUD.baseUrl}${path}${path.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(CLOUD.shareCode)}`;
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-pd-account': token } : {}), ...(init.headers || {}) },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

let snapshot = null;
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

  /* 本机存在账号会话时先登录本地账号，才能在 /projects 看到记事本 */
  await sleep(2500);
  /* 本地账号用邮箱验证码登录：种子数据由首个非内置账号接管（内置管理员看不到种子项目） */
  const localLogin = await ev(`(async () => {
    const codeRes = await fetch('/api/auth/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com' }) });
    const codeData = await codeRes.json().catch(() => ({}));
    const res = await fetch('/api/auth/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', code: codeData.code }) });
    const data = await res.json().catch(() => ({}));
    if (data.token) localStorage.setItem('promptdesk-account-token', data.token);
    return { status: res.status, hasToken: Boolean(data.token), name: data.account?.name ?? '' };
  })()`);
  await send('Page.reload', { ignoreCache: true });
  await sleep(2800);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-trigger]')`), 30000, 400, '顶栏共享记事本入口');
  assert('S-00', '桌面客户端本地账号登录后进入工作台', localLogin.hasToken === true, localLogin);

  await ev(`document.querySelector('[data-shared-notebooks-trigger]')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-popover]')`), 10000, 200, '共享记事本弹窗');
  const bar = await ev(`(() => {
    const pop = document.querySelector('[data-shared-notebooks-popover]');
    return {
      hasLoginBar: !!document.querySelector('[data-shared-cloud-bar]'),
      hasLoginButton: !!document.querySelector('[data-shared-cloud-login]'),
      text: pop ? pop.innerText.replace(/\\s+/g, ' ').trim().slice(0, 140) : '',
    };
  })()`);
  results.evidence.bar = bar;
  assert(
    'S-01',
    '客户端共享弹窗没有任何登录入口，也没有身份错误提示（进工作台即视为已登录）',
    bar.hasLoginBar === false &&
      bar.hasLoginButton === false &&
      !bar.text.includes('登录云端账号') &&
      !bar.text.includes('尚未就绪'),
    bar,
  );

  /* 云端管理员会话只用于验收读取后台（客户端自身不登录） */
  const adminLogin = await cloud('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify({ account: PHONE, password: PASSWORD }),
  });
  results.evidence.cloudToken = adminLogin.body?.token ?? '';
  const accountsBefore = await cloud('/api/admin/accounts');
  const deviceBefore = (Array.isArray(accountsBefore.body) ? accountsBefore.body : []).filter((row) => row.provider === 'device');
  const beforeRows0 = await cloud('/api/admin/shared-notebooks');
  const beforeIds0 = new Set((Array.isArray(beforeRows0.body) ? beforeRows0.body : []).map((row) => row.id));
  results.evidence.before = { deviceAccounts: deviceBefore.length, sharedRows: beforeIds0.size };
  assert('S-02', '验收前置：云端管理员会话可用（仅验收读取后台，客户端不登录）', Boolean(results.evidence.cloudToken), { hasToken: Boolean(results.evidence.cloudToken) });

  /* 从本地记事本菜单分享：记事本在项目详情页（种子库项目 12 有记事本） */
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(400);
  await ev(`location.href = '/projects/12'`);
  await waitFor(() => ev(`location.pathname === '/projects/12' && !!document.querySelector('[data-notebooks-bar]')`), 25000, 400, '项目详情页');
  await sleep(800);
  const opened = await ev(`(() => {
    const btn = document.querySelector('button[aria-label^="记事本菜单"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-action="share"]')`), 6000, 150, '记事本分享菜单项');
  /* 分享前记录线上后台已有 id 与本地全局记事本数量：分享后按差集精确锁定本次新增，不受历史数据干扰 */
  const beforeIds = beforeIds0;
  /* 本地全局记事本计数：必须带账号会话头，裸 fetch 会 401 而读成 0 */
  const countLocalNotes =
    `(async () => {
      const res = await fetch('/api/notebooks/global', { headers: { 'x-pd-account': localStorage.getItem('promptdesk-account-token') || '' } });
      if (!res.ok) return { status: res.status, count: null };
      const rows = await res.json().catch(() => null);
      return { status: res.status, count: Array.isArray(rows) ? rows.length : null };
    })()`;
  const localNotesBefore = await ev(countLocalNotes);
  await ev(`document.querySelector('[data-notebook-action="share"]')?.click()`);
  const toastText = await waitFor(
    async () => ev(`(() => { const t = document.querySelector('[data-sonner-toast]'); return t ? t.innerText.replace(/\\s+/g, ' ').trim() : null; })()`),
    20000,
    300,
    '分享结果提示',
  );
  const adminList = await cloud('/api/admin/shared-notebooks');
  const rows = Array.isArray(adminList.body) ? adminList.body : [];
  const created = rows.filter((row) => !beforeIds.has(row.id));
  snapshot = created[0] ?? null;
  results.evidence.share = {
    opened,
    toastText,
    adminCount: rows.length,
    created: created.map((row) => ({ code: row.code, name: row.name, review: row.review_status })),
    localNotesBefore,
  };
  assert(
    'S-03',
    '本地记事本分享后，线上后台新增一条待审核快照（code/名称/状态）',
    Boolean(snapshot) && snapshot.review_status === 'pending' && toastText.includes('已提交分享'),
    results.evidence.share,
  );
  const accountsAfter = await cloud('/api/admin/accounts');
  const deviceAfter = (Array.isArray(accountsAfter.body) ? accountsAfter.body : []).filter((row) => row.provider === 'device');
  results.evidence.deviceAccounts = { before: deviceBefore.length, after: deviceAfter.length, sample: deviceAfter.slice(-1)[0] ?? null };
  /* 影子账号可能在弹窗自动同步时就已建立，因此按「与本机本地账号同名」判定，而不是按数量差 */
  const mineDevice = deviceAfter.filter((row) => row.display_name === (localLogin.name || ''));
  results.evidence.deviceAccountMine = mineDevice;
  assert(
    'S-03b',
    '云端存在与本地账号对应的设备影子账号（provider=device、普通租户，不是管理员），用户无需登录',
    deviceAfter.length >= 1 &&
      mineDevice.length >= 1 &&
      mineDevice.every((row) => row.provider === 'device' && row.account_type !== 'platform'),
    { localName: localLogin.name, mine: mineDevice, total: deviceAfter.length },
  );
  assert('S-04', '全流程无渲染进程异常', pageErrors.length === 0, { pageErrors });

  /* S-05：线上后台审核通过 */
  const approved = snapshot
    ? await cloud(`/api/admin/shared-notebooks/${snapshot.id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'approved' }) })
    : { status: 0, body: null };
  assert(
    'S-05',
    '线上后台把该快照审核通过（approved）',
    approved.status === 200 && approved.body?.review_status === 'approved',
    { status: approved.status, review: approved.body?.review_status },
  );

  /* S-06：客户端回到工作台 → 打开共享记事本 → 同步 → 出现该条 */
  await ev(`location.href = '/projects'`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-trigger]')`), 30000, 400, '顶栏共享记事本入口');
  await sleep(700);
  await ev(`document.querySelector('[data-shared-notebooks-trigger]')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-sync-button]')`), 10000, 200, '共享弹窗同步按钮');
  await ev(`document.querySelector('[data-shared-sync-button]')?.click()`);
  const synced = await waitFor(
    async () =>
      ev(`(() => {
        const card = document.querySelector('[data-shared-notebook-card="${snapshot?.id ?? ''}"]');
        return card ? { text: card.innerText.replace(/\\s+/g, ' ').trim().slice(0, 80) } : null;
      })()`),
    35000,
    400,
    '共享记事本同步出现',
  ).catch(() => null);
  assert('S-06', '客户端同步后，共享记事本弹窗出现该条（数据来自线上共享池）', Boolean(synced), { synced });

  /* S-07：保存到我的全局记事本 → 本地库新增一条 */
  let localNotesAfter = null;
  if (synced) {
    const menuOpened = await clickAt(`[data-shared-notebook-more="${snapshot.id}"]`);
    await waitFor(() => ev(`!!document.querySelector('[data-shared-notebook-action="save"]')`), 8000, 150, '保存到我的菜单项');
    const saveClicked = await clickAt('[data-shared-notebook-action="save"]');
    results.evidence.saveClick = { menuOpened, saveClicked };
    const saveToast = await waitFor(
      async () =>
        ev(`(() => {
          const texts = [...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText.replace(/\\s+/g, ' ').trim());
          return texts.find((text) => text.includes('已保存到我的全局记事本')) ?? null;
        })()`),
      20000,
      300,
      '保存结果提示',
    ).catch(() => null);
    const after = await ev(countLocalNotes);
    localNotesAfter = { saveToast, status: after.status, count: after.count };
  }
  results.evidence.save = { localNotesBefore, localNotesAfter };
  assert(
    'S-07',
    '「保存到我的全局记事本」把云端内容落到本地库（本地记事本数量 +1）',
    Boolean(localNotesAfter?.saveToast) &&
      typeof localNotesAfter?.count === 'number' &&
      typeof localNotesBefore?.count === 'number' &&
      localNotesAfter.count === localNotesBefore.count + 1,
    results.evidence.save,
  );

  /* S-09：卡片样式与全局记事本一致——只有一个标题 + 更多操作下拉，没有来源标签/摘要/code 行 */
  const cardStyle = await ev(`(() => {
    const card = document.querySelector('[data-shared-notebook-card]');
    if (!card) return null;
    const buttons = [...card.querySelectorAll('button')];
    const style = getComputedStyle(card);
    return {
      buttonCount: buttons.length,
      titleText: (buttons[0]?.getAttribute('title') || buttons[0]?.innerText || '').trim(),
      hasMore: !!card.querySelector('[data-shared-notebook-more]'),
      hasSourceTag: !!card.querySelector('[data-shared-source]'),
      text: card.innerText.replace(/\\s+/g, ' ').trim(),
      fontSize: style.fontSize,
      height: Math.round(card.getBoundingClientRect().height),
      radius: style.borderRadius,
    };
  })()`);
  results.evidence.cardStyle = cardStyle;
  assert(
    'S-09',
    '共享记事本卡片与全局记事本同款：仅标题 + 更多操作下拉（无查看按钮/来源标签/摘要/code 行）',
    Boolean(cardStyle) &&
      cardStyle.buttonCount === 2 &&
      cardStyle.hasMore === true &&
      cardStyle.hasSourceTag === false &&
      cardStyle.fontSize === '12px' &&
      !cardStyle.text.includes('SN-') &&
      cardStyle.height <= 34,
    cardStyle,
  );

  /* S-08：刷新（等价重启渲染进程，localStorage 保留）后仍然免登录可用 */
  const tokenBeforeReload = await ev(`Object.keys(localStorage).some((key) => key.startsWith('promptdesk.shared-cloud-token.v2.'))`);
  await send('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`!!document.querySelector('[data-shared-notebooks-trigger]')`), 30000, 400, '刷新后工作台');
  await sleep(900);
  await ev(`document.querySelector('[data-shared-notebooks-trigger]')?.click()`);
  await waitFor(() => ev(`!!document.querySelector('[data-shared-sync-button]')`), 10000, 200, '刷新后共享弹窗');
  const afterReload = await ev(`(() => ({
    hasLoginBar: !!document.querySelector('[data-shared-cloud-bar]'),
    hasLoginButton: !!document.querySelector('[data-shared-cloud-login]'),
    hasToken: Object.keys(localStorage).some((key) => key.startsWith('promptdesk.shared-cloud-token.v2.')),
    text: (document.querySelector('[data-shared-notebooks-popover]')?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
  }))()`);
  await ev(`document.querySelector('[data-shared-sync-button]')?.click()`);
  const syncedAfterReload = await waitFor(
    () => ev(`document.querySelectorAll('[data-shared-notebook-card]').length > 0`),
    30000,
    400,
    '刷新后同步',
  ).catch(() => false);
  results.evidence.reload = { tokenBeforeReload, afterReload, syncedAfterReload };
  assert(
    'S-08',
    '刷新（模拟重启）后无需任何登录：会话仍在、无登录入口、同步可用',
    tokenBeforeReload === true &&
      afterReload.hasLoginBar === false &&
      afterReload.hasLoginButton === false &&
      afterReload.hasToken === true &&
      !afterReload.text.includes('登录云端账号') &&
      Boolean(syncedAfterReload),
    results.evidence.reload,
  );

} catch (error) {
  results.fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  /* 线上共享池收尾：软删本次验收产生的快照（异常时也执行） */
  if (snapshot?.id) {
    try {
      await cloud(`/api/admin/shared-notebooks/${snapshot.id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'deleted' }) });
      results.evidence.cleaned = { shared: snapshot.code };
    } catch (error) {
      results.evidence.cleanFailed = String(error).slice(0, 160);
    }
  }
  /* 云端收尾：停用本次验收新建的设备影子账号（真实用户客户端会自建自己的身份） */
  try {
    const mine = results.evidence.deviceAccountMine ?? [];
    for (const row of mine) {
      const res = await cloud(`/api/admin/accounts/${encodeURIComponent(row.owner_id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled', reason: '验收创建的设备影子账号，测试完成后停用' }),
      });
      results.evidence.disabledDevice = [...(results.evidence.disabledDevice ?? []), { id: row.owner_id, status: res.status }];
    }
  } catch (error) {
    results.evidence.disableDeviceFailed = String(error).slice(0, 160);
  }
  try { ws?.close(); } catch {}
  try { child.kill('SIGKILL'); } catch {}
}

results.summary = {
  total: results.assertions.length,
  passed: results.assertions.filter((item) => item.ok).length,
  failed: results.assertions.filter((item) => !item.ok).length,
  fatal: Boolean(results.fatal),
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify({ ...results, logsTail: logs.join('').slice(-600) }, null, 2)}\n`, 'utf8');
console.log('SUMMARY', JSON.stringify(results.summary));
if (results.summary.failed > 0 || results.fatal) process.exitCode = 1;
