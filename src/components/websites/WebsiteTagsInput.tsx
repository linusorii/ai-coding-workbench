import { useRef, useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { tr } from '@/lib/i18n';
import { MAX_WEBSITE_TAGS, appendWebsiteTag, sanitizeWebsiteTag } from '@/lib/websiteMeta';

/**
 * 标签输入：胶囊列表 + 行内输入。
 * Enter / 逗号（含中文逗号）添加；空输入时 Backspace 删除最后一个；点 × 删除；失焦时提交未完成的输入。
 * 受控组件，上限与去重规则来自 websiteMeta，服务端会再校验一次。
 */
export function WebsiteTagsInput({
  tags,
  suggestions = [],
  onChange,
  autoFocus = false,
  dataAttr,
}: {
  tags: string[];
  suggestions?: string[];
  onChange: (next: string[]) => void;
  autoFocus?: boolean;
  dataAttr?: string;
}) {
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const flush = (): void => {
    const tag = sanitizeWebsiteTag(input);
    if (!tag) {
      setInput('');
      return;
    }
    const next = appendWebsiteTag(tags, tag);
    if (next !== tags) onChange(next);
    setInput('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      flush();
      return;
    }
    if (event.key === 'Backspace' && input === '' && tags.length > 0) {
      event.preventDefault();
      onChange(tags.slice(0, -1));
    }
  };

  const full = tags.length >= MAX_WEBSITE_TAGS;
  const lowerSet = new Set(tags.map((tag) => tag.toLowerCase()));
  const remaining = suggestions.filter((tag) => !lowerSet.has(tag.toLowerCase())).slice(0, 8);

  return (
    <div
      data-tags-input={dataAttr ?? ''}
      onClick={() => inputRef.current?.focus()}
      className="flex min-h-[80px] w-full cursor-text flex-wrap content-start items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2.5 py-2 text-[12.5px] transition-colors focus-within:border-brand"
    >
      {tags.map((tag) => (
        <span
          key={tag}
          data-tag-chip={tag}
          className="inline-flex h-6 max-w-full items-center gap-1 rounded-pill bg-surface px-2 text-[12px] text-ink-1"
        >
          <span className="truncate">{tag}</span>
          <button
            type="button"
            aria-label={tr('移除标签 {tag}', { tag })}
            onClick={(event) => {
              event.stopPropagation();
              onChange(tags.filter((item) => item !== tag));
            }}
            className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            <X size={11} />
          </button>
        </span>
      ))}
      {full ? (
        <span className="px-1 text-[11.5px] text-ink-3">{tr('最多 {n} 个标签', { n: MAX_WEBSITE_TAGS })}</span>
      ) : (
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          value={input}
          maxLength={24}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={flush}
          placeholder={tags.length === 0 ? tr('输入标签后按 Enter 或逗号添加') : tr('继续添加标签…')}
          data-tags-field=""
          className="h-6 min-w-[140px] flex-1 bg-transparent px-1 text-[12.5px] text-ink-1 outline-none placeholder:text-ink-3"
        />
      )}

      {remaining.length > 0 ? (
        <div className="mt-1 flex w-full flex-wrap items-center gap-1 border-t border-line-soft pt-2">
          <span className="mr-1 text-[11px] text-ink-3">{tr('已有标签')}</span>
          {remaining.map((tag) => (
            <button
              key={tag}
              type="button"
              data-tag-suggestion={tag}
              onClick={(event) => {
                event.stopPropagation();
                const next = appendWebsiteTag(tags, tag);
                if (next !== tags) onChange(next);
              }}
              className={cn(
                'inline-flex h-5 items-center gap-1 rounded-pill bg-surface px-1.5 text-[11px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1',
              )}
            >
              <Plus size={10} /> {tag}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
