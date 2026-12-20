import { useAuth } from '@/cloud/auth';
import { SHARED_SYNC_INTERVAL_MS, useHourlySharedSync } from '@/lib/sharedSync';

/**
 * 应用壳里的共享内容自动同步观察者：
 *   · 登录后每小时对「共享记事本」「共享网站链接」做一次增量同步（缓存过期或无缓存时立即同步一次）；
 *   · 只负责调度，同步逻辑与弹窗里的「同步云端数据」共用 `src/lib/sharedSync.ts`；
 *   · data 属性把真实定时周期暴露给端到端验收，避免用长等待来验证定时器。
 */
export function SharedSyncWatcher() {
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  useHourlySharedSync(uid);
  return (
    <span
      hidden
      data-shared-sync-watcher=""
      data-shared-sync-interval={String(SHARED_SYNC_INTERVAL_MS)}
    />
  );
}
