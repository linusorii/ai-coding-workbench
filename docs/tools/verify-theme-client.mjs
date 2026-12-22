/**
 * 色彩体系 + 客户端数据页 —— 端到端验收（CDP 无头 Chrome）。
 *
 * 对应 docs/验收/2026-12-18-色彩体系与客户端-验收文档.md 的 T-01 ~ T-12 与 D-01 ~ D-05：
 *   · 明/暗令牌值、主题切换与预绘制脚本
 *   · 三级表面（地面 / 侧栏 / 内容卡片）、主操作墨色、导航选中态（无左侧竖条）
 *   · 表格层级、弹窗层级、状态胶囊、透明度失效类修复
 *   · 对比度计算、旧品牌色残留扫描、prefs 不再覆盖 --accent
 *   · /data「数据与备份」页：客户端信息、快照列表、立即备份、恢复确认、/admin 重定向
 *
 * 用法：node docs/tools/verify-theme-client.mjs [chromePath]
 * 结果：docs/验收/验收结果-2026-12-18-色彩与客户端界面.json + 截图 docs/验收/色彩-*.png
 * 全程使用临时 PD_HOME，不触碰用户真实客户端数据与仓库 data/。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';


async function loginLocalAccount(base, key, email = 'owner@example.com') {
  const headers = { 'Content-Type': 'application/json', 'x-pd-key': key };
  const cRes = await fetch(`${base}/api/auth/code`, { method: 'POST', headers, body: JSON.stringify({ email }) });
  const c = await cRes.json();
  if (!cRes.ok) throw new Error(`auth/code ${cRes.status} ${JSON.stringify(c)}`);
  const lRes = await fetch(`${base}/api/auth/email`, { method: 'POST', headers, body: JSON.stringify({ email, code: c.code }) });
  const l = await lRes.json();
  if (!lRes.ok) throw new Error(`auth/email ${lRes.status} ${JSON.stringify(l)}`);
  return l.token;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-18-色彩与客户端界面.json');
const CHROME = process.argv[2] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEBUG_PORT = 9351;
const TMP = mkdtempSync(join(tmpdir(), 'pd-theme-verify-'));
const HOME = join(TMP, 'home');
const PORT = 42733;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const results = { startedAt: new Date().toISOString(), assertions: [], screenshots: [], fatal: null };
const assert = (id, name, pass, detail = {}) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};

async function waitFor(fn, timeout = 12000, interval = 140, label = 'condition') {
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
  throw new Error(`等待超时：${label}（最后结果 ${String(last).slice(0, 180)}）`);
}

let host = null;
let chrome = null;
let cdp = null;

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

async function ev(expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) {
    throw new Error(`EVAL_FAIL: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text} :: ${expression.slice(0, 140)}`);
  }
  return result.result.value;
}
async function evJson(expression) {
  const raw = await ev(`JSON.stringify(${expression})`);
  return raw === undefined ? undefined : JSON.parse(raw);
}
async function shot(name) {
  const data = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(ROOT, 'docs', '验收', name), Buffer.from(data.data, 'base64'));
  results.screenshots.push(name);
}
async function clickAt(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
async function locate(selector, options = {}) {
  const { text = null, visibleOnly = true } = options;
  const raw = await ev(`(() => {
    let els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    ${text ? `els = els.filter((el) => (el.textContent || '').includes(${JSON.stringify(text)}));` : ''}
    ${visibleOnly ? `els = els.filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed');` : ''}
    const el = els[0];
    if (!el) return JSON.stringify(null);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height });
  })()`);
  return raw && raw !== 'null' ? JSON.parse(raw) : null;
}
async function click(selector, options) {
  const pos = await waitFor(() => locate(selector, options), 8000, 120, `元素 ${selector} ${options?.text ?? ''}`);
  if (!pos) throw new Error(`找不到元素：${selector}`);
  await clickAt(pos.x, pos.y);
  return pos;
}
async function pressEscape() {
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  }
}

const readyExpr = `!!document.querySelector('[data-app-content]') && !document.querySelector('.v-skeleton')`;
async function waitForPage(path, ready = readyExpr, timeout = 15000) {
  if (path !== null) await cdp.send('Page.navigate', { url: `${ORIGIN}${path}` });
  await waitFor(() => ev(`document.readyState === 'complete'`).catch(() => false), timeout, 150, `页面加载 ${path ?? 'reload'}`);
  await waitFor(() => ev(ready).catch(() => false), timeout, 150, `页面就绪 ${path ?? 'reload'}`);
  await sleep(350);
}
async function setThemeAndReload(theme) {
  await ev(`localStorage.setItem('vantage-theme', ${JSON.stringify(theme)}); location.reload(); true`);
  await sleep(250);
  await waitFor(() => ev(readyExpr).catch(() => false), 15000, 150, `主题 ${theme} 重载`);
  await sleep(350);
}

const ORIGIN = `http://127.0.0.1:${PORT}`;
let rt = null;

const TOKEN_KEYS = ['--bg', '--surface', '--surface-panel', '--surface-2', '--surface-3', '--accent', '--accent-strong', '--primary', '--primary-hover', '--on-primary', '--text-1', '--text-2', '--text-3', '--border', '--border-strong', '--success', '--warning', '--danger', '--info'];

function hex2rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
function parseRgb(text) {
  const m = String(text).match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}
function luminance({ r, g, b }) {
  const f = (v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
const rgbEq = (text, hex) => {
  const p = parseRgb(text);
  const [r, g, b] = hex2rgb(hex);
  return Boolean(p) && p.r === r && p.g === g && p.b === b && p.a === 1;
};

/* 在页面内解析令牌为 computed rgb 文本（含半透明背景合成） */
async function readThemeSnapshot() {
  return evJson(`(() => {
    const root = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const key of ${JSON.stringify(TOKEN_KEYS)}) tokens[key] = root.getPropertyValue(key).trim();
    const style = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        color: s.color, bg: s.backgroundColor, borderColor: s.borderTopColor, borderLeftColor: s.borderLeftColor,
        borderWidth: parseFloat(s.borderTopWidth), borderLeftWidth: parseFloat(s.borderLeftWidth),
        radius: parseFloat(s.borderTopLeftRadius), shadow: s.boxShadow, fontSize: s.fontSize, fontWeight: s.fontWeight,
        w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
      };
    };
    const resolve = (varName, prop) => {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:-9999px;top:0;width:4px;height:4px;';
      el.style[prop] = 'var(' + varName + ')';
      document.body.appendChild(el);
      const v = getComputedStyle(el)[prop];
      el.remove();
      return v;
    };
    return {
      isDark: document.documentElement.classList.contains('dark'),
      dataTheme: document.documentElement.dataset.theme || '',
      tokens,
      shell: style('[data-app-shell]'),
      sidebar: style('[data-app-sidebar]'),
      content: style('[data-app-content]'),
      topbar: style('[data-app-topbar]'),
      h1: style('[data-app-main] h1'),
      primaryBtn: style('[data-action="add-prompt"]'),
      navActive: style('[data-nav-active="true"]'),
      navBar: style('[data-nav-active-bar]'),
      tableHeader: style('[data-prompt-table-header]'),
      firstRow: style('[data-prompt-row]'),
      firstDivider: style('[data-col-divider]'),
      firstBadge: style('[data-status-badge]'),
      resolved: {
        text1: resolve('--text-1', 'color'), text2: resolve('--text-2', 'color'), text3: resolve('--text-3', 'color'),
        accent: resolve('--accent', 'color'), surface: resolve('--surface', 'backgroundColor'),
        primary: resolve('--primary', 'backgroundColor'), onPrimary: resolve('--on-primary', 'color'),
        success: resolve('--success', 'color'), warning: resolve('--warning', 'color'), danger: resolve('--danger', 'color'), info: resolve('--info', 'color'),
        onPanel: resolve('--surface-panel', 'backgroundColor'),
      },
    };
  })()`);
}

