import { lazy, Suspense } from 'react'
import { Routes, Route } from 'react-router'
import Layout from '@/components/Layout'
import RouteFallback from '@/components/RouteFallback'

/**
 * Route table. Every page is code-split so the first paint only ships the
 * shell + Overview (recharts is the bulk of the payload and only Analytics and
 * Overview charts need it). `Layout` renders its own <Suspense> around the
 * <Outlet/>, so the sidebar/topbar stay mounted while a chunk loads.
 */
const Overview = lazy(() => import('@/pages/Overview'))
const Analytics = lazy(() => import('@/pages/Analytics'))
const Reports = lazy(() => import('@/pages/Reports'))
const Customers = lazy(() => import('@/pages/Customers'))
const Settings = lazy(() => import('@/pages/Settings'))
const Login = lazy(() => import('@/pages/Login'))
const NotFound = lazy(() => import('@/pages/NotFound'))

export default function App() {
  return (
    <Routes>
      {/* Login renders outside the shell — no Layout, own Suspense. */}
      <Route
        path="/login"
        element={
          <Suspense fallback={<RouteFallback />}>
            <Login />
          </Suspense>
        }
      />
      <Route element={<Layout />}>
        <Route index element={<Overview />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="reports" element={<Reports />} />
        <Route path="customers" element={<Customers />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
