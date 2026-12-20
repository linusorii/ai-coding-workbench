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
import { StatusBadge } from './ui';

/**
 * 共享内容管理页的公共筛选与展示件（共享记事本 / 共享网站链接两页共用）：
 * 列表上方的搜索框、来源分类（全部 / 用户分享 / 平台分享）、审核状态
 * （全部状态 / 待审核 / 审核通过 / 无效 / 异议），以及状态展示与状态下拉。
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
      <select
        value={value.source}
        onChange={(event) => onChange({ ...value, source: event.target.value as SharedSourceKind | 'all' })}
        data-admin-shared-source=""
        aria-label={tr('来源分类')}
        className="input h-9 !w-[128px]"
      >
        {SHARED_SOURCE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {tr(option.label)}
          </option>
        ))}
      </select>
      <select
        value={value.status}
        onChange={(event) => onChange({ ...value, status: event.target.value as SharedReviewStatus | 'all' })}
        data-admin-shared-status=""
        aria-label={tr('审核状态')}
        className="input h-9 !w-[128px]"
      >
        {SHARED_REVIEW_FILTER_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {tr(option.label)}
          </option>
        ))}
      </select>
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

/** 审核状态下拉：默认待审核，可选 待审核 / 审核通过 / 无效 / 异议 / 删除 */
export function SharedReviewSelect({
  value,
  onChange,
  itemId,
}: {
  value: SharedReviewStatus;
  onChange: (next: SharedReviewStatus) => void;
  itemId: number;
}) {
  return (
    <select
      value={value}
      data-shared-review-select={itemId}
      aria-label={tr('审核状态')}
      onChange={(event) => onChange(event.target.value as SharedReviewStatus)}
      className="input h-8 w-[106px] !py-0 text-[12px]"
    >
      {SHARED_REVIEW_STATUS_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>
          {tr(option.label)}
        </option>
      ))}
    </select>
  );
}
