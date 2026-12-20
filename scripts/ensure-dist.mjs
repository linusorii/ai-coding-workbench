/**
 * 客户端构建守卫：dist/index.html 缺失或比前端源码旧时自动构建。
 *
 * 由 一键启动.bat 调用（也可手动 `node scripts/ensure-dist.mjs`）：
 * 首次启动或改了 src / public / 构建配置 / package.json 后，先 tsc -b 再 vite build；
 * 产物已是最新则直接跳过，不拖慢每次启动。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_INDEX = join(ROOT, 'dist', 'index.html');
const SOURCES = [
  'src',
  'public',
  'index.html',
  'package.json',
  'vite.config.ts',
  'tailwind.config.js',
  'postcss.config.js',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
];

function newestMtime(target) {
  if (!existsSync(target)) return 0;
  const info = statSync(target);
  if (info.isFile()) return info.mtimeMs;
  let newest = 0;
  for (const name of readdirSync(target)) {
    const value = newestMtime(join(target, name));
    if (value > newest) newest = value;
  }
  return newest;
}

const distTime = existsSync(DIST_INDEX) ? statSync(DIST_INDEX).mtimeMs : 0;
const sourceTime = Math.max(...SOURCES.map((item) => newestMtime(join(ROOT, item))));
if (distTime && distTime >= sourceTime) {
  console.log('       front-end build is up to date.');
  process.exit(0);
}

console.log('       building front-end (tsc -b && vite build), first run may take a moment...');
const tsc = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (tsc.status !== 0) {
  console.error('       FAILED: TypeScript type check did not pass.');
  process.exit(tsc.status ?? 1);
}
const vite = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (vite.status !== 0) {
  console.error('       FAILED: vite build did not pass.');
  process.exit(vite.status ?? 1);
}
console.log('       front-end build finished.');
