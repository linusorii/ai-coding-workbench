import type { PromptStatus } from '@/cloud/types';
import { tr } from '@/lib/i18n';

/**
 * 提示词状态的展示口径（唯一来源）。
 *
 * 存库用稳定英文枚举码（见 PromptStatus），中文文案与语义色只在这里定义；
 * 颜色全部来自既有语义 token，不新增硬编码色值。
 */
export const DEFAULT_PROMPT_STATUS: PromptStatus = 'pending';

export interface PromptStatusOption {
  value: PromptStatus;
  label: string;
  /** 胶囊标签：背景 + 文字色 */
  badgeClassName: string;
  /** 标签内圆点色 */
  dotClassName: string;
}

export const PROMPT_STATUS_OPTIONS: readonly PromptStatusOption[] = [
  { value: 'pending', label: '待处理', badgeClassName: 'bg-surface-2 text-ink-2', dotClassName: 'bg-ink-3' },
  { value: 'ready', label: '待使用', badgeClassName: 'v-status-tint-info text-info', dotClassName: 'bg-info' },
  { value: 'in_progress', label: '进行中', badgeClassName: 'bg-brand-soft text-brand', dotClassName: 'bg-brand' },
  { value: 'done', label: '已完成', badgeClassName: 'v-status-tint-success text-success', dotClassName: 'bg-success' },
  { value: 'paused', label: '暂停', badgeClassName: 'v-status-tint-warning text-warning', dotClassName: 'bg-warning' },
  { value: 'invalid', label: '无效', badgeClassName: 'v-status-tint-danger text-danger', dotClassName: 'bg-danger' },
];

const STATUS_VALUES = new Set<string>(PROMPT_STATUS_OPTIONS.map((option) => option.value));

/** 把任意值收敛成合法状态：旧数据缺省 / 非法值一律按「待处理」 */
export function normalizePromptStatus(value: unknown): PromptStatus {
  return typeof value === 'string' && STATUS_VALUES.has(value) ? (value as PromptStatus) : DEFAULT_PROMPT_STATUS;
}

export function promptStatusOption(value: unknown): PromptStatusOption {
  const status = normalizePromptStatus(value);
  return PROMPT_STATUS_OPTIONS.find((option) => option.value === status) ?? PROMPT_STATUS_OPTIONS[0];
}

export function promptStatusLabel(value: unknown): string {
  return tr(promptStatusOption(value).label);
}
