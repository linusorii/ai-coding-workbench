import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AppWindow,
  ChevronDown,
  ExternalLink,
  Globe,
  KeyRound,
  MoreHorizontal,
  RefreshCw,
  Save,
  Share2,
} from 'lucide-react';
import { useAuth } from '@/cloud/auth';
import { saveSharedWebsiteLinkToCommon } from '@/cloud/data';
import type { SharedWebsiteLink, WebsiteLink } from '@/cloud/types';
import { WebsiteBrowserDialog } from '@/components/websites/WebsiteBrowserDialog';
import { WEBSITE_LINK_CELL_PAD_Y, WEBSITE_LINK_GRID, WEBSITE_LINK_HEADERS } from '@/components/websites/websiteLinkLayout';
import { WebsiteLoginStatusBadge } from '@/components/websites/WebsiteLoginStatusBadge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatDateTime } from '@/lib/datetime';
import { embeddedWebsiteBridge } from '@/lib/desktop';
import { useI18n, usePhrase } from '@/lib/i18n';
import { sharedSourceLabel } from '@/lib/sharedContent';
import { useSharedResource } from '@/lib/sharedSync';
import { errorText } from '@/lib/native';
import { openWebsiteInDefaultBrowser } from '@/lib/websiteBrowser';
import { PASSWORD_MASK, validWebsiteUrl, websiteLinkDisplayName } from '@/lib/websiteMeta';
import { cn } from '@/lib/utils';

/**
 * 顶栏「共享网站链接」按钮与弹窗：
 *   · 只展示总后台审核通过的共享网站链接；列结构与集合详情网站链接表一致
 *     （直接复用 `WEBSITE_LINK_GRID` / `WEBSITE_LINK_HEADERS` / 状态徽标，保证视觉不漂移）；
 *   · 只读：无编辑、无删除入口；账号密码只显示掩码；
 *   · 操作列：打开网站（直接打开 / 默认浏览器）、保存到我的常用网站链接；
 *   · 右上角「同步云端数据」增量同步，每小时自动同步由应用壳 watcher 负责。
 */
