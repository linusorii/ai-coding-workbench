import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Maximize2, Minimize2, X } from 'lucide-react';
import type { WebsiteLink } from '@/cloud/types';
import type { WebsiteLinkPatch } from '@/cloud/data';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { WebsiteTagsInput } from '@/components/websites/WebsiteTagsInput';
import { AUTOSAVE_INTERVAL_MS, EXPANDED_MARGIN, SAVE_DEBOUNCE_MS } from '@/lib/autosave';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';
import {
  WEBSITE_CATEGORY_OPTIONS,
  WEBSITE_LOGIN_STATUS_OPTIONS,
  normalizeWebsiteCategory,
  normalizeWebsiteLoginStatus,
  normalizeWebsiteTags,
  parseWebsiteUrl,
} from '@/lib/websiteMeta';

export type WebsiteEditableField = 'login_status' | 'name' | 'category' | 'tags' | 'url';

export interface WebsiteEditingState {
  link: WebsiteLink;
  field: WebsiteEditableField;
}

const FIELD_LABELS: Record<WebsiteEditableField, string> = {
  login_status: '登录状态',
  name: '名称',
  category: '分类',
  tags: '标签',
  url: '网站链接',
};

const PANEL_WIDTH = 880;
const COMPACT_PANEL_WIDTH = 293;

/**
 * 网站链接单元格编辑弹窗（居中 Radix Dialog）：
 * 登录状态 / 分类为 293px 紧凑选项列表（点选即保存并关闭）；
 * 名称 / 网站链接 / 标签为 880px 编辑器，自动保存节拍与提示词单元格完全一致
 * （900ms 防抖 + 10s 心跳 + 关闭前 flush；保存串行；失败留在弹窗显示原因）。
 * 编号由服务端生成且只读，不在此编辑器内。
 */
