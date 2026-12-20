import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Eye, MoreHorizontal, RefreshCw, Save, Share2 } from 'lucide-react';
import { useAuth } from '@/cloud/auth';
import { saveSharedNotebookToGlobal } from '@/cloud/data';
import type { SharedNotebook } from '@/cloud/types';
import { RichContentView } from '@/components/editor/RichContentView';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatDateTime } from '@/lib/datetime';
import { useI18n, usePhrase } from '@/lib/i18n';
import { richToText } from '@/lib/richtext';
import { sharedSourceLabel } from '@/lib/sharedContent';
import { useSharedResource } from '@/lib/sharedSync';
import { isDesktopClient } from '@/lib/surface';
import { createGlobalNotebook, updateNotebookContent } from '@/cloud/data';
import { SharedCloudLoginBar } from '@/components/shared/SharedCloudLoginBar';

/**
 * 顶栏「共享记事本」按钮与弹窗：
 *   · 只展示总后台审核通过（approved）的共享记事本；内容为分享时的独立快照，用户端只读；
 *   · 右上角「同步云端数据」做增量同步（与每小时自动同步共用同一同步层）；
 *   · 卡片操作只提供「保存到我的全局记事本」「查看内容」，不提供修改/删除共享内容。
 *   · 弹窗默认宽度 860px，明显大于全局记事本（560px）。
 */