export function SharedWebsiteLinksButton() {
  const { session } = useAuth();
  const uid = session?.user.id ?? null;
  const { t } = useI18n();
  const tr = usePhrase();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [savingId, setSavingId] = useState<number | null>(null);
  const [browserLink, setBrowserLink] = useState<WebsiteLink | null>(null);
  const { items, syncedAt, syncing, error, sync } = useSharedResource<SharedWebsiteLink>('websiteLinks', uid);

  const filtered = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    if (!key) return items;
    return items.filter((item) =>
      [item.name ?? '', item.url ?? '', item.username ?? '', item.source_collection_name ?? '', item.code]
        .join('\n')
        .toLowerCase()
        .includes(key),
    );
  }, [items, keyword]);

  const manualSync = async (): Promise<void> => {
    try {
      const stats = await sync();
      if (stats.added === 0 && stats.updated === 0 && stats.removed === 0) {
        toast.success(tr('已是最新，没有新的共享网站链接'));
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

  const saveToMine = async (item: SharedWebsiteLink): Promise<void> => {
    setSavingId(item.id);
    try {
      await saveSharedWebsiteLinkToCommon(item.id);
      await queryClient.invalidateQueries({ queryKey: ['common-website-links'] });
      toast.success(tr('已保存到我的常用网站链接'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('保存失败'));
    } finally {
      setSavingId(null);
    }
  };

  const openExternal = (item: SharedWebsiteLink): void => {
    void openWebsiteInDefaultBrowser(item.url ?? '')
      .then((result) => {
        if (!result.opened) toast.error(tr('请先填写有效的网站链接'));
      })
      .catch((cause: unknown) => {
        toast.error(errorText(cause, tr('打开默认浏览器失败')));
      });
  };

  const openEmbedded = (item: SharedWebsiteLink): void => {
    if (!item.url) {
      toast.error(tr('请先填写有效的网站链接'));
      return;
    }
    if (!embeddedWebsiteBridge()) {
      toast.error(tr('内嵌浏览需要桌面客户端'));
      return;
    }
    const pseudo: WebsiteLink = {
      id: -item.id,
      did: item.did,
      code: item.code,
      owner_id: 'shared',
      collection_id: 0,
      login_status: item.login_status,
      name: item.name,
      url: item.url,
      username: item.username,
      password: item.password,
      sort_order: 0,
      created_at: item.created_at,
      updated_at: item.updated_at,
    };
    setBrowserLink(pseudo);
  };

  const canEmbed = Boolean(embeddedWebsiteBridge());

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-shared-links-trigger=""
            aria-label={t.topbar.sharedLinks}
            title={t.topbar.sharedLinks}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[12px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 data-[state=open]:border-brand data-[state=open]:text-ink-1"
          >
            <Share2 size={13} />
            <span className="hidden sm:inline">{t.topbar.sharedLinks}</span>
            <span
              data-shared-links-count=""
              className="min-w-[14px] text-center text-[11px] font-medium tabular-nums text-ink-3"
            >
              {items.length}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          data-shared-links-popover=""
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          style={{ width: 'min(1040px, calc(100vw - 24px))' }}
          className="overflow-hidden p-0"
        >
          <div className="flex max-h-[min(640px,calc(100vh-140px))] flex-col">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line-soft px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-ink-1">
                  <Share2 size={14} className="text-ink-3" />
                  {t.topbar.sharedLinks}
                  <span className="text-[11px] font-normal text-ink-3">· {items.length}</span>
                </div>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-3">
                  {tr('平台审核通过后展示；只读快照，不可修改或删除；可保存到我的常用网站链接。每小时自动更新。')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {syncedAt ? (
                  <span data-shared-links-synced-at="" className="hidden text-[11px] text-ink-3 md:inline" title={tr('最近同步时间')}>
                    {formatDateTime(syncedAt)}
                  </span>
                ) : null}
                <button
                  type="button"
                  data-shared-links-sync-button=""
                  disabled={syncing}
                  onClick={() => void manualSync()}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1 disabled:opacity-60"
                >
                  <RefreshCw size={12} className={syncing ? 'animate-spin' : undefined} />
                  {syncing ? tr('同步中…') : tr('同步云端数据')}
                </button>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 border-b border-line-soft px-4 py-2">
              <div className="relative w-[220px]">
                <input
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder={tr('搜索名称、网址或来源')}
                  className="h-8 w-full rounded-md border border-line bg-surface-2 px-2.5 text-[12px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
                />
              </div>
              <span className="text-[11px] text-ink-3">
                {tr('共 {count} 条共享网站链接', { count: items.length })}
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-3">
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
                    {syncing ? tr('正在同步共享网站链接…') : tr('还没有审核通过的共享网站链接')}
                  </div>
                  <p className="max-w-[420px] text-[11.5px] leading-5 text-ink-3">
                    {tr('在你的网站链接集合或常用网站链接的操作菜单中点击「分享到共享网站链接」，平台审核通过后会出现在这里。')}
                  </p>
                </div>
              ) : filtered.length === 0 ? (
                <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
                  {tr('没有匹配「{keyword}」的共享网站链接。', { keyword: keyword.trim() })}
                </div>
              ) : (
                <div className="min-w-0 pb-1">
                  <div
                    data-shared-links-header=""
                    className="grid items-center rounded-md border border-line bg-panel py-2 text-[11px] font-medium uppercase tracking-[0.04em] text-ink-3"
                    style={{ gridTemplateColumns: WEBSITE_LINK_GRID }}
                  >
                    {WEBSITE_LINK_HEADERS.map((header) => (
                      <div
                        key={header.key}
                        className={cn('min-w-0 px-2', header.center && 'text-center', header.right && 'text-right')}
                      >
                        {tr(header.label)}
                      </div>
                    ))}
                  </div>
                  <div className="mt-1 flex flex-col gap-1">
                    {filtered.map((item, index) => {
                      const openUrl = validWebsiteUrl(item.url);
                      const cellStyle = { paddingTop: WEBSITE_LINK_CELL_PAD_Y, paddingBottom: WEBSITE_LINK_CELL_PAD_Y };
                      return (
                        <div
                          key={item.id}
                          data-shared-link-row={item.id}
                          className="group grid items-stretch rounded-md border border-line bg-surface transition-colors hover:border-line-strong hover:bg-hover"
                          style={{ gridTemplateColumns: WEBSITE_LINK_GRID }}
                        >
                          <div
                            className="flex items-center justify-center px-2 font-mono text-[11.5px] leading-4 text-ink-3"
                            style={cellStyle}
                          >
                            {String(filtered.length - index).padStart(2, '0')}
                          </div>
                          <div className="min-w-0 border-l border-line-soft" style={cellStyle}>
                            <div className="flex min-h-[32px] items-center px-3">
                              <WebsiteLoginStatusBadge value={item.login_status} />
                            </div>
                          </div>
                          <div className="min-w-0 border-l border-line-soft" style={cellStyle}>
                            <div className="flex min-h-[32px] min-w-0 flex-col justify-center px-3 py-0.5">
                              <span className="block truncate text-[12.5px] leading-4 text-ink-1">
                                {websiteLinkDisplayName(item)}
                              </span>
                              <span className="mt-0.5 flex items-center gap-1 truncate text-[10px] leading-3 text-ink-3">
                                <span data-shared-link-source={item.source_kind}>{tr(sharedSourceLabel(item.source_kind))}</span>
                                <span>·</span>
                                <span className="truncate">{item.source_collection_name || tr('平台分享')}</span>
                              </span>
                            </div>
                          </div>
                          <div className="min-w-0 border-l border-line-soft" style={cellStyle}>
                            <div className="flex min-h-[32px] items-center px-3">
                              {openUrl ? (
                                <a
                                  href={openUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={openUrl}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    openEmbedded(item);
                                  }}
                                  className="block truncate text-[12px] leading-4 text-ink-2 underline-offset-2 hover:text-ink-1 hover:underline"
                                >
                                  {openUrl}
                                </a>
                              ) : (
                                <span className="block truncate text-[12px] leading-4 text-ink-3">—</span>
                              )}
                            </div>
                          </div>
                          <div className="min-w-0 border-l border-line-soft" style={cellStyle}>
                            <div className="flex min-h-[32px] min-w-0 items-center px-3">
                              {item.username || item.password ? (
                                <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                                  <span className="min-w-0 truncate text-[12px] leading-4 text-ink-1">
                                    {item.username || <span className="text-ink-3">{tr('未填写账号')}</span>}
                                  </span>
                                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] leading-4 text-ink-3">
                                    <KeyRound size={11} className="shrink-0" />
                                    {item.password ? (
                                      <span className="font-mono">{PASSWORD_MASK}</span>
                                    ) : (
                                      <span>{tr('未设置密码')}</span>
                                    )}
                                  </span>
                                </div>
                              ) : (
                                <span className="block truncate text-[12px] leading-4 text-ink-3">—</span>
                              )}
                            </div>
                          </div>
                          <div className="min-w-0 border-l border-line-soft" style={cellStyle}>
                            <div className="flex min-h-[32px] items-center justify-end gap-1 px-2">
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button
                                    type="button"
                                    data-shared-open-website={item.id}
                                    disabled={!openUrl}
                                    title={openUrl ? tr('打开网站') : tr('请先填写有效的网站链接')}
                                    className="inline-flex h-6 items-center gap-1 rounded-sm border border-line-strong bg-surface px-1.5 text-[11.5px] font-medium text-ink-1 transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    <Globe size={11} /> {tr('打开网站')} <ChevronDown size={11} className="text-ink-3" />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-56">
                                  <DropdownMenuItem
                                    data-shared-open-direct=""
                                    disabled={!canEmbed}
                                    onSelect={() => {
                                      if (canEmbed) openEmbedded(item);
                                    }}
                                  >
                                    <AppWindow size={14} className="mr-2" />
                                    <span className="flex flex-col">
                                      <span>{tr('直接打开')}</span>
                                      {!canEmbed ? (
                                        <span className="text-[10.5px] leading-4 text-ink-3">
                                          {tr('需在桌面客户端中使用')}
                                        </span>
                                      ) : null}
                                    </span>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem data-shared-open-external="" onSelect={() => openExternal(item)}>
                                    <ExternalLink size={14} className="mr-2" /> {tr('在默认浏览器中打开')}
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button
                                    type="button"
                                    data-shared-link-more={item.id}
                                    aria-label={tr('更多操作')}
                                    title={tr('更多操作')}
                                    className="grid h-6 w-6 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
                                  >
                                    <MoreHorizontal size={14} />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-52">
                                  <DropdownMenuItem
                                    data-shared-link-action="save"
                                    disabled={savingId === item.id}
                                    onSelect={() => {
                                      void saveToMine(item);
                                    }}
                                  >
                                    <Save size={14} className="mr-2" /> {tr('保存到我的常用网站链接')}
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </PopoverContent>
      </Popover>

      <WebsiteBrowserDialog
        link={browserLink}
        onClose={() => setBrowserLink(null)}
        onSessionStatus={() => undefined}
      />
    </>
  );
}
