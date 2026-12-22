import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Search, Star } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/cloud/auth';
import {
  createCommonWebsiteLink,
  deleteWebsiteLink,
  listCommonWebsiteLinks,
  reorderCommonWebsiteLinks,
  shareWebsiteLink,
  updateWebsiteLink,
} from '@/cloud/data';
import type { WebsiteLinkPatch } from '@/cloud/data';
import type { WebsiteLink } from '@/cloud/types';
import { WebsiteLinkTable } from '@/components/websites/WebsiteLinkTable';
import { useWebsiteCollectionOptions } from '@/components/websites/useWebsiteCollectionOptions';
import { useWebsiteLinkRelocate } from '@/components/websites/useWebsiteLinkRelocate';
import { WebsiteLinkEditDialog } from '@/components/websites/WebsiteLinkEditDialog';
import { WebsiteLinkDetailDialog } from '@/components/websites/WebsiteLinkDetailDialog';
import { WebsiteCredentialDialog } from '@/components/websites/WebsiteCredentialDialog';
import { WebsiteBrowserDialog } from '@/components/websites/WebsiteBrowserDialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { embeddedWebsiteBridge } from '@/lib/desktop';
import { errorText } from '@/lib/native';
import { descRowNumber, withDescSortOrder } from '@/lib/sortOrder';
import { useI18n, usePhrase } from '@/lib/i18n';
import { openWebsiteInDefaultBrowser } from '@/lib/websiteBrowser';
import { websiteLoginStatusLabel } from '@/lib/websiteMeta';
import { publishSharedWebsiteLink } from '@/lib/sharedCloud';
import { isDesktopClient } from '@/lib/surface';

/**
 * 顶栏「常用网站链接」按钮与弹窗：
 *   · 「常用网站链接」= 用户自己的、不归属任何集合的网站链接（`collection_id = null`，
 *     与「全局记事本」`project_id = null` 同构）；不进入网站集合看板与计数。
 *   · 弹窗内复用集合详情同一套 `WebsiteLinkTable`（列结构 / 行高 / 交互完全一致），
 *     支持新增、单元格编辑、整条编辑、凭据管理、删除、拖拽排序、打开网站、分享到共享网站链接。
 */
