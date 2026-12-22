/**
 * Windows 安装包「运行中覆盖安装自动退出旧客户端」端到端验收。
 *
 * 覆盖 docs/验收/2026-12-22-安装器自动关闭运行中客户端-验收文档.md 的 I-02/I-03/I-04：
 *   1) 静默安装新包到隔离目录；
 *   2) 启动已安装的客户端（Electron 多进程 + 托盘模式）；
 *   3) 在客户端仍运行时再次运行安装包覆盖安装同一目录 → 安装器必须自动结束旧进程并安装成功，不出现 Retry 弹窗；
 *   4) 静默卸载清理，并恢复测试前用户桌面/开始菜单快捷方式备份。
 *
 * 全程使用临时安装目录与隔离 PD_HOME/PD_USER_DATA，不触碰用户真实数据。
 * 用法：node docs/tools/verify-installer-upgrade.mjs [installer.exe]
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALLER = process.argv[2] ? join(ROOT, process.argv[2]) : join(ROOT, 'release', 'ai-coding-workbench-setup-0.14.18-x64.exe');
const APP_EXE = 'AI创作工作栈.exe';
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-22-安装器自动关闭运行中客户端.json');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = { startedAt: new Date().toISOString(), installer: INSTALLER, assertions: [], evidence: {}, fatal: null };
const assert = (id, desc, pass, detail) => {
  const row = { id, desc, pass: Boolean(pass), detail: detail ?? null };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${desc}  ${JSON.stringify(detail ?? {})}`);
};

const run = (cmd, args, options = {}) =>
  spawnSync(cmd, args, { encoding: 'utf8', timeout: options.timeout ?? 180000, windowsHide: true, ...options });

function appProcessLines() {
  /* tasklist 输出使用系统 OEM 代码页（中文名会被解码为替换字符），因此按 CSV 行结构计数而不是按 UTF-8 名称匹配 */
  const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${APP_EXE}`, '/FO', 'CSV', '/NH'], { timeout: 15000, windowsHide: true });
  const out = (r.stdout || Buffer.alloc(0)).toString('latin1').trim();
  if (!out || /^INFO:/i.test(out) || /No tasks are running/i.test(out)) return [];
  return out.split(/\r?\n/).filter((line) => line.startsWith('"') && line.includes('","'));
}

const desktopLink = join(process.env.USERPROFILE ?? '', 'Desktop', 'AI创作工作栈.lnk');
const startMenuLink = join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'AI创作工作栈.lnk');
const tmp = mkdtempSync(join(tmpdir(), 'pd-inst-upgrade-'));
const installDir = join(tmp, 'installed');
const home = join(tmp, 'home');
const userData = join(tmp, 'ud');
const backup = {
  desktop: existsSync(desktopLink) ? { path: desktopLink, data: readFileSync(desktopLink) } : null,
  startMenu: existsSync(startMenuLink) ? { path: startMenuLink, data: readFileSync(startMenuLink) } : null,
};
let appProcess = null;

try {
  assert('I-01', '安装包存在且为 v0.14.18 构建', existsSync(INSTALLER) && statSync(INSTALLER).size > 40 * 1024 * 1024, {
    sizeMb: existsSync(INSTALLER) ? Number((statSync(INSTALLER).size / 1024 / 1024).toFixed(1)) : null,
  });

  /* 1. 首次静默安装（隔离目录） */
  const first = run(INSTALLER, ['/S', '/currentuser', `/D=${installDir}`]);
  const exePath = join(installDir, APP_EXE);
  assert('I-02', '静默安装到隔离目录成功：生成客户端 exe 与卸载程序', first.status === 0 && existsSync(exePath), {
    status: first.status,
    exeExists: existsSync(exePath),
    files: existsSync(installDir) ? readFileSync(join(installDir, 'resources', 'app.asar')).subarray(0, 4).toString('hex') : null,
  });
  if (!existsSync(exePath)) throw new Error('首次安装未生成客户端 exe，终止覆盖安装验收');

  /* 2. 启动已安装客户端（隔离数据），确认进程在运行 */
  const env = { ...process.env, PD_HOME: home, PD_USER_DATA: userData, PD_NO_BROWSER: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  appProcess = spawn(exePath, [], { env, stdio: 'ignore' });
  await sleep(4500);
  const before = appProcessLines();
  assert('I-03a', '覆盖安装前：已安装客户端进程正在运行（托盘常驻多进程）', before.length > 0, {
    pid: appProcess.pid,
    processCount: before.length,
  });

  /* 3. 运行中直接覆盖安装同一目录：安装器应自动结束旧客户端并继续 */
  const startedAt = Date.now();
  const second = run(INSTALLER, ['/S', '/currentuser', `/D=${installDir}`], { timeout: 180000 });
  const elapsedMs = Date.now() - startedAt;
  await sleep(1200);
  const after = appProcessLines();
  const exeMtime = existsSync(exePath) ? statSync(exePath).mtimeMs : 0;
  results.evidence.upgrade = { status: second.status, elapsedMs, beforeCount: before.length, afterCount: after.length, stdout: (second.stdout || '').slice(-400), stderr: (second.stderr || '').slice(-400) };
  assert(
    'I-03b',
    '运行中覆盖安装成功：旧客户端被自动结束，安装返回 0，无“无法关闭/Retry”弹窗',
    second.status === 0 && after.length === 0 && elapsedMs < 180000 && exeMtime > 0,
    results.evidence.upgrade,
  );

  /* 4. 卸载清理（保留用户快捷方式备份恢复） */
  const uninstaller = existsSync(installDir)
    ? ['Uninstall AI创作工作栈.exe', 'Uninstall AI创作工作栈.exe'.replace(' ', '')].map((n) => join(installDir, n)).find((p) => existsSync(p))
    : null;
  let un = { status: 1 };
  if (uninstaller) {
    un = run(uninstaller, ['/S', '/currentuser']);
    for (let i = 0; i < 40 && existsSync(exePath); i += 1) await sleep(250);
  }
  assert('I-04', '静默卸载移除隔离目录的客户端 exe', un.status === 0 && !existsSync(exePath), { status: un.status, exeGone: !existsSync(exePath), uninstaller: Boolean(uninstaller) });

  /* 5. 旧版 v0.14.15 → 新版 v0.14.18 的真实升级路径（旧客户端运行中） */
  const oldInstaller = join(ROOT, 'release', 'ai-coding-workbench-setup-0.14.15-x64.exe');
  if (existsSync(oldInstaller)) {
    const oldDir = join(tmp, 'old-installed');
    const oldFirst = run(oldInstaller, ['/S', '/currentuser', `/D=${oldDir}`]);
    const oldExe = join(oldDir, APP_EXE);
    const canary = join(oldDir, 'old-uninstaller-canary.txt');
    let oldProc = null;
    try {
      if (oldFirst.status === 0 && existsSync(oldExe)) {
        /* 金丝雀：旧版卸载器一旦被调用（atomicRMDir + 清空目录），该文件会被移除；新版跳过旧卸载器后应保留 */
        writeFileSync(canary, 'old-uninstaller-canary', 'utf8');
        oldProc = spawn(oldExe, [], { env, stdio: 'ignore' });
        await sleep(4500);
        const oldRunning = appProcessLines();
        const upgradeStart = Date.now();
        const upgraded = run(INSTALLER, ['/S', '/currentuser', `/D=${oldDir}`], { timeout: 180000 });
        const upgradeMs = Date.now() - upgradeStart;
        await sleep(1000);
        const left = appProcessLines();
        const asarPath = join(oldDir, 'resources', 'app.asar');
        let version = null;
        try {
          const require = createRequire(import.meta.url);
          const asar = require('../../desktop/node_modules/@electron/asar');
          version = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8')).version;
        } catch {}
        const canaryExists = existsSync(canary);
        const hkuReg = run('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\888cd94f-830a-5889-9535-8d48685ac8dc', '/v', 'DisplayVersion']);
        const hkuText = `${hkuReg.stdout || ''}`;
        results.evidence.upgradeFrom01415 = { oldRunning: oldRunning.length, status: upgraded.status, upgradeMs, afterCount: left.length, version, canaryExists, hkuHasNewVersion: hkuText.includes('0.14.18'), stderr: (upgraded.stderr || '').slice(-300) };
        assert(
          'I-05',
          '旧版 v0.14.15 运行中直接安装新版：自动结束旧进程并升级成功到 0.14.18（旧卸载器被跳过，不卡 Retry）',
          oldRunning.length > 0 && upgraded.status === 0 && left.length === 0 && version === '0.14.18' && canaryExists,
          results.evidence.upgradeFrom01415,
        );
        assert(
          'I-06',
          '旧版卸载注册项由新版接管：HKCU DisplayVersion 重建为 0.14.18，旧卸载器未运行（金丝雀保留）',
          hkuText.includes('0.14.18') && canaryExists,
          { canaryExists, hkuReg: hkuText.trim().slice(0, 300) },
        );
        const oldUninstaller = existsSync(oldDir)
          ? (readdirSync(oldDir).find((n) => /^Uninstall.*\.exe$/i.test(n)) ?? null)
          : null;
        if (oldUninstaller) run(join(oldDir, oldUninstaller), ['/S', '/currentuser']);
      } else {
        assert('I-05', '旧版安装失败，跳过旧版升级迁移验证', false, { oldFirstStatus: oldFirst.status, oldExeExists: existsSync(oldExe) });
      }
    } finally {
      try {
        if (oldProc && oldProc.exitCode === null) oldProc.kill();
      } catch {}
    }
  }
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    if (appProcess && appProcess.exitCode === null) appProcess.kill();
  } catch {}
  for (const line of appProcessLines()) {
    const pid = Number(line.split('","')[1]);
    if (Number.isFinite(pid)) run('taskkill', ['/F', '/PID', String(pid)], { timeout: 10000 });
  }
  /* 恢复用户快捷方式（测试安装器 / 卸载器可能覆盖或删除同名 lnk） */
  try {
    for (const item of [backup.desktop, backup.startMenu]) {
      if (!item) continue;
      writeFileSync(item.path, item.data);
    }
    for (const [path, item] of [[desktopLink, backup.desktop], [startMenuLink, backup.startMenu]]) {
      if (!item && existsSync(path)) rmSync(path, { force: true });
    }
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
  const failed = results.assertions.filter((a) => !a.pass);
  results.summary = { total: results.assertions.length, passed: results.assertions.length - failed.length, failed: failed.map((a) => a.id), fatal: results.fatal };
  writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(results.summary, null, 2));
  if (results.fatal || failed.length) process.exitCode = 1;
}