function assertTheme(snapshot, mode) {
  const light = mode === 'light';
  const t = snapshot.tokens;
  const expectTokens = light
    ? { '--bg': '#ededed', '--surface': '#ffffff', '--surface-panel': '#f8f8f8', '--accent': '#006b73', '--primary': '#1c1c1c', '--on-primary': '#ffffff', '--text-1': '#1c1c1c', '--text-2': '#525252', '--text-3': '#666666' }
    : { '--bg': '#141414', '--surface': '#202020', '--surface-panel': '#191919', '--accent': '#00bec8', '--primary': '#ebebed', '--on-primary': '#0a0a0c', '--text-1': '#f0f0f0', '--text-2': '#a3a3a3', '--text-3': '#8c8c94' };
  const tokenMismatch = Object.entries(expectTokens).filter(([k, v]) => t[k].toLowerCase() !== v);
  assert(
    light ? 'T-01' : 'T-02',
    `${light ? '浅色' : '深色'}根令牌符合设计令牌体系口径`,
    tokenMismatch.length === 0,
    { mismatch: tokenMismatch, tokens: Object.fromEntries(Object.keys(expectTokens).map((k) => [k, t[k]])) },
  );
  assert(
    light ? 'T-03a' : 'T-03b',
    `${light ? '浅色' : '深色'}状态 <html class="dark"> 与 data-theme 同步`,
    snapshot.isDark === !light && snapshot.dataTheme === mode,
    { isDark: snapshot.isDark, dataTheme: snapshot.dataTheme },
  );
  assert(
    light ? 'T-04a' : 'T-04b',
    `${light ? '浅色' : '深色'}三级表面：地面 / 侧栏(panel) / 内容卡片(raised) 两两可分`,
    rgbEq(snapshot.shell?.bg, light ? '#ededed' : '#141414') &&
      rgbEq(snapshot.sidebar?.bg, light ? '#f8f8f8' : '#191919') &&
      rgbEq(snapshot.content?.bg, light ? '#ffffff' : '#202020'),
    { shell: snapshot.shell?.bg, sidebar: snapshot.sidebar?.bg, content: snapshot.content?.bg },
  );
  if (snapshot.primaryBtn) {
    assert(
      light ? 'T-05a' : 'T-05b',
      `${light ? '浅色' : '深色'}主操作按钮为墨色（primary / on-primary）`,
      rgbEq(snapshot.primaryBtn.bg, light ? '#1c1c1c' : '#ebebed') && rgbEq(snapshot.primaryBtn.color, light ? '#ffffff' : '#0a0a0c'),
      { bg: snapshot.primaryBtn.bg, color: snapshot.primaryBtn.color },
    );
  }
  assert(
    light ? 'T-06a' : 'T-06b',
    `${light ? '浅色' : '深色'}当前导航项只有选中底与一级文字色（左侧青绿竖条已移除）`,
    snapshot.navBar == null &&
      snapshot.navActive &&
      snapshot.navActive.bg !== 'rgba(0, 0, 0, 0)' &&
      rgbEq(snapshot.navActive.color, light ? '#1c1c1c' : '#f0f0f0'),
    { bar: snapshot.navBar, navBg: snapshot.navActive?.bg, navColor: snapshot.navActive?.color },
  );
  if (snapshot.tableHeader) {
    assert(
      light ? 'T-07a' : 'T-07b',
      `${light ? '浅色' : '深色'}表格层级：表头=panel 底、行=raised 底、列分隔线可见、状态胶囊有浅底`,
      rgbEq(snapshot.tableHeader.bg, light ? '#f8f8f8' : '#191919') &&
        rgbEq(snapshot.firstRow?.bg, light ? '#ffffff' : '#202020') &&
        snapshot.firstDivider &&
        snapshot.firstDivider.borderLeftWidth === 1 &&
        (() => {
          const d = parseRgb(snapshot.firstDivider.borderLeftColor);
          return Boolean(d) && d.a > 0.03;
        })() &&
        snapshot.firstBadge &&
        snapshot.firstBadge.bg !== 'rgba(0, 0, 0, 0)',
      { headerBg: snapshot.tableHeader?.bg, rowBg: snapshot.firstRow?.bg, divider: snapshot.firstDivider?.borderLeftColor, badgeBg: snapshot.firstBadge?.bg },
    );
  }

  const r = snapshot.resolved;
  const pairs = {
    text1: contrast(parseRgb(r.text1), parseRgb(r.surface)),
    text2: contrast(parseRgb(r.text2), parseRgb(r.surface)),
    text3: contrast(parseRgb(r.text3), parseRgb(r.surface)),
    accent: contrast(parseRgb(r.accent), parseRgb(r.surface)),
    onPrimary: contrast(parseRgb(r.onPrimary), parseRgb(r.primary)),
    success: contrast(parseRgb(r.success), parseRgb(r.surface)),
    warning: contrast(parseRgb(r.warning), parseRgb(r.surface)),
    danger: contrast(parseRgb(r.danger), parseRgb(r.surface)),
    info: contrast(parseRgb(r.info), parseRgb(r.surface)),
  };
  assert(
    light ? 'T-09a' : 'T-09b',
    `${light ? '浅色' : '深色'}对比度：正文≥10、说明/弱文/强调/状态≥4.5、主按钮前景≥10`,
    pairs.text1 >= 10 &&
      pairs.text2 >= 4.5 &&
      pairs.text3 >= 4.5 &&
      pairs.accent >= 4.5 &&
      pairs.onPrimary >= 10 &&
      pairs.success >= 4.5 &&
      pairs.warning >= 4.5 &&
      pairs.danger >= 4.5 &&
      pairs.info >= 4.5,
    Object.fromEntries(Object.entries(pairs).map(([k, v]) => [k, Number(v.toFixed(2))])),
  );
}

