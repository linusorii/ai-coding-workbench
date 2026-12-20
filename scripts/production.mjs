/**
 * 云端生产启动入口（平台 `startCmd` 单一命令）。
 *
 * 为什么不是 `npm run build && node server/public-server.mjs`：平台启动命令不经过 shell，
 * `&&` 不会被解释成两条命令。这里用 Node 自己串起来，行为确定：
 *   1. `dist/index.html` 缺失时先构建（已构建则跳过，避免容器重启重复构建）；
 *   2. 启动公开形态宿主（`server/public-server.mjs`），监听 $PORT。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distIndex = path.join(root, 'dist', 'index.html');

if (!existsSync(distIndex)) {
  console.log('[promptdesk] 未发现构建产物，开始构建前端…');
  const build = spawnSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (build.status !== 0) {
    console.error('[promptdesk] 前端构建失败，终止启动');
    process.exit(build.status ?? 1);
  }
}

await import('../server/public-server.mjs');
