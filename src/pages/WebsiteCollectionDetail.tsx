import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Globe, Loader2, Plus, Search, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/cloud/auth';
import { useWebsiteCollection, useWebsiteLinks } from '@/cloud/hooks';
import { createWebsiteLink, deleteWebsiteLink, reorderWebsiteLinks, updateWebsiteLink } from '@/cloud/data';
import type { WebsiteLinkPatch } from '@/cloud/data';
import type { WebsiteLink } from '@/cloud/types';
import { WebsiteLinkTable } from '@/components/websites/WebsiteLinkTable';
import { WebsiteLinkEditDialog } from '@/components/websites/WebsiteLinkEditDialog';
import { WebsiteLinkDetailDialog } from '@/components/websites/WebsiteLinkDetailDialog';
import { WebsiteCredentialDialog } from '@/components/websites/WebsiteCredentialDialog';
import { WebsiteBrowserDialog } from '@/components/websites/WebsiteBrowserDialog';
import { embeddedWebsiteBridge } from '@/lib/desktop';
import { errorText } from '@/lib/native';
import { openWebsiteInDefaultBrowser } from '@/lib/websiteBrowser';
import { tr } from '@/lib/i18n';
import { websiteCategoryLabel, websiteLoginStatusLabel } from '@/lib/websiteMeta';

/**
 * 网站链接集合详情 —— 网站链接工作台（与项目详情同构）。
 *
 * 数据流：React Query 首次加载 → 本地 rows 副本供表格即时编辑（保存失败由单元格回滚 / 报错）；
 * 新增 / 删除 / 调序属于结构性变化，同步失效集合计数缓存。
 */
