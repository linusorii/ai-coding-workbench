import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  GripVertical,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Prompt, PromptStatus } from '@/cloud/types';
import type { PromptPatch } from '@/cloud/data';
import { downloadAttachment } from '@/cloud/attachments';
import { formatDateTime } from '@/lib/datetime';
import {
  PROMPT_STATUS_OPTIONS,
  normalizePromptStatus,
  promptStatusOption,
  promptStatusLabel,
} from '@/lib/promptStatus';
import {
  countRichImages,
  isRichEmpty,
  normalizeRich,
  richToText,
  sanitizeRich,
  toEditorHtml,
} from '@/lib/richtext';
import { AUTOSAVE_INTERVAL_MS, EXPANDED_MARGIN, SAVE_DEBOUNCE_MS } from '@/lib/autosave';
import type { RichTextEditorHandle } from '@/components/editor/RichTextEditor';

/**
 * 富文本编辑器按需加载：Tiptap 打包后约 400 kB，只有真正双击单元格时才需要，
 * 不应该拖慢详情页首屏（列表与详情根本不渲染编辑器）。
 */
const RichTextEditor = lazy(() =>
  import('@/components/editor/RichTextEditor').then((module) => ({ default: module.RichTextEditor })),
);
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';

/**
 * 提示词表格。
 *
 * 每一行是一张横向铺满的卡片（4px 间距），列宽用同一份 grid 模板。
 * 双击单元格不再就地变输入框，而是**在单元格上方浮出编辑弹窗**：
 * 标题就是列名，长文本用富文本编辑器，短字段用单行输入。
 * 这样多行内容不会把整行卡片撑高，也不会把下方几行挤走。
 */

type FieldKey = 'code' | 'status' | 'module' | 'content' | 'refined_summary' | 'tool' | 'model';

interface ColumnDef {
  key: FieldKey;
  label: string;
  placeholder: string;
  rich?: boolean;
  mono?: boolean;
  /** 枚举字段：单元格显示胶囊标签，弹窗内是选项列表（点击即保存） */
  select?: boolean;
  align?: 'left' | 'center';
}

const COLUMNS: ColumnDef[] = [
  { key: 'code', label: '编号', placeholder: '留空自动生成', mono: true },
  { key: 'status', label: '状态', placeholder: '待处理', select: true },
  { key: 'module', label: '模块', placeholder: '如 需求澄清' },
  { key: 'content', label: '提示词内容', placeholder: '粘贴或输入提示词，支持加粗、列表、代码', rich: true },
  {
    key: 'refined_summary',
    label: '提炼总结',
    placeholder: '把上面的提示词提炼成可复用的通用版本',
    rich: true,
  },
  { key: 'tool', label: '使用工具', placeholder: '如 Codex' },
  { key: 'model', label: '使用模型', placeholder: '如 GPT-6 Astra' },
];

const COLUMN_MAP = Object.fromEntries(COLUMNS.map((column) => [column.key, column])) as Record<
  FieldKey,
  ColumnDef
>;

/**
 * 列宽模板：
 *   · 编号右侧新增「状态」列（固定 88px）；
 *   · 模块列翻倍（112 → 224），便于阅读多行模块名；
 *   · 提炼总结缩到约原来的 1/3（与提示词内容按 1:4 分配剩余宽度），让出的宽度归提示词内容列。
 * # 与编号列必须固定宽度：fit-content 会按各容器自己的内容计算，表头与数据行会错位。
 */
const GRID =
  '40px 84px 88px 224px minmax(200px, 4fr) minmax(64px, 1fr) 100px 112px 136px';
const MIN_WIDTH = 1080;
const CELL_PAD_Y = 10;
/** 单元格编辑弹窗的基准宽度；模块弹窗取其三分之一（紧凑单字段） */
const PANEL_WIDTH = 880;
const COMPACT_PANEL_WIDTH = Math.round(PANEL_WIDTH / 3);

interface EditingState {
  prompt: Prompt;
  field: FieldKey;
  anchor: HTMLElement;
}

function isBlank(value: string | null | undefined): boolean {
  return !value || !value.trim();
}

function stop(event: SyntheticEvent): void {
  event.stopPropagation();
}

