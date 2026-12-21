import { useState } from 'react';
import { toast } from 'sonner';
import type { WebsiteLink } from '@/cloud/types';
import { duplicateWebsiteLink, moveWebsiteLink } from '@/cloud/data';
import { tr } from '@/lib/i18n';
import type { WebsiteCollectionOption } from './useWebsiteCollectionOptions';

/**
 * 网站链接的「移动 / 复制到指定位置」（集合详情页与常用链接弹窗共用）。
 *
 * 两者的差别只在「本列表要不要变」：移动后该行已不属于当前列表（由调用方移除），
 * 复制只影响目标位置。目标 `null` 表示常用网站链接。
 * 并发保护：同一时刻只允许一条在迁移，避免连点造成同一行被移动两次。
 */
export function useWebsiteLinkRelocate({
  collectionOptions,
  onMoved,
  onCopied,
}: {
  collectionOptions: WebsiteCollectionOption[];
  onMoved: (link: WebsiteLink, target: number | null) => void | Promise<void>;
  onCopied?: (link: WebsiteLink, target: number | null) => void | Promise<void>;
}) {
  const [pendingId, setPendingId] = useState<number | null>(null);

  const targetLabel = (target: number | null): string =>
    target === null
      ? tr('常用网站链接')
      : (collectionOptions.find((option) => option.id === target)?.name ?? tr('目标集合'));

  const run = async (link: WebsiteLink, target: number | null, mode: 'move' | 'duplicate'): Promise<void> => {
    if (pendingId !== null) return;
    setPendingId(link.id);
    try {
      if (mode === 'move') {
        const updated = await moveWebsiteLink(link.id, target);
        await onMoved(updated, target);
        toast.success(tr('已移动到「{target}」', { target: targetLabel(target) }));
      } else {
        const created = await duplicateWebsiteLink(link.id, target);
        await onCopied?.(created, target);
        toast.success(tr('已复制到「{target}」', { target: targetLabel(target) }));
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('操作失败'));
    } finally {
      setPendingId(null);
    }
  };

  return {
    /** 正在迁移的行 id（用于禁用入口，避免重复提交） */
    pendingId,
    move: (link: WebsiteLink, target: number | null): void => void run(link, target, 'move'),
    duplicate: (link: WebsiteLink, target: number | null): void => void run(link, target, 'duplicate'),
  };
}
