import { embeddedWebsiteBridge } from '@/lib/desktop';
import { validWebsiteUrl } from '@/lib/websiteMeta';

/**
 * 「在默认浏览器中打开」的统一出口：
 *   · 桌面客户端：走原生桥 shell.openExternal（主进程校验 http/https，支持 dry-run 验收）；
 *   · 浏览器宿主：同步调用 window.open（保持用户手势，避免被弹窗拦截）。
 */
export function openWebsiteInDefaultBrowser(rawUrl: string): Promise<{ opened: boolean }> {
  const url = validWebsiteUrl(rawUrl);
  if (!url) return Promise.resolve({ opened: false });
  const bridge = embeddedWebsiteBridge();
  if (bridge) return bridge.openExternal(url);
  window.open(url, '_blank', 'noopener,noreferrer');
  return Promise.resolve({ opened: true });
}
