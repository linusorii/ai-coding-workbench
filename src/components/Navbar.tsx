import { useState } from 'react';
import { LOCAL_MODE } from '@/local-mode';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  Database,
  Download,
  FileBarChart2,
  FolderKanban,
  Globe,
  LayoutDashboard,
  Loader2,
  LogOut,
  RotateCw,
  Settings,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/cloud/auth';
import { errorText, getClientBridge } from '@/lib/native';
import { fmt, tr, useI18n } from '@/lib/i18n';
import { SignOutConfirmDialog } from '@/components/auth/SignOutConfirmDialog';
import { UpdateReadyDialog } from '@/components/update/UpdateReadyDialog';
import { useDesktopUpdate } from '@/components/update/useDesktopUpdate';
import type { Messages } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { hasPlatformAdminSurface } from '@/lib/surface';

/**
 * 侧边导航：一级菜单分组 + 二级页面。
 *
 * 一级「AI项目」与「资源」是产品的主入口，默认展开。页面模版是原项目保留的 mock 页面，
 * 不占一级分组，整体归属在账号菜单（低频工具区）内、数据与备份之上 ——
 * 真实业务与示例数据在入口层级上就分开，避免把演示页当成功能页。
 */

export const SIDEBAR_WIDTH = 185;
export const SIDEBAR_RAIL = 48;

type NavLabelKey = keyof Messages['nav'];

interface NavChild {
  to: string;
  labelKey: NavLabelKey;
  icon: typeof FolderKanban;
}

interface NavGroup {
  key: string;
  labelKey: NavLabelKey;
  children: NavChild[];
  defaultOpen?: boolean;
}

/**
 * 页面模版：4 个 mock 模板页的唯一真源。
 * 入口只在账号菜单里，侧栏不再渲染 —— 不要在其它位置再复制这份清单。
 */
const TEMPLATE_PAGES: NavChild[] = [
  { to: '/demo/overview', labelKey: 'overview', icon: LayoutDashboard },
  { to: '/demo/analytics', labelKey: 'analytics', icon: BarChart3 },
  { to: '/demo/reports', labelKey: 'reports', icon: FileBarChart2 },
  { to: '/demo/customers', labelKey: 'customers', icon: Users },
];

const GROUPS: NavGroup[] = [
  {
    key: 'ai',
    labelKey: 'ai',
    defaultOpen: true,
    children: [{ to: '/projects', labelKey: 'aiProjects', icon: FolderKanban }],
  },
  {
    key: 'resources',
    labelKey: 'resources',
    defaultOpen: true,
    children: [{ to: '/websites', labelKey: 'websites', icon: Globe }],
  },
];

/** 一级独立入口：数据与备份（本地版）与设置，数据与备份排在设置上方 */
const DIRECT_LINKS: NavChild[] = [
  ...(LOCAL_MODE ? [{ to: '/data', labelKey: 'dataBackup' as const, icon: Database }] : []),
  { to: '/settings', labelKey: 'settings', icon: Settings },
];

const OPEN_KEY = 'promptdesk-nav-groups';

function readOpen(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    if (raw) return JSON.parse(raw) as Record<string, boolean>;
  } catch {
    /* 隐私模式忽略 */
  }
  return {};
}

export interface NavbarProps {
  collapsed: boolean;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

function SidebarBody({
  collapsed,
  onNavigate,
}: {
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile, session, isAdmin } = useAuth();
  /* 自动更新入口只在桌面客户端出现；浏览器宿主没有 update 通道 */
  const update = useDesktopUpdate();
  const { t } = useI18n();
  const a = t.account;
  /* 平台总后台入口：仅浏览器/线上形态且当前账号是管理员时出现，客户端没有后台 */
  const adminEntry = !LOCAL_MODE && hasPlatformAdminSurface() && isAdmin;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => readOpen());
  /* 退出登录的二次确认：两个入口（本机 / 在线）共用一个弹窗 */
  const [signOutOpen, setSignOutOpen] = useState(false);

  const isOpen = (group: NavGroup): boolean => openGroups[group.key] ?? Boolean(group.defaultOpen);

