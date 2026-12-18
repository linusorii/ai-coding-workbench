/**
 * 桌面客户端（Electron）端到端验收：启动真实桌面进程 → CDP 检查窗口页面 / 原生桥 / 数据页 / 备份导入导出 / 退出清理。
 *
 * 用法：
 *   node docs/tools/verify-desktop.mjs
 *     用本仓库桌面壳（desktop/main.mjs + 本地 Electron）在隔离 PD_HOME 中启动验证
 *   node docs/tools/verify-desktop.mjs --installer=release/PromptDesk-Setup-0.3.0-x64.exe
 *     静默安装该安装包到临时目录 → 启动已安装的 PromptDesk.exe 验证 → 静默卸载并检查安装目录清理
 *   node docs/tools/verify-desktop.mjs --exe=<PromptDesk.exe 路径>
 *     直接验证指定的可执行文件（如 win-unpacked 里的 PromptDesk.exe）
 *
 * 结果：docs/验收/验收结果-2026-12-18-桌面客户端.json（可用 --out= 指定）
 * 截图：docs/验收/桌面-01-我的项目.png、桌面-02-数据与备份.png（可用 --prefix= 指定）
 * 全程使用临时 PD_HOME（种子取自当日快照），不触碰用户真实 ~/.promptdesk 数据。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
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
      ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${INSTALLER.replace(/'/g, "''")}').VersionInfo | Select-Object ProductName,ProductVersion | ConvertTo-Json -Compress`],
      { encoding: 'utf8', timeout: 20000, windowsHide: true },
    );
    let meta = {};
    try { meta = JSON.parse((ps.stdout || '').trim()); } catch { /* ignore */ }
    assert('D-01', '安装包存在且 PE 版本信息正确（ProductName=PromptDesk，版本跟随 package.json）',
      sizeMb > 40 && meta.ProductName === 'PromptDesk' && String(meta.ProductVersion || '').startsWith(PKG.version),
      { sizeMb: Number(sizeMb.toFixed(1)), meta });

    installDir = join(TMP, 'installed');
    const install = spawnSync(INSTALLER, ['/S', `/D=${installDir}`], { timeout: 180000, windowsHide: true });
    const installedExe = join(installDir, 'PromptDesk.exe');
    const uninstaller = join(installDir, 'Uninstall PromptDesk.exe');
    assert('D-02', '安装包静默安装成功：生成 PromptDesk.exe 与卸载程序', install.status === 0 && existsSync(installedExe) && existsSync(uninstaller), {
      status: install.status,
      installedExe: existsSync(installedExe),
      uninstaller: existsSync(uninstaller),
    });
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
  const env = { ...process.env, PD_HOME: HOME, PD_DEBUG_PORT: String(DEBUG_PORT) };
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

  /* 重载一次：确保从页面加载开始收集控制台错误，并验证会话 Cookie 在刷新后仍有效 */
  events = [];
  await send('Page.reload', { ignoreCache: true });
  await waitFor(() => ev(`document.readyState === 'complete' && !!document.querySelector('[data-project-card]')`), 15000, 200, '我的项目渲染');

  const runtimeFile = join(HOME, 'runtime.json');
  const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));

  /* D-03 窗口与入口 */
  const page = await evJson(`({
    href: location.href,
    title: document.title,
    hasKeyInUrl: location.href.includes('key='),
    origin: location.origin,
    visible: document.visibilityState,
    viewport: [innerWidth, innerHeight],
  })`);
  assert('D-03', '桌面窗口加载本机页面：标题正确、地址栏不含启动密钥、宿主只监听回环',
    page.title.includes('PromptDesk') &&
      !page.hasKeyInUrl &&
      page.origin === runtime.origin &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(runtime.origin) &&
      runtime.home === HOME,
    { ...page, runtimeOrigin: runtime.origin },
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
  await shot(`${PREFIX}-01-我的项目.png`);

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
  })`);
  assert('D-06', '/data「数据与备份」展示桌面客户端信息（版本、本机地址、桌面形态说明）',
    dataPage.path === '/data' && dataPage.hasTitle && dataPage.desktopFlavorText && dataPage.version && dataPage.origin && dataPage.stats,
    dataPage,
  );
  await shot(`${PREFIX}-02-数据与备份.png`);

  /* D-07 立即备份（真实写盘；同一天的快照会被强制重写） */
  const today = new Date().toISOString().slice(0, 10);
  const todayFile = join(HOME, 'data', 'backups', `db-${today}.json`);
  const beforeMtime = existsSync(todayFile) ? statSync(todayFile).mtimeMs : null;
  await ev(`document.querySelector('[data-action="backup-now"]').click()`);
  await waitFor(() => ev(`(document.body.innerText || '').includes('已创建快照')`), 10000, 150, '立即备份提示');
  const afterBackups = await evJson(`fetch('/api/backups').then((r) => r.json())`);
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
    const uninstaller = join(installDir, 'Uninstall PromptDesk.exe');
    const un = spawnSync(uninstaller, ['/S'], { timeout: 120000, windowsHide: true });
    await waitFor(() => !existsSync(join(installDir, 'PromptDesk.exe')), 30000, 250, '卸载移除安装目录').catch(() => {});
    assert('D-12', '静默卸载移除安装目录（安装包可完整卸载）',
      un.status === 0 && !existsSync(join(installDir, 'PromptDesk.exe')) && !existsSync(uninstaller),
      { status: un.status, exeGone: !existsSync(join(installDir, 'PromptDesk.exe')) },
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
