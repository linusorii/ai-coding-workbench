import type { SharedNotebook, SharedSyncResult, SharedWebsiteLink } from '@/cloud/types';
import { CLOUD_BASE_URL, CLOUD_SHARE_CODE } from './product';

/**
 * 云端共享池客户端（桌面客户端 ↔ 线上实例）。
 *
 * 为什么需要它：只有「共享记事本 / 共享网站链接」上云，其余用户数据留在本机。
 * 桌面客户端没有服务端库，因此分享要提交**自包含快照**（`/publish`），同步直接从线上拉。
 *
 * ## 身份：无感，不要用户再登录一次
 *
 * 用户能进工作台就说明本地账号已登录；共享只是同一产品内的一次数据同步，
 * 不该再要一次人工凭据。所以这里为「同一台机器的同一个本地账号」在云端
 * 自动建一个**设备影子账号**（`POST /api/shared-clients/session`）：
 *
 *   · `client_id` = 设备标识 + 本地账号 id —— 换账号就换身份，归属不串；
 *   · 客户端本地生成并保存 `secret`，凭它换长期会话，别人拿不到；
 *   · 会话与 secret 都按 `client_id` 分键存放，跨重启复用，用户全程无感；
 *   · token 过期（401）自动重建，不弹任何提示。
 *
 * 影子账号在云端无密码、无手机号、非管理员，**无法**被当成普通账号登录。
 */
const DEVICE_KEY = 'promptdesk.shared-cloud-device';

/** 身份：本地账号（`accountId` 用宿主里的 owner id，名称与邮箱只用于云端展示与归属） */
export interface SharedIdentity {
  accountId: string;
  name?: string | null;
  email?: string | null;
}

let identity: SharedIdentity | null = null;
let sessionInflight: Promise<string> | null = null;
/** 身份就绪的等待者：应用壳注入登录态前，同步/分享可能已被触发，这里等它而不是直接失败 */
let identityWaiters: Array<() => void> = [];

function tokenKey(clientId: string): string {
  return `promptdesk.shared-cloud-token.v2.${clientId}`;
}

function secretKey(clientId: string): string {
  return `promptdesk.shared-cloud-secret.v2.${clientId}`;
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

/** 应用壳在登录态变化时调用：注入/清空当前本地账号身份（清空即视为未登录，不再发共享请求） */
export function setSharedIdentity(next: SharedIdentity | null): void {
  identity = next && next.accountId ? next : null;
  const waiters = identityWaiters;
  identityWaiters = [];
  for (const wake of waiters) wake();
}

/** 等登录态就绪：只在「应用壳还没注入身份」这一瞬间用到，不是失败兜底 */
function waitForIdentity(timeoutMs = 6000): Promise<SharedIdentity | null> {
  if (identity) return Promise.resolve(identity);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve(identity);
    };
    identityWaiters.push(finish);
    window.setTimeout(finish, timeoutMs);
  });
}

export function hasSharedIdentity(): boolean {
  return identity !== null;
}

export function cloudBaseUrl(): string {
  return CLOUD_BASE_URL;
}

function clientIdOf(current: SharedIdentity): string {
  return `${deviceId()}#${current.accountId}`;
}

/** 随机 secret：只在首次注册时生成并落本地，换取会话的唯一凭据 */
function ensureSecret(clientId: string): string {
  const existing = readStorage(secretKey(clientId));
  if (existing) return existing;
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const created = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  writeStorage(secretKey(clientId), created);
  return created;
}

function cloudUrl(path: string): string {
  const joiner = path.includes('?') ? '&' : '?';
  return `${CLOUD_BASE_URL}${path}${joiner}sharecode=${encodeURIComponent(CLOUD_SHARE_CODE)}`;
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorOf(body: unknown, status: number): string {
  if (body && typeof body === 'object' && 'error' in body) return String((body as { error: unknown }).error);
  return `云端返回 ${status}`;
}

/**
 * 确保拿到云端会话（无感）。
 *
 * 首次：云端按 `client_id` 建影子账号并返回 token；
 * 之后：直接复用本地 token；token 过期时由 `request` 捕获 401 再走一次。
 */
export async function ensureSharedSession(force = false): Promise<string> {
  const current = identity ?? (await waitForIdentity());
  if (!current) throw new Error('本地账号尚未就绪');
  const clientId = clientIdOf(current);
  if (!force) {
    const cached = readStorage(tokenKey(clientId));
    if (cached) return cached;
  }
  if (sessionInflight) return sessionInflight;
  const task = (async (): Promise<string> => {
    const secret = ensureSecret(clientId);
    let response: Response;
    try {
      response = await fetch(cloudUrl('/api/shared-clients/session'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: clientId,
          secret,
          owner_name: current.name ?? '',
          owner_email: current.email ?? '',
        }),
      });
    } catch {
      throw new Error('连不上云端共享服务：请检查网络后重试');
    }
    const body = await readBody(response);
    if (!response.ok) throw new Error(errorOf(body, response.status));
    const token = body && typeof body === 'object' && 'token' in body ? String((body as { token: unknown }).token) : '';
    if (!token) throw new Error('云端未返回会话');
    writeStorage(tokenKey(clientId), token);
    return token;
  })().finally(() => {
    sessionInflight = null;
  });
  sessionInflight = task;
  return task;
}

export function resetSharedSession(): void {
  if (!identity) return;
  writeStorage(tokenKey(clientIdOf(identity)), null);
}

/**
 * 带身份的云端请求：自动确保会话；401 时重建会话并重试一次（token 过期自愈）。
 * 只有网络/服务端真失败才会冒泡到 UI，正常路径用户看不到任何登录提示。
 */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const send = async (token: string): Promise<Response> => {
    try {
      return await fetch(cloudUrl(path), {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          'x-pd-account': token,
          ...(init.headers || {}),
        },
      });
    } catch {
      throw new Error('连不上云端共享服务：请检查网络后重试');
    }
  };

  let token = await ensureSharedSession();
  let response = await send(token);
  if (response.status === 401) {
    token = await ensureSharedSession(true);
    response = await send(token);
  }
  const body = await readBody(response);
  if (!response.ok) {
    if (response.status === 401) throw new Error('云端共享会话已失效，请稍后重试');
    throw new Error(errorOf(body, response.status));
  }
  return body as T;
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
  const clientRef = [deviceId(), 'nb', input.notebookId ?? 'local', input.updatedAt ?? ''].join(':');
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
