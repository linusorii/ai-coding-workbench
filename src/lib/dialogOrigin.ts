/**
 * 弹窗弹出原点（全站唯一真源）。
 *
 * 所有弹窗都从用户触发它的位置（点击 / 双击）展开，而不是从视口中心或右下角缩放：
 *   · 监听 `pointerdown`（捕获阶段）拿到触发点，换算成相对视口中心的偏移；
 *   · 写入 `:root` 的 `--pd-origin-dx` / `--pd-origin-dy`；
 *   · 弹窗形态的 CSS（index.css 里的 `v-dialog-motion*` 关键帧）直接消费这两个变量。
 *
 * 键盘触发（Enter / F2 / 空格）没有指针坐标，改用当前焦点元素的中心。
 * 这样组件层不需要各自传递坐标，任何新弹窗只要套上公共动效类就自动具备该行为。
 */
const ORIGIN_DX = '--pd-origin-dx';
const ORIGIN_DY = '--pd-origin-dy';
const ACTIVATION_KEYS = new Set(['Enter', ' ', 'Spacebar', 'F2']);

let installed = false;

function setOrigin(x: number, y: number): void {
  const root = document.documentElement;
  root.style.setProperty(ORIGIN_DX, `${Math.round(x - window.innerWidth / 2)}px`);
  root.style.setProperty(ORIGIN_DY, `${Math.round(y - window.innerHeight / 2)}px`);
}

function focusedCenter(): { x: number; y: number } | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  const rect = active.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** 在应用挂载前调用一次（幂等） */
export function installDialogOrigin(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (!event.isPrimary) return;
      setOrigin(event.clientX, event.clientY);
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (!ACTIVATION_KEYS.has(event.key)) return;
      const center = focusedCenter();
      if (center) setOrigin(center.x, center.y);
    },
    true,
  );
}

/** 供验收脚本读取当前原点（相对视口中心的像素偏移） */
export function readDialogOrigin(): { dx: number; dy: number } {
  const style = getComputedStyle(document.documentElement);
  return {
    dx: parseFloat(style.getPropertyValue(ORIGIN_DX)) || 0,
    dy: parseFloat(style.getPropertyValue(ORIGIN_DY)) || 0,
  };
}
