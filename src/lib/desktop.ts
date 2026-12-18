/**
 * 桌面客户端窗口桥（由 Electron preload 注入，见 desktop/preload.cjs）。
 *
 * 只暴露窗口层需要的最小能力：平台、主题同步、窗口信息。
 * 业务能力仍走 `window.promptdeskNative`（/host/invoke），两者互不替代。
 */
export type DesktopTheme = 'light' | 'dark';

export interface DesktopWindowInfo {
  titleBarStyle: 'hidden' | 'hiddenInset' | 'default';
  overlay: { color: string; symbolColor: string; height: number } | null;
  maximized: boolean;
  platform: string;
}

export interface DesktopBridge {
  platform: string;
  setTheme: (theme: DesktopTheme) => void;
  /** 只同步窗口按钮的符号色；底色恒为透明，跟随页面背景 */
  setOverlay?: (colors: { color?: string; symbolColor: string }) => void;
  info: () => Promise<DesktopWindowInfo>;
}

declare global {
  interface Window {
    promptdeskDesktop?: DesktopBridge;
  }
}

export function desktopBridge(): DesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.promptdeskDesktop;
}
