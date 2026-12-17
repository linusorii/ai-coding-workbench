import { useState } from 'react';
import { LOCAL_MODE } from '@/local-mode';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  ChevronsLeft,
  ChevronsRight,
  CloudDownload,
  Database,
  FileBarChart2,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/cloud/auth';
import { cn } from '@/lib/utils';

/**
 * 侧边导航：一级菜单分组 + 二级页面。
 *
 * 一级「AI项目」是本产品的主入口，默认展开；演示看板默认收起 —— 真实业务与示例数据
 * 在视觉上分层，避免把演示页当成功能页。
 */

export const SIDEBAR_WIDTH = 264;
export const SIDEBAR_RAIL = 68;

interface NavChild {
  to: string;
  label: string;
  icon: typeof FolderKanban;
}

interface NavGroup {
  key: string;
  label: string;
  icon: typeof FolderKanban;
  children: NavChild[];
  defaultOpen?: boolean;
}

const GROUPS: NavGroup[] = [
  {
    key: 'ai',
    label: 'AI项目',
    icon: Sparkles,
    defaultOpen: true,
    children: [{ to: '/projects', label: '我的项目', icon: FolderKanban }],
  },
  {
    key: 'demo',
    label: '演示看板',
    icon: LayoutDashboard,
    children: [
      { to: '/demo/overview', label: '运营概览', icon: LayoutDashboard },
      { to: '/demo/analytics', label: '分析', icon: BarChart3 },
      { to: '/demo/reports', label: '报表', icon: FileBarChart2 },
      { to: '/demo/customers', label: '客户', icon: Users },
      { to: '/demo/settings', label: '设置', icon: Settings },
    ],
  },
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
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

function SidebarBody({
  collapsed,
  onToggleCollapse,
  onNavigate,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  onNavigate?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile, session, isAdmin, signOut } = useAuth();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => readOpen());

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

  const displayName = profile?.display_name || session?.user.email?.split('@')[0] || '我的账号';
  const email = profile?.email || session?.user.email || '';

  return (
    <div className="flex h-full flex-col">
      <div className={cn('flex h-16 shrink-0 items-center gap-2.5 border-b border-line px-4', collapsed && 'justify-center px-0')}>
        <img src="/logo.svg" alt="" className="h-8 w-8 shrink-0" />
        {!collapsed && (
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink-1">PromptDesk</div>
            <div className="text-[10.5px] text-ink-3">提示词管理台</div>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {!collapsed && (
          <div className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">
            工作区
          </div>
        )}
        <ul className="flex flex-col gap-1">
          {GROUPS.map((group) => {
            const Icon = group.icon;
            const open = isOpen(group);
            const active = activeIn(group);
            return (
              <li key={group.key}>
                <button
                  type="button"
                  onClick={() => {
                    if (collapsed) {
                      navigate(group.children[0].to);
                      onNavigate?.();
                      return;
                    }
                    toggle(group);
                  }}
                  title={collapsed ? group.label : undefined}
                  className={cn(
                    'flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-[13.5px] font-medium transition-colors',
                    collapsed && 'justify-center px-0',
                    active ? 'text-ink-1' : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1',
                  )}
                  aria-expanded={open}
                >
                  <Icon size={17} className={cn('shrink-0', active && 'text-brand')} />
                  {!collapsed && (
                    <>
                      <span className="flex-1 truncate text-left">{group.label}</span>
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 12 12"
                        className={cn('shrink-0 text-ink-3 transition-transform', open && 'rotate-90')}
                        aria-hidden
                      >
                        <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                      </svg>
                    </>
                  )}
                </button>

                <AnimatePresence initial={false}>
                  {open && !collapsed ? (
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
                              className={cn(
                                'relative my-0.5 flex h-9 items-center gap-2.5 rounded-md pl-10 pr-3 text-[13px] transition-colors',
                                childActive
                                  ? 'bg-brand-soft font-medium text-brand'
                                  : 'text-ink-2 hover:bg-surface-2 hover:text-ink-1',
                              )}
                            >
                              <ChildIcon size={15} className="shrink-0 opacity-80" />
                              <span className="truncate">{child.label}</span>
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
        </ul>
      </nav>

      <div className="shrink-0 border-t border-line p-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-2',
                collapsed && 'justify-center px-0',
              )}
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-soft text-[12px] font-semibold text-brand">
                {displayName.slice(0, 1).toUpperCase()}
              </span>
              {!collapsed && (
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink-1">{displayName}</span>
                  <span className="block truncate text-[11px] text-ink-3">
                    {email || (LOCAL_MODE ? '本机数据 · 不联网' : '已登录')}
                  </span>
                </span>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuLabel className="text-[11px] font-normal text-ink-3">
              {LOCAL_MODE ? '本机数据' : isAdmin ? '平台管理员' : '租户账号'}
            </DropdownMenuLabel>
            {LOCAL_MODE ? (
              <>
              <DropdownMenuItem onSelect={() => navigate('/import')}>
                <CloudDownload size={15} className="mr-2" /> 从云端导入数据
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  void (async () => {
                    try {
                      const res = await fetch('/api/export');
                      if (!res.ok) throw new Error('导出失败');
                      const blob = await res.blob();
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      const stamp = new Date().toISOString().slice(0, 10);
                      link.href = url;
                      link.download = `promptdesk-backup-${stamp}.json`;
                      document.body.appendChild(link);
                      link.click();
                      link.remove();
                      setTimeout(() => URL.revokeObjectURL(url), 10_000);
                    } catch {
                      window.alert('导出失败：请确认本地服务正在运行');
                    }
                  })();
                }}
              >
                <Database size={15} className="mr-2" /> 导出数据备份
              </DropdownMenuItem>
              </>
            ) : null}
            {isAdmin ? (
              <DropdownMenuItem onSelect={() => navigate('/admin')}>
                <ShieldCheck size={15} className="mr-2" /> {LOCAL_MODE ? '数据总览' : '平台总后台'}
              </DropdownMenuItem>
            ) : null}
            {LOCAL_MODE ? null : (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => {
                    void signOut().then(() => navigate('/login', { replace: true }));
                  }}
                >
                  <LogOut size={15} className="mr-2" /> 退出登录
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          className="mt-2 hidden w-full items-center justify-center gap-2 rounded-md py-1.5 text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink-1 md:flex"
        >
          {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
          {!collapsed && <span className="text-[11px] font-medium">收起</span>}
        </button>
      </div>
    </div>
  );
}

export default function Navbar({ collapsed, onToggleCollapse, mobileOpen, onMobileClose }: NavbarProps) {
  return (
    <>
      <aside
        className={cn(
          'themed fixed inset-y-0 left-0 z-40 hidden border-r border-line bg-surface transition-[width] [transition-duration:250ms] ease-out md:block',
          collapsed ? 'w-[68px]' : 'w-[264px]',
        )}
      >
        <SidebarBody collapsed={collapsed} onToggleCollapse={onToggleCollapse} />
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
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ type: 'spring', stiffness: 300, damping: 30 }}
              className="fixed inset-y-0 left-0 z-50 w-[264px] border-r border-line bg-surface md:hidden"
            >
              <button
                type="button"
                onClick={onMobileClose}
                aria-label="关闭菜单"
                className="absolute right-3 top-4 z-10 grid h-8 w-8 place-items-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink-1"
              >
                <X size={16} />
              </button>
              <SidebarBody collapsed={false} onToggleCollapse={onMobileClose} onNavigate={onMobileClose} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
