import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { NotebookPen } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/cloud/auth';
import { listGlobalNotebooks } from '@/cloud/data';
import { NotebooksBar } from '@/components/prompts/NotebooksBar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useI18n } from '@/lib/i18n';

/**
 * 顶栏「全局记事本」按钮与弹窗：
 *   · 按钮文案右侧显示当前全局记事本数量（与弹窗内列表同一查询键，共享缓存，不额外请求）；
 *   · 弹窗尺寸可拖动（左边缘 / 下边缘 / 左下角 / 右下角），拖动结果存 localStorage（设备级偏好）。
 *
 * 弹窗右边缘由 Radix Popover（align="end"）锚定在按钮右缘，所以宽度随左边缘向左增长、高度向下增长；
 * 右下角只改高度（右边界被锚点固定，水平方向没有可增长的空间）。
 */
const SIZE_KEY = 'promptdesk.global-notes-size';
const DEFAULT_WIDTH = 600;
const DEFAULT_HEIGHT = 164;
const MIN_WIDTH = 360;
const MAX_WIDTH = 1400;
const MIN_HEIGHT = 140;
const MAX_HEIGHT = 1600;

type Edge = 'w' | 's' | 'sw' | 'se';

interface PopoverSize {
  width: number;
  height: number;
}

interface ResizeSession {
  pointerId: number;
  edge: Edge;
  startX: number;
  startY: number;
  startWidth: number;
  startHeight: number;
  width: number;
  height: number;
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);
const viewportMaxWidth = (): number => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 24));
const viewportMaxHeight = (): number => Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, window.innerHeight - 140));

function readSize(): PopoverSize {
  try {
    const raw = JSON.parse(localStorage.getItem(SIZE_KEY) || 'null') as { width?: unknown; height?: unknown } | null;
    if (raw && Number.isFinite(Number(raw.width))) {
      const height =
        raw.height != null && Number.isFinite(Number(raw.height))
          ? clamp(Math.round(Number(raw.height)), MIN_HEIGHT, viewportMaxHeight())
          : DEFAULT_HEIGHT;
      return { width: clamp(Math.round(Number(raw.width)), MIN_WIDTH, viewportMaxWidth()), height };
    }
  } catch {
    /* 存储损坏时回退默认尺寸 */
  }
  return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
}

/** 拖动期间锁住文本选择并给全局指针光标；传空串恢复（与记事本面板同一做法） */
function setDragChrome(cursor: string): void {
  document.body.style.userSelect = cursor ? 'none' : '';
  document.body.style.cursor = cursor;
}

function writeSize(size: PopoverSize): void {
  try {
    localStorage.setItem(SIZE_KEY, JSON.stringify(size));
  } catch {
    /* 写不进去只影响「记住」，不影响本次使用 */
  }
}

export function GlobalNotebooksButton() {
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [notebookEditing, setNotebookEditing] = useState(false);
  const [size, setSize] = useState<PopoverSize>(() =>
    typeof window === 'undefined' ? { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT } : readSize(),
  );
  const [resizing, setResizing] = useState<{ width: number; height: number } | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<ResizeSession | null>(null);

  const countQuery = useQuery({
    queryKey: ['notebooks', uid, 'global'],
    queryFn: () => listGlobalNotebooks(),
    enabled: uid !== null,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
  const count = countQuery.data?.length ?? null;

  const beginResize =
    (edge: Edge) =>
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0 || !popRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = popRef.current.getBoundingClientRect();
      const startWidth = clamp(rect.width, MIN_WIDTH, viewportMaxWidth());
      const startHeight = clamp(rect.height, MIN_HEIGHT, viewportMaxHeight());
      sessionRef.current = {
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
      setDragChrome(edge === 'w' ? 'col-resize' : edge === 'sw' ? 'nesw-resize' : 'row-resize');
      setResizing({ width: startWidth, height: startHeight });
    };

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const active = sessionRef.current;
    if (!active || event.pointerId !== active.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    /* 左边缘 / 左下角：向左拖变宽（右边界锚定，向左扩展） */
    if (active.edge === 'w' || active.edge === 'sw') {
      active.width = clamp(active.startWidth - dx, MIN_WIDTH, viewportMaxWidth());
    }
    /* 下边缘 / 左下角 / 右下角：向下拖变高 */
    if (active.edge !== 'w') {
      active.height = clamp(active.startHeight + dy, MIN_HEIGHT, viewportMaxHeight());
    }
    setResizing({ width: active.width, height: active.height });
  };

  const finishResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const active = sessionRef.current;
    if (!active || event.pointerId !== active.pointerId) return;
    sessionRef.current = null;
    setDragChrome('');
    setResizing(null);
    const widthMoved = active.edge === 'w' || active.edge === 'sw';
    const moved = Math.round(active.width) !== Math.round(active.startWidth) || Math.round(active.height) !== Math.round(active.startHeight);
    if (!moved) return;
    const next: PopoverSize = {
      width: widthMoved ? Math.round(active.width) : size.width,
      height: Math.round(active.height),
    };
    if (next.width === size.width && next.height === size.height) return;
    setSize(next);
    writeSize(next);
  };

  const shownWidth = resizing?.width ?? size.width;
  const shownHeight = resizing?.height ?? size.height;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-global-notes-trigger=""
          aria-label={t.topbar.globalNotes}
          title={t.topbar.globalNotes}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 data-[state=open]:border-brand data-[state=open]:text-ink-1"
        >
          <NotebookPen size={13} />
          <span className="hidden sm:inline">{t.topbar.globalNotes}</span>
          {count !== null ? (
            <span
              data-global-notes-count=""
              className="min-w-[14px] text-center text-[11px] font-medium tabular-nums text-ink-3"
            >
              {count}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={popRef}
        data-global-notes-popover=""
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        style={{
          width: `min(${shownWidth}px, calc(100vw - 24px))`,
          height: `min(${shownHeight}px, calc(100vh - 140px))`,
        }}
        className="overflow-hidden p-0"
        onInteractOutside={(event) => {
          // 记事本编辑器是独立的居中弹窗，点它不算"离开"这个下拉
          if (notebookEditing) event.preventDefault();
        }}
        onPointerMove={moveResize}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
      >
        <div className="h-full overflow-auto">
          <NotebooksBar projectId={null} embedded onEditorOpenChange={setNotebookEditing} />
        </div>
        {/* 透明拖拽热区：左边缘 / 下边缘 / 左下角 / 右下角（右下角只调高度：右边缘被锚点固定） */}
        <div
          data-global-notes-resize="w"
          aria-hidden
          onPointerDown={beginResize('w')}
          className="absolute bottom-2 left-0 top-2 z-20 w-2 cursor-col-resize touch-none"
        />
        <div
          data-global-notes-resize="s"
          aria-hidden
          onPointerDown={beginResize('s')}
          className="absolute bottom-0 left-3 right-3 z-20 h-2 cursor-row-resize touch-none"
        />
        <div
          data-global-notes-resize="sw"
          aria-hidden
          onPointerDown={beginResize('sw')}
          className="absolute bottom-0 left-0 z-30 h-3.5 w-3.5 cursor-nesw-resize touch-none"
        />
        <div
          data-global-notes-resize="se"
          aria-hidden
          onPointerDown={beginResize('se')}
          className="absolute bottom-0 right-0 z-30 h-3.5 w-3.5 cursor-nesw-resize touch-none"
        />
      </PopoverContent>
    </Popover>
  );
}
