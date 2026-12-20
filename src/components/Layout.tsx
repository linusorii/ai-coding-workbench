import { Suspense, useCallback, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { motion } from 'framer-motion';
import { Toaster } from 'sonner';
import Navbar from '@/components/Navbar';
import Topbar from '@/components/Topbar';
import DesktopTitleBar from '@/components/DesktopTitleBar';
import ErrorBoundary from '@/components/ErrorBoundary';
import LoginGate from '@/components/auth/LoginGate';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';
import RouteFallback from '@/components/RouteFallback';
import { LiveProvider } from '@/hooks/useLiveMetrics';
import { useTheme } from '@/hooks/useTheme';
import { desktopBridge } from '@/lib/desktop';
import { setSharedIdentity } from '@/lib/sharedCloud';
import { cn } from '@/lib/utils';

/**
 * 应用外壳：可选的桌面自绘顶栏 + 左右两张卡片。
 *
 *   · 桌面客户端（Electron）顶部为 36px 自绘标题栏，系统窗口按钮按主题着色叠加在右侧；
 *   · 左侧导航卡片（185 / 48 图标轨道，<768px 为 185 抽屉）；
 *   · 右侧内容卡片：顶栏固定 + 主区内部滚动（页面不再整页滚动）；
 *   · 展开/收起按钮只保留一个，放在内容区顶栏最左侧（见 Topbar）。
 *
 * Nested-route pattern — renders <Outlet/>, App.tsx must nest routes under
 * <Route element={<Layout/>}>.
 */

const COLLAPSE_KEY = 'vantage-sidebar-collapsed';

export default function Layout() {
  const location = useLocation();
  const { resolvedTheme } = useTheme();
  const { session, profile } = useAuth();
  const hasTitleBar = Boolean(desktopBridge());
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const stored = localStorage.getItem(COLLAPSE_KEY);
      if (stored !== null) return stored === '1';
    } catch { /* ignore */ }
    return false;
  });
  // Drawer open state is bound to the history entry that opened it, so any
  // navigation (link, palette, back button) closes it without a setState effect.
  const [drawerEntryKey, setDrawerEntryKey] = useState<string | null>(null);
  const mobileOpen = drawerEntryKey !== null && drawerEntryKey === location.key;
  const closeDrawer = useCallback(() => setDrawerEntryKey(null), []);

  /**
   * 共享池身份：登录态就绪即注入本地账号身份，云端会自动建/复用一个设备影子账号，
   * 用户无需再单独登录云端（登录只用于同步共享数据）。
   */
  useEffect(() => {
    setSharedIdentity(
      session
        ? {
            accountId: session.user.id,
            name: profile?.display_name ?? null,
            email: profile?.email ?? null,
          }
        : null,
    );
  }, [session, profile]);

  const persistCollapse = useCallback((v: boolean) => {
    setCollapsed(v);
    try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* ignore */ }
  }, []);

  // Auto-collapse to icon rail on 768–1279px; restore preference above 1280px
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px) and (max-width: 1279px)');
    const apply = () => {
      if (mq.matches) setCollapsed(true);
      else {
        try {
          const stored = localStorage.getItem(COLLAPSE_KEY);
          setCollapsed(stored === '1');
        } catch { /* ignore */ }
      }
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  return (
    <LiveProvider>
      <div data-app-shell className="flex h-[100dvh] flex-col overflow-hidden bg-canvas">
        <DesktopTitleBar />
        <div
          className={cn(
            'flex min-h-0 flex-1 gap-3 px-3 pb-3',
            !hasTitleBar && 'pt-3',
          )}
        >
          <Navbar collapsed={collapsed} mobileOpen={mobileOpen} onMobileClose={closeDrawer} />

          <div
            data-app-content
            className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card"
          >
            <Topbar
              collapsed={collapsed}
              onToggleCollapse={() => persistCollapse(!collapsed)}
              onMenu={() => setDrawerEntryKey(location.key)}
            />

            <motion.main
              data-app-main
              key={location.pathname}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="min-h-0 w-full flex-1 overflow-y-auto px-4 py-5 lg:px-6"
            >
              {/* Route-level boundary, keyed by path so navigating away clears a crash
                  without reloading the shell. Inner Suspense keeps the chrome mounted
                  while a lazily-imported page chunk arrives. */}
              <ErrorBoundary key={location.pathname} scope="This page">
                <Suspense fallback={<RouteFallback />}>
                  <Outlet />
                </Suspense>
              </ErrorBoundary>
            </motion.main>
          </div>
        </div>

        {LOCAL_MODE && !session ? <LoginGate /> : null}

        <Toaster
          theme={resolvedTheme}
          position="top-center"
          expand
          toastOptions={{
            style: {
              background: 'var(--surface)',
              color: 'var(--text-1)',
              border: '1px solid var(--border)',
              boxShadow: 'var(--shadow-pop)',
            },
          }}
        />
      </div>
    </LiveProvider>
  );
}
