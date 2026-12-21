import type { SharedReviewStatus, SharedSourceKind } from '@/cloud/types';

/**
 * 共享内容（共享记事本 / 共享网站链接）的领域常量：状态枚举、中文标签与筛选选项。
 * 用户端与总后台共用同一份映射，避免两处各写一套后文案漂移。
 */

/**
 * 可选的审核状态（后台行内下拉的选项）。
 *
 * **删除不是审核状态**，它是一次不可恢复的内容删除动作，因此不在这里 ——
 * 放在操作列的「更多」菜单里、并且必须走二次确认。混进状态下拉会让"误选"直接毁数据。
 */
export const SHARED_REVIEW_STATUS_OPTIONS: Array<{ value: SharedReviewStatus; label: string }> = [
  { value: 'pending', label: '待审核' },
  { value: 'approved', label: '审核通过' },
  { value: 'invalid', label: '无效' },
  { value: 'disputed', label: '异议' },
];

/** 状态文案（含已删除）：删除项不在下拉里，但历史行与徽标仍要能正确显示 */
const SHARED_REVIEW_LABELS: Record<SharedReviewStatus, string> = {
  pending: '待审核',
  approved: '审核通过',
  invalid: '无效',
  disputed: '异议',
  deleted: '已删除',
};

/** 审核筛选下拉：全部状态 + 待审核 / 审核通过 / 无效 / 异议（删除项不在列表中出现） */
export const SHARED_REVIEW_FILTER_OPTIONS: Array<{ value: SharedReviewStatus | 'all'; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'pending', label: '待审核' },
  { value: 'approved', label: '审核通过' },
  { value: 'invalid', label: '无效' },
  { value: 'disputed', label: '异议' },
];

export const SHARED_SOURCE_OPTIONS: Array<{ value: SharedSourceKind | 'all'; label: string }> = [
  { value: 'all', label: '全部来源' },
  { value: 'user', label: '用户分享' },
  { value: 'platform', label: '平台分享' },
];

/** 总后台两页共用的筛选状态：关键词 + 来源分类 + 审核状态 */
export interface SharedFilterState {
  keyword: string;
  source: SharedSourceKind | 'all';
  status: SharedReviewStatus | 'all';
}

export const EMPTY_SHARED_FILTERS: SharedFilterState = { keyword: '', source: 'all', status: 'all' };

export function sharedReviewLabel(status: SharedReviewStatus): string {
  return SHARED_REVIEW_LABELS[status] ?? status;
}

export function sharedSourceLabel(kind: SharedSourceKind): string {
  return kind === 'platform' ? '平台分享' : '用户分享';
}

/** 总后台 StatusBadge 的色调键（与 platform-admin/ui.tsx 的 toneBadge 对齐） */
export function sharedReviewTone(status: SharedReviewStatus): 'green' | 'amber' | 'red' | 'gray' {
  switch (status) {
    case 'approved':
      return 'green';
    case 'pending':
      return 'amber';
    case 'disputed':
      return 'red';
    default:
      return 'gray';
  }
}
