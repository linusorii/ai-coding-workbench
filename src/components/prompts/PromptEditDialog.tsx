import { lazy, Suspense, useRef, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import { toast } from 'sonner';
import { updatePrompt } from '@/cloud/data';
import type { Prompt, PromptStatus } from '@/cloud/types';
import { PROMPT_STATUS_OPTIONS, normalizePromptStatus } from '@/lib/promptStatus';
import { normalizeRich, toEditorHtml } from '@/lib/richtext';
import type { RichTextEditorHandle } from '@/components/editor/RichTextEditor';

const RichTextEditor = lazy(() =>
  import('@/components/editor/RichTextEditor').then((module) => ({ default: module.RichTextEditor })),
);
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/**
 * 整条记录的编辑表单（更多 → 编辑入口）。单元格双击是另一条更快的路径。
 *
 * 字段顺序与表格列一致：状态 / 模块 → 提示词内容 / 提炼总结 → 使用工具 / 使用模型；
 * 编号不出现在界面中（数据层保留只读编号）；弹窗宽度与单元格编辑弹窗一致（880px）。
 * 状态下拉使用 Radix Select（统一表面 / 边框 / 阴影令牌），明暗主题都清晰可读，不用原生 `<select>`。
 */
export function PromptEditDialog({
  prompt,
  onClose,
  onSaved,
}: {
  prompt: Prompt | null;
  onClose: () => void;
  onSaved: (next: Prompt) => void;
}) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (draft: {
    status: PromptStatus;
    module: string;
    content: string;
    refined_summary: string;
    tool: string;
    model: string;
  }): Promise<void> => {
    if (!prompt) return;
    setError('');
    const content = normalizeRich(draft.content) ?? '';
    if (!content.trim() && !draft.module.trim()) {
      setError(tr('提示词内容与模块至少填写一项'));
      return;
    }
    setSaving(true);
    try {
      const next = await updatePrompt(prompt.id, {
        status: draft.status,
        module: draft.module.trim() || null,
        content,
        refined_summary: normalizeRich(draft.refined_summary),
        tool: draft.tool.trim() || null,
        model: draft.model.trim() || null,
      });
      toast.success(tr('提示词已保存'));
      onSaved(next);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('保存失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-prompt-edit-dialog=""
        className="max-h-[92vh] w-[min(880px,calc(100vw-24px))] max-w-none overflow-y-auto sm:max-w-none"
      >
        <DialogHeader>
          <DialogTitle className="text-[16px]">{tr('编辑提示词')}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {tr('保存后立即生效，表格中的单元格会同步更新。')}
          </DialogDescription>
        </DialogHeader>

        {prompt ? (
          <PromptForm
            key={prompt.id}
            prompt={prompt}
            error={error}
            saving={saving}
            onCancel={onClose}
            onSubmit={(draft) => void save(draft)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PromptForm({
  prompt,
  error,
  saving,
  onSubmit,
  onCancel,
}: {
  prompt: Prompt;
  error: string;
  saving: boolean;
  onSubmit: (draft: {
    status: PromptStatus;
    module: string;
    content: string;
    refined_summary: string;
    tool: string;
    model: string;
  }) => void;
  onCancel: () => void;
}) {
  const [status, setStatus] = useState<PromptStatus>(normalizePromptStatus(prompt.status));
  const [moduleName, setModuleName] = useState(prompt.module ?? '');
  const [content, setContent] = useState(prompt.content);
  const [refined, setRefined] = useState(prompt.refined_summary ?? '');
  const [tool, setTool] = useState(prompt.tool ?? '');
  const [model, setModel] = useState(prompt.model ?? '');
  /** 两个编辑区各自可能在处理图片，用计数避免"一个完成就把保存放开" */
  const [busy, setBusy] = useState(0);
  const contentRef = useRef<RichTextEditorHandle | null>(null);
  const refinedRef = useRef<RichTextEditorHandle | null>(null);
  const trackBusy = (active: boolean): void => setBusy((value) => Math.max(0, value + (active ? 1 : -1)));

  const collect = () => ({
    status,
    module: moduleName,
    content: contentRef.current?.getHTML() ?? content,
    refined_summary: refinedRef.current?.getHTML() ?? refined,
    tool,
    model,
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(collect());
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="block" data-prompt-field="status">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('状态')}</span>
          <Select value={status} onValueChange={(value) => setStatus(normalizePromptStatus(value))}>
            <SelectTrigger
              aria-label={tr('状态')}
              data-prompt-status-select=""
              className="h-9 w-full border-line bg-surface-2 text-[13px] text-ink-1 focus-visible:border-brand"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    PROMPT_STATUS_OPTIONS.find((option) => option.value === status)?.dotClassName ?? 'bg-ink-3',
                  )}
                />
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent position="popper" className="z-[120]">
              {PROMPT_STATUS_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value} data-status-option={option.value}>
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', option.dotClassName)} />
                  {tr(option.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="block" data-prompt-field="module">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('模块')}</span>
          <Input
            value={moduleName}
            maxLength={40}
            onChange={(event) => setModuleName(event.target.value)}
            placeholder={tr('例如：需求澄清 / 代码评审')}
            className="h-9 text-[13px]"
          />
        </label>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div data-prompt-field="content">
          <div className="mb-1.5 text-[12px] font-medium text-ink-2">{tr('提示词内容')}</div>
          <Suspense fallback={<div className="h-[320px] animate-pulse rounded-md border border-line bg-surface-2" />}>
            <RichTextEditor
              ref={contentRef}
              promptId={prompt.id}
              projectId={prompt.project_id}
              initialHtml={toEditorHtml(content)}
              placeholder={tr('粘贴完整提示词，支持加粗、列表、代码、表格')}
              minHeight={260}
              onChange={setContent}
              onBusyChange={trackBusy}
              onSubmit={() => onSubmit(collect())}
            />
          </Suspense>
        </div>

        <div data-prompt-field="refined_summary">
          <div className="mb-1.5 text-[12px] font-medium text-ink-2">
            {tr('提炼总结')}<span className="font-normal text-ink-3">{tr('（通用版，可单独复制）')}</span>
          </div>
          <Suspense fallback={<div className="h-[320px] animate-pulse rounded-md border border-line bg-surface-2" />}>
            <RichTextEditor
              ref={refinedRef}
              promptId={prompt.id}
              projectId={prompt.project_id}
              initialHtml={toEditorHtml(refined)}
              placeholder={tr('去掉具体项目信息，留下可复用的结构与约束')}
              minHeight={260}
              onChange={setRefined}
              onBusyChange={trackBusy}
              onSubmit={() => onSubmit(collect())}
            />
          </Suspense>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block" data-prompt-field="tool">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('使用工具')}</span>
          <Input
            value={tool}
            onChange={(event) => setTool(event.target.value)}
            className="h-9 text-[13px]"
          />
        </label>
        <label className="block" data-prompt-field="model">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('使用模型')}</span>
          <Input
            value={model}
            onChange={(event) => setModel(event.target.value)}
            className="h-9 text-[13px]"
          />
        </label>
      </div>

      {error ? (
        <div className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
          {error}
        </div>
      ) : null}

      <DialogFooter className="gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
        >
          {tr('取消')}
        </button>
        {busy > 0 ? <span className="mr-1 self-center text-[11.5px] text-ink-3">{tr('正在处理图片…')}</span> : null}
        <button
          type="submit"
          disabled={saving || busy > 0}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {tr('保存')}
        </button>
      </DialogFooter>
    </form>
  );
}
