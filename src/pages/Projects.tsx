import { useMemo, useState, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  ChevronRight,
  FolderPlus,
  GripVertical,
  Loader2,
  Info,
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
  arrangeProjectGroups,
  arrangeProjects,
  createProject,
  createProjectGroup,
  deleteProject,
  deleteProjectGroup,
  renameProjectGroup,
  updateProject,
} from '@/cloud/data';
import { useProjectGroups, useProjects } from '@/cloud/hooks';
import type { Project, ProjectGroup } from '@/cloud/types';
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
import { ProjectInfoDialog } from '@/components/projects/ProjectInfoDialog';
import { cn } from '@/lib/utils';

/**
 * 项目卡片看板。
 *
 * 三列网格，卡片本身是链接；**拖拽手柄是卡片左上角的字母块**（hover 时变成抓手），
 * 避免整卡 draggable 把点击进入项目的手感弄坏。
 *
 * 分组是一层"带标题栏的背景框"：标题栏可拖动调整分组之间的先后，
 * 卡片可以拖进任意分组，也可以拖回未分组。所有落点最终走一次 `arrange_projects` RPC，
 * 整张看板的 group_id + sort_order 一次写清 —— 逐条 PATCH 在 1–3 秒的云链路上会明显卡，
 * 而且中途失败会留下半截顺序。
 */

type DragState =
  | { kind: 'project'; id: number }
  | { kind: 'group'; id: number };

let dragState: DragState | null = null;

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

function promptCount(project: Project): number {
  return project.prompts?.[0]?.count ?? 0;
}

interface FormState {
  mode: 'create' | 'edit';
  project?: Project;
}

/**
 * 计算插入位置：按行分组，指针落在哪一行就插到那一行的两卡之间。
 * 网格是三列，必须同时看 y（行）与 x（列），只用其中一个都会插错。
 */
function dropIndexAt(container: HTMLElement, clientX: number, clientY: number): number {
  const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-project-card]'));
  if (cards.length === 0) return 0;

  const rects = cards.map((card) => card.getBoundingClientRect());
  const rows: Array<{ top: number; bottom: number; items: Array<{ index: number; left: number; right: number }> }> = [];

  rects.forEach((rect, index) => {
    const row = rows.find((item) => Math.abs(item.top - rect.top) < 8);
    const entry = { index, left: rect.left, right: rect.right };
    if (row) row.items.push(entry);
    else rows.push({ top: rect.top, bottom: rect.bottom, items: [entry] });
  });

  const last = rows[rows.length - 1];
  if (clientY > last.bottom) return cards.length;

  const row = rows.find((item) => clientY < item.bottom) ?? last;
  const hit = row.items.find((item) => clientX < (item.left + item.right) / 2);
  return hit ? hit.index : row.items[row.items.length - 1].index + 1;
}

