/**
 * 真机 Electron · 表格下拉浮层与编辑器复制链路验收（真实 Electron 进程 + 独立临时 HOME）。
 *
 * 覆盖《2026-12-20-表格浮层与复制链路修复-验收文档》C 组（真实系统剪贴板，主进程 clipboard.read 读回）：
 *   D-01 无附件选区：copy 事件内同步写入 text/plain + text/html（preventDefault），系统剪贴板即时一致
 *   D-02 含附件选区：名称基线 → 原子覆盖为自包含载荷（3 张内联 data URL、alt 为绝对路径、无 /api/files/ 死链、无位图）
 *   D-03 窗口失焦（最小化）时复制：主进程 ClipboardItem 写入仍成功，系统剪贴板为完整载荷
 *   D-04 右键复制等价路径（主进程 webContents.copy()）：剪贴板为完整载荷（不依赖渲染端焦点）
 *   D-05 粘贴回编辑器：3 个附件重新上传为附件节点、正文无 base64
 *   D-06 编辑弹窗内表格下拉：层级高于弹窗（layerStack 按深度分配）、命中浮层内部、5×8=40 格铺满、选中仅边框变色
 *   D-07 最大化编辑器内表格下拉同样高于容器；Esc 只关浮层不关弹窗
 *   D-08 浮层打开时点击弹窗内非浮层区域：只关浮层，弹窗保持打开
 *   D-09 全程无渲染进程异常
 *
 * 用法：node docs/tools/verify-desktop-clipboard.mjs [--exe=<已安装客户端 exe>]
 * 结果：docs/验收/验收结果-2026-12-20-真机浮层与复制.json + 截图 docs/验收/真机-浮层-01-表格下拉.png
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-20-真机浮层与复制.json');
const DEBUG_PORT = Number(process.env.PD_VERIFY_DEBUG_PORT || 9394);
const INSPECT_PORT = Number(process.env.PD_VERIFY_INSPECT_PORT || 9395);
const TMP = mkdtempSync(join(tmpdir(), 'pd-desktop-clip-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const USER_DATA = join(TMP, 'userdata');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const EXE_ARG = process.argv.slice(2).find((arg) => arg.startsWith('--exe='))?.slice('--exe='.length) || '';
/** 独立 Electron 进程读取系统剪贴板：安装版 fuse 关闭了 --inspect，不能依赖主进程调试端口 */
const CLIPBOARD_HELPER_DIR = join(ROOT, 'docs', 'tools', 'electron-clipboard-helper');
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = {
  startedAt: new Date().toISOString(),
  environment: { debugPort: DEBUG_PORT, inspectPort: INSPECT_PORT, home: HOME, exe: EXE_ARG || '(staged)', seed: SEED_FILE },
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
async function waitFor(fn, timeout = 15000, interval = 150, label = 'condition') {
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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 240)}）`);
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
function openCdp(wsUrl, onEvent) {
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
      onEvent?.(message);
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
let mainCdp = null;
let runtime = null;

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
async function mainEval(expression) {
  const result = await mainCdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(`MAIN_EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
  }
  return result.result.value;
}
async function shot(name) {
  const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ROOT, 'docs', '验收', name), Buffer.from(data.data, 'base64'));
  results.screenshots.push(name);
}
async function mouse(type, x, y, extra = {}) {
  await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
}
async function clickAt(x, y) {
  await mouse('mouseMoved', x, y, { button: 'none', buttons: 0 });
  await mouse('mousePressed', x, y);
  await mouse('mouseReleased', x, y);
  await sleep(160);
}
async function click(selector) {
  const pos = await waitFor(() => evJson(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`), 8000, 120, `元素 ${selector}`);
  await clickAt(pos.x, pos.y);
}
async function keyEvent(opts) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...opts });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...opts });
  await sleep(80);
}
async function ctrlKey(letter, vk) {
  await keyEvent({ modifiers: 2, key: letter.toLowerCase(), code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
async function pressEscape() {
  await keyEvent({ key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
}

/**
 * 系统剪贴板真值：由独立 Electron 进程（docs/tools/electron-clipboard-helper）读取，
 * 等价于目标应用（Word / 浏览器 / AI 对话框）看到的内容；不依赖被测窗口的焦点或主进程调试端口。
 */
function readSystemClipboard() {
  const helperExe = ensureElectron();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = spawnSync(helperExe, [CLIPBOARD_HELPER_DIR], { env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  const line = String(run.stdout || '')
    .split('\n')
    .find((row) => row.startsWith('PD_CLIPBOARD_JSON '));
  if (!line) {
    return { types: [], text: '', html: '', pngBytes: 0, error: `helper failed: ${String(run.stderr || run.error || '').slice(0, 200)}` };
  }
  return JSON.parse(line.slice('PD_CLIPBOARD_JSON '.length));
}
/** 写入占位文本（staged 模式走主进程；安装版走渲染端 navigator.clipboard.writeText） */
async function writePlaceholder(text) {
  if (mainCdp) {
    try {
      await mainEval(`(async () => { const { clipboard } = process.mainModule.require('electron'); await clipboard.writeText(${JSON.stringify(text)}); return true; })()`);
      return true;
    } catch {
      /* fall through */
    }
  }
  try {
    return await ev(`navigator.clipboard.writeText(${JSON.stringify(text)}).then(() => true).catch(() => false)`);
  } catch {
    return false;
  }
}

async function api(path, { method = 'GET', body, token, headers } = {}) {
  const res = await fetch(`${runtime.origin}/api${path}`, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof Buffer) ? { 'Content-Type': 'application/json' } : {}),
      ...(body instanceof Buffer ? { 'Content-Type': 'application/octet-stream' } : {}),
      'x-pd-key': runtime.key,
      ...(token ? { 'x-pd-account': token } : {}),
      ...(headers || {}),
    },
    body: body === undefined ? undefined : body instanceof Buffer ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}
async function uploadFile(token, promptId, name, mime, buffer) {
  const params = new URLSearchParams({ prompt_id: String(promptId), name, mime });
  const res = await fetch(`${runtime.origin}/api/files?${params.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-pd-key': runtime.key, 'x-pd-account': token },
    body: buffer,
  });
  const data = await res.json();
  if (!res.ok || !data?.id) throw new Error(`上传附件失败：${res.status} ${JSON.stringify(data)}`);
  return data;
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
  appProcess = spawn(launchExe, [`--inspect=${INSPECT_PORT}`, ...launchArgs], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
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

  /* 主进程调试端口只在 staged 模式（未打包 fuse）可用；安装版 fuse 关闭 --inspect，相关用例走替代路径 */
  try {
    const mainTarget = await waitFor(async () => {
      const list = await fetch(`http://127.0.0.1:${INSPECT_PORT}/json/list`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json());
      return list[0] || null;
    }, 8000, 300, '主进程调试端口');
    mainCdp = openCdp(mainTarget.webSocketDebuggerUrl);
    await mainCdp.ready;
    await mainCdp.send('Runtime.enable');
  } catch {
    mainCdp = null;
  }

  await waitFor(() => ev(`!!document.querySelector('[data-login-gate]')`).catch(() => false), 15000, 150, '工作台登录弹窗');
  runtime = JSON.parse(readFileSync(join(HOME, 'runtime.json'), 'utf8'));

  /* 工作台登录：Google 本机账号（首个非内置账号接管种子数据并成为管理员） */
  await click('[data-login-oauth="google"]');
  await waitFor(() => ev(`!document.querySelector('[data-login-gate]') && !!document.querySelector('[data-app-shell]') && !!document.querySelector('[data-project-card]')`), 15000, 200, '登录后进入工作台');
  const token = await ev(`localStorage.getItem('promptdesk-account-token')`);
  if (!token) throw new Error('未取得本机账号 token');

  /* 准备样本：项目 12 新增一条提示词 = 两段文字 + 三张 PNG 附件 */
  const PROJECT_ID = 12;
  const created = (await api(`/projects/${PROJECT_ID}/prompts`, { method: 'POST', body: { sort_order: 999 }, token })).data;
  if (!created?.id) throw new Error('创建验收提示词失败');
  const promptId = created.id;
  const png = Buffer.from(PNG_BASE64, 'base64');
  const img1 = await uploadFile(token, promptId, '浮层验收-01.png', 'image/png', png);
  const img2 = await uploadFile(token, promptId, '浮层验收-02.png', 'image/png', png);
  const img3 = await uploadFile(token, promptId, '浮层验收-03.png', 'image/png', png);
  const tag = (meta) =>
    `<a data-attachment="" data-file="${meta.id}" data-name="${meta.name}" data-size="${meta.size}" data-mime="${meta.mime}" data-kind="${meta.kind}" data-url="${meta.url}" data-path="${meta.storage_path}" data-code="${meta.code}" href="${meta.url}">${meta.name}</a>`;
  const content = `<p>浮层验收第一段：社区数据是否需要更新。</p><p>图一${tag(img1)}图二${tag(img2)}图三${tag(img3)}</p>`;
  const patched = await api(`/prompts/${promptId}`, { method: 'PATCH', body: { content }, token });
  if (patched.status !== 200) throw new Error(`写入样本正文失败：${patched.status}`);
  const pathSep = String(DATA_DIR).includes('\\') ? '\\' : '/';
  const absOf = (storagePath) =>
    `${String(DATA_DIR).replace(/[\\/]+$/, '')}${pathSep}${String(storagePath).split('/').join(pathSep)}`;
  const img1Abs = absOf(img1.storage_path);

  /* 打开项目详情并进入提示词内容编辑弹窗 */
  await cdp.send('Page.navigate', { url: `${runtime.origin}/projects/${PROJECT_ID}` });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-cell="${promptId}-content"]')`), 20000, 200, '项目详情行');
  const cellPos = await evJson(`(() => {
    const el = document.querySelector('[data-cell="${promptId}-content"]');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouse('mouseMoved', cellPos.x, cellPos.y, { button: 'none', buttons: 0 });
  for (const clickCount of [1, 2]) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cellPos.x, y: cellPos.y, button: 'left', buttons: 1, clickCount });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cellPos.x, y: cellPos.y, button: 'left', buttons: 0, clickCount });
  }
  await waitFor(() => ev(`!!document.querySelector('[data-cell-editor] .rt-content')`), 10000, 150, '内容编辑弹窗');
  await sleep(700);

  /* ============================================================ D-01 无附件选区：同步写入（真实键盘选区 + Ctrl+C） */
  await ev(`document.querySelector('[data-cell-editor] .rt-content').focus(); true`);
  await keyEvent({ modifiers: 2, key: 'Home', code: 'Home', windowsVirtualKeyCode: 36, nativeVirtualKeyCode: 36 });
  await keyEvent({ modifiers: 8, key: 'End', code: 'End', windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35 });
  await sleep(200);
  const domSelected = await ev(`window.getSelection()?.toString() || ''`);
  await ctrlKey('c', 67);
  await sleep(150);
  const clipPlain = await readSystemClipboard();
  const plainTypes = (clipPlain.types || []).flat();
  results.evidence.d01 = {
    domSelected,
    system: { types: clipPlain.types, text: clipPlain.text, htmlHead: (clipPlain.html || '').slice(0, 160), htmlLen: (clipPlain.html || '').length },
  };
  assert(
    'D-01',
    '无附件选区复制（真实键盘选区 + Ctrl+C）：同步写入 text/plain + text/html，系统剪贴板即时为选区内容且无位图',
    domSelected.trim() === '浮层验收第一段：社区数据是否需要更新。' &&
      plainTypes.includes('text/plain') && plainTypes.includes('text/html') &&
      !plainTypes.includes('image/png') &&
      clipPlain.text.trim() === '浮层验收第一段：社区数据是否需要更新。' &&
      (clipPlain.html || '').includes('浮层验收第一段') &&
      !(clipPlain.html || '').includes('/api/files/'),
    results.evidence.d01,
  );

  /* ============================================================ D-02 含附件选区：名称基线 → 原子覆盖 */
  await ev(`document.querySelector('[data-cell-editor] .rt-content').focus(); true`);
  await ctrlKey('a', 65);
  await sleep(150);
  await ctrlKey('c', 67);
  await sleep(60);
  const baseline = await readSystemClipboard();
  await sleep(1800);
  const clipRich = await readSystemClipboard();
  const dataUrlCount = (clipRich.html || '').match(/data:image\/png;base64,/g)?.length ?? 0;
  const imgCount = (clipRich.html || '').match(/<img/g)?.length ?? 0;
  results.evidence.d02 = {
    baseline: { textLen: (baseline.text || '').length, hasApiLink: (baseline.html || '').includes('/api/files/'), textHead: (baseline.text || '').slice(0, 40) },
    final: { types: clipRich.types, imgCount, dataUrlCount, hasApiLink: (clipRich.html || '').includes('/api/files/'), altSample: (clipRich.html || '').match(/alt="[^"]+"/)?.[0], textLen: (clipRich.text || '').length, hasPicMarker: (clipRich.text || '').includes('[图片: '), pngBytes: clipRich.pngBytes },
  };
  assert(
    'D-02',
    '含附件选区复制：名称基线无死链；物化后原子覆盖为 3 张内联 data URL（alt 为绝对路径、无 /api/files/、图文混合无位图）',
    !(baseline.html || '').includes('/api/files/') &&
      clipRich.types?.some((list) => list.includes('text/plain')) === true &&
      clipRich.types?.some((list) => list.includes('text/html')) === true &&
      clipRich.types?.some((list) => list.includes('image/png')) !== true &&
      imgCount === 3 && dataUrlCount === 3 &&
      !(clipRich.html || '').includes('/api/files/') &&
      (clipRich.html || '').includes(`alt="${img1Abs}"`) &&
      (clipRich.text || '').includes(`[图片: ${img1Abs}]`) &&
      (clipRich.text || '').includes('浮层验收第一段'),
    results.evidence.d02,
  );

  /* ============================================================ D-05 粘贴回编辑器（先验证，避免后续操作破坏选区） */
  await ev(`document.querySelector('[data-cell-editor] .rt-content').focus(); true`);
  await ctrlKey('a', 65);
  await keyEvent({ key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
  await sleep(250);
  const clearedTextLen = await ev(`document.querySelector('[data-cell-editor] .rt-content').innerText.trim().length`);
  await ctrlKey('v', 86);
  const pasteState = await waitFor(async () => {
    const state = await evJson(`(() => {
      const root = document.querySelector('[data-cell-editor] .rt-content');
      return {
        attachments: root.querySelectorAll('[data-attachment]').length,
        dataImages: root.querySelectorAll('img[src^="data:image/"]').length,
        textLen: root.innerText.trim().length,
      };
    })()`);
    return state.attachments >= 3 && state.dataImages === 0 ? state : null;
  }, 12000, 250, '粘贴回编辑器出现 3 个附件');
  results.evidence.d05 = { clearedTextLen, pasteState };
  assert(
    'D-05',
    '粘贴回编辑器：3 个附件重新物化为附件节点，正文无 base64 残留',
    clearedTextLen === 0 && pasteState.attachments === 3 && pasteState.dataImages === 0 && pasteState.textLen > 10,
    results.evidence.d05,
  );
  await sleep(300);

  /* ============================================================ D-03 失焦等价路径：navigator.clipboard.write 拒绝（NotAllowedError）时仍完整写入 */
  await ev(`document.querySelector('[data-cell-editor] .rt-content').focus(); true`);
  await ctrlKey('a', 65);
  await sleep(180);
  const placeholderWritten = await writePlaceholder('PLACEHOLDER');
  /* 模拟窗口失焦 / 原生右键菜单弹出时的真实错误：navigator.clipboard.write 抛 NotAllowedError。
     只有走 Electron 主进程 ClipboardItem 通道才能成功 —— 这正是 v0.14.8 的修复点。 */
  const writeBlocked = await ev(`(() => {
    try {
      Object.defineProperty(navigator.clipboard, 'write', { value: () => Promise.reject(new DOMException('Document is not focused', 'NotAllowedError')), configurable: true });
      return true;
    } catch { return false; }
  })()`);
  await ctrlKey('c', 67);
  await sleep(80);
  const unfocusedBaseline = await readSystemClipboard();
  await sleep(2200);
  const clipUnfocused = await readSystemClipboard();
  const unfocusedToasts = await ev(`([...document.querySelectorAll('[data-sonner-toast]')].map((el) => el.innerText).join(' | '))`);
  results.evidence.d03 = {
    placeholderWritten, writeBlocked,
    baselineTextLen: (unfocusedBaseline.text || '').length,
    types: clipUnfocused.types,
    imgCount: (clipUnfocused.html || '').match(/<img/g)?.length ?? 0,
    dataUrlCount: (clipUnfocused.html || '').match(/data:image\/png;base64,/g)?.length ?? 0,
    hasApiLink: (clipUnfocused.html || '').includes('/api/files/'),
    textLen: (clipUnfocused.text || '').length,
    toasts: unfocusedToasts.slice(0, 160),
  };
  assert(
    'D-03',
    '失焦等价路径（navigator.clipboard.write 抛 NotAllowedError）时复制含附件选区：走主进程 ClipboardItem 写入仍成功，系统剪贴板为完整自包含载荷',
    placeholderWritten === true && writeBlocked === true &&
      clipUnfocused.types?.some((list) => list.includes('text/plain')) === true &&
      results.evidence.d03.imgCount === 3 && results.evidence.d03.dataUrlCount === 3 &&
      results.evidence.d03.hasApiLink === false &&
      (clipUnfocused.text || '').includes('浮层验收第一段') &&
      !/复制失败/.test(unfocusedToasts),
    results.evidence.d03,
  );
  /* staged 模式可再验证真实最小化（安装版 fuse 关闭调试端口，无法从主进程最小化） */
  if (mainCdp) {
    await mainEval(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); BrowserWindow.getAllWindows()[0].minimize(); return true; })()`);
    await sleep(500);
    const minimizedFocus = await ev(`document.hasFocus()`);
    await ctrlKey('c', 67);
    await sleep(2200);
    const clipMinimized = await readSystemClipboard();
    await mainEval(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); const w = BrowserWindow.getAllWindows()[0]; w.restore(); w.focus(); return true; })()`);
    await sleep(600);
    results.evidence.d03.minimizedFocus = minimizedFocus;
    results.evidence.d03.minimizedImgCount = (clipMinimized.html || '').match(/<img/g)?.length ?? 0;
    assert(
      'D-03b',
      '真实最小化（hasFocus=false）时复制含附件选区：主进程写入仍成功（3 张内联图）',
      minimizedFocus === false && results.evidence.d03.minimizedImgCount === 3,
      { minimizedFocus, minimizedImgCount: results.evidence.d03.minimizedImgCount },
    );
  }

  /* ============================================================ D-04 右键复制等价路径（主进程 webContents.copy 触发渲染层 copy 事件） */
  await ev(`document.querySelector('[data-cell-editor] .rt-content').focus(); true`);
  await ctrlKey('a', 65);
  await sleep(200);
  if (mainCdp) {
    await mainEval(`(async () => { const { BrowserWindow } = process.mainModule.require('electron'); BrowserWindow.getAllWindows()[0].webContents.copy(); return true; })()`);
  } else {
    /* 无主进程调试端口：走 Chromium 原生编辑命令 copy（与 webContents.copy 同一条渲染端 copy 事件链路） */
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67, commands: ['copy'] });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67 });
  }
  await sleep(60);
  const rightBaseline = await readSystemClipboard();
  await sleep(2200);
  const clipRightClick = await readSystemClipboard();
  const rightTypes = (clipRightClick.types || []).flat();
  const rightImgCount = (clipRightClick.html || '').match(/<img/g)?.length ?? 0;
  const rightDataUrlCount = (clipRightClick.html || '').match(/data:image\/png;base64,/g)?.length ?? 0;
  results.evidence.d04 = {
    baseline: { textLen: (rightBaseline.text || '').length, hasApiLink: (rightBaseline.html || '').includes('/api/files/') },
    types: clipRightClick.types,
    imgCount: rightImgCount,
    dataUrlCount: rightDataUrlCount,
    hasApiLink: (clipRightClick.html || '').includes('/api/files/'),
    /* D-05 粘贴回编辑器会把图片重新上传为新的附件文件（新存储路径），因此这里只断言 alt 为绝对路径 */
    hasAbsAlt: /alt="(?:[A-Za-z]:\\|\/)/.test(clipRightClick.html || ''),
    altSample: (clipRightClick.html || '').match(/alt="[^"]+"/)?.[0],
    textLen: (clipRightClick.text || '').length,
    textHead: (clipRightClick.text || '').slice(0, 40),
  };
  assert(
    'D-04',
    '右键「复制」（主进程 webContents.copy）走同一条复制链路：基线无死链，随后原子覆盖为 3 张内联 data URL（alt 绝对路径）',
    !(rightBaseline.html || '').includes('/api/files/') &&
      rightTypes.includes('text/plain') && rightTypes.includes('text/html') &&
      rightImgCount === 3 && rightDataUrlCount === 3 &&
      results.evidence.d04.hasApiLink === false && results.evidence.d04.hasAbsAlt === true &&
      (clipRightClick.text || '').includes('[图片: '),
    results.evidence.d04,
  );

  /* ============================================================ D-06 编辑弹窗（z-50）内表格下拉 */
  await click('[data-table-menu-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-table-popover]')`), 5000, 100, '表格下拉打开');
  await sleep(300);
  const popover = await evJson(`(() => {
    const pop = document.querySelector('[data-table-popover]');
    const dialog = pop.closest('[data-cell-editor]') || document.querySelector('[data-cell-editor]');
    const r = pop.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 100));
    const grid = pop.querySelector('[data-table-grid]');
    const cells = [...pop.querySelectorAll('[data-table-cell]')];
    const gridRect = grid.getBoundingClientRect();
    const last = cells[cells.length - 1].getBoundingClientRect();
    const firstRow = cells.slice(0, 8).map((el) => el.getBoundingClientRect());
    const popCs = getComputedStyle(pop);
    const contentRight = r.right - parseFloat(popCs.borderRightWidth || '0') - parseFloat(popCs.paddingRight || '0');
    const round = (v) => Math.round(v * 10) / 10;
    return {
      z: getComputedStyle(pop).zIndex,
      dialogZ: dialog ? getComputedStyle(dialog).zIndex : null,
      hitInsidePopover: hit ? pop.contains(hit) : false,
      cells: cells.length,
      cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      cellWidths: firstRow.map((cell) => round(cell.width)),
      cellHeights: firstRow.map((cell) => round(cell.height)),
      gridRightInset: round(contentRight - gridRect.right),
      lastCellGap: round(gridRect.right - (last.left + last.width)),
      gap: getComputedStyle(grid).columnGap,
      vh: innerHeight,
      inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    };
  })()`);
  const gridCell24 = await evJson(`(() => { const el = document.querySelector('[data-table-popover] [data-table-cell="2-4"]'); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await mouse('mouseMoved', gridCell24.x, gridCell24.y, { button: 'none', buttons: 0 });
  await sleep(200);
  const cellStyle = await evJson(`(() => {
    const active = document.querySelector('[data-table-popover] [data-table-cell="2-4"]');
    const inactive = document.querySelector('[data-table-popover] [data-table-cell="4-7"]');
    const read = (el) => {
      const cs = getComputedStyle(el);
      return { borderTopColor: cs.borderTopColor, outlineStyle: cs.outlineStyle, outlineColor: cs.outlineColor, boxShadow: cs.boxShadow, backgroundColor: cs.backgroundColor };
    };
    return { active: read(active), inactive: read(inactive) };
  })()`);
  await shot('真机-浮层-01-表格下拉.png');
  results.evidence.d06 = { popover, cellStyle };
  assert(
    'D-06',
    '编辑弹窗内表格下拉：浮层层级高于弹窗（由 layerStack 按嵌套深度分配）且命中浮层内部；5×8=40 格、8 列正方形等宽铺满（gap 4px、右侧无留白）',
    Number(popover.z) > Number(popover.dialogZ) && Number(popover.z) >= 160 && popover.hitInsidePopover === true &&
      popover.cells === 40 && popover.cols === 8 &&
      popover.cellWidths.every((w) => w >= 18 && Math.abs(w - popover.cellWidths[0]) <= 0.2) &&
      popover.cellWidths.every((w, i) => Math.abs(w - popover.cellHeights[i]) <= 0.6) &&
      popover.gap === '4px' && Math.abs(popover.gridRightInset) <= 0.8 && Math.abs(popover.lastCellGap - 4) <= 0.8 &&
      popover.inViewport === true,
    results.evidence.d06,
  );
  assert(
    'D-06b',
    '网格方块选中态只变边框色（brand ≠ 默认），无可见 outline / box-shadow / 背景高亮',
    cellStyle.active.borderTopColor !== cellStyle.inactive.borderTopColor &&
      (cellStyle.active.outlineStyle === 'none' || cellStyle.active.outlineColor === 'rgba(0, 0, 0, 0)') &&
      cellStyle.active.outlineColor === cellStyle.inactive.outlineColor &&
      cellStyle.active.boxShadow === 'none' &&
      cellStyle.active.backgroundColor === cellStyle.inactive.backgroundColor,
    cellStyle,
  );

  /* ============================================================ D-08 点击弹窗内非浮层区域：只关浮层 */
  const outsidePoint = await evJson(`(() => {
    const editor = document.querySelector('[data-cell-editor] .rt-content').getBoundingClientRect();
    const pop = document.querySelector('[data-table-popover]').getBoundingClientRect();
    const vh = innerHeight;
    let x = editor.left + 24;
    let y = Math.min(editor.bottom - 20, vh - 12);
    if (y >= pop.top && y <= pop.bottom && x >= pop.left && x <= pop.right) y = Math.max(editor.top + 8, 20);
    const hit = document.elementFromPoint(x, y);
    return { x, y, hitInPopover: hit ? pop.contains ? false : false : null, hitTag: hit ? hit.tagName : null };
  })()`);
  const hitInside = await ev(`(() => {
    const pop = document.querySelector('[data-table-popover]');
    const hit = document.elementFromPoint(${outsidePoint.x}, ${outsidePoint.y});
    return pop ? pop.contains(hit) : null;
  })()`);
  await clickAt(outsidePoint.x, outsidePoint.y);
  await sleep(450);
  const afterOutsideClick = await evJson(`({ popoverOpen: !!document.querySelector('[data-table-popover]'), dialogOpen: !!document.querySelector('[data-cell-editor]') })`);
  results.evidence.d08 = { outsidePoint, hitInside, afterOutsideClick };
  assert(
    'D-08',
    '浮层打开时点击弹窗内非浮层区域：只关闭浮层，编辑弹窗保持打开',
    hitInside === false && afterOutsideClick.popoverOpen === false && afterOutsideClick.dialogOpen === true,
    results.evidence.d08,
  );

  /* ============================================================ D-07 最大化编辑器（z-90）：浮层仍 160；Esc 只关浮层 */
  await ev(`(() => { const btn = [...document.querySelectorAll('[data-cell-editor] button')].find((b) => b.getAttribute('aria-label') === '最大化' || b.title === '最大化'); btn?.click(); return !!btn; })()`);
  await waitFor(() => ev(`!!document.querySelector('[data-cell-editor] button[aria-label="还原"]')`), 4000, 100, '进入最大化编辑');
  await sleep(500);
  await click('[data-table-menu-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-table-popover]')`), 5000, 100, '最大化下表格下拉打开');
  await sleep(300);
  const expandedPopover = await evJson(`(() => {
    const pop = document.querySelector('[data-table-popover]');
    const r = pop.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 100));
    const dialog = document.querySelector('[data-cell-editor]');
    return {
      z: getComputedStyle(pop).zIndex,
      dialogZ: dialog ? getComputedStyle(dialog).zIndex : null,
      hitInsidePopover: hit ? pop.contains(hit) : false,
      cells: pop.querySelectorAll('[data-table-cell]').length,
    };
  })()`);
  await pressEscape();
  await sleep(500);
  const afterEsc = await evJson(`({ popoverOpen: !!document.querySelector('[data-table-popover]'), dialogOpen: !!document.querySelector('[data-cell-editor]'), stillExpanded: !!document.querySelector('[data-cell-editor] button[aria-label="还原"]') })`);
  results.evidence.d07 = { expandedPopover, afterEsc };
  assert(
    'D-07',
    '最大化编辑器内表格下拉层级高于编辑器且命中浮层；Esc 只关闭浮层，编辑弹窗保持打开与最大化',
    Number(expandedPopover.z) >= 160 && expandedPopover.hitInsidePopover === true && expandedPopover.cells === 40 &&
      afterEsc.popoverOpen === false && afterEsc.dialogOpen === true && afterEsc.stillExpanded === true,
    results.evidence.d07,
  );

  assert('D-09', '真机 UI 全程无渲染进程异常', pageErrors.length === 0, { pageErrors });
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
  try {
    mainCdp?.close();
  } catch {
    /* ignore */
  }
  await sleep(600);
  if (appProcess && appProcess.exitCode === null) killTree(appProcess.pid);
  const failed = results.assertions.filter((item) => !item.pass);
  results.summary = {
    total: results.assertions.length,
    passed: results.assertions.length - failed.length,
    failed: failed.map((item) => `${item.id} ${item.name}`),
    fatal: results.fatal,
  };
  mkdirSync(dirname(OUT), { recursive: true });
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