export function CommonWebsiteLinksButton() {
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const { t } = useI18n();
  const tr = usePhrase();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<WebsiteLink[]>([]);
  const [keyword, setKeyword] = useState('');
  const [adding, setAdding] = useState(false);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [detail, setDetail] = useState<WebsiteLink | null>(null);
  const [editing, setEditing] = useState<WebsiteLink | null>(null);
  const [credentials, setCredentials] = useState<WebsiteLink | null>(null);
  const [browserLink, setBrowserLink] = useState<WebsiteLink | null>(null);

  /* 「移动到 / 复制到集合」的目标集合（与集合看板共用缓存） */
  const collections = useWebsiteCollectionOptions();
  const relocate = useWebsiteLinkRelocate({
    collectionOptions: collections,
    onMoved: async (link) => {
      setRows((current) => current.filter((row) => row.id !== link.id));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['common-website-links'] }),
        queryClient.invalidateQueries({ queryKey: ['website-collections'] }),
      ]);
    },
    onCopied: async () => {
      await queryClient.invalidateQueries({ queryKey: ['website-collections'] });
    },
  });

  const listQuery = useQuery({
    queryKey: ['common-website-links', uid],
    queryFn: listCommonWebsiteLinks,
    enabled: uid !== null,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (listQuery.data) setRows(listQuery.data);
  }, [listQuery.data]);

  const filtered = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    if (!key) return rows;
    return rows.filter((row) =>
      [websiteLoginStatusLabel(row.login_status), row.name ?? '', row.url ?? '', row.username ?? '']
        .join('\n')
        .toLowerCase()
        .includes(key),
    );
  }, [rows, keyword]);

  const numberById = useMemo(() => {
    const map = new Map<number, number>();
    rows.forEach((row, index) => map.set(row.id, descRowNumber(rows.length, index)));
    return map;
  }, [rows]);

  const patch = async (id: number, next: WebsiteLinkPatch): Promise<void> => {
    const updated = await updateWebsiteLink(id, next);
    setRows((current) => current.map((row) => (row.id === id ? updated : row)));
  };

  const remove = async (id: number): Promise<void> => {
    await deleteWebsiteLink(id);
    setRows((current) => current.filter((row) => row.id !== id));
    await queryClient.invalidateQueries({ queryKey: ['common-website-links'] });
    toast.success(tr('网站链接已删除'));
  };

  const add = async (): Promise<void> => {
    if (adding) return;
    setAdding(true);
    try {
      const maxSort = rows.reduce((max, row) => Math.max(max, row.sort_order), 0);
      const created = await createCommonWebsiteLink(maxSort + 1);
      setRows((current) => [created, ...current]);
      setKeyword('');
      setFocusId(created.id);
      toast.success(tr('已新增一行，双击单元格开始填写'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('新增失败'));
    } finally {
      setAdding(false);
    }
  };

  const reorder = async (fromId: number, toIndex: number): Promise<void> => {
    const from = rows.findIndex((row) => row.id === fromId);
    if (from < 0) return;
    const next = [...rows];
    const [moved] = next.splice(from, 1);
    let target = toIndex;
    if (from < target) target -= 1;
    target = Math.max(0, Math.min(target, next.length));
    next.splice(target, 0, moved);
    if (next.every((row, index) => row.id === rows[index].id)) return;
    const before = rows;
    const renumbered = withDescSortOrder(next);
    setRows(renumbered);
    try {
      await reorderCommonWebsiteLinks(renumbered.map((row) => row.id));
    } catch (cause) {
      setRows(before);
      toast.error(cause instanceof Error ? cause.message : tr('调整顺序失败'));
    }
  };

  const share = (link: WebsiteLink): void => {
    /* 共享池在云端：桌面客户端提交名称+网址快照（不含账号密码），浏览器提交本站链接 id */
    const task = isDesktopClient()
      ? publishSharedWebsiteLink({ name: link.name ?? null, url: link.url ?? '', linkId: link.id })
      : shareWebsiteLink(link.id);
    void task
      .then(() => {
        toast.success(tr('已提交分享，平台审核通过后将在共享网站链接中展示'));
      })
      .catch((cause: unknown) => {
        toast.error(cause instanceof Error ? cause.message : tr('分享失败'));
      });
  };

  const syncSessionStatus = (link: WebsiteLink, status: 'active' | 'expired'): void => {
    void updateWebsiteLink(link.id, { login_status: status })
      .then((updated) => {
        setRows((current) => current.map((row) => (row.id === updated.id ? updated : row)));
      })
      .catch(() => undefined);
  };

  const openEmbedded = (link: WebsiteLink): void => {
    if (!embeddedWebsiteBridge()) {
      toast.error(tr('内嵌浏览需要桌面客户端'));
      return;
    }
    setBrowserLink(link);
  };

  const openExternal = (link: WebsiteLink): void => {
    void openWebsiteInDefaultBrowser(link.url ?? '')
      .then((result) => {
        if (!result.opened) toast.error(tr('请先填写有效的网站链接'));
      })
      .catch((cause: unknown) => {
        toast.error(errorText(cause, tr('打开默认浏览器失败')));
      });
  };

  const total = listQuery.data?.length ?? rows.length;
  const dialogOpen = Boolean(detail || editing || credentials || browserLink);

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-common-links-trigger=""
            aria-label={t.topbar.commonLinks}
            title={t.topbar.commonLinks}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 data-[state=open]:border-brand data-[state=open]:text-ink-1"
          >
            <Star size={13} />
            <span className="hidden sm:inline">{t.topbar.commonLinks}</span>
            <span
              data-common-links-count=""
              className="min-w-[14px] text-center text-[11px] font-medium tabular-nums text-ink-3"
            >
              {total}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          data-common-links-popover=""
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          style={{ width: 'min(1000px, calc(100vw - 24px))' }}
          className="overflow-hidden p-0"
          onInteractOutside={(event) => {
            if (dialogOpen) event.preventDefault();
          }}
        >
          <div className="flex max-h-[min(640px,calc(100vh-140px))] flex-col">
            <div
              data-common-links-header=""
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-1">
                  <Star size={14} className="text-ink-3" />
                  {t.topbar.commonLinks}
                  <span className="text-[11px] font-normal text-ink-3">· {total}</span>
                </div>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-3">
                  {tr('不归属任何集合的常用网站链接；分享链接里保存的条目也会出现在这里。')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div className="relative w-[190px]">
                  <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
                  <input
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    placeholder={tr('搜索名称或网址')}
                    className="h-8 w-full rounded-md border border-line bg-surface-2 pl-8 pr-2.5 text-[12px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
                  />
                </div>
                <button
                  type="button"
                  data-action="add-common-website-link"
                  onClick={() => void add()}
                  disabled={adding}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
                >
                  {adding ? <Loader2 size={13} className="animate-spin" /> : <Plus size={14} />}
                  {tr('新增网站链接')}
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-3">
              {listQuery.isPending ? (
                <div className="space-y-2">
                  {[0, 1, 2].map((index) => (
                    <div key={index} className="h-[42px] animate-pulse rounded-lg border border-line bg-surface-2" />
                  ))}
                </div>
              ) : listQuery.error ? (
                <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
                  {tr('网站链接加载失败：{error}', {
                    error: listQuery.error instanceof Error ? listQuery.error.message : tr('未知错误'),
                  })}
                </div>
              ) : rows.length === 0 ? (
                <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-10 text-center">
                  <span className="grid h-11 w-11 place-items-center rounded-xl bg-surface-2 text-ink-3">
                    <Star size={18} />
                  </span>
                  <div className="text-[13px] font-medium text-ink-1">{tr('还没有常用网站链接')}</div>
                  <p className="max-w-[400px] text-[11.5px] leading-5 text-ink-3">
                    {tr('点击右上角「新增网站链接」录入，或在共享网站链接中把审核通过的条目「保存到我的常用网站链接」。')}
                  </p>
                  <button
                    type="button"
                    onClick={() => void add()}
                    disabled={adding}
                    className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
                  >
                    {adding ? <Loader2 size={13} className="animate-spin" /> : <Plus size={14} />}
                    {tr('新增第一条网站链接')}
                  </button>
                </div>
              ) : filtered.length === 0 ? (
                <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
                  {tr('没有匹配「{keyword}」的网站链接。', { keyword: keyword.trim() })}
                </div>
              ) : (
                <WebsiteLinkTable
                  rows={filtered}
                  rowNumber={(link) => numberById.get(link.id) ?? 0}
                  onPatch={patch}
                  onDelete={remove}
                  onDetail={setDetail}
                  onEdit={setEditing}
                  onCredentials={setCredentials}
                  onOpenEmbedded={openEmbedded}
                  onOpenExternal={openExternal}
                  onShare={share}
                  focusId={focusId}
                  onFocusConsumed={() => setFocusId(null)}
                  onReorder={reorder}
                  reorderDisabled={keyword.trim().length > 0}
                  currentCollectionId={null}
                  collectionOptions={collections}
                  onMove={relocate.move}
                  onDuplicate={relocate.duplicate}
                />
              )}
            </div>
          </div>

          {/* 子弹窗挂在 Popover 内容里：层级随嵌套深度自动 +1，不再靠手动补 z */}
          <WebsiteLinkDetailDialog
            link={detail}
            onClose={() => setDetail(null)}
            onEdit={(link) => {
              setDetail(null);
              setEditing(link);
            }}
          />
          <WebsiteLinkEditDialog
            link={editing}
            onClose={() => setEditing(null)}
            onSaved={(next) => setRows((current) => current.map((row) => (row.id === next.id ? next : row)))}
          />
          <WebsiteCredentialDialog
            link={credentials}
            onClose={() => setCredentials(null)}
            onSaved={(next) => setRows((current) => current.map((row) => (row.id === next.id ? next : row)))}
          />
          <WebsiteBrowserDialog
            link={browserLink}
            onClose={() => setBrowserLink(null)}
            onSessionStatus={syncSessionStatus}
          />
        </PopoverContent>
      </Popover>
    </>
  );
}
