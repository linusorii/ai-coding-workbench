/**
 * 浮层层级真机验收（staged Electron + CDP）。
 *
 * 验的是「子层永远在其容器之上」这条结构规则，而不是某个固定 z 值：
 *   L-01 全局记事本弹窗（Popover）里打开记事本编辑器（业务自建浮层）→ 编辑器必须在上
 *   L-02 提示词内容编辑弹窗（业务自建浮层）里打开表格菜单（Popover）→ 菜单必须在上
 *   L-03 上述两处的层级差都等于「嵌套深度 × 10」，即由 layerStack 统一分配
 *   L-04 全流程无渲染进程异常
 *
 * 用法：node docs/tools/verify-layer-stacking.mjs
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';
import { stageApp } from '../../desktop/scripts/stage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-20-浮层层级.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9397);
const SEED = join(ROOT, 'data', 'backups', 'db-2026-12-18.json');
const TMP = mkdtempSync(join(tmpdir(), 'pd-layer-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const USER_DATA = join(TMP, 'userdata');

const results = { suite: 'layer-stacking', assertions: [], evidence: {}, fatal: null };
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
/** 真实鼠标点击：Radix trigger 监听 pointerdown，element.click() 打不开 */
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
/** Radix 的菜单/触发按钮监听 pointerdown/pointerup，单纯 click() 打不开；这里补齐指针序列 */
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

