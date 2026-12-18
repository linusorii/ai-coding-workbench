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

/** 同一附件只取一次原始字节：缩略图、原图弹窗共用同一个 Blob URL */
const objectUrlCache = new Map<number, Promise<string>>();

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
  if (!Number.isFinite(id) || id <= 0) return Promise.reject(new Error('附件标识无效'));
  const cached = objectUrlCache.get(id);
  if (cached) return cached;
  const task = (async (): Promise<string> => {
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
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  })();
  objectUrlCache.set(id, task);
  task.catch(() => {
    if (objectUrlCache.get(id) === task) objectUrlCache.delete(id);
  });
  return task;
}
