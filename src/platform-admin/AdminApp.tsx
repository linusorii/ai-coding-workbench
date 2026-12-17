import { useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import {
  Boxes,
  Building2,
  ChevronDown,
  Gauge,
  LogOut,
  MessagesSquare,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';
import { Database } from 'lucide-react';
import { ToastProvider } from './ui';
import { ErrorBoundary } from './ErrorBoundary';import AdminOverview from './pages/AdminOverview';
import AdminTenants from './pages/AdminTenants';
import AdminProjects from './pages/AdminProjects';
import AdminPrompts from './pages/AdminPrompts';
import AdminAudit from './pages/AdminAudit';
import './admin.css';

/**
 * 平台总后台外壳 —— 复用源后台（apps/admin）的侧边栏结构、深绿配色与 ui.tsx 套件。
 *
 * 页面按本产品的领域重建：源后台的企业/计费/授权/合同等页面绑定的是组培业务 API，
 * 在这里没有对应后端，原样保留只会得到一堆 404 菜单。骨架、交互与视觉一致即可。
 */

/**
 * 本地单机版只保留三块：数据总览、项目、提示词。
 * 租户管理与操作审计依赖云端多租户模型，本地没有对应数据，保留菜单只会点出空页。
 */
const NAV = (
  LOCAL_MODE
    ? [
        { to: '/admin', label: '数据总览', icon: Gauge, end: true },
        { to: '/admin/projects', label: '项目总览', icon: Boxes },
        { to: '/admin/prompts', label: '提示词总览', icon: MessagesSquare },
      ]
    : [
        { to: '/admin', label: '运营概览', icon: Gauge, end: true },
        { to: '/admin/tenants', label: '租户管理', icon: Building2 },
        { to: '/admin/projects', label: '项目总览', icon: Boxes },
        { to: '/admin/prompts', label: '提示词总览', icon: MessagesSquare },
        { to: '/admin/audit', label: '操作审计', icon: ShieldAlert },
      ]
) as ReadonlyArray<{ to: string; label: string; icon: typeof Gauge; end?: boolean }>;

const TITLES: Record<string, string> = LOCAL_MODE
  ? {
      '/admin': '数据总览',
      '/admin/projects': '项目总览',
      '/admin/prompts': '提示词总览',
    }
  : {
      '/admin': '运营概览',
      '/admin/tenants': '租户管理',
      '/admin/projects': '项目总览',
      '/admin/prompts': '提示词总览',
      '/admin/audit': '操作审计',
    };

function Shell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile, session, signOut } = useAuth();
  const [accountOpen, setAccountOpen] = useState(false);

  const title = TITLES[location.pathname] ?? (LOCAL_MODE ? '本机数据' : '平台总后台');
  const displayName = profile?.display_name || session?.user.email?.split('@')[0] || '平台账号';
  const email = profile?.email || session?.user.email || '';

  return (
    <div className="padmin-root flex h-screen overflow-hidden bg-[#f5f7f6] text-ink">
      <aside className="flex h-screen w-[180px] shrink-0 flex-col overflow-hidden bg-[#0f2e1d] text-emerald-100">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-[14px]">
          <div className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[9px] bg-gradient-to-br from-green-400 to-brand text-[13px] font-bold text-white">
            提
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-semibold text-white">PromptDesk</div>
            <div className="text-[10px] text-emerald-300/70">{LOCAL_MODE ? '本机数据' : '平台总后台'}</div>
          </div>
        </div>

        <nav className="nav-scroll flex-1 overflow-y-auto px-2 py-3">
          {NAV.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={'end' in item ? item.end : false}
                className={({ isActive }) => `nav-item ${isActive ? 'nav-active' : ''}`}
              >
                <Icon size={14} /> {item.label}
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-white/10 px-2.5 py-3">
          <div className="flex items-center gap-1 truncate text-[10px] text-emerald-300/50">
            {LOCAL_MODE ? <Database size={11} /> : <ShieldCheck size={11} />}{' '}
            {LOCAL_MODE ? '数据只在本机' : '只读业务明细 · 操作留痕'}
          </div>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-2 text-[13px] text-ink-2">
            <span className="truncate">
              {LOCAL_MODE ? '本机数据' : '平台总后台'} / <b className="text-ink">{title}</b>
            </span>
            <span className="hidden truncate text-ink-3 xl:inline">
              {LOCAL_MODE ? '· 统计与明细都来自 data/db.json' : '· 可读租户与项目元数据，不参与租户业务编辑'}
            </span>
          </div>

          <div className="relative flex shrink-0 items-center gap-3">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => navigate('/projects')}
              title="回到租户工作台"
            >
              工作台
            </button>
            <button
              type="button"
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-gray-50"
              onClick={() => setAccountOpen((open) => !open)}
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-[13px] font-semibold text-emerald-700">
                {displayName.slice(0, 1).toUpperCase()}
              </span>
              <span className="hidden max-w-[140px] truncate text-[13px] sm:block">{displayName}</span>
              <ChevronDown size={14} className="text-ink-3" />
            </button>

            {accountOpen ? (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setAccountOpen(false)} />
                <div className="absolute right-0 top-11 z-50 w-[248px] rounded-xl border border-gray-200 bg-white p-2 shadow-lg">
                  <div className="px-2 py-1.5">
                    <div className="truncate text-[13px] font-medium text-ink">{displayName}</div>
                    <div className="truncate text-[11.5px] text-ink-3">{email}</div>
                    <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] text-emerald-700">
                      {LOCAL_MODE ? <Database size={10} /> : <ShieldCheck size={10} />}{' '}
                      {LOCAL_MODE ? '本机账号' : '平台管理员'}
                    </div>
                  </div>
                  <div className="my-1 h-px bg-gray-100" />
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12.5px] text-ink-2 hover:bg-gray-50"
                    onClick={() => {
                      setAccountOpen(false);
                      navigate('/projects');
                    }}
                  >
                    <Gauge size={14} /> 返回租户工作台
                  </button>
                  {LOCAL_MODE ? null : (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12.5px] text-red-600 hover:bg-red-50"
                      onClick={() => {
                        setAccountOpen(false);
                        void signOut().then(() => navigate('/login', { replace: true }));
                      }}
                    >
                      <LogOut size={14} /> 退出登录
                    </button>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </header>

        <div className="page-scroll min-h-0 w-full flex-1 overflow-y-auto p-4 md:p-6">
          <div className="w-full">
            <ErrorBoundary key={location.pathname}>
              <Routes>
                <Route index element={<AdminOverview />} />
                {/*
                  本地单机版没有租户与审计数据：直接访问这些旧地址会被送回总览，
                  而不是渲染一张永远为空的表。
                */}
                <Route
                  path="tenants"
                  element={LOCAL_MODE ? <Navigate to="/admin" replace /> : <AdminTenants />}
                />
                <Route path="projects" element={<AdminProjects />} />
                <Route path="prompts" element={<AdminPrompts />} />
                <Route
                  path="audit"
                  element={LOCAL_MODE ? <Navigate to="/admin" replace /> : <AdminAudit />}
                />
                <Route path="*" element={<Navigate to="/admin" replace />} />
              </Routes>
            </ErrorBoundary>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function AdminApp() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}
