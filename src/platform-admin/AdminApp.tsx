import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { Boxes, ChevronDown, Gauge, Link2, LogOut, NotebookPen, ShieldCheck, Users } from 'lucide-react';
import { useAuth } from '@/cloud/auth';
import { useI18n, tr } from '@/lib/i18n';
import { ADMIN_DOCUMENT_TITLE, useDocumentTitle } from '@/lib/useDocumentTitle';
import { desktopBridge } from '@/lib/desktop';
import { ToastProvider } from './ui';
import { ErrorBoundary } from './ErrorBoundary';
import AdminOverview from './pages/AdminOverview';
import AdminTenants from './pages/AdminTenants';
import AdminProjects from './pages/AdminProjects';
import AdminSharedNotebooks from './pages/AdminSharedNotebooks';
import AdminSharedWebsiteLinks from './pages/AdminSharedWebsiteLinks';
import './admin.css';

/**
 * 平台总后台外壳：管理用户账号与规模统计（项目数 / 每个项目的提示词数量），
 * 以及共享内容（共享记事本 / 共享网站链接）的审核与平台分享管理；
 * 租户个人提示词正文仍不读取、不展示、不编辑。
 */
const NAV = [
  { to: '/admin', label: tr('运营概览'), icon: Gauge, end: true },
  { to: '/admin/accounts', label: tr('用户账号'), icon: Users },
  { to: '/admin/projects', label: tr('创作项目'), icon: Boxes },
  { to: '/admin/shared-notebooks', label: tr('共享记事本'), icon: NotebookPen },
  { to: '/admin/shared-website-links', label: tr('共享网站链接'), icon: Link2 },
] as ReadonlyArray<{ to: string; label: string; icon: typeof Gauge; end?: boolean }>;

function Shell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile, session, signOut } = useAuth();
  const { t } = useI18n();
  const [accountOpen, setAccountOpen] = useState(false);
  useDocumentTitle(ADMIN_DOCUMENT_TITLE);

  /* 后台顶栏固定为白色：系统窗口按钮区域同步成白色，避免右上角出现异色块 */
  useEffect(() => {
    desktopBridge()?.setOverlay?.({ color: 'transparent', symbolColor: '#1c1c1c' });
  }, []);

  const title =
    location.pathname.startsWith('/admin/projects')
      ? tr('创作项目')
      : location.pathname.startsWith('/admin/shared-notebooks')
        ? tr('共享记事本')
        : location.pathname.startsWith('/admin/shared-website-links')
          ? tr('共享网站链接')
          : location.pathname.startsWith('/admin/accounts') || location.pathname.startsWith('/admin/tenants')
            ? tr('用户账号')
            : tr('运营概览');
  const displayName = profile?.display_name || session?.user.email?.split('@')[0] || tr('平台账号');
  const email = profile?.email || session?.user.email || '';

  return (
    <div className="padmin-root flex h-screen overflow-hidden bg-[#f5f7f6] text-ink">
      <aside className="flex h-screen w-[180px] shrink-0 flex-col overflow-hidden bg-[#0f2e1d] text-emerald-100">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-[14px]">
          <div className="flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[9px] bg-gradient-to-br from-green-400 to-brand text-[13px] font-bold text-white">
            {tr('提')}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-semibold text-white">{t.product.name}</div>
            <div className="text-[10px] text-emerald-300/70">{tr('平台总后台')}</div>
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
            <ShieldCheck size={11} /> {tr('账号统计 · 共享内容审核')}
          </div>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-2 text-[13px] text-ink-2">
            <span className="truncate">{tr('平台总后台 /')} <b className="text-ink">{title}</b></span>
            <span className="hidden truncate text-ink-3 xl:inline">{tr('· 共享内容需审核通过后对用户端可见')}</span>
          </div>

          <div className="relative flex shrink-0 items-center gap-3">
            <button type="button" className="btn btn-sm" onClick={() => navigate('/projects')} title={tr('回到工作台')}>
              {tr('工作台')}
            </button>
            <button
              type="button"
              data-admin-account-menu=""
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
                      <ShieldCheck size={10} /> {tr('平台管理员')}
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
                    <Gauge size={14} /> {tr('返回工作台')}
                  </button>
                  <button
                    type="button"
                    data-admin-logout=""
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12.5px] text-red-600 hover:bg-red-50"
                    onClick={() => {
                      setAccountOpen(false);
                      void signOut().then(() => navigate('/admin/login', { replace: true }));
                    }}
                  >
                    <LogOut size={14} /> {tr('退出登录')}
                  </button>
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
                <Route path="accounts" element={<AdminTenants />} />
                <Route path="tenants" element={<Navigate to="/admin/accounts" replace />} />
                <Route path="projects" element={<AdminProjects />} />
                <Route path="shared-notebooks" element={<AdminSharedNotebooks />} />
                <Route path="shared-website-links" element={<AdminSharedWebsiteLinks />} />
                <Route path="prompts" element={<Navigate to="/admin/projects" replace />} />
                <Route path="audit" element={<Navigate to="/admin" replace />} />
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
