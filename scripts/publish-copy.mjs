/**
 * 把项目复制成一个「独立发布副本」。
 *
 * 存在理由：本目录已被平台绑定到另一个账号的应用（`SITES_ACCOUNT_MISMATCH`），
 * 而用户在另一个账号下新建了应用要求上线。发布副本必须是**未被绑定过的目录**，
 * 所以只复制运行所需内容，绝不复制依赖、构建产物、本地数据与会话记忆：
 *   · 依赖与产物（node_modules / dist / release / desktop/.release）在平台侧重新生成；
 *   · `data/` 是用户本机数据，线上由 `server/seed/db.seed.json` 提供初始数据；
 *   · `docs/` 体积大且不参与运行；
 *   · `.workbuddy/`、`.bolt/`、旧 `.wbapp_*.genie` 属于本机会话与旧应用标记，带过去只会污染新目录。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const source = 'D:/my_projects/ashboard01';
const target = process.argv[2] ?? 'D:/my_projects/ai-coding-workbench-online';

const files = [
  'package.json',
  'package-lock.json',
  'index.html',
  'landing.html',
  'vite.config.ts',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'tailwind.config.js',
  'postcss.config.js',
  'components.json',
  'product.json',
  'eslint.config.js',
  '.gitignore',
  'README.md',
  '一键启动.bat',
];
const dirs = ['src', 'server', 'scripts', 'public'];
/** desktop 只带源码与打包脚本，不带 .release 与 node_modules */
const desktopSkip = new Set(['node_modules', '.release']);

mkdirSync(target, { recursive: true });

for (const name of files) {
  const from = path.join(source, name);
  if (!existsSync(from)) {
    console.log(`[skip] 缺失 ${name}`);
    continue;
  }
  cpSync(from, path.join(target, name));
}
for (const name of dirs) {
  cpSync(path.join(source, name), path.join(target, name), { recursive: true });
}

const desktopFrom = path.join(source, 'desktop');
const desktopTo = path.join(target, 'desktop');
mkdirSync(desktopTo, { recursive: true });
for (const entry of readdirSync(desktopFrom)) {
  if (desktopSkip.has(entry)) continue;
  const from = path.join(desktopFrom, entry);
  if (!statSync(from).isFile()) continue;
  cpSync(from, path.join(desktopTo, entry));
}
for (const name of ['scripts', 'build']) {
  const from = path.join(desktopFrom, name);
  if (existsSync(from)) cpSync(from, path.join(desktopTo, name), { recursive: true });
}

const count = (dir) => {
  let total = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      const full = path.join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else total += 1;
    }
  };
  walk(dir);
  return total;
};

console.log(`[publish-copy] ${target}：文件 ${count(target)} 个`);
console.log(`[publish-copy] 关键入口：`, {
  server: existsSync(path.join(target, 'server', 'public-server.mjs')),
  production: existsSync(path.join(target, 'scripts', 'production.mjs')),
  seed: existsSync(path.join(target, 'server', 'seed', 'db.seed.json')),
  nodeModules: existsSync(path.join(target, 'node_modules')),
  data: existsSync(path.join(target, 'data')),
  genie: readdirSync(target).filter((name) => name.endsWith('.genie')),
});
