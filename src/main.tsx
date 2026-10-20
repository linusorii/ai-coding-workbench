import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import './index.css'
// Side-effect import: applies the persisted accent / density / motion prefs to
// <html> before first paint. Settings itself is lazy-loaded now, so this must
// stay eager or stored appearance preferences would only apply after visiting
// the Settings page once.
import '@/components/settings/prefs'
import App from './App.tsx'
import { ThemeProvider } from './hooks/useTheme'
import ErrorBoundary from './components/ErrorBoundary'
import { queryClient } from './lib/queryClient'

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary scope="The app">
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </ErrorBoundary>,
)