export default function Projects() {
  const { profile, session } = useAuth();
  const uid = session?.user.id ?? null;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: projects, isPending, error, refetch } = useProjects(uid);
  const groupsQuery = useProjectGroups(uid);

  const [keyword, setKeyword] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const [infoProject, setInfoProject] = useState<Project | null>(null);
  const [groupForm, setGroupForm] = useState<{ mode: 'create' } | { mode: 'edit'; group: ProjectGroup } | null>(
    null,
  );
  const [groupRemoving, setGroupRemoving] = useState<ProjectGroup | null>(null);

  const [dragging, setDragging] = useState<DragState | null>(null);
  const [dropAt, setDropAt] = useState<{ groupId: number | null; index: number } | null>(null);
  const [groupDropAt, setGroupDropAt] = useState<number | null>(null);

  const groups = useMemo(() => groupsQuery.data ?? [], [groupsQuery.data]);
  const searching = keyword.trim().length > 0;

  /** group_id → 该项目列表（key 为 null 表示未分组）；顺序来自 sort_order */
  const grouped = useMemo(() => {
    const map = new Map<number | null, Project[]>();
    map.set(null, []);
    groups.forEach((group) => map.set(group.id, []));
    (projects ?? []).forEach((project) => {
      const key = project.group_id && map.has(project.group_id) ? project.group_id : null;
      map.get(key)?.push(project);
    });
    return map;
  }, [projects, groups]);

  const visible = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    const list = projects ?? [];
    if (!key) return list;
    return list.filter(
      (project) =>
        project.name.toLowerCase().includes(key) ||
        (project.description ?? '').toLowerCase().includes(key),
    );
  }, [projects, keyword]);

  const totalPrompts = useMemo(
    () => (projects ?? []).reduce((sum, project) => sum + promptCount(project), 0),
    [projects],
  );

  /** 把整张看板写回数据库：先本地乐观更新，失败整体回滚 */
  const commitArrangement = async (next: Map<number | null, Project[]>): Promise<void> => {
    const cacheKey = ['projects', uid] as const;
    const before = queryClient.getQueryData<Project[]>(cacheKey) ?? [];
    const flat: Project[] = [];
    const items: Array<{ id: number; group_id: number | null; sort_order: number }> = [];

    next.forEach((list, groupId) => {
      list.forEach((project, index) => {
        flat.push({ ...project, group_id: groupId, sort_order: index + 1 });
        items.push({ id: project.id, group_id: groupId, sort_order: index + 1 });
      });
    });

    queryClient.setQueryData(cacheKey, flat);
    try {
      await arrangeProjects(items);
    } catch (cause) {
      queryClient.setQueryData(cacheKey, before);
      toast.error(cause instanceof Error ? cause.message : '调整顺序失败');
    }
  };

  const moveProject = async (projectId: number, toGroup: number | null, index: number): Promise<void> => {
    const next = new Map<number | null, Project[]>();
    grouped.forEach((list, groupId) => next.set(groupId, [...list]));

    let moved: Project | undefined;
    next.forEach((list, groupId) => {
      const at = list.findIndex((project) => project.id === projectId);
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

    const cacheKey = ['project-groups', uid] as const;
    const before = groups;
    queryClient.setQueryData(cacheKey, next);
    try {
      await arrangeProjectGroups(next.map((group) => group.id));
    } catch (cause) {
      queryClient.setQueryData(cacheKey, before);
      toast.error(cause instanceof Error ? cause.message : '分组排序失败');
    }
  };

  const remove = useMutation({
    mutationFn: (id: number) => deleteProject(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      setRemoving(null);
      toast.success('项目已删除');
    },
    onError: (cause: unknown) => {
      toast.error(cause instanceof Error ? cause.message : '删除失败');
    },
  });

  const removeGroup = useMutation({
    mutationFn: (id: number) => deleteProjectGroup(id),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['project-groups'] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
      ]);
      setGroupRemoving(null);
      toast.success('分组已删除，其中的项目回到未分组');
    },
    onError: (cause: unknown) => {
      toast.error(cause instanceof Error ? cause.message : '删除分组失败');
    },
  });

  const renderCard = (project: Project) => (
    <ProjectCard
      key={project.id}
      project={project}
      dragging={dragging?.kind === 'project' && dragging.id === project.id}
      dragEnabled={!searching}
      onOpen={() => navigate(`/projects/${project.id}`)}
      onInfo={() => setInfoProject(project)}
      onEdit={() => setForm({ mode: 'edit', project })}
      onDelete={() => setRemoving(project)}
      onDragStart={(event) => {
        dragState = { kind: 'project', id: project.id };
        setDragging(dragState);
        setDropAt(null);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', `project:${project.id}`);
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
      if (dragState?.kind !== 'project') return;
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
      if (dragState?.kind !== 'project') return;
      event.preventDefault();
      const index = dropIndexAt(event.currentTarget, event.clientX, event.clientY);
      const id = dragState.id;
      dragState = null;
      setDragging(null);
      setDropAt(null);
      void moveProject(id, groupId, index);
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
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink-1">我的项目</h1>
          <p className="mt-1 text-[13px] leading-5 text-ink-2">
            每个项目是一组提示词的边界。共 {isPending ? '—' : (projects?.length ?? 0)} 个项目 ·{' '}
            {isPending ? '—' : totalPrompts} 条提示词。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setGroupForm({ mode: 'create' })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink-1 transition-colors hover:bg-hover"
          >
            <FolderPlus size={15} /> 新建分组
          </button>
          <button
            type="button"
            data-action="new-project"
            onClick={() => setForm({ mode: 'create' })}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
          >
            <Plus size={15} /> 新建项目
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-[280px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索项目名称或描述"
            className="h-9 w-full rounded-md border border-line bg-surface-2 pl-9 pr-3 text-[13px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
          />
        </div>
        <div className="text-[12px] text-ink-3">
          当前租户：<span className="text-ink-2">{profile?.display_name ?? '—'}</span>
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
            {error instanceof Error ? error.message : '项目加载失败'}
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
          >
            重试
          </button>
        </div>
      ) : (projects?.length ?? 0) === 0 && groups.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-2 text-ink-2">
            <FolderPlus size={20} />
          </span>
          <div className="text-[14px] font-medium text-ink-1">
            {searching ? '没有匹配的项目' : '还没有项目'}
          </div>
          <p className="max-w-[360px] text-[12.5px] leading-5 text-ink-3">
            {searching
              ? '换个关键词试试，或清空搜索条件。'
              : '把同一类开发场景的提示词放进一个项目，之后按项目回看、对比和迭代。'}
          </p>
          {!searching ? (
            <button
              type="button"
              onClick={() => setForm({ mode: 'create' })}
              className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
            >
              <Plus size={15} /> 新建第一个项目
            </button>
          ) : null}
        </div>
      ) : searching ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.length === 0 ? (
            <div className="col-span-full rounded-lg border border-dashed border-line-strong px-6 py-10 text-center text-[12.5px] text-ink-3">
              没有匹配的项目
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
                  data-group-header
                  data-group-id={group.id}
                  draggable
                  onDragStart={(event) => {
                    dragState = { kind: 'group', id: group.id };
                    setDragging(dragState);
                    setGroupDropAt(null);
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', `group:${group.id}`);
                  }}
                  onDragEnd={() => {
                    dragState = null;
                    setDragging(null);
                    setGroupDropAt(null);
                  }}
                  className="mb-2 flex cursor-grab select-none items-center gap-2 rounded-md px-1 py-1 active:cursor-grabbing"
                  title="拖动调整分组顺序"
                >
                  <GripVertical size={14} className="text-ink-3" />
                  <span className="text-[13px] font-medium text-ink-1">{group.name}</span>
                  <span className="rounded-pill bg-surface-2 px-2 py-0.5 text-[11px] text-ink-3">
                    {list.length} 个项目
                  </span>
                  <div className="ml-auto" onClick={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label="分组操作"
                          className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-hover hover:text-ink-1"
                        >
                          <MoreHorizontal size={15} />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem onSelect={() => setGroupForm({ mode: 'edit', group })}>
                          <Pencil size={14} className="mr-2" /> 重命名分组
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onSelect={() => setGroupRemoving(group)}>
                          <Trash2 size={14} className="mr-2" /> 删除分组
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </header>

                <div
                  {...gridProps(group.id)}
                  className={cn(
                    'grid gap-3 sm:grid-cols-2 lg:grid-cols-3',
                    list.length === 0 && 'min-h-[96px] content-start',
                  )}
                >
                  {list.length === 0 && !(dropAt?.groupId === group.id) ? (
                    <div className="col-span-full grid min-h-[88px] place-items-center rounded-lg border border-dashed border-line-strong text-[12px] text-ink-3">
                      把项目卡片拖到这里分组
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
                  <span className="font-medium text-ink-2">未分组</span>
                  <span>{(grouped.get(null) ?? []).length} 个项目</span>
                </div>
              ) : null}
              <div {...gridProps(null)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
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

          {groups.length > 0 && (grouped.get(null) ?? []).length === 0 && (projects?.length ?? 0) > 0 ? (
            <div
              {...gridProps(null)}
              className="grid min-h-[72px] place-items-center rounded-lg border border-dashed border-line-strong text-[12px] text-ink-3"
            >
              {dropAt?.groupId === null ? placeholder('ph-out') : '把卡片拖出分组即可取消分组'}
            </div>
          ) : null}
        </div>
      )}

      <ProjectFormDialog
        state={form}
        ownerName={profile?.display_name ?? ''}
        onClose={() => setForm(null)}
      />

      <GroupNameDialog state={groupForm} onClose={() => setGroupForm(null)} />

      <Dialog open={removing !== null} onOpenChange={(open) => (!open ? setRemoving(null) : undefined)}>
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <TriangleAlert size={16} className="text-danger" /> 删除项目
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              将删除项目「{removing?.name}」，以及其中的{' '}
              <span className="font-medium text-ink-1">{removing ? promptCount(removing) : 0}</span> 条提示词。
              此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
              onClick={() => setRemoving(null)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={remove.isPending}
              onClick={() => removing && remove.mutate(removing.id)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {remove.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              确认删除
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={groupRemoving !== null}
        onOpenChange={(open) => (!open ? setGroupRemoving(null) : undefined)}
      >
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <TriangleAlert size={16} className="text-danger" /> 删除分组
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              只删除分组「{groupRemoving?.name}」，其中的项目会回到「未分组」，项目与提示词都不会被删除。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
              onClick={() => setGroupRemoving(null)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={removeGroup.isPending}
              onClick={() => groupRemoving && removeGroup.mutate(groupRemoving.id)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {removeGroup.isPending ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              删除分组
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProjectInfoDialog
        project={infoProject}
        count={infoProject ? promptCount(infoProject) : undefined}
        groupName={
          infoProject?.group_id != null
            ? groups.find((g) => g.id === infoProject.group_id)?.name ?? null
            : infoProject
              ? '未分组'
              : null
        }
        onClose={() => setInfoProject(null)}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ 卡片 */

function ProjectCard({
  project,
  dragging,
  dragEnabled,
  onOpen,
  onInfo,
  onEdit,
  onDelete,
  onDragStart,
  onDragEnd,
}: {
  project: Project;
  dragging: boolean;
  dragEnabled: boolean;
  onOpen: () => void;
  onInfo: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDragStart: (event: ReactDragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const count = promptCount(project);

  return (
    <div
      data-project-card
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
          title={dragEnabled ? '拖动调整项目位置 / 分组' : undefined}
          className={cn(
            'grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-2 text-[15px] font-semibold text-ink-1',
            dragEnabled && 'cursor-grab select-none active:cursor-grabbing',
          )}
        >
          <span className={dragEnabled ? 'group-hover:hidden' : undefined}>
            {project.name.slice(0, 1).toUpperCase()}
          </span>
          {dragEnabled ? (
            <GripVertical size={16} className="hidden text-ink-2 group-hover:block" />
          ) : null}
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-medium text-ink-1" title={project.name}>
            {project.name}
          </div>
          <div className="mt-1 line-clamp-2 text-[12.5px] leading-5 text-ink-2">
            {project.description?.trim() || '暂无描述'}
          </div>
        </div>

        <div onClick={(event) => event.stopPropagation()}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="更多操作"
                className="grid h-8 w-8 place-items-center rounded-md text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
                onKeyDown={(event) => event.stopPropagation()}
              >
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onSelect={onInfo}>
                <Info size={14} className="mr-2" /> 项目信息
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil size={14} className="mr-2" /> 编辑项目
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2 size={14} className="mr-2" /> 删除项目
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2 text-[11.5px] text-ink-3">
        <span className="shrink-0 rounded-pill bg-surface-2 px-2 py-0.5 text-[11px] text-ink-2">
          {count} 条提示词
        </span>
        <span className="ml-auto truncate">更新于 {formatTime(project.updated_at)}</span>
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
  state: { mode: 'create' } | { mode: 'edit'; group: ProjectGroup } | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const editing = state?.mode === 'edit';
  const [error, setError] = useState('');

  const key = state ? `${state.mode}-${state.mode === 'edit' ? state.group.id : 'new'}` : 'closed';

  const save = useMutation({
    mutationFn: async (name: string) => {
      if (state?.mode === 'edit') return renameProjectGroup(state.group.id, name);
      return createProjectGroup(name);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['project-groups'] });
      toast.success(editing ? '分组已重命名' : '分组已创建，把项目卡片拖进去即可');
      onClose();
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '保存失败');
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
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="text-[16px]">{editing ? '重命名分组' : '新建分组'}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {editing ? '只改名字，不影响分组内的项目。' : '分组是卡片列表里的一个容器，用来把同类项目放在一起。'}
          </DialogDescription>
        </DialogHeader>

        <GroupNameForm
          key={key}
          initialName={state?.mode === 'edit' ? state.group.name : ''}
          onSubmit={(value) => {
            setError('');
            if (!value.trim()) {
              setError('请填写分组名称');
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
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">分组名称</span>
        <input
          autoFocus
          value={value}
          maxLength={40}
          onChange={(event) => setValue(event.target.value)}
          placeholder="例如：前端 / 数据 / 写作"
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
          取消
        </button>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : null}
          {editing ? '保存名称' : '创建分组'}
          {!pending ? <ArrowUpRight size={14} /> : null}
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ 项目表单 */

function ProjectFormDialog({
  state,
  ownerName,
  onClose,
}: {
  state: FormState | null;
  ownerName: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const editing = state?.mode === 'edit';
  const [error, setError] = useState('');

  const key = state ? `${state.mode}-${state.project?.id ?? 'new'}` : 'closed';

  const save = useMutation({
    mutationFn: async (input: { name: string; description: string }) => {
      if (editing && state?.project) {
        return updateProject(state.project.id, {
          name: input.name,
          description: input.description || null,
        });
      }
      return createProject({ name: input.name, description: input.description, ownerName });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      toast.success(editing ? '项目已更新' : '项目已创建');
      onClose();
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : '保存失败');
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
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="text-[16px]">{editing ? '编辑项目' : '新建项目'}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {editing ? '修改名称或描述，不会影响项目内的提示词。' : '项目创建后即可在表格中添加提示词。'}
          </DialogDescription>
        </DialogHeader>

        <ProjectForm
          key={key}
          initialName={state?.project?.name ?? ''}
          initialDescription={state?.project?.description ?? ''}
          error={error}
          onSubmit={(input) => {
            setError('');
            if (!input.name.trim()) {
              setError('请填写项目名称');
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
function ProjectForm({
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
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">项目名称</span>
        <input
          autoFocus
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          placeholder="例如：前端重构 · 代码评审"
          className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
        />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
          描述 <span className="text-ink-3">（可选）</span>
        </span>
        <textarea
          value={description}
          rows={3}
          maxLength={200}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="这个项目解决什么问题、提示词大致怎么用"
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
          取消
        </button>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : null}
          {editing ? '保存修改' : '创建项目'}
          {!pending ? <ArrowUpRight size={14} /> : null}
        </button>
      </div>
    </form>
  );
}
