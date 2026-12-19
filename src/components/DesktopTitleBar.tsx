import { useEffect } from 'react';
import { desktopBridge } from '@/lib/desktop';
import { useTheme } from '@/hooks/useTheme';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';

/**
 * 桌面客户端的自绘窗口顶栏（仅 Electron 渲染）。
 *
 * 原生标题栏已被隐藏（Windows/Linux `titleBarStyle: hidden` + `titleBarOverlay`，
 * macOS `hiddenInset`）；这里是拖拽区域，只显示产品名，右侧给系统窗口按钮留位。
 * 高度直接取主进程 `titleBarHeight`（与 titleBarOverlay 同源），不在组件里写死像素。
 * 浏览器模式返回 null，不会出现假的最小化/最大化/关闭按钮。
 */
export default function DesktopTitleBar() {
  const desktop = desktopBridge();
  const { resolvedTheme } = useTheme();
  const { t } = useI18n();

  /* 主题令牌在页面里，系统窗口按钮在窗口层：切换时把当前明暗同步给主进程 */
  useEffect(() => {
    desktop?.setTheme(resolvedTheme);
  }, [desktop, resolvedTheme]);

  if (!desktop) return null;
  const mac = desktop.platform === 'darwin';

  return (
    <div
      data-app-titlebar
      style={{ height: desktop.titleBarHeight }}
      className={cn(
        'app-drag-region themed flex shrink-0 select-none items-center bg-canvas px-3',
        mac ? 'pl-[72px]' : 'pr-[138px]',
      )}
    >
      <div className="flex min-w-0 items-center">
        <span data-app-titlebar-product className="truncate text-[12.5px] font-medium text-ink-2">
          {t.product.name}
        </span>
      </div>
    </div>
  );
}
