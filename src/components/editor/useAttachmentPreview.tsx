import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { FileInfoCard, ImageThumb, type TagInfo } from './AttachmentHoverCards';
import {
  markAttachmentPreviewClosed,
  markAttachmentPreviewOpened,
} from './attachmentPreviewState';
import { getAttachmentObjectUrl, revealAttachment } from '@/cloud/attachments';
import { useLayerZIndex } from '@/lib/layerDepth';
import { tr } from '@/lib/i18n';

/**
 * 附件标签的统一交互层（编辑器 / 只读详情 / 后台详情共用）。
 *
 *   · 图片标签：hover 在标签旁显示缩略图；点击打开居中的原图弹窗；
 *   · 文件标签：hover 显示文件信息（名称、类型、大小、编号、存储位置）；点击在系统文件管理器中
 *     打开所在文件夹并选中该文件；
 *   · 旧 `<span data-attachment>` 缺少 data-kind 时按 mime 推断；非法的附件 id 直接忽略。
 *
 * 通过容器事件委托工作，不依赖 React 控制标签内部 DOM（Tiptap / dangerouslySetInnerHTML 都适用）。
 */
const IMAGE_MIME = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;

function readTagInfo(element: HTMLElement): TagInfo | null {
  const id = Number(element.getAttribute('data-file') ?? 0);
  if (!Number.isFinite(id) || id <= 0) return null;
  const mime = element.getAttribute('data-mime') ?? '';
  const declaredKind = element.getAttribute('data-kind');
  const kind =
    declaredKind === 'image' || declaredKind === 'file'
      ? declaredKind
      : IMAGE_MIME.test(mime)
        ? 'image'
        : 'file';
  return {
    id,
    kind,
    name: element.getAttribute('data-name') || (element.textContent || '').trim() || tr('附件'),
    size: Number(element.getAttribute('data-size') ?? 0) || 0,
    mime,
    path: element.getAttribute('data-path') ?? '',
    code: element.getAttribute('data-code') ?? '',
    rect: element.getBoundingClientRect(),
  };
}

/** 浮层靠标签旁边显示：优先右侧，其次左侧，最后上下方；始终夹在视口内 */
function placeBeside(rect: DOMRect, width: number, height: number): { left: number; top: number } {
  const margin = 8;
  const gap = 10;
  const maxX = Math.max(margin, window.innerWidth - width - margin);
  const maxY = Math.max(margin, window.innerHeight - height - margin);
  const clampY = (value: number): number => Math.min(Math.max(value, margin), maxY);

  const right = rect.right + gap;
  if (right <= maxX) {
    return { left: Math.max(margin, right), top: clampY(rect.top + rect.height / 2 - height / 2) };
  }
  const left = rect.left - width - gap;
  if (left >= margin) {
    return { left, top: clampY(rect.top + rect.height / 2 - height / 2) };
  }
  const centered = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, margin), maxX);
  const above = rect.top - height - gap;
  if (above >= margin) return { left: centered, top: above };
  return { left: centered, top: Math.min(rect.bottom + gap, maxY) };
}

interface LightboxState {
  info: TagInfo;
  url: string | null;
}

