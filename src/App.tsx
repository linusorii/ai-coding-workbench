import { lazy, Suspense, type ComponentType } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import Layout from '@/components/Layout'
import RouteFallback from '@/components/RouteFallback'
import { RequireAdmin, RequireAuth } from '@/components/auth/guards'
import { LOCAL_MODE } from '@/local-mode';

/**
 * 懒加载页面，并对「分块加载失败」做一次自愈。
 *
 * 两种真实场景都会命中：发版后旧 index 仍引用已删除的 chunk（404）；
 * 开发态 Vite 重新预构建依赖时，正在飞的动态 import 会失败。
 * 处理方式只允许**整页重载一次**（sessionStorage 记账，避免循环），
 * 失败第二次仍照实抛出，交给 ErrorBoundary 展示 —— 不静默吞错。
 */
const RELOAD_KEY = 'promptdesk-chunk-reload'

function page<T extends ComponentType>(factory: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const loaded = await factory()
      try {
        sessionStorage.removeItem(RELOAD_KEY)
      } catch {
        /* 隐私模式忽略 */
      }
      return loaded
    } catch (error) {
      let attempts = 0
      try {
        attempts = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0)
      } catch {
        /* 忽略 */
      }
      if (attempts < 1) {
        try {
          sessionStorage.setItem(RELOAD_KEY, String(attempts + 1))
        } catch {
          /* 忽略 */
        }
        window.location.reload()
        return new Promise<never>(() => undefined)
      }
      throw error
    }
  })
}

/**
 * 路由表。
 *
 * 三块彼此独立：
 *   · /login /register —— 认证页，不套应用外壳；
 *   · 工作区（RequireAuth + Layout）—— 真实业务：我的项目 / 项目详情；
 *   · /admin（RequireAdmin）—— 平台总后台，自带深色侧边栏外壳。
 *
 * 演示看板保留在 /demo/* 下，与真实业务在地址与菜单上都分开；
 * 老地址（/analytics 等）重定向过去，收藏夹不会 404。
 */
const Projects = page(() => import('@/pages/Projects'))
const ProjectDetail = page(() => import('@/pages/ProjectDetail'))
const Overview = page(() => import('@/pages/Overview'))
const Analytics = page(() => import('@/pages/Analytics'))
const Reports = page(() => import('@/pages/Reports'))
const Customers = page(() => import('@/pages/Customers'))
const Settings = page(() => import('@/pages/Settings'))
const ImportFromCloud = page(() => import('@/pages/ImportFromCloud'))
const Data = page(() => import('@/pages/Data'))
const Login = page(() => import('@/pages/Login'))
const Register = page(() => import('@/pages/Register'))
const NotFound = page(() => import('@/pages/NotFound'))
const AdminApp = page(() => import('@/platform-admin/AdminApp'))

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Suspense fallback={<RouteFallback />}><Login /></Suspense>} />
      <Route path="/register" element={<Suspense fallback={<RouteFallback />}><Register /></Suspense>} />

      {/*
        本地单机版 = 客户端：统一使用工作台外壳，「数据与备份」在 /data；
        旧的 /admin 数据总览入口重定向过去。云端版仍是平台总后台。
      */}
      {LOCAL_MODE ? (
        <Route path="/admin/*" element={<Navigate to="/data" replace />} />
      ) : (
        <Route
          path="/admin/*"
          element={
            <RequireAdmin>
              <Suspense fallback={<RouteFallback />}>
                <AdminApp />
              </Suspense>
            </RequireAdmin>
          }
        />
      )}

      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/projects" replace />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:id" element={<ProjectDetail />} />
        {/* /data（数据与备份）与整库导入只有单机客户端有意义：云端数据在云数据库里 */}
        {LOCAL_MODE ? <Route path="data" element={<Data />} /> : null}
        {LOCAL_MODE ? <Route path="import" element={<ImportFromCloud />} /> : null}

        <Route path="demo/overview" element={<Overview />} />
        <Route path="demo/analytics" element={<Analytics />} />
        <Route path="demo/reports" element={<Reports />} />
        <Route path="demo/customers" element={<Customers />} />
        <Route path="demo/settings" element={<Settings />} />

        <Route path="overview" element={<Navigate to="/demo/overview" replace />} />
        <Route path="analytics" element={<Navigate to="/demo/analytics" replace />} />
        <Route path="reports" element={<Navigate to="/demo/reports" replace />} />
        <Route path="customers" element={<Navigate to="/demo/customers" replace />} />
        <Route path="settings" element={<Navigate to="/demo/settings" replace />} />

        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
