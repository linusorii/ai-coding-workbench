import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
// Side-effect import: applies the persisted accent / density / motion prefs to
// <html> before first paint. Settings itself is lazy-loaded now, so this must
// stay eager or stored appearance preferences would only apply after visiting
// the Settings page once.
import '@/components/settings/prefs'
import App from './App.tsx'
import { ThemeProvider } from './hooks/useTheme'
import ErrorBoundary from './components/ErrorBoundary'

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary scope="The app">
    <BrowserRouter>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </BrowserRouter>
  </ErrorBoundary>,
)
