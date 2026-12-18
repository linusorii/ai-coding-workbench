import type { WebsiteCategory, WebsiteLink, WebsiteLoginStatus } from '@/cloud/types';
import { tr } from '@/lib/i18n';

/**
 * 网站链接模块的展示口径（唯一来源）。
 *
 * 与 `promptStatus.ts` 同构：存库用稳定英文枚举码，中文文案与语义色只在这里定义；
 * 颜色全部取自既有语义 token，不新增硬编码色值。
 */

export const DEFAULT_WEBSITE_LOGIN_STATUS: WebsiteLoginStatus = 'not_logged_in';

export interface WebsiteLoginStatusOption {
  value: WebsiteLoginStatus;
  label: string;
  badgeClassName: string;
  dotClassName: string;
}

export const WEBSITE_LOGIN_STATUS_OPTIONS: readonly WebsiteLoginStatusOption[] = [
  { value: 'not_logged_in', label: '未登录', badgeClassName: 'bg-surface-2 text-ink-2', dotClassName: 'bg-ink-3' },
  { value: 'active', label: '登录态正常', badgeClassName: 'v-status-tint-success text-success', dotClassName: 'bg-success' },
  { value: 'expired', label: '登录态失效', badgeClassName: 'v-status-tint-danger text-danger', dotClassName: 'bg-danger' },
];

const LOGIN_STATUS_VALUES = new Set<string>(WEBSITE_LOGIN_STATUS_OPTIONS.map((option) => option.value));

/** 旧数据 / 非法值收敛为「未登录」 */
export function normalizeWebsiteLoginStatus(value: unknown): WebsiteLoginStatus {
  return typeof value === 'string' && LOGIN_STATUS_VALUES.has(value)
    ? (value as WebsiteLoginStatus)
    : DEFAULT_WEBSITE_LOGIN_STATUS;
}

export function websiteLoginStatusOption(value: unknown): WebsiteLoginStatusOption {
  const status = normalizeWebsiteLoginStatus(value);
  return WEBSITE_LOGIN_STATUS_OPTIONS.find((option) => option.value === status) ?? WEBSITE_LOGIN_STATUS_OPTIONS[0];
}

export function websiteLoginStatusLabel(value: unknown): string {
  return tr(websiteLoginStatusOption(value).label);
}

export interface WebsiteCategoryOption {
  value: WebsiteCategory;
  label: string;
}

export const WEBSITE_CATEGORY_OPTIONS: readonly WebsiteCategoryOption[] = [
  { value: 'dev', label: '开发工具' },
  { value: 'ai', label: 'AI 平台' },
  { value: 'design', label: '设计素材' },
  { value: 'productivity', label: '协作办公' },
  { value: 'cloud', label: '云服务' },
  { value: 'media', label: '内容与社媒' },
  { value: 'learning', label: '学习资源' },
  { value: 'other', label: '其他' },
];

const CATEGORY_VALUES = new Set<string>(WEBSITE_CATEGORY_OPTIONS.map((option) => option.value));

/** 合法分类原样返回；缺省 / 空 / 非法按「未分类」处理 */
export function normalizeWebsiteCategory(value: unknown): WebsiteCategory | null {
  return typeof value === 'string' && CATEGORY_VALUES.has(value) ? (value as WebsiteCategory) : null;
}

export function websiteCategoryLabel(value: unknown): string {
  const category = normalizeWebsiteCategory(value);
  if (!category) return tr('未分类');
  const option = WEBSITE_CATEGORY_OPTIONS.find((item) => item.value === category);
  return option ? tr(option.label) : tr('未分类');
}

/* ------------------------------------------------------------------ 标签 */

export const MAX_WEBSITE_TAGS = 12;
export const MAX_WEBSITE_TAG_LENGTH = 24;

/** 生成一个合法标签：去首尾空白并折叠内部空白；空串返回 '' */
export function sanitizeWebsiteTag(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_WEBSITE_TAG_LENGTH);
}

/** 归一化标签数组：去空、忽略大小写去重、截断数量与长度 */
export function normalizeWebsiteTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const tag = sanitizeWebsiteTag(item);
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_WEBSITE_TAGS) break;
  }
  return out;
}

/** 给标签输入框追加一个标签；返回新数组，空 / 重复 / 满额时返回原数组引用表示无变化 */
export function appendWebsiteTag(tags: string[], raw: string): string[] {
  const tag = sanitizeWebsiteTag(raw);
  if (!tag) return tags;
  if (tags.length >= MAX_WEBSITE_TAGS) return tags;
  const key = tag.toLowerCase();
  if (tags.some((item) => item.toLowerCase() === key)) return tags;
  return [...tags, tag];
}

/* ------------------------------------------------------------------ 网址 */

export const MAX_WEBSITE_URL_LENGTH = 2048;
export const WEBSITE_URL_ERROR = '请输入以 http:// 或 https:// 开头的有效网址';

export interface ParsedWebsiteUrl {
  url: string | null;
  error: string | null;
}

/**
 * 规范化用户填写的网站链接：
 *   · 空值 → { url: null, error: null }
 *   · 缺协议自动补 `https://`
 *   · 只允许 http / https 且必须有主机名；其它协议（javascript: / ftp: 等）一律拒绝
 */
export function parseWebsiteUrl(raw: string | null | undefined): ParsedWebsiteUrl {
  const text = String(raw ?? '').trim();
  if (!text) return { url: null, error: null };
  if (text.length > MAX_WEBSITE_URL_LENGTH) return { url: null, error: WEBSITE_URL_ERROR };
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) ? text : `https://${text}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { url: null, error: WEBSITE_URL_ERROR };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { url: null, error: WEBSITE_URL_ERROR };
  }
  if (!parsed.hostname || /\s/.test(candidate)) return { url: null, error: WEBSITE_URL_ERROR };
  const normalized = parsed.toString();
  if (normalized.length > MAX_WEBSITE_URL_LENGTH) return { url: null, error: WEBSITE_URL_ERROR };
  return { url: normalized, error: null };
}

/** 快捷判断：返回规范化后的合法网址，否则 null */
export function validWebsiteUrl(raw: string | null | undefined): string | null {
  const parsed = parseWebsiteUrl(raw);
  return parsed.error ? null : parsed.url;
}

/** 展示用主机名（去掉开头的 www.），解析失败返回空串 */
export function websiteHost(raw: string | null | undefined): string {
  const url = validWebsiteUrl(raw);
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export const PASSWORD_MASK = '••••••••';

export function websiteLinkDisplayName(link: Pick<WebsiteLink, 'name'> | null | undefined): string {
  const name = link?.name?.trim();
  return name || tr('未命名网站');
}
