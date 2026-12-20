/**
 * 附件上传与读取（本地客户端）。
 *
 * 文件本体由本地服务写入项目专属文件夹（`<dataDir>/projects/<projectId>/files/`），
 * db.json 的 prompt_files 只保存元数据；正文里存 `<a data-attachment>` 标签，
 * 链接指向 `/api/files/:id/raw`。读取时一律带账号会话头取回原始字节并转 Blob URL，
 * 不把会话 token 放进 URL，也不依赖对象存储签名地址。
 */
import { getAccountToken } from './data.local';

/** 单个附件上限（与服务端 FILE_MAX_BYTES 保持一致） */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

export type AttachmentKind = 'image' | 'file';

export interface AttachmentMeta {
  id: number;
  did: string;
  code: string;
  owner_id: string;
  project_id: number | null;
  prompt_id: number | null;
  notebook_id: number | null;
  /** 落盘后的存储文件名（含后缀）；标签上显示的就是它 */
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
  folder: string;
  storage_path: string;
  url: string;
  created_at: string;
  updated_at: string;
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function authHeaders(): Record<string, string> {
  const token = getAccountToken();
  return token ? { 'x-pd-account': token } : {};
}

export interface UploadScope {
  /** 提示词附件：服务端据此推导所属项目 */
  promptId?: number;
  /** 记事本附件：服务端据此推导所属项目（全局记事本推导为 null） */
  notebookId?: number;
  /** 直接指定项目 id；null 表示全局记事本 */
  projectId?: number | null;
}

/**
 * 上传原始文件（不做压缩/截断）。
 * `nameOverride` 用于给剪贴板里的无意义文件名（image.png / blob）换成可读截图名。
 */
export async function uploadAttachment(
  file: File,
  scope: UploadScope,
  nameOverride?: string,
): Promise<AttachmentMeta> {
  if (file.size > ATTACHMENT_MAX_BYTES) {
    throw new Error(`「${file.name || '文件'}」超过 ${formatBytes(ATTACHMENT_MAX_BYTES)}，无法粘贴`);
  }
  const params = new URLSearchParams();
  if (scope.promptId !== undefined) params.set('prompt_id', String(scope.promptId));
  if (scope.notebookId !== undefined) params.set('notebook_id', String(scope.notebookId));
  if (scope.projectId !== undefined && scope.projectId !== null) params.set('project_id', String(scope.projectId));
  params.set('name', nameOverride ?? file.name ?? '');
  params.set('mime', file.type || 'application/octet-stream');

  let res: Response;
  try {
    res = await fetch(`/api/files?${params.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
      body: file,
    });
  } catch {
    throw new Error('本地数据服务未连接，附件保存失败');
  }
  const payload = (await res.json().catch(() => null)) as (AttachmentMeta & { error?: string }) | null;
  if (!res.ok || !payload) {
    throw new Error(payload?.error || `附件保存失败（HTTP ${res.status}）`);
  }
  return payload;
}

/** 剪贴板截图常见无意义名（image.png / blob）→ 换成带时间戳的可读存储名 */
const GENERIC_CLIPBOARD_NAME = /^(image|blob|untitled)(\.\w+)?$/i;

const MIME_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
};

function stampName(prefix: string, mime: string, fallbackName = ''): string {
  const ext = MIME_EXTENSION[mime.toLowerCase()] || fileExtension(fallbackName) || 'bin';
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${prefix}-${stamp}.${ext}`;
}

/**
 * 剪贴板里的文件常常只有 image.png / blob 这类无意义名：换成带时间戳的可读名。
 * 有意义的名字返回 undefined（沿用原文件名）。
 */
export function fallbackPastedName(file: File): string | undefined {
  if (file.name && !GENERIC_CLIPBOARD_NAME.test(file.name)) return undefined;
  const mime = (file.type || '').toLowerCase();
  return stampName(mime.startsWith('image/') ? '截图' : '粘贴文件', mime, file.name || '');
}

/** data URL（图片内联形态）→ Blob；粘贴回编辑器时据此把内联图重新物化为附件 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('图片数据无效');
  const meta = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  const mime = /^data:([^;,]+)/i.exec(meta)?.[1] ?? 'application/octet-stream';
  if (!/;base64/i.test(meta)) {
    return new Blob([decodeURIComponent(body)], { type: mime });
  }
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

/** 无文件名的内联图片按 mime 生成可读名（与剪贴板截图同一命名规则） */
export function inlineImageName(blob: Blob): string {
  return stampName(blob.type.startsWith('image/') ? '截图' : '粘贴文件', blob.type);
}

/**
 * 同一附件只取一次原始字节：缩略图、原图弹窗、复制到剪贴板共用同一份 Blob。
 * `getAttachmentObjectUrl` 从这份 Blob 派生并在进程内复用同一个 Blob URL。
 */
const blobCache = new Map<number, Promise<Blob>>();
const objectUrlCache = new Map<number, string>();

export function loadAttachmentBlob(id: number): Promise<Blob> {
  if (!Number.isFinite(id) || id <= 0) return Promise.reject(new Error('附件标识无效'));
  const cached = blobCache.get(id);
  if (cached) return cached;
  const task = (async (): Promise<Blob> => {
    let res: Response;
    try {
      res = await fetch(`/api/files/${id}/raw`, { headers: authHeaders() });
    } catch {
      throw new Error('本地数据服务未连接，无法读取附件');
    }
    if (!res.ok) {
      let message = '附件读取失败';
      try {
        const payload = (await res.json()) as { error?: string } | null;
        if (payload?.error) message = payload.error;
      } catch {
        /* 保持默认文案 */
      }
      throw new Error(message);
    }
    return res.blob();
  })();
  blobCache.set(id, task);
  task.catch(() => {
    if (blobCache.get(id) === task) blobCache.delete(id);
  });
  return task;
}

/**
 * 在系统文件管理器中打开附件所在目录并选中文件。
 * 定位由本地宿主完成（Windows explorer /select、macOS open -R、Linux 打开目录），
 * 前端只带会话头请求，不把绝对路径写进正文或 URL。
 */
export async function revealAttachment(id: number): Promise<void> {
  if (!Number.isFinite(id) || id <= 0) throw new Error('附件标识无效');
  let res: Response;
  try {
    res = await fetch(`/api/files/${id}/reveal`, { method: 'POST', headers: authHeaders() });
  } catch {
    throw new Error('本地数据服务未连接，无法打开文件夹');
  }
  if (res.ok) return;
  let message = '打开所在文件夹失败';
  try {
    const payload = (await res.json()) as { error?: string } | null;
    if (payload?.error) message = payload.error;
  } catch {
    /* 保持默认文案 */
  }
  throw new Error(message);
}

export function getAttachmentObjectUrl(id: number): Promise<string> {
  const cached = objectUrlCache.get(id);
  if (cached) return Promise.resolve(cached);
  return loadAttachmentBlob(id).then((blob) => {
    const existing = objectUrlCache.get(id);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    objectUrlCache.set(id, url);
    return url;
  });
}