export function WebsiteCellEditor({
  editing,
  suggestions,
  onClose,
  onSave,
}: {
  editing: WebsiteEditingState | null;
  suggestions: string[];
  onClose: () => void;
  onSave: (id: number, patch: WebsiteLinkPatch) => Promise<void>;
}) {
  const [draftText, setDraftText] = useState('');
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [seed, setSeed] = useState(0);
  const [error, setError] = useState('');
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'invalid'>('idle');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);

  const textRef = useRef('');
  const tagsRef = useRef<string[]>([]);
  const dirtyRef = useRef(false);
  const seqRef = useRef(0);
  const inflightRef = useRef<Promise<unknown> | null>(null);
  const timerRef = useRef(0);
  const runSaveRef = useRef<() => Promise<boolean>>(async () => true);
  const closeRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    if (!editing) return;
    const { link, field } = editing;
    textRef.current =
      field === 'login_status'
        ? link.login_status
        : field === 'category'
          ? (link.category ?? '')
          : field === 'name'
            ? (link.name ?? '')
            : field === 'url'
              ? (link.url ?? '')
              : '';
    tagsRef.current = link.tags ?? [];
    setDraftText(textRef.current);
    setDraftTags(tagsRef.current);
    setSeed((value) => value + 1);
    setError('');
    setSaveState('idle');
    setSavedAt(null);
    setExpanded(false);
    dirtyRef.current = false;
    seqRef.current = 0;
    window.clearTimeout(timerRef.current);
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    const measure = (): void => setViewportHeight(window.innerHeight);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [editing]);

  const buildPatch = (): WebsiteLinkPatch | null => {
    if (!editing) return null;
    const field = editing.field;
    if (field === 'login_status') return { login_status: normalizeWebsiteLoginStatus(textRef.current) };
    if (field === 'category') return { category: textRef.current ? normalizeWebsiteCategory(textRef.current) : null };
    if (field === 'tags') return { tags: normalizeWebsiteTags(tagsRef.current) };
    if (field === 'name') return { name: textRef.current.trim().slice(0, 120) || null };
    const parsed = parseWebsiteUrl(textRef.current);
    if (parsed.error) {
      setError(parsed.error);
      return null;
    }
    return { url: parsed.url };
  };

  const runSave = async (): Promise<boolean> => {
    if (!editing) return true;
    if (inflightRef.current) await inflightRef.current;
    if (!dirtyRef.current) return true;

    const patch = buildPatch();
    if (!patch) {
      setSaveState('invalid');
      return false;
    }

    const seq = seqRef.current;
    dirtyRef.current = false;
    setError('');
    setSaveState('saving');

    const task = onSave(editing.link.id, patch);
    inflightRef.current = task.then(
      () => undefined,
      () => undefined,
    );
    try {
      await task;
      if (seqRef.current !== seq) dirtyRef.current = true;
      setSaveState(dirtyRef.current ? 'dirty' : 'saved');
      setSavedAt(Date.now());
      return true;
    } catch (cause) {
      dirtyRef.current = true;
      setSaveState('error');
      setError(cause instanceof Error ? cause.message : tr('自动保存失败'));
      return false;
    } finally {
      inflightRef.current = null;
    }
  };
  runSaveRef.current = runSave;

  const scheduleSave = (): void => {
    dirtyRef.current = true;
    seqRef.current += 1;
    setSaveState('dirty');
    setError('');
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void runSaveRef.current();
    }, SAVE_DEBOUNCE_MS);
  };

  useEffect(() => {
    if (!editing) return;
    const id = window.setInterval(() => {
      if (dirtyRef.current) void runSaveRef.current();
    }, AUTOSAVE_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [editing]);

  const close = async (): Promise<void> => {
    window.clearTimeout(timerRef.current);
    if (inflightRef.current) await inflightRef.current.catch(() => undefined);
    if (dirtyRef.current) {
      const ok = await runSaveRef.current();
      if (!ok) return;
    }
    onClose();
  };
  closeRef.current = close;

  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;

  /** 枚举字段：点选即保存并关闭，失败留在弹窗显示原因 */
  const chooseValue = (value: string): void => {
    if (!editing) return;
    textRef.current = value;
    setDraftText(value);
    dirtyRef.current = true;
    seqRef.current += 1;
    setSaveState('dirty');
    void closeRef.current();
  };

  useEffect(() => {
    if (!editing || !expanded) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || saveStateRef.current === 'saving') return;
      event.preventDefault();
      void closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, expanded]);

  if (!editing) return null;

  const { field } = editing;
  const label = FIELD_LABELS[field];
  const compact = field === 'login_status' || field === 'category';
  const panelMaxHeight = Math.max(0, expanded ? viewportHeight - EXPANDED_MARGIN * 2 : viewportHeight - 24);
  const editorMax = Math.max(96, Math.round(panelMaxHeight - 100));

  const statusText =
    saveState === 'saving'
      ? tr('保存中…')
      : saveState === 'dirty'
        ? tr('未保存')
        : saveState === 'error'
          ? tr('保存失败')
          : saveState === 'invalid'
            ? tr('内容不合法')
            : saveState === 'saved' && savedAt
              ? tr('已保存 {time}', { time: new Date(savedAt).toLocaleTimeString('zh-CN', { hour12: false }) })
              : tr('自动保存');

  const panel = (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-1.5 pt-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[13.5px] font-medium text-ink-1">{tr(label)}</span>
          <span
            className={cn(
              'shrink-0 text-[11px]',
              saveState === 'error' || saveState === 'invalid'
                ? 'text-danger'
                : saveState === 'saved'
                  ? 'text-success'
                  : 'text-ink-3',
            )}
          >
            {statusText}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={expanded ? tr('还原') : tr('最大化')}
            title={expanded ? tr('还原') : tr('最大化')}
            className="grid h-7 w-7 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            onClick={() => void close()}
            aria-label={tr('关闭')}
            className="grid h-7 w-7 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3">
        {field === 'login_status' ? (
          <div role="listbox" aria-label={tr('选择登录状态')} className="flex flex-col gap-0.5">
            {WEBSITE_LOGIN_STATUS_OPTIONS.map((option) => {
              const active = normalizeWebsiteLoginStatus(textRef.current || draftText) === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-login-status-option={option.value}
                  onClick={() => chooseValue(option.value)}
                  className={cn(
                    'flex h-8 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] transition-colors',
                    active ? 'bg-selected font-medium text-ink-1' : 'text-ink-1 hover:bg-hover',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', option.dotClassName)} />
                  <span className="flex-1">{tr(option.label)}</span>
                  {active ? <Check size={13} className="shrink-0 text-brand" /> : null}
                </button>
              );
            })}
          </div>
        ) : field === 'category' ? (
          <div role="listbox" aria-label={tr('选择分类')} className="flex flex-col gap-0.5">
            {[{ value: '', label: '未分类' }, ...WEBSITE_CATEGORY_OPTIONS].map((option) => {
              const current = normalizeWebsiteCategory(textRef.current) ?? '';
              const active = current === option.value;
              return (
                <button
                  key={option.value || 'none'}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-category-option={option.value || 'none'}
                  onClick={() => chooseValue(option.value)}
                  className={cn(
                    'flex h-8 items-center gap-2 rounded-md px-2.5 text-left text-[12.5px] transition-colors',
                    active ? 'bg-selected font-medium text-ink-1' : 'text-ink-1 hover:bg-hover',
                  )}
                >
                  <span className="flex-1">{tr(option.label)}</span>
                  {active ? <Check size={13} className="shrink-0 text-brand" /> : null}
                </button>
              );
            })}
          </div>
        ) : field === 'tags' ? (
          <div style={{ maxHeight: editorMax, overflowY: 'auto' }}>
            <WebsiteTagsInput
              key={seed}
              tags={draftTags}
              suggestions={suggestions}
              autoFocus
              dataAttr="cell"
              onChange={(next) => {
                tagsRef.current = next;
                setDraftTags(next);
                scheduleSave();
              }}
            />
          </div>
        ) : field === 'url' ? (
          <Input
            key={seed}
            autoFocus
            value={draftText}
            onChange={(event) => {
              textRef.current = event.target.value;
              setDraftText(event.target.value);
              scheduleSave();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void close();
              }
            }}
            placeholder={tr('https://example.com')}
            className="h-10 text-[13px]"
          />
        ) : (
          <Input
            key={seed}
            autoFocus
            value={draftText}
            onChange={(event) => {
              textRef.current = event.target.value;
              setDraftText(event.target.value);
              scheduleSave();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void close();
              }
            }}
            placeholder={tr('未命名网站')}
            className="h-10 text-[13px]"
          />
        )}

        {error ? (
          <div className="mt-2 rounded-sm bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger" data-cell-error>
            {error}
          </div>
        ) : null}
      </div>
    </>
  );

  if (expanded) {
    return createPortal(
      <div className="fixed inset-0 z-[90] bg-black/30" role="presentation">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={tr('编辑{column}', { column: tr(label) })}
          data-website-cell-editor=""
          className="fixed flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop"
          style={{ inset: EXPANDED_MARGIN }}
        >
          {panel}
        </div>
      </div>,
      document.body,
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-website-cell-editor=""
        aria-label={tr('编辑{column}', { column: tr(label) })}
        className="flex max-h-[calc(100dvh-24px)] max-w-none flex-col gap-0 overflow-hidden rounded-xl border border-line bg-surface p-0 shadow-pop sm:max-w-none"
        style={{ width: `min(${compact ? COMPACT_PANEL_WIDTH : PANEL_WIDTH}px, calc(100vw - 24px))` }}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (saveState === 'saving') event.preventDefault();
        }}
      >
        {panel}
      </DialogContent>
    </Dialog>
  );
}
