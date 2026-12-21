/**
 * 桌面客户端（Electron）端到端验收：启动真实桌面进程 → CDP 检查窗口页面 / 原生桥 / 数据页 / 备份导入导出 / 退出清理。
 *
 * 用法：
 *   node docs/tools/verify-desktop.mjs
 *     用本仓库桌面壳（desktop/main.mjs + 本地 Electron）在隔离 PD_HOME 中启动验证
 *   node docs/tools/verify-desktop.mjs --installer=release/AI创作工作栈-Setup-0.4.0-x64.exe
 *     静默安装该安装包到临时目录 → 启动已安装的「AI创作工作栈.exe」验证 → 静默卸载并检查安装目录清理
 *   node docs/tools/verify-desktop.mjs --exe=<AI创作工作栈.exe 路径>
 *     直接验证指定的可执行文件（如 win-unpacked 里的 AI创作工作栈.exe）
 *
 * 结果：docs/验收/验收结果-2026-12-18-桌面客户端.json（可用 --out= 指定）
 * 截图：docs/验收/桌面-01-我的项目.png、桌面-02-数据与备份.png（可用 --prefix= 指定）
 * 全程使用临时 PD_HOME / PD_USER_DATA（种子取自当日快照），不触碰用户真实数据与已装客户端。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageApp } from '../../desktop/scripts/stage.mjs';
import { ensureElectron } from '../../desktop/scripts/electron.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argOf = (name) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const INSTALLER = argOf('installer') ? join(ROOT, argOf('installer')) : null;
const EXE_ARG = argOf('exe') ? join(ROOT, argOf('exe')) : null;
const OUT = join(ROOT, 'docs', '验收', argOf('out') ?? '验收结果-2026-12-18-桌面客户端.json');
const PREFIX = argOf('prefix') ?? '桌面';
const DEBUG_PORT = Number(argOf('port') ?? 9361);
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const PRODUCT = JSON.parse(readFileSync(join(ROOT, 'product.json'), 'utf8'));
const APP_EXE = `${PRODUCT.name}.exe`;
const TMP = mkdtempSync(join(tmpdir(), 'pd-desktop-verify-'));
const HOME = join(TMP, 'home');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const SEED = JSON.parse(readFileSync(SEED_FILE, 'utf8'));
const EXPECT = {
  projects: SEED.projects.length,
  prompts: SEED.prompts.length,
  notebooks: SEED.project_notebooks.length,
  groups: SEED.project_groups.length,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = { startedAt: new Date().toISOString(), mode: INSTALLER ? 'installer' : EXE_ARG ? 'exe' : 'source', assertions: [], screenshots: [], fatal: null };
const assert = (id, name, pass, detail = {}) => {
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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 200)}）`);
}

let appProcess = null;
let ws = null;
let pending = new Map();
let seq = 0;
let events = [];
let installDir = null;

function connect(wsUrl) {
  ws = new WebSocket(wsUrl);
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id === undefined) {
      if (['Runtime.exceptionThrown', 'Runtime.consoleAPICalled', 'Log.entryAdded'].includes(message.method)) events.push(message);
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
}
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
async function ev(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(`EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 160)}`);
  }
  return result.result.value;
}
async function evJson(expression) {
  // 统一用 async IIFE 求值：同步表达式与 Promise（如原生桥 / fetch）都会被 await 后再序列化
  const raw = await ev(`(async () => JSON.stringify(await (${expression})))()`);
  return raw === undefined ? undefined : JSON.parse(raw);
}
async function shot(name) {
  const data = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ROOT, 'docs', '验收', name), Buffer.from(data.data, 'base64'));
  results.screenshots.push(name);
}
function consoleErrors() {
  const out = [];
  for (const message of events) {
    if (message.method === 'Runtime.exceptionThrown') {
      out.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || 'exception');
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      out.push(message.params.args?.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (message.method === 'Log.entryAdded' && message.params.entry?.level === 'error') {
      out.push(message.params.entry.text);
    }
  }
  return out;
}

async function main() {
  /* 1. 隔离数据目录：把当日快照作为种子 */
  mkdirSync(join(HOME, 'data'), { recursive: true });
  copyFileSync(SEED_FILE, join(HOME, 'data', 'db.json'));

  /* 2. 解析要启动的可执行文件 */
  let launchExe = null;
  let launchArgs = [];
  if (INSTALLER) {
    if (!existsSync(INSTALLER)) throw new Error(`找不到安装包：${INSTALLER}`);
    const sizeMb = statSync(INSTALLER).size / 1024 / 1024;
    const ps = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-Item -LiteralPath '${INSTALLER.replace(/'/g, "''")}').VersionInfo | Select-Object ProductName,ProductVersion | ConvertTo-Json -Compress`],
      { encoding: 'utf8', timeout: 20000, windowsHide: true },
    );
    let meta = {};
    try { meta = JSON.parse((ps.stdout || '').trim()); } catch { /* ignore */ }
    assert('D-01', `安装包存在且 PE 版本信息正确（ProductName=${PRODUCT.name}，版本跟随 package.json）`,
      sizeMb > 40 && meta.ProductName === PRODUCT.name && String(meta.ProductVersion || '').startsWith(PKG.version),
      { sizeMb: Number(sizeMb.toFixed(1)), meta });

    installDir = join(TMP, 'installed');
    /* 静默安装显式指定 /currentuser：安装包默认已是 all users（需要管理员提权），
       自动验收必须在任意权限下可重复，且不得改动 HKLM、公共桌面或用户已有的快捷方式。
       默认（不带 /currentuser）的 per-machine 路径由 docs/tools/check-installer-default.ps1 单独验证。 */
    const install = spawnSync(INSTALLER, ['/S', '/currentuser', `/D=${installDir}`], { timeout: 180000, windowsHide: true });
    const installedExe = join(installDir, APP_EXE);
    const uninstaller = existsSync(installDir)
      ? readdirSync(installDir).find((name) => /^Uninstall.*\.exe$/i.test(name))
      : null;
    assert('D-02', `安装包静默安装成功：生成 ${APP_EXE} 与卸载程序`, install.status === 0 && existsSync(installedExe) && Boolean(uninstaller), {
      status: install.status,
      installedExe: existsSync(installedExe),
      uninstaller,
    });
    const desktopShortcut = join(process.env.USERPROFILE ?? '', 'Desktop', `${PRODUCT.name}.lnk`);
    const startMenuShortcut = join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${PRODUCT.name}.lnk`);
    /* 个别机器上安装器返回后快捷方式落盘略滞后，等待最多 6 秒再判定 */
    await waitFor(() => existsSync(desktopShortcut) && existsSync(startMenuShortcut), 6000, 200, '快捷方式创建').catch(() => {});
    assert('D-02b', `桌面与开始菜单快捷方式名为「${PRODUCT.name}」`,
      existsSync(desktopShortcut) && existsSync(startMenuShortcut),
      {
        desktopShortcut: existsSync(desktopShortcut),
        startMenuShortcut: existsSync(startMenuShortcut),
        desktopLinks: existsSync(join(process.env.USERPROFILE ?? '', 'Desktop')) ? readdirSync(join(process.env.USERPROFILE ?? '', 'Desktop')).filter((n) => n.endsWith('.lnk')) : [],
      },
    );
    launchExe = installedExe;
  } else if (EXE_ARG) {
    if (!existsSync(EXE_ARG)) throw new Error(`找不到可执行文件：${EXE_ARG}`);
    launchExe = EXE_ARG;
  } else {
    const { stageDir } = stageApp();
    launchExe = ensureElectron();
    launchArgs = [stageDir];
  }

  /* 3. 启动桌面客户端（清掉 ELECTRON_RUN_AS_NODE，避免 Electron 退化成 Node） */
  const env = { ...process.env, PD_HOME: HOME, PD_USER_DATA: join(TMP, 'userdata'), PD_DEBUG_PORT: String(DEBUG_PORT) };
  delete env.ELECTRON_RUN_AS_NODE;
  let childOutput = '';
  appProcess = spawn(launchExe, launchArgs, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  appProcess.stdout.on('data', (chunk) => { childOutput += chunk; });
  appProcess.stderr.on('data', (chunk) => { childOutput += chunk; });
  let exited = false;
  let exitCode = null;
  appProcess.on('exit', (code) => { exited = true; exitCode = code; });

  /* 4. 等待 Chromium 调试端口与页面目标 */
  const target = await waitFor(async () => {
    if (exited) throw new Error(`客户端提前退出（code=${exitCode}）：${childOutput.slice(-500)}`);
    const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(1200) });
    const list = await response.json();
    return list.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1'));
  }, 45000, 300, '桌面窗口与调试端口');
  await connect(target.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');

  /* 重载一次：未登录时先出现不可关闭的毛玻璃登录弹窗，登录后再进入工作台 */
  events = [];
  await send('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`document.readyState === 'complete' && (!!document.querySelector('[data-login-gate]') || !!document.querySelector('[data-project-card]'))`), 15000, 200, '登录门槛或工作台');

  const gate = await evJson(`(() => {
    const g = document.querySelector('[data-login-gate]');
    const b = document.querySelector('[data-login-gate-backdrop]');
    return {
      present: !!g,
      dialog: g ? { role: g.getAttribute('role'), ariaModal: g.getAttribute('aria-modal') } : null,
      backdropFilter: b ? getComputedStyle(b).backdropFilter : null,
      backdropBg: b ? getComputedStyle(b).backgroundColor : null,
      closeButtons: g ? [...g.querySelectorAll('button')].filter((x) => /关闭|Close/i.test(x.getAttribute('aria-label') || x.textContent || '')).length : -1,
      googlePaths: g ? g.querySelectorAll('[data-google-logo] path').length : 0,
      microsoftRects: g ? g.querySelectorAll('[data-microsoft-logo] rect').length : 0,
      cards: document.querySelectorAll('[data-project-card]').length,
    };
  })()`);
  assert('D-04b', '首次进入出现不可关闭的登录弹窗：role=dialog、无关闭按钮、背景毛玻璃模糊',
    gate.present === true &&
      gate.dialog?.role === 'dialog' &&
      gate.dialog?.ariaModal === 'true' &&
      gate.closeButtons === 0 &&
      /blur\(/.test(gate.backdropFilter || '') &&
      gate.cards === 0 &&
      gate.googlePaths === 4 &&
      gate.microsoftRects === 4,
    gate,
  );
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(200);
  assert('D-04c', '登录弹窗不可关闭：按 Escape 后仍存在', (await ev(`!!document.querySelector('[data-login-gate]')`)) === true, {});

  await ev(`(() => { const el = document.querySelector('[data-login-email]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, 'owner@example.com'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(120);
  await ev(`document.querySelector('[data-login-send-code]').click()`);
  await waitFor(() => ev(`document.querySelector('[data-login-code]')?.value?.length === 6 && !!document.querySelector('[data-login-code-hint]')`), 6000, 120, '验证码回显到输入框');
  const codeEcho = await evJson(`({ code: document.querySelector('[data-login-code]')?.value, hint: document.querySelector('[data-login-code-hint]')?.textContent ?? null })`);
  assert('D-04d', '获取邮箱验证码后直接回显并自动填入验证码输入框', /^\d{6}$/.test(codeEcho.code || '') && (codeEcho.hint || '').includes('回显'), codeEcho);
  await ev(`document.querySelector('[data-login-submit]').click()`);
  await waitFor(() => ev(`!document.querySelector('[data-login-gate]') && !!document.querySelector('[data-project-card]')`), 15000, 200, '登录后进入工作台');

  const runtimeFile = join(HOME, 'runtime.json');
  const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));

  /* D-03 窗口、入口与主题化自绘顶栏 */
  const page = await evJson(`({
    href: location.href,
    title: document.title,
    theme: document.documentElement.dataset.theme,
    hasKeyInUrl: location.href.includes('key='),
    origin: location.origin,
    visible: document.visibilityState,
    viewport: [innerWidth, innerHeight],
    product: document.querySelector('[data-app-titlebar-product]')?.textContent ?? null,
    titlebar: (() => {
      const el = document.querySelector('[data-app-titlebar]');
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return { height: rect.height, top: rect.top, drag: style.webkitAppRegion, text: el.innerText.trim() };
    })(),
    windowInfo: await window.promptdeskDesktop?.info(),
    desktopBridge: typeof window.promptdeskDesktop,
  })`);
  /* 窗口按钮底色恒为透明，让页面（含毛玻璃）透上来 */
  const expectedOverlay = 'rgba(0,0,0,0)';
  assert('D-03', '桌面窗口加载本机页面：标题/窗口顶栏为「AI创作工作栈」、无副标题、地址不含启动密钥、原生标题栏已隐藏',
    page.title.includes(PRODUCT.name) &&
      !page.hasKeyInUrl &&
      page.origin === runtime.origin &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(runtime.origin) &&
      runtime.home === HOME &&
      page.product === PRODUCT.name &&
      page.windowInfo?.titleBarHeight > 0 &&
      page.titlebar?.height === page.windowInfo?.titleBarHeight &&
      page.windowInfo?.overlay?.height === page.windowInfo?.titleBarHeight &&
      page.titlebar?.top === 0 &&
      page.titlebar?.drag === 'drag' &&
      !page.titlebar?.text.includes(PRODUCT.tagline) &&
      page.desktopBridge === 'object' &&
      page.windowInfo?.titleBarStyle === 'hidden' &&
      page.windowInfo?.overlay?.color === expectedOverlay &&
      page.windowInfo?.overlay?.symbolColor === (page.theme === 'dark' ? '#f0f0f0' : '#1c1c1c'),
    { ...page, runtimeOrigin: runtime.origin, expectedOverlay, productName: PRODUCT.name },
  );

  /* D-04 原生桥 hello（Electron 桌面形态） */
  const hello = await evJson(`window.promptdeskNative.hello()`);
  assert('D-04', '原生桥 client:hello 返回桌面形态：flavor=desktop、版本一致、数据目录为隔离 PD_HOME',
    hello?.flavor === 'desktop' && hello?.mode === 'client' && hello?.version === PKG.version && hello?.home === HOME && hello?.dbFile?.startsWith(HOME),
    { flavor: hello?.flavor, version: hello?.version, port: hello?.port, homeMatches: hello?.home === HOME },
  );

  /* D-05 我的项目：种子数据完整呈现 */
  const projects = await evJson(`({
    cards: document.querySelectorAll('[data-project-card]').length,
    summary: (document.body.innerText.match(/共 \\d+ 个项目 · \\d+ 条提示词/) || [''])[0],
    hasTitle: (document.body.innerText || '').includes('我的项目'),
  })`);
  assert('D-05', `我的项目页渲染 ${EXPECT.projects} 张项目卡（与种子快照一致，无控制台错误）`,
    projects.cards === EXPECT.projects && projects.hasTitle && consoleErrors().length === 0,
    { ...projects, expectProjects: EXPECT.projects, consoleErrors: consoleErrors().slice(0, 3) },
  );

  /* D-05a 侧栏 / 顶栏视觉结构：185、无一级图标、无选中竖条、shadcn PanelLeft、面包屑无租户 */
  const chrome = await evJson(`({
    sidebarWidth: document.querySelector('[data-app-sidebar]').getBoundingClientRect().width,
    groupCount: document.querySelectorAll('[data-nav-group]').length,
    groupIcons: [...document.querySelectorAll('[data-nav-group]')].map((b) => b.querySelectorAll('svg.lucide').length),
    activeBar: !!document.querySelector('[data-nav-active-bar]'),
    activeBg: getComputedStyle(document.querySelector('[data-nav-active="true"]')).backgroundColor,
    toggle: (() => {
      const b = document.querySelector('[data-app-topbar] button[aria-label*="侧边栏"]');
      if (!b) return null;
      return { slot: b.dataset.slot, variant: b.dataset.variant, size: b.dataset.size, icon: b.querySelector('svg')?.getAttribute('class') };
    })(),
    crumbs: [...document.querySelectorAll('nav[aria-label="面包屑"] > span')].map((s) => ({
      text: s.textContent.trim(),
      links: [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')),
      current: s.querySelector('[aria-current="page"]')?.textContent ?? null,
    })),
    tenantVisible: (document.querySelector('nav[aria-label="面包屑"]')?.innerText || '').includes('验收租户'),
  })`);
  assert('D-05a', '侧栏 185px、一级分组（AI项目/资源）无图标、选中项无左侧竖条、收起按钮为 shadcn PanelLeft',
    Math.round(chrome.sidebarWidth) === 185 &&
      chrome.groupCount === 2 &&
      chrome.groupIcons.every((count) => count === 0) &&
      chrome.activeBar === false &&
      chrome.activeBg !== 'rgba(0, 0, 0, 0)' &&
      chrome.toggle?.slot === 'button' &&
      chrome.toggle?.variant === 'ghost' &&
      chrome.toggle?.size === 'icon-sm' &&
      /lucide-panel-left/.test(chrome.toggle?.icon ?? ''),
    chrome,
  );
  assert('D-05b', '面包屑为「AI项目 › 创作项目」：无租户名，AI项目可点击，当前页 aria-current',
    chrome.tenantVisible === false &&
      chrome.crumbs.length === 2 &&
      chrome.crumbs[0].text === 'AI项目' &&
      chrome.crumbs[0].links.includes('/projects') &&
      chrome.crumbs[1].text === '创作项目' &&
      chrome.crumbs[1].current === '创作项目',
    { crumbs: chrome.crumbs, tenantVisible: chrome.tenantVisible },
  );

  /* D-05c 收起/展开宽度 48↔185 */
  await ev(`document.querySelector('[data-app-topbar] button[aria-label="收起侧边栏"]').click()`);
  await waitFor(() => ev(`Math.round(document.querySelector('[data-app-sidebar]').getBoundingClientRect().width) === 48 && document.querySelectorAll('[data-app-sidebar] a').length === 4`), 5000, 100, '侧栏收起 48 且扁平化入口');
  await sleep(350);
  const collapsedWidth = await evJson(`document.querySelector('[data-app-sidebar]').getBoundingClientRect().width`);
  const collapsedLinks = await evJson(`document.querySelectorAll('[data-app-sidebar] a').length`);
  await ev(`document.querySelector('[data-app-topbar] button[aria-label="展开侧边栏"]').click()`);
  await waitFor(() => ev(`Math.round(document.querySelector('[data-app-sidebar]').getBoundingClientRect().width) === 185`), 4000, 100, '侧栏展开 185');
  assert('D-05c', '收起/展开宽度 48↔185，收起态仍有二级入口图标（AI项目/资源/数据与备份/设置）', Math.round(collapsedWidth) === 48 && collapsedLinks === 4, { collapsedWidth, collapsedLinks });

  /* D-05d 面包屑悬停提亮（用 CDP 强制 :hover，避免鼠标坐标受窗口缩放影响） */
  await send('DOM.enable');
  await send('CSS.enable');
  const dom = await send('DOM.getDocument', { depth: -1 });
  const crumbNode = await send('DOM.querySelector', { nodeId: dom.root.nodeId, selector: 'nav[aria-label="面包屑"] a[href="/projects"]' });
  const beforeHover = await evJson(`getComputedStyle(document.querySelector('nav[aria-label="面包屑"] a[href="/projects"]')).color`);
  await send('CSS.forcePseudoState', { nodeId: crumbNode.nodeId, forcedPseudoClasses: ['hover'] });
  await sleep(180);
  const hovered = await evJson(`getComputedStyle(document.querySelector('nav[aria-label="面包屑"] a[href="/projects"]')).color`);
  await send('CSS.forcePseudoState', { nodeId: crumbNode.nodeId, forcedPseudoClasses: [] });
  assert('D-05d', '面包屑悬停时文字变亮（text-2 → text-1）', beforeHover !== hovered, { before: beforeHover, hovered });

  const detailId = SEED.projects[0].id;
  await ev(`location.href = '/projects/${detailId}'`);
  await sleep(2000);
  await waitFor(() => ev(`location.pathname === '/projects/${detailId}' && document.querySelector('nav[aria-label="面包屑"] [aria-current="page"]')?.textContent === '项目详情'`), 20000, 250, '项目详情面包屑');
  const detailPath = await evJson(`location.pathname`);
  const detailCrumbs = await evJson(`[...document.querySelectorAll('nav[aria-label="面包屑"] > span')].map((s) => ({ text: s.textContent.trim(), links: [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')) }))`);
  await ev(`document.querySelector('nav[aria-label="面包屑"] a[href="/projects"]').click()`);
  await waitFor(() => ev(`location.pathname === '/projects'`), 10000, 150, '点击 AI项目 回到列表');
  await waitFor(() => ev(`!!document.querySelector('[data-project-card]')`), 10000, 150, '项目列表重新渲染');
  assert('D-05e', '详情页面包屑「AI项目 › 创作项目 › 项目详情」，点击 AI项目 回到 /projects',
    detailPath === `/projects/${detailId}` &&
      detailCrumbs.length === 3 &&
      detailCrumbs[0].text === 'AI项目' &&
      detailCrumbs[1].text === '创作项目' &&
      detailCrumbs[0].links.includes('/projects') &&
      detailCrumbs[1].links.includes('/projects'),
    { detailPath, detailCrumbs, path: await evJson(`location.pathname`) },
  );

  /* D-05f 主题切换同步窗口按钮配色；浅色截图 */
  await shot(`${PREFIX}-01-我的项目.png`);
  await ev(`document.querySelector('[data-theme-toggle]').click()`);
  await waitFor(() => ev(`document.documentElement.dataset.theme === 'dark'`), 5000, 100, '深色主题');
  await sleep(250);
  const darkInfo = await evJson(`window.promptdeskDesktop.info()`);
  await shot(`${PREFIX}-03-深色我的项目.png`);
  await ev(`document.querySelector('[data-theme-toggle]').click()`);
  await waitFor(() => ev(`document.documentElement.dataset.theme === 'light'`), 5000, 100, '浅色主题');
  assert('D-05f', '页面主题切换后窗口按钮符号色同步（深色透明底 + #f0f0f0）',
    darkInfo?.overlay?.color === 'rgba(0,0,0,0)' && darkInfo?.overlay?.symbolColor === '#f0f0f0',
    darkInfo,
  );

  /* D-05g 设置/数据备份仍为一级独立菜单；页面模版不再占侧栏分组与链接 */
  const settingsNav = await evJson(`({
    direct: (() => { const a = document.querySelector('[data-nav-direct="settings"]'); if (!a) return null; return { text: a.textContent.trim(), href: a.getAttribute('href'), svg: a.querySelectorAll('svg').length, topLevel: !a.closest('[data-nav-group]') }; })(),
    dataDirect: (() => { const a = document.querySelector('[data-nav-direct="data"]'); if (!a) return null; return { text: a.textContent.trim(), href: a.getAttribute('href'), svg: a.querySelectorAll('svg').length, topLevel: !a.closest('[data-nav-group]') }; })(),
    directOrder: [...document.querySelectorAll('[data-nav-direct]')].map((a) => ({ id: a.dataset.navDirect, text: a.textContent.trim() })),
    demoGroup: !!document.querySelector('[data-nav-group="demo"]'),
    demoLinks: [...document.querySelectorAll('[data-app-sidebar] a[href^="/demo/"]')].map((a) => a.getAttribute('href')),
    groupLabels: [...document.querySelectorAll('[data-nav-group]')].map((b) => b.innerText.trim()),
    topbarButtons: [...document.querySelectorAll('[data-app-topbar] button')].map((b) => (b.textContent || '').trim()).filter(Boolean),
  })`);
  assert('D-05g', '设置与数据备份都是一级独立菜单（数据与备份在设置上方）；侧栏无页面模版分组与 /demo 链接；顶栏无数据与备份按钮',
    settingsNav.direct?.text === '设置' &&
      settingsNav.direct?.href === '/settings' &&
      settingsNav.direct?.svg === 0 &&
      settingsNav.direct?.topLevel === true &&
      settingsNav.dataDirect?.text === '数据与备份' &&
      settingsNav.dataDirect?.href === '/data' &&
      settingsNav.dataDirect?.svg === 0 &&
      settingsNav.dataDirect?.topLevel === true &&
      settingsNav.directOrder.length === 2 &&
      settingsNav.directOrder[0].id === 'data' &&
      settingsNav.directOrder[1].id === 'settings' &&
      settingsNav.demoGroup === false &&
      settingsNav.demoLinks.length === 0 &&
      JSON.stringify(settingsNav.groupLabels) === JSON.stringify(['AI项目', '资源']) &&
      !settingsNav.topbarButtons.some((text) => /数据与备份|Data & Backup/.test(text)),
    settingsNav,
  );

  /* D-05r 账号菜单：页面模版整体（标题 + 4 项）位于「数据与备份」之上，菜单不越出窗口 */
  await ev(`(() => { const el = document.querySelector('[data-account-menu]'); if (!el) return false; el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' })); return true; })()`);
  await waitFor(() => ev(`!!document.querySelector('[data-account-page]')`), 6000, 120, '账号菜单页面模版分组');
  await sleep(400);
  const accountMenu = await evJson(`(() => {
    const menu = document.querySelector('[role="menu"]');
    const label = menu?.querySelector('[data-account-templates]');
    const pages = [...(menu?.querySelectorAll('[data-account-page]') || [])];
    const items = [...(menu?.querySelectorAll('[role="menuitem"]') || [])];
    const dataBackup = items.find((el) => (el.textContent || '').trim() === '数据与备份');
    const rect = menu ? menu.getBoundingClientRect() : null;
    return {
      label: (label?.textContent || '').trim(),
      labelRole: label?.getAttribute('role') || 'none',
      labelTop: label ? Math.round(label.getBoundingClientRect().top) : null,
      pages: pages.map((el) => ({ to: el.getAttribute('data-account-page'), text: (el.textContent || '').trim(), top: Math.round(el.getBoundingClientRect().top) })),
      itemTexts: items.map((el) => (el.textContent || '').trim()),
      dataBackupTop: dataBackup ? Math.round(dataBackup.getBoundingClientRect().top) : null,
      menuRect: rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom), width: Math.round(rect.width), viewport: window.innerHeight } : null,
    };
  })()`);
  assert('D-05r', '账号菜单「页面模版」分组（运营概览/分析/报表/客户）整体位于「数据与备份」上方，菜单 224px 且不越出窗口',
    accountMenu.label === '页面模版' &&
      accountMenu.labelRole !== 'menuitem' &&
      JSON.stringify(accountMenu.pages.map((p) => p.to)) === JSON.stringify(['/demo/overview', '/demo/analytics', '/demo/reports', '/demo/customers']) &&
      JSON.stringify(accountMenu.pages.map((p) => p.text)) === JSON.stringify(['运营概览', '分析', '报表', '客户']) &&
      accountMenu.dataBackupTop !== null &&
      accountMenu.labelTop < accountMenu.dataBackupTop &&
      accountMenu.pages.every((p) => p.top < accountMenu.dataBackupTop) &&
      accountMenu.itemTexts.slice(0, 4).join('|') === '运营概览|分析|报表|客户' &&
      accountMenu.menuRect.width === 224 &&
      accountMenu.menuRect.top >= 0 && accountMenu.menuRect.bottom <= accountMenu.menuRect.viewport,
    accountMenu,
  );

  /* D-05s 从账号菜单进入「报表」：菜单关闭、路由命中、侧栏无选中项、面包屑「页面模版 › 报表」 */
  await ev(`document.querySelector('[data-account-page="/demo/reports"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))`);
  await waitFor(() => ev(`location.pathname === '/demo/reports'`), 12000, 150, '进入 /demo/reports');
  await waitFor(() => ev(`!document.querySelector('[data-account-page]')`).catch(() => false), 5000, 120, '账号菜单关闭').catch(() => {});
  const menuNav = await evJson(`({
    path: location.pathname,
    sidebarHasDemo: !!document.querySelector('[data-app-sidebar] a[href^="/demo/"]'),
    sidebarActive: document.querySelectorAll('[data-app-sidebar] [data-nav-active="true"]').length,
    crumbs: [...document.querySelectorAll('nav[aria-label="面包屑"] > span')].map((s) => ({ text: s.textContent.trim(), links: [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')) })),
  })`);
  assert('D-05s', '账号菜单可进入页面模版：/demo/reports 渲染、菜单关闭、侧栏无选中项、面包屑「页面模版 › 报表」',
    menuNav.path === '/demo/reports' &&
      menuNav.sidebarHasDemo === false &&
      menuNav.sidebarActive === 0 &&
      menuNav.crumbs.length === 2 &&
      menuNav.crumbs[0].text === '页面模版' &&
      menuNav.crumbs[0].links.includes('/demo/overview') &&
      menuNav.crumbs[1].text === '报表',
    menuNav,
  );
  await ev(`location.href = '/projects'`);
  await waitFor(() => ev(`location.pathname === '/projects' && !!document.querySelector('[data-project-card]')`), 15000, 200, '回到我的项目');

  /* D-05h 点击进入 /settings：面包屑只有设置；/demo/settings 重定向 */
  await ev(`document.querySelector('[data-nav-direct="settings"]').click()`);
  await waitFor(() => ev(`location.pathname === '/settings' && !!document.querySelector('[data-settings-page]')`), 12000, 150, '/settings 页面');
  const settingsHead = await evJson(`({
    path: location.pathname,
    h1: document.querySelector('[data-settings-page] h1')?.textContent ?? null,
    crumbs: [...document.querySelectorAll('nav[aria-label="面包屑"] > span')].map((s) => s.textContent.trim()),
    tabs: [...document.querySelectorAll('[data-settings-tab]')].map((b) => ({ id: b.dataset.settingsTab, text: b.textContent.trim() })),
    lang: document.documentElement.lang,
    dataLang: document.documentElement.dataset.language,
  })`);
  assert('D-05h', '设置页为独立一级：面包屑只有「设置」，默认中文（zh-CN），4 个模块（无计费）',
    settingsHead.path === '/settings' &&
      settingsHead.h1 === '设置' &&
      settingsHead.crumbs.length === 1 &&
      settingsHead.crumbs[0] === '设置' &&
      settingsHead.lang === 'zh-CN' &&
      settingsHead.dataLang === 'zh' &&
      settingsHead.tabs.length === 4,
    settingsHead,
  );

  /* D-05i Appearance：Theme 下方 Language，仅中文 / English 两项，默认中文 */
  await ev(`document.querySelector('[data-settings-tab="appearance"]').click()`);
  await waitFor(() => ev(`!!document.querySelector('[data-language-section]')`), 6000, 120, 'Appearance 语言模块');
  const langModule = await evJson(`({
    titles: [...document.querySelectorAll('[data-settings-page] section h2')].map((h) => h.textContent.trim()),
    options: [...document.querySelectorAll('[data-language-option]')].map((b) => ({ id: b.dataset.languageOption, pressed: b.getAttribute('aria-pressed'), text: b.innerText.trim() })),
    stored: localStorage.getItem('vantage-language'),
    lang: document.documentElement.lang,
    dataLang: document.documentElement.dataset.language,
  })`);
  assert('D-05i', 'Language 紧接 Theme 下方，仅有中文 / English 两个选项，默认选中中文',
    langModule.titles.length === 4 &&
      langModule.titles[0] === '主题' &&
      langModule.titles[1] === '语言' &&
      langModule.titles[2] === '密度' &&
      langModule.titles[3] === '界面' &&
      langModule.options.length === 2 &&
      langModule.options[0].id === 'zh' &&
      langModule.options[0].pressed === 'true' &&
      langModule.options[1].id === 'en' &&
      langModule.options[1].pressed === 'false' &&
      langModule.stored === null &&
      langModule.lang === 'zh-CN',
    { ...langModule, optionTexts: langModule.options.map((o) => o.text) },
  );
  await sleep(450);
  await shot(`${PREFIX}-05-设置中文.png`);

  /* D-05j 切英文：页面与导航即时切换，localStorage 持久化，刷新后保持 */
  await ev(`document.querySelector('[data-language-option="en"]').click()`);
  await waitFor(() => ev(`document.documentElement.lang === 'en' && document.querySelector('[data-settings-page] h1')?.textContent === 'Settings'`), 5000, 120, '切换英文');
  const enState = await evJson(`({
    lang: document.documentElement.lang,
    dataLang: document.documentElement.dataset.language,
    stored: localStorage.getItem('vantage-language'),
    h1: document.querySelector('[data-settings-page] h1')?.textContent,
    tabs: [...document.querySelectorAll('[data-settings-tab]')].map((b) => b.textContent.trim()),
    titles: [...document.querySelectorAll('[data-settings-page] section h2')].map((h) => h.textContent.trim()),
    optionPressed: [...document.querySelectorAll('[data-language-option]')].map((b) => ({ id: b.dataset.languageOption, pressed: b.getAttribute('aria-pressed') })),
    navTexts: [...document.querySelectorAll('[data-app-sidebar]')].map((s) => s.innerText).join(' '),
  })`);
  await shot(`${PREFIX}-06-设置英文.png`);
  assert('D-05j', '切英文后设置页与侧栏即时变英文（页面模版已不在侧栏）并写入 vantage-language=en',
    enState.lang === 'en' &&
      enState.dataLang === 'en' &&
      enState.stored === 'en' &&
      enState.h1 === 'Settings' &&
      enState.tabs.includes('Appearance') &&
      enState.titles[0] === 'Theme' &&
      enState.titles[1] === 'Language' &&
      enState.optionPressed.find((o) => o.id === 'en')?.pressed === 'true' &&
      enState.navTexts.includes('Settings') &&
      !enState.navTexts.includes('Page Templates'),
    enState,
  );

  await send('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`!!document.querySelector('[data-settings-page]') && document.documentElement.lang === 'en'`), 12000, 150, '刷新后保持英文');
  await ev(`document.querySelector('[data-settings-tab="appearance"]').click()`);
  await waitFor(() => ev(`!!document.querySelector('[data-language-section]')`), 6000, 120, '刷新后 Appearance');
  const persisted = await evJson(`({
    h1: document.querySelector('[data-settings-page] h1')?.textContent,
    stored: localStorage.getItem('vantage-language'),
    selected: document.querySelector('[data-language-option="en"]')?.getAttribute('aria-pressed'),
    titles: [...document.querySelectorAll('[data-settings-page] section h2')].map((h) => h.textContent.trim()),
  })`);
  assert('D-05k', '刷新后保持英文：标题 Settings、Language 选中 English、localStorage 仍为 en',
    persisted.h1 === 'Settings' && persisted.stored === 'en' && persisted.selected === 'true' && persisted.titles[1] === 'Language',
    persisted,
  );

  /* 切回中文并检查 /demo/settings 重定向 */
  await ev(`document.querySelector('[data-language-option="zh"]').click()`);
  await waitFor(() => ev(`document.documentElement.lang === 'zh-CN' && document.querySelector('[data-settings-page] h1')?.textContent === '设置'`), 5000, 120, '切回中文');
  const backZh = await evJson(`({ stored: localStorage.getItem('vantage-language'), selected: document.querySelector('[data-language-option="zh"]')?.getAttribute('aria-pressed'), titles: [...document.querySelectorAll('[data-settings-page] section h2')].map((h) => h.textContent.trim()) })`);
  assert('D-05l', '切回中文后恢复中文标题与模块顺序，localStorage 写 zh', backZh.stored === 'zh' && backZh.selected === 'true' && backZh.titles[1] === '语言', backZh);

  await ev(`location.href = '/demo/settings'`);
  await sleep(1200);
  await waitFor(() => ev(`location.pathname === '/settings' && !!document.querySelector('[data-settings-page]')`), 15000, 200, '/demo/settings 重定向');
  const redirectState = await evJson(`({ path: location.pathname, h1: document.querySelector('[data-settings-page] h1')?.textContent, lang: document.documentElement.lang })`);
  assert('D-05m', '旧地址 /demo/settings 重定向到 /settings，语言保持中文', redirectState.path === '/settings' && redirectState.h1 === '设置' && redirectState.lang === 'zh-CN', redirectState);

  /* 表面边界：桌面客户端是用户端，不提供平台总后台（后台只在线上浏览器） */
  await ev(`location.href = '/admin'`);
  await sleep(1200);
  await waitFor(() => ev(`location.pathname === '/projects'`), 15000, 200, '桌面端 /admin 回到工作台');
  const surface = await evJson(`(async () => {
    const info = await window.promptdeskDesktop.info();
    return {
      path: location.pathname,
      hasAdminRoot: !!document.querySelector('.padmin-root'),
      hasAdminEntry: [...document.querySelectorAll('a,button')].some((el) => el.getAttribute('href') === '/admin' || el.textContent.trim() === '管理后台'),
      overlay: info.overlay,
    };
  })()`);
  assert('D-05n', '桌面客户端访问 /admin 不进入平台后台，直接回到工作台', surface.path === '/projects' && surface.hasAdminRoot === false, { path: surface.path, hasAdminRoot: surface.hasAdminRoot });
  assert('D-05o', '桌面客户端界面没有后台入口（无 /admin 链接、无「管理后台」按钮）', surface.hasAdminEntry === false, { hasAdminEntry: surface.hasAdminEntry });
  assert('D-05q', '工作台窗口按钮区域保持透明底（后台已不在客户端，不再有纯白残留）', surface.overlay?.color === 'rgba(0,0,0,0)', { overlay: surface.overlay });

  /* D-06 进入 /data 数据与备份页（客户端信息为桌面形态） */
  await ev(`(() => { const link = [...document.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/data'); if (!link) return false; link.click(); return true; })()`);
  await waitFor(() => ev(`location.pathname === '/data' && (document.body.innerText || '').includes('桌面客户端：独立窗口运行')`), 12000, 150, '/data 页面渲染');
  const dataPage = await evJson(`({
    path: location.pathname,
    hasTitle: (document.body.innerText || '').includes('数据与备份'),
    desktopFlavorText: (document.body.innerText || '').includes('桌面客户端：独立窗口运行'),
    version: (document.body.innerText || '').includes('v${PKG.version}'),
    origin: (document.body.innerText || '').includes('${runtime.origin}'),
    stats: [...document.querySelectorAll('section')].map((s) => s.innerText).join('\\n').includes('数据文件'),
    crumbs: [...document.querySelectorAll('nav[aria-label="面包屑"] > span')].map((s) => ({ text: s.textContent.trim(), links: [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')), current: s.querySelector('[aria-current="page"]')?.textContent ?? null })),
  })`);
  assert('D-06', '/data「数据与备份」展示桌面客户端信息，面包屑只有一级「数据与备份」',
    dataPage.path === '/data' && dataPage.hasTitle && dataPage.desktopFlavorText && dataPage.version && dataPage.origin && dataPage.stats &&
      dataPage.crumbs.length === 1 &&
      dataPage.crumbs[0].current === '数据与备份',
    dataPage,
  );
  await shot(`${PREFIX}-02-数据与备份.png`);

  /* D-07 立即备份（真实写盘；同一天的快照会被强制重写） */
  const today = new Date().toISOString().slice(0, 10);
  const todayFile = join(HOME, 'data', 'backups', `db-${today}.json`);
  const beforeMtime = existsSync(todayFile) ? statSync(todayFile).mtimeMs : null;
  await ev(`document.querySelector('[data-action="backup-now"]').click()`);
  await waitFor(() => ev(`(document.body.innerText || '').includes('已创建快照')`), 10000, 150, '立即备份提示');
  const afterBackups = await evJson(`fetch('/api/backups', { headers: { 'x-pd-account': localStorage.getItem('promptdesk-account-token') || '' } }).then((r) => r.json())`);
  const afterMtime = existsSync(todayFile) ? statSync(todayFile).mtimeMs : null;
  assert('D-07', '「立即备份」通过宿主写入当日快照并在页面提示',
    afterBackups.items.some((item) => item.name === `db-${today}.json`) &&
      existsSync(todayFile) &&
      statSync(todayFile).size > 100_000 &&
      (beforeMtime === null || (afterMtime !== null && afterMtime > beforeMtime)),
    { beforeMtime, afterMtime, backups: afterBackups.items.map((i) => i.name), size: existsSync(todayFile) ? statSync(todayFile).size : 0 },
  );

  /* D-08 原生导出 / 选取 / 导入通道（显式路径，不弹对话框） */
  const exportPath = join(HOME, 'export-test.json');
  const exported = await evJson(`window.promptdeskNative.exportBackup({ path: ${JSON.stringify(exportPath)} })`);
  const exportedFile = JSON.parse(readFileSync(exportPath, 'utf8'));
  assert('D-08', '原生导出通道写出完整备份 JSON（项目 / 提示词数量与种子一致）',
    exported?.saved === true &&
      exportedFile.projects.length === EXPECT.projects &&
      exportedFile.prompts.length === EXPECT.prompts &&
      exportedFile.project_notebooks.length === EXPECT.notebooks,
    { saved: exported?.saved, projects: exportedFile.projects.length, prompts: exportedFile.prompts.length, notebooks: exportedFile.project_notebooks.length },
  );
  const picked = await evJson(`window.promptdeskNative.pickBackup({ path: ${JSON.stringify(exportPath)} })`);
  assert('D-09', '原生选取备份通道预览计数正确',
    picked?.picked === true && picked?.counts?.projects === EXPECT.projects && picked?.counts?.prompts === EXPECT.prompts,
    picked,
  );
  const confirmed = await evJson(`window.promptdeskNative.confirmImport()`);
  assert('D-10', '确认导入复用同一写入口并返回导入计数（数据保持一致）',
    confirmed?.imported === true && confirmed?.counts?.projects === EXPECT.projects && confirmed?.counts?.notebooks === EXPECT.notebooks,
    confirmed,
  );

  /* D-13 点原生关闭按钮（同一条 close 事件）→ 收进通知区域：窗口隐藏、进程与页面存活、托盘可恢复 */
  const trayInfo = await evJson(`window.promptdeskDesktop.info()`);
  const closeResult = await evJson(`window.promptdeskDesktop.window.close()`);
  await sleep(700);
  const hiddenInfo = await evJson(`window.promptdeskDesktop.info()`);
  const pageAlive = await ev(`document.readyState === 'complete' || document.readyState === 'interactive'`);
  const showResult = await evJson(`window.promptdeskDesktop.window.show()`);
  await sleep(500);
  const shownInfo = await evJson(`window.promptdeskDesktop.info()`);
  assert('D-13', '点原生关闭按钮不退出：窗口收进通知区域（托盘）、进程与页面存活，托盘恢复后再次可见',
    trayInfo.tray === true &&
    closeResult.ok === true && hiddenInfo.visible === false &&
    pageAlive === true &&
    showResult.ok === true && shownInfo.visible === true,
    { trayInfo, closeResult, hiddenInfo, pageAlive, showResult, shownInfo },
  );

  /* D-14 自动更新入口：失败必须可手动重试（文案变「重试检查」+ 悬停给原因 + 再次触发不被幂等保护挡住） */
  const updateBridgeReady = await ev(`typeof window.promptdeskDesktop?.update?.check === 'function'`);
  await ev(`(() => { const el = document.querySelector('[data-account-menu]'); if (!el) return false; el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' })); return true; })()`);
  await waitFor(() => ev(`!!document.querySelector('[data-update-check]')`), 6000, 120, '检查更新入口');
  const updateEntryText = await ev(`(document.querySelector('[data-update-check]')?.innerText || '').replace(/\s+/g, ' ')`);
  await ev(`window.promptdeskDesktop.update.check()`);
  await waitFor(() => ev(`window.promptdeskDesktop.update.state().then((s) => s.status === 'error' || s.status === 'none' || s.status === 'downloaded')`), 12000, 150, '检查流程结束');
  await sleep(400);
  const updateState = await evJson(`window.promptdeskDesktop.update.state()`);
  const updateDialogExists = await ev(`!!document.querySelector('[data-update-dialog]')`);
  /* 失败后菜单项应变成「重试检查」，并把失败原因挂在 title 上 */
  const retryEntry = await evJson(`(() => { const el = document.querySelector('[data-update-check]'); return el ? { text: (el.innerText || '').replace(/\s+/g, ' '), title: el.getAttribute('title') || '' } : null; })()`);
  const retryResult = await evJson(`window.promptdeskDesktop.update.check()`);
  const retryState = await evJson(`window.promptdeskDesktop.update.state()`);
  /* 失败态必须给出「重试检查」+ 原因；成功态（已是最新 / 有新版本）必须给出对应状态。
     源码模式没有 app-update.yml，必然走 error 分支；安装版会真实联网，可能 none/downloading。 */
  const retryAffordance =
    updateState.status === 'error'
      ? retryEntry !== null && retryEntry.text.includes('重试检查') && retryEntry.title.length > 0
      : updateState.status === 'none'
        ? retryEntry !== null && retryEntry.text.includes('已是最新')
        : retryEntry !== null && retryEntry.text.length > 0;
  assert('D-14', results.mode === 'source'
    ? '账号菜单「检查更新」失败后变为「重试检查」并给出失败原因，再次触发能重新进入检查（error 态不被幂等保护挡住）'
    : '安装版「检查更新」能真实联网并给出明确结果（已是最新 / 下载中 / 已下载），失败时提供「重试检查」+ 原因',
    updateBridgeReady === true && updateEntryText.includes('检查更新') &&
    ['error', 'checking', 'downloading', 'none', 'downloaded'].includes(updateState.status) &&
    updateDialogExists === false && retryAffordance &&
    (results.mode !== 'source' || (updateState.status === 'error' && retryResult.status === 'error' && retryState.status === 'error')),
    { mode: results.mode, updateBridgeReady, updateEntryText, updateState, retryEntry, retryResult, retryState, updateDialogExists },
  );

  /* D-11 关闭客户端（client:quit → Electron 退出）：进程退出、端口释放、runtime.json 清理 */
  await ev(`window.promptdeskNative.quit()`);
  await waitFor(() => exited, 10000, 150, '桌面进程退出');
  const runtimeRemoved = !existsSync(runtimeFile);
  let portClosed = false;
  try {
    await fetch(`${runtime.origin}/api/health`, { signal: AbortSignal.timeout(1200) });
  } catch {
    portClosed = true;
  }
  assert('D-11', '页面「关闭本地服务」通道会真正退出桌面进程并清理 runtime.json、释放端口',
    exited && exitCode === 0 && runtimeRemoved && portClosed,
    { exited, exitCode, runtimeRemoved, portClosed },
  );

  /* D-12 安装后的卸载：静默卸载移除安装目录（仅 --installer 模式） */
  if (INSTALLER && installDir) {
    const uninstallerName = readdirSync(installDir).find((name) => /^Uninstall.*\.exe$/i.test(name));
    const uninstaller = uninstallerName ? join(installDir, uninstallerName) : null;
    /* 卸载参数必须与安装对称：D-02 用 /currentuser 做 per-user 安装，
       静默卸载同样要带 /currentuser，否则卸载器按 per-machine 走并因无提权而不执行清理。 */
    const un = uninstaller ? spawnSync(uninstaller, ['/S', '/currentuser'], { timeout: 120000, windowsHide: true }) : { status: 1 };
    await waitFor(() => !existsSync(join(installDir, APP_EXE)), 30000, 250, '卸载移除安装目录').catch(() => {});
    const desktopShortcut = join(process.env.USERPROFILE ?? '', 'Desktop', `${PRODUCT.name}.lnk`);
    const startMenuShortcut = join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${PRODUCT.name}.lnk`);
    await waitFor(() => !existsSync(desktopShortcut) && !existsSync(startMenuShortcut), 15000, 250, '卸载清理快捷方式').catch(() => {});
    assert('D-12', '静默卸载移除安装目录与快捷方式（安装包可完整卸载）',
      un.status === 0 &&
        !existsSync(join(installDir, APP_EXE)) &&
        (!uninstaller || !existsSync(uninstaller)) &&
        !existsSync(desktopShortcut) &&
        !existsSync(startMenuShortcut),
      { status: un.status, exeGone: !existsSync(join(installDir, APP_EXE)), uninstaller: uninstallerName, desktopShortcutGone: !existsSync(desktopShortcut) },
    );
  }

  results.consoleErrors = consoleErrors();
  results.finishedAt = new Date().toISOString();
  results.summary = {
    total: results.assertions.length,
    passed: results.assertions.filter((a) => a.pass).length,
    failed: results.assertions.filter((a) => !a.pass).map((a) => a.id),
  };
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  console.log(`\nSUMMARY ${results.summary.passed}/${results.summary.total}  ${OUT}`);
  if (results.summary.failed.length) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  results.fatal = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
  results.finishedAt = new Date().toISOString();
  console.error('FATAL', results.fatal);
  try { writeFileSync(OUT, JSON.stringify(results, null, 2)); } catch { /* ignore */ }
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  try { if (appProcess && appProcess.exitCode === null) appProcess.kill(); } catch { /* ignore */ }
  await sleep(300);
  try { rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}