export function SharedNotebooksButton() {
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const { t } = useI18n();
  const tr = usePhrase();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<SharedNotebook | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  const { items, syncedAt, syncing, error, sync } = useSharedResource<SharedNotebook>('notebooks', uid);

  const manualSync = async (): Promise<void> => {
    try {
      const stats = await sync();
      if (stats.added === 0 && stats.updated === 0 && stats.removed === 0) {
        toast.success(tr('已是最新，没有新的共享记事本'));
      } else {
        toast.success(
          tr('同步完成：新增 {added} 条，更新 {updated} 条，移除 {removed} 条', {
            added: stats.added,
            updated: stats.updated,
            removed: stats.removed,
          }),
        );
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('同步失败'));
    }
  };

  const saveToMine = async (item: SharedNotebook): Promise<void> => {
    setSavingId(item.id);
    try {
      if (isDesktopClient()) {
        /* 桌面客户端的本地库没有这条共享记录，用快照内容在本地新建一个全局记事本 */
        const created = await createGlobalNotebook(item.name || tr('共享记事本'));
        await updateNotebookContent(created.id, item.content ?? '');
      } else {
        await saveSharedNotebookToGlobal(item.id);
      }
      await queryClient.invalidateQueries({ queryKey: ['notebooks'] });
      toast.success(tr('已保存到我的全局记事本'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('保存失败'));
    } finally {
      setSavingId(null);
    }
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-shared-notebooks-trigger=""
            aria-label={t.topbar.sharedNotes}
            title={t.topbar.sharedNotes}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 data-[state=open]:border-brand data-[state=open]:text-ink-1"
          >
            <Share2 size={13} />
            <span className="hidden sm:inline">{t.topbar.sharedNotes}</span>
            <span
              data-shared-notebooks-count=""
              className="min-w-[14px] text-center text-[11px] font-medium tabular-nums text-ink-3"
            >
              {items.length}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          data-shared-notebooks-popover=""
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          style={{ width: 'min(860px, calc(100vw - 24px))' }}
          className="overflow-hidden p-0"
        >
          <div className="flex flex-col" style={{ height: 'min(60vh, calc(100vh - 140px))' }}>
            {isDesktopClient() ? <SharedCloudLoginBar onSignedIn={() => void manualSync()} /> : null}
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line-soft px-3 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-1">
                  <Share2 size={14} className="text-ink-3" />
                  {t.topbar.sharedNotes}
                  <span className="text-[11px] font-normal text-ink-3">· {items.length}</span>
                </div>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-3">
                  {tr('平台审核通过后展示；内容为分享时的快照，只读不可修改。每小时自动更新，也可手动同步云端数据。')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {syncedAt ? (
                  <span
                    data-shared-synced-at=""
                    className="hidden text-[11px] text-ink-3 md:inline"
                    title={tr('最近同步时间')}
                  >
                    {formatDateTime(syncedAt)}
                  </span>
                ) : null}
                <button
                  type="button"
                  data-shared-sync-button=""
                  disabled={syncing}
                  onClick={() => void manualSync()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 disabled:opacity-60"
                >
                  <RefreshCw size={12} className={syncing ? 'animate-spin' : undefined} />
                  {syncing ? tr('同步中…') : tr('同步云端数据')}
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-2">
              {error ? (
                <div className="mb-2 rounded-md bg-danger-soft px-3 py-2 text-[11.5px] text-danger">
                  {tr('同步失败：{error}', { error })}
                </div>
              ) : null}
              {items.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                  <span className="grid h-11 w-11 place-items-center rounded-xl bg-surface-2 text-ink-3">
                    <Share2 size={18} />
                  </span>
                  <div className="text-[13px] font-medium text-ink-1">
                    {syncing ? tr('正在同步共享记事本…') : tr('还没有审核通过的共享记事本')}
                  </div>
                  <p className="max-w-[380px] text-[11.5px] leading-5 text-ink-3">
                    {tr('在全局记事本或项目记事本的操作菜单中点击「分享到共享记事本」，平台审核通过后会出现在这里。')}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {items.map((item) => {
                    const excerpt = richToText(item.content).replace(/\s+/g, ' ').trim();
                    return (
                      <article
                        key={item.id}
                        data-shared-notebook-card={item.id}
                        className="group flex items-start gap-2 rounded-md border border-line bg-surface px-2.5 py-2 transition-colors hover:border-line-strong hover:bg-hover"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="truncate text-[12px] font-medium text-ink-1">{item.name}</span>
                            <span
                              data-shared-source={item.source_kind}
                              className={
                                item.source_kind === 'platform'
                                  ? 'rounded-full bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand-strong'
                                  : 'rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-2'
                              }
                            >
                              {tr(sharedSourceLabel(item.source_kind))}
                            </span>
                            {item.source_context ? (
                              <span className="text-[10.5px] text-ink-3">{item.source_context}</span>
                            ) : null}
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[11.5px] leading-5 text-ink-2">
                            {excerpt || tr('（无文字内容）')}
                          </p>
                          <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-ink-3">
                            <span className="font-mono">{item.code}</span>
                            <span>{formatDateTime(item.updated_at)}</span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            data-shared-notebook-view={item.id}
                            onClick={() => setViewing(item)}
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1"
                          >
                            <Eye size={12} /> {tr('查看')}
                          </button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                data-shared-notebook-more={item.id}
                                aria-label={tr('更多操作')}
                                title={tr('更多操作')}
                                className="grid h-6 w-6 place-items-center rounded-md text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
                              >
                                <MoreHorizontal size={14} />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                              <DropdownMenuItem data-shared-notebook-action="view" onSelect={() => setViewing(item)}>
                                <Eye size={14} className="mr-2" /> {tr('查看内容')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                data-shared-notebook-action="save"
                                disabled={savingId === item.id}
                                onSelect={() => {
                                  void saveToMine(item);
                                }}
                              >
                                <Save size={14} className="mr-2" /> {tr('保存到我的全局记事本')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog
        open={viewing !== null}
        onOpenChange={(next) => {
          if (!next) setViewing(null);
        }}
      >
        <DialogContent
          data-shared-notebook-viewer=""
          className="max-h-[92vh] w-[min(880px,calc(100vw-24px))] max-w-none overflow-y-auto sm:max-w-none"
        >
          {viewing ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2 text-[16px]">
                  {viewing.name}
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] font-normal text-ink-2">
                    {tr(sharedSourceLabel(viewing.source_kind))}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-[12px] text-ink-3">
                  {viewing.code} · {viewing.source_context ?? ''} · {formatDateTime(viewing.updated_at)} ·{' '}
                  {tr('只读快照，不可修改或删除')}
                </DialogDescription>
              </DialogHeader>
              <div
                data-shared-notebook-readonly=""
                className="max-h-[64vh] overflow-auto rounded-lg border border-line bg-surface px-4 py-3"
              >
                <RichContentView value={viewing.content} />
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