export default function WebsiteCollectionDetail() {
  const params = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const collectionId = Number(params.id);
  const { session } = useAuth();
  const uid = session?.user.id ?? null;

  const collectionQuery = useWebsiteCollection(Number.isFinite(collectionId) ? collectionId : null, uid);
  const linksQuery = useWebsiteLinks(Number.isFinite(collectionId) ? collectionId : null, uid);

  const [rows, setRows] = useState<WebsiteLink[]>([]);
  const [keyword, setKeyword] = useState('');
  const [adding, setAdding] = useState(false);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [detail, setDetail] = useState<WebsiteLink | null>(null);
  const [editing, setEditing] = useState<WebsiteLink | null>(null);
  const [credentials, setCredentials] = useState<WebsiteLink | null>(null);
  const [browserLink, setBrowserLink] = useState<WebsiteLink | null>(null);

  useEffect(() => {
    if (linksQuery.data) setRows(linksQuery.data);
  }, [linksQuery.data]);

  const filtered = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    if (!key) return rows;
    return rows.filter((row) =>
      [
        row.code,
        websiteLoginStatusLabel(row.login_status),
        row.name ?? '',
        websiteCategoryLabel(row.category),
        row.tags.join(' '),
        row.url ?? '',
        row.username ?? '',
      ]
        .join('\n')
        .toLowerCase()
        .includes(key),
    );
  }, [rows, keyword]);

  const numberById = useMemo(() => {
    const map = new Map<number, number>();
    rows.forEach((row, index) => map.set(row.id, index + 1));
    return map;
  }, [rows]);

  const tagSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    rows.forEach((row) => {
      row.tags.forEach((tag) => {
        const key = tag.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(tag);
        }
      });
    });
    return out;
  }, [rows]);

  const patch = async (id: number, next: WebsiteLinkPatch): Promise<void> => {
    const updated = await updateWebsiteLink(id, next);
    setRows((current) => current.map((row) => (row.id === id ? updated : row)));
  };

  /** 拖拽排序：先本地重排，再一次性写库；失败回滚。过滤状态下禁用（表格传 reorderDisabled）。 */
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
    const renumbered = next.map((row, index) => ({ ...row, sort_order: index + 1 }));
    setRows(renumbered);
    try {
      await reorderWebsiteLinks(collectionId, renumbered.map((row) => row.id));
    } catch (cause) {
      setRows(before);
      toast.error(cause instanceof Error ? cause.message : tr('调整顺序失败'));
    }
  };

  const remove = async (id: number): Promise<void> => {
    await deleteWebsiteLink(id);
    setRows((current) => current.filter((row) => row.id !== id));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['website-collections'] }),
      queryClient.invalidateQueries({ queryKey: ['website-collection'] }),
    ]);
    toast.success(tr('网站链接已删除'));
  };

  const add = async (): Promise<void> => {
    if (adding) return;
    setAdding(true);
    try {
      const maxSort = rows.reduce((max, row) => Math.max(max, row.sort_order), 0);
      const created = await createWebsiteLink(collectionId, maxSort + 1);
      setRows((current) => [...current, created]);
      setKeyword('');
      setFocusId(created.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['website-collections'] }),
        queryClient.invalidateQueries({ queryKey: ['website-collection'] }),
      ]);
      toast.success(tr('已新增一行，双击单元格开始填写'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('新增失败'));
    } finally {
      setAdding(false);
    }
  };

  /** 内嵌浏览观测到的登录态回写（不打断浏览；失败不弹窗打扰） */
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

  if (collectionQuery.isPending) {
    return (
      <div className="flex h-[40vh] items-center justify-center gap-2 text-[13px] text-ink-3">
        <Loader2 size={16} className="animate-spin" /> {tr('正在加载集合…')}
      </div>
    );
  }

  if (collectionQuery.error || !collectionQuery.data) {
    return (
      <div className="mx-auto mt-10 max-w-[420px] rounded-xl border border-line bg-surface p-6 text-center">
        <TriangleAlert size={20} className="mx-auto text-danger" />
        <div className="mt-2 text-[14px] font-medium text-ink-1">{tr('集合不存在或无权访问')}</div>
        <p className="mt-1 text-[12.5px] leading-5 text-ink-3">
          {collectionQuery.error instanceof Error ? collectionQuery.error.message : tr('它可能已被删除，或属于其他账号。')}
        </p>
        <button
          type="button"
          onClick={() => navigate('/websites')}
          className="mt-4 h-9 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
        >
          {tr('返回网站链接')}
        </button>
      </div>
    );
  }

  const collection = collectionQuery.data;

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[260px]">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink-1">{collection.name}</h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-action="add-website-link"
            onClick={() => void add()}
            disabled={adding}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />}
            {tr('新增网站链接')}
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-[300px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={tr('搜索编号、名称、分类、标签或网址')}
            className="h-9 w-full rounded-md border border-line bg-surface-2 pl-9 pr-3 text-[13px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
          />
        </div>
        <div className="text-[11.5px] text-ink-3">{tr('双击单元格打开编辑弹窗')}</div>
      </div>

      {linksQuery.isPending ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-[54px] animate-pulse rounded-lg border border-line bg-surface-2" />
          ))}
        </div>
      ) : linksQuery.error ? (
        <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
          {tr('网站链接加载失败：{error}', {
            error: linksQuery.error instanceof Error ? linksQuery.error.message : tr('未知错误'),
          })}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-2 text-ink-2">
            <Globe size={20} />
          </span>
          <div className="text-[14px] font-medium text-ink-1">{tr('这个集合还没有网站链接')}</div>
          <p className="max-w-[400px] text-[12.5px] leading-5 text-ink-3">
            {tr('新增一行之后，双击「名称」「分类」「标签」「网站链接」任意单元格就能直接录入，账号密码单独管理。')}
          </p>
          <button
            type="button"
            onClick={() => void add()}
            disabled={adding}
            className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />} {tr('新增第一条网站链接')}
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
          {tr('没有匹配「{keyword}」的网站链接。', { keyword: keyword.trim() })}
        </div>
      ) : (
        <WebsiteLinkTable
          rows={filtered}
          suggestions={tagSuggestions}
          rowNumber={(link) => numberById.get(link.id) ?? 0}
          onPatch={patch}
          onDelete={remove}
          onDetail={setDetail}
          onEdit={setEditing}
          onCredentials={setCredentials}
          onOpenEmbedded={openEmbedded}
          onOpenExternal={openExternal}
          focusId={focusId}
          onFocusConsumed={() => setFocusId(null)}
          onReorder={reorder}
          reorderDisabled={keyword.trim().length > 0}
          onAdd={add}
          adding={adding}
        />
      )}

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
        suggestions={tagSuggestions}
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
    </div>
  );
}
