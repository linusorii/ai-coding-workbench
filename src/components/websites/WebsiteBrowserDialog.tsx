import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Globe, Loader2, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { toast } from 'sonner';
import type { WebsiteLink } from '@/cloud/types';
import type { WebsiteBrowserEvent, WebsiteBrowserPhase } from '@/lib/desktop';
import { embeddedWebsiteBridge } from '@/lib/desktop';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { websiteHost, websiteLinkDisplayName, websiteLoginStatusOption } from '@/lib/websiteMeta';
import { openWebsiteInDefaultBrowser } from '@/lib/websiteBrowser';

const PHASE_LABEL: Record<WebsiteBrowserPhase, string> = {
  opening: '正在打开…',
  loading: '加载中…',
  'logging-in': '正在自动登录…',
  'logged-in': '已自动登录',
  'login-required': '检测到登录页，请手动登录',
  'autologin-failed': '自动登录未成功，请手动登录',
  ready: '已加载',
  error: '加载失败',
  closed: '已关闭',
};

function phaseClass(phase: WebsiteBrowserPhase): string {
  if (phase === 'logged-in') return 'v-status-tint-success text-success';
  if (phase === 'login-required') return 'v-status-tint-warning text-warning';
  if (phase === 'autologin-failed' || phase === 'error') return 'v-status-tint-danger text-danger';
  return 'bg-surface-2 text-ink-2';
}

/**
 * 全屏内嵌浏览弹窗（桌面客户端原生能力）。
 *
 * 页面只负责外壳与透明占位区域：网站本身由 Electron WebContentsView 绘制在占位区域上方，
 * 主进程持有持久化会话分区（persist:website-links）并按同源规则自动填充账号密码。
 * 弹窗关闭即移除原生视图；Cookie / localStorage 仍保留在持久化分区里。
 */
