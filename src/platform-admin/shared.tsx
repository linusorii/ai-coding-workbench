import { Search } from 'lucide-react';
import { tr } from '@/lib/i18n';
import {
  SHARED_REVIEW_FILTER_OPTIONS,
  SHARED_REVIEW_STATUS_OPTIONS,
  SHARED_SOURCE_OPTIONS,
  sharedReviewLabel,
  sharedReviewTone,
  sharedSourceLabel,
  type SharedFilterState,
} from '@/lib/sharedContent';
import type { SharedReviewStatus, SharedSourceKind } from '@/cloud/types';
import { ColorSelect, Kebab, StatusBadge } from './ui';

/**
 * 共享内容管理页的公共筛选与展示件（共享记事本 / 共享网站链接两页共用）：
 * 列表上方的搜索框、来源分类（全部 / 用户分享 / 平台分享）、审核状态
 * （全部状态 / 待审核 / 审核通过 / 无效 / 异议），以及状态展示、状态下拉与操作列「更多」菜单。
 */

export function SharedAdminFilters({
  value,
  onChange,
}: {
  value: SharedFilterState;
  onChange: (next: SharedFilterState) => void;
}) {
  return (
    <>
      <div className="relative">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
        <input
          value={value.keyword}
          onChange={(event) => onChange({ ...value, keyword: event.target.value })}
          placeholder={tr('搜索编号、名称、内容或分享人')}
          data-admin-shared-search=""
          className="input input-icon-left h-9 !w-[260px]"
        />
      </div>
      {/* 筛选下拉与后台其它下拉同一套自绘控件（原生 select 的展开项样式不可控、与设计语言不一致） */}
      <span data-admin-shared-source="" className="inline-flex">
        <ColorSelect
          value={value.source}
          title={tr('来源分类')}
          options={SHARED_SOURCE_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
          onChange={(next) => onChange({ ...value, source: next as SharedSourceKind | 'all' })}
        />
      </span>
      <span data-admin-shared-status="" className="inline-flex">
        <ColorSelect
          value={value.status}
          title={tr('审核状态')}
          options={SHARED_REVIEW_FILTER_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
          onChange={(next) => onChange({ ...value, status: next as SharedReviewStatus | 'all' })}
        />
      </span>
    </>
  );
}

export function SharedSourceBadge({ kind, owner }: { kind: SharedSourceKind; owner?: string | null }) {
  return (
    <div className="min-w-0">
      <span
        className={
          kind === 'platform'
            ? 'inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] text-emerald-700'
            : 'inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[10.5px] text-gray-600'
        }
      >
        {tr(sharedSourceLabel(kind))}
      </span>
      {owner ? <div className="mt-1 max-w-[170px] truncate text-[11px] text-ink-3">{owner}</div> : null}
    </div>
  );
}

export function SharedReviewBadge({ status }: { status: SharedReviewStatus }) {
  return <StatusBadge status={status} label={tr(sharedReviewLabel(status))} tone={sharedReviewTone(status)} />;
}

/** 审核状态下拉：待审核 / 审核通过 / 无效 / 异议。删除不在这里，走操作列的「更多」菜单 */
export function SharedReviewSelect({
  value,
  onChange,
  itemId,
}: {
  value: SharedReviewStatus;
  onChange: (next: SharedReviewStatus) => void;
  itemId: number;
}) {
  /* 历史行可能已是「已删除」：仍要能显示出来，但不能被主动选回来 */
  const options = [
    ...(value === 'deleted' ? [{ value: 'deleted', label: tr('已删除'), tone: 'gray' }] : []),
    ...SHARED_REVIEW_STATUS_OPTIONS.map((option) => ({
      value: option.value,
      label: tr(option.label),
      tone: sharedReviewTone(option.value),
    })),
  ];
  return (
    <span data-shared-review-select={itemId} className="inline-flex">
      <ColorSelect
        value={value}
        title={tr('审核状态')}
        options={options}
        onChange={(next) => onChange(next as SharedReviewStatus)}
      />
    </span>
  );
}

/**
 * 行内「更多」菜单（操作列最右的三竖点）：删除这类不可恢复动作只放在这里，
 * 与状态下拉分开 —— 状态下拉是日常审核动作，删除是破坏性动作，混在一起容易误选。
 */
export function SharedRowActions({ itemId, onDelete }: { itemId: number; onDelete: () => void }) {
  return (
    <span data-admin-shared-actions={itemId} className="inline-flex">
      <Kebab
        title={tr('更多操作')}
        items={[
          {
            label: tr('删除'),
            danger: true,
            confirm: {
              title: tr('删除这条共享内容？'),
              message: tr('删除后它会立即从列表与所有用户端消失，且无法恢复。'),
              okText: tr('删除'),
            },
            onClick: onDelete,
          },
        ]}
      />
    </span>
  );
}