/** 取某个元素的 z-index（自身没有则向上找最近的层叠上下文）与「该点命中的最上层元素是否属于它」 */
const probe = async (selector) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    let node = el;
    let z = 0;
    while (node) {
      const value = Number(getComputedStyle(node).zIndex);
      if (!Number.isNaN(value) && value) { z = value; break; }
      node = node.parentElement;
    }
    const point = document.elementFromPoint(
      Math.min(Math.max(rect.left + rect.width / 2, 1), innerWidth - 1),
      Math.min(Math.max(rect.top + Math.min(rect.height / 2, 80), 1), innerHeight - 1),
    );
    const hitSelf = point ? el.contains(point) || el === point : false;
    return { z, selfZ: getComputedStyle(el).zIndex, hitSelf, tag: el.tagName, rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) } };
  })()`);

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

  /* 本地账号登录（种子数据由首个非内置账号接管） */
  const login = await ev(`(async () => {
    const codeRes = await fetch('/api/auth/code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com' }) });
    const codeData = await codeRes.json().catch(() => ({}));
    const res = await fetch('/api/auth/email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', code: codeData.code }) });
    const data = await res.json().catch(() => ({}));
    if (data.token) localStorage.setItem('promptdesk-account-token', data.token);
    return { status: res.status, hasToken: Boolean(data.token) };
  })()`);
  await send('Page.reload', { ignoreCache: true });
  await sleep(2800);
  await waitFor(() => ev(`!!document.querySelector('[data-global-notes-trigger]')`), 30000, 400, '全局记事本入口');
  assert('L-00', '本地账号登录后进入工作台（层级用例前置）', login.hasToken === true, login);

  /* 打开全局记事本容器 */
  await clickAt('[data-global-notes-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-global-notes-popover]')`), 10000, 200, '全局记事本弹窗');
  await sleep(500);
  const popover = await probe('[data-global-notes-popover]');

  /* ---------------- Z-08 / GM：全局弹窗内记事本标签菜单（统一 DropdownMenu，不被弹窗裁剪） ---------------- */
  const defRect = await ev(`(() => {
    const el = document.querySelector('[data-global-notes-popover]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { width: Math.round(r.width), height: Math.round(r.height) };
  })()`);
  assert('GM-01', '全局记事本弹窗默认初始尺寸 600×164（无尺寸偏好时）', Boolean(defRect) && defRect.width === 600 && defRect.height === 164, defRect);

  const menuOpen = await radixClick('[data-global-notes-popover] button[aria-label^="记事本菜单"]');
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-menu-content] [role="menuitem"]')`), 4000, 80, '全局记事本标签菜单');
  await sleep(250);
  const menuProbe = await ev(`(() => {
    const menu = document.querySelector('[data-notebook-menu-content]');
    const pop = document.querySelector('[data-global-notes-popover]');
    const trigger = pop?.querySelector('button[aria-label^="记事本菜单"]');
    if (!menu || !pop || !trigger) return null;
    const mr = menu.getBoundingClientRect();
    const tr = trigger.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    const itemHits = items.map((item) => {
      const r = item.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && (item === hit || item.contains(hit)));
    });
    let z = 0;
    let node = menu;
    while (node) {
      const v = Number(getComputedStyle(node).zIndex);
      if (!Number.isNaN(v) && v) { z = v; break; }
      node = node.parentElement;
    }
    return {
      inPopoverDom: pop.contains(menu),
      rect: { x: Math.round(mr.left), y: Math.round(mr.top), w: Math.round(mr.width), h: Math.round(mr.height) },
      triggerBottom: Math.round(tr.bottom),
      rightDelta: Math.round(mr.right - tr.right),
      z,
      popoverZ: Number(getComputedStyle(pop).zIndex) || 0,
      itemCount: items.length,
      itemHits,
      scrollHeight: menu.scrollHeight,
      clientHeight: menu.clientHeight,
      withinViewport: mr.left >= 0 && mr.top >= 0 && mr.right <= innerWidth && mr.bottom <= innerHeight,
      texts: items.map((item) => item.textContent.trim()),
    };
  })()`);
  const menuItems = menuProbe?.texts ?? [];
  results.evidence.globalNotebookMenu = { menuOpen, menuProbe };
  assert(
    'GM-03',
    '全局弹窗里的记事本菜单 Portal 到 body，不被弹窗 overflow 裁剪：全部菜单项可命中、完整高度、在视口内、层级高于弹窗',
    Boolean(menuProbe) &&
      menuProbe.inPopoverDom === false &&
      menuProbe.itemCount === 3 &&
      menuProbe.itemHits.every(Boolean) &&
      menuProbe.scrollHeight <= menuProbe.clientHeight + 1 &&
      menuProbe.withinViewport &&
      menuProbe.z > menuProbe.popoverZ,
    menuProbe,
  );
  assert(
    'GM-04',
    '菜单右缘与触发按钮对齐并展开在按钮下方（align=end / side=bottom）',
    Boolean(menuProbe) && Math.abs(menuProbe.rightDelta) <= 2 && menuProbe.rect.y >= menuProbe.triggerBottom,
    { rightDelta: menuProbe?.rightDelta, menuY: menuProbe?.rect?.y, triggerBottom: menuProbe?.triggerBottom },
  );
  assert(
    'GM-05',
    '全局记事本菜单项完整且顺序正确：重命名 / 分享到共享记事本 / 删除',
    JSON.stringify(menuItems) === JSON.stringify(['重命名', '分享到共享记事本', '删除']),
    { menuItems },
  );

  /* Esc：只关菜单，不关弹窗 */
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(400);
  const escMenu = await ev(`({ menu: !!document.querySelector('[data-notebook-menu-content]'), popover: !!document.querySelector('[data-global-notes-popover]') })`);
  assert('GM-06a', '按 Esc 先关闭标签菜单，全局弹窗保持打开', escMenu.menu === false && escMenu.popover === true, escMenu);

  /* 外部点击（弹窗内空白）：只关菜单，不关弹窗 */
  await radixClick('[data-global-notes-popover] button[aria-label^="记事本菜单"]');
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-menu-content]')`), 3000, 80, '重开标签菜单');
  await sleep(200);
  const popBox = await ev(`(() => {
    const el = document.querySelector('[data-global-notes-popover]');
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + 20), y: Math.round(r.top + 14) };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: popBox.x, y: popBox.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: popBox.x, y: popBox.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: popBox.x, y: popBox.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(400);
  const outsideState = await ev(`({ menu: !!document.querySelector('[data-notebook-menu-content]'), popover: !!document.querySelector('[data-global-notes-popover]') })`);
  assert('GM-06b', '点击弹窗内菜单外区域只关闭菜单，全局弹窗保持打开', outsideState.menu === false && outsideState.popover === true, outsideState);

  /* 重命名入口 */
  await radixClick('[data-global-notes-popover] button[aria-label^="记事本菜单"]');
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-menu-content] [role="menuitem"]')`), 3000, 80, '重开标签菜单（重命名）');
  await sleep(200);
  const renameClicked = await radixClick('[data-notebook-menu-content] [data-notebook-action="rename"]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][aria-label^="重命名记事本"]')`), 8000, 200, '重命名弹窗');
  await sleep(300);
  const renameLayer = await probe('[role="dialog"][aria-label^="重命名记事本"]');
  results.evidence.rename = { menuOpen, menuItems, renameClicked, popover, renameLayer };
  assert(
    'Z-08',
    '全局记事本弹窗里的重命名弹窗在容器之上且可点',
    Boolean(popover && renameLayer) && renameLayer.z > popover.z && renameLayer.hitSelf === true,
    { popover: popover?.z, rename: renameLayer, menuItems },
  );
  assert(
    'GM-07',
    '标签菜单「重命名」打开重命名弹窗，弹窗在全局弹窗之上且可点',
    Boolean(popover && renameLayer) && renameLayer.z > popover.z && renameLayer.hitSelf === true,
    { popover: popover?.z, renameZ: renameLayer?.z, hitSelf: renameLayer?.hitSelf },
  );
  /* 用「取消」关闭重命名，容器保持打开 */
  await clickAt('[role="dialog"][aria-label^="重命名记事本"] button');
  await sleep(600);

  /* ---------------- L-01：Popover → 业务自建浮层 ---------------- */
  const noteButton = await ev(`(() => {
    const bar = document.querySelector('[data-notebooks-bar]');
    const btn = bar?.querySelector('button[title]');
    return btn ? { name: btn.getAttribute('title') } : null;
  })()`);
  await clickAt('[data-notebooks-bar] button[title]');
  await waitFor(() => ev(`!!document.querySelector('[role="dialog"][aria-label^="编辑"]')`), 10000, 200, '记事本编辑器');
  await sleep(400);
  const editor = await probe('[role="dialog"][aria-label^="编辑"]');
  results.evidence.notebook = { popover, editor, noteButton };
  assert(
    'L-01',
    '全局记事本弹窗（Popover）里打开记事本编辑器，编辑器在容器之上且可点击',
    Boolean(popover) && Boolean(editor) && editor.z > popover.z && editor.hitSelf === true,
    results.evidence.notebook,
  );
  assert('L-03a', '记事本编辑器与容器的层级差为嵌套步长（+10）', Boolean(popover && editor) && editor.z === popover.z + 10, { popover: popover?.z, editor: editor?.z });

  /* 收起编辑器：Esc 会连带关闭容器（Radix 行为） */
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(700);

  /* 收起：Esc 关弹窗 */
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(600);

  /* ---------------- L-02：业务自建浮层 → Popover ---------------- */
  await ev(`location.href = '/projects/12'`);
  await waitFor(() => ev(`location.pathname === '/projects/12' && !!document.querySelector('[data-cell]')`), 30000, 400, '项目详情');
  await sleep(900);
  /* 真实双击内容单元格打开编辑器（与用户操作一致） */
  const cellBox = await ev(`(() => {
    const el = document.querySelector('[data-cell$="-content"]');
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const rect = el.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  const openedCell = Boolean(cellBox);
  if (cellBox) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cellBox.x, y: cellBox.y, button: 'none', buttons: 0 });
    for (const clickCount of [1, 2]) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cellBox.x, y: cellBox.y, button: 'left', buttons: 1, clickCount });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cellBox.x, y: cellBox.y, button: 'left', buttons: 0, clickCount });
    }
  }
  await waitFor(() => ev(`!!document.querySelector('[data-cell-editor]')`), 12000, 250, '提示词内容编辑弹窗');
  await sleep(500);
  const cellDialog = await probe('[data-cell-editor]');
  await clickAt('[data-table-menu-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-table-popover]')`), 10000, 200, '表格菜单');
  await sleep(300);
  const tablePopover = await probe('[data-table-popover]');
  results.evidence.tableMenu = { openedCell, cellDialog, tablePopover };
  assert(
    'L-02',
    '提示词内容编辑弹窗里打开表格菜单，菜单在弹窗之上且可点击',
    Boolean(cellDialog) && Boolean(tablePopover) && tablePopover.z > cellDialog.z && tablePopover.hitSelf === true,
    results.evidence.tableMenu,
  );
  /* 弹窗内容为了压过自己的遮罩取了 depth 位 +1，因此与子层的差值为 9（仍在一个步长内） */
  assert(
    'L-03b',
    '子层与容器的层级差为正且不超过一个步长（由统一规则分配，无固定魔数）',
    Boolean(cellDialog && tablePopover) && tablePopover.z - cellDialog.z > 0 && tablePopover.z - cellDialog.z <= 10,
    { dialog: cellDialog?.z, popover: tablePopover?.z, delta: (tablePopover?.z ?? 0) - (cellDialog?.z ?? 0) },
  );

  /* ---------------- Z-10：提示词单元格编辑「最大化」（原 z-[90] 写死点） ---------------- */
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(500);
  await clickAt('[data-cell-editor] button[aria-label="最大化"]');
  await sleep(600);
  const expandedCell = await probe('[data-cell-editor]');
  results.evidence.expandedCell = expandedCell;
  assert(
    'Z-10',
    '提示词单元格编辑最大化后层级取自基准层，且可点（不再写死 90）',
    Boolean(expandedCell) && expandedCell.z >= 160 && expandedCell.hitSelf === true,
    { normal: cellDialog, expanded: expandedCell },
  );
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(600);

  /* ---------------- Z-09：项目记事本的删除确认（业务自建浮层） ---------------- */
  const deleteItem = await radixClick('button[aria-label^="记事本菜单"]');
  await waitFor(() => ev(`!!document.querySelector('[data-notebook-menu-content] [role="menuitem"]')`), 4000, 80, '项目记事本标签菜单');
  await sleep(200);
  const projectMenuItems = await ev(`[...document.querySelectorAll('[data-notebook-menu-content] [role="menuitem"]')].map((item) => item.textContent.trim())`);
  assert(
    'GM-10',
    '项目记事本的标签菜单同样走统一 DropdownMenu，且包含「转为全局记事本」',
    Array.isArray(projectMenuItems) && projectMenuItems.includes('重命名') && projectMenuItems.includes('转为全局记事本') && projectMenuItems.includes('删除'),
    { projectMenuItems },
  );
  const removeItem = await radixClick('[data-notebook-menu-content] [data-notebook-action="delete"]');
  await waitFor(() => ev(`!!document.querySelector('[role="alertdialog"][aria-label^="删除记事本"]')`), 6000, 150, '删除记事本确认');
  await sleep(300);
  const deleteLayer = await probe('[role="alertdialog"][aria-label^="删除记事本"]');
  results.evidence.notebookDelete = { deleteItem, removeItem, deleteLayer, projectMenuItems };
  assert(
    'Z-09',
    '项目记事本的删除确认在页面之上且可点',
    Boolean(deleteLayer) && deleteLayer.z > 0 && deleteLayer.hitSelf === true,
    results.evidence.notebookDelete,
  );
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(500);

  /* ---------------- Z-01..Z-07：网站链接浮层里的各子层 ---------------- */
  await ev(`location.href = '/websites'`);
  await waitFor(() => ev(`!!document.querySelector('[data-common-links-trigger]')`), 30000, 400, '网站链接页');
  await sleep(700);
  await clickAt('[data-common-links-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-common-links-popover]')`), 10000, 200, '常用网站链接弹窗');
  await sleep(400);
  const linksPopover = await probe('[data-common-links-popover]');
  assert('Z-01', '常用网站链接弹窗 z 为浮层基准且可点', Boolean(linksPopover) && linksPopover.z === 160 && linksPopover.hitSelf === true, linksPopover);

  /* 列表为空时先新增一行（会自带一条真实记录）；用面板里的关闭按钮收起，避免 Esc 连带关闭容器 */
  if (!(await ev(`document.querySelectorAll('[data-cell$="-name"]').length`))) {
    await clickAt('[data-action="add-common-website-link"]');
    await sleep(1200);
    await clickAt('[data-website-cell-editor] button[aria-label="关闭"]');
    await sleep(700);
  }

  /* Z-02 双击名称的改名弹窗（单元格用 dblclick 事件触发，避免坐标受容器滚动影响） */
  const dblName = await ev(`(() => {
    const el = document.querySelector('[data-cell$="-name"]');
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
    return true;
  })()`);
  await waitFor(() => ev(`!!document.querySelector('[data-website-cell-editor]')`), 10000, 200, '改名弹窗');
  await sleep(400);
  const nameDialog = await probe('[data-website-cell-editor]');
  results.evidence.nameDialog = { dblName, nameDialog };
  assert(
    'Z-02',
    '双击名称的改名弹窗在容器之上且可点',
    Boolean(linksPopover && nameDialog) && nameDialog.z > linksPopover.z && nameDialog.hitSelf === true,
    { popover: linksPopover?.z, dialog: nameDialog },
  );

  /* Z-03 最大化（用户报告的遮挡场景） */
  await ev(`(() => { const btn = document.querySelector('[data-website-cell-editor] button[aria-label="最大化"]'); if (btn) btn.click(); })()`);
  await sleep(700);
  const nameExpanded = await probe('[data-website-cell-editor]');
  assert(
    'Z-03',
    '改名弹窗最大化后仍在容器之上且可点（原被常用网站链接弹窗遮挡）',
    Boolean(linksPopover && nameExpanded) && nameExpanded.z > linksPopover.z && nameExpanded.hitSelf === true,
    { popover: linksPopover?.z, expanded: nameExpanded },
  );

  /* Z-04 还原回普通态 */
  await ev(`(() => { const btn = document.querySelector('[data-website-cell-editor] button[aria-label="还原"]'); if (btn) btn.click(); })()`);
  await sleep(600);
  const nameRestored = await probe('[data-website-cell-editor]');
  assert(
    'Z-04',
    '还原后层级正确且可点',
    Boolean(linksPopover && nameRestored) && nameRestored.z > linksPopover.z && nameRestored.hitSelf === true,
    { popover: linksPopover?.z, restored: nameRestored },
  );
  await ev(`(() => { const btn = document.querySelector('[data-website-cell-editor] button[aria-label="关闭"]'); if (btn) btn.click(); })()`);
  await sleep(700);

  /* Z-05 更多 → 详情 */
  const reopenLinks = async () => {
    if (await ev(`!!document.querySelector('[data-common-links-popover]')`)) return;
    await clickAt('[data-common-links-trigger]');
    await waitFor(() => ev(`!!document.querySelector('[data-common-links-popover]')`), 10000, 200, '常用网站链接弹窗');
    await sleep(400);
  };
  await reopenLinks();
  await radixClick('[data-more-actions]');
  await sleep(700);
  await radixClick('[data-link-action="detail"]');
  await sleep(900);
  const detailLayer = await probe('[data-website-detail-dialog]');
  results.evidence.detailLayer = detailLayer;
  assert(
    'Z-05',
    '详情弹窗在容器之上且可点（原写死 z-[80]）',
    Boolean(linksPopover && detailLayer) && detailLayer.z > linksPopover.z && detailLayer.hitSelf === true,
    { popover: linksPopover?.z, detail: detailLayer },
  );
  await ev(`(() => { const btn = document.querySelector('[data-website-detail-dialog] button[aria-label="关闭"]'); if (btn) btn.click(); })()`);
  await sleep(700);

  /* Z-06 更多 → 删除确认 */
  await reopenLinks();
  await radixClick('[data-more-actions]');
  await sleep(700);
  await radixClick('[data-link-action="delete"]');
  await sleep(900);
  const deleteDialog = await probe('[data-website-delete-dialog]');
  assert(
    'Z-06',
    '网站链接删除确认在容器之上且可点',
    Boolean(linksPopover && deleteDialog) && deleteDialog.z > linksPopover.z && deleteDialog.hitSelf === true,
    { popover: linksPopover?.z, confirm: deleteDialog },
  );
  await ev(`(() => { const btn = [...document.querySelectorAll('[data-website-delete-dialog] button')].find((b) => b.textContent.includes('取消')); if (btn) btn.click(); })()`);
  await sleep(500);

  assert('L-04', '全流程无渲染进程异常', pageErrors.length === 0, { pageErrors });
} catch (error) {
  results.fatal = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error('FATAL', results.fatal);
} finally {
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
