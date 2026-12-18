import { Folder, Globe, X } from 'lucide-react';
import type { WebsiteCollection } from '@/cloud/types';
import { formatDateTime } from '@/lib/datetime';
import { fmt, useI18n } from '@/lib/i18n';

interface WebsiteCollectionInfoDialogProps {
  collection: WebsiteCollection | null;
  /** 网站链接数量（来自集合列表聚合） */
  count: number | undefined;
  /** 所属分组名；null = 未分组 */
  groupName: string | null;
  onClose: () => void;
}

/** 集合信息弹窗：集合卡片「更多 → 集合信息」，集中展示集合元数据。 */
export function WebsiteCollectionInfoDialog({
  collection,
  count,
  groupName,
  onClose,
}: WebsiteCollectionInfoDialogProps) {
  const { t } = useI18n();
  const w = t.websites;
  const i = t.websiteInfo;
  if (!collection) return null;

  const rows: Array<{ label: string; value: React.ReactNode }> = [
    {
      label: i.description,
      value: collection.description?.trim() || i.emptyDescription,
    },
    {
      label: i.links,
      value: (
        <span className="inline-flex items-center gap-1">
          <Globe size={12} className="text-ink-3" />
          {count === 1 ? i.countOne : fmt(i.countUnit, { count: String(count ?? '—') })}
        </span>
      ),
    },
    {
      label: i.group,
      value: (
        <span className="inline-flex items-center gap-1">
          <Folder size={12} className="text-ink-3" />
          {groupName ?? w.ungrouped}
        </span>
      ),
    },
    { label: i.createdAt, value: formatDateTime(collection.created_at) },
    { label: i.updatedAt, value: formatDateTime(collection.updated_at) },
  ];

  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/30 px-4" role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={fmt(i.aria, { name: collection.name })}
        data-website-collection-info=""
        className="w-full max-w-[440px] rounded-xl border border-line bg-surface p-5 shadow-pop"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[16px] font-semibold tracking-[-0.01em] text-ink-1">
              {collection.name}
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-ink-3">{collection.code}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={i.close}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            <X size={15} />
          </button>
        </div>

        <dl className="mt-4 space-y-2.5">
          {rows.map((row) => (
            <div key={row.label} className="flex items-start gap-3 text-[12.5px] leading-5">
              <dt className="w-16 shrink-0 text-ink-3">{row.label}</dt>
              <dd className="min-w-0 flex-1 break-words text-ink-1">{row.value}</dd>
            </div>
          ))}
        </dl>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
          >
            {i.close}
          </button>
        </div>
      </div>
    </div>
  );
}
