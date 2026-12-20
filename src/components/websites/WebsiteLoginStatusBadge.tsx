import type { WebsiteLink } from '@/cloud/types';
import { tr } from '@/lib/i18n';
import { websiteLoginStatusOption } from '@/lib/websiteMeta';
import { cn } from '@/lib/utils';

/** 网站链接登录状态徽标（集合页、共享网站链接弹窗共用同一外观） */
export function WebsiteLoginStatusBadge({ value }: { value: WebsiteLink['login_status'] }) {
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