/* --------------------------------------------------------------- 展示型单元格 */

function CellValue({
  value,
  column,
  clamp,
  cellKey,
  onOpen,
}: {
  value: string;
  column: ColumnDef;
  clamp?: boolean;
  cellKey: string;
  onOpen: (anchor: HTMLElement) => void;
}) {
  const text = column.rich ? richToText(value) : value;
  const images = column.rich ? countRichImages(value) : 0;
  /** 层级：模块与提示词内容是一级文字；提炼总结、工具、模型、编号为二级（弱化） */
  const primaryColumn = column.key === 'module' || column.key === 'content';

  return (
    <div
      role="button"
      tabIndex={0}
      title={tr('双击编辑')}
      data-cell={cellKey}
      onDoubleClick={(event) => onOpen(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === 'F2') {
          event.preventDefault();
          onOpen(event.currentTarget);
        }
      }}
      className={cn(
        'group/cell relative flex min-h-[48px] w-full cursor-text items-start px-3 outline-none transition-colors focus-visible:bg-selected',
        column.align === 'center' && 'justify-center',
      )}
      style={{ paddingTop: CELL_PAD_Y, paddingBottom: CELL_PAD_Y }}
    >
      {column.select ? (
        <StatusBadge value={value} />
      ) : isBlank(text) && images === 0 ? (
        <span className="min-w-0 truncate text-[12px] text-ink-3">{tr(column.placeholder)}</span>
      ) : (
        <span
          className={cn(
            'min-w-0 whitespace-pre-wrap break-words text-[12.5px] leading-5',
            primaryColumn ? 'text-ink-1' : 'text-ink-2',
            column.mono && 'font-mono text-[11.5px]',
            clamp && 'line-clamp-2',
          )}
        >
          {isBlank(text) ? (
            <span className="text-ink-3">仅含 {images} 张图片</span>
          ) : (
            <>
              {text}
              {images > 0 ? <span className="ml-1 text-[11px] text-ink-3">· 含 {images} 图</span> : null}
            </>
          )}
        </span>
      )}
      <span className="pointer-events-none absolute right-2 top-2.5 opacity-0 transition-opacity group-hover/cell:opacity-100">
        <Pencil size={11} className="text-ink-3" />
      </span>
    </div>
  );
}

/** 状态胶囊：圆点 + 中文名，颜色取自既有语义 token */
function StatusBadge({ value }: { value: string }) {
  const option = promptStatusOption(value);
  return (
    <span
      data-status-badge={option.value}
      className={cn(
        'inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[11.5px] font-medium leading-none',
        option.badgeClassName,
      )}
    >
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', option.dotClassName)} />
      {tr(option.label)}
    </span>
  );
}

/* ------------------------------------------------------------- 行操作菜单 */

interface RowActionsProps {
  prompt: Prompt;
  onDetail: () => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}

interface PanelState {
  left: number;
  top: number;
}

