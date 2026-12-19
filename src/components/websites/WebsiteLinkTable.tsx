import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  ChevronDown,
  ExternalLink,
  Globe,
  GripVertical,
  Info,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import type { WebsiteLink } from '@/cloud/types';
import type { WebsiteLinkPatch } from '@/cloud/data';
import { WebsiteCellEditor, type WebsiteEditableField, type WebsiteEditingState } from '@/components/websites/WebsiteCellEditor';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';
import { embeddedWebsiteBridge } from '@/lib/desktop';
import {
  PASSWORD_MASK,
  validWebsiteUrl,
  websiteLinkDisplayName,
  websiteLoginStatusOption,
} from '@/lib/websiteMeta';

/**
 * 网站链接表格。
 *
 * 表头：`# | 登录状态 | 名称 | 网站链接 | 账号密码 | 操作`
 *  · 登录状态 / 名称 / 网站链接：双击或 Enter/F2 打开居中编辑弹窗，自动保存；
 *  · 网站链接：单行显示，悬停出现下划线，点击与操作列「打开网站 → 直接打开」同一逻辑（全屏内嵌浏览）；
 *  · 账号密码：双击打开独立的凭据管理弹窗（单元格永不显示明文密码）；
 *  · 操作：打开网站（直接打开 / 在默认浏览器中打开）+ 更多（详情 / 编辑 / 删除）；
 *  · 所有数据卡片内容单行显示；列宽全部可收缩（minmax(0, …)），不出现横向滚动条；
 *  · 拖动行首序号调整顺序，搜索过滤时禁用；行删除使用居中二次确认弹窗。
 */

const GRID = '40px 108px minmax(0, 1.25fr) minmax(0, 2.4fr) minmax(0, 1.15fr) 152px';
/** 单元格上下内边距：与 32px 最小行高配合，单行内容紧凑不空旷 */
const CELL_PAD_Y = 5;

const HEADERS: Array<{ key: string; label: string; center?: boolean; right?: boolean }> = [
  { key: 'index', label: '#', center: true },
  { key: 'login_status', label: '登录状态' },
  { key: 'name', label: '名称' },
  { key: 'url', label: '网站链接' },
  { key: 'credentials', label: '账号密码' },
  { key: 'actions', label: '操作', right: true },
];

export interface WebsiteLinkTableProps {
  rows: WebsiteLink[];
  rowNumber?: (link: WebsiteLink) => number;
  onPatch: (id: number, patch: WebsiteLinkPatch) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onDetail: (link: WebsiteLink) => void;
  onEdit: (link: WebsiteLink) => void;
  onCredentials: (link: WebsiteLink) => void;
  onOpenEmbedded: (link: WebsiteLink) => void;
  onOpenExternal: (link: WebsiteLink) => void;
  focusId: number | null;
  onFocusConsumed: () => void;
  /** 拖动调整顺序：toIndex 是"插入到 rows 的第几位"（按 drag 前的数组计） */
  onReorder?: (fromId: number, toIndex: number) => void;
  /** 搜索过滤时顺序与全量不一致，禁用拖拽避免串位 */
  reorderDisabled?: boolean;
  /** 列表底部的新增按钮（与页头右上角同一个动作） */
  onAdd?: () => void;
  adding?: boolean;
}

