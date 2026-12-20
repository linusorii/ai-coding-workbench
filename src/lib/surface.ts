import { desktopBridge } from './desktop';

/**
 * 运行表面（surface）判定 —— 「两个端」的唯一分界。
 *
 * 同一份前端产物会被两种外壳加载：
 *   · 桌面客户端（Electron）：preload 注入 `window.promptdeskDesktop` → `isDesktopClient() === true`，
 *     它是**用户端**，只提供项目 / 网站链接 / 数据 / 设置，不提供平台总后台；
 *   · 浏览器（线上站点）：没有该对象 → `false`，才提供总后台入口与 `/admin` 路由。
 *
 * 后台是平台侧能力（审核共享内容、管理账号），只在服务端存在。桌面客户端不再内置后台，
 * 避免用户在本机看到一个只对单机数据生效的「后台」，与线上后台产生两套认知。
 */
export function isDesktopClient(): boolean {
  return Boolean(desktopBridge());
}

/** 线上站点（浏览器）才有的能力，例如平台总后台 */
export function hasPlatformAdminSurface(): boolean {
  return !isDesktopClient();
}