export function WebsiteBrowserDialog({
  link,
  onClose,
  onSessionStatus,
}: {
  link: WebsiteLink | null;
  onClose: () => void;
  /** 内嵌浏览观测到的会话状态：成功自动登录 → active；检测到登录页且原为 active → expired */
  onSessionStatus: (link: WebsiteLink, status: 'active' | 'expired') => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<WebsiteBrowserPhase>('opening');
  const [message, setMessage] = useState('');
  const [currentUrl, setCurrentUrl] = useState('');
  const [pageTitle, setPageTitle] = useState('');
  const onSessionStatusRef = useRef(onSessionStatus);
  onSessionStatusRef.current = onSessionStatus;
  const syncedRef = useRef<'active' | 'expired' | null>(null);

  useEffect(() => {
    const bridge = embeddedWebsiteBridge();
    if (!link || !bridge) return;
    const original = link;
    syncedRef.current = null;
    setPhase('opening');
    setMessage('');
    setCurrentUrl(original.url ?? '');
    setPageTitle('');

    const syncBounds = (): void => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      bridge.setBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      });
    };

    const onEvent = (event: WebsiteBrowserEvent): void => {
      if (event.type === 'status' && event.state) {
        setPhase(event.state);
        if (event.message) setMessage(event.message);
        if (event.state === 'logged-in' && syncedRef.current !== 'active') {
          syncedRef.current = 'active';
          onSessionStatusRef.current(original, 'active');
        }
        if (event.state === 'login-required' && original.login_status === 'active' && syncedRef.current !== 'expired') {
          syncedRef.current = 'expired';
          onSessionStatusRef.current(original, 'expired');
        }
      } else if (event.type === 'url' && event.url) {
        setCurrentUrl(event.url);
      } else if (event.type === 'title' && event.title) {
        setPageTitle(event.title);
      }
    };

    const unsubscribe = bridge.onEvent(onEvent);
    const observer = new ResizeObserver(() => syncBounds());
    if (viewportRef.current) observer.observe(viewportRef.current);
    window.addEventListener('resize', syncBounds);

    let cancelled = false;
    void (async () => {
      try {
        syncBounds();
        const result = await bridge.open({
          url: original.url ?? '',
          username: original.username,
          password: original.password,
          title: websiteLinkDisplayName(original),
        });
        if (cancelled) return;
        syncBounds();
        if (!result.opened) {
          setPhase('error');
          setMessage(tr('内嵌浏览器未能打开'));
        }
        requestAnimationFrame(syncBounds);
      } catch (cause) {
        if (cancelled) return;
        setPhase('error');
        setMessage(cause instanceof Error ? cause.message : tr('内嵌浏览器打开失败'));
      }
    })();

    return () => {
      cancelled = true;
      unsubscribe();
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
      void bridge.close().catch(() => undefined);
    };
    // 只在切换到另一条链接时重开视图；链接对象在同一次打开期间保持不变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link?.id]);

  useEffect(() => {
    if (!link) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [link, onClose]);

  if (!link) return null;

  const bridge = embeddedWebsiteBridge();
  if (!bridge) return null;

  const reload = (): void => {
    setPhase('loading');
    setMessage('');
    void bridge.reload().catch((cause: unknown) => {
      setPhase('error');
      setMessage(cause instanceof Error ? cause.message : tr('刷新失败'));
    });
  };

  const openExternal = (): void => {
    void openWebsiteInDefaultBrowser(link.url ?? '').catch(() => {
      toast.error(tr('打开默认浏览器失败'));
    });
  };

  const displayName = websiteLinkDisplayName(link);
  const host = websiteHost(link.url);
  let pathLabel = currentUrl;
  try {
    const parsed = new URL(currentUrl);
    pathLabel = `${parsed.hostname.replace(/^www\./i, '')}${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}`;
  } catch {
    pathLabel = currentUrl;
  }
  const initial = websiteLoginStatusOption(link.login_status).label;

  return createPortal(
    <div data-website-browser="" className="fixed inset-0 z-[100] flex flex-col bg-canvas">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-surface-2 text-ink-2">
            <Globe size={16} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[13.5px] font-medium text-ink-1" title={displayName}>
                {displayName}
              </span>
              <span
                data-website-browser-status={phase}
                className={cn(
                  'inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium leading-none',
                  phaseClass(phase),
                )}
              >
                {phase === 'loading' || phase === 'opening' || phase === 'logging-in' ? (
                  <Loader2 size={10} className="animate-spin" />
                ) : null}
                {tr(PHASE_LABEL[phase])}
              </span>
            </div>
            <div className="truncate font-mono text-[11px] text-ink-3" title={currentUrl}>
              {pathLabel || host || link.url}
            </div>
          </div>
        </div>

        {pageTitle ? (
          <div className="hidden min-w-0 flex-1 truncate px-2 text-center text-[12px] text-ink-3 lg:block" title={pageTitle}>
            {pageTitle}
          </div>
        ) : (
          <div className="flex-1" />
        )}

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-browser-action="external"
            onClick={openExternal}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] text-ink-1 transition-colors hover:bg-hover"
          >
            <ExternalLink size={13} /> <span className="hidden sm:inline">{tr('在默认浏览器中打开')}</span>
          </button>
          <button
            type="button"
            data-browser-action="reload"
            onClick={reload}
            aria-label={tr('刷新')}
            title={tr('刷新')}
            className="grid h-8 w-8 place-items-center rounded-md border border-line-strong bg-surface text-ink-2 transition-colors hover:bg-hover hover:text-ink-1"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            data-browser-action="close"
            onClick={onClose}
            aria-label={tr('关闭内嵌浏览')}
            title={tr('关闭')}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-2.5 text-[12px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
          >
            <X size={14} /> <span className="hidden sm:inline">{tr('关闭')}</span>
          </button>
        </div>
      </header>

      <div ref={viewportRef} data-website-viewport="" className="relative min-h-0 flex-1 bg-surface-2">
        {phase === 'error' ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <TriangleAlert size={22} className="text-danger" />
            <div className="text-[14px] font-medium text-ink-1">{tr('页面加载失败')}</div>
            <p className="max-w-[420px] text-[12.5px] leading-5 text-ink-3" data-browser-error="">
              {message || tr('请检查网络或网址后重试')}
            </p>
            <div className="mt-1 flex gap-2">
              <button
                type="button"
                onClick={reload}
                className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                {tr('重试')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                {tr('关闭')}
              </button>
            </div>
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
            <Loader2 size={20} className="animate-spin text-ink-3" />
            <div className="text-[13px] text-ink-2">{tr('正在内嵌浏览器中打开…')}</div>
            <div className="text-[11.5px] text-ink-3" data-browser-initial-status={initial}>
              {link.username ? tr('已配置账号，页面出现登录表单时将自动填写') : tr('未配置账号密码，需要时请在页面内手动登录')}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