export function WebsiteLinkTable({
  rows,
  onPatch,
  onDelete,
  onDetail,
  onEdit,
  onCredentials,
  onOpenEmbedded,
  onOpenExternal,
  focusId,
  onFocusConsumed,
  rowNumber,
  onReorder,
  reorderDisabled = false,
  onAdd,
  adding = false,
}: WebsiteLinkTableProps) {
  const [editing, setEditing] = useState<WebsiteEditingState | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  /** 同步记录拖拽源：dragover / drop 可能在 React 重渲染前连续触发，不能只依赖 state */
  const dragIdRef = useRef<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<WebsiteLink | null>(null);
  const [deleting, setDeleting] = useState(false);
  const canReorder = Boolean(onReorder) && !reorderDisabled;
  const canEmbed = Boolean(embeddedWebsiteBridge());

  /** 新增一行后自动打开「网站链接」编辑弹窗（网址是这一行最需要先录的内容，名称为非必填） */
  useEffect(() => {
    if (!focusId) return;
    const link = rows.find((row) => row.id === focusId);
    if (link) setEditing({ link, field: 'url' });
    onFocusConsumed();
  }, [focusId, rows, onFocusConsumed]);

  const openEditor = (link: WebsiteLink, field: WebsiteEditableField): void => {
    setEditing({ link, field });
  };

  const confirmDelete = async (): Promise<void> => {
    if (!confirm) return;
    setDeleting(true);
    try {
      await onDelete(confirm.id);
      setConfirm(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-w-0 pb-1">
      <div>
        <div
          data-website-table-header=""
          className="grid items-center rounded-md border border-line bg-panel py-2 text-[11px] font-medium uppercase tracking-[0.04em] text-ink-3"
          style={{ gridTemplateColumns: GRID }}
        >
          {HEADERS.map((header) => (
            <div
              key={header.key}
              className={cn('min-w-0 px-2', header.center && 'text-center', header.right && 'text-right')}
            >
              {tr(header.label)}
            </div>
          ))}
        </div>

        <div className="mt-1 flex flex-col gap-1">
          {rows.map((link, index) => {
            const openUrl = validWebsiteUrl(link.url);
            return (
              <Fragment key={link.id}>
                {dragId !== null && dropAt === index ? (
                  <div data-drop-indicator className="h-0.5 rounded-full bg-brand" />
                ) : null}
                <div
                  data-website-link-row={link.id}
                  className={cn(
                    'group grid items-stretch rounded-md border border-line bg-surface transition-colors hover:border-line-strong hover:bg-hover',
                    dragId === link.id && 'opacity-60',
                  )}
                  style={{ gridTemplateColumns: GRID }}
                  onDragOver={
                    canReorder
                      ? (event) => {
                          if (dragIdRef.current === null) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = 'move';
                          const rect = event.currentTarget.getBoundingClientRect();
                          const after = event.clientY > rect.top + rect.height / 2;
                          setDropAt(index + (after ? 1 : 0));
                        }
                      : undefined
                  }
                  onDrop={
                    canReorder
                      ? (event) => {
                          if (dragIdRef.current === null) return;
                          event.preventDefault();
                          const rect = event.currentTarget.getBoundingClientRect();
                          const after = event.clientY > rect.top + rect.height / 2;
                          const target = index + (after ? 1 : 0);
                          const from = dragIdRef.current;
                          dragIdRef.current = null;
                          setDragId(null);
                          setDropAt(null);
                          onReorder?.(from, target);
                        }
                      : undefined
                  }
                >
                  {/* 序号列同时是拖拽手柄 */}
                  <div
                    data-drag-handle
                    draggable={canReorder}
                    onDragStart={
                      canReorder
                        ? (event) => {
                            dragIdRef.current = link.id;
                            setDragId(link.id);
                            setDropAt(null);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', String(link.id));
                          }
                        : undefined
                    }
                    onDragEnd={
                      canReorder
                        ? () => {
                            dragIdRef.current = null;
                            setDragId(null);
                            setDropAt(null);
                          }
                        : undefined
                    }
                    title={canReorder ? tr('拖动调整顺序') : undefined}
                    className={cn(
                      'group/handle flex items-start justify-center px-2 font-mono text-[11.5px] leading-4 text-ink-3',
                      canReorder && 'cursor-grab select-none active:cursor-grabbing',
                    )}
                    style={{ paddingTop: CELL_PAD_Y + 1 }}
                  >
                    <span data-row-number="" className={canReorder ? 'group-hover/handle:hidden' : undefined}>
                      {String(rowNumber ? rowNumber(link) : index + 1).padStart(2, '0')}
                    </span>
                    {canReorder ? (
                      <GripVertical size={13} className="hidden text-ink-3 group-hover/handle:block" />
                    ) : null}
                  </div>

                  <div data-col-divider className="min-w-0 border-l border-line-soft">
                    <EditableCell
                      cellKey={`${link.id}-login_status`}
                      onOpen={() => openEditor(link, 'login_status')}
                      titleText={tr('双击编辑')}
                    >
                      <LoginStatusBadge value={link.login_status} />
                    </EditableCell>
                  </div>

                  <div data-col-divider className="min-w-0 border-l border-line-soft">
                    <EditableCell
                      cellKey={`${link.id}-name`}
                      onOpen={() => openEditor(link, 'name')}
                      titleText={link.name ? link.name : tr('未命名网站')}
                    >
                      {link.name?.trim() ? (
                        <span className="block truncate text-[12.5px] leading-4 text-ink-1">{link.name}</span>
                      ) : (
                        <span className="block truncate text-[12px] leading-4 text-ink-3">{tr('未命名网站')}</span>
                      )}
                    </EditableCell>
                  </div>

                  <div data-col-divider className="min-w-0 border-l border-line-soft">
                    <EditableCell
                      cellKey={`${link.id}-url`}
                      onOpen={() => openEditor(link, 'url')}
                      titleText={openUrl ?? tr('双击填写网站链接')}
                    >
                      {openUrl ? (
                        <a
                          data-link-url={link.id}
                          href={openUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={openUrl}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            // 双击时第二次 click 不再重复触发；与「打开网站 → 直接打开」共用内嵌浏览入口
                            if (event.detail > 1) return;
                            onOpenEmbedded(link);
                          }}
                          onDoubleClick={(event) => event.stopPropagation()}
                          className="block truncate text-[12px] leading-4 text-ink-2 underline-offset-2 hover:text-ink-1 hover:underline"
                        >
                          {openUrl}
                        </a>
                      ) : (
                        <span className="block truncate text-[12px] leading-4 text-ink-3">{tr('https://example.com')}</span>
                      )}
                    </EditableCell>
                  </div>

                  <div data-col-divider className="min-w-0 border-l border-line-soft">
                    <CredentialsCell link={link} onOpen={() => onCredentials(link)} />
                  </div>

                  <div data-col-divider className="min-w-0 border-l border-line-soft">
                    <div className="flex items-start justify-end gap-1 px-2 py-[5px]">
                      <OpenWebsiteMenu
                        link={link}
                        canEmbed={canEmbed}
                        onOpenEmbedded={() => onOpenEmbedded(link)}
                        onOpenExternal={() => onOpenExternal(link)}
                      />
                      <MoreActionsMenu
                        link={link}
                        onDetail={() => onDetail(link)}
                        onEdit={() => onEdit(link)}
                        onDelete={() => setConfirm(link)}
                      />
                    </div>
                  </div>
                </div>
              </Fragment>
            );
          })}
          {dragId !== null && dropAt === rows.length ? (
            <div data-drop-indicator className="h-0.5 rounded-full bg-brand" />
          ) : null}

          {onAdd ? (
            <div className="mt-3 flex items-center">
              <button
                type="button"
                data-action="add-website-link-bottom"
                onClick={onAdd}
                disabled={adding}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
              >
                {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />}
                {tr('新增网站链接')}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <WebsiteCellEditor editing={editing} onClose={() => setEditing(null)} onSave={onPatch} />

      <Dialog open={confirm !== null} onOpenChange={(open) => (!open && !deleting ? setConfirm(null) : undefined)}>
        <DialogContent className="max-w-[380px] sm:max-w-[380px]" showCloseButton={false} data-website-delete-dialog="">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <Trash2 size={15} className="text-danger" /> {tr('删除这个网站链接？')}
            </DialogTitle>
            <DialogDescription className="text-[12.5px] leading-5 text-ink-2">
              {confirm ? websiteLinkDisplayName(confirm) : ''}
              <span className="mt-1 block text-ink-3">{tr('删除后无法恢复，账号密码也会一并移除。')}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => setConfirm(null)}
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover disabled:opacity-60"
            >
              {tr('取消')}
            </button>
            <button
              type="button"
              data-confirm-delete=""
              disabled={deleting}
              onClick={() => void confirmDelete()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {deleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              {tr('删除')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ------------------------------------------------------------------ 单元格外壳 */

function EditableCell({
  cellKey,
  onOpen,
  titleText,
  children,
}: {
  cellKey: string;
  onOpen: () => void;
  titleText?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      data-cell={cellKey}
      title={titleText}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === 'F2') {
          event.preventDefault();
          onOpen();
        }
      }}
      className="group/cell relative flex min-h-[32px] w-full min-w-0 cursor-text items-start px-3 outline-none transition-colors focus-visible:bg-selected"
      style={{ paddingTop: CELL_PAD_Y, paddingBottom: CELL_PAD_Y }}
    >
      <div className="min-w-0 flex-1 overflow-hidden">{children}</div>
      <span className="pointer-events-none absolute right-2 top-2.5 opacity-0 transition-opacity group-hover/cell:opacity-100">
        <Pencil size={11} className="text-ink-3" />
      </span>
    </div>
  );
}

function LoginStatusBadge({ value }: { value: WebsiteLink['login_status'] }) {
  const option = websiteLoginStatusOption(value);
  return (
    <span
      data-status-badge={option.value}
      className={cn(
        'inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[11px] font-medium leading-none',
        option.badgeClassName,
      )}
    >
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', option.dotClassName)} />
      {tr(option.label)}
    </span>
  );
}

function CredentialsCell({ link, onOpen }: { link: WebsiteLink; onOpen: () => void }) {
  const hasCredential = Boolean(link.username || link.password);
  return (
    <div
      role="button"
      tabIndex={0}
      data-cell={`${link.id}-credentials`}
      title={tr('双击管理账号密码')}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === 'F2') {
          event.preventDefault();
          onOpen();
        }
      }}
      className="group/cell relative flex min-h-[32px] w-full min-w-0 cursor-pointer items-start px-3 outline-none transition-colors focus-visible:bg-selected"
      style={{ paddingTop: CELL_PAD_Y, paddingBottom: CELL_PAD_Y }}
    >
      {hasCredential ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap">
          <span className="min-w-0 truncate text-[12px] leading-4 text-ink-1" data-credential-account="">
            {link.username || <span className="text-ink-3">{tr('未填写账号')}</span>}
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] leading-4 text-ink-3"
            data-credential-secret=""
          >
            <KeyRound size={11} className="shrink-0" />
            {link.password ? (
              <span className="font-mono">{PASSWORD_MASK}</span>
            ) : (
              <span>{tr('未设置密码')}</span>
            )}
          </span>
        </div>
      ) : (
        <span className="block truncate text-[12px] leading-4 text-ink-3">{tr('未设置，双击管理')}</span>
      )}
      <span className="pointer-events-none absolute right-2 top-2.5 opacity-0 transition-opacity group-hover/cell:opacity-100">
        <Pencil size={11} className="text-ink-3" />
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ 操作菜单 */

function OpenWebsiteMenu({
  link,
  canEmbed,
  onOpenEmbedded,
  onOpenExternal,
}: {
  link: WebsiteLink;
  canEmbed: boolean;
  onOpenEmbedded: () => void;
  onOpenExternal: () => void;
}) {
  const hasUrl = Boolean(validWebsiteUrl(link.url));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-open-website={link.id}
          disabled={!hasUrl}
          title={hasUrl ? tr('打开网站') : tr('请先填写有效的网站链接')}
          className="inline-flex h-6 items-center gap-1 rounded-sm border border-line-strong bg-surface px-1.5 text-[11.5px] font-medium text-ink-1 transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Globe size={11} /> {tr('打开网站')} <ChevronDown size={11} className="text-ink-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56" data-open-website-menu="">
        <DropdownMenuItem
          data-open-direct=""
          disabled={!canEmbed}
          onSelect={() => {
            if (canEmbed) onOpenEmbedded();
          }}
        >
          <AppWindow size={14} className="mr-2" />
          <span className="flex flex-col">
            <span>{tr('直接打开')}</span>
            {!canEmbed ? (
              <span className="text-[10.5px] leading-4 text-ink-3">{tr('需在桌面客户端中使用')}</span>
            ) : null}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem data-open-external="" onSelect={() => onOpenExternal()}>
          <ExternalLink size={14} className="mr-2" /> {tr('在默认浏览器中打开')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MoreActionsMenu({
  link,
  onDetail,
  onEdit,
  onDelete,
}: {
  link: WebsiteLink;
  onDetail: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-more-actions={link.id}
          aria-label={tr('更多操作')}
          title={tr('更多操作')}
          className="grid h-6 w-6 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
        >
          <MoreHorizontal size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuItem data-link-action="detail" onSelect={() => onDetail()}>
          <Info size={14} className="mr-2" /> {tr('详情')}
        </DropdownMenuItem>
        <DropdownMenuItem data-link-action="edit" onSelect={() => onEdit()}>
          <Pencil size={14} className="mr-2" /> {tr('编辑')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-link-action="delete" variant="destructive" onSelect={() => onDelete()}>
          <Trash2 size={14} className="mr-2" /> {tr('删除')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
