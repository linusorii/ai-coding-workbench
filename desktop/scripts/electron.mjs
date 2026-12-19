/**
 * 桌面端构建的 Electron 可执行文件定位与兜底安装。
 *
 * Electron 45 的 npm 包不再在 `npm install` 时自动下载二进制：需要执行
 * `node node_modules/electron/install.js`（或 `npx install-electron`）。
 * 这里在首次运行 / 打包前检查一次，缺失时自动补下（网络受限时可先设置
 * `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DESKTOP_DIR } from './stage.mjs';

export function ensureElectron() {
  const electronDir = path.join(DESKTOP_DIR, 'node_modules', 'electron');
  if (!existsSync(path.join(electronDir, 'install.js'))) {
    throw new Error('缺少桌面依赖：请先在 desktop 目录执行 npm install（或设置 ELECTRON_MIRROR 后重试）');
  }
  const readPath = () => {
    try {
      const marker = path.join(electronDir, 'path.txt');
      if (!existsSync(marker)) return null;
      const exe = path.join(electronDir, 'dist', readFileSync(marker, 'utf8').trim());
      return existsSync(exe) ? exe : null;
    } catch {
      return null;
    }
  };
  let exe = readPath();
  if (!exe) {
    console.log('[desktop] Electron 二进制尚未下载，正在执行 electron/install.js …');
    const result = spawnSync(process.execPath, [path.join(electronDir, 'install.js')], {
      stdio: 'inherit',
      env: process.env,
    });
    if (result.status !== 0) {
      throw new Error(
        'Electron 二进制下载失败：请检查网络，或设置 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ 后重试',
      );
    }
    exe = readPath();
    if (!exe) throw new Error('Electron 二进制仍未就绪：请删除 desktop/node_modules/electron 后重新安装');
  }
  return exe;
}

export function electronVersion() {
  const require = createRequire(import.meta.url);
  return require('electron/package.json').version;
}
