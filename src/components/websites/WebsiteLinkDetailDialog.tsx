import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, KeyRound, Link2, Pencil, X } from 'lucide-react';
import { toast } from 'sonner';
import type { WebsiteLink } from '@/cloud/types';
import { formatDateTime } from '@/lib/datetime';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  PASSWORD_MASK,
  websiteCategoryLabel,
  websiteLinkDisplayName,
  websiteLoginStatusOption,
} from '@/lib/websiteMeta';

/** 网站链接详情弹窗（更多 → 详情）：与提示词详情同一套居中 / 层级 / 关闭交互。 */
export function WebsiteLinkDetailDialog({
  link,
  onClose,
  onEdit,
}: {
  link: WebsiteLink | null;
  onClose: () => void;
  onEdit: (link: WebsiteLink) => void;
}) {
  const [copiedFor, setCopiedFor] = useState<number | null>(null);
  const copied = link ? copiedFor === link.id : false;

  useEffect(() => {
    if (!link) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[data-website-browser]')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [link, onClose]);

  if (!link) return null;

  const status = websiteLoginStatusOption(link.login_status);
  const copyUrl = async (): Promise<void> => {
    if (!link.url) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopiedFor(link.id);
      window.setTimeout(() => setCopiedFor((current) => (current === link.id ? null : current)), 1600);
    } catch {
      toast.error(tr('复制失败，请手动选中文本复制'));
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[80] overflow-y-auto bg-black/40 p-3 sm:p-6"
      onClick={onClose}
      role="presentation"
    >
      <div className="flex min-h-full items-center justify-center">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr('网站链接详情')}
          data-website-detail-dialog=""
          className="w-[min(880px,calc(100vw-24px))] rounded-xl border border-line bg-surface shadow-pop"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-status-badge={status.value}
                  className={cn(
                    'inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[11.5px] font-medium leading-none',
                    status.badgeClassName,
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', status.dotClassName)} />
                  {tr(status.label)}
                </span>
                <span className="truncate text-[14px] font-medium text-ink-1">
                  {websiteLinkDisplayName(link)}
                </span>
              </div>
              <div className="mt-1.5 text-[11.5px] text-ink-3">
                {link.code} · {websiteCategoryLabel(link.category)} ·{' '}
                {tr('创建 {time}', { time: formatDateTime(link.created_at) })} ·{' '}
                {tr('更新 {time}', { time: formatDateTime(link.updated_at) })}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!link.url}
                onClick={() => void copyUrl()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] text-ink-1 transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
                {copied ? tr('已复制') : tr('复制网址')}
              </button>
              <button
                type="button"
                onClick={() => onEdit(link)}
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

          <div className="grid gap-4 px-5 py-4 lg:grid-cols-[1.4fr_1fr]">
            <section className="space-y-4">
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.05em] text-ink-3">
                  <Link2 size={12} /> {tr('网站链接')}
                </div>
                <div
                  data-detail-url=""
                  className="break-all rounded-md border border-line-soft bg-panel px-4 py-3 font-mono text-[12px] leading-5 text-ink-1"
                >
                  {link.url || <span className="font-sans text-ink-3">{tr('未填写网站链接')}</span>}
                </div>
              </div>

              <div>
                <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.05em] text-ink-3">{tr('标签')}</div>
                {link.tags.length === 0 ? (
                  <div className="rounded-md border border-line-soft bg-panel px-4 py-3 text-[12px] text-ink-3">
                    {tr('还没有标签')}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 rounded-md border border-line-soft bg-panel px-4 py-3">
                    {link.tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex h-6 items-center rounded-pill bg-surface-2 px-2 text-[12px] text-ink-1"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section>
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.05em] text-ink-3">
                <KeyRound size={12} /> {tr('账号密码')}
              </div>
              <div className="space-y-2 rounded-md border border-line-soft bg-panel px-4 py-3 text-[12.5px]">
                <div className="flex items-start gap-2">
                  <span className="w-12 shrink-0 text-ink-3">{tr('账号')}</span>
                  <span className="min-w-0 flex-1 break-all text-ink-1" data-detail-username="">
                    {link.username || <span className="text-ink-3">{tr('未设置')}</span>}
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="w-12 shrink-0 text-ink-3">{tr('密码')}</span>
                  <span className="min-w-0 flex-1 break-all font-mono text-[12px] text-ink-1" data-detail-password="">
                    {link.password ? PASSWORD_MASK : <span className="font-sans text-ink-3">{tr('未设置')}</span>}
                  </span>
                </div>
              </div>
              <p className="mt-2 text-[11.5px] leading-4 text-ink-3">
                {tr('密码默认遮罩；双击表格的「账号密码」列可查看或修改。')}
              </p>
            </section>

            <div className="grid grid-cols-2 gap-3 lg:col-span-2 sm:grid-cols-4">
              <Meta label={tr('编号')} value={link.code} mono />
              <Meta label={tr('分类')} value={websiteCategoryLabel(link.category)} />
              <Meta label={tr('登录状态')} value={tr(websiteLoginStatusOption(link.login_status).label)} />
              <Meta label={tr('排序')} value={String(link.sort_order)} mono />
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-md border border-line-soft bg-panel px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-[0.04em] text-ink-3">{label}</div>
      <div className={cn('mt-1 truncate text-[12.5px] text-ink-1', mono && 'font-mono text-[11.5px]')} title={value}>
        {value}
      </div>
    </div>
  );
}