function RowActions({ prompt, onDetail, onEdit, onDelete }: RowActionsProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<PanelState | null>(null);
  const [confirmPos, setConfirmPos] = useState<PanelState | null>(null);
  const [deleting, setDeleting] = useState(false);

  const MENU_WIDTH = 148;
  const CONFIRM_WIDTH = 216;

  const openMenu = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - 8 - MENU_WIDTH));
    const top = Math.min(rect.bottom + 4, window.innerHeight - 8 - 96);
    setMenuPos({ left, top });
    setMenuOpen(true);
  };

  const closeAll = (): void => {
    setMenuOpen(false);
    setMenuPos(null);
    setConfirmPos(null);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeAll();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  /** 二次确认贴在被点的「删除」项左侧：用该项的矩形反推左缘，缺口 8px。 */
  const openConfirm = (anchor: HTMLElement): void => {
    const rect = anchor.getBoundingClientRect();
    const preferLeft = rect.left - CONFIRM_WIDTH - 8;
    const left =
      preferLeft >= 8 ? preferLeft : Math.max(8, Math.min(rect.left, window.innerWidth - 8 - CONFIRM_WIDTH));
    setConfirmPos({ left, top: Math.max(8, rect.top - 8) });
  };

  const confirmDelete = async (): Promise<void> => {
    setDeleting(true);
    try {
      await onDelete();
      closeAll();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('删除失败'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex items-start justify-end gap-1 px-2 pb-2.5 pt-[6px]">
      <button
        type="button"
        onClick={onDetail}
        className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1"
      >
        <Eye size={13} /> {tr('详情')}
      </button>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => (menuOpen ? closeAll() : openMenu())}
        className={cn(
          'inline-flex h-7 items-center gap-1 rounded-sm px-2 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1',
          menuOpen && 'bg-surface-2 text-ink-1',
        )}
      >
        {tr('更多')}<ChevronDown size={13} />
      </button>

      {menuOpen && menuPos
        ? createPortal(
            <>
              <div className="fixed inset-0 z-[70]" onClick={closeAll} />
              <div
                role="menu"
                className="fixed z-[71] rounded-xl border border-line bg-surface py-1.5 shadow-pop"
                style={{ left: menuPos.left, top: menuPos.top, width: MENU_WIDTH }}
                onClick={stop}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-ink-1 hover:bg-hover"
                  onClick={() => {
                    setMenuOpen(false);
                    onEdit();
                  }}
                >
                  <Pencil size={13} /> {tr('编辑')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-danger hover:bg-danger-soft"
                  onClick={(event) => {
                    event.stopPropagation();
                    openConfirm(event.currentTarget);
                  }}
                >
                  <Trash2 size={13} /> {tr('删除')}
                </button>
              </div>

              {confirmPos ? (
                <>
                  <div className="fixed inset-0 z-[72]" onClick={() => setConfirmPos(null)} />
                  <div
                    role="dialog"
                    aria-label={tr('确认删除提示词')}
                    data-delete-code={prompt.code}
                    className="fixed z-[73] rounded-xl border border-line bg-surface p-3 shadow-pop"
                    style={{ left: confirmPos.left, top: confirmPos.top, width: CONFIRM_WIDTH }}
                  >
                    <div className="text-[12.5px] font-medium text-ink-1">{tr('删除这条提示词？')}</div>
                    <div className="mt-1 line-clamp-2 text-[11.5px] leading-4 text-ink-3">
                      {prompt.code} · {richToText(prompt.content).trim() || tr('（空内容）')}
                    </div>
                    <div className="mt-3 flex justify-end gap-2">
                      <button
                        type="button"
                        className="inline-flex h-7 items-center gap-1 rounded-sm border border-line-strong bg-surface px-2.5 text-[12px] text-ink-1 hover:bg-hover"
                        onClick={() => setConfirmPos(null)}
                      >
                        <X size={12} /> {tr('取消')}
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        className="inline-flex h-7 items-center gap-1 rounded-sm bg-danger px-2.5 text-[12px] font-medium text-on-danger hover:opacity-90 disabled:opacity-60"
                        onClick={() => void confirmDelete()}
                      >
                        {deleting ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                        {tr('删除')}
                      </button>
                    </div>
                  </div>
                </>
              ) : null}
            </>,
            document.body,
          )
        : null}
    </div>
  );
}

/* --------------------------------------------------------------- 单元格编辑器 */

function CellEditor({
  editing,
  onClose,
  onSave,
}: {
  editing: EditingState | null;
  onClose: () => void;
  onSave: (id: number, patch: PromptPatch) => Promise<void>;
}) {
  const [draft, setDraft] = useState('');
  /** 同步保存最新草稿：点击选项后立即关闭时，保存读到的不能是上一帧的 state */
  const draftRef = useRef('');
  const [seed, setSeed] = useState(0);
  const [error, setError] = useState('');
  /** 图片压缩中：此时不落库，等插入完成后再保存 */
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'invalid'>(
    'idle',
  );
  const [savedAt, setSavedAt] = useState<number | null>(null);
  /** 锚点上下各有多少可用高度，以及最终选哪一侧展开 */
  const [room, setRoom] = useState<{ side: 'top' | 'bottom'; avail: number } | null>(null);
  /** 最大化：脱离锚点，四边各留 44px */
  const [expanded, setExpanded] = useState(false);

  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const dirtyRef = useRef(false);
  const seqRef = useRef(0);
  const inflightRef = useRef<Promise<unknown> | null>(null);
  const timerRef = useRef(0);
  const busyRef = useRef(false);
  /** 定时器里调用最新的保存函数，避免闭包停在旧 draft 上 */
  const runSaveRef = useRef<() => Promise<boolean>>(async () => true);

  useEffect(() => {
    if (!editing) return;
    const initial = (editing.prompt[editing.field] as string | null) ?? '';
    draftRef.current = initial;
    setDraft(initial);
    setError('');
    setBusy(false);
    setSaveState('idle');
    setSavedAt(null);
    setExpanded(false);
    setSeed((value) => value + 1);
    editorRef.current = null;
    dirtyRef.current = false;
    seqRef.current = 0;
    busyRef.current = false;
    window.clearTimeout(timerRef.current);
  }, [editing]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  /**
   * 窗口一变矮，弹窗不能只顾着"向上"，得看上下哪边真的放得下：
   * 选空间大的一侧展开，并把编辑区压到剩余高度内（内部滚动），
   * 这样输入框永远在视口里，不会被裁掉。
   */
  useEffect(() => {
    if (!editing) {
      setRoom(null);
      return;
    }
    let frame = 0;
    const measure = (): void => {
      const rect = editing.anchor.getBoundingClientRect();
      const gap = 8;
      const padding = 12;
      const above = rect.top - gap - padding;
      const below = window.innerHeight - rect.bottom - gap - padding;
      const side: 'top' | 'bottom' = above >= below ? 'top' : 'bottom';
      const avail = expanded ? window.innerHeight - EXPANDED_MARGIN * 2 : Math.max(above, below);
      setRoom({ side, avail: Math.max(0, avail) });
    };
    const schedule = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [editing, expanded]);

  const virtualRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          editing ? editing.anchor.getBoundingClientRect() : new DOMRect(0, 0, 0, 0),
      },
    }),
    [editing],
  );

  /** 组装补丁；返回 null 表示当前内容不合法（例如正文被清空），这一次不落库 */
  const buildPatch = (): PromptPatch | null => {
    if (!editing) return null;
    const column = COLUMN_MAP[editing.field];
    const source = column.rich ? (editorRef.current?.getHTML() ?? draftRef.current) : draftRef.current;
    const trimmed = source.trim();

    if (column.rich) {
      const normalized = normalizeRich(source);
      // 五列全部允许为空：content 存空串（列 NOT NULL），提炼总结存 null
      return editing.field === 'content'
        ? { content: normalized ?? '' }
        : { refined_summary: normalized };
    }
    if (editing.field === 'status') return { status: normalizePromptStatus(trimmed) };
    if (editing.field === 'code') return { code: trimmed || editing.prompt.code };
    return { [editing.field]: trimmed || null } as PromptPatch;
  };

  /**
   * 落库。串行执行：上一次还没回来就等它，避免两个 PATCH 互相覆盖。
   * 返回值表示"此刻数据是否已经安全写下去了"，关闭弹窗据此决定要不要拦住。
   */
  const runSave = async (): Promise<boolean> => {
    if (!editing) return true;
    if (inflightRef.current) await inflightRef.current;

    if (!dirtyRef.current) return true;
    if (busyRef.current) {
      // 图片还在压缩，此时保存会把"还没插进去的图"永久丢掉
      setSaveState('dirty');
      return false;
    }

    const patch = buildPatch();
    if (!patch) {
      setSaveState('invalid');
      setError(editing.field === 'content' ? tr('提示词内容不能为空') : '');
      return false;
    }

    const seq = seqRef.current;
    dirtyRef.current = false;
    setError('');
    setSaveState('saving');

    const task = onSave(editing.prompt.id, patch);
    inflightRef.current = task.then(
      () => undefined,
      () => undefined,
    );

    try {
      await task;
      // 保存期间又改了：保持 dirty，稍后继续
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
  runSaveRef.current = runSave;

  /** 每次改动：标脏 + 防抖保存（连续输入只发一次请求） */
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
    if (!editing) return;
    const id = window.setInterval(() => {
      if (dirtyRef.current) void runSaveRef.current();
    }, AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [editing]);

  /**
   * 关闭：先把还没落的改动写完。
   * 失败时**留在弹窗里**并显示原因 —— 关掉再弹 toast，用户已经看不到内容了。
   */
  const close = async (): Promise<void> => {
    window.clearTimeout(timerRef.current);
    // 图片还在压缩：等它插进去再关，否则这张图就丢了（最多等 15 秒）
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
      if (!ok) return;
    }
    onClose();
  };

  const closeRef = useRef(close);
  closeRef.current = close;
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;

  /** 状态是枚举：点选即保存并关闭，失败留在弹窗显示原因 */
  const chooseStatus = (value: PromptStatus): void => {
    if (!editing) return;
    draftRef.current = value;
    setDraft(value);
    dirtyRef.current = true;
    seqRef.current += 1;
    setSaveState('dirty');
    void closeRef.current();
  };

  /** 最大化时没有 Radix 的 Esc 处理，自己补一个 */
  useEffect(() => {
    if (!editing || !expanded) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || saveStateRef.current === 'saving') return;
      event.preventDefault();
      void closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, expanded]);

  if (!editing) return null;

  const column = COLUMN_MAP[editing.field];
  /** 紧凑弹窗（基准宽度的三分之一）：模块（两行输入框）与状态（选项列表） */
  const compact = editing.field === 'module' || Boolean(column.select);
  /** 弹窗里除编辑区以外的固定高度：标题行 + 内边距 + 工具栏 */
  const chrome = column.rich ? 44 + 24 + 36 : 44 + 24;
  const avail = expanded ? Math.max(0, window.innerHeight - EXPANDED_MARGIN * 2) : room?.avail;
  const editorMax = avail ? Math.max(96, Math.round(avail - chrome)) : undefined;
  const preferred = editing.field === 'content' ? 300 : 240;
  /** 最大化时编辑区铺满面板；平时用偏好高度，空间不够就压缩 */
  const editorMin = expanded ? (editorMax ?? preferred) : editorMax ? Math.min(preferred, editorMax) : preferred;

  const status = busy
    ? tr('图片处理中…')
    : saveState === 'saving'
      ? tr('保存中…')
      : saveState === 'dirty'
        ? tr('未保存')
        : saveState === 'error'
          ? tr('保存失败')
          : saveState === 'invalid'
            ? tr('内容不能为空')
            : saveState === 'saved' && savedAt
              ? `已保存 ${new Date(savedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
              : tr('自动保存');

  const panel = (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-1.5 pt-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13.5px] font-medium text-ink-1">{tr(column.label)}</span>
          <span
            className={cn(
              'shrink-0 text-[11px]',
              saveState === 'error' || saveState === 'invalid'
                ? 'text-danger'
                : saveState === 'saved'
                  ? 'text-success'
                  : 'text-ink-3',
            )}
          >
            {status}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {editing.field === 'refined_summary' ? (
            <button
              type="button"
              onClick={() => {
                draftRef.current = editing.prompt.content;
                setDraft(editing.prompt.content);
                setSeed((value) => value + 1);
                scheduleSave();
              }}
              className="inline-flex h-7 items-center gap-1 rounded-sm border border-line-strong bg-surface px-2 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1"
            >
              <Copy size={12} /> {tr('复制原文')}
            </button>
          ) : null}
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

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {column.select ? (
          <div role="listbox" aria-label={tr('选择状态')} className="flex flex-col gap-0.5">
            {PROMPT_STATUS_OPTIONS.map((option) => {
              const active = normalizePromptStatus(draft) === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-status-option={option.value}
                  onClick={() => chooseStatus(option.value)}
                  className={cn(
                    'flex h-8 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] transition-colors',
                    active ? 'bg-selected font-medium text-ink-1' : 'text-ink-1 hover:bg-hover',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', option.dotClassName)} />
                  <span className="flex-1">{tr(option.label)}</span>
                  {active ? <Check size={13} className="shrink-0 text-brand" /> : null}
                </button>
              );
            })}
          </div>
        ) : column.rich ? (
          <Suspense
            fallback={
              <div
                className="animate-pulse rounded-md border border-line bg-surface-2"
                style={{ height: editorMin }}
              />
            }
          >
            <RichTextEditor
              ref={editorRef}
              promptId={editing.prompt.id}
              key={`${editing.prompt.id}-${editing.field}-${seed}`}
              initialHtml={toEditorHtml(draft)}
              placeholder={tr(column.placeholder)}
              minHeight={editorMin}
              maxHeight={editorMax}
              onChange={(html) => {
                draftRef.current = html;
                setDraft(html);
                scheduleSave();
              }}
              onBusyChange={setBusy}
              onSubmit={() => void close()}
            />
          </Suspense>
        ) : compact ? (
          <textarea
            autoFocus
            rows={2}
            value={draft}
            onChange={(event) => {
              draftRef.current = event.target.value;
              setDraft(event.target.value);
              scheduleSave();
            }}
            placeholder={tr(column.placeholder)}
            className="w-full resize-none rounded-md border border-line bg-surface-2 px-3 py-2 text-[13px] leading-5 text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
          />
        ) : (
          <Input
            autoFocus
            value={draft}
            onChange={(event) => {
              draftRef.current = event.target.value;
              setDraft(event.target.value);
              scheduleSave();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void close();
              }
            }}
            placeholder={tr(column.placeholder)}
            className={cn('h-10 text-[13px]', column.mono && 'font-mono text-[12px]')}
          />
        )}

        {error ? (
          <div className="mt-2 rounded-sm bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger">
            {error}
          </div>
        ) : null}
      </div>
    </>
  );

  if (expanded) {
    return createPortal(
      <div className="fixed inset-0 z-[90] bg-black/30" role="presentation">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr('编辑{column}', { column: tr(column.label) })}
          className="fixed flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop"
          style={{ inset: EXPANDED_MARGIN }}
        >
          {panel}
        </div>
      </div>,
      document.body,
    );
  }

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <PopoverAnchor virtualRef={virtualRef} />
      <PopoverContent
        side={room?.side ?? 'top'}
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="flex max-h-[calc(100dvh-24px)] flex-col overflow-hidden p-0"
        style={{
          width: `min(${compact ? COMPACT_PANEL_WIDTH : PANEL_WIDTH}px, calc(100vw - 24px))`,
        }}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (saveState === 'saving') event.preventDefault();
        }}
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------ 表格本体 */

export interface PromptTableProps {
  rows: Prompt[];
  onPatch: (id: number, patch: PromptPatch) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onDetail: (prompt: Prompt) => void;
  onEdit: (prompt: Prompt) => void;
  focusId: number | null;
  onFocusConsumed: () => void;
  rowNumber?: (prompt: Prompt) => number;
  /** 拖动调整顺序：toIndex 是"插入到 rows 的第几位"（按 drag 前的数组计） */
  onReorder?: (fromId: number, toIndex: number) => void;
  /** 搜索过滤时顺序与全量不一致，禁用拖拽避免串位 */
  reorderDisabled?: boolean;
  /** 列表底部的新增按钮（与页头右上角同一个动作） */
  onAdd?: () => void;
  adding?: boolean;
}

export function PromptTable({
  rows,
  onPatch,
  onDelete,
  onDetail,
  onEdit,
  focusId,
  onFocusConsumed,
  rowNumber,
  onReorder,
  reorderDisabled = false,
  onAdd,
  adding = false,
}: PromptTableProps) {
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const canReorder = Boolean(onReorder) && !reorderDisabled;

  /** 新增一行后自动打开「提示词内容」的编辑弹窗（锚点取刚渲染出来的单元格） */
  useEffect(() => {
    if (!focusId) return;
    const prompt = rows.find((row) => row.id === focusId);
    const anchor = document.querySelector<HTMLElement>(`[data-cell="${focusId}-content"]`);
    if (prompt && anchor) setEditing({ prompt, field: 'content', anchor });
    onFocusConsumed();
  }, [focusId, rows, onFocusConsumed]);

  return (
    <div className="overflow-x-auto pb-1">
      <div style={{ minWidth: MIN_WIDTH }}>
        <div
          data-prompt-table-header
          className="grid items-center rounded-md border border-line bg-panel py-2 text-[11px] font-medium uppercase tracking-[0.04em] text-ink-3"
          style={{ gridTemplateColumns: GRID }}
        >
          <div className="px-2 text-center">#</div>
          <div className="px-2">{tr('编号')}</div>
          <div className="px-2">{tr('状态')}</div>
          <div className="px-2">{tr('模块')}</div>
          <div className="px-2">{tr('提示词内容')}</div>
          <div className="px-2">{tr('提炼总结')}</div>
          <div className="px-2">{tr('使用工具')}</div>
          <div className="px-2">{tr('使用模型')}</div>
          <div className="px-2 text-right">{tr('操作')}</div>
        </div>

        <div className="mt-1 flex flex-col gap-1">
          {rows.map((prompt, index) => (
            <Fragment key={prompt.id}>
              {dragId !== null && dropAt === index ? (
                <div data-drop-indicator className="h-0.5 rounded-full bg-brand" />
              ) : null}
              <div
                key={prompt.id}
                data-prompt-row={prompt.id}
                className={cn(
                  'group grid items-stretch rounded-md border border-line bg-surface transition-colors hover:border-line-strong hover:bg-hover',
                  dragId === prompt.id && 'opacity-60',
                )}
                style={{ gridTemplateColumns: GRID }}
                onDragOver={
                  canReorder && dragId !== null
                    ? (event) => {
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
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        const after = event.clientY > rect.top + rect.height / 2;
                        const target = index + (after ? 1 : 0);
                        const from = dragId;
                        setDragId(null);
                        setDropAt(null);
                        if (from !== null) onReorder?.(from, target);
                      }
                    : undefined
                }
              >
                {/* 序号列同时是拖拽手柄：抓这里可以上下调整顺序 */}
                <div
                  draggable={canReorder}
                  onDragStart={
                    canReorder
                      ? (event) => {
                          setDragId(prompt.id);
                          setDropAt(null);
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', String(prompt.id));
                        }
                      : undefined
                  }
                  onDragEnd={
                    canReorder
                      ? () => {
                          setDragId(null);
                          setDropAt(null);
                        }
                      : undefined
                  }
                  title={canReorder ? tr('拖动调整顺序') : undefined}
                  className={cn(
                    'group/handle flex items-start justify-center px-2 font-mono text-[11.5px] leading-5 text-ink-3',
                    canReorder && 'cursor-grab select-none active:cursor-grabbing',
                  )}
                  style={{ paddingTop: CELL_PAD_Y + 1 }}
                >
                  <span className={canReorder ? 'group-hover/handle:hidden' : undefined}>
                    {String(rowNumber ? rowNumber(prompt) : index + 1).padStart(2, '0')}
                  </span>
                  {canReorder ? (
                    <GripVertical size={13} className="hidden text-ink-3 group-hover/handle:block" />
                  ) : null}
                </div>

                {COLUMNS.map((column) => (
                  <div key={column.key} data-col-divider className="min-w-0 border-l border-line-soft">
                    <CellValue
                      value={(prompt[column.key] as string | null) ?? ''}
                      column={column}
                      clamp={column.rich}
                      cellKey={`${prompt.id}-${column.key}`}
                      onOpen={(anchor) => setEditing({ prompt, field: column.key, anchor })}
                    />
                  </div>
                ))}

                <div data-col-divider className="min-w-0 border-l border-line-soft">
                  <RowActions
                    prompt={prompt}
                    onDetail={() => onDetail(prompt)}
                    onEdit={() => onEdit(prompt)}
                    onDelete={() => onDelete(prompt.id)}
                  />
                </div>
              </div>
            </Fragment>
          ))}
          {dragId !== null && dropAt === rows.length ? (
            <div data-drop-indicator className="h-0.5 rounded-full bg-brand" />
          ) : null}

          {onAdd ? (
            <div className="mt-3 flex items-center">
              <button
                type="button"
                onClick={onAdd}
                disabled={adding}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
              >
                {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />}
                {tr('新增提示词')}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <CellEditor editing={editing} onClose={() => setEditing(null)} onSave={onPatch} />
    </div>
  );
}

/* ------------------------------------------------------------------ 详情弹窗 */

export function PromptDetailDialog({
  prompt,
  onClose,
  onEdit,
}: {
  prompt: Prompt | null;
  onClose: () => void;
  onEdit: (prompt: Prompt) => void;
}) {
  const [copied, setCopied] = useState<'content' | 'refined' | null>(null);

  useEffect(() => {
    setCopied(null);
  }, [prompt?.id]);

  useEffect(() => {
    if (!prompt) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prompt, onClose]);

  if (!prompt) return null;

  const copy = async (text: string, which: 'content' | 'refined'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      toast.error(tr('复制失败，请手动选中文本复制'));
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/40 p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr('提示词详情')}
        className="mt-4 w-[min(920px,calc(100vw-24px))] rounded-xl border border-line bg-surface shadow-pop"
        onClick={stop}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="rounded-sm bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
                {prompt.code}
              </span>
              <span className="text-[13px] font-medium text-ink-1">{prompt.module?.trim() || tr('未分模块')}</span>
            </div>
            <div className="mt-1.5 text-[11.5px] text-ink-3">
              创建 {formatDateTime(prompt.created_at)} · 更新 {formatDateTime(prompt.updated_at)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void copy(richToText(prompt.content), 'content')}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] text-ink-1 transition-colors hover:bg-hover"
            >
              {copied === 'content' ? <Check size={13} className="text-success" /> : <Copy size={13} />}
              {copied === 'content' ? tr('已复制') : tr('复制内容')}
            </button>
            <button
              type="button"
              onClick={() => onEdit(prompt)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] text-ink-1 transition-colors hover:bg-hover"
            >
              <Pencil size={13} /> {tr('编辑')}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={tr('关闭')}
              className="grid h-8 w-8 place-items-center rounded-md text-ink-3 hover:bg-hover hover:text-ink-1"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="grid gap-4 px-5 py-4 lg:grid-cols-2">
          <section>
            <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.05em] text-ink-3">{tr('提示词内容')}</div>
            <RichView value={prompt.content} empty="（空内容）" className="max-h-[48vh]" />
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-[0.05em] text-ink-3">{tr('提炼总结')}</span>
              <button
                type="button"
                disabled={isRichEmpty(prompt.refined_summary)}
                onClick={() => void copy(richToText(prompt.refined_summary), 'refined')}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copied === 'refined' ? <Check size={12} className="text-success" /> : <Copy size={12} />}
                {copied === 'refined' ? tr('已复制') : tr('复制总结')}
              </button>
            </div>
            <RichView
              value={prompt.refined_summary}
              empty="还没有提炼总结。在表格的「提炼总结」列双击，把值得复用的版本提炼到这里。"
              className="max-h-[48vh]"
            />
          </section>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 lg:col-span-2">
            <Meta label={tr('状态')} value={promptStatusLabel(prompt.status)} />
            <Meta label={tr('使用工具')} value={prompt.tool || '—'} />
            <Meta label={tr('使用模型')} value={prompt.model || '—'} />
            <Meta label={tr('编号')} value={prompt.code} mono />
            <Meta label={tr('排序')} value={String(prompt.sort_order)} mono />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function RichView({ value, empty, className }: { value: string | null; empty: string; className?: string }) {
  if (isRichEmpty(value)) {
    return (
      <div
        className={cn(
          'rounded-md border border-line-soft bg-panel px-4 py-3 text-[12px] leading-5 text-ink-3',
          className,
        )}
      >
        {empty}
      </div>
    );
  }
  return (
    <div
      className={cn(
        'rt-view overflow-auto rounded-md border border-line-soft bg-panel px-4 py-3 text-[12.5px] text-ink-1',
        className,
      )}
      onClick={(event) => {
        const chip = (event.target as HTMLElement).closest('[data-attachment]');
        if (!chip) return;
        event.preventDefault();
        void downloadAttachment(
          Number(chip.getAttribute('data-file') ?? 0),
          chip.getAttribute('data-name') ?? tr('附件'),
        ).catch((cause) => {
          toast.error(cause instanceof Error ? cause.message : tr('附件下载失败'));
        });
      }}
      dangerouslySetInnerHTML={{ __html: sanitizeRich(toEditorHtml(value)) }}
    />
  );
}

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-md border border-line-soft bg-panel px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-[0.04em] text-ink-3">{label}</div>
      <div
        className={cn('mt-1 truncate text-[12.5px] text-ink-1', mono && 'font-mono text-[11.5px]')}
        title={value}
      >
        {value}
      </div>
    </div>
  );
}
