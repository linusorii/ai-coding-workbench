/**
 * 云端生产启动入口（平台 `startCmd` 单一命令）。
 *
 * 为什么不是 `npm run build && node server/public-server.mjs`：平台启动命令不经过 shell，
 * `&&` 不会被解释成两条命令。这里用 Node 自己串起来，行为确定：
 *   1. 构建产物缺失**或已过期**时先构建；
 *   2. 启动公开形态宿主（`server/public-server.mjs`），监听 $PORT。
 *
 * 「已过期」必须判，不能只看 `dist/index.html` 在不在：
 * 沙箱里的 `dist/` 会跟着实例一起保留，重新发布只换了源码 —— 只判存在就会继续跑上一版前端
 * （实测踩过：服务端版本号已是新的，页面还是旧版）。判据是最新源码 mtime 是否晚于产物。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distIndex = path.join(root, 'dist', 'index.html');
const distLanding = path.join(root, 'dist', 'landing.html');
const landingSource = path.join(root, 'landing.html');

/** 参与构建的入口与配置（改动即需重建） */
const BUILD_INPUTS = ['package.json', 'index.html', 'landing.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js'];
/** 参与构建的目录（递归取 mtime） */
const BUILD_DIRS = ['src', 'public'];

function latestMtime(target) {
  let newest = 0;
  if (!existsSync(target)) return newest;
  const stat = statSync(target);
  if (stat.isFile()) return stat.mtimeMs;
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    newest = Math.max(newest, latestMtime(path.join(target, entry.name)));
  }
  return newest;
}

function buildReason() {
  if (!existsSync(distIndex)) return '缺少 dist/index.html';
  /* 官网入口是独立页面：产物里没有它，线上 `/` 就会退回工作台 SPA */
  if (existsSync(landingSource) && !existsSync(distLanding)) return '缺少 dist/landing.html';
  const builtAt = statSync(distIndex).mtimeMs;
  let newest = 0;
  let newestFile = '';
  for (const rel of BUILD_INPUTS) {
    const file = path.join(root, rel);
    const mtime = latestMtime(file);
    if (mtime > newest) {
      newest = mtime;
      newestFile = rel;
    }
  }
  for (const dir of BUILD_DIRS) {
    const mtime = latestMtime(path.join(root, dir));
    if (mtime > newest) {
      newest = mtime;
      newestFile = dir;
    }
  }
  if (newest > builtAt) return `${newestFile} 比产物新`;
  return '';
}

const reason = buildReason();
if (reason) {
  console.log(`[promptdesk] 需要构建前端（${reason}）…`);
  const build = spawnSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (build.status !== 0) {
    console.error('[promptdesk] 前端构建失败，终止启动');
    process.exit(build.status ?? 1);
  }
  if (!existsSync(distIndex)) {
    console.error('[promptdesk] 构建结束但 dist/index.html 仍不存在，终止启动');
    process.exit(1);
  }
} else {
  console.log('[promptdesk] 构建产物已是最新，跳过构建');
}

await import('../server/public-server.mjs');
