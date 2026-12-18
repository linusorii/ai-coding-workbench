import { useEffect, useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { formatBytes, getAttachmentObjectUrl } from '@/cloud/attachments';
import { tr } from '@/lib/i18n';

/** 从标签 DOM 读出的附件信息（供浮层与预览弹窗共用） */
export interface TagInfo {
  id: number;
  kind: 'image' | 'file';
  name: string;
  size: number;
  mime: string;
  path: string;
  code: string;
  rect: DOMRect;
}

function useAttachmentUrl(id: number): { url: string | null; error: string | null } {
  const [state, setState] = useState<{ id: number; url: string | null; error: string | null }>({
    id: 0,
    url: null,
    error: null,
  });
  useEffect(() => {
    let cancelled = false;
    getAttachmentObjectUrl(id)
      .then((url) => {
        if (!cancelled) setState({ id, url, error: null });
      })
      .catch((cause) => {
        if (!cancelled) {
          setState({ id, url: null, error: cause instanceof Error ? cause.message : tr('附件读取失败') });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [id]);
  if (state.id !== id) return { url: null, error: null };
  return { url: state.url, error: state.error };
}

/** 图片标签 hover 浮层：标签旁的缩略图 */
export function ImageThumb({ info }: { info: TagInfo }) {
  const { url, error } = useAttachmentUrl(info.id);
  return (
    <div
      data-attachment-hover=""
      data-hover-kind="image"
      data-file-id={info.id}
      className="w-[248px] rounded-lg border border-line bg-surface p-2 shadow-pop"
    >
      <div className="flex h-[150px] w-full items-center justify-center overflow-hidden rounded-md bg-surface-2">
        {url ? (
          <img src={url} alt={info.name} className="max-h-full max-w-full object-contain" />
        ) : error ? (
          <span className="px-2 text-center text-[11px] text-danger">{error}</span>
        ) : (
          <Loader2 size={16} className="animate-spin text-ink-3" />
        )}
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5 text-[11px] leading-4">
        <span className="min-w-0 truncate text-ink-2">{info.name}</span>
        <span className="shrink-0 text-ink-3">{formatBytes(info.size)}</span>
      </div>
    </div>
  );
}

/** 文件标签 hover 浮层：名称、类型、大小、业务编号与存储位置 */
export function FileInfoCard({ info }: { info: TagInfo }) {
  const rows: Array<{ label: string; value: string }> = [
    { label: tr('类型'), value: info.mime || '—' },
    { label: tr('大小'), value: formatBytes(info.size) },
    { label: tr('编号'), value: info.code || '—' },
    { label: tr('存储位置'), value: info.path || '—' },
  ];
  return (
    <div
      data-attachment-hover=""
      data-hover-kind="file"
      data-file-id={info.id}
      className="w-[280px] rounded-lg border border-line bg-surface p-3 shadow-pop"
    >
      <div className="flex items-start gap-2">
        <FileText size={14} className="mt-0.5 shrink-0 text-ink-3" />
        <div className="min-w-0 break-all text-[12.5px] font-medium leading-5 text-ink-1">{info.name}</div>
      </div>
      <dl className="mt-2 space-y-1 text-[11.5px] leading-4">
        {rows.map((row) => (
          <div key={row.label} className="flex items-start gap-2">
            <dt className="w-[52px] shrink-0 text-ink-3">{row.label}</dt>
            <dd className="min-w-0 flex-1 break-all text-ink-2">{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-2 border-t border-line-soft pt-1.5 text-[11px] leading-4 text-ink-3">
        {tr('点击标签打开所在文件夹并选中该文件')}
      </div>
    </div>
  );
}
