/**
 * 把桌面端运行所需的文件整理到暂存目录（desktop/.release/stage）：
 *
 *   package.json            electron-builder 读取的元数据（main = main.mjs，version 跟随根 package.json）
 *   main.mjs                Electron 主进程
 *   website-browser.mjs     内嵌浏览器模块（主进程直接 import，必须随包分发）
 *   context-menu.mjs        窗口右键菜单（主进程直接 import，必须随包分发）
 *   preload.cjs             预加载脚本
 *   server/*.mjs            本地宿主（paths / local-api / host-api / local-server）
 *   dist/**                 前端构建产物（Vite 输出，含 native-web.js）
 *   icon.png                窗口图标（Linux 窗口 / 打包资源）
 *
 * 暂存目录是打包内容的唯一真源（release.mjs 以 `**\/*` 整目录入包）；
 * 暂存目录里没有 node_modules：宿主与主进程只用 Node 内置模块，页面是静态产物，
 * 打包时不需要在暂存目录里再安装任何运行时依赖。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

export const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');
export const STAGE_DIR = path.join(DESKTOP_DIR, '.release', 'stage');

/**
 * 自动更新模块内联：electron-updater 及其依赖用 esbuild 打进 stage/updater.mjs。
 *
 * 不把 node_modules 放进包，是因为 asar 内的 ESM 解析器读不到 node_modules
 * （ERR_MODULE_NOT_FOUND / Cannot find module），任何运行期依赖都会让主进程启动即崩。
 * 打包后 updater.mjs 自包含，只保留 external 的 electron。
 */
function bundleUpdater() {
  const outfile = path.join(STAGE_DIR, 'updater.mjs');
  buildSync({
    entryPoints: [path.join(DESKTOP_DIR, 'updater.mjs')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    external: ['electron'],
    legalComments: 'none',
    banner: {
      js: "import { createRequire as __pdCreateRequire } from 'node:module'; const require = __pdCreateRequire(import.meta.url);",
    },
  });
}

export function stageApp() {
  const rootPkg = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const product = JSON.parse(readFileSync(path.join(ROOT_DIR, 'product.json'), 'utf8'));
  const distDir = path.join(ROOT_DIR, 'dist');
  if (!existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('缺少前端构建产物 dist/index.html：请先执行 npm run build');
  }
  if (!existsSync(path.join(DESKTOP_DIR, 'main.mjs'))) {
    throw new Error('缺少桌面主进程 desktop/main.mjs');
  }

  rmSync(STAGE_DIR, { recursive: true, force: true });
  mkdirSync(STAGE_DIR, { recursive: true });

  copyFileSync(path.join(DESKTOP_DIR, 'main.mjs'), path.join(STAGE_DIR, 'main.mjs'));
  copyFileSync(path.join(DESKTOP_DIR, 'website-browser.mjs'), path.join(STAGE_DIR, 'website-browser.mjs'));
  copyFileSync(path.join(DESKTOP_DIR, 'context-menu.mjs'), path.join(STAGE_DIR, 'context-menu.mjs'));
  copyFileSync(path.join(DESKTOP_DIR, 'keepalive.mjs'), path.join(STAGE_DIR, 'keepalive.mjs'));
  bundleUpdater();
  copyFileSync(path.join(DESKTOP_DIR, 'embedded-preload.cjs'), path.join(STAGE_DIR, 'embedded-preload.cjs'));
  copyFileSync(path.join(DESKTOP_DIR, 'preload.cjs'), path.join(STAGE_DIR, 'preload.cjs'));
  copyFileSync(path.join(DESKTOP_DIR, 'build', 'icon.png'), path.join(STAGE_DIR, 'icon.png'));
  copyFileSync(path.join(ROOT_DIR, 'product.json'), path.join(STAGE_DIR, 'product.json'));
  /* 桌面安装包不带云端首启种子：`server/seed/db.seed.json` 是**线上实例**的初始数据，
     含平台方的账号与项目快照；客户端是每个用户自己的单机应用，首启必须是空库。 */
  cpSync(path.join(ROOT_DIR, 'server'), path.join(STAGE_DIR, 'server'), {
    recursive: true,
    filter: (from) =>
      !from.endsWith('.test.mjs') && from !== path.join(ROOT_DIR, 'server', 'seed'),
  });
  cpSync(distDir, path.join(STAGE_DIR, 'dist'), { recursive: true });

  const pkg = {
    name: 'promptdesk',
    productName: product.name,
    version: rootPkg.version,
    description: `${product.name} ${product.tagline}桌面客户端`,
    homepage: 'https://promptdesk.app',
    author: product.name,
    license: 'UNLICENSED',
    private: true,
    type: 'module',
    main: 'main.mjs',
    /* Linux 下 Electron 用 desktopName 作为 app_id / WM_CLASS，与 .desktop 文件名保持一致 */
    desktopName: 'promptdesk.desktop',
  };
  writeFileSync(path.join(STAGE_DIR, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  return { stageDir: STAGE_DIR, version: rootPkg.version, product };
}
