import { useRef } from 'react';
import { toast } from 'sonner';
import { clipboardErrorText, copyRichSelection, reportClipboardCopy } from '@/lib/clipboard';
import { sanitizeRich, toEditorHtml } from '@/lib/richtext';
import { cn } from '@/lib/utils';
import { useAttachmentPreview } from './useAttachmentPreview';

/**
 * 只读富文本区（项目详情 / 后台详情共用）。
 *
 * 除附件 hover/点击交互外，还负责复制出口：选区里的图片与文件在写入剪贴板前物化为
 * 自包含内容（图片内联 data URL + 系统位图），否则目标应用只能拿到附件文件名。
 * 与 `RichTextEditor` 共用 `@/lib/clipboard` 的同一条链路，两处行为一致。
 */
export function RichContentView({ value, className }: { value: string | null; className?: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { containerProps, overlay } = useAttachmentPreview();

  return (
    <>
      <div
        ref={ref}
        className={cn('rt-view', className)}
        {...containerProps}
        onCopy={() => {
          void copyRichSelection(ref.current)
            .then((payload) => {
              if (payload) reportClipboardCopy(payload);
            })
            .catch((cause) => toast.error(clipboardErrorText(cause)));
        }}
        dangerouslySetInnerHTML={{ __html: sanitizeRich(toEditorHtml(value)) }}
      />
      {overlay}
    </>
  );
}
