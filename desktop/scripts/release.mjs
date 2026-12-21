/**
 * 打包 PromptDesk 桌面客户端安装包（electron-builder）。
 *
 * 用法：
 *   npm run desktop:dist                       # 当前系统（Windows → NSIS exe；macOS → dmg + zip；Linux → AppImage + deb）
 *   npm run desktop:dist -- --win --arch=x64   # 指定目标（在对应系统上构建；Windows 安装包也可在 macOS 上构建）
 *   npm run desktop:dist -- --mac --arch=arm64 --arch=x64   # 一次构建双架构（mac 更新清单才含两个架构）
 *   npm run desktop:dist -- --linux --arch=x64
 *
 * 产物复制到仓库根目录 `release/`，暂存与中间文件留在 `desktop/.release/`（已忽略）。
 * 默认不做代码签名（CSC_IDENTITY_AUTO_DISCOVERY=false）；要用证书签名时按文档设置环境变量。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DESKTOP_DIR, ROOT_DIR, stageApp } from './stage.mjs';
import { electronVersion, ensureElectron } from './electron.mjs';
import { buildDeb } from './deb.mjs';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
/* 允许重复 --arch（mac 双架构必须一次构建：两个独立构建会互相覆盖 latest-mac.yml，只剩后一个架构） */
const archArgs = args
  .filter((a) => a.startsWith('--arch='))
  .map((a) => a.slice('--arch='.length))
  .filter((a) => a === 'arm64' || a === 'x64');
const archs = [...new Set(archArgs)];
if (archs.length === 0) archs.push(process.arch === 'arm64' ? 'arm64' : 'x64');
const archLabel = archs.join('-');
const platform = has('--win') ? 'win' : has('--mac') ? 'mac' : has('--linux') ? 'linux' : process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux';
const buildDir = path.join(DESKTOP_DIR, 'build');
const outRoot = path.join(DESKTOP_DIR, '.release', 'build');
const releaseDir = path.join(ROOT_DIR, 'release');

const run = (command, commandArgs, options = {}) => {
  execFileSync(command, commandArgs, { stdio: 'inherit', cwd: ROOT_DIR, ...options });
};

