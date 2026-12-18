import DOMPurify from 'dompurify';

/**
 * 富文本的「存储格式」约定。
 *
 * 数据库里存 HTML（编辑器产物），但历史数据与用户直接粘贴的纯文本必须原样保留：
 * 因此所有读写都先判断"这段字符串是不是编辑器生成的 HTML"，不是就按纯文本处理并转义。
 *
 * 允许的标签只有提示词真正需要的这些——不允许 style / class / 链接，
 * 避免把 Markdown 里随手写的 `<div>` 或外部粘贴的样式带进页面。
 *
 * 图片例外：历史内容里粘贴的截图可能仍是 `data:image/...` 内联形态，因此 `img`
 * 只放行 data URL；附件标签是 `<a data-attachment href="/api/files/:id/raw">`，
 * 链接也只放行本地附件读取路径。
 */
const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'b', 'em', 'i', 's', 'strike', 'code', 'pre',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'blockquote', 'hr', 'img', 'span', 'a',
];

/**
 * 附件标签样式由 `[data-attachment]` 选择器提供，不放行 class / style；
 * 粘贴进来的 HTML 无法借 class 影响页面。
 */
const ALLOWED_ATTR = [
  'src', 'alt', 'width', 'height', 'title', 'href',
  'data-attachment', 'data-file', 'data-name', 'data-size', 'data-mime',
  'data-kind', 'data-url', 'data-path', 'data-code',
];

/** 只接受内联图片（data:image/...）与本地附件读取链接；外链、脚本、外部样式一律不放行 */
const SAFE_URI = /^(?:data:image\/(?:png|jpeg|jpg|webp|gif);base64,|\/api\/files\/\d+\/raw$)/i;

const RICH_PATTERN = /<(p|br|strong|b|em|i|s|strike|code|pre|ul|ol|li|h[1-3]|blockquote|hr|img)(\s|\/|>)/i;

/** 这段字符串是否已是编辑器生成的 HTML */
export function looksRich(value: string | null | undefined): boolean {
  if (!value) return false;
  // 附件节点是 span（历史）/ a（新标签），不在 RICH_PATTERN 的标签列表里，单独认一下
  return RICH_PATTERN.test(value) || /<(?:span|a)[^>]*data-attachment/i.test(value);
}

export function sanitizeRich(value: string): string {
  if (!value) return '';
  return DOMPurify.sanitize(value, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: SAFE_URI,
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 纯文本 → 编辑器可接受的 HTML（保留换行，转义所有标签） */
export function toEditorHtml(value: string | null | undefined): string {
  const text = value ?? '';
  if (looksRich(text)) return sanitizeRich(text);
  if (!text.trim()) return '<p></p>';
  return `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;
}

/** 富文本 → 纯文本（表格摘要、搜索、复制走这条路径） */
export function richToText(value: string | null | undefined): string {
  const raw = value ?? '';
  if (!raw) return '';
  if (!looksRich(raw)) return raw;
  const safe = sanitizeRich(raw);
  if (typeof document === 'undefined') {
    return safe.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
  }
  const host = document.createElement('div');
  host.innerHTML = safe;
  // innerText 会把块级元素之间的边界变成换行，正是列表里想要的摘要形态
  return (host.innerText || host.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

export function isRichEmpty(value: string | null | undefined): boolean {
  // 只有图片、没有文字的内容不能算空——否则保存时会被规范化成 null，图片就丢了
  return richToText(value).trim().length === 0 && !hasRichImage(value);
}

/** 内容里是否含内联图片 */
export function hasRichImage(value: string | null | undefined): boolean {
  if (!value) return false;
  return /<img\s[^>]*src=/i.test(value);
}

/** 内联图片张数（表格里做「含 N 张图片」提示用） */
export function countRichImages(value: string | null | undefined): number {
  if (!value) return 0;
  return (value.match(/<img\s[^>]*src=/gi) ?? []).length;
}

/** 写入数据库前的规范化：空内容统一为 null（content 例外，保持空串） */
export function normalizeRich(value: string): string | null {
  const html = sanitizeRich(value);
  return isRichEmpty(html) ? null : html;
}
