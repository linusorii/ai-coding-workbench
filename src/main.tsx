import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import './index.css'
// Side-effect import: applies persisted density / motion / live-indicator prefs
// to <html> before first paint. Settings itself is lazy-loaded now, so this must
// stay eager or stored appearance preferences would only apply after visiting
// the Settings page once. (Color tokens live in index.css only.)
import '@/components/settings/prefs'
// Side-effect import: applies persisted language before first paint (default zh-CN).
import '@/lib/i18n'
import { installDialogOrigin } from '@/lib/dialogOrigin'
import App from './App.tsx'
import { ThemeProvider } from './hooks/useTheme'
import { AuthProvider } from '@/cloud/auth'
import ErrorBoundary from './components/ErrorBoundary'
import { queryClient } from './lib/queryClient'

/**
 * 懒加载分块的预加载失败（发版后旧页面去取已经不存在的 chunk，或沙箱冷启动时那一下超时）
 * 会被 Vite 抛成 `vite:preloadError`，默认后果是页面直接白屏/报错。
 * 这里自动重载一次拿到最新产物；30 秒内只重载一次，避免产物真的缺失时来回刷。
 */
const PRELOAD_RELOAD_KEY = 'pd:preload-reloaded-at';
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const last = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY) ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now()));
  window.location.reload();
});

// 弹窗弹出原点：全局只监听一次，所有弹窗动效共用
installDialogOrigin()

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary scope="The app">
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ThemeProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ThemeProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </ErrorBoundary>,
)
