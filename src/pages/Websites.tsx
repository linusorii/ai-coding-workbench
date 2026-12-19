import { useMemo, useState, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  ChevronRight,
  FolderPlus,
  Globe,
  GripVertical,
  Info,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/cloud/auth';
import {
  arrangeWebsiteCollections,
  arrangeWebsiteGroups,
  createWebsiteCollection,
  createWebsiteGroup,
  deleteWebsiteCollection,
  deleteWebsiteGroup,
  renameWebsiteGroup,
  updateWebsiteCollection,
} from '@/cloud/data';
import { useWebsiteCollections, useWebsiteGroups } from '@/cloud/hooks';
import type { WebsiteCollection, WebsiteGroup } from '@/cloud/types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WebsiteCollectionInfoDialog } from '@/components/websites/WebsiteCollectionInfoDialog';
import { dropIndexAt as dropIndexInBoard } from '@/lib/boardDnD';
import { formatDateTime } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import { fmt, useI18n } from '@/lib/i18n';

/**
 * 「我的网站链接」集合看板 —— 与「AI编程项目」同构：
 * 三列卡片网格，卡片字母块为拖拽手柄，分组为带标题栏的背景框；
 * 拖拽结果一次提交（group_id + sort_order），失败整体回滚；搜索时扁平展示并禁用拖拽。
 */

type DragState =
  | { kind: 'collection'; id: number }
  | { kind: 'group'; id: number };

let dragState: DragState | null = null;

function dropIndexAt(container: HTMLElement, clientX: number, clientY: number): number {
  return dropIndexInBoard(container, '[data-website-card]', clientX, clientY);
}

function linkCount(collection: WebsiteCollection): number {
  return collection.links?.[0]?.count ?? 0;
}

interface FormState {
  mode: 'create' | 'edit';
  collection?: WebsiteCollection;
}

export default function Websites() {
  const { t } = useI18n();
  const w = t.websites;
  const { profile, session } = useAuth();
  const uid = session?.user.id ?? null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: collections, isPending, error, refetch } = useWebsiteCollections(uid);
  const groupsQuery = useWebsiteGroups(uid);

  const [keyword, setKeyword] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<WebsiteCollection | null>(null);
  const [infoCollection, setInfoCollection] = useState<WebsiteCollection | null>(null);
  const [groupForm, setGroupForm] = useState<{ mode: 'create' } | { mode: 'edit'; group: WebsiteGroup } | null>(null);
  const [groupRemoving, setGroupRemoving] = useState<WebsiteGroup | null>(null);

  const [dragging, setDragging] = useState<DragState | null>(null);
  const [dropAt, setDropAt] = useState<{ groupId: number | null; index: number } | null>(null);
  const [groupDropAt, setGroupDropAt] = useState<number | null>(null);

  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const searching = keyword.trim().length > 0;

  /** group_id → 集合列表（key 为 null 表示未分组）；顺序来自 sort_order */
  const grouped = useMemo(() => {
    const map = new Map<number | null, WebsiteCollection[]>();
    map.set(null, []);
    groups.forEach((group) => map.set(group.id, []));
    (collections ?? []).forEach((collection) => {
      const key = collection.group_id && map.has(collection.group_id) ? collection.group_id : null;
      map.get(key)?.push(collection);
    });
    return map;
  }, [collections, groups]);

  const visible = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    const list = collections ?? [];
    if (!key) return list;
    return list.filter(
      (collection) =>
        collection.name.toLowerCase().includes(key) ||
        (collection.description ?? '').toLowerCase().includes(key),
    );
  }, [collections, keyword]);

  const totalLinks = useMemo(
    () => (collections ?? []).reduce((sum, collection) => sum + linkCount(collection), 0),
    [collections],
  );

  /** 整张看板写回数据库：先本地乐观更新，失败整体回滚 */
  const commitArrangement = async (next: Map<number | null, WebsiteCollection[]>): Promise<void> => {
    const cacheKey = ['website-collections', uid] as const;
    const before = queryClient.getQueryData<WebsiteCollection[]>(cacheKey) ?? [];
    const flat: WebsiteCollection[] = [];
    const items: Array<{ id: number; group_id: number | null; sort_order: number }> = [];

    next.forEach((list, groupId) => {
      list.forEach((collection, index) => {
        flat.push({ ...collection, group_id: groupId, sort_order: index + 1 });
        items.push({ id: collection.id, group_id: groupId, sort_order: index + 1 });
      });
    });

    queryClient.setQueryData(cacheKey, flat);
    try {
      await arrangeWebsiteCollections(items);
    } catch (cause) {
      queryClient.setQueryData(cacheKey, before);
      toast.error(cause instanceof Error ? cause.message : w.orderFailed);
    }
  };

  const moveCollection = async (collectionId: number, toGroup: number | null, index: number): Promise<void> => {
    const next = new Map<number | null, WebsiteCollection[]>();
    grouped.forEach((list, groupId) => next.set(groupId, [...list]));

    let moved: WebsiteCollection | undefined;
    next.forEach((list, groupId) => {
      const at = list.findIndex((collection) => collection.id === collectionId);
      if (at >= 0) {
        moved = list.splice(at, 1)[0];
        next.set(groupId, list);
      }
    });
    if (!moved) return;

    const target = next.get(toGroup) ?? [];
    const insertAt = Math.max(0, Math.min(index, target.length));
    target.splice(insertAt, 0, { ...moved, group_id: toGroup });
    next.set(toGroup, target);

    await commitArrangement(next);
  };

  const moveGroup = async (groupId: number, toIndex: number): Promise<void> => {
    const from = groups.findIndex((group) => group.id === groupId);
    if (from < 0) return;
    const next = [...groups];
    const [moved] = next.splice(from, 1);
    let target = toIndex;
    if (from < target) target -= 1;
    target = Math.max(0, Math.min(target, next.length));
    next.splice(target, 0, moved);
    if (next.every((group, index) => group.id === groups[index].id)) return;

    const cacheKey = ['website-groups', uid] as const;
    const before = groups;
    queryClient.setQueryData(cacheKey, next);
    try {
      await arrangeWebsiteGroups(next.map((group) => group.id));
    } catch (cause) {
      queryClient.setQueryData(cacheKey, before);
      toast.error(cause instanceof Error ? cause.message : w.groupOrderFailed);
    }
  };

  const remove = useMutation({
    mutationFn: (id: number) => deleteWebsiteCollection(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['website-collections'] });
      setRemoving(null);
      toast.success(w.collectionDeleted);
    },
    onError: (cause: unknown) => {
      toast.error(cause instanceof Error ? cause.message : w.deleteFailed);
    },
  });

  const removeGroup = useMutation({
    mutationFn: (id: number) => deleteWebsiteGroup(id),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['website-groups'] }),
        queryClient.invalidateQueries({ queryKey: ['website-collections'] }),
      ]);
      setGroupRemoving(null);
      toast.success(w.groupDeleted);
    },
    onError: (cause: unknown) => {
      toast.error(cause instanceof Error ? cause.message : w.groupDeleteFailed);
    },
  });

  const renderCard = (collection: WebsiteCollection) => (
    <WebsiteCollectionCard
      key={collection.id}
      collection={collection}
      dragging={dragging?.kind === 'collection' && dragging.id === collection.id}
      dragEnabled={!searching}
      onOpen={() => navigate(`/websites/${collection.id}`)}
      onInfo={() => setInfoCollection(collection)}
      onEdit={() => setForm({ mode: 'edit', collection })}
      onDelete={() => setRemoving(collection)}
      onDragStart={(event) => {
        dragState = { kind: 'collection', id: collection.id };
        setDragging(dragState);
        setDropAt(null);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', `website-collection:${collection.id}`);
      }}
      onDragEnd={() => {
        dragState = null;
        setDragging(null);
        setDropAt(null);
      }}
    />
  );

  const gridProps = (groupId: number | null) => ({
    onDragOver: (event: ReactDragEvent<HTMLDivElement>) => {
      if (dragState?.kind !== 'collection') return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const index = dropIndexAt(event.currentTarget, event.clientX, event.clientY);
      setDropAt((current) =>
        current && current.groupId === groupId && current.index === index ? current : { groupId, index },
      );
    },
    onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropAt(null);
    },
    onDrop: (event: ReactDragEvent<HTMLDivElement>) => {
      if (dragState?.kind !== 'collection') return;
      event.preventDefault();
      const index = dropIndexAt(event.currentTarget, event.clientX, event.clientY);
      const id = dragState.id;
      dragState = null;
      setDragging(null);
      setDropAt(null);
      void moveCollection(id, groupId, index);
    },
  });

  const placeholder = (key: string) => (
    <div
      key={key}
      data-drop-placeholder
      className="min-h-[104px] rounded-lg border-2 border-dashed border-brand bg-selected"
    />
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink-1">{w.title}</h1>
          <p className="mt-1 text-[13px] leading-5 text-ink-2">
            {fmt(w.subtitle, {
              collections: isPending ? '—' : String(collections?.length ?? 0),
              links: isPending ? '—' : String(totalLinks),
            })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setGroupForm({ mode: 'create' })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink-1 transition-colors hover:bg-hover"
          >
            <FolderPlus size={15} /> {w.newGroup}
          </button>
          <button
            type="button"
            data-action="new-website-collection"
            onClick={() => setForm({ mode: 'create' })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
          >
            <Plus size={15} /> {w.newCollection}
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-[280px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={w.searchPlaceholder}
            className="h-9 w-full rounded-md border border-line bg-surface-2 pl-9 pr-3 text-[13px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
          />
        </div>
        <div className="text-[12px] text-ink-3">
          {w.currentUser}<span className="text-ink-2">{profile?.display_name ?? '—'}</span>
        </div>
      </div>

      {isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div key={index} className="h-[116px] animate-pulse rounded-lg border border-line bg-surface-2" />
          ))}
        </div>
      ) : error ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <TriangleAlert size={20} className="text-danger" />
          <div className="text-[13px] text-ink-2">
            {error instanceof Error ? error.message : w.loadFailed}
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
          >
            {w.retry}
          </button>
        </div>
      ) : (collections?.length ?? 0) === 0 && groups.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-2 text-ink-2">
            <Globe size={20} />
          </span>
          <div className="text-[14px] font-medium text-ink-1">
            {searching ? w.noMatch : w.noCollections}
          </div>
          <p className="max-w-[380px] text-[12.5px] leading-5 text-ink-3">
            {searching ? w.noMatchHint : w.emptyHint}
          </p>
          {!searching ? (
            <button
              type="button"
              onClick={() => setForm({ mode: 'create' })}
              className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
            >
              <Plus size={15} /> {w.createFirst}
            </button>
          ) : null}
        </div>
      ) : searching ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.length === 0 ? (
            <div className="col-span-full rounded-lg border border-dashed border-line-strong px-6 py-10 text-center text-[12.5px] text-ink-3">
              {w.noMatchShort}
            </div>
          ) : (
            visible.map(renderCard)
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((group, index) => {
            const list = grouped.get(group.id) ?? [];
            const active = dropAt?.groupId === group.id;
            return (
              <section
                key={group.id}
                className={cn(
                  'rounded-xl border bg-panel p-3 transition-colors',
                  groupDropAt === index || groupDropAt === index + 1 ? 'border-brand' : 'border-line',
                  active && 'border-brand bg-selected',
                )}
                onDragOver={(event) => {
                  if (dragState?.kind !== 'group') return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  const after = event.clientY > rect.top + rect.height / 2;
                  setGroupDropAt(index + (after ? 1 : 0));
                }}
                onDrop={(event) => {
                  if (dragState?.kind !== 'group') return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  const after = event.clientY > rect.top + rect.height / 2;
                  const target = index + (after ? 1 : 0);
                  const id = dragState.id;
                  dragState = null;
                  setDragging(null);
                  setGroupDropAt(null);
                  void moveGroup(id, target);
                }}
              >
                <header
                  data-website-group-header
                  data-group-id={group.id}
                  draggable
                  onDragStart={(event) => {
                    dragState = { kind: 'group', id: group.id };
                    setDragging(dragState);
                    setGroupDropAt(null);
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', `website-group:${group.id}`);
                  }}
                  onDragEnd={() => {
                    dragState = null;
                    setDragging(null);
                    setGroupDropAt(null);
                  }}
                  className="mb-2 flex cursor-grab select-none items-center gap-2 rounded-md px-1 py-1 active:cursor-grabbing"
                  title={w.dragGroupOrder}
                >
                  <GripVertical size={14} className="text-ink-3" />
                  <span className="text-[13px] font-medium text-ink-1">{group.name}</span>
                  <span className="rounded-pill bg-surface-2 px-2 py-0.5 text-[11px] text-ink-3">
                    {list.length === 1 ? w.groupCountOne : fmt(w.groupCount, { count: String(list.length) })}
                  </span>
                  <div className="ml-auto" onClick={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={w.groupActions}
                          className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-hover hover:text-ink-1"
                        >
                          <MoreHorizontal size={15} />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem onSelect={() => setGroupForm({ mode: 'edit', group })}>
                          <Pencil size={14} className="mr-2" /> {w.renameGroup}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => setGroupRemoving(group)}>
                          <Trash2 size={14} className="mr-2" /> {w.deleteGroup}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </header>

                <div
                  {...gridProps(group.id)}
                  data-website-grid={group.id}
                  className={cn(
                    'grid gap-3 sm:grid-cols-2 lg:grid-cols-3',
                    list.length === 0 && 'min-h-[96px] content-start',
                  )}
                >
                  {list.length === 0 && !(dropAt?.groupId === group.id) ? (
                    <div className="col-span-full grid min-h-[88px] place-items-center rounded-lg border border-dashed border-line-strong text-[12px] text-ink-3">
                      {w.dragGroupHint}
                    </div>
                  ) : null}
                  {list.map(renderCard).reduce<ReactNode[]>((nodes, card, cardIndex) => {
                    if (dropAt?.groupId === group.id && dropAt.index === cardIndex) nodes.push(placeholder(`ph-${cardIndex}`));
                    nodes.push(card);
                    return nodes;
                  }, [])}
                  {dropAt?.groupId === group.id && dropAt.index >= list.length ? placeholder('ph-end') : null}
                </div>
              </section>
            );
          })}

          {(grouped.get(null) ?? []).length > 0 ? (
            <section>
              {groups.length > 0 ? (
                <div className="mb-2 flex items-center gap-2 px-1 text-[12px] text-ink-3">
                  <span className="font-medium text-ink-2">{w.ungrouped}</span>
                  <span>{(grouped.get(null) ?? []).length === 1 ? w.groupCountOne : fmt(w.groupCount, { count: String((grouped.get(null) ?? []).length) })}</span>
                </div>
              ) : null}
              <div {...gridProps(null)} data-website-grid="none" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {(grouped.get(null) ?? []).map(renderCard).reduce<ReactNode[]>((nodes, card, index) => {
                  if (dropAt?.groupId === null && dropAt.index === index) nodes.push(placeholder(`ph-${index}`));
                  nodes.push(card);
                  return nodes;
                }, [])}
                {dropAt?.groupId === null && dropAt.index >= (grouped.get(null) ?? []).length
                  ? placeholder('ph-end')
                  : null}
              </div>
            </section>
          ) : null}

          {groups.length > 0 && (grouped.get(null) ?? []).length === 0 && (collections?.length ?? 0) > 0 ? (
            <div
              {...gridProps(null)}
              data-website-grid="none"
              className="grid min-h-[72px] place-items-center rounded-lg border border-dashed border-line-strong text-[12px] text-ink-3"
            >
              {dropAt?.groupId === null ? placeholder('ph-out') : w.dragOutHint}
            </div>
          ) : null}
        </div>
      )}

      <CollectionFormDialog state={form} onClose={() => setForm(null)} />

      <GroupNameDialog state={groupForm} onClose={() => setGroupForm(null)} />

      <Dialog open={removing !== null} onOpenChange={(open) => (!open ? setRemoving(null) : undefined)}>
        <DialogContent className="max-w-[420px] sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <TriangleAlert size={16} className="text-danger" /> {w.deleteCollectionTitle}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              {fmt(w.deleteCollectionDesc, {
                name: removing?.name ?? '',
                count: String(removing ? linkCount(removing) : 0),
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
              onClick={() => setRemoving(null)}
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() => removing && remove.mutate(removing.id)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {remove.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              {w.confirmDelete}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={groupRemoving !== null}
        onOpenChange={(open) => (!open ? setGroupRemoving(null) : undefined)}
      >
        <DialogContent className="max-w-[420px] sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <TriangleAlert size={16} className="text-danger" /> {w.deleteGroupTitle}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              {fmt(w.deleteGroupDesc, { name: groupRemoving?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
              onClick={() => setGroupRemoving(null)}
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={removeGroup.isPending}
              onClick={() => groupRemoving && removeGroup.mutate(groupRemoving.id)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {removeGroup.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              {w.deleteGroup}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <WebsiteCollectionInfoDialog
        collection={infoCollection}
        count={infoCollection ? linkCount(infoCollection) : undefined}
        groupName={
          infoCollection?.group_id != null
            ? groups.find((group) => group.id === infoCollection.group_id)?.name ?? null
            : infoCollection
              ? w.ungrouped
              : null
        }
        onClose={() => setInfoCollection(null)}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ 卡片 */

function WebsiteCollectionCard({
  collection,
  dragging,
  dragEnabled,
  onOpen,
  onInfo,
  onEdit,
  onDelete,
  onDragStart,
  onDragEnd,
}: {
  collection: WebsiteCollection;
  dragging: boolean;
  dragEnabled: boolean;
  onOpen: () => void;
  onInfo: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDragStart: (event: ReactDragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const { t } = useI18n();
  const w = t.websites;
  const count = linkCount(collection);

  return (
    <div
      data-website-card
      data-collection-id={collection.id}
      role="link"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        'group flex min-h-[116px] cursor-pointer flex-col justify-between rounded-lg border border-line bg-surface p-4 transition-colors hover:border-line-strong hover:bg-hover',
        dragging && 'opacity-50',
      )}
    >
      <div className="flex items-start gap-3">
        <div
          data-drag-handle
          draggable={dragEnabled}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onClick={(event) => event.stopPropagation()}
          title={dragEnabled ? w.dragCollection : undefined}
          className={cn(
            'grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-2 text-[15px] font-semibold text-ink-1',
            dragEnabled && 'cursor-grab select-none active:cursor-grabbing',
          )}
        >
          <span className={dragEnabled ? 'group-hover:hidden' : undefined}>
            {collection.name.slice(0, 1).toUpperCase()}
          </span>
          {dragEnabled ? (
            <GripVertical size={16} className="hidden text-ink-2 group-hover:block" />
          ) : null}
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium text-ink-1" title={collection.name}>
            {collection.name}
          </div>
          <div className="mt-1 line-clamp-2 text-[12.5px] leading-5 text-ink-2">
            {collection.description?.trim() || w.noDescription}
          </div>
        </div>

        <div onClick={(event) => event.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={w.moreActions}
                className="grid h-8 w-8 place-items-center rounded-md text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
                onKeyDown={(event) => event.stopPropagation()}
              >
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onSelect={onInfo}>
                <Info size={14} className="mr-2" /> {w.collectionInfo}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil size={14} className="mr-2" /> {w.editCollection}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2 size={14} className="mr-2" /> {w.deleteCollection}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2 text-[11.5px] text-ink-3">
        <span className="shrink-0 rounded-pill bg-surface-2 px-2 py-0.5 text-[11px] text-ink-2">
          {count === 1 ? w.linkCountOne : fmt(w.linkCount, { count: String(count) })}
        </span>
        <span className="ml-auto truncate">{fmt(w.updatedAt, { time: formatDateTime(collection.updated_at) })}</span>
        <ChevronRight size={15} className="shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:text-ink-2" />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 分组命名 */

function GroupNameDialog({
  state,
  onClose,
}: {
  state: { mode: 'create' } | { mode: 'edit'; group: WebsiteGroup } | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const w = t.websites;
  const editing = state?.mode === 'edit';
  const [error, setError] = useState('');

  const key = state ? `${state.mode}-${state.mode === 'edit' ? state.group.id : 'new'}` : 'closed';

  const save = useMutation({
    mutationFn: async (name: string) => {
      if (state?.mode === 'edit') return renameWebsiteGroup(state.group.id, name);
      return createWebsiteGroup(name);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['website-groups'] });
      toast.success(editing ? w.groupRenamed : w.groupCreated);
      onClose();
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : w.saveFailed);
    },
  });

  return (
    <Dialog
      key={key}
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[420px] sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="text-[16px]">{editing ? w.editGroupTitle : w.createGroupTitle}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {editing ? w.editGroupDesc : w.createGroupDesc}
          </DialogDescription>
        </DialogHeader>

        <GroupNameForm
          key={key}
          initialName={state?.mode === 'edit' ? state.group.name : ''}
          onSubmit={(value) => {
            setError('');
            if (!value.trim()) {
              setError(w.groupNameRequired);
              return;
            }
            save.mutate(value.trim());
          }}
          onCancel={onClose}
          pending={save.isPending}
          editing={editing}
          error={error}
        />
      </DialogContent>
    </Dialog>
  );
}

function GroupNameForm({
  initialName,
  onSubmit,
  onCancel,
  pending,
  editing,
  error,
}: {
  initialName: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
  pending: boolean;
  editing: boolean;
  error: string;
}) {
  const { t } = useI18n();
  const w = t.websites;
  const [value, setValue] = useState(initialName);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      <label className="block">
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{w.groupName}</span>
        <input
          autoFocus
          value={value}
          maxLength={40}
          onChange={(event) => setValue(event.target.value)}
          placeholder={w.groupNamePlaceholder}
          className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
        />
      </label>

      {error ? (
        <div className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
          {error}
        </div>
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
        >
          {t.common.cancel}
        </button>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : null}
          {editing ? w.saveName : w.createGroup}
          {!pending ? <ArrowUpRight size={14} /> : null}
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ 集合表单 */

function CollectionFormDialog({
  state,
  onClose,
}: {
  state: FormState | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const w = t.websites;
  const editing = state?.mode === 'edit';
  const [error, setError] = useState('');

  const key = state ? `${state.mode}-${state.collection?.id ?? 'new'}` : 'closed';

  const save = useMutation({
    mutationFn: async (input: { name: string; description: string }) => {
      if (editing && state?.collection) {
        return updateWebsiteCollection(state.collection.id, {
          name: input.name,
          description: input.description || null,
        });
      }
      return createWebsiteCollection({ name: input.name, description: input.description });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['website-collections'] });
      toast.success(editing ? w.collectionUpdated : w.collectionCreated);
      onClose();
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : w.saveFailed);
    },
  });

  return (
    <Dialog
      key={key}
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[460px] sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="text-[16px]">{editing ? w.editCollectionTitle : w.createCollectionTitle}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {editing ? w.editCollectionDesc : w.createCollectionDesc}
          </DialogDescription>
        </DialogHeader>

        <CollectionForm
          key={key}
          initialName={state?.collection?.name ?? ''}
          initialDescription={state?.collection?.description ?? ''}
          error={error}
          onSubmit={(input) => {
            setError('');
            if (!input.name.trim()) {
              setError(w.collectionNameRequired);
              return;
            }
            save.mutate({ name: input.name.trim(), description: input.description.trim() });
          }}
          pending={save.isPending}
          editing={editing}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * 表单体单独拆出：Dialog 关闭后组件仍会保留一次渲染，
 * 用 `key` 重挂载保证"打开时是干净的初始值"，而不是上一次的残留输入。
 */
function CollectionForm({
  initialName,
  initialDescription,
  onSubmit,
  onCancel,
  pending,
  editing,
  error,
}: {
  initialName: string;
  initialDescription: string;
  onSubmit: (input: { name: string; description: string }) => void;
  onCancel: () => void;
  pending: boolean;
  editing: boolean;
  error: string;
}) {
  const { t } = useI18n();
  const w = t.websites;
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ name, description });
      }}
    >
      <label className="block">
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{w.collectionName}</span>
        <input
          autoFocus
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          placeholder={w.collectionNamePlaceholder}
          className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
        />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
          {w.descriptionLabel} <span className="text-ink-3">{w.descriptionOptional}</span>
        </span>
        <textarea
          value={description}
          rows={3}
          maxLength={200}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={w.descriptionPlaceholder}
          className="w-full resize-none rounded-md border border-line bg-surface-2 px-3 py-2 text-[13px] leading-5 text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
        />
      </label>

      {error ? (
        <div className={cn('rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger')}>
          {error}
        </div>
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
        >
          {t.common.cancel}
        </button>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : null}
          {editing ? w.saveChanges : w.createCollection}
          {!pending ? <ArrowUpRight size={14} /> : null}
        </button>
      </div>
    </form>
  );
}
