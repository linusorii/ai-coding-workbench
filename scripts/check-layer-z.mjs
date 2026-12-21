/**
 * 浮层层级静态守门。
 *
 * 规则：`src/**` 里除 `layerDepth.ts` 之外，**不允许出现写死的层级值**——
 * 既包括 Tailwind 的 `z-[80]`，也包括内联的 `zIndex: 90`。
 *
 * 为什么必须拦：层级唯一真源是 `layerDepth.ts`（`160 + 深度×10`）。任何写死值都
 * 只在「页面级」这一种摆放下成立；一旦该浮层出现在别的浮层内部（从弹窗里再开弹窗），
 * 写死值必然低于容器，表现就是「子层被容器遮住」——2026-12-21 的单元格改名弹窗
 * 被全局网站链接弹窗遮挡就是这么来的（`z-[90]` vs 容器 160）。
 *
 * 允许的写法：
 *   · `useLayerZIndex()` / `LAYER_BASE_Z + …`：从真源推导
 *   · `FloatingLayer`：外壳自带层级
 *   · 组件内部的**同层装饰**（如 Radix viewport 的小箭头）：在 IGNORES 里逐条登记理由
 *
 * 用法：node scripts/check-layer-z.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');

/** 定义处：层级真源本身当然要写常量 */
const SELF = join('src', 'lib', 'layerDepth.ts');

/**
 * 平台总后台是**独立的 UI 原语集**（自成 54 遮罩 / 55 面板 / 60 toast 三级，
 * 不参与主应用浮层嵌套），不接入 layerDepth，故整目录豁免。
 */
const SKIP_DIRS = [join('src', 'platform-admin')];

/**
 * 逐条豁免：组件内部的同层装饰（不参与跨浮层比较），必须写明理由。
 * 键为相对仓库根的路径，值为允许出现的字面量集合。
 */
const IGNORES = new Map([
  /* Radix NavigationMenu viewport 底部的小箭头，只在该组件内部叠在视口之上 */
  [join('src', 'components', 'ui', 'navigation-menu.tsx'), new Set(['z-[1]'])],
]);

const PATTERN = /\bz-\[(\d+)\]|\bzIndex:\s*(\d+)\b/g;

/**
 * 把注释替换成等长空白（保留换行以便报行号）。
 * 注释里出现的层级值只是说明文字，不是代码，不应被当成违规。
 */
const blankComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (matched) => matched.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, (matched) => matched.replace(/[^\n]/g, ' '));

const walk = (dir) => {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (SKIP_DIRS.some((skip) => full.startsWith(join(ROOT, skip)))) continue;
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
};

const violations = [];
for (const file of walk(SRC)) {
  const rel = relative(ROOT, file);
  if (rel.split(sep).join(sep) === SELF) continue;
  const allowed = IGNORES.get(rel);
  const lines = blankComments(readFileSync(file, 'utf8')).split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!/z-\[\d+\]|zIndex:\s*\d+/.test(line)) return;
    for (const match of line.matchAll(PATTERN)) {
      const hit = match[0];
      if (allowed?.has(hit)) continue;
      violations.push({ file: rel, line: index + 1, code: hit, source: line.trim() });
    }
  });
}

if (violations.length === 0) {
  console.log('层级守门：通过（未发现写死的 z 值）');
  process.exit(0);
}

console.error(`层级守门：发现 ${violations.length} 处写死的 z 值。`);
console.error('层级唯一真源是 src/lib/layerDepth.ts：请改用 useLayerZIndex() / LayerScope / FloatingLayer。\n');
for (const item of violations) {
  console.error(`  ${item.file}:${item.line}  ${item.code}`);
  console.error(`    ${item.source}`);
}
process.exit(1);
