import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { DismissableLayer } from '@radix-ui/react-dismissable-layer';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  Loader2,
  Maximize2,
  Minimize2,
  NotebookPen,
  Plus,
  TriangleAlert,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  arrangeNotebooks,
  createGlobalNotebook,
  createNotebook,
  deleteNotebook,
  listGlobalNotebooks,
  listNotebooks,
  moveNotebook,
  renameNotebook,
  reorderGlobalNotebooks,
  shareNotebook,
  updateNotebookContent,
  updateNotebookPanelSize,
  type NotebookPanelSize,
} from '@/cloud/data';
import type { ProjectNotebook } from '@/cloud/types';
import { useAuth } from '@/cloud/auth';
import { AUTOSAVE_INTERVAL_MS, EXPANDED_MARGIN, SAVE_DEBOUNCE_MS } from '@/lib/autosave';
import { normalizeRich, toEditorHtml } from '@/lib/richtext';
import { isAttachmentPreviewActive } from '@/components/editor/attachmentPreviewState';
import { FloatingLayer } from '@/components/ui/floating-layer';
import { cn } from '@/lib/utils';
import { usePhrase, tr } from '@/lib/i18n';
import { LayerScope, useLayerZIndex } from '@/lib/layerDepth';
import { publishSharedNotebook } from '@/lib/sharedCloud';
import { isDesktopClient } from '@/lib/surface';

const RichTextEditor = lazy(() =>
  import('@/components/editor/RichTextEditor').then((m) => ({ default: m.RichTextEditor })),
);

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

/**
 * 记事本容器：搜索框下方的分组式容器，容纳多个可命名的富文本便签。
 *
 * - 标签可拖动排序（一次 RPC 整表提交，失败回滚）；
 * - 三点菜单：重命名 / 删除；删除连续三次确认；
 * - 点标签打开编辑器（向下弹出，样式与单元格弹窗一致，自动保存节拍相同）。
 */
