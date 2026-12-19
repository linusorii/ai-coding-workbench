import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ChevronRight, Menu, NotebookPen, PanelLeft, ShieldCheck } from 'lucide-react';
import ThemeToggle from '@/components/ThemeToggle';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';
import { NotebooksBar } from '@/components/prompts/NotebooksBar';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useI18n } from '@/lib/i18n';
import type { Messages } from '@/lib/i18n';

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
  const [globalOpen, setGlobalOpen] = useState(false);
  const [notebookEditing, setNotebookEditing] = useState(false);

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

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {/*
          全局记事本：不属于任何项目的记事本。面板内容与项目详情页的记事本容器同一套组件，
          所以重命名 / 拖动排序 / 三次确认删除这些行为完全一致。
        */}
        <Popover open={globalOpen} onOpenChange={setGlobalOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t.topbar.globalNotes}
              title={t.topbar.globalNotes}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 data-[state=open]:border-brand data-[state=open]:text-ink-1"
            >
              <NotebookPen size={13} />
              <span className="hidden sm:inline">{t.topbar.globalNotes}</span>
            </button>
          </PopoverTrigger>
          <PopoverContent
            side="bottom"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="w-[min(560px,calc(100vw-24px))] p-0"
            onInteractOutside={(event) => {
              // 记事本编辑器是独立的居中弹窗，点它不算"离开"这个下拉
              if (notebookEditing) event.preventDefault();
            }}
          >
            <div className="p-2">
              <NotebooksBar projectId={null} onEditorOpenChange={setNotebookEditing} />
            </div>
          </PopoverContent>
        </Popover>

        {!LOCAL_MODE && isAdmin ? (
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
