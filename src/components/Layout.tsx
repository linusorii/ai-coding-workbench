import { Suspense, useCallback, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { motion } from 'framer-motion';
import { Toaster } from 'sonner';
import Navbar from '@/components/Navbar';
import Topbar from '@/components/Topbar';
import ErrorBoundary from '@/components/ErrorBoundary';
import RouteFallback from '@/components/RouteFallback';
import { LiveProvider } from '@/hooks/useLiveMetrics';
import { useTheme } from '@/hooks/useTheme';

/**
 * 应用外壳：左右两张卡片。
 *
 *   · 左侧导航卡片（264 / 68 图标轨道，<768px 为抽屉）；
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
      <div data-app-shell className="flex h-[100dvh] gap-3 overflow-hidden bg-canvas p-3">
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