export function NotebooksBar({
  projectId,
  onEditorOpenChange,
  embedded = false,
}: {
  projectId: number | null;
  /** 供外层容器（如全局记事本弹窗）判断是否需要阻止"点击外部关闭" */
  onEditorOpenChange?: (open: boolean) => void;
  /** 嵌入已有浮层（全局记事本 Popover）时不画独立卡片的外框/底色与内部分割线 */
  embedded?: boolean;
}) {
  const tr = usePhrase();  /** null = 全局记事本（不属于任何项目） */
  /* 卡片菜单的就地层级：与所在浮层同源，遮罩用当前层、菜单高一层 */
  const layerZ = useLayerZIndex();
  const isGlobal = projectId === null;
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const queryClient = useQueryClient();

  const listQuery = useQuery({
    queryKey: ['notebooks', uid, projectId ?? 'global'],
    queryFn: () => (isGlobal ? listGlobalNotebooks() : listNotebooks(projectId as number)),
    enabled: uid !== null && (isGlobal || Number.isFinite(projectId)),
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
  const notebooks = listQuery.data ?? [];

  const [openId, setOpenId] = useState<number | null>(null);
  const [menuId, setMenuId] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<ProjectNotebook | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ProjectNotebook | null>(null);
  const [deleteStep, setDeleteStep] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);

  const cache = (
    rows: ProjectNotebook[] | ((current: ProjectNotebook[]) => ProjectNotebook[]),
  ): void => {
    queryClient.setQueryData<ProjectNotebook[]>(
      ['notebooks', uid, projectId ?? 'global'],
      (current) => (typeof rows === 'function' ? rows(current ?? []) : rows),
    );
  };

  const add = async (): Promise<void> => {
    if (creating) return;
    setCreating(true);
    try {
      const defaultName = tr('记事本 {n}', { n: notebooks.length + 1 });
      const created = await (isGlobal
        ? createGlobalNotebook(defaultName)
        : createNotebook(projectId as number, defaultName));
      cache([...notebooks, created]);
      setOpenId(created.id);
      toast.success(tr('已创建记事本'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('创建记事本失败'));
    } finally {
      setCreating(false);
    }
  };

  const submitRename = async (): Promise<void> => {
    if (!renaming) return;
    const name = renameValue.trim();
    if (!name) return;
    try {
      const updated = await renameNotebook(renaming.id, name);
      cache(notebooks.map((n) => (n.id === updated.id ? updated : n)));
      setRenaming(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('重命名失败'));
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteNotebook(deleteTarget.id);
      cache(notebooks.filter((n) => n.id !== deleteTarget.id));
      if (openId === deleteTarget.id) setOpenId(null);
      setDeleteTarget(null);
      setDeleteStep(0);
      toast.success(tr('记事本已删除'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  const reorder = async (fromId: number, toIndex: number): Promise<void> => {
    const from = notebooks.findIndex((n) => n.id === fromId);
    if (from < 0) return;
    const next = [...notebooks];
    const [moved] = next.splice(from, 1);
    let target = toIndex;
    if (from < target) target -= 1;
    target = Math.max(0, Math.min(target, next.length));
    next.splice(target, 0, moved);
    if (next.every((n, i) => n.id === notebooks[i].id)) return;

    const before = notebooks;
    const renumbered = next.map((n, i) => ({ ...n, sort_order: i + 1 }));
    cache(renumbered);
    try {
      if (isGlobal) await reorderGlobalNotebooks(renumbered.map((n) => n.id));
      else await arrangeNotebooks(projectId as number, renumbered.map((n) => n.id));
    } catch (cause) {
      cache(before);
      toast.error(cause instanceof Error ? cause.message : tr('调整顺序失败'));
    }
  };

  const openNotebook = notebooks.find((n) => n.id === openId) ?? null;

  useEffect(() => {
    onEditorOpenChange?.(openNotebook !== null);
  }, [openNotebook, onEditorOpenChange]);

  return (
    <div data-notebooks-bar className={cn(!embedded && 'rounded-xl border border-line bg-surface')}>
      {/* 标题栏：与项目页分组容器同款；嵌入 Popover 时按浮层内边距排版 */}
      <div className={cn('flex items-center justify-between gap-2', embedded ? 'px-4 pb-1.5 pt-3' : 'px-3 py-2')}>
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-ink-2">
          <NotebookPen size={13} className="text-ink-3" />
          {isGlobal ? tr('全局记事本') : tr('项目记事本')}
          {listQuery.isPending ? (
            <Loader2 size={12} className="animate-spin text-ink-3" />
          ) : notebooks.length > 0 ? (
            <span className="text-ink-3">· {notebooks.length}</span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => void add()}
          disabled={creating}
          className="inline-flex h-7 items-center gap-1 rounded-sm border border-line-strong bg-surface px-2 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 disabled:opacity-60"
        >
          {creating ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
          {isGlobal ? tr('新建全局记事本') : tr('新建项目记事本')}
        </button>
      </div>

      <div className={cn(embedded ? 'px-4 pb-3 pt-1' : 'border-t border-line-soft px-3 py-2')}>
        {listQuery.isPending ? (
          <div className="py-1 text-[12px] text-ink-3">{tr('正在加载记事本…')}</div>
        ) : listQuery.error ? (
          <div className="rounded-md bg-danger-soft px-2.5 py-2 text-[11.5px] leading-5 text-ink-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-danger">
              <TriangleAlert size={13} />
              {tr('记事本加载失败')}
            </span>
            <p className="mt-1 text-ink-3">
              {listQuery.error instanceof Error ? listQuery.error.message : tr('未知错误')}
              {tr('—— 本地数据服务可能没有运行，请重新运行 一键启动.bat。')}
            </p>
          </div>
        ) : notebooks.length === 0 ? (
          <div className="py-1 text-[12px] text-ink-3">
            {isGlobal
              ? tr('还没有全局记事本。点右上角「新建全局记事本」创建，写在里面的内容不属于任何项目。')
              : tr('还没有项目记事本。点右上角「新建项目记事本」创建第一个，用于记录该项目的账号、地址、部署信息等。')}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {notebooks.map((notebook, index) => (
              <div key={notebook.id} className="flex items-center">
                {dragId !== null && dropAt === index ? (
                  <span data-drop-indicator className="mx-0.5 h-5 w-0.5 rounded-full bg-brand" />
                ) : null}
                <div
                  draggable
                  onDragStart={(event) => {
                    setDragId(notebook.id);
                    setDropAt(null);
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDropAt(null);
                  }}
                  onDragOver={(event) => {
                    if (dragId === null) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                    const rect = event.currentTarget.getBoundingClientRect();
                    setDropAt(event.clientX > rect.left + rect.width / 2 ? index + 1 : index);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const from = dragId;
                    setDragId(null);
                    setDropAt(null);
                    if (from !== null) void reorder(from, index + 1);
                  }}
                  className={cn(
                    'group/nb flex items-center gap-0.5 rounded-md border pl-2.5 pr-1 text-[12px] text-ink-1 transition-colors',
                    dragId === notebook.id ? 'opacity-60' : 'hover:border-line-strong',
                    openId === notebook.id ? 'border-brand bg-selected' : 'border-line bg-surface',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setOpenId(notebook.id)}
                    className="max-w-[200px] cursor-grab truncate py-1.5 active:cursor-grabbing"
                    title={notebook.name}
                  >
                    {notebook.name}
                    {notebook.content ? '' : <span className="ml-1 text-ink-3">{tr('（空）')}</span>}
                  </button>
                  <div className="relative">
                    <button
                      type="button"
                      aria-label={tr('记事本菜单：{name}', { name: notebook.name })}
                      aria-expanded={menuId === notebook.id}
                      onClick={() => setMenuId(menuId === notebook.id ? null : notebook.id)}
                      className="grid h-6 w-6 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
                    >
                      <ChevronDown size={12} />
                    </button>
                    {menuId === notebook.id ? (
                      <>
                        {/* 面板内相对层级：遮罩用当前层，菜单高一层（与 Dialog 的遮罩/内容同构） */}
                        <div className="fixed inset-0" style={{ zIndex: layerZ }} onClick={() => setMenuId(null)} />
                        <div
                          role="menu"
                          className="absolute right-0 top-7 w-32 rounded-xl border border-line bg-surface py-1.5 shadow-pop"
                          style={{ zIndex: layerZ + 1 }}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink-1 hover:bg-hover"
                            onClick={() => {
                              setMenuId(null);
                              setRenaming(notebook);
                              setRenameValue(notebook.name);
                            }}
                          >
                            {tr('重命名')}
                          </button>
                          {isGlobal ? null : (
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink-1 hover:bg-hover"
                              onClick={() => {
                                setMenuId(null);
                                void (async () => {
                                  try {
                                    await moveNotebook(notebook.id, null);
                                    cache(notebooks.filter((n) => n.id !== notebook.id));
                                    await queryClient.invalidateQueries({
                                      queryKey: ['notebooks', uid, 'global'],
                                    });
                                    if (openId === notebook.id) setOpenId(null);
                                    toast.success(tr('「{name}」已转为全局记事本', { name: notebook.name }));
                                  } catch (cause) {
                                    toast.error(cause instanceof Error ? cause.message : tr('转换失败'));
                                  }
                                })();
                              }}
                            >
                              {tr('转为全局记事本')}
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            data-notebook-action="share"
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink-1 hover:bg-hover"
                            onClick={() => {
                              setMenuId(null);
                              /* 共享池在云端：桌面客户端提交自包含快照，浏览器提交本站记事本 id */
                              const task = isDesktopClient()
                                ? publishSharedNotebook({
                                    name: notebook.name,
                                    content: notebook.content ?? '',
                                    scope: notebook.project_id ? 'project' : 'global',
                                    context: isGlobal ? tr('全局记事本') : tr('项目记事本'),
                                    notebookId: notebook.id,
                                    projectId: notebook.project_id ?? null,
                                    updatedAt: notebook.updated_at,
                                  })
                                : shareNotebook(notebook.id);
                              void task
                                .then(() => {
                                  toast.success(tr('已提交分享，平台审核通过后将在共享记事本中展示'));
                                })
                                .catch((cause: unknown) => {
                                  toast.error(cause instanceof Error ? cause.message : tr('分享失败'));
                                });
                            }}
                          >
                            {tr('分享到共享记事本')}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-danger hover:bg-danger-soft"
                            onClick={() => {
                              setMenuId(null);
                              setDeleteTarget(notebook);
                              setDeleteStep(1);
                            }}
                          >
                            {tr('删除')}
                          </button>
                        </div>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
            {dragId !== null && dropAt === notebooks.length ? (
              <span data-drop-indicator className="h-5 w-0.5 rounded-full bg-brand" />
            ) : null}
          </div>
        )}
      </div>

      {/* 重命名 */}
      {renaming ? (
        <FloatingLayer
          ariaLabel={tr('重命名记事本')}
          panelClassName="v-dialog-motion-center w-[min(360px,calc(100vw-32px))]"
          onOverlayClick={() => setRenaming(null)}
        >
          <form
            className="p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submitRename();
            }}
          >
            <div className="text-[13.5px] font-medium text-ink-1">{tr('重命名记事本')}</div>
            <input
              autoFocus
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              className="mt-3 h-9 w-full rounded-md border border-line bg-surface-2 px-3 text-[13px] text-ink-1 outline-none transition-colors focus:border-brand"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenaming(null)}
                className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                {tr('取消')}
              </button>
              <button
                type="submit"
                disabled={!renameValue.trim()}
                className="h-8 rounded-md bg-primary px-3 text-[12.5px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
              >
                {tr('保存')}
              </button>
            </div>
          </form>
        </FloatingLayer>
      ) : null}

      {/* 删除：连续三次确认，文案逐级加重 */}
      {deleteTarget ? (
        <FloatingLayer
          role="alertdialog"
          ariaLabel={tr('删除记事本：第 {step} 次确认', { step: deleteStep })}
          panelClassName="v-dialog-motion-center w-[min(400px,calc(100vw-32px))] p-4"
          onOverlayClick={() => {
            setDeleteTarget(null);
            setDeleteStep(0);
          }}
        >
          <div className="flex items-center gap-2 text-[13.5px] font-medium text-ink-1">
              <TriangleAlert
                size={15}
                className={deleteStep === 3 ? 'text-danger' : 'text-warning'}
              />
              {deleteStep === 1 && tr('删除记事本「{name}」？', { name: deleteTarget.name })}
              {deleteStep === 2 && tr('再次确认：删除后无法恢复')}
              {deleteStep === 3 && tr('最后确认：永久删除')}
            </div>
            <p className="mt-1.5 text-[12.5px] leading-5 text-ink-2">
              {deleteStep === 1 && tr('记事本里的全部内容会一并删除。')}
              {deleteStep === 2 && tr('该记事本的内容不会被移动到其他记事本，删除后无法找回。')}
              {deleteStep === 3 && tr('即将永久删除「{name}」。此操作立即生效。', { name: deleteTarget.name })}
            </p>
            <div className="mt-2 flex gap-1">
              {[1, 2, 3].map((step) => (
                <span
                  key={step}
                  className={cn(
                    'h-1 flex-1 rounded-full',
                    step <= deleteStep ? 'bg-danger' : 'bg-line',
                  )}
                />
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteStep(0);
                }}
                className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                {tr('取消')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (deleteStep < 3) {
                    setDeleteStep(deleteStep + 1);
                    return;
                  }
                  void confirmDelete();
                }}
                disabled={deleting}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium transition-colors disabled:opacity-60',
                  deleteStep === 3
                    ? 'bg-danger text-on-danger hover:opacity-90'
                    : 'bg-primary text-on-primary hover:bg-primary-hover',
                )}
              >
                {deleting ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                {deleteStep === 1 ? tr('继续') : deleteStep === 2 ? tr('继续删除') : tr('永久删除')}
              </button>
            </div>
        </FloatingLayer>
      ) : null}

      {/* 编辑器：向下弹出，样式与单元格弹窗一致 */}
      {openNotebook ? (
        <NotebookEditor
          key={openNotebook.id}
          notebook={openNotebook}
          projectId={projectId}
          onClose={() => setOpenId(null)}
          onSaved={async (updated) => {
            const saved = await updateNotebookContent(updated.id, updated.content);
            cache((current) => current.map((n) => (n.id === saved.id ? saved : n)));
          }}
          onRenamed={async (name) => {
            const renamed = await renameNotebook(openNotebook.id, name);
            cache((current) => current.map((n) => (n.id === renamed.id ? renamed : n)));
          }}
          onResized={async (size) => {
            const resized = await updateNotebookPanelSize(openNotebook.id, size);
            cache((current) => current.map((n) => (n.id === resized.id ? resized : n)));
          }}
        />
      ) : null}
    </div>
  );
}

/** 记事本编辑弹窗的默认尺寸与拖动约束（与 server/local-api.mjs 的 PANEL_SIZE_LIMITS 对齐） */
const PANEL_DEFAULT_WIDTH = 880;
const PANEL_MIN_WIDTH = 420;
const PANEL_MAX_WIDTH = 2400;
const PANEL_MIN_HEIGHT = 240;
const PANEL_MAX_HEIGHT = 2000;
/** 弹窗与视口边缘的留白：顶部 32、底部 24、左右各 16 */
const PANEL_TOP = 32;
const PANEL_BOTTOM = 24;
const PANEL_SIDE = 16;

type ResizeEdge = 'e' | 's' | 'se';

interface PanelSizeState {
  width: number | null;
  height: number | null;
}

interface ResizeSession {
  pointerId: number;
  edge: ResizeEdge;
  startX: number;
  startY: number;
  startWidth: number;
  startHeight: number;
  width: number;
  height: number;
}

interface NotebookEditorProps {
  notebook: ProjectNotebook;
  /** 所属项目；null = 全局记事本（附件存 dataDir/global/files） */
  projectId: number | null;
  onClose: () => void;
  /** 落库并同步缓存；抛错时编辑器停在「保存失败」 */
  onSaved: (notebook: ProjectNotebook) => Promise<void>;
  /** 标题内联改名：空名不提交，失败抛错由这里回滚显示 */
  onRenamed: (name: string) => Promise<void>;
  /** 拖拽调整大小后落库并同步缓存；抛错时回滚到调整前的尺寸 */
  onResized: (size: NotebookPanelSize) => Promise<void>;
}

/** 单个记事本的编辑弹窗：自动保存节拍与单元格弹窗一致（防抖 900ms / 心跳 10s / 关闭 flush）。 */
function NotebookEditor({ notebook, projectId, onClose, onSaved, onRenamed, onResized }: NotebookEditorProps) {
  /** 最新 props 走 ref：关闭流程 / 定时器 / 指针事件里读到的始终是当前值 */
  const notebookRef = useRef(notebook);
  notebookRef.current = notebook;
  const onRenamedRef = useRef(onRenamed);
  onRenamedRef.current = onRenamed;
  const onResizedRef = useRef(onResized);
  onResizedRef.current = onResized;

  /* ------------------------------------------------------------ 标题内联编辑 */
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(notebook.name);
  const [renaming, setRenaming] = useState(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleDraftRef = useRef(notebook.name);
  const editingTitleRef = useRef(false);
  const titleInflightRef = useRef<Promise<boolean> | null>(null);

  /** 进入编辑：光标放进输入框并全选，符合"点一下就能直接改"的直觉 */
  useEffect(() => {
    if (!editingTitle) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingTitle]);

  const beginEditTitle = (): void => {
    const name = notebookRef.current.name;
    titleDraftRef.current = name;
    setTitleDraft(name);
    editingTitleRef.current = true;
    setEditingTitle(true);
  };

  const cancelEditTitle = (): void => {
    editingTitleRef.current = false;
    const name = notebookRef.current.name;
    titleDraftRef.current = name;
    setTitleDraft(name);
    setEditingTitle(false);
  };

  /**
   * 提交标题：失焦 / 回车 / 关闭前 flush 共用，串行去重。
   * 空标题与未改动不提交；失败时恢复编辑态并保留草稿，返回 false 让关闭流程留在弹窗。
   */
  const flushTitle = async (): Promise<boolean> => {
    if (titleInflightRef.current) {
      const ok = await titleInflightRef.current;
      if (!ok) return false;
    }
    if (!editingTitleRef.current) return true;
    const next = titleDraftRef.current.trim();
    const current = notebookRef.current.name;
    editingTitleRef.current = false;
    setEditingTitle(false);
    if (!next || next === current) {
      titleDraftRef.current = current;
      setTitleDraft(current);
      return true;
    }
    setRenaming(true);
    const task = (async (): Promise<boolean> => {
      try {
        await onRenamedRef.current(next);
        notebookRef.current = { ...notebookRef.current, name: next };
        titleDraftRef.current = next;
        setTitleDraft(next);
        return true;
      } catch (cause) {
        // 失败：恢复编辑态与草稿，让用户看到输入并重试（不静默丢弃）
        editingTitleRef.current = true;
        titleDraftRef.current = next;
        setTitleDraft(next);
        setEditingTitle(true);
        toast.error(cause instanceof Error ? cause.message : tr('标题保存失败'));
        return false;
      } finally {
        setRenaming(false);
        titleInflightRef.current = null;
      }
    })();
    titleInflightRef.current = task;
    return task;
  };

  /* ------------------------------------------------------ 弹窗尺寸（后端持久化） */
  const [size, setSize] = useState<PanelSizeState>({
    width: notebook.panel_width ?? null,
    height: notebook.panel_height ?? null,
  });
  /** 拖动过程中的临时尺寸：只覆盖本次被拖动的维度（拖宽不固定高度） */
  const [resizing, setResizing] = useState<{ width?: number; height?: number } | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const resizeRef = useRef<ResizeSession | null>(null);
  const resizeSeqRef = useRef(0);

  /** 拖动期间锁住文本选择；卸载时兜底恢复，避免异常中断留下残留样式 */
  useEffect(
    () => () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    },
    [],
  );

  const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);
  const viewportMaxWidth = (): number =>
    Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, window.innerWidth - PANEL_SIDE * 2));
  const viewportMaxHeight = (): number =>
    Math.max(PANEL_MIN_HEIGHT, Math.min(PANEL_MAX_HEIGHT, window.innerHeight - PANEL_TOP - PANEL_BOTTOM));

  const beginResize =
    (edge: ResizeEdge) =>
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0 || !panelRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = panelRef.current.getBoundingClientRect();
      const startWidth = clamp(rect.width, PANEL_MIN_WIDTH, viewportMaxWidth());
      const startHeight = clamp(rect.height, PANEL_MIN_HEIGHT, viewportMaxHeight());
      resizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        startWidth,
        startHeight,
        width: startWidth,
        height: startHeight,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      document.body.style.userSelect = 'none';
      document.body.style.cursor =
        edge === 'e' ? 'col-resize' : edge === 's' ? 'row-resize' : 'nwse-resize';
      setResizing(
        edge === 'e'
          ? { width: startWidth }
          : edge === 's'
            ? { height: startHeight }
            : { width: startWidth, height: startHeight },
      );
    };

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const session = resizeRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;
    if (session.edge === 'e' || session.edge === 'se') {
      // 弹窗水平居中：宽度按中心对称变化，右边缘 1:1 跟随指针
      session.width = clamp(session.startWidth + dx * 2, PANEL_MIN_WIDTH, viewportMaxWidth());
    }
    if (session.edge === 's' || session.edge === 'se') {
      // 弹窗垂直居中：高度按中心对称变化，下边缘 1:1 跟随指针
      session.height = clamp(session.startHeight + dy * 2, PANEL_MIN_HEIGHT, viewportMaxHeight());
    }
    setResizing((current) => {
      const nextWidth = session.edge !== 's' ? session.width : undefined;
      const nextHeight = session.edge !== 'e' ? session.height : undefined;
      if (current && current.width === nextWidth && current.height === nextHeight) return current;
      return {
        ...(nextWidth !== undefined ? { width: nextWidth } : {}),
        ...(nextHeight !== undefined ? { height: nextHeight } : {}),
      };
    });
  };

  const finishResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const session = resizeRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    resizeRef.current = null;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    setResizing(null);

    const widthMoved = session.edge !== 's' && Math.round(session.width) !== Math.round(session.startWidth);
    const heightMoved = session.edge !== 'e' && Math.round(session.height) !== Math.round(session.startHeight);
    if (!widthMoved && !heightMoved) return;

    const previous = size;
    const next: PanelSizeState = {
      width: session.edge === 's' ? previous.width : Math.round(session.width),
      height: session.edge === 'e' ? previous.height : Math.round(session.height),
    };
    if (next.width === previous.width && next.height === previous.height) return;

    setSize(next);
    const seq = ++resizeSeqRef.current;
    void (async () => {
      try {
        await onResizedRef.current({ panel_width: next.width, panel_height: next.height });
      } catch (cause) {
        if (resizeSeqRef.current === seq) setSize(previous);
        toast.error(cause instanceof Error ? cause.message : tr('弹窗尺寸保存失败'));
      }
    })();
  };
  const [expanded, setExpanded] = useState(false);
  /** 层级按嵌套深度取：从全局记事本弹窗（Popover）里打开时要盖住它 */
  const layerZ = useLayerZIndex();
  const [draft, setDraft] = useState(notebook.content ?? '');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const editorRef = useRef<{ getHTML: () => string } | null>(null);
  const timerRef = useRef(0);
  const inflightRef = useRef<Promise<unknown> | null>(null);
  const dirtyRef = useRef(false);
  const seqRef = useRef(0);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const saveRef = useRef(onSaved);
  saveRef.current = onSaved;

  const runSave = async (): Promise<boolean> => {
    if (inflightRef.current) await inflightRef.current;
    if (!dirtyRef.current) return true;
    if (busyRef.current) {
      setSaveState('dirty');
      return false;
    }

    const source = editorRef.current?.getHTML() ?? draft;
    const normalized = normalizeRich(source);
    const seq = seqRef.current;
    dirtyRef.current = false;
    setError('');
    setSaveState('saving');

    const task = Promise.resolve(saveRef.current({ ...notebook, content: normalized }));
    inflightRef.current = task.then(
      () => undefined,
      () => undefined,
    );

    try {
      await task;
      if (seqRef.current !== seq) dirtyRef.current = true;
      setSaveState(dirtyRef.current ? 'dirty' : 'saved');
      setSavedAt(Date.now());
      return true;
    } catch (cause) {
      dirtyRef.current = true;
      setSaveState('error');
      setError(cause instanceof Error ? cause.message : tr('自动保存失败'));
      return false;
    } finally {
      inflightRef.current = null;
    }
  };
  const runSaveRef = useRef(runSave);
  runSaveRef.current = runSave;

  const scheduleSave = (): void => {
    dirtyRef.current = true;
    seqRef.current += 1;
    setSaveState('dirty');
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void runSaveRef.current();
    }, SAVE_DEBOUNCE_MS);
  };

  useEffect(() => {
    const id = window.setInterval(() => {
      if (dirtyRef.current) void runSaveRef.current();
    }, AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, []);

  const close = async (): Promise<void> => {
    // 标题可能还在编辑中（未失焦就点了弹窗外）：先提交标题，避免草稿随弹窗卸载丢失
    const titleOk = await flushTitle();
    if (!titleOk) return; // 标题保存失败：留在弹窗，草稿仍在输入框里
    window.clearTimeout(timerRef.current);
    if (busyRef.current) {
      setSaveState('saving');
      const deadline = Date.now() + 15_000;
      while (busyRef.current && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
    }
    if (inflightRef.current) await inflightRef.current.catch(() => undefined);
    if (dirtyRef.current) {
      const ok = await runSaveRef.current();
      if (!ok) return; // 保存失败留在弹窗，关掉就看不到内容了
    }
    onClose();
  };

  const closeRef = useRef(close);
  closeRef.current = close;
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;

  /**
   * Esc 关闭：
   *   · 非最大化分支由面板的 `DismissableLayer` 按全局层栈处理（子浮层打开时 Esc 只关子层）；
   *   · 最大化分支是 `FloatingLayer` 遮罩面板，沿用 window 监听。
   * 原图预览在最上层时由其捕获阶段监听独占 Esc，这里不连带关闭记事本。
   */
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || saveStateRef.current === 'saving') return;
      if (document.querySelector('[data-attachment-lightbox]')) return;
      event.preventDefault();
      void closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  /**
   * 非最大化面板的「点击外部关闭 / Esc」由 `DismissableLayer` 统一判定：
   * 它按 React 嵌套树识别通过 Portal 渲染的子浮层（表格菜单 Popover、嵌套对话框等），
   * 不再用 DOM `contains` 手写判定（那样会把子浮层内的点击误判为点击外部）。
   * 仍需保留两条业务排除：
   *   · 点在记事本容器（标签区）内 → 不关：那是切换另一个记事本；
   *   · 原图预览打开（或刚被遮罩 pointerdown 关闭）时 → 不关。
   */
  const handlePointerDownOutside: NonNullable<ComponentProps<typeof DismissableLayer>['onPointerDownOutside']> = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-notebooks-bar]')) {
      event.preventDefault();
      return;
    }
    if (isAttachmentPreviewActive()) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    void closeRef.current();
  };

  const handleEscapeKeyDown = (event: KeyboardEvent): void => {
    if (saveStateRef.current === 'saving') return;
    if (document.querySelector('[data-attachment-lightbox]')) return;
    event.preventDefault();
    void closeRef.current();
  };

  const status =
    busy
      ? tr('图片处理中…')
      : saveState === 'saving'
        ? tr('保存中…')
        : saveState === 'dirty'
          ? tr('未保存')
          : saveState === 'error'
            ? tr('保存失败')
            : saveState === 'saved' && savedAt
              ? tr('已保存 {time}', { time: new Date(savedAt).toLocaleTimeString('zh-CN', { hour12: false }) })
              : tr('自动保存');

  const panel = (
    <LayerScope>
      <>
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-1.5 pt-3">
        <div className="flex min-w-0 items-baseline gap-2">
          {editingTitle ? (
            <input
              ref={titleInputRef}
              value={titleDraft}
              onChange={(event) => {
                titleDraftRef.current = event.target.value;
                setTitleDraft(event.target.value);
              }}
              onBlur={() => void flushTitle()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void flushTitle();
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  cancelEditTitle();
                }
              }}
              aria-label={tr('记事本标题')}
              className="w-[min(320px,50vw)] rounded-sm border border-brand bg-surface-2 px-1 py-0 text-[13.5px] font-medium text-ink-1 outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={beginEditTitle}
              title={tr('点击修改标题')}
              className="-mx-1 max-w-[320px] cursor-text truncate rounded-sm px-1 text-left text-[13.5px] font-medium text-ink-1 transition-colors hover:bg-hover"
            >
              {renaming ? tr('保存中…') : notebook.name}
            </button>
          )}
          <span
            className={cn(
              'shrink-0 text-[11px]',
              saveState === 'error' ? 'text-danger' : saveState === 'saved' ? 'text-success' : 'text-ink-3',
            )}
          >
            {status}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={expanded ? tr('还原') : tr('最大化')}
            title={expanded ? tr('还原') : tr('最大化')}
            className="grid h-7 w-7 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            onClick={() => void close()}
            aria-label={tr('关闭')}
            className="grid h-7 w-7 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-4 pb-3">
        <Suspense
          fallback={
            <div className="min-h-[260px] flex-1 animate-pulse rounded-md border border-line bg-surface-2" />
          }
        >
          <RichTextEditor
            ref={editorRef}
            notebookId={notebook.id}
            projectId={projectId}
            initialHtml={toEditorHtml(draft)}
            placeholder={tr('记录账号、地址、部署信息等重要内容，自动保存')}
            minHeight={260}
            fill
            onChange={(html) => {
              setDraft(html);
              scheduleSave();
            }}
            onBusyChange={setBusy}
            onSubmit={() => void close()}
          />
        </Suspense>

        {error ? (
          <div className="mt-2 rounded-sm bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger">
            {error}
          </div>
        ) : null}
      </div>
      </>
    </LayerScope>
  );

  if (expanded) {
    return (
      <FloatingLayer
        layout="inset"
        ariaLabel={tr('编辑{name}', { name: notebook.name })}
        overlayClassName="bg-black/25"
        panelClassName="v-dialog-motion-flow"
        panelStyle={{ inset: EXPANDED_MARGIN }}
      >
        {panel}
      </FloatingLayer>
    );
  }

  // 未最大化：页面上下左右居中；宽高优先用后端记忆值，并受当前视口约束
  const panelStyle: CSSProperties = {
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    width:
      resizing?.width !== undefined
        ? resizing.width
        : size.width !== null
          ? `min(${size.width}px, calc(100vw - ${PANEL_SIDE * 2}px))`
          : `min(${PANEL_DEFAULT_WIDTH}px, calc(100vw - ${PANEL_SIDE * 2}px))`,
    height:
      resizing?.height !== undefined
        ? resizing.height
        : size.height !== null
          ? `min(${size.height}px, calc(100dvh - ${PANEL_TOP + PANEL_BOTTOM}px))`
          : undefined,
    maxHeight: `calc(100dvh - ${PANEL_TOP + PANEL_BOTTOM}px)`,
  };

  return createPortal(
    <DismissableLayer
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={tr('编辑{name}', { name: notebook.name })}
      className="v-dialog-motion-center fixed flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop"
      style={{ ...panelStyle, zIndex: layerZ }}
      onPointerDownOutside={handlePointerDownOutside}
      onEscapeKeyDown={handleEscapeKeyDown}
      onPointerMove={moveResize}
      onPointerUp={finishResize}
      onPointerCancel={finishResize}
    >
      {panel}
      {/* 透明拖拽热区：右边 / 下边 / 右下角，不改动弹窗边框与圆角 */}
      <div
        data-resize-handle="e"
        onPointerDown={beginResize('e')}
        aria-hidden
        className="absolute bottom-2 right-0 top-2 z-20 w-2 cursor-col-resize touch-none"
      />
      <div
        data-resize-handle="s"
        onPointerDown={beginResize('s')}
        aria-hidden
        className="absolute bottom-0 left-2 right-3.5 z-20 h-2 cursor-row-resize touch-none"
      />
      <div
        data-resize-handle="se"
        onPointerDown={beginResize('se')}
        aria-hidden
        className="absolute bottom-0 right-0 z-30 h-3.5 w-3.5 cursor-nwse-resize touch-none"
      />
    </DismissableLayer>,
    document.body,
  );
}