  const toggle = (group: NavGroup): void => {
    setOpenGroups((current) => {
      const next = { ...current, [group.key]: !isOpen(group) };
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        /* 忽略 */
      }
      return next;
    });
  };

  const activeIn = (group: NavGroup): boolean =>
    group.children.some((child) => location.pathname.startsWith(child.to));

  const displayName = profile?.display_name || session?.user.email?.split('@')[0] || a.fallbackName;
  const email = profile?.email || session?.user.email || '';

  return (
    <>
    <div className="flex h-full flex-col">
      <div className={cn('flex h-16 shrink-0 items-center gap-2.5 border-b border-line px-4', collapsed && 'justify-center px-0')}>
        <img src="/logo.svg" alt="" className="h-8 w-8 shrink-0" />
        {!collapsed && (
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink-1">{t.product.name}</div>
            <div className="truncate text-[10.5px] text-ink-3">{t.product.tagline}</div>
          </div>
        )}
      </div>

      <nav className={cn('flex-1 overflow-y-auto py-3', collapsed ? 'px-2' : 'px-3')}>
        {collapsed ? (
          <ul className="flex flex-col items-center gap-1">
            {[...GROUPS.flatMap((group) => group.children), ...DIRECT_LINKS].map((child) => {
              const Icon = child.icon;
              const label = t.nav[child.labelKey];
              const childActive = location.pathname.startsWith(child.to);
              return (
                <li key={child.to} className="w-full">
                  <NavLink
                    to={child.to}
                    onClick={onNavigate}
                    title={label}
                    aria-label={label}
                    data-nav-active={childActive ? 'true' : undefined}
                    data-nav-direct={child.to === '/settings' ? 'settings' : child.to === '/data' ? 'data' : undefined}
                    className={cn(
                      'flex h-9 w-full items-center justify-center rounded-md transition-colors',
                      childActive
                        ? 'bg-selected text-ink-1'
                        : 'text-ink-2 hover:bg-hover hover:text-ink-1',
                    )}
                  >
                    <Icon size={16} className="shrink-0" />
                  </NavLink>
                </li>
              );
            })}
          </ul>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {GROUPS.map((group) => {
              const open = isOpen(group);
              const active = activeIn(group);
              return (
                <li key={group.key}>
                  <button
                    type="button"
                    data-nav-group={group.key}
                    onClick={() => toggle(group)}
                    className={cn(
                      'flex h-9 w-full items-center gap-2 rounded-md px-3 text-[13.5px] font-medium transition-colors',
                      active ? 'text-ink-1' : 'text-ink-2 hover:bg-hover hover:text-ink-1',
                    )}
                    aria-expanded={open}
                  >
                    <span className="flex-1 truncate text-left">{t.nav[group.labelKey]}</span>
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      className={cn('shrink-0 text-ink-3 transition-transform', open && 'rotate-90')}
                      aria-hidden
                    >
                      <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    </svg>
                  </button>

                  <AnimatePresence initial={false}>
                    {open ? (
                      <motion.ul
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.18 }}
                        className="overflow-hidden"
                      >
                        {group.children.map((child) => {
                          const ChildIcon = child.icon;
                          const childActive = location.pathname.startsWith(child.to);
                          return (
                            <li key={child.to}>
                              <NavLink
                                to={child.to}
                                onClick={onNavigate}
                                data-nav-active={childActive ? 'true' : undefined}
                                className={cn(
                                  'flex h-8 items-center gap-2 rounded-md pl-6 pr-3 text-[13px] transition-colors',
                                  childActive
                                    ? 'bg-selected font-medium text-ink-1'
                                    : 'text-ink-2 hover:bg-hover hover:text-ink-1',
                                )}
                              >
                                <ChildIcon size={15} className={cn('shrink-0', childActive ? 'opacity-90' : 'opacity-70')} />
                                <span className="truncate">{t.nav[child.labelKey]}</span>
                              </NavLink>
                            </li>
                          );
                        })}
                      </motion.ul>
                    ) : null}
                  </AnimatePresence>
                </li>
              );
            })}
            {DIRECT_LINKS.map((item) => {
              const directActive = location.pathname.startsWith(item.to);
              return (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    onClick={onNavigate}
                    data-nav-direct={item.to === '/settings' ? 'settings' : item.to === '/data' ? 'data' : undefined}
                    data-nav-active={directActive ? 'true' : undefined}
                    className={cn(
                      'flex h-9 w-full items-center rounded-md px-3 text-[13.5px] font-medium transition-colors',
                      directActive
                        ? 'bg-selected text-ink-1'
                        : 'text-ink-2 hover:bg-hover hover:text-ink-1',
                    )}
                  >
                    <span className="truncate">{t.nav[item.labelKey]}</span>
                  </NavLink>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      <div className={cn('shrink-0 border-t border-line', collapsed ? 'p-2' : 'p-3')}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-account-menu=""
              className={cn(
                'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-hover',
                collapsed && 'justify-center px-0',
              )}
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-2 text-[12px] font-semibold text-ink-2">
                {displayName.slice(0, 1).toUpperCase()}
              </span>
              {!collapsed && (
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink-1">{displayName}</span>
                  <span className="block truncate text-[11px] text-ink-3">
                    {email || (LOCAL_MODE ? a.localOnline : a.loggedIn)}
                  </span>
                </span>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel className="text-[11px] font-normal text-ink-3">
              {LOCAL_MODE ? a.localClient : isAdmin ? a.admin : a.tenant}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {/* 页面模版：低频 mock 页面整体归属账号菜单，固定排在本机功能（数据与备份）之上 */}
            <DropdownMenuLabel data-account-templates="" className="text-[11px] font-normal text-ink-3">
              {t.nav.templates}
            </DropdownMenuLabel>
            {TEMPLATE_PAGES.map((page) => {
              const PageIcon = page.icon;
              return (
                <DropdownMenuItem
                  key={page.to}
                  data-account-page={page.to}
                  onSelect={() => {
                    navigate(page.to);
                    onNavigate?.();
                  }}
                >
                  <PageIcon size={15} className="mr-2" /> {t.nav[page.labelKey]}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            {LOCAL_MODE ? (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    navigate('/data');
                    onNavigate?.();
                  }}
                >
                  <Database size={15} className="mr-2" /> {t.nav.dataBackup}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    void (async () => {
                      try {
                        const today = new Date().toISOString().slice(0, 10);
                        const result = await getClientBridge().exportBackup({
                          suggestedName: `ai-creation-workstack-backup-${today}.json`,
                        });
                        if (result.saved) toast.success(fmt(a.exportSuccess, { path: result.path ?? '' }));
                      } catch (cause) {
                        toast.error(errorText(cause, a.exportFailed));
                      }
                    })();
                  }}
                >
                  <Download size={15} className="mr-2" /> {a.exportBackup}
                </DropdownMenuItem>
                {update.available ? (
                  <DropdownMenuItem
                    data-update-check=""
                    /* 失败时把原因挂成原生提示：菜单里空间有限，但用户必须能看到是网络还是其它原因 */
                    title={update.state?.status === 'error' ? update.state.message : undefined}
                    onSelect={(event) => {
                      event.preventDefault();
                      if (update.state?.status === 'downloaded') {
                        update.setOpen(true);
                        return;
                      }
                      update.check();
                    }}
                  >
                    {update.state?.status === 'checking' || update.state?.status === 'downloading' ? (
                      <Loader2 size={15} className="mr-2 animate-spin" />
                    ) : (
                      <RotateCw size={15} className="mr-2" />
                    )}
                    <span className="flex-1">
                      {update.state?.status === 'error' ? tr('重试检查') : tr('检查更新')}
                    </span>
                    <span data-update-status="" className="text-[11px] text-ink-3">
                      {update.state?.status === 'downloading'
                        ? `${update.state.percent}%`
                        : update.state?.status === 'none'
                          ? tr('已是最新')
                          : update.state?.status === 'error'
                            ? tr('失败')
                            : ''}
                    </span>
                    {update.state?.status === 'downloaded' ? (
                      <button
                        type="button"
                        data-update-install=""
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          update.setOpen(true);
                        }}
                        className="ml-1 h-6 rounded bg-primary px-2 text-[11px] font-medium text-on-primary transition-opacity hover:opacity-90"
                      >
                        {tr('安装')}
                      </button>
                    ) : null}
                  </DropdownMenuItem>
                ) : null}
              </>
            ) : adminEntry ? (
              <DropdownMenuItem
                onSelect={() => {
                  navigate('/admin');
                  onNavigate?.();
                }}
              >
                <ShieldCheck size={15} className="mr-2" /> {t.topbar.admin}
              </DropdownMenuItem>
            ) : null}
            {(LOCAL_MODE || adminEntry) ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem data-signout="" onSelect={() => setSignOutOpen(true)}>
              <LogOut size={15} className="mr-2" /> {a.logout}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
    <SignOutConfirmDialog open={signOutOpen} onOpenChange={setSignOutOpen} email={email} />
    <UpdateReadyDialog
      open={update.open}
      version={update.state?.version || ''}
      onClose={() => update.setOpen(false)}
      onInstall={() => {
        update.setOpen(false);
        update.install();
      }}
    />
    </>
  );
}

export default function Navbar({ collapsed, mobileOpen, onMobileClose }: NavbarProps) {
  const { t } = useI18n();
  return (
    <>
      {/* 桌面端：导航是一张面板卡片（panel 表面），高度跟随外层 flex 容器 */}
      <aside
        data-app-sidebar
        style={{ width: collapsed ? SIDEBAR_RAIL : SIDEBAR_WIDTH }}
        className="themed hidden h-full shrink-0 overflow-hidden rounded-xl border border-line bg-panel transition-[width] [transition-duration:250ms] ease-out md:block"
      >
        <SidebarBody collapsed={collapsed} />
      </aside>

      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-40 bg-black/40 md:hidden"
              onClick={onMobileClose}
            />
            <motion.aside
              data-app-drawer
              initial={{ x: -(SIDEBAR_WIDTH + 16) }}
              animate={{ x: 0 }}
              exit={{ x: -(SIDEBAR_WIDTH + 16) }}
              transition={{ type: 'spring', stiffness: 300, damping: 30 }}
              style={{ width: SIDEBAR_WIDTH }}
              className="fixed inset-y-3 left-3 z-50 overflow-hidden rounded-xl border border-line bg-panel shadow-pop md:hidden"
            >
              <button
                type="button"
                onClick={onMobileClose}
                aria-label={t.topbar.closeMenu}
                className="absolute right-3 top-4 z-10 grid h-8 w-8 place-items-center rounded-md text-ink-3 hover:bg-hover hover:text-ink-1"
              >
                <X size={16} />
              </button>
              <SidebarBody collapsed={false} onNavigate={onMobileClose} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
