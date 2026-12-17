/**
 * 附件（PDF / zip / svg / 设计稿…）的存储与下载。
 *
 * 为什么放在数据库的 `prompt_files` 而不是对象存储：
 *   · 平台对象存储的 CORS 白名单不包含宿主注入的 `x-client-info` 头，
 *     浏览器里任何 `/storage/*` 请求都会被预检拒掉（实测 upload 与签名接口都 403）；
 *   · 数据库这条路已经验证可用，且附件与正文同源：RLS 规则一致，
 *     管理员在后台也能读到租户附件，不会出现"正文看得到、附件打不开"。
 *
 * 为什么不内联进 prompts.content：
 *   附件动辄几 MB，base64 进正文会让列表查询（`select *`）背着所有附件，
 *   表格、搜索、详情全部被拖慢。单独一张表，列表就只查得到正文。
 */

/** 单个附件上限。超过就在浏览器侧拦下并明确报错，不做静默截断 */
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * 允许的扩展名白名单。
 *
 * 用扩展名而不是 MIME：Office 系与设计稿的 MIME 在不少系统上是
 * `application/octet-stream`，按 MIME 判断会把它们全部挡掉。
 * 明确排除可执行文件（exe/bat/cmd/ps1/msi/dll/scr/vbs）。
 */
const ALLOWED_EXT = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'json', 'rtf', 'epub',
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg', 'ico',
  'fig', 'sketch', 'psd', 'ai', 'xd',
  'html', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'vue', 'yml', 'yaml', 'sql', 'py', 'java', 'go', 'rs', 'toml',
]);

export interface AttachmentMeta {
  id: number;
  name: string;
  size: number;
  mime: string;
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isAttachmentAllowed(file: File): boolean {
  return ALLOWED_EXT.has(fileExtension(file.name));
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** ArrayBuffer → base64（分块拼接，5MB 也不会爆调用栈） */
function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function uploadAttachment(file: File, promptId: number): Promise<AttachmentMeta> {
  if (file.size > ATTACHMENT_MAX_BYTES) {
    throw new Error(`「${file.name}」超过 ${formatBytes(ATTACHMENT_MAX_BYTES)}，请压缩后再添加`);
  }
  if (!isAttachmentAllowed(file)) {
    throw new Error(`不支持「${file.name}」这种格式，请换用 PDF / 文档 / 压缩包 / 图片`);
  }

  const base64 = toBase64(await file.arrayBuffer());
  // 本地版：附件与正文一起存在本机 data/db.json（同一套 id 空间）
  const res = await fetch('/api/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt_id: promptId,
      name: file.name,
      mime: file.type || 'application/octet-stream',
      size: file.size,
      data: base64,
    }),
  });
  const payload = (await res.json().catch(() => null)) as
    | { id: number; name: string; size: number; mime: string; error?: string }
    | null;
  if (!res.ok || !payload) {
    throw new Error(payload?.error || '附件保存失败，请稍后重试');
  }
  return { id: payload.id, name: payload.name, size: payload.size, mime: payload.mime };
}

/**
 * 下载：按 id 取回 base64，在浏览器里转成 Blob 再触发保存。
 *
 * 不用签名 URL —— 平台存储的签名接口在浏览器里同样被 CORS 拦；
 * 数据库这条读路径本来就走会话鉴权，越权拿别人的 id 会被 RLS 挡掉（返回空）。
 */
export async function downloadAttachment(id: number, name: string): Promise<void> {
  if (!Number.isFinite(id)) throw new Error('附件标识无效');
  const res = await fetch(`/api/files/${id}`);
  if (res.status === 404) throw new Error('附件不存在');
  if (!res.ok) throw new Error('附件下载失败');
  const row = (await res.json()) as { name: string | null; mime: string | null; data: string };
  if (!row?.data) throw new Error('附件内容为空');
  const bytes = fromBase64(row.data);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: row.mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = row.name || name || 'attachment';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 交给浏览器读完再释放
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
