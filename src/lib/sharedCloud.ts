import type { SharedNotebook, SharedSyncResult, SharedWebsiteLink } from '@/cloud/types';
import { CLOUD_BASE_URL, CLOUD_SHARE_CODE } from './product';

/**
 * 云端共享池客户端（桌面客户端 ↔ 线上实例）。
 *
 * 为什么需要它：只有「共享记事本 / 共享网站链接」上云，其余用户数据留在本机。
 * 桌面客户端没有服务端库，因此分享要提交**自包含快照**（`/publish`），同步直接从线上拉。
 *
 * 身份：客户端用户用自己的线上账号（手机号 + 密码）登录，token 存本机 localStorage；
 * 分享/同步都带 `x-pd-account`。未登录时不发请求，由 UI 引导登录。
 */
const TOKEN_KEY = 'promptdesk.shared-cloud-token';
const ACCOUNT_KEY = 'promptdesk.shared-cloud-account';
const DEVICE_KEY = 'promptdesk.shared-cloud-device';

export interface SharedCloudAccount {
  id: string;
  seq?: number;
  email: string;
  phone?: string | null;
  name: string;
  is_admin: boolean;
}

export class SharedCloudAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SharedCloudAuthError';
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 本机安装标识：参与 `client_ref` 幂等键，避免不同机器上同名记事本互相顶掉 */
export function deviceId(): string {
  const existing = readStorage(DEVICE_KEY);
  if (existing) return existing;
  const created = `dev_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  writeStorage(DEVICE_KEY, created);
  return created;
}

export function getSharedCloudToken(): string | null {
  return readStorage(TOKEN_KEY);
}

export function getSharedCloudAccount(): SharedCloudAccount | null {
  const raw = readStorage(ACCOUNT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SharedCloudAccount;
  } catch {
    return null;
  }
}

export function setSharedCloudSession(token: string, account: SharedCloudAccount): void {
  writeStorage(TOKEN_KEY, token);
  writeStorage(ACCOUNT_KEY, JSON.stringify(account));
}

export function clearSharedCloudSession(): void {
  writeStorage(TOKEN_KEY, null);
  writeStorage(ACCOUNT_KEY, null);
}

export function isSharedCloudSignedIn(): boolean {
  return Boolean(getSharedCloudToken());
}

export function cloudBaseUrl(): string {
  return CLOUD_BASE_URL;
}

async function request<T>(path: string, init: RequestInit = {}, withAuth = true): Promise<T> {
  const token = getSharedCloudToken();
  if (withAuth && !token) throw new SharedCloudAuthError('请先登录云端共享账号');
  const joiner = path.includes('?') ? '&' : '?';
  const url = `${CLOUD_BASE_URL}${path}${joiner}sharecode=${encodeURIComponent(CLOUD_SHARE_CODE)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(withAuth && token ? { 'x-pd-account': token } : {}),
        ...(init.headers || {}),
      },
    });
  } catch {
    throw new Error('连不上云端共享服务：请检查网络后重试');
  }
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (response.status === 401) {
    clearSharedCloudSession();
    throw new SharedCloudAuthError('云端共享账号登录已失效，请重新登录');
  }
  if (!response.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : `云端返回 ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

/** 手机号 / 邮箱 + 密码登录线上账号（与线上总后台同一套账号） */
export async function loginSharedCloud(account: string, password: string): Promise<SharedCloudAccount> {
  const result = await request<{ token?: string; account?: SharedCloudAccount; error?: string }>(
    '/api/auth/password',
    { method: 'POST', body: JSON.stringify({ account, password }) },
    false,
  );
  if (!result?.token || !result.account) throw new Error(result?.error || '登录失败');
  setSharedCloudSession(result.token, result.account);
  return result.account;
}

/**
 * 发布一条本地记事本快照。
 * `content` 必须是自包含 HTML（本地编辑器里的图片本来就是内联 data URL）。
 */
export async function publishSharedNotebook(input: {
  name: string;
  content: string;
  scope?: 'global' | 'project';
  context?: string | null;
  notebookId?: number | null;
  projectId?: number | null;
  updatedAt?: string | null;
}): Promise<SharedNotebook> {
  const clientRef = [
    deviceId(),
    'nb',
    input.notebookId ?? 'local',
    input.updatedAt ?? '',
  ].join(':');
  return request<SharedNotebook>('/api/shared-notebooks/publish', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name,
      content: input.content,
      source_scope: input.scope ?? 'global',
      source_context: input.context ?? null,
      source_notebook_id: input.notebookId ?? null,
      source_project_id: input.projectId ?? null,
      client_ref: clientRef,
    }),
  });
}

/** 发布一条本地网站链接（只传名称与网址，账号密码永远不上云） */
export async function publishSharedWebsiteLink(input: {
  name: string | null;
  url: string;
  collectionName?: string | null;
  linkId?: number | null;
}): Promise<SharedWebsiteLink> {
  const clientRef = [deviceId(), 'wl', input.linkId ?? 'local', input.url].join(':');
  return request<SharedWebsiteLink>('/api/shared-website-links/publish', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name,
      url: input.url,
      source_collection_name: input.collectionName ?? null,
      client_ref: clientRef,
    }),
  });
}

export function syncSharedNotebooksRemote(since: string | null): Promise<SharedSyncResult<SharedNotebook>> {
  const query = since ? `?since=${encodeURIComponent(since)}` : '';
  return request<SharedSyncResult<SharedNotebook>>(`/api/shared-notebooks/sync${query}`);
}

export function syncSharedWebsiteLinksRemote(since: string | null): Promise<SharedSyncResult<SharedWebsiteLink>> {
  const query = since ? `?since=${encodeURIComponent(since)}` : '';
  return request<SharedSyncResult<SharedWebsiteLink>>(`/api/shared-website-links/sync${query}`);
}
