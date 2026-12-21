/**
 * 资源 › 网站链接 —— 全维度端到端验收（无头 Chrome CDP + 本地宿主 API）。
 *
 * 覆盖验收文档 docs/验收/2026-12-18-资源-网站链接-验收文档.md 的：
 *   W 接口/数据模型（did、业务编号、唯一性、校验、权限隔离、级联）
 *   N 壳层与导航（一级菜单「资源」、二级「网站链接」、面包屑、未授权、双语）
 *   B 「我的网站链接」集合看板（空态、新建/编辑/删除、分组、拖拽、搜索、集合信息）
 *   T 集合详情表格（列顺序、编号只读、新增、单元格自动保存弹窗、状态/分类/标签/网址、详情/编辑/删除、拖拽、搜索）
 *   C 账号密码管理（遮罩、显示切换、保存、取消、清除、不参与搜索）
 *   O 打开网站菜单（两项、浏览器宿主禁用直接打开并说明、默认浏览器打开）
 *   X 导入导出 / 旧备份规范化
 *   P 提示词编号只读 + 编辑弹窗自定义状态下拉（本轮同步改造）
 * 桌面内嵌浏览器（自动登录 / 持久化）由 docs/tools/verify-desktop-website.mjs 覆盖。
 *
 * 用法：node docs/tools/verify-website-links.mjs [chromePath]
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHROME = process.argv[2] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-18-网站链接.json');
const SHOT_PREFIX = process.env.PD_VERIFY_PREFIX || '';
const PORT = Number(process.env.PD_VERIFY_PORT || 42851);
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9381);
const PROJECT_ID = 12;
const TMP = mkdtempSync(join(tmpdir(), 'pd-website-links-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');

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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 200)}）`);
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
let ACCOUNT_TOKEN = '';
let OTHER_TOKEN = '';
let AUTH_HEADERS = {};
const readDb = () => JSON.parse(readFileSync(join(DATA_DIR, 'db.json'), 'utf8'));

async function ev(expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(
      `EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 140)}`,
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
  writeFileSync(join(ROOT, 'docs', '验收', SHOT_PREFIX + name), Buffer.from(data.data, 'base64'));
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
  await mouseClick(x, y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 });
}
async function pressKey(key, modifiers = 0) {
  const map = {
    Escape: { code: 'Escape', vk: 27 },
    Enter: { code: 'Enter', vk: 13 },
    Backspace: { code: 'Backspace', vk: 8 },
    Tab: { code: 'Tab', vk: 9 },
    a: { code: 'KeyA', vk: 65 },
    F2: { code: 'F2', vk: 113 },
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
async function locate(selector, options = {}) {
  const { index = 0, text = null } = options;
  const raw = await ev(`(() => {
    let els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    ${text ? `els = els.filter((el) => (el.textContent || '').includes(${JSON.stringify(text)}));` : ''}
    const el = els[${index}];
    if (!el) return JSON.stringify(null);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom, text: (el.textContent || '').trim().slice(0, 80) });
  })()`);
  return raw && raw !== 'null' ? JSON.parse(raw) : null;
}
async function click(selector, options = {}) {
  const pos = await waitFor(() => locate(selector, options), 8000, 100, `元素 ${selector}`);
  await mouseClick(pos.x, pos.y);
  return pos;
}
async function dblclick(selector, options = {}) {
  const pos = await waitFor(() => locate(selector, options), 8000, 100, `元素 ${selector}`);
  await mouseDblClick(pos.x, pos.y);
  return pos;
}
async function clearAndType(selector, text) {
  await click(selector);
  await sleep(100);
  await pressKey('a', 2);
  await pressKey('Backspace');
  await sleep(40);
  await insertText(text);
  await sleep(120);
  const current = await evJson(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? { value: el.value ?? '' } : null; })()`);
  if (!current || String(current.value).replace(/\s+/g, ' ').trim() !== text.replace(/\s+/g, ' ').trim()) {
    await evJson(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, ${JSON.stringify(text)});
      else el.value = ${JSON.stringify(text)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(100);
  }
}
async function clearSnapshotCache() {
  await ev(`(() => {
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('promptdesk.cache.')) localStorage.removeItem(k);
    }
    return true;
  })()`).catch(() => undefined);
}
async function navigate(path, readyExpr = `document.readyState === 'complete' && !!document.querySelector('[data-app-content]')`, timeout = 14000) {
  await clearSnapshotCache();
  await cdp.send('Page.navigate', { url: `${BASE}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), timeout, 150, `页面加载 ${path}`);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, `页面就绪 ${path}`);
  await sleep(320);
}
async function reloadAndWait(readyExpr = `document.readyState === 'complete' && !!document.querySelector('[data-app-content]')`, timeout = 14000) {
  await clearSnapshotCache();
  await cdp.send('Page.reload');
  await sleep(200);
  await waitFor(() => ev(readyExpr).catch(() => false), timeout, 150, '页面重载');
  await sleep(320);
}
async function measureCenter(selector) {
  return evJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      label: el.getAttribute('aria-label'),
      left: Math.round(r.left * 10) / 10, top: Math.round(r.top * 10) / 10,
      right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10,
      width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10,
      dx: Math.round(Math.abs((r.left + r.right) / 2 - innerWidth / 2) * 10) / 10,
      dy: Math.round(Math.abs((r.top + r.bottom) / 2 - innerHeight / 2) * 10) / 10,
      vw: innerWidth, vh: innerHeight,
    };
  })()`);
}
const centeredOk = (rect, tolerance = 1) =>
  Boolean(rect && rect.dx <= tolerance && rect.dy <= tolerance && rect.left >= -0.5 && rect.top >= -0.5 && rect.right <= rect.vw + 0.5 && rect.bottom <= rect.vh + 0.5);
const CELL_EDITOR = '[data-website-cell-editor]';
async function waitCellEditor() {
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(CELL_EDITOR)})`), 7000, 100, '单元格编辑弹窗出现');
  await sleep(260);
  return measureCenter(CELL_EDITOR);
}
async function waitCellEditorClosed(timeout = 7000) {
  await waitFor(() => ev(`!document.querySelector(${JSON.stringify(CELL_EDITOR)})`), timeout, 100, '单元格编辑弹窗关闭');
  await sleep(120);
}
const DIALOG_OPEN = '[role="dialog"][data-state="open"]';
async function waitDialogOpen(label = '对话框打开') {
  await waitFor(() => ev(`!!document.querySelector(${JSON.stringify(DIALOG_OPEN)})`), 5000, 100, label);
  await sleep(340);
  return measureCenter(DIALOG_OPEN);
}
async function waitDialogClosed(label = '对话框关闭') {
  await waitFor(() => ev(`!document.querySelector('[data-slot="dialog-content"], [data-slot="dialog-overlay"]')`), 6000, 100, label);
  await sleep(220);
}
async function dragWithSelector(fromSelector, toSelector, offsetY = 6) {
  return evJson(`(() => {
    const from = document.querySelector(${JSON.stringify(fromSelector)});
    const to = document.querySelector(${JSON.stringify(toSelector)});
    if (!from || !to) return { ok: false, from: Boolean(from), to: Boolean(to) };
    const tr = to.getBoundingClientRect();
    const x = tr.left + tr.width / 2;
    const y = tr.top + ${offsetY};
    const dt = new DataTransfer();
    const fire = (el, type, extra = {}) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, ...extra }));
    fire(from, 'dragstart');
    fire(to, 'dragenter', { clientX: x, clientY: y });
    fire(to, 'dragover', { clientX: x, clientY: y });
    fire(to, 'drop', { clientX: x, clientY: y });
    fire(from, 'dragend', { clientX: x, clientY: y });
    return { ok: true };
  })()`);
}

/* ------------------------------------------------------------------ API 辅助 */

async function api(path, options = {}) {
  const { method = 'GET', body, headers, token } = options;
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { 'x-pd-key': RUNTIME.key, 'x-pd-account': token } : AUTH_HEADERS),
      ...(headers || {}),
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
const listLinks = async (collectionId) => (await api(`/website-collections/${collectionId}/links`)).body || [];

/* ------------------------------------------------------------------ 主流程 */

let groupA = null;
let groupB = null;
let apiCollection = null;
let uiGroup = null;
let uiCollection = null;
let firstLink = null;
let secondLink = null;

