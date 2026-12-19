import type { WebsiteLink, WebsiteLoginStatus } from '@/cloud/types';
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
