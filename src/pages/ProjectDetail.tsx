import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  FileText,
  Loader2,
  Plus,
  Search,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/cloud/auth';
import { useProject, usePrompts } from '@/cloud/hooks';
import { createPrompt, deletePrompt, reorderPrompts, updatePrompt, type PromptPatch } from '@/cloud/data';
import type { Prompt } from '@/cloud/types';
import { promptStatusLabel } from '@/lib/promptStatus';
import { descRowNumber, withDescSortOrder } from '@/lib/sortOrder';
import { PromptTable, PromptDetailDialog } from '@/components/prompts/PromptTable';
import { NotebooksBar } from '@/components/prompts/NotebooksBar';
import { PromptEditDialog } from '@/components/prompts/PromptEditDialog';
import { tr } from '@/lib/i18n';

/**
 * 项目详情 —— 提示词工作台。
 *
 * 数据流：React Query 负责首次加载与缓存；进入页面后提示词副本落到本地 `rows`，
 * 单元格编辑直接改本地副本并写库（失败回滚由单元格负责），这样连续编辑多个单元格
 * 不会被一次全量刷新打断。新增 / 删除属于结构性变化，才让项目计数失效重取。
 */
export default function ProjectDetail() {
  const params = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projectId = Number(params.id);
  const { session } = useAuth();
  const uid = session?.user.id ?? null;

  const projectQuery = useProject(Number.isFinite(projectId) ? projectId : null, uid);
  const promptsQuery = usePrompts(Number.isFinite(projectId) ? projectId : null, uid);

  const [rows, setRows] = useState<Prompt[]>([]);
  const [keyword, setKeyword] = useState('');
  const [adding, setAdding] = useState(false);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [detail, setDetail] = useState<Prompt | null>(null);
  const [editing, setEditing] = useState<Prompt | null>(null);

  useEffect(() => {
    if (promptsQuery.data) setRows(promptsQuery.data);
  }, [promptsQuery.data]);

  const filtered = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    if (!key) return rows;
    return rows.filter((row) =>
      [row.code, promptStatusLabel(row.status), row.module ?? '', row.content, row.tool ?? '', row.model ?? '']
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

  const patch = async (id: number, next: PromptPatch): Promise<void> => {
    const updated = await updatePrompt(id, next);
    setRows((current) => current.map((row) => (row.id === id ? updated : row)));
  };

  /**
   * 拖拽排序：先本地重排（手感即时），再一次性写库；失败回滚。
   * 过滤状态下禁用（表格里传 reorderDisabled），否则下标对应的是过滤后的数组，会串位。
   */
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
      await reorderPrompts(projectId, renumbered.map((row) => row.id));
    } catch (cause) {
      setRows(before);
      toast.error(cause instanceof Error ? cause.message : tr('调整顺序失败'));
    }
  };

  const remove = async (id: number): Promise<void> => {
    await deletePrompt(id);
    setRows((current) => current.filter((row) => row.id !== id));
    await queryClient.invalidateQueries({ queryKey: ['projects'] });
    toast.success(tr('提示词已删除'));
  };

  const add = async (): Promise<void> => {
    if (adding) return;
    setAdding(true);
    try {
      const maxSort = rows.reduce((max, row) => Math.max(max, row.sort_order), 0);
      const created = await createPrompt(projectId, maxSort + 1);
      setRows((current) => [...current, created]);
      setKeyword('');
      setFocusId(created.id);
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      toast.success(tr('已新增一行，双击单元格开始填写'));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : tr('新增失败'));
    } finally {
      setAdding(false);
    }
  };

  if (projectQuery.isPending) {
    return (
      <div className="flex h-[40vh] items-center justify-center gap-2 text-[13px] text-ink-3">
        <Loader2 size={16} className="animate-spin" /> {tr('正在加载项目…')}
      </div>
    );
  }

  if (projectQuery.error || !projectQuery.data) {
    return (
      <div className="mx-auto mt-10 max-w-[420px] rounded-xl border border-line bg-surface p-6 text-center">
        <TriangleAlert size={20} className="mx-auto text-danger" />
        <div className="mt-2 text-[14px] font-medium text-ink-1">{tr('项目不存在或无权访问')}</div>
        <p className="mt-1 text-[12.5px] leading-5 text-ink-3">
          {projectQuery.error instanceof Error ? projectQuery.error.message : tr('它可能已被删除，或属于其他租户。')}
        </p>
        <button
          type="button"
          onClick={() => navigate('/projects')}
          className="mt-4 h-9 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
        >
          {tr('返回项目列表')}
        </button>
      </div>
    );
  }

  const project = projectQuery.data;

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[260px]">
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink-1">{project.name}</h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-action="add-prompt"
            onClick={() => void add()}
            disabled={adding}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />}
            {tr('新增提示词')}
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-[300px]">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder={tr('搜索模块、内容、工具或模型')}
            className="h-9 w-full rounded-md border border-line bg-surface-2 pl-9 pr-3 text-[13px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
          />
        </div>
        <div className="text-[11.5px] text-ink-3">
          {tr('双击单元格打开编辑弹窗')}
        </div>
      </div>

      <NotebooksBar projectId={projectId} />

      {promptsQuery.isPending ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-[54px] animate-pulse rounded-lg border border-line bg-surface-2" />
          ))}
        </div>
      ) : promptsQuery.error ? (
        <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
          {tr('提示词加载失败：{error}', {
            error: promptsQuery.error instanceof Error ? promptsQuery.error.message : tr('未知错误'),
          })}
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-16 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-2 text-ink-2">
            <FileText size={20} />
          </span>
          <div className="text-[14px] font-medium text-ink-1">{tr('这个项目还没有提示词')}</div>
          <p className="max-w-[380px] text-[12.5px] leading-5 text-ink-3">
            {tr('新增一行之后，双击「模块」「提示词内容」「使用工具」「使用模型」任意单元格就能直接录入。')}
          </p>
          <button
            type="button"
            onClick={() => void add()}
            disabled={adding}
            className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />} {tr('新增第一条提示词')}
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface px-6 py-10 text-center text-[13px] text-ink-2">
          没有匹配「{keyword.trim()}」的提示词。
        </div>
      ) : (
        <PromptTable
          rows={filtered}
          rowNumber={(prompt) => numberById.get(prompt.id) ?? 0}
          onPatch={patch}
          onDelete={remove}
          onDetail={setDetail}
          onEdit={setEditing}
          focusId={focusId}
          onFocusConsumed={() => setFocusId(null)}
          onReorder={reorder}
          reorderDisabled={keyword.trim().length > 0}
          onAdd={add}
          adding={adding}
        />
      )}

      <PromptDetailDialog
        prompt={detail}
        onClose={() => setDetail(null)}
        onEdit={(prompt) => {
          setDetail(null);
          setEditing(prompt);
        }}
      />

      <PromptEditDialog
        prompt={editing}
        onClose={() => setEditing(null)}
        onSaved={(next) => setRows((current) => current.map((row) => (row.id === next.id ? next : row)))}
      />
    </div>
  );
}