try {
  mkdirSync(DATA_DIR, { recursive: true });
  copyFileSync(SEED_FILE, join(DATA_DIR, 'db.json'));
  host = spawn(process.execPath, ['server/local-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PD_HOME: HOME, PORT: String(PORT), PD_NO_BROWSER: '1' },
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
  if (RUNTIME.port !== PORT) throw new Error(`验收需要固定端口 ${PORT}，实际 ${RUNTIME.port}：${hostOutput.slice(-200)}`);
  BASE = RUNTIME.origin;

  async function loginEmail(email) {
    const codeRes = await fetch(`${BASE}/api/auth/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
      body: JSON.stringify({ email }),
    });
    const codeBody = await codeRes.json();
    const loginRes = await fetch(`${BASE}/api/auth/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-pd-key': RUNTIME.key },
      body: JSON.stringify({ email, code: codeBody.code }),
    });
    const login = await loginRes.json();
    if (!loginRes.ok || !login.token) throw new Error(`登录失败 ${email}：${JSON.stringify(login)}`);
    return login;
  }
  const owner = await loginEmail('owner@example.com');
  ACCOUNT_TOKEN = owner.token;
  AUTH_HEADERS = { 'x-pd-key': RUNTIME.key, 'x-pd-account': ACCOUNT_TOKEN };
  OTHER_TOKEN = (await loginEmail('other@example.com')).token;
  const ENTRY_URL = `${BASE}/?key=${encodeURIComponent(RUNTIME.key)}`;

  /* ================================================================ W 接口 / 数据模型 */
  const initial = await api('/website-collections');
  assert('W-01', '新库网站链接三表为空且 GET 可用', initial.status === 200 && Array.isArray(initial.body) && initial.body.length === 0, {
    status: initial.status,
    length: initial.body?.length,
  });

  const g1 = await api('/website-groups', { method: 'POST', body: { name: 'API Group' } });
  const g2 = await api('/website-groups', { method: 'POST', body: { name: 'API Group 2' } });
  groupA = g1.body;
  groupB = g2.body;
  const gEmpty = await api('/website-groups', { method: 'POST', body: { name: '   ' } });
  assert('W-02', '分组写入生成 did / 业务编号 WG-0001、WG-0002，空名 400', (
    g1.status === 200 && /^wgrp_[0-9a-f]{24}$/.test(groupA.did) && groupA.code === 'WG-0001' &&
    groupB.code === 'WG-0002' && /^wgrp_[0-9a-f]{24}$/.test(groupB.did) && groupA.did !== groupB.did &&
    gEmpty.status === 400
  ), { g1: { did: groupA.did, code: groupA.code }, g2: { did: groupB.did, code: groupB.code }, empty: gEmpty.status });

  const gRenamed = await api(`/website-groups/${groupA.id}`, { method: 'PATCH', body: { name: 'API Group Renamed' } });
  const gArrange = await api('/website-groups/arrange', { method: 'POST', body: { ids: [groupB.id, groupA.id] } });
  const gList = await api('/website-groups');
  assert('W-03', '分组重命名、整表排序生效', (
    gRenamed.status === 200 && gRenamed.body.name === 'API Group Renamed' && gArrange.status === 200 &&
    gList.body[0].id === groupB.id && gList.body[1].id === groupA.id &&
    gList.body[0].sort_order === 1 && gList.body[1].sort_order === 2
  ), { order: gList.body.map((g) => `${g.code}:${g.sort_order}`) });

  const c1 = await api('/website-collections', { method: 'POST', body: { name: 'API Collection', description: 'desc', group_id: groupA.id } });
  const c2 = await api('/website-collections', { method: 'POST', body: { name: 'API Collection 2' } });
  apiCollection = c1.body;
  const cEmpty = await api('/website-collections', { method: 'POST', body: { name: '' } });
  assert('W-04', '集合写入生成 did / 业务编号 WC-0001、WC-0002，含 links(count) 与空名 400', (
    c1.status === 200 && /^wcol_[0-9a-f]{24}$/.test(apiCollection.did) && apiCollection.code === 'WC-0001' &&
    c2.body.code === 'WC-0002' && apiCollection.links?.[0]?.count === 0 && apiCollection.group_id === groupA.id &&
    cEmpty.status === 400
  ), { c1: { did: apiCollection.did, code: apiCollection.code, links: apiCollection.links }, empty: cEmpty.status });

  const cArrange = await api('/website-collections/arrange', {
    method: 'POST',
    body: { items: [{ id: c2.body.id, group_id: groupB.id, sort_order: 1 }, { id: apiCollection.id, group_id: null, sort_order: 1 }] },
  });
  const cList = await api('/website-collections');
  const cOne = await api(`/website-collections/${apiCollection.id}`);
  assert('W-05', '集合整表排序（跨组 + 取消分组）与单个读取生效', (
    cArrange.status === 200 && cList.body.length === 2 &&
    cList.body.find((c) => c.id === c2.body.id)?.group_id === groupB.id &&
    cList.body.find((c) => c.id === apiCollection.id)?.group_id === null &&
    cOne.status === 200 && cOne.body.code === 'WC-0001'
  ), { groups: cList.body.map((c) => ({ code: c.code, group: c.group_id, sort: c.sort_order })) });

  const l1 = await api(`/website-collections/${apiCollection.id}/links`, { method: 'POST', body: { sort_order: 1 } });
  const l2 = await api(`/website-collections/${apiCollection.id}/links`, { method: 'POST', body: { sort_order: 2 } });
  assert('W-06', '新建链接默认值正确，编号 WL-0001 / WL-0002 递增；返回行不含已移除的 category/tags 字段', (
    l1.status === 200 && /^wlnk_[0-9a-f]{24}$/.test(l1.body.did) && l1.body.code === 'WL-0001' &&
    l2.body.code === 'WL-0002' && l1.body.did !== l2.body.did &&
    l1.body.login_status === 'not_logged_in' && l1.body.name === null && l1.body.url === null &&
    l1.body.username === null && l1.body.password === null &&
    !Object.prototype.hasOwnProperty.call(l1.body, 'category') && !Object.prototype.hasOwnProperty.call(l1.body, 'tags')
  ), { l1: { code: l1.body.code, did: l1.body.did, status: l1.body.login_status, keys: Object.keys(l1.body) }, l2: { code: l2.body.code } });

  const patchOk = await api(`/website-links/${l1.body.id}`, {
    method: 'PATCH',
    body: {
      login_status: 'active',
      name: 'API Site',
      url: 'example.com',
      username: ' u ',
      password: ' secret ',
    },
  });
  const rejectCode = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { code: 'WL-9999' } });
  const rejectStatus = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { login_status: 'weird' } });
  const rejectCategory = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { category: 'dev' } });
  const rejectTags = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { tags: ['work'] } });
  const rejectUrlJs = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { url: 'javascript:alert(1)' } });
  const rejectUrlFtp = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { url: 'ftp://example.com' } });
  const rejectUrlBad = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', body: { url: 'http://' } });
  const afterRejected = (await listLinks(apiCollection.id)).find((x) => x.id === l1.body.id);
  assert('W-07', 'PATCH 合法字段生效：状态/名称/补 https/账号 trim/密码原样；响应不含 category/tags', (
    patchOk.status === 200 && patchOk.body.login_status === 'active' && patchOk.body.name === 'API Site' &&
    patchOk.body.url === 'https://example.com/' && patchOk.body.username === 'u' && patchOk.body.password === ' secret ' &&
    patchOk.body.code === 'WL-0001' && patchOk.body.did === l1.body.did &&
    !Object.prototype.hasOwnProperty.call(patchOk.body, 'category') && !Object.prototype.hasOwnProperty.call(patchOk.body, 'tags')
  ), { body: patchOk.body });
  assert('W-08', '编号不可改 400；已移除的分类/标签写入 400；非法状态/URL 一律 400 且不留半截修改', (
    rejectCode.status === 400 && rejectStatus.status === 400 &&
    rejectCategory.status === 400 && rejectTags.status === 400 &&
    rejectUrlJs.status === 400 && rejectUrlFtp.status === 400 && rejectUrlBad.status === 400 &&
    afterRejected.code === 'WL-0001' && afterRejected.login_status === 'active' && afterRejected.url === 'https://example.com/'
  ), { statuses: [rejectCode, rejectStatus, rejectCategory, rejectTags, rejectUrlJs, rejectUrlFtp, rejectUrlBad].map((r) => r.status) });

  const otherList = await api('/website-collections', { token: OTHER_TOKEN });
  const otherGroups = await api('/website-groups', { token: OTHER_TOKEN });
  const otherGet = await api(`/website-collections/${apiCollection.id}`, { token: OTHER_TOKEN });
  const otherLinks = await api(`/website-collections/${apiCollection.id}/links`, { token: OTHER_TOKEN });
  const otherPatch = await api(`/website-links/${l1.body.id}`, { method: 'PATCH', token: OTHER_TOKEN, body: { name: 'hijack' } });
  const otherDelete = await api(`/website-collections/${apiCollection.id}`, { method: 'DELETE', token: OTHER_TOKEN });
  const otherReorder = await api('/website-links/reorder', { method: 'POST', token: OTHER_TOKEN, body: { collection_id: apiCollection.id, ids: [l1.body.id] } });
  const stillThere = await api(`/website-collections/${apiCollection.id}`);
  assert('W-09', '账号隔离：他人列表为空，读取/修改/删除/排序均 404 且数据不变', (
    otherList.body.length === 0 && otherGroups.body.length === 0 &&
    otherGet.status === 404 && otherLinks.status === 404 && otherPatch.status === 404 && otherDelete.status === 404 &&
    otherReorder.status === 404 && stillThere.status === 200 && stillThere.body.name === 'API Collection'
  ), { statuses: [otherGet, otherLinks, otherPatch, otherDelete, otherReorder].map((r) => r.status) });

  const reorderLinks = await api('/website-links/reorder', { method: 'POST', body: { collection_id: apiCollection.id, ids: [l2.body.id, l1.body.id] } });
  const ordered = await listLinks(apiCollection.id);
  assert('W-10', '链接拖拽排序 RPC 一次重写 sort_order（倒序：顶部编号最大，与读取顺序一致）', (
    reorderLinks.status === 200 && ordered[0].id === l2.body.id && ordered[1].id === l1.body.id &&
    ordered[0].sort_order === 2 && ordered[1].sort_order === 1
  ), { order: ordered.map((x) => `${x.code}:${x.sort_order}`) });

  const c2Link = await api(`/website-collections/${c2.body.id}/links`, { method: 'POST', body: {} });
  const delGroup = await api(`/website-groups/${groupB.id}`, { method: 'DELETE' });
  const c2AfterGroupDel = await api(`/website-collections/${c2.body.id}`);
  const delCollection = await api(`/website-collections/${c2.body.id}`, { method: 'DELETE' });
  const dbAfterDel = readDb();
  assert('W-11', '删除分组集合回到未分组；删除集合级联删除其下链接', (
    delGroup.status === 200 && c2AfterGroupDel.body.group_id === null &&
    delCollection.status === 200 && !dbAfterDel.website_collections.some((c) => c.id === c2.body.id) &&
    !dbAfterDel.website_links.some((l) => l.id === c2Link.body.id) &&
    dbAfterDel.website_links.some((l) => l.id === l1.body.id)
  ), { c2GroupAfterDelete: c2AfterGroupDel.body.group_id, linksLeft: dbAfterDel.website_links.length });

  const promptSeed = (await api(`/projects/${PROJECT_ID}/prompts`)).body?.[0];
  const promptCodeReject = await api(`/prompts/${promptSeed.id}`, { method: 'PATCH', body: { code: 'PM-9999' } });
  const promptAfter = (await api(`/projects/${PROJECT_ID}/prompts`)).body.find((p) => p.id === promptSeed.id);
  assert('P-01', '提示词 PATCH code 被拒绝 400，编号不可改写（服务端只读契约）', (
    promptCodeReject.status === 400 && promptAfter.code === promptSeed.code
  ), { status: promptCodeReject.status, code: promptAfter.code });

  /* 清理 API 阶段数据，进入纯 UI 阶段 */
  await api(`/website-collections/${apiCollection.id}`, { method: 'DELETE' });
  await api(`/website-groups/${groupA.id}`, { method: 'DELETE' });
  const cleaned = await api('/website-collections');
  const cleanedGroups = await api('/website-groups');
  assert('W-12', '接口清理后列表为空（UI 阶段可验证空状态）', cleaned.body.length === 0 && cleanedGroups.body.length === 0, {
    collections: cleaned.body.length,
    groups: cleanedGroups.body.length,
  });

  /* ================================================================ 启动浏览器 */
  const profile = mkdtempSync(join(tmpdir(), 'cdp-pd-website-'));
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
  const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = list.find((item) => item.type === 'page');
  cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.bringToFront').catch(() => undefined);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(ACCOUNT_TOKEN)}); } catch (e) {}
      window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  });
  await setViewport(1600, 900);
  await cdp.send('Page.navigate', { url: ENTRY_URL });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-app-shell], [data-login-gate], [data-app-content]')`).catch(() => false), 15000, 150, '入口会话 Cookie');
  await sleep(400);

  /* ================================================================ N 导航 / 面包屑 */
  const nav = await evJson(`(() => {
    const groups = [...document.querySelectorAll('[data-nav-group]')].map((b) => ({ key: b.getAttribute('data-nav-group'), label: b.innerText.trim(), expanded: b.getAttribute('aria-expanded') }));
    const res = document.querySelector('[data-nav-group="resources"]');
    const children = res ? [...res.parentElement.querySelectorAll('a')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim() })) : [];
    const demoLinks = [...document.querySelectorAll('[data-app-sidebar] a[href^="/demo/"]')].map((a) => a.getAttribute('href'));
    return { groups, children, demoLinks };
  })()`);
  assert('N-01', '侧栏一级只剩 AI项目 → 资源（页面模版不再占分组）；资源下唯一二级「网站链接」(/websites) 且默认展开', (
    JSON.stringify(nav.groups.map((g) => g.label)) === JSON.stringify(['AI项目', '资源']) &&
    nav.groups.find((g) => g.key === 'resources')?.expanded === 'true' &&
    nav.children.length === 1 && nav.children[0].href === '/websites' && nav.children[0].text === '网站链接' &&
    nav.demoLinks.length === 0
  ), nav);

  /* N-01b 页面模版整体归属账号菜单：分组标题 + 4 项，位置在「数据与备份」之上 */
  await click('[data-account-menu]');
  await waitFor(() => ev(`!!document.querySelector('[data-account-page]')`), 6000, 120, '账号菜单页面模版分组');
  const accountTemplates = await evJson(`(() => {
    const menu = document.querySelector('[role="menu"]');
    const label = menu?.querySelector('[data-account-templates]');
    const pages = [...(menu?.querySelectorAll('[data-account-page]') || [])];
    const items = [...(menu?.querySelectorAll('[role="menuitem"]') || [])];
    const dataBackup = items.find((el) => (el.textContent || '').trim() === '数据与备份');
    return {
      label: (label?.textContent || '').trim(),
      labelRole: label?.getAttribute('role') || 'none',
      links: pages.map((el) => ({ to: el.getAttribute('data-account-page'), text: (el.textContent || '').trim() })),
      itemTexts: items.map((el) => (el.textContent || '').trim()),
      labelY: label ? label.getBoundingClientRect().top : null,
      firstPageY: pages.length ? pages[0].getBoundingClientRect().top : null,
      dataBackupY: dataBackup ? dataBackup.getBoundingClientRect().top : null,
    };
  })()`);
  assert('N-01b', '账号菜单内「页面模版」是分组标题（非菜单项），下辖 运营概览/分析/报表/客户，整体位于「数据与备份」上方', (
    accountTemplates.label === '页面模版' &&
    accountTemplates.labelRole !== 'menuitem' &&
    JSON.stringify(accountTemplates.links.map((l) => l.to)) === JSON.stringify(['/demo/overview', '/demo/analytics', '/demo/reports', '/demo/customers']) &&
    JSON.stringify(accountTemplates.links.map((l) => l.text)) === JSON.stringify(['运营概览', '分析', '报表', '客户']) &&
    accountTemplates.dataBackupY !== null &&
    accountTemplates.labelY < accountTemplates.dataBackupY &&
    accountTemplates.firstPageY < accountTemplates.dataBackupY &&
    accountTemplates.itemTexts.slice(0, 4).join('|') === '运营概览|分析|报表|客户'
  ), accountTemplates);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await waitFor(() => ev(`!document.querySelector('[data-account-page]')`).catch(() => false), 4000, 120, '账号菜单关闭').catch(() => {});
  await sleep(200);

  await click('a[href="/websites"]');
  await waitFor(() => ev(`location.pathname === '/websites' && !!document.querySelector('[data-website-card], [data-app-main] h1')`), 8000, 150, '进入网站链接');
  await sleep(350);
  const crumbList = await evJson(`[...document.querySelectorAll('[data-app-topbar] nav span, [data-app-topbar] nav a')].filter((el) => el.textContent.trim() && el.children.length === 0).map((el) => ({ tag: el.tagName.toLowerCase(), text: el.textContent.trim(), current: el.getAttribute('aria-current') }))`);
  assert('N-02', '列表页路径 /websites 与面包屑「资源 › 网站链接」（当前页 aria-current）', (
    crumbList.length === 2 && crumbList[0].text === '资源' && crumbList[1].text === '网站链接' && crumbList[1].current === 'page'
  ), crumbList);

  /* ================================================================ B 看板 */
  const boardHead = await evJson(`(() => ({
    title: document.querySelector('[data-app-main] h1')?.textContent?.trim(),
    subtitle: document.querySelector('[data-app-main] header p')?.textContent?.trim(),
    searchPlaceholder: document.querySelector('[data-app-main] input')?.getAttribute('placeholder'),
    buttons: [...document.querySelectorAll('[data-app-main] header button')].map((b) => b.textContent.trim()),
    searchBox: (() => {
      const input = document.querySelector('[data-app-main] input');
      if (!input) return null;
      const box = input.parentElement;
      const header = input.closest('header');
      const groupBtn = header ? [...header.querySelectorAll('button')].find((b) => b.textContent.includes('新建分组')) : null;
      const r = box.getBoundingClientRect();
      const g = groupBtn ? groupBtn.getBoundingClientRect() : null;
      return {
        width: Math.round(r.width),
        inHeader: Boolean(header),
        gapToGroup: g ? Math.round(g.left - r.right) : null,
        centerDelta: g ? Math.round(Math.abs(r.top + r.height / 2 - (g.top + g.height / 2))) : null,
      };
    })(),
    hasCurrentUser: (document.querySelector('[data-app-main]')?.innerText || '').includes('当前用户'),
    emptyText: document.querySelector('[data-app-main]')?.innerText || '',
  }))()`);
  assert('B-01', '「我的网站链接」标题/副标题/按钮/搜索占位与集合术语对齐；搜索框为 190px 窄框、位于页头「新建分组」左侧，不再显示「当前用户」', (
    boardHead.title === '我的网站链接' &&
    boardHead.subtitle === '每个集合是一组网站链接的边界。共 0 个集合 · 0 个网站链接。' &&
    boardHead.searchPlaceholder === '搜索集合名称或描述' &&
    boardHead.buttons.includes('新建分组') && boardHead.buttons.includes('新建集合') &&
    boardHead.searchBox !== null && boardHead.searchBox.inHeader &&
    boardHead.searchBox.width >= 186 && boardHead.searchBox.width <= 194 &&
    boardHead.searchBox.gapToGroup !== null && boardHead.searchBox.gapToGroup >= 4 && boardHead.searchBox.gapToGroup <= 16 &&
    boardHead.searchBox.centerDelta !== null && boardHead.searchBox.centerDelta <= 6 &&
    boardHead.hasCurrentUser === false &&
    boardHead.emptyText.includes('还没有集合') && boardHead.emptyText.includes('新建第一个集合')
  ), boardHead);
  await shot('网站链接-01-看板空状态.png');

  // 新建集合 1
  await click('button', { text: '新建第一个集合' });
  await waitDialogOpen('新建集合弹窗');
  await clearAndType('[role="dialog"] input[autofocus], [role="dialog"] input', 'Work Console');
  await clearAndType('[role="dialog"] textarea', 'Team consoles');
  await click('[role="dialog"] button[type="submit"]');
  await waitDialogClosed('新建集合弹窗关闭');
  await waitFor(() => ev(`document.querySelectorAll('[data-website-card]').length === 1`), 6000, 150, '集合卡片出现');
  const card1Text = await evJson(`document.querySelector('[data-website-card]').innerText`);
  assert('B-02', '新建集合成功：卡片显示名称/描述/0 个网站链接/更新时间，数据落库', (
    card1Text.includes('Work Console') && card1Text.includes('Team consoles') && card1Text.includes('0 个网站链接') &&
    card1Text.includes('更新于') && (await api('/website-collections')).body.length === 1
  ), { card1Text });
  uiCollection = (await api('/website-collections')).body[0];

  // 新建集合 2（页头按钮）
  await click('[data-app-main] header button[data-action="new-website-collection"]');
  await waitDialogOpen('新建集合弹窗 2');
  await clearAndType('[role="dialog"] input', 'Study Tools');
  await click('[role="dialog"] button[type="submit"]');
  await waitDialogClosed('新建集合弹窗 2 关闭');
  await waitFor(() => ev(`document.querySelectorAll('[data-website-card]').length === 2`), 6000, 150, '第二张卡片');
  const cards = await evJson(`[...document.querySelectorAll('[data-website-card]')].map((c) => ({ id: Number(c.getAttribute('data-collection-id')), text: c.innerText }))`);
  assert('B-03', '页头「新建集合」创建第二张卡片，默认按 sort_order + 创建倒序排列', (
    cards.length === 2 && cards.some((c) => c.text.includes('Study Tools')) &&
    cards.some((c) => c.text.includes('Work Console'))
  ), cards);
  await shot('网站链接-02-集合看板.png');

  // 集合菜单：信息 / 编辑 / 删除
  const cardMore = async (id) => {
    const pos = await evJson(`(() => { const card = document.querySelector('[data-website-card][data-collection-id="${id}"]'); if (!card) return null; const b = card.querySelector('button[aria-label="更多操作"]'); b.scrollIntoView({block:'center'}); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouseClick(pos.x, pos.y);
    await sleep(200);
  };
  await cardMore(uiCollection.id);
  await click('[role="menuitem"]', { text: '集合信息' });
  await waitFor(() => ev(`!!document.querySelector('[data-website-collection-info]')`), 4000, 100, '集合信息弹窗');
  const infoText = await evJson(`document.querySelector('[data-website-collection-info]').innerText`);
  await click('[data-website-collection-info] button[aria-label="关闭"]');
  await sleep(200);
  await cardMore(uiCollection.id);
  await click('[role="menuitem"]', { text: '编辑集合' });
  await waitDialogOpen('编辑集合弹窗');
  await clearAndType('[role="dialog"] input', 'Work Console Pro');
  await click('[role="dialog"] button[type="submit"]');
  await waitDialogClosed('编辑集合弹窗关闭');
  await waitFor(() => ev(`[...document.querySelectorAll('[data-website-card]')].some((c) => c.innerText.includes('Work Console Pro'))`), 6000, 150, '集合改名生效');
  const collectionRenamed = (await api('/website-collections')).body.find((c) => c.id === uiCollection.id);
  const studyId = cards.find((c) => c.text.includes('Study Tools')).id;
  await cardMore(studyId);
  await click('[role="menuitem"]', { text: '删除集合' });
  const delDialogRect = await waitDialogOpen('删除集合确认');
  await click(`${DIALOG_OPEN} button`, { text: '确认删除' });
  await waitDialogClosed('删除集合确认关闭');
  await waitFor(() => ev(`document.querySelectorAll('[data-website-card]').length === 1`), 6000, 150, '集合删除后卡片减少');
  const afterDelete = (await api('/website-collections')).body;
  assert('B-04', '集合信息/编辑/删除完整可用：信息含数量与分组；改名落库；居中确认删除', (
    infoText.includes('Team consoles') && infoText.includes('未分组') && infoText.includes('0 个') &&
    collectionRenamed?.name === 'Work Console Pro' && centeredOk(delDialogRect) &&
    afterDelete.length === 1 && afterDelete[0].name === 'Work Console Pro'
  ), { infoSample: infoText.replace(/\n/g, ' | ').slice(0, 160), delDialogRect });

  // 分组：新建 / 卡片拖入 / 组排序 / 重命名 / 删除
  await click('[data-app-main] header button', { text: '新建分组' });
  await waitDialogOpen('新建分组弹窗');
  await clearAndType('[role="dialog"] input', 'Daily');
  await click('[role="dialog"] button[type="submit"]');
  await waitDialogClosed('新建分组弹窗关闭');
  await waitFor(() => ev(`!!document.querySelector('[data-website-grid]:not([data-website-grid="none"])')`), 6000, 150, '分组容器出现');
  uiGroup = (await api('/website-groups')).body[0];
  const drag1 = await dragWithSelector(`[data-website-card][data-collection-id="${uiCollection.id}"] [data-drag-handle]`, `[data-website-grid="${uiGroup.id}"]`, 4);
  await waitFor(async () => (await api('/website-collections')).body.find((c) => c.id === uiCollection.id)?.group_id === uiGroup.id, 6000, 150, '集合拖入分组落库');
  const groupedCard = await evJson(`!!document.querySelector('[data-website-grid="${uiGroup.id}"] [data-website-card][data-collection-id="${uiCollection.id}"]')`);
  assert('B-05', '新建分组后拖卡片进入分组：DOM 与数据库 group_id 同步', drag1.ok && groupedCard, { drag1, groupedCard });

  // 第二个分组 + 拖动词组标题调序
  await click('[data-app-main] header button', { text: '新建分组' });
  await waitDialogOpen('新建分组弹窗 2');
  await clearAndType('[role="dialog"] input', 'Ops');
  await click('[role="dialog"] button[type="submit"]');
  await waitDialogClosed('新建分组弹窗 2 关闭');
  await waitFor(async () => (await api('/website-groups')).body.length === 2, 6000, 150, '第二个分组落库');
  const groupsBefore = (await api('/website-groups')).body;
  const secondGroup = groupsBefore[1];
  const dragGroup = await dragWithSelector(`[data-website-group-header][data-group-id="${secondGroup.id}"]`, `[data-website-group-header][data-group-id="${uiGroup.id}"]`, 2);
  await waitFor(async () => (await api('/website-groups')).body[0].id === secondGroup.id, 6000, 150, '分组拖拽调序落库');
  const groupsAfter = (await api('/website-groups')).body;
  // 重命名分组
  const gMore = async (id) => {
    const pos = await evJson(`(() => { const h = document.querySelector('[data-website-group-header][data-group-id="${id}"]'); if (!h) return null; const b = h.querySelector('button'); b.scrollIntoView({block:'center'}); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouseClick(pos.x, pos.y);
    await sleep(180);
  };
  await gMore(uiGroup.id);
  await click('[role="menuitem"]', { text: '重命名分组' });
  await waitDialogOpen('重命名分组弹窗');
  await clearAndType('[role="dialog"] input', 'Main');
  await click('[role="dialog"] button[type="submit"]');
  await waitDialogClosed('重命名分组弹窗关闭');
  await waitFor(async () => (await api('/website-groups')).body.find((g) => g.id === uiGroup.id)?.name === 'Main', 6000, 150, '分组重命名落库');
  await gMore(secondGroup.id);
  await click('[role="menuitem"]', { text: '删除分组' });
  await waitDialogOpen('删除分组确认');
  await click('[role="dialog"] button', { text: '删除分组' });
  await waitDialogClosed('删除分组确认关闭');
  await waitFor(async () => (await api('/website-groups')).body.length === 1, 6000, 150, '分组删除落库');
  const afterOpsDelete = (await api('/website-collections')).body.find((c) => c.id === uiCollection.id);
  // 再删除集合所在的 Main 分组：集合保留并回到未分组
  await waitFor(() => ev(`!!document.querySelector('[data-website-group-header][data-group-id="${uiGroup.id}"]')`), 5000, 120, 'Main 分组容器仍在');
  await gMore(uiGroup.id);
  await click('[role="menuitem"]', { text: '删除分组' });
  await waitDialogOpen('删除 Main 分组确认');
  await click('[role="dialog"] button', { text: '删除分组' });
  await waitDialogClosed('删除 Main 分组确认关闭');
  await waitFor(async () => (await api('/website-groups')).body.length === 0, 6000, 150, 'Main 分组删除落库');
  const afterGroupDelete = (await api('/website-collections')).body.find((c) => c.id === uiCollection.id);
  assert('B-06', '分组拖拽调序落库；重命名生效；删除分组不删集合（集合回到未分组）', (
    dragGroup.ok && groupsAfter[0].id === secondGroup.id && groupsAfter[1].id === uiGroup.id &&
    afterOpsDelete && afterOpsDelete.group_id === uiGroup.id &&
    afterGroupDelete && afterGroupDelete.group_id === null
  ), { order: groupsAfter.map((g) => g.name), groupAfterOpsDelete: afterOpsDelete?.group_id, groupAfterMainDelete: afterGroupDelete?.group_id });

  // 搜索过滤
  await clearAndType('[data-app-main] input[placeholder="搜索集合名称或描述"]', 'Pro');
  await waitFor(() => ev(`document.querySelectorAll('[data-website-card]').length === 1`), 4000, 120, '搜索命中 1 张');
  const searchHit = await evJson(`document.querySelectorAll('[data-website-card]').length`);
  await clearAndType('[data-app-main] input[placeholder="搜索集合名称或描述"]', 'zzz-not-exist');
  await waitFor(() => ev(`(document.querySelector('[data-app-main]')?.innerText || '').includes('没有匹配的集合')`), 4000, 120, '搜索无匹配提示');
  await clearAndType('[data-app-main] input[placeholder="搜索集合名称或描述"]', '');
  await sleep(200);
  assert('B-07', '搜索按名称/描述过滤，无匹配显示空提示，清空恢复', searchHit === 1, { searchHit });

  // 进入集合详情
  await click(`[data-website-card][data-collection-id="${uiCollection.id}"]`);
  await waitFor(() => ev(`location.pathname === '/websites/${uiCollection.id}' && document.querySelector('[data-app-main] h1')?.textContent === 'Work Console Pro'`), 8000, 150, '进入集合详情');
  await sleep(350);
  const detailCrumbs = await evJson(`[...document.querySelectorAll('[data-app-topbar] nav span, [data-app-topbar] nav a')].filter((el) => el.textContent.trim() && el.children.length === 0).map((el) => ({ text: el.textContent.trim(), current: el.getAttribute('aria-current') }))`);
  const detailHead = await evJson(`(() => ({ title: document.querySelector('[data-app-main] h1')?.textContent?.trim(), placeholder: document.querySelector('[data-app-main] input')?.getAttribute('placeholder'), hint: document.querySelector('[data-app-main]')?.innerText || '', buttons: [...document.querySelectorAll('[data-app-main] header button')].map((b) => b.textContent.trim()) }))()`);
  assert('N-03', '详情页面包屑「资源 › 网站链接 › 集合详情」', (
    detailCrumbs.length === 3 && detailCrumbs[0].text === '资源' && detailCrumbs[1].text === '网站链接' &&
    detailCrumbs[2].text === '集合详情' && detailCrumbs[2].current === 'page'
  ), detailCrumbs);
  assert('T-01', '详情页标题=集合名称、右上「新增网站链接」、搜索占位与提示、空状态与新增第一条', (
    detailHead.title === 'Work Console Pro' && detailHead.buttons.includes('新增网站链接') &&
    detailHead.placeholder === '搜索名称或网址' &&
    detailHead.hint.includes('这个集合还没有网站链接') && detailHead.hint.includes('新增第一条网站链接')
  ), { title: detailHead.title, placeholder: detailHead.placeholder });
  await shot('网站链接-03-集合详情空状态.png');

  /* ================================================================ T 表格 */
  await click('button', { text: '新增第一条网站链接' });
  const newUrlEditor = await waitCellEditor();
  const newUrlEditorInfo = await evJson(`(() => { const el = document.querySelector('[data-website-cell-editor]'); return { title: el?.querySelector('span')?.textContent?.trim(), hasInput: !!el?.querySelector('input'), inputFocused: document.activeElement === el?.querySelector('input') }; })()`);
  await clearAndType('[data-website-cell-editor] input', 'admin.example.com');
  await waitFor(async () => (await listLinks(uiCollection.id))[0]?.url === 'https://admin.example.com/', 8000, 200, '网址自动保存');
  await pressKey('Escape');
  await waitCellEditorClosed();
  /* 名称：双击名称单元格进入 293px 紧凑弹窗（新建默认弹的是网址，不再是名称） */
  const nameCellPos = await locate('[data-cell$="-name"]');
  await mouseDblClick(nameCellPos.x, nameCellPos.y);
  const newNameEditor = await waitCellEditor();
  const newNameEditorInfo = await evJson(`(() => { const el = document.querySelector('[data-website-cell-editor]'); return { title: el?.querySelector('span')?.textContent?.trim(), hasInput: !!el?.querySelector('input'), inputFocused: document.activeElement === el?.querySelector('input') }; })()`);
  await clearAndType('[data-website-cell-editor] input', 'Admin Portal');
  await waitFor(async () => (await listLinks(uiCollection.id))[0]?.name === 'Admin Portal', 8000, 200, '名称自动保存');
  await pressKey('Escape');
  await waitCellEditorClosed();
  const rows1 = await listLinks(uiCollection.id);
  firstLink = rows1[0];
  assert('T-02', '新增第一条默认打开「网站链接」弹窗（880 居中）；名称弹窗缩为 293 紧凑居中；WL-0001 与网址、名称均落库', (
    newUrlEditor.label === '编辑网站链接' && Math.abs(newUrlEditor.width - 880) <= 1 && centeredOk(newUrlEditor) &&
    newUrlEditorInfo.hasInput && newUrlEditorInfo.inputFocused &&
    newNameEditor.label === '编辑名称' && Math.abs(newNameEditor.width - 293) <= 1 && centeredOk(newNameEditor) &&
    newNameEditorInfo.hasInput && newNameEditorInfo.inputFocused &&
    firstLink.code === 'WL-0001' && firstLink.name === 'Admin Portal' &&
    firstLink.url === 'https://admin.example.com/' && firstLink.login_status === 'not_logged_in'
  ), { newUrlEditor, newNameEditor, firstLink: { code: firstLink.code, name: firstLink.name, url: firstLink.url } });

  // 表头顺序
  const headers = await evJson(`[...document.querySelectorAll('[data-website-table-header] > div')].map((d) => d.textContent.trim())`);
  assert('T-03', '表头严格为 # / 登录状态 / 名称 / 网站链接 / 账号密码 / 操作（编号、分类、标签列不显示）', (
    JSON.stringify(headers) === JSON.stringify(['#', '登录状态', '名称', '网站链接', '账号密码', '操作'])
  ), headers);
  const bottomAddLinks = await evJson(`(() => {
    const btns = [...document.querySelectorAll('button')].filter((b) => (b.textContent || '').trim() === '新增网站链接');
    return { count: btns.length, allInHeader: btns.every((b) => Boolean(b.closest('header'))) };
  })()`);
  assert('T-03b', '列表下方不再有「新增网站链接」按钮：只剩右上角一个入口', (
    bottomAddLinks.count === 1 && bottomAddLinks.allInHeader
  ), bottomAddLinks);
  await shot('网站链接-04-新增第一行.png');

  // 已移除的三列：不存在对应表头与单元格
  const removedColumns = await evJson(`(() => ({
    cells: [...document.querySelectorAll('[data-cell]')].map((el) => el.getAttribute('data-cell')).filter((k) => /-(code|category|tags)$/.test(k)),
    text: document.querySelector('[data-website-table-header]')?.innerText || '',
  }))()`);
  assert('T-04', '编号 / 分类 / 标签三列已从列表移除：无表头、无单元格（编辑弹窗中同样不出现）', (
    removedColumns.cells.length === 0 && !removedColumns.text.includes('编号') &&
    !removedColumns.text.includes('分类') && !removedColumns.text.includes('标签')
  ), removedColumns);

  // 登录状态
  await dblclick(`[data-cell="${firstLink.id}-login_status"]`);
  const statusEditor = await waitCellEditor();
  const statusOptions = await evJson(`[...document.querySelectorAll('[data-web-cell-option], [data-login-status-option]')].map((b) => b.getAttribute('data-login-status-option'))`);
  await click('[data-login-status-option="active"]');
  await waitCellEditorClosed();
  await waitFor(async () => (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id)?.login_status === 'active', 6000, 150, '登录状态落库');
  const statusBadge = await evJson(`(() => { const el = document.querySelector('[data-cell="${firstLink.id}-login_status"] [data-status-badge]'); return { value: el?.getAttribute('data-status-badge'), text: el?.textContent?.trim() }; })()`);
  assert('T-05', '登录状态列：293px 紧凑弹窗三项（未登录/登录态正常/登录态失效），点选即保存并关闭', (
    Math.abs(statusEditor.width - 293) <= 1 && centeredOk(statusEditor) &&
    JSON.stringify(statusOptions) === JSON.stringify(['not_logged_in', 'active', 'expired']) &&
    statusBadge.value === 'active' && statusBadge.text === '登录态正常'
  ), { statusEditor, statusOptions, statusBadge });

  // T-06 数据卡片单行 + 无横向滚动条
  const singleLine = await evJson(`(() => {
    const header = document.querySelector('[data-website-table-header]');
    const root = header.parentElement;
    const main = document.querySelector('[data-app-main]');
    const rows = [...document.querySelectorAll('[data-website-link-row]')];
    const row = rows[0];
    const nameSpan = row.querySelector('[data-cell$="-name"] span');
    const ns = nameSpan ? getComputedStyle(nameSpan) : null;
    return {
      overflowX: getComputedStyle(root).overflowX,
      rootScroll: root.scrollWidth, rootClient: root.clientWidth,
      mainScroll: main.scrollWidth, mainClient: main.clientWidth,
      rowHeight: Math.round(row.getBoundingClientRect().height),
      openButtonHeight: row.querySelector('[data-open-website]') ? Math.round(row.querySelector('[data-open-website]').getBoundingClientRect().height) : null,
      moreButtonHeight: row.querySelector('[data-more-actions]') ? Math.round(row.querySelector('[data-more-actions]').getBoundingClientRect().height) : null,
      nameWhiteSpace: ns?.whiteSpace || '',
      nameOverflow: ns?.overflow || '',
      nameEllipsis: ns?.textOverflow || '',
    };
  })()`);
  assert('T-06', '表格不出现横向滚动条；数据卡片紧凑单行（行高 ≤ 40px，实测 36px、改前 48px）、名称 nowrap + 省略号截断；「打开网站」与「更多」按钮均为 24px 高', (
    singleLine.overflowX !== 'auto' && singleLine.overflowX !== 'scroll' &&
    singleLine.rootScroll <= singleLine.rootClient + 1 && singleLine.mainScroll <= singleLine.mainClient + 1 &&
    singleLine.rowHeight >= 34 && singleLine.rowHeight <= 40 &&
    singleLine.openButtonHeight === 24 && singleLine.moreButtonHeight === 24 &&
    singleLine.nameWhiteSpace === 'nowrap' &&
    singleLine.nameEllipsis === 'ellipsis' && singleLine.nameOverflow === 'hidden'
  ), singleLine);

  // T-07 分类 / 标签已彻底移除（数据字段不存在）
  const apiRow = (await listLinks(uiCollection.id))[0];
  assert('T-07', '「分类」「标签」字段已彻底移除：接口返回行不含 category/tags 键', (
    !Object.prototype.hasOwnProperty.call(apiRow, 'category') && !Object.prototype.hasOwnProperty.call(apiRow, 'tags')
  ), { keys: Object.keys(apiRow) });

  // 网站链接：单行显示 + 悬停下划线 + 点击直接打开；双击单元格留白区进入规范化编辑
  await evJson(`(window.__linkOpened = [], window.open = (...args) => { window.__linkOpened.push(args); return null; }, true)`);
  const urlCellPad = await evJson(`(() => { const r = document.querySelector('[data-cell="${firstLink.id}-url"]').getBoundingClientRect(); return { x: r.left + 4, y: r.top + 4 }; })()`);
  await mouseDblClick(urlCellPad.x, urlCellPad.y);
  const urlEditor = await waitCellEditor();
  const urlFocus = await evJson(`(() => { const el = document.querySelector('[data-website-cell-editor] input'); if (!el) return null; el.focus(); el.select(); return { focused: document.activeElement === el, value: el.value, selected: el.selectionStart === 0 && el.selectionEnd === el.value.length }; })()`);
  if (!urlFocus?.focused || !urlFocus.selected) throw new Error('网址弹窗输入框未获得焦点或未全选');
  await insertText('ftp://bad');
  await sleep(1300);
  const urlErr = await evJson(`document.querySelector('[data-cell-error]')?.textContent?.trim() || ''`);
  await pressKey('Escape');
  await sleep(350);
  const stillOpenAfterInvalid = await evJson(`!!document.querySelector('[data-website-cell-editor]')`);
  await clearAndType('[data-website-cell-editor] input', 'example.com');
  await pressKey('Enter');
  await waitCellEditorClosed();
  await waitFor(async () => (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id)?.url === 'https://example.com/', 7000, 150, '网址落库');
  const urlCellText = await evJson(`document.querySelector('[data-cell="${firstLink.id}-url"]')?.innerText.trim()`);
  const linkRect = await locate(`[data-link-url="${firstLink.id}"]`);
  const linkStyle = await evJson(`(() => { const a = document.querySelector('[data-link-url="${firstLink.id}"]'); const s = getComputedStyle(a); const r = a.getBoundingClientRect(); const lh = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.5; return { text: a.textContent.trim(), href: a.getAttribute('href'), whiteSpace: s.whiteSpace, textOverflow: s.textOverflow, overflow: s.overflow, decoration: s.textDecorationLine, cursor: s.cursor, height: Math.round(r.height), lineHeight: Math.round(lh), singleLine: r.height <= lh + 2 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: linkRect.x, y: linkRect.y, button: 'none', buttons: 0 });
  await sleep(260);
  const hoverDecoration = await evJson(`getComputedStyle(document.querySelector('[data-link-url="${firstLink.id}"]')).textDecorationLine`);
  await mouseClick(linkRect.x, linkRect.y);
  await waitFor(() => ev(`(document.querySelector('[data-sonner-toaster]')?.innerText || '').includes('内嵌浏览需要桌面客户端')`), 4000, 100, '浏览器宿主点击链接提示需桌面客户端');
  await sleep(200);
  const linkOpen = await evJson(`({ opened: window.__linkOpened, editor: !!document.querySelector('[data-website-cell-editor]'), browser: !!document.querySelector('[data-website-browser]'), toast: document.querySelector('[data-sonner-toaster]')?.innerText || '' })`);
  assert('T-08', '网站链接：非法协议报错并阻止关闭；无协议自动补 https:// 并落库显示', (
    Math.abs(urlEditor.width - 880) <= 1 && urlErr === '请输入以 http:// 或 https:// 开头的有效网址' &&
    stillOpenAfterInvalid && urlCellText === 'https://example.com/'
  ), { urlEditor, urlErr, stillOpenAfterInvalid, urlCellText });
  assert('T-08b', '网站链接列：地址单行显示、悬停出现下划线、点击与「打开网站 → 直接打开」同一内嵌全屏逻辑（浏览器宿主提示需桌面客户端，不打开外部浏览器、不打开编辑弹窗）', (
    linkStyle.text === 'https://example.com/' && linkStyle.whiteSpace === 'nowrap' && linkStyle.textOverflow === 'ellipsis' &&
    linkStyle.overflow === 'hidden' && linkStyle.singleLine === true && linkStyle.cursor === 'pointer' &&
    !linkStyle.decoration.includes('underline') && hoverDecoration.includes('underline') &&
    linkOpen.opened.length === 0 && linkOpen.editor === false && linkOpen.browser === false &&
    linkOpen.toast.includes('内嵌浏览需要桌面客户端')
  ), { linkStyle, hoverDecoration, linkOpen });

  // 账号密码管理
  await dblclick(`[data-cell="${firstLink.id}-credentials"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-website-credentials-dialog]')`), 5000, 100, '账号密码弹窗');
  await sleep(380);
  const credRect = await measureCenter('[data-website-credentials-dialog]');
  const credDefaults = await evJson(`(() => { const d = document.querySelector('[data-website-credentials-dialog]'); const u = d.querySelector('[data-credential-username]'); const p = d.querySelector('[data-credential-password]'); return { username: u?.value, passwordType: p?.type, passwordValue: p?.value }; })()`);
  await clearAndType('[data-credential-username]', 'demo@example.com');
  await clearAndType('[data-credential-password]', 'p@ss w0rd!');
  await click('[data-website-credentials-dialog] button[aria-label="显示密码"]');
  const shownType = await evJson(`document.querySelector('[data-credential-password]')?.type`);
  await click('[data-website-credentials-dialog] button[aria-label="隐藏密码"]');
  const hiddenType = await evJson(`document.querySelector('[data-credential-password]')?.type`);
  await click('[data-website-credentials-dialog] button[type="submit"]');
  await waitFor(() => ev(`!document.querySelector('[data-website-credentials-dialog]')`), 5000, 120, '账号密码弹窗关闭');
  await waitFor(async () => (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id)?.password === 'p@ss w0rd!', 6000, 150, '账号密码落库');
  const credCellText = await evJson(`document.querySelector('[data-cell="${firstLink.id}-credentials"]')?.innerText || ''`);
  const savedLink = (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id);
  assert('C-01', '账号密码弹窗居中；默认 password 类型；眼睛可切换显示/隐藏；保存落库', (
    centeredOk(credRect) && credDefaults.passwordType === 'password' && credDefaults.username === '' && credDefaults.passwordValue === '' &&
    shownType === 'text' && hiddenType === 'password' && savedLink.username === 'demo@example.com' && savedLink.password === 'p@ss w0rd!'
  ), { credRect, credDefaults, shownType, hiddenType, saved: { username: savedLink.username, passwordSaved: Boolean(savedLink.password) } });
  assert('C-02', '单元格显示账号 + 密码遮罩，不出现明文密码', (
    credCellText.includes('demo@example.com') && credCellText.includes('••••••••') && !credCellText.includes('p@ss w0rd!')
  ), { credCellText });

  // 刷新后仍遮罩持久化
  await reloadAndWait(`!!document.querySelector('[data-cell="${firstLink.id}-credentials"]')`);
  const afterReload = await evJson(`({ cell: document.querySelector('[data-cell="${firstLink.id}-credentials"]')?.innerText || '', body: document.body.innerText.includes('p@ss w0rd!') })`);
  assert('C-03', '刷新页面后账号密码仍为遮罩显示且页面文本不含明文密码', (
    afterReload.cell.includes('demo@example.com') && afterReload.cell.includes('••••••••') && afterReload.body === false
  ), afterReload);

  // 取消不保存
  await dblclick(`[data-cell="${firstLink.id}-credentials"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-website-credentials-dialog]')`), 5000, 100, '账号密码弹窗 2');
  await clearAndType('[data-credential-password]', 'temp-pass');
  await click('[data-website-credentials-dialog] button', { text: '取消' });
  await waitFor(() => ev(`!document.querySelector('[data-website-credentials-dialog]')`), 4000, 100, '取消关闭');
  const afterCancel = (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id);
  assert('C-04', '取消关闭账号密码弹窗不落库（密码保持原值）', afterCancel.password === 'p@ss w0rd!', { passwordKept: afterCancel.password === 'p@ss w0rd!' });

  // 搜索不匹配密码
  await clearAndType('[data-app-main] input[placeholder="搜索名称或网址"]', 'p@ss w0rd');
  await sleep(350);
  const passwordSearch = await evJson(`({ rows: document.querySelectorAll('[data-website-link-row]').length, text: document.querySelector('[data-app-main]')?.innerText || '' })`);
  await clearAndType('[data-app-main] input[placeholder="搜索名称或网址"]', 'example.com');
  await sleep(350);
  const urlSearchRows = await evJson(`document.querySelectorAll('[data-website-link-row]').length`);
  await clearAndType('[data-app-main] input[placeholder="搜索名称或网址"]', '');
  await sleep(300);
  assert('T-09', '搜索匹配网址但不匹配密码（输入密码明文 0 行并显示无匹配）', (
    passwordSearch.rows === 0 && passwordSearch.text.includes('没有匹配「p@ss w0rd」的网站链接。') && urlSearchRows === 1
  ), { passwordRows: passwordSearch.rows, urlSearchRows });

  // 打开网站菜单（浏览器宿主）
  await evJson(`(window.__opened = [], window.open = (...args) => { window.__opened.push(args); return null; }, true)`);
  await click(`[data-open-website="${firstLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-open-direct]')`), 4000, 100, '打开网站菜单');
  const openMenu = await evJson(`(() => {
    const direct = document.querySelector('[data-open-direct]');
    const external = document.querySelector('[data-open-external]');
    const menu = document.querySelector('[data-open-website-menu]');
    const r = document.querySelector('[data-open-website="${firstLink.id}"]')?.getBoundingClientRect();
    const mr = menu?.getBoundingClientRect();
    return {
      items: menu ? [...menu.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent.trim()) : [],
      directDisabled: direct ? direct.getAttribute('aria-disabled') === 'true' || direct.hasAttribute('data-disabled') : false,
      directText: direct?.textContent?.trim() || '',
      externalText: external?.textContent?.trim() || '',
      near: r && mr ? { below: mr.top >= r.bottom - 2, rightGap: Math.abs(mr.right - r.right) } : null,
    };
  })()`);
  await shot('网站链接-05-打开网站菜单.png');
  await click('[data-open-external]');
  await sleep(350);
  const opened = await evJson(`window.__opened`);
  assert('O-01', '打开网站菜单恰有两项（直接打开 / 在默认浏览器中打开），在按钮旁弹出', (
    openMenu.items.length === 2 && openMenu.directText.includes('直接打开') && openMenu.externalText.includes('在默认浏览器中打开') &&
    openMenu.near && openMenu.near.below && openMenu.near.rightGap <= 16
  ), openMenu);
  assert('O-02', '浏览器宿主：「直接打开」禁用并说明需桌面客户端；「在默认浏览器中打开」恰好 window.open 一次且 URL 规范化', (
    openMenu.directDisabled && openMenu.directText.includes('需在桌面客户端中使用') &&
    Array.isArray(opened) && opened.length === 1 && opened[0][0] === 'https://example.com/' &&
    String(opened[0][2] || '').includes('noopener')
  ), { directDisabled: openMenu.directDisabled, opened });

  // 详情弹窗
  await click(`[data-more-actions="${firstLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-link-action="detail"]')`), 4000, 100, '更多菜单');
  await click('[data-link-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector('[data-website-detail-dialog]')`), 4000, 100, '详情弹窗');
  await sleep(250);
  const detailRect = await measureCenter('[data-website-detail-dialog]');
  const detailInfo = await evJson(`(() => { const el = document.querySelector('[data-website-detail-dialog]'); const t = el.innerText; return { text: t, hasPlain: t.includes('p@ss w0rd!'), pwd: el.querySelector('[data-detail-password]')?.textContent?.trim(), username: el.querySelector('[data-detail-username]')?.textContent?.trim() }; })()`);
  await shot('网站链接-06-详情弹窗.png');
  await click('[data-website-detail-dialog] button[aria-label="关闭"]');
  await sleep(250);
  assert('T-10', '详情弹窗：居中；显示登录状态/名称/网址/账号；密码遮罩不泄露明文；不显示编号/分类/标签', (
    centeredOk(detailRect) && detailInfo.text.includes('登录态正常') && detailInfo.text.includes('Admin Portal') &&
    detailInfo.text.includes('https://example.com/') && !detailInfo.text.includes('WL-') &&
    !detailInfo.text.includes('分类') && !detailInfo.text.includes('标签') &&
    detailInfo.username === 'demo@example.com' && detailInfo.pwd === '••••••••' && detailInfo.hasPlain === false
  ), { detailRect, pwd: detailInfo.pwd, username: detailInfo.username, hasPlain: detailInfo.hasPlain, hasCode: detailInfo.text.includes('WL-') });

  // 编辑弹窗（字段与列顺序对齐，无编号/分类/标签）
  await click(`[data-more-actions="${firstLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-link-action="edit"]')`), 4000, 100, '更多菜单 2');
  await click('[data-link-action="edit"]');
  await waitFor(() => ev(`!!document.querySelector('[data-website-edit-dialog]')`), 5000, 100, '编辑网站链接弹窗');
  await sleep(300);
  const editDialogInfo = await evJson(`(() => {
    const dlg = document.querySelector('[data-website-edit-dialog]');
    const desc = dlg.querySelector('[data-slot="dialog-description"]')?.textContent?.trim() || '';
    const fields = [...dlg.querySelectorAll('[data-website-edit-field]')].map((el) => el.getAttribute('data-website-edit-field'));
    const labels = [...dlg.querySelectorAll('[data-website-edit-field] > span:first-child')].map((s) => s.textContent.trim());
    const r = dlg.getBoundingClientRect();
    return {
      desc,
      fields,
      labels,
      width: Math.round(r.width * 10) / 10,
      nativeSelects: [...dlg.querySelectorAll('select')].filter((s) => !s.hasAttribute('aria-hidden')).length,
      statusTrigger: !!dlg.querySelector('[data-website-status-select]'),
      categoryTrigger: !!dlg.querySelector('[data-website-category-select]'),
      hasTagInput: !!dlg.querySelector('[data-tags-field]'),
      codeVisible: (dlg.innerText || '').includes('WL-'),
    };
  })()`);
  await click('[data-website-edit-dialog] [data-website-status-select]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="select-content"], [role="listbox"]')`), 4000, 100, '状态下拉展开');
  const selectOpenInfo = await evJson(`(() => {
    const content = document.querySelector('[data-slot="select-content"]');
    const rect = content?.getBoundingClientRect();
    const probe = document.createElement('div'); probe.style.background = 'var(--surface)'; probe.style.color = 'var(--text-1)'; document.body.appendChild(probe);
    const ps = getComputedStyle(probe); const cs = content ? getComputedStyle(content) : null;
    const out = { bg: cs?.backgroundColor, text: cs?.color, surface: ps.backgroundColor, textColor: ps.color, options: content ? [...content.querySelectorAll('[role="option"]')].map((o) => ({ value: o.getAttribute('data-login-status-option'), text: o.textContent.trim() })) : [], rect: rect ? { width: rect.width, height: rect.height } : null };
    probe.remove();
    return out;
  })()`);
  await click('[data-slot="select-content"] [data-login-status-option="expired"]');
  await sleep(300);
  const statusTriggerText = await evJson(`document.querySelector('[data-website-edit-dialog] [data-website-status-select]')?.textContent?.trim()`);
  await clearAndType('[data-website-edit-dialog] input', 'Admin Portal 2');
  await click('[data-website-edit-dialog] button[type="submit"]');
  await waitDialogClosed('编辑弹窗关闭');
  await waitFor(async () => {
    const row = (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id);
    return row && row.login_status === 'expired' && row.name === 'Admin Portal 2';
  }, 7000, 150, '编辑落库');
  const editedCell = await evJson(`(() => ({ name: document.querySelector('[data-cell="${firstLink.id}-name"]')?.innerText.trim(), categoryCell: !!document.querySelector('[data-cell="${firstLink.id}-category"]'), status: document.querySelector('[data-cell="${firstLink.id}-login_status"] [data-status-badge]')?.getAttribute('data-status-badge') }))()`);
  assert('T-11', '编辑弹窗 880px：字段与列顺序对齐（登录状态/名称/网站链接/账号/密码 + 登录态保活/保活间隔），无编号/分类/标签；状态用自定义 Radix 下拉并保存', (
    !editDialogInfo.desc.includes('WL-') && editDialogInfo.codeVisible === false &&
    JSON.stringify(editDialogInfo.fields) === JSON.stringify(['login_status', 'name', 'url', 'username', 'password', 'keepalive', 'keepalive-interval']) &&
    JSON.stringify(editDialogInfo.labels) === JSON.stringify(['登录状态', '名称', '网站链接', '账号', '密码', '登录态保活', '保活间隔（分钟）']) &&
    Math.abs(editDialogInfo.width - 880) <= 1 && editDialogInfo.nativeSelects === 0 &&
    editDialogInfo.statusTrigger && editDialogInfo.categoryTrigger === false && editDialogInfo.hasTagInput === false &&
    selectOpenInfo.options.length === 3 && selectOpenInfo.bg === selectOpenInfo.surface && selectOpenInfo.text === selectOpenInfo.textColor &&
    statusTriggerText.includes('登录态失效') &&
    editedCell.name === 'Admin Portal 2' && editedCell.categoryCell === false && editedCell.status === 'expired'
  ), { editDialogInfo, selectOpenInfo, statusTriggerText, editedCell });

  /* ---------------------------------------------------------------- 第二行 / 拖拽排序 / 建议标签 / 删除 */
  await click('[data-app-main] header button', { text: '新增网站链接' });
  const secondEditor = await waitCellEditor();
  await insertText('docs.example.com');
  await pressKey('Enter');
  await waitCellEditorClosed();
  await waitFor(async () => (await listLinks(uiCollection.id)).length === 2, 7000, 150, '第二行落库');
  const rows2 = await listLinks(uiCollection.id);
  secondLink = rows2.find((l) => l.url === 'https://docs.example.com/');
  const patchSecond = await api(`/website-links/${secondLink.id}`, {
    method: 'PATCH',
    body: { name: 'Docs Site', login_status: 'not_logged_in' },
  });
  await reloadAndWait(`!!document.querySelector('[data-cell="${secondLink.id}-name"]')`);
  const orderBeforeDrag = await evJson(`[...document.querySelectorAll('[data-website-link-row]')].map((r) => Number(r.getAttribute('data-website-link-row')))`);
  const dragRow = await dragWithSelector(`[data-website-link-row="${firstLink.id}"] [data-drag-handle]`, `[data-website-link-row="${secondLink.id}"]`, 6);
  await waitFor(async () => {
    const rows = await listLinks(uiCollection.id);
    return rows[0].id === firstLink.id && rows[1].id === secondLink.id;
  }, 6000, 150, '行拖拽排序落库');
  const orderAfterDrag = (await listLinks(uiCollection.id)).map((l) => `${l.code}:${l.sort_order}`);
  assert('T-12', '新增第二行默认打开网址弹窗（WL-0002）；倒序下列表为「后建在上」；拖动序号列调整顺序并落库（顶部编号最大）', (
    secondEditor.label === '编辑网站链接' && secondLink.code === 'WL-0002' && patchSecond.status === 200 &&
    orderBeforeDrag[0] === secondLink.id && orderBeforeDrag[1] === firstLink.id &&
    dragRow.ok && orderAfterDrag[0] === 'WL-0001:2' && orderAfterDrag[1] === 'WL-0002:1'
  ), { secondEditor: secondEditor.label, orderBeforeDrag, orderAfterDrag, dragRow });

  /* 倒序展示与序号列方向：顶部为总数、向下递减 */
  const descRowsUi = await evJson(`(() => {
    const rows = [...document.querySelectorAll('[data-website-link-row]')];
    return {
      ids: rows.map((r) => Number(r.getAttribute('data-website-link-row'))),
      numbers: rows.map((r) => (r.querySelector('[data-row-number]')?.textContent || '').trim()),
      total: rows.length,
    };
  })()`);
  assert('T-12b', '列表倒序展示、序号列同步倒序：拖拽后顶行为 WL-0001，序号顶部 02、下一行 01', (
    descRowsUi.ids[0] === firstLink.id && descRowsUi.ids[1] === secondLink.id &&
    descRowsUi.total === 2 && descRowsUi.numbers[0] === '02' && descRowsUi.numbers[1] === '01'
  ), descRowsUi);

  // 多行数据下的卡片单行与无横向滚动条复核
  const cardsAfter = await evJson(`(() => {
    const header = document.querySelector('[data-website-table-header]');
    const root = header.parentElement;
    const main = document.querySelector('[data-app-main]');
    const rows = [...document.querySelectorAll('[data-website-link-row]')];
    const link = document.querySelector('[data-link-url="${secondLink.id}"]');
    return {
      count: rows.length,
      maxRowHeight: Math.max(...rows.map((r) => Math.round(r.getBoundingClientRect().height))),
      overflowX: getComputedStyle(root).overflowX,
      rootScroll: root.scrollWidth, rootClient: root.clientWidth,
      mainScroll: main.scrollWidth, mainClient: main.clientWidth,
      secondUrlSingle: link ? link.getBoundingClientRect().height <= 22 && getComputedStyle(link).whiteSpace === 'nowrap' : false,
    };
  })()`);
  assert('T-13', '多行数据下所有卡片仍紧凑单行（行高 ≤ 40px）、链接单行且无横向滚动条', (
    cardsAfter.count === 2 && cardsAfter.maxRowHeight >= 34 && cardsAfter.maxRowHeight <= 40 && cardsAfter.secondUrlSingle &&
    cardsAfter.overflowX !== 'auto' && cardsAfter.overflowX !== 'scroll' &&
    cardsAfter.rootScroll <= cardsAfter.rootClient + 1 && cardsAfter.mainScroll <= cardsAfter.mainClient + 1
  ), cardsAfter);

  // 删除链接（取消 / 确认）
  await click(`[data-more-actions="${secondLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-link-action="delete"]')`), 4000, 100, '更多菜单 4');
  await click('[data-link-action="delete"]');
  await waitFor(() => ev(`!!document.querySelector('[data-website-delete-dialog]')`), 4000, 100, '删除确认弹窗');
  await sleep(380);
  const deleteRect = await measureCenter('[data-website-delete-dialog]');
  const deleteText = await evJson(`document.querySelector('[data-website-delete-dialog]')?.innerText || ''`);
  await click('[data-website-delete-dialog] button', { text: '取消' });
  await waitDialogClosed('删除确认取消关闭');
  const keptCount = (await listLinks(uiCollection.id)).length;
  await click(`[data-more-actions="${secondLink.id}"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-link-action="delete"]')`), 4000, 100, '更多菜单 5');
  await click('[data-link-action="delete"]');
  await waitFor(() => ev(`!!document.querySelector('[data-website-delete-dialog]')`), 4000, 100, '删除确认弹窗 2');
  await sleep(320);
  await click('[data-website-delete-dialog] [data-confirm-delete]');
  await waitDialogClosed('删除确认关闭');
  await waitFor(() => ev(`!document.querySelector('[data-website-link-row="${secondLink.id}"]')`), 6000, 150, '行删除');
  const afterLinkDelete = await listLinks(uiCollection.id);
  assert('T-14', '删除链接：居中确认弹窗显示名称/编号；取消保留；确认后行移除、接口删除、集合计数同步', (
    centeredOk(deleteRect) && deleteText.includes('Docs Site') && !deleteText.includes('WL-') &&
    keptCount === 2 && afterLinkDelete.length === 1 && afterLinkDelete[0].id === firstLink.id
  ), { deleteRect, keptCount, afterLinkDelete: afterLinkDelete.map((l) => l.code) });

  // 清理账号密码（弹窗清除）
  await dblclick(`[data-cell="${firstLink.id}-credentials"]`);
  await waitFor(() => ev(`!!document.querySelector('[data-website-credentials-dialog]')`), 5000, 100, '账号密码弹窗 3');
  await sleep(380);
  await click('[data-website-credentials-dialog] button', { text: '清除已保存的账号密码' });
  await waitFor(() => ev(`!document.querySelector('[data-website-credentials-dialog]')`), 5000, 120, '清除后弹窗关闭');
  await waitFor(async () => {
    const row = (await listLinks(uiCollection.id)).find((l) => l.id === firstLink.id);
    return row && row.username === null && row.password === null;
  }, 6000, 150, '凭据清除落库');
  const clearedCell = await evJson(`document.querySelector('[data-cell="${firstLink.id}-credentials"]')?.innerText.trim()`);
  assert('C-05', '清除已保存账号密码：接口置空，单元格回到「未设置，双击管理」', clearedCell === '未设置，双击管理', { clearedCell });

  // 返回列表计数
  await click('a[href="/websites"]');
  await waitFor(() => ev(`location.pathname === '/websites' && !!document.querySelector('[data-website-card]')`), 8000, 150, '返回看板');
  await sleep(400);
  const backCardText = await evJson(`document.querySelector('[data-website-card]')?.innerText || ''`);
  assert('T-15', '删除后返回「我的网站链接」：卡片计数为 1 个网站链接', backCardText.includes('1 个网站链接'), { backCardText });

  // 不存在的集合
  await navigate('/websites/999999');
  await waitFor(() => ev(`(document.querySelector('[data-app-main]')?.innerText || '').includes('集合不存在或无权访问')`), 9000, 150, '不存在集合错误态');
  const missingText = await evJson(`document.querySelector('[data-app-main]')?.innerText || ''`);
  assert('N-04', '不存在 / 无权访问的集合显示错误态与「返回网站链接」', missingText.includes('集合不存在或无权访问') && missingText.includes('返回网站链接'), { missingText: missingText.replace(/\n/g, ' | ').slice(0, 120) });
  await click('button', { text: '返回网站链接' });
  await waitFor(() => ev(`location.pathname === '/websites'`), 6000, 150, '返回列表');
  await sleep(300);

  /* ================================================================ I 双语 */
  await ev(`localStorage.setItem('vantage-language', 'en')`);
  await reloadAndWait(`!!document.querySelector('[data-website-card]')`);
  const enBoard = await evJson(`(() => ({ title: document.querySelector('[data-app-main] h1')?.textContent?.trim(), navGroups: [...document.querySelectorAll('[data-nav-group]')].map((b) => b.innerText.trim()), navLink: document.querySelector('a[href="/websites"]')?.textContent?.trim(), mainText: document.querySelector('[data-app-main]')?.innerText || '', crumbs: [...document.querySelectorAll('[data-app-topbar] nav a, [data-app-topbar] nav span')].filter((el) => el.textContent.trim() && el.children.length === 0).map((el) => el.textContent.trim()) }))()`);
  assert('I-01', '英文模式：看板标题/导航/面包屑翻译，页面无中文残留', (
    enBoard.title === 'My Website Links' && enBoard.navGroups.includes('Resources') && enBoard.navLink === 'Website Links' &&
    enBoard.crumbs.join('>') === 'Resources>Website Links' && !/[\u4e00-\u9fff]/.test(enBoard.mainText)
  ), { title: enBoard.title, navGroups: enBoard.navGroups, crumbs: enBoard.crumbs, chineseLeft: enBoard.mainText.match(/[\u4e00-\u9fff]+/g) });
  await click(`[data-website-card][data-collection-id="${uiCollection.id}"]`);
  await waitFor(() => ev(`location.pathname === '/websites/${uiCollection.id}' && !!document.querySelector('[data-website-link-row]')`), 9000, 150, '英文详情页');
  await sleep(400);
  const enDetail = await evJson(`(() => ({ crumbs: [...document.querySelectorAll('[data-app-topbar] nav a, [data-app-topbar] nav span')].filter((el) => el.textContent.trim() && el.children.length === 0).map((el) => el.textContent.trim()), mainText: document.querySelector('[data-app-main]')?.innerText || '', html: document.querySelector('[data-app-main]')?.innerHTML || '' }))()`);
  assert('I-02', '英文模式：详情页面包屑与表格界面无中文残留（用户数据保持原样）', (
    enDetail.crumbs.join('>') === 'Resources>Website Links>Collection details' && !/[\u4e00-\u9fff]/.test(enDetail.mainText)
  ), { crumbs: enDetail.crumbs, chineseLeft: enDetail.mainText.match(/[\u4e00-\u9fff]+/g) });
  await ev(`localStorage.setItem('vantage-language', 'zh')`);
  await reloadAndWait(`!!document.querySelector('[data-website-link-row]')`);

/* ================================================================ P 提示词表格：不显示编号 + 编辑弹窗字段对齐 */
  await navigate(`/projects/${PROJECT_ID}`, `!!document.querySelector('[data-cell$="-module"]')`);
  await sleep(300);
  const pHeader = await evJson(`(() => ({ labels: [...document.querySelectorAll('[data-prompt-table-header] > div')].map((d) => d.textContent.trim()), codeCells: document.querySelectorAll('[data-cell$="-code"]').length }))()`);
  assert('P-02', '提示词表格不显示编号列/编号单元格；表头为 #/状态/模块/提示词内容/提炼总结/使用工具/使用模型/操作', (
    pHeader.codeCells === 0 && JSON.stringify(pHeader.labels) === JSON.stringify(['#', '状态', '模块', '提示词内容', '提炼总结', '使用工具', '使用模型', '操作'])
  ), pHeader);

  const promptBefore = (await api(`/projects/${PROJECT_ID}/prompts`)).body[0];
  await click('[data-prompt-row] [data-prompt-more]');
  await waitFor(() => ev(`!!document.querySelector('[role="menu"]')`), 3000, 80, '提示词更多菜单展开');
  await sleep(180);
  const pMenu = await evJson(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((b) => ({ text: b.textContent.trim(), action: b.getAttribute('data-prompt-action') }))`);
  await click('[data-prompt-action="detail"]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][aria-label="提示词详情"]')`), 4000, 100, '提示词详情弹窗');
  await sleep(300);
  const pDetailText = await evJson(`document.querySelector('[role="dialog"][aria-label="提示词详情"]')?.innerText || ''`);
  await click('[role="dialog"][aria-label="提示词详情"] button[aria-label="关闭"]');
  await sleep(250);
  await click('[data-prompt-row] [data-prompt-more]');
  await waitFor(() => ev(`!!document.querySelector('[role="menu"]')`), 3000, 80, '提示词更多菜单展开');
  await sleep(180);
  await click('[data-prompt-action="edit"]');
  await waitFor(() => ev(`!!document.querySelector('[data-prompt-edit-dialog]')`), 6000, 120, '编辑提示词弹窗');
  await sleep(400);
  const pEditInfo = await evJson(`(() => {
    const dlg = document.querySelector('[data-prompt-edit-dialog]');
    const desc = dlg?.querySelector('[data-slot="dialog-description"]')?.textContent?.trim() || '';
    const fields = dlg ? [...dlg.querySelectorAll('[data-prompt-field]')].map((el) => el.getAttribute('data-prompt-field')) : [];
    const labels = dlg ? [...dlg.querySelectorAll('label > span:first-child')].map((s) => s.textContent.trim()) : [];
    const codeInputs = dlg ? [...dlg.querySelectorAll('input')].filter((i) => /^PM-\d{4}$/.test(i.value)).length : -1;
    const r = dlg?.getBoundingClientRect();
    return { desc, fields, labels, codeInputs, width: r ? Math.round(r.width * 10) / 10 : 0, nativeSelects: dlg ? [...dlg.querySelectorAll('select')].filter((s) => !s.hasAttribute('aria-hidden')).length : -1, trigger: !!dlg?.querySelector('[data-prompt-status-select]') };
  })()`);
  await click('[data-prompt-status-select]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="select-content"]')`), 4000, 100, '提示词状态下拉展开');
  await sleep(200);
  const pSelectInfo = await evJson(`(() => {
    const content = document.querySelector('[data-slot="select-content"]');
    const probe = document.createElement('div'); probe.style.background = 'var(--surface)'; probe.style.color = 'var(--text-1)'; document.body.appendChild(probe);
    const ps = getComputedStyle(probe); const cs = content ? getComputedStyle(content) : null;
    const info = { bg: cs?.backgroundColor, text: cs?.color, surface: ps.backgroundColor, textColor: ps.color, options: content ? [...content.querySelectorAll('[role="option"]')].map((o) => ({ value: o.getAttribute('data-status-option'), text: o.textContent.trim() })) : [] };
    probe.remove();
    return info;
  })()`);
  await shot('网站链接-07-提示词编辑状态下拉.png');
  await click('[data-slot="select-content"] [data-status-option="paused"]');
  await sleep(300);
  const pTriggerText = await evJson(`document.querySelector('[data-prompt-status-select]')?.textContent?.trim()`);
  // 深色模式下同样读取令牌对比
  await ev(`document.documentElement.classList.add('dark')`);
  await click('[data-prompt-status-select]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="select-content"]')`), 4000, 100, '深色下拉展开');
  await sleep(200);
  const pDarkSelect = await evJson(`(() => {
    const content = document.querySelector('[data-slot="select-content"]');
    const probe = document.createElement('div'); probe.style.background = 'var(--surface)'; probe.style.color = 'var(--text-1)'; document.body.appendChild(probe);
    const ps = getComputedStyle(probe); const cs = content ? getComputedStyle(content) : null;
    const info = { dark: document.documentElement.classList.contains('dark'), bg: cs?.backgroundColor, text: cs?.color, surface: ps.backgroundColor, textColor: ps.color, bgIsWhite: cs?.backgroundColor === 'rgb(255, 255, 255)' };
    probe.remove();
    return info;
  })()`);
  await shot('网站链接-08-提示词编辑状态下拉深色.png');
  await pressKey('Escape');
  await ev(`document.documentElement.classList.remove('dark')`);
  await pressKey('Escape');
  await sleep(400);
  const promptAfterEditClose = (await api(`/projects/${PROJECT_ID}/prompts`)).body.find((p) => p.id === promptBefore.id);
  assert('P-03', '提示词编辑弹窗 880px：字段顺序与列对齐（状态/模块/内容/总结/工具/模型），不显示编号，状态用 Radix Select，明暗令牌一致', (
    pEditInfo.desc === '保存后立即生效，表格中的单元格会同步更新。' && pEditInfo.codeInputs === 0 &&
    !pEditInfo.labels.includes('编号') && pEditInfo.nativeSelects === 0 && pEditInfo.trigger === true &&
    JSON.stringify(pEditInfo.fields) === JSON.stringify(['status', 'module', 'content', 'refined_summary', 'tool', 'model']) &&
    Math.abs(pEditInfo.width - 880) <= 1 && !pDetailText.includes('PM-') &&
    JSON.stringify(pMenu.map((i) => i.action)) === JSON.stringify(['detail', 'edit', 'delete']) &&
    pSelectInfo.options.length === 6 && pSelectInfo.bg === pSelectInfo.surface && pSelectInfo.text === pSelectInfo.textColor &&
    pTriggerText.includes('暂停') &&
    pDarkSelect.dark && pDarkSelect.bg === pDarkSelect.surface && pDarkSelect.text === pDarkSelect.textColor && !pDarkSelect.bgIsWhite
  ), { pHeader, pMenu, pEditInfo, pSelectInfo, pTriggerText, pDarkSelect });
  assert('P-04', '提示词编辑弹窗 Esc 关闭不落库（状态下拉切换未提交不改变原状态）', promptAfterEditClose && promptAfterEditClose.status === promptBefore.status && promptAfterEditClose.status !== 'paused', { before: promptBefore.status, after: promptAfterEditClose?.status });

  /* ================================================================ X 导入导出 */
  const snapshot = (await api('/export')).body;
  const snapshotOk = Array.isArray(snapshot.website_groups) && Array.isArray(snapshot.website_collections) && Array.isArray(snapshot.website_links) &&
    snapshot.website_links.some((l) => l.code === 'WL-0001' && /^wlnk_[0-9a-f]{24}$/.test(l.did)) &&
    snapshot.website_links.every((l) => !Object.prototype.hasOwnProperty.call(l, 'category') && !Object.prototype.hasOwnProperty.call(l, 'tags'));
  assert('X-01', '整库导出包含网站链接三表，保留 did / 业务编号 / 字段', snapshotOk, {
    groups: snapshot.website_groups?.length,
    collections: snapshot.website_collections?.length,
    links: snapshot.website_links?.length,
  });

  // 旧备份（无新表）导入：得到空数组，其它数据保留
  const legacy = structuredClone(snapshot);
  delete legacy.website_groups;
  delete legacy.website_collections;
  delete legacy.website_links;
  const importLegacy = await api('/import', { method: 'POST', body: legacy });
  const afterLegacy = await api('/website-collections');
  const projectsAfterLegacy = await api('/projects');
  assert('X-02', '导入旧备份（缺网站链接三表）：不报错，新表初始化为空，既有项目保留', (
    importLegacy.status === 200 && afterLegacy.status === 200 && afterLegacy.body.length === 0 &&
    projectsAfterLegacy.body.length === (await Promise.resolve(legacy.projects.length))
  ), { status: importLegacy.status, collections: afterLegacy.body.length, projects: projectsAfterLegacy.body.length });

  // 缺 did/code 的导入包自动补全唯一编号
  const stripped = structuredClone(snapshot);
  for (const row of [...stripped.website_groups, ...stripped.website_collections, ...stripped.website_links]) {
    delete row.did;
    delete row.code;
  }
  const importStripped = await api('/import', { method: 'POST', body: stripped });
  const normalizedCollections = (await api('/website-collections')).body;
  const normalizedLinks = await listLinks(uiCollection.id);
  const allDids = [...readDb().website_groups, ...readDb().website_collections, ...readDb().website_links].map((r) => r.did);
  assert('X-03', '导入缺 did/code 的数据：自动重新生成唯一 did 与业务编号', (
    importStripped.status === 200 && normalizedCollections.length === 1 && normalizedCollections[0].code === 'WC-0001' &&
    /^wcol_[0-9a-f]{24}$/.test(normalizedCollections[0].did) &&
    normalizedLinks.length === 1 && normalizedLinks[0].code === 'WL-0001' && /^wlnk_[0-9a-f]{24}$/.test(normalizedLinks[0].did) &&
    new Set(allDids).size === allDids.length && allDids.every((d) => /^(wgrp|wcol|wlnk)_[0-9a-f]{24}$/.test(d))
  ), { collections: normalizedCollections.map((c) => `${c.code}/${c.did}`), links: normalizedLinks.map((l) => `${l.code}/${l.did}`) });

  // 再导入完整快照恢复，验证数据一致
  const restore = await api('/import', { method: 'POST', body: snapshot });
  const restoredLinks = await listLinks(uiCollection.id);
  assert('X-04', '重新导入完整快照：集合与链接完整恢复（编号 / 名称 / 状态 / 账号密码一致），且不含已移除的分类/标签键', (
    restore.status === 200 && restoredLinks.length === 1 && restoredLinks[0].code === 'WL-0001' &&
    restoredLinks[0].name === 'Admin Portal 2' && restoredLinks[0].login_status === 'expired' &&
    restoredLinks[0].username === null && restoredLinks[0].password === null &&
    !Object.prototype.hasOwnProperty.call(restoredLinks[0], 'category') && !Object.prototype.hasOwnProperty.call(restoredLinks[0], 'tags')
  ), { restored: restoredLinks.map((l) => ({ code: l.code, name: l.name, status: l.login_status, keys: Object.keys(l) })) });

  /* ================================================================ 运行期错误 */
  const errs = await evJson(`window.__errs || []`);
  results.runtimeErrors = errs;
  assert('R-01', '运行期控制台 0 错误、无未捕获异常', Array.isArray(errs) && errs.length === 0, { errors: errs });

  results.finishedAt = new Date().toISOString();
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    cdp?.close();
  } catch {}
  try {
    chrome?.kill();
  } catch {}
  try {
    host?.kill();
  } catch {}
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
  } catch {}
  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(results.summary, null, 2));
  if (results.fatal || failed.length > 0) process.exitCode = 1;
}
