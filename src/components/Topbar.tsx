import { Link, useLocation, useNavigate } from 'react-router';
import { ChevronRight, Menu, PanelLeft, ShieldCheck } from 'lucide-react';
import ThemeToggle from '@/components/ThemeToggle';
import { useAuth } from '@/cloud/auth';
import { Button } from '@/components/ui/button';
import { GlobalNotebooksButton } from '@/components/GlobalNotebooksButton';
import { SharedNotebooksButton } from '@/components/SharedNotebooksButton';
import { CommonWebsiteLinksButton } from '@/components/CommonWebsiteLinksButton';
import { SharedWebsiteLinksButton } from '@/components/SharedWebsiteLinksButton';
import { SharedSyncWatcher } from '@/components/SharedSyncWatcher';
import { useI18n } from '@/lib/i18n';
import type { Messages } from '@/lib/i18n';
import { hasPlatformAdminSurface } from '@/lib/surface';

/**
 * 顶栏：面包屑 + 全局动作。
 *
 * 面包屑与左侧导航同一套页面层级：分组（可点击回该组首页）› 当前页面。
 * 当前页面之前的所有层级都是真实链接，悬停提亮；当前页加粗且带 aria-current。
 */

interface Crumb {
  label: string;
  to?: string;
}

function crumbsFor(pathname: string, t: Messages): Crumb[] {
  if (pathname.startsWith('/websites/')) {
    return [
      { label: t.nav.resources, to: '/websites' },
      { label: t.nav.websites, to: '/websites' },
      { label: t.crumbs.websiteCollectionDetail },
    ];
  }
  if (pathname.startsWith('/websites')) {
    return [
      { label: t.nav.resources, to: '/websites' },
      { label: t.nav.websites, to: '/websites' },
    ];
  }
  if (pathname.startsWith('/projects/')) {
    return [
      { label: t.nav.ai, to: '/projects' },
      { label: t.nav.aiProjects, to: '/projects' },
      { label: t.crumbs.projectDetail },
    ];
  }
  if (pathname.startsWith('/projects')) {
    return [
      { label: t.nav.ai, to: '/projects' },
      { label: t.nav.aiProjects, to: '/projects' },
    ];
  }
  if (pathname.startsWith('/data')) {
    return [{ label: t.nav.dataBackup }];
  }
  if (pathname.startsWith('/import')) {
    return [{ label: t.nav.dataBackup, to: '/data' }, { label: t.crumbs.importCloud }];
  }
  if (pathname.startsWith('/settings')) {
    return [{ label: t.nav.settings }];
  }
  if (pathname.startsWith('/demo/overview')) {
    return [{ label: t.nav.templates, to: '/demo/overview' }, { label: t.nav.overview }];
  }
  if (pathname.startsWith('/demo/analytics')) {
    return [{ label: t.nav.templates, to: '/demo/overview' }, { label: t.nav.analytics }];
  }
  if (pathname.startsWith('/demo/reports')) {
    return [{ label: t.nav.templates, to: '/demo/overview' }, { label: t.nav.reports }];
  }
  if (pathname.startsWith('/demo/customers')) {
    return [{ label: t.nav.templates, to: '/demo/overview' }, { label: t.nav.customers }];
  }
  return [{ label: t.crumbs.workspace }];
}

export default function Topbar({
  collapsed,
  onToggleCollapse,
  onMenu,
}: {
  collapsed: boolean;
  onToggleCollapse: () => void;
  onMenu: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const { t } = useI18n();
  const crumbs = crumbsFor(location.pathname, t);
  const onWebsites = location.pathname.startsWith('/websites');
  const onProjects = location.pathname.startsWith('/projects');

  return (
    <header
      data-app-topbar
      className="themed flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:gap-3 sm:px-4 lg:px-6"
    >
      {/* 顶栏最左侧：移动端打开抽屉，桌面端唯一的展开/收起按钮 */}
      <button
        type="button"
        onClick={onMenu}
        aria-label={t.topbar.openMenu}
        className="grid h-8 w-8 place-items-center rounded-md border border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink-1 md:hidden"
      >
        <Menu size={16} />
      </button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onToggleCollapse}
        aria-label={collapsed ? t.topbar.expandSidebar : t.topbar.collapseSidebar}
        title={collapsed ? t.topbar.expandSidebar : t.topbar.collapseSidebar}
        className="hidden shrink-0 text-ink-3 md:inline-flex"
      >
        <PanelLeft size={16} />
      </Button>

      <nav className="flex min-w-0 items-center gap-1.5 text-[13px] text-ink-2" aria-label={t.topbar.breadcrumb}>
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <span key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1.5">
              {index > 0 ? <ChevronRight size={13} className="shrink-0 text-ink-3" /> : null}
              {last || !crumb.to ? (
                <span aria-current={last ? 'page' : undefined} className="truncate font-medium text-ink-1">
                  {crumb.label}
                </span>
              ) : (
                <Link
                  to={crumb.to}
                  className="truncate text-ink-2 transition-colors hover:text-ink-1"
                >
                  {crumb.label}
                </Link>
              )}
            </span>
          );
        })}
      </nav>

      <SharedSyncWatcher />
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {/* 顶栏全局动作按内容域区分：
            · 创作项目：共享记事本 + 全局记事本；
            · 网站链接：共享网站链接 + 常用网站链接（常用链接取代全局记事本）；
            · 其它页面：保留全局记事本。 */}
        {onWebsites ? (
          <>
            <SharedWebsiteLinksButton />
            <CommonWebsiteLinksButton />
          </>
        ) : onProjects ? (
          <>
            <SharedNotebooksButton />
            <GlobalNotebooksButton />
          </>
        ) : (
          <GlobalNotebooksButton />
        )}

        {hasPlatformAdminSurface() && isAdmin ? (
          <button
            type="button"
            onClick={() => navigate('/admin')}
            className="hidden h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 sm:inline-flex"
          >
            <ShieldCheck size={13} />
            {t.topbar.admin}
          </button>
        ) : null}
        <ThemeToggle />
      </div>
    </header>
  );
}
