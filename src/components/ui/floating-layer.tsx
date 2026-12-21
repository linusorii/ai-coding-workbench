import { createPortal } from 'react-dom';
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { LayerScope, useLayerZIndex } from '@/lib/layerDepth';

/**
 * 业务自建浮层的**唯一外壳**（Portal + 遮罩 + 层级 + 子层深度）。
 *
 * 为什么需要它：Radix 封装的 Dialog / Popover 已经接入 `layerDepth`，但业务里
 * 还有一批「自己 createPortal + 自己写遮罩」的弹窗（单元格编辑器、详情、信息卡、
 * 记事本重命名…）。它们过去各自手写 `z-[60] / z-[80] / z-[90]`，而浮层基准早已是
 * 160，于是只要这类弹窗出现在任何浮层内部就必然被压住（「双击单元格改名，点放大后
 * 被全局网站链接弹窗遮住」就是这么来的）。
 *
 * 结构上的做法：层级不再由调用方给，而是由**它在 React 树里的嵌套位置**决定——
 * 外壳自己取 `useLayerZIndex()`，再把 depth+1 传给子树。调用方一个 z 都不用写，
 * 新加的弹窗也就不会重犯这个错误。
 *
 * 层级关系：遮罩与面板同属外壳创建的层叠上下文（面板是遮罩的子节点），
 * 面板永远在自己的遮罩之上；从面板内部再打开的浮层会拿到 +10 的层级。
 */
export interface FloatingLayerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'role' | 'className' | 'style'> {
  children: ReactNode;
  /** 面板布局：center = 视口居中；inset = 用 panelStyle.inset 铺满留白 */
  layout?: 'center' | 'inset';
  /** 面板根元素类名（默认已含圆角 / 边框 / 表面色 / 阴影 / 溢出裁剪） */
  panelClassName?: string;
  /** 面板内联样式：inset 布局传 `{ inset: 44 }`，居中布局传宽度/高度 */
  panelStyle?: CSSProperties;
  /** 遮罩类名；传 null 表示不要遮罩（如全屏内嵌浏览器） */
  overlayClassName?: string | null;
  role?: 'dialog' | 'alertdialog';
  /** 无障碍名称，必填：浮层必须能被读屏识别 */
  ariaLabel: string;
  ariaModal?: boolean;
  /** 点击遮罩空白处回调；不传则遮罩不响应点击 */
  onOverlayClick?: () => void;
}

export function FloatingLayer({
  children,
  layout = 'center',
  panelClassName,
  panelStyle,
  overlayClassName,
  role = 'dialog',
  ariaLabel,
  ariaModal = true,
  onOverlayClick,
  ...panelProps
}: FloatingLayerProps) {
  const z = useLayerZIndex();

  return createPortal(
    <div
      className={cn('fixed inset-0', overlayClassName ?? 'bg-black/30')}
      style={{ zIndex: z }}
      role="presentation"
      onClick={
        onOverlayClick
          ? (event) => {
              if (event.target === event.currentTarget) onOverlayClick();
            }
          : undefined
      }
    >
      <div
        {...panelProps}
        role={role}
        aria-modal={ariaModal}
        aria-label={ariaLabel}
        className={cn(
          'fixed flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop',
          layout === 'center' && 'top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2',
          panelClassName,
        )}
        style={panelStyle}
      >
        <LayerScope>{children}</LayerScope>
      </div>
    </div>,
    document.body,
  );
}