try {
  /* ------------------------------------------------ 启动临时客户端宿主 */
  host = spawn(process.execPath, ['server/local-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PD_HOME: HOME, PORT: String(PORT), PD_NO_BROWSER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let hostOut = '';
  host.stdout.on('data', (chunk) => {
    hostOut += chunk.toString('utf8');
  });
  host.stderr.on('data', (chunk) => {
    hostOut += chunk.toString('utf8');
  });
  rt = await waitFor(() => {
    const file = join(HOME, 'runtime.json');
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }, 20000, 150, 'runtime.json');
  const base = rt.origin;
  if (rt.port !== PORT) throw new Error(`验收需要固定端口 ${PORT}，实际 ${rt.port}：${hostOut.slice(-300)}`);
  const authHeaders = { 'x-pd-key': rt.key };
  const accountToken = await loginLocalAccount(base, rt.key);
  authHeaders['x-pd-account'] = accountToken;
  const apiGet = async (path) => {
    const res = await fetch(`${base}${path}`, { headers: authHeaders });
    if (!res.ok) throw new Error(`API ${path} ${res.status}`);
    return res.json();
  };
  const projects = await apiGet('/api/projects');
  const projectId = projects.find((p) => p.id === 12)?.id ?? projects.slice().sort((a, b) => (b.prompts?.[0]?.count ?? 0) - (a.prompts?.[0]?.count ?? 0))[0]?.id;
  if (!projectId) throw new Error('测试数据为空，无法验收项目详情页');

  /* ------------------------------------------------ 启动 Chrome + CDP */
  if (!existsSync(CHROME)) throw new Error(`找不到 Chrome：${CHROME}`);
  const profile = join(TMP, 'chrome-profile');
  mkdirSync(profile, { recursive: true });
  chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-proxy-server', '--proxy-bypass-list=*',
    '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--window-size=1600,900', `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`, 'about:blank',
  ]);
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).ok;
    } catch {
      return false;
    }
  }, 15000, 250, 'CDP 调试端口');
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  cdp = connect(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('promptdesk-account-token', ${JSON.stringify(accountToken)}); } catch (e) {}
      window.__errs = [];
      window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.type)));
      window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + String(e.reason)));
      const ce = console.error.bind(console);
      console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 300)); ce(...a); };`,
  });

  /* ------------------------------------------------ 首次进入（携带 key，落 Cookie） */
  await waitForPage(`/?key=${encodeURIComponent(rt.key)}`, `!!document.querySelector('[data-app-content]') && !!document.querySelector('[data-project-card]')`);
  await ev(`localStorage.setItem('vantage-theme', 'light'); location.reload(); true`);
  await sleep(250);
  await waitForPage(null, `!!document.querySelector('[data-app-content]') && !!document.querySelector('[data-project-card]')`);

  /* ------------------------------------------------ 预绘制主题脚本 + 页面 HTML */
  const entryRes = await fetch(`${base}/?key=${encodeURIComponent(rt.key)}`, { redirect: 'manual' });
  const cookie = (entryRes.headers.get('set-cookie') || '').split(';')[0];
  const html = await (await fetch(`${base}/`, { headers: { cookie } })).text();
  assert(
    'T-03c',
    'index.html 在首屏绘制前同步设置主题（class + data-theme）并加载预加载桥',
    html.includes("localStorage.getItem('vantage-theme')") && html.includes('dataset.theme') && html.includes('/native-web.js'),
    { hasPrePaint: html.includes('dataset.theme'), hasNativeBridge: html.includes('/native-web.js') },
  );

  /* ------------------------------------------------ 浅色：我的项目 */
  const lightProjects = await readThemeSnapshot();
  assertTheme(lightProjects, 'light');
  await shot('色彩-01-浅色我的项目.png');

  /* 页头搜索框形态：/projects 与 /websites 都应是「190px 窄框 + 页头新建分组左侧 + 无当前用户文案」 */
  const readBoardHeader = () => evJson(`(() => {
    const root = document.querySelector('[data-app-content]') || document.body;
    const input = [...root.querySelectorAll('input')].find((el) => (el.getAttribute('placeholder') || '').includes('搜索'));
    if (!input) return { found: false };
    const header = input.closest('header');
    const box = input.parentElement;
    const groupBtn = header ? [...header.querySelectorAll('button')].find((b) => (b.textContent || '').includes('新建分组')) : null;
    const r = box.getBoundingClientRect();
    const g = groupBtn ? groupBtn.getBoundingClientRect() : null;
    return {
      found: true,
      inHeader: Boolean(header),
      placeholder: input.getAttribute('placeholder'),
      width: Math.round(r.width),
      height: Math.round(r.height),
      gapToGroup: g ? Math.round(g.left - r.right) : null,
      centerDelta: g ? Math.round(Math.abs(r.top + r.height / 2 - (g.top + g.height / 2))) : null,
      currentUserText: (document.body.innerText || '').includes('当前用户'),
    };
  })()`);
  const boardProjects = await readBoardHeader();
  await waitForPage('/websites');
  const boardWebsites = await readBoardHeader();
  await waitForPage('/projects');
  const boardOk = (b) =>
    b.found && b.inHeader && b.width >= 186 && b.width <= 194 &&
    b.gapToGroup !== null && b.gapToGroup >= 4 && b.gapToGroup <= 16 &&
    b.centerDelta !== null && b.centerDelta <= 6 && b.currentUserText === false;
  assert(
    'T-03e',
    '看板页搜索框为 190px 窄框且位于页头「新建分组」左侧，页面不再显示「当前用户」文案',
    boardOk(boardProjects) && boardOk(boardWebsites) &&
      String(boardProjects.placeholder || '').includes('搜索') && String(boardWebsites.placeholder || '').includes('搜索'),
    { boardProjects, boardWebsites },
  );

  /* 全局记事本按钮计数 + 弹窗可拖动调整尺寸并记住（T-03f / T-03g） */
  await ev(`localStorage.removeItem('promptdesk.global-notes-size'); true`);
  await waitForPage(null);
  const globalNotesList = await apiGet('/api/notebooks/global');
  const countShown = await ev(
    `(document.querySelector('[data-global-notes-trigger] [data-global-notes-count]')?.textContent || '').trim()`,
  );
  assert('T-03f', '顶栏「全局记事本」按钮右侧显示全局记事本数量（与接口一致）',
    Number(countShown) === globalNotesList.length,
    { countShown, apiCount: globalNotesList.length });

  const popRect = () =>
    evJson(`(() => {
      const el = document.querySelector('[data-global-notes-popover]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    })()`);
  const dragNoteHandle = async (name, dx, dy) => {
    const box = await evJson(`(() => {
      const el = document.querySelector('[data-global-notes-resize="${name}"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!box) throw new Error(`找不到拖动热区：${name}`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, button: 'none', buttons: 0 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 6; i += 1) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: box.x + (dx * i) / 6,
        y: box.y + (dy * i) / 6,
        button: 'left',
        buttons: 1,
      });
      await sleep(20);
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + dx, y: box.y + dy, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(150);
  };

  await click('[data-global-notes-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-global-notes-popover]')`), 5000, 120, '全局记事本弹窗');
  await sleep(220);
  const popBefore = await popRect();
  await dragNoteHandle('sw', -120, 80);
  const popAfterSw = await popRect();
  await dragNoteHandle('se', 0, 40);
  const popAfterSe = await popRect();
  await click('[data-global-notes-trigger]');
  await waitFor(() => ev(`!document.querySelector('[data-global-notes-popover]')`), 4000, 100, '全局记事本弹窗关闭');
  await click('[data-global-notes-trigger]');
  await waitFor(() => ev(`!!document.querySelector('[data-global-notes-popover]')`), 5000, 120, '全局记事本弹窗重开');
  await sleep(220);
  const popReopened = await popRect();
  assert('T-03g', '全局记事本弹窗默认 600×164，可拖左下角/右下角调整尺寸（宽向左扩、高度向下），关闭重开后尺寸保持',
    popBefore !== null && popBefore.width === 600 && popBefore.height === 164 &&
    Math.abs(popAfterSw.width - (popBefore.width + 120)) <= 4 &&
    Math.abs(popAfterSw.height - (popBefore.height + 80)) <= 4 &&
    Math.abs(popAfterSe.height - (popAfterSw.height + 40)) <= 4 &&
    Math.abs(popReopened.width - popAfterSe.width) <= 2 &&
    Math.abs(popReopened.height - popAfterSe.height) <= 2,
    { popBefore, popAfterSw, popAfterSe, popReopened });
  await ev(`localStorage.removeItem('promptdesk.global-notes-size'); true`);
  await click('[data-global-notes-trigger]');
  await waitFor(() => ev(`!document.querySelector('[data-global-notes-popover]')`), 4000, 100, '清理后关闭弹窗');

  /* 旧色残留扫描（浅色 /projects） */
  const scanOld = () =>
    evJson(`(() => {
      const banned = new Set(['rgb(91, 91, 240)', 'rgb(74, 70, 232)', 'rgb(129, 140, 248)', 'rgb(99, 102, 241)', 'rgb(139, 92, 246)', 'rgb(167, 139, 250)', 'rgb(217, 70, 239)', 'rgb(34, 211, 238)']);
      const props = ['color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor', 'fill', 'stroke'];
      const hits = [];
      for (const el of document.querySelectorAll('*')) {
        const s = getComputedStyle(el);
        for (const p of props) {
          if (banned.has(s[p])) {
            hits.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 60), prop: p, val: s[p] });
            break;
          }
        }
        if (hits.length >= 5) break;
      }
      return hits;
    })()`);
  const oldHitsLight = await scanOld();

  /* 主题切换按钮（浅 → 深 → 浅） */
  await click('[data-theme-toggle]');
  await waitFor(() => ev(`document.documentElement.classList.contains('dark') && document.documentElement.dataset.theme === 'dark'`), 4000, 100, '切换深色');
  const toggledDark = await evJson(`({ isDark: document.documentElement.classList.contains('dark'), dataTheme: document.documentElement.dataset.theme, stored: localStorage.getItem('vantage-theme') })`);
  await click('[data-theme-toggle]');
  await waitFor(() => ev(`!document.documentElement.classList.contains('dark') && document.documentElement.dataset.theme === 'light'`), 4000, 100, '切换浅色');
  assert(
    'T-03d',
    '主题切换按钮实时同步 class 与 data-theme 并持久化',
    toggledDark.isDark && toggledDark.dataTheme === 'dark' && toggledDark.stored === 'dark',
    toggledDark,
  );

  /* 新建项目弹窗：层级 + 校验错误浅底（透明度失效修复） */
  await click('[data-action="new-project"]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '新建项目弹窗');
  await sleep(260);
  const dialogLight = await evJson(`(() => {
    const el = document.querySelector('[data-slot="dialog-content"]');
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    return { bg: s.backgroundColor, radius: parseFloat(s.borderTopLeftRadius), shadow: s.boxShadow, width: Math.round(r.width), overlayBg: overlay ? getComputedStyle(overlay).backgroundColor : null };
  })()`);
  await click('[data-slot="dialog-content"] button[type="submit"]');
  await waitFor(() => ev(`(document.querySelector('[data-slot="dialog-content"]')?.innerText || '').includes('请填写项目名称')`), 4000, 100, '表单校验错误');
  const errorBox = await evJson(`(() => {
    const el = [...document.querySelectorAll('[data-slot="dialog-content"] div')].find((n) => n.textContent.trim() === '请填写项目名称');
    if (!el) return null;
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, color: s.color, borderColor: s.borderTopColor };
  })()`);
  assert(
    'T-08a',
    '浅色弹窗使用 raised 表面、12px 圆角与阴影，遮罩为半透明黑',
    rgbEq(dialogLight.bg, '#ffffff') && Math.abs(dialogLight.radius - 12) <= 0.5 && dialogLight.shadow !== 'none' && String(dialogLight.overlayBg).startsWith('rgba(0, 0, 0,'),
    dialogLight,
  );
  assert(
    'T-11a',
    '浅色校验错误提示条背景非透明（原失效透明度类已修复）且文字为危险色',
    Boolean(errorBox) && errorBox.bg !== 'rgba(0, 0, 0, 0)' && rgbEq(errorBox.color, '#b92d28'),
    errorBox,
  );
  await pressEscape();
  await waitFor(() => ev(`!document.querySelector('[data-slot="dialog-content"]')`), 4000, 100, '弹窗关闭');

  /* ------------------------------------------------ 深色：我的项目 */
  await setThemeAndReload('dark');
  const darkProjects = await readThemeSnapshot();
  assertTheme(darkProjects, 'dark');
  await shot('色彩-02-深色我的项目.png');
  const oldHitsDarkProjects = await scanOld();

  /* 深色弹窗 */
  await click('[data-action="new-project"]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '深色新建项目弹窗');
  await sleep(260);
  const dialogDark = await evJson(`(() => {
    const el = document.querySelector('[data-slot="dialog-content"]');
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, radius: parseFloat(s.borderTopLeftRadius), shadow: s.boxShadow };
  })()`);
  assert(
    'T-08b',
    '深色弹窗使用 raised 表面（#202020）、12px 圆角与阴影',
    rgbEq(dialogDark.bg, '#202020') && Math.abs(dialogDark.radius - 12) <= 0.5 && dialogDark.shadow !== 'none',
    dialogDark,
  );
  await pressEscape();
  await waitFor(() => ev(`!document.querySelector('[data-slot="dialog-content"]')`), 4000, 100, '深色弹窗关闭');

  /* ------------------------------------------------ 项目详情（深色） */
  const detailReady = `!!document.querySelector('[data-prompt-row]')`;
  await waitForPage(`/projects/${projectId}`, detailReady);
  const darkDetail = await readThemeSnapshot();
  assertTheme(darkDetail, 'dark');
  await shot('色彩-04-深色项目详情.png');
  const oldHitsDarkDetail = await scanOld();

  /* ------------------------------------------------ 项目详情（浅色） */
  await setThemeAndReload('light');
  await waitForPage(null, detailReady);
  const lightDetail = await readThemeSnapshot();
  assertTheme(lightDetail, 'light');
  await shot('色彩-03-浅色项目详情.png');
  const oldHitsLightDetail = await scanOld();

  /* ------------------------------------------------ prefs 不再覆盖 --accent */
  await ev(`localStorage.setItem('vantage-accent', 'indigo'); location.reload(); true`);
  await sleep(250);
  await waitForPage(null, detailReady);
  const accentAfterLegacyPref = await ev(`getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()`);
  await ev(`localStorage.removeItem('vantage-accent'); true`);
  assert(
    'T-10b',
    '浏览器保留旧 vantage-accent=indigo 时 --accent 仍为青绿（令牌唯一权威）',
    String(accentAfterLegacyPref).toLowerCase() === '#006b73',
    { accent: accentAfterLegacyPref },
  );

  /* ------------------------------------------------ /data 数据与备份（浅色） */
  await waitForPage('/data', `!!document.querySelector('[data-client-info]')`);
  const dataLight = await evJson(`(() => {
    const text = document.body.innerText;
    const info = document.querySelector('[data-client-info]')?.innerText || '';
    return {
      hasTitle: text.includes('数据与备份'),
      infoText: info.slice(0, 500),
      backupItems: document.querySelectorAll('[data-backup-item]').length,
      backupNames: [...document.querySelectorAll('[data-backup-item]')].map((n) => n.getAttribute('data-backup-item')),
      hasBackupNow: !!document.querySelector('[data-action="backup-now"]'),
      hasOpenDataDir: !!document.querySelector('[data-action="open-data-dir"]'),
      hasExport: !!document.querySelector('[data-action="export-backup"]'),
      hasQuit: !!document.querySelector('[data-action="quit-client"]'),
      navDataActive: !!document.querySelector('[data-nav-active="true"][href="/data"]'),
      path: location.pathname,
    };
  })()`);
  assert(
    'D-01',
    '侧栏出现「数据与备份」且 /data 页面渲染成功',
    dataLight.hasTitle && dataLight.navDataActive && dataLight.path === '/data',
    { hasTitle: dataLight.hasTitle, navDataActive: dataLight.navDataActive, path: dataLight.path },
  );
  const expectedDbFile = join(HOME, 'data', 'db.json');
  const expectedBackups = join(HOME, 'data', 'backups');
  assert(
    'D-02',
    '/data 展示客户端版本、端口、数据文件与备份目录（来自 client:hello）',
    dataLight.infoText.includes(PKG.version) &&
      dataLight.infoText.includes(String(PORT)) &&
      dataLight.infoText.includes(expectedDbFile) &&
      dataLight.infoText.includes(expectedBackups) &&
      dataLight.hasOpenDataDir &&
      dataLight.hasExport &&
      dataLight.hasQuit,
    { infoText: dataLight.infoText },
  );
  const today = new Date().toISOString().slice(0, 10);
  const backupsBefore = await apiGet('/api/backups');
  assert(
    'D-03',
    '快照列表展示 data/backups 中的按天快照（含当日快照）',
    dataLight.backupItems >= 1 && dataLight.backupNames.includes(`db-${today}.json`) && backupsBefore.items.some((i) => i.name === `db-${today}.json`),
    { items: dataLight.backupItems, names: dataLight.backupNames.slice(0, 4) },
  );
  await shot('色彩-05-浅色数据与备份.png');

  /* 立即备份 */
  await click('[data-action="backup-now"]');
  await waitFor(async () => {
    const res = await fetch(`${base}/api/backups`, { headers: authHeaders });
    const body = await res.json();
    return body.items?.some((i) => i.name === `db-${today}.json`);
  }, 6000, 200, '立即备份完成');
  const toastText = await ev(`(document.body.innerText || '').includes('快照') || (document.body.innerText || '').includes('备份')`);
  assert('D-04', '点击「立即备份」生成当日快照并提示', toastText === true, { toastText });

  /* 恢复确认弹窗（取消不改数据） */
  await click('[data-action="restore-backup"]');
  await waitFor(() => ev(`!!document.querySelector('[data-slot="dialog-content"]')`), 5000, 100, '恢复确认弹窗');
  await sleep(320);
  const restoreDialog = await evJson(`(() => { const el = document.querySelector('[data-slot="dialog-content"]'); return { text: (el.innerText || '').slice(0, 300) }; })()`);
  assert(
    'D-05',
    '快照恢复前弹出确认弹窗并说明安全副本；取消不改数据',
    /恢复/.test(restoreDialog.text) && /安全副本|备份/.test(restoreDialog.text),
    restoreDialog,
  );
  await click('[data-slot="dialog-content"] button', { text: '取消' });
  await waitFor(() => ev(`!document.querySelector('[data-slot="dialog-content"]')`), 4000, 100, '取消恢复弹窗');
  const projectsAfterCancel = await apiGet('/api/projects');
  assert(
    'D-05b',
    '取消恢复后数据保持不变',
    projectsAfterCancel.length === projects.length,
    { before: projects.length, after: projectsAfterCancel.length },
  );

  /* /admin 在本地模式：首个登录账号为管理员，进入平台总后台（仅账号与数量统计） */
  await waitForPage('/admin', `!!document.querySelector('.padmin-root') && (document.body.innerText || '').includes('运营概览')`);
  const adminPage = await evJson(`({ path: location.pathname, hasAdmin: !!document.querySelector('.padmin-root'), hasAccounts: (document.body.innerText || '').includes('用户账号') })`);
  assert('D-01b', '本地模式下 /admin 进入平台总后台（账号与统计）', adminPage.path === '/admin' && adminPage.hasAdmin && adminPage.hasAccounts, adminPage);
  await shot('色彩-06-浅色后台概览.png').catch(() => undefined);

  /* 回到 /data 再做深色截图（/admin 现在是后台，不再重定向到 /data） */
  await waitForPage('/data', `!!document.querySelector('[data-client-info]')`);

  /* 深色 /data 截图 */
  await setThemeAndReload('dark');
  await waitForPage(null, `!!document.querySelector('[data-client-info]')`);
  const dataDark = await readThemeSnapshot();
  assertTheme(dataDark, 'dark');
  await shot('色彩-07-深色数据与备份.png');
  const oldHitsData = await scanOld();

  const oldHits = [...oldHitsLight, ...oldHitsDarkProjects, ...oldHitsDarkDetail, ...oldHitsLightDetail, ...oldHitsData];
  assert('T-10a', '用户端页面无旧靛蓝/紫色品牌色残留', oldHits.length === 0, { hits: oldHits.slice(0, 5) });
  assert(
    'T-11b',
    '深色表头/行/分隔线层级与浅色一致（panel/raised/可见细线）',
    rgbEq(darkDetail.tableHeader?.bg, '#191919') && rgbEq(darkDetail.firstRow?.bg, '#202020') && darkDetail.firstDivider?.borderLeftWidth === 1,
    { headerBg: darkDetail.tableHeader?.bg, rowBg: darkDetail.firstRow?.bg },
  );

  /* ------------------------------------------------ 控制台错误 */
  const errs = await evJson(`window.__errs || []`);
  assert('T-12', '全流程控制台错误为 0', Array.isArray(errs) && errs.length === 0, { errs });
  results.finalUrl = await ev(`location.href`);
} catch (error) {
  results.fatal = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    cdp?.close();
  } catch {
    /* 忽略 */
  }
  for (const proc of [chrome, host]) {
    try {
      if (proc && proc.exitCode === null) proc.kill();
    } catch {
      /* 忽略 */
    }
  }
  await sleep(400);
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

results.finishedAt = new Date().toISOString();
const failed = results.assertions.filter((a) => !a.pass);
results.summary = { total: results.assertions.length, passed: results.assertions.length - failed.length, failed: failed.length, fatal: Boolean(results.fatal) };
try {
  writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
} catch (error) {
  console.error('写入结果失败', error);
}
console.log(`\nSUMMARY ${JSON.stringify(results.summary)}`);
process.exit(failed.length === 0 && !results.fatal ? 0 : 1);
