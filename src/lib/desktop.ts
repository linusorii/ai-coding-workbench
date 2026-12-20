/**
 * 桌面客户端窗口桥（由 Electron preload 注入，见 desktop/preload.cjs）。
 *
 * 只暴露窗口层需要的最小能力：平台、主题同步、窗口信息。
 * 业务能力仍走 `window.promptdeskNative`（/host/invoke），两者互不替代。
 */
export type DesktopTheme = 'light' | 'dark';

/** 内嵌浏览器状态事件（主进程 → 页面） */
export type WebsiteBrowserPhase =
  | 'opening'
  | 'loading'
  | 'logging-in'
  | 'logged-in'
  | 'login-required'
  | 'autologin-failed'
  | 'ready'
  | 'error'
  | 'closed';

export interface WebsiteOpenInput {
  url: string;
  username?: string | null;
  password?: string | null;
  title?: string | null;
}

export interface WebsiteBrowserEvent {
  type: 'status' | 'url' | 'title';
  state?: WebsiteBrowserPhase;
  message?: string;
  url?: string;
  title?: string;
}

/** 桌面客户端原生内嵌浏览器能力（Electron WebContentsView + 持久化会话分区） */
export interface DesktopWebsiteBridge {
  open(input: WebsiteOpenInput): Promise<{ opened: boolean }>;
  close(): Promise<{ closed: boolean }>;
  reload(): Promise<{ ok: boolean }>;
  /** 把原生视图对齐到页面里的占位区域（CSS px，相对内容区左上角） */
  setBounds(rect: { x: number; y: number; width: number; height: number }): void;
  onEvent(listener: (event: WebsiteBrowserEvent) => void): () => void;
  openExternal(url: string): Promise<{ opened: boolean; dryRun?: boolean; url?: string }>;
}

/** 站点保活间隔自动探测结果：detected=false 时由调用方回落到全局默认 */
export interface KeepaliveProbeResult {
  detected: boolean;
  intervalMinutes: number | null;
  reason?: string;
}

export interface KeepaliveRunItem {
  id: number;
  result: 'ok' | 'login_required' | 'unreachable' | 'error';
  rewritten: number;
  finalUrl?: string;
}

export interface KeepaliveRunResult {
  at: string;
  skipped?: string;
  checked: number;
  results: KeepaliveRunItem[];
}

/** 网站链接登录态保活（主进程定时器；数据读写走同进程 local-api） */
export interface DesktopKeepaliveBridge {
  probe(url: string): Promise<KeepaliveProbeResult>;
  state(): Promise<{ running: boolean; lastRun: KeepaliveRunResult | null }>;
  run(): Promise<KeepaliveRunResult | null>;
}

export type UpdateStatus = 'idle' | 'checking' | 'downloading' | 'downloaded' | 'none' | 'error';

/** 自动更新状态（主进程 updater.mjs 是唯一真源，页面只读） */
export interface DesktopUpdateState {
  status: UpdateStatus;
  version: string;
  percent: number;
  message: string;
  currentVersion: string;
  checkedAt: number | null;
}

/** 自动更新通道：检查会顺带下载；install 只在 downloaded 状态可用（静默安装并重启） */
export interface DesktopUpdateBridge {
  check(): Promise<DesktopUpdateState>;
  install(): Promise<{ ok: boolean; dryRun?: boolean; version?: string }>;
  state(): Promise<DesktopUpdateState>;
  onEvent(listener: (state: DesktopUpdateState) => void): () => void;
}

export interface DesktopWindowInfo {
  titleBarStyle: 'hidden' | 'hiddenInset' | 'default';
  /** 窗口 chrome 的标题栏高度，与主进程 titleBarOverlay 高度同源 */
  titleBarHeight: number;
  overlay: { color: string; symbolColor: string; height: number } | null;
  maximized: boolean;
  platform: string;
}

/** 富文本剪贴板原子写入（主进程 ClipboardItem + clipboard.write；不受渲染端焦点影响） */
export interface DesktopClipboardBridge {
  writeRich(payload: { text: string; html: string; png: Uint8Array | null }): Promise<{ ok: boolean; error?: string }>;
}

export interface DesktopBridge {
  platform: string;
  /**
   * 标题栏高度（CSS px）：由主进程 `TITLEBAR_HEIGHT` 经 preload 注入，
   * 自绘顶栏与全屏内嵌浏览顶栏都按它渲染，不在前端重复定义像素值。
   */
  titleBarHeight: number;
  setTheme: (theme: DesktopTheme) => void;
  /** 只同步窗口按钮的符号色；底色恒为透明，跟随页面背景 */
  setOverlay?: (colors: { color?: string; symbolColor: string }) => void;
  info: () => Promise<DesktopWindowInfo>;
  clipboard?: DesktopClipboardBridge;
  website?: DesktopWebsiteBridge;
  update?: DesktopUpdateBridge;
  keepalive?: DesktopKeepaliveBridge;
}

declare global {
  interface Window {
    promptdeskDesktop?: DesktopBridge;
  }
}

export function desktopBridge(): DesktopBridge | undefined {
  return typeof window === 'undefined' ? undefined : window.promptdeskDesktop;
}

/** 当前环境是否具备桌面原生内嵌浏览器（浏览器宿主受同源策略限制，不提供假内嵌） */
export function embeddedWebsiteBridge(): DesktopWebsiteBridge | undefined {
  return desktopBridge()?.website;
}

/** 自动更新只在桌面客户端可用；浏览器宿主返回 undefined，界面据此隐藏入口 */
export function desktopUpdater(): DesktopUpdateBridge | undefined {
  return desktopBridge()?.update;
}

/** 站点登录态保活只在桌面客户端可用；浏览器宿主没有持久分区与定时器 */
export function desktopKeepalive(): DesktopKeepaliveBridge | undefined {
  return desktopBridge()?.keepalive;
}