/* 1. 构建前端（类型检查 + Vite 产物） */
console.log('[desktop] 构建前端产物（tsc -b && vite build）…');
run(process.execPath, [path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc'), '-b']);
run(process.execPath, [path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']);

/* 2. 整理暂存目录 + 确认 Electron 就绪 */
const { stageDir, version, product } = stageApp();
ensureElectron();

/* 3. 选一个可写的输出目录（Windows 上上一次构建的 asar 可能仍被杀软 / 索引占用，
      删除失败时换一个带时间戳的目录，绝不让构建因清理失败而中止） */
let outDir = path.join(outRoot, `${platform}-${archLabel}`);
try {
  rmSync(outDir, { recursive: true, force: true });
} catch {
  outDir = `${outDir}-${Date.now()}`;
}
mkdirSync(outDir, { recursive: true });
mkdirSync(releaseDir, { recursive: true });

if (!process.env.CSC_LINK && !process.env.CSC_NAME && process.env.CSC_IDENTITY_AUTO_DISCOVERY === undefined) {
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
}

const builder = require('electron-builder');
const NAME = product.name;
/* 网络受限时可用 PD_ELECTRON_MIRROR 指定 Electron 下载镜像（例如 https://npmmirror.com/mirrors/electron/）。
   它只改变下载来源：SHA-256 仍按 @electron/get 读取的官方 SHASUMS256.txt 校验，镜像内容不一致会直接失败。
   不设置该变量时行为与之前完全一致。 */
const electronMirror = process.env.PD_ELECTRON_MIRROR?.trim();
/* 离线 / 受限网络：直接用本地已解压的 Electron 目录（必须与 electronVersion 一致），
   跳过从 GitHub 下载 zip 与 SHASUMS256 校验 —— 校验文件取不到时 electron-builder 会一直等，
   表现为打包停在 packaging 阶段不动。设置该变量不影响默认行为。 */
const electronDist = process.env.PD_ELECTRON_DIST?.trim();
/* Linux 目标：
   · 在 Linux 上直接由 electron-builder 产出 AppImage + deb（fpm 由官方工具链提供）；
   · 在 Windows / macOS 上交叉构建时，AppImage 链路依赖 Linux 符号链接与 mksquashfs，无法在非 Linux 主机完成，
     这里只让 electron-builder 产出 linux-unpacked（dir），再用内置 deb.mjs 手写标准 .deb；
     AppImage 由 CI（ubuntu-latest）或 Linux 主机补产。 */
const crossLinux = platform === 'linux' && process.platform !== 'linux';
const linuxTargets = crossLinux ? ['dir'] : ['AppImage', 'deb'];
const config = {
  appId: product.appId,
  productName: NAME,
  copyright: `Copyright © 2026 ${NAME}`,
  electronVersion: electronVersion(),
  asar: true,
  npmRebuild: false,
  /* 自动更新的发布源：electron-builder 据此生成 latest.yml 与打进包的 app-update.yml。
     仓库标识只认 product.json 的 github 段（与官网下载接口同一处真源），不要再写死 owner ——
     写错的 owner 会让客户端的自动更新去找一个不存在的仓库（404 且无从察觉）。 */
  publish: [{ provider: 'github', owner: product.github?.owner ?? '', repo: product.github?.repo ?? '' }],
  /* 打包内容完全以 stageApp() 的暂存目录为准：新增主进程模块无需再维护第二份文件清单 */
  files: ['**/*'],
  ...(electronMirror
    ? { electronDownload: { mirror: electronMirror.endsWith('/') ? electronMirror : `${electronMirror}/`, customDir: electronVersion() } }
    : {}),
  ...(electronDist ? { electronDist } : {}),
  directories: { output: outDir, buildResources: buildDir },
  win: {
    target: ['nsis'],
    icon: path.join(buildDir, 'icon.ico'),
    /* 与 electron-updater 的 latest.yml 保持同一命名（自动更新的下载地址由此拼出，中文名会导致 404） */
    artifactName: 'ai-coding-workbench-setup-\${version}-\${arch}.\${ext}',
  },
  nsis: {
    oneClick: false,
    /* perMachine 保持 false：辅助安装器显示「Choose Installation Options」页，用户仍可在
       「Any who uses this computer (all users)」与「Only for me (PC)」之间切换；
       默认勾选哪一项由 selectPerMachineByDefault 决定（true = all users）。
       若把 perMachine 设为 true，electron-builder 会直接跳过该页、强制机器级安装，用户失去选择权。 */
    perMachine: false,
    selectPerMachineByDefault: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: NAME,
    uninstallDisplayName: `${NAME} \${version}`,
    installerIcon: path.join(buildDir, 'icon.ico'),
    uninstallerIcon: path.join(buildDir, 'icon.ico'),
    installerHeaderIcon: path.join(buildDir, 'icon.ico'),
    deleteAppDataOnUninstall: false,
    /* 与 electron-updater 的 latest.yml 保持同一命名（自动更新的下载地址由此拼出，中文名会导致 404） */
    artifactName: 'ai-coding-workbench-setup-\${version}-\${arch}.\${ext}',
  },
  mac: {
    target: ['dmg', 'zip'],
    category: 'public.app-category.productivity',
    icon: path.join(buildDir, 'icon.png'),
    /* ASCII 命名：中文 productName 会被 GitHub 资产名规则截断（旧版变成 AI.-0.13.5-arm64-mac.zip） */
    artifactName: 'ai-coding-workbench-\${version}-\${arch}-mac.\${ext}',
    minimumSystemVersion: '12.0',
    hardenedRuntime: true,
    gatekeeperAssess: false,
    notarize: false,
    extendInfo: { NSHumanReadableCopyright: `Copyright © 2026 ${NAME}` },
  },
  dmg: {
    title: NAME,
    artifactName: 'ai-coding-workbench-\${version}-\${arch}.\${ext}',
  },
  linux: {
    target: linuxTargets,
    category: 'Utility',
    icon: path.join(buildDir, 'icons'),
    /* 可执行文件名保持 ASCII，桌面项 / 脚本 / 终端都稳定；显示名用 productName */
    executableName: product.executableName,
    maintainer: `${NAME} <promptdesk@localhost>`,
    vendor: NAME,
    synopsis: `${NAME} ${product.tagline}`,
    description: `${NAME} ${product.tagline}桌面客户端：本地优先的提示词项目与记事本管理。`,
    artifactName: `${NAME}-\${version}-\${arch}.\${ext}`,
    syncDesktopName: true,
    desktop: {
      entry: {
        Name: NAME,
        Comment: `${NAME} ${product.tagline}`,
        Categories: 'Utility;Office;',
        StartupWMClass: 'promptdesk.desktop',
      },
    },
  },
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
};

console.log(`[desktop] 打包 ${platform}-${archLabel}（v${version}）…`);
await builder.build({
  projectDir: stageDir,
  publish: 'never',
  ...(platform === 'win' ? { win: ['nsis'] } : platform === 'mac' ? { mac: ['dmg', 'zip'] } : { linux: linuxTargets }),
  ...Object.fromEntries(archs.map((item) => [item, true])),
  config,
});

if (crossLinux && archs.includes('x64')) {
  console.log('[desktop] 生成 Linux .deb（内置 deb.mjs，无 fpm 依赖）…');
  const result = buildDeb({
    appDir: path.join(outDir, 'linux-unpacked'),
    iconsDir: path.join(buildDir, 'icons'),
    outFile: path.join(outDir, `${NAME}-${version}-amd64.deb`),
    version,
    productName: NAME,
    tagline: product.tagline,
    maintainer: `${NAME} <promptdesk@localhost>`,
  });
  console.log(`[desktop] .deb 生成完成：${result.size} 字节，Installed-Size ${result.installedKb} KB`);
}

/* 4. 把安装包、差分包与自动更新清单复制到 release/（unpacked 目录与中间文件不复制） */
const keep = /\.(exe|dmg|zip|AppImage|deb|blockmap)$/i;
const copied = [];
for (const name of readdirSync(outDir)) {
  const full = path.join(outDir, name);
  if (!keep.test(name) || !statSync(full).isFile()) continue;
  const target = path.join(releaseDir, name);
  cpSync(full, target);
  copied.push({ name, size: statSync(target).size });
}

/* latest.yml / latest-linux.yml / latest-mac.yml 是 electron-updater 的版本清单，必须与安装包一起上传到 Release */
for (const name of readdirSync(outDir)) {
  if (!/^latest(-linux|-mac)?\.yml$/i.test(name)) continue;
  const target = path.join(releaseDir, name);
  cpSync(path.join(outDir, name), target);
  copied.push({ name, size: statSync(target).size });
}

console.log('\n[desktop] 安装包已输出到 release/：');
for (const item of copied) {
  console.log(`  ${path.join(releaseDir, item.name)}  (${(item.size / 1024 / 1024).toFixed(1)} MB)`);
}
if (!existsSync(releaseDir)) throw new Error('release 目录未生成');
