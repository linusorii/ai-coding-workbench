/**
 * 原图预览弹窗的「全局活跃状态」。
 *
 * 预览弹窗是最上层：打开期间以及刚被遮罩 pointerdown 关闭的瞬间，
 * 下层的自建弹窗（记事本）不能把自己的 document mousedown 误判成"点了外部"。
 * 纯模块级状态，不触发 React 渲染。
 */
let activeCount = 0;
let lastClosedAt = 0;

export function markAttachmentPreviewOpened(): void {
  activeCount += 1;
}

export function markAttachmentPreviewClosed(): void {
  activeCount = Math.max(0, activeCount - 1);
  lastClosedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function isAttachmentPreviewActive(): boolean {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return activeCount > 0 || now - lastClosedAt < 300;
}