export function useAttachmentPreview() {
  /* 缩略图与信息卡是浮层：层级按所在嵌套深度取（编辑器弹窗里要比弹窗高一层） */
  const layerZ = useLayerZIndex();
  const [hover, setHover] = useState<TagInfo | null>(null);
  const [preview, setPreview] = useState<LightboxState | null>(null);
  const hoverElementRef = useRef<HTMLElement | null>(null);

  const clearHover = useCallback(() => {
    hoverElementRef.current = null;
    setHover(null);
  }, []);

  /** 内容滚动/窗口变化时浮层位置会失效，直接收起 */
  useEffect(() => {
    if (!hover) return;
    window.addEventListener('scroll', clearHover, true);
    window.addEventListener('resize', clearHover);
    return () => {
      window.removeEventListener('scroll', clearHover, true);
      window.removeEventListener('resize', clearHover);
    };
  }, [hover, clearHover]);

  /**
   * 原图预览是最上层弹窗：
   *   · Esc 在 window 捕获阶段独占处理并阻止继续传播 —— 下层 Radix Dialog / 自建记事本与详情弹窗
   *     的 Esc 监听都不会收到，只关闭预览；
   *   · 同时登记活跃状态，供自建弹窗的「点击外部关闭」识别预览遮罩点击。
   */
  const previewOpen = preview !== null;
  useEffect(() => {
    if (!previewOpen) return;
    markAttachmentPreviewOpened();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      markAttachmentPreviewClosed();
    };
  }, [previewOpen]);

  const onMouseOver = (event: ReactMouseEvent<HTMLElement>): void => {
    const element = (event.target as HTMLElement).closest<HTMLElement>('[data-attachment]');
    if (!element) return;
    if (hoverElementRef.current === element) return;
    const info = readTagInfo(element);
    if (!info) return;
    hoverElementRef.current = element;
    setHover(info);
  };

  const onMouseOut = (event: ReactMouseEvent<HTMLElement>): void => {
    const element = hoverElementRef.current;
    if (!element) return;
    const related = event.relatedTarget as Node | null;
    if (related && element.contains(related)) return;
    clearHover();
  };

  const openPreview = (info: TagInfo): void => {
    setPreview({ info, url: null });
    getAttachmentObjectUrl(info.id)
      .then((url) => {
        setPreview((current) => (current && current.info.id === info.id ? { ...current, url } : current));
      })
      .catch((cause) => {
        const message = cause instanceof Error ? cause.message : tr('附件读取失败');
        toast.error(message);
        setPreview((current) => (current && current.info.id === info.id ? null : current));
      });
  };

  const onClick = (event: ReactMouseEvent<HTMLElement>): void => {
    const element = (event.target as HTMLElement).closest<HTMLElement>('[data-attachment]');
    if (!element) return;
    const info = readTagInfo(element);
    if (!info) return;
    // 标签本质是链接：无论图片还是文件都先阻止默认跳转
    event.preventDefault();
    event.stopPropagation();
    if (info.kind === 'image') {
      clearHover();
      openPreview(info);
      return;
    }
    // 文件标签：打开所在文件夹并选中该文件（定位由本地宿主完成）
    clearHover();
    revealAttachment(info.id).catch((cause) => {
      toast.error(cause instanceof Error ? cause.message : tr('打开所在文件夹失败'));
    });
  };

  const containerProps = {
    onMouseOver,
    onMouseOut,
    onClick,
  };

  const hoverPosition = hover
    ? placeBeside(hover.rect, hover.kind === 'image' ? 248 : 280, hover.kind === 'image' ? 190 : 168)
    : null;

  const overlay = (
    <>
      {hover && hoverPosition
        ? createPortal(
            <div
              className="pointer-events-none fixed"
              style={{ left: hoverPosition.left, top: hoverPosition.top, zIndex: layerZ }}
            >
              {hover.kind === 'image' ? <ImageThumb info={hover} /> : <FileInfoCard info={hover} />}
            </div>,
            document.body,
          )
        : null}

      <Dialog
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        {preview ? (
          <DialogContent
            showCloseButton={false}
            data-attachment-lightbox=""
            overlayClassName="bg-black/70"
            className="flex max-h-[calc(100dvh-24px)] w-auto max-w-[94vw] flex-col gap-0 overflow-hidden rounded-xl border border-line bg-surface p-0 shadow-pop sm:max-w-[94vw]"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line-soft px-3.5 py-2.5">
              <div className="min-w-0">
                <DialogTitle className="truncate text-[13px] font-medium text-ink-1">
                  {preview.info.name}
                </DialogTitle>
                <DialogDescription className="sr-only">{tr('查看原图')}</DialogDescription>
              </div>
              <button
                type="button"
                autoFocus
                onClick={() => setPreview(null)}
                aria-label={tr('关闭原图预览')}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
              >
                <X size={15} />
              </button>
            </div>
            <div className="flex min-h-[160px] min-w-[280px] items-center justify-center overflow-auto bg-surface-2 p-3">
              {preview.url ? (
                <img
                  data-lightbox-image=""
                  src={preview.url}
                  alt={preview.info.name}
                  className="block max-h-[78vh] max-w-[88vw] object-contain"
                />
              ) : (
                <Loader2 size={18} className="animate-spin text-ink-3" />
              )}
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );

  return { containerProps, overlay };
}
