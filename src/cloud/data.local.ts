import {
  CloudDataError,
  type AccountSnapshot,
  type AdminAuditRow,
  type AdminOverview,
  type AdminProjectRow,
  type AdminPromptRow,
  type Profile,
  type Project,
  type ProjectGroup,
  type ProjectNotebook,
  type Prompt,
  type PromptPatch,
  type SharedNotebook,
  type SharedNotebookPatch,
  type SharedSyncResult,
  type SharedWebsiteLink,
  type SharedWebsiteLinkPatch,
  type TenantRow,
  type WebsiteCollection,
  type WebsiteGroup,
  type WebsiteLink,
  type WebsiteLinkPatch,
} from './data.types';

/**
 * 数据访问层 —— 本机单机版实现。
 *
 * 2026-10-28 起本应用按「单机本地使用」运行：数据存在本机 `data/db.json`，
 * 由 `server/local-api.mjs` 提供 `/api/*`。页面仍然只 import 这里，
 * 所以从云端切到本地对 UI 是透明的。
 *
 * 与云端版的差异（刻意的）：
 *   · 没有登录/租户 —— 本机只有一个用户，`owner_id` 恒为 `local`；
 *   · 没有平台管理员那套，admin 相关接口返回空数据（本机后台没有意义）；
 *   · 错误文案由本地服务给出，不再有 RLS/PostgREST 错误码。
 *
 * 云端多租户实现见 `data.cloud.ts`，由 `data.ts` 按 LOCAL_MODE 分派。
 */

/** 本机账号会话 token：LocalAuthProvider 登录后写入，所有 /api 请求自动携带 */
export const ACCOUNT_TOKEN_KEY = 'promptdesk-account-token';

export function getAccountToken(): string | null {
  try {
    return localStorage.getItem(ACCOUNT_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAccountToken(token: string | null) {
  try {
    if (token) localStorage.setItem(ACCOUNT_TOKEN_KEY, token);
    else localStorage.removeItem(ACCOUNT_TOKEN_KEY);
  } catch {
    /* 隐私模式忽略 */
  }
}

export interface LocalAuthAccount {
  id: string;
  seq: number;
  email: string;
  phone?: string | null;
  name: string;
  provider: 'email' | 'google' | 'microsoft';
  status: 'active' | 'disabled';
  is_admin: boolean;
  created_at: string;
  last_login_at: string | null;
  updated_at: string;
}

export interface LocalAuthResult {
  token: string;
  account: LocalAuthAccount;
  profile: Profile;
}

/** 所有请求的唯一入口：统一错误文案，避免页面各自处理 */
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    const token = getAccountToken();
    res = await fetch(`/api${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-pd-account': token } : {}),
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new CloudDataError('本地数据服务未启动：请重新运行 一键启动.bat（或 npm run dev）');
  }

  if (res.status === 204) return undefined as T;

  let payload: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new CloudDataError('本地数据服务返回了非 JSON 内容');
    }
  }

  if (!res.ok) {
    const message =
      (payload as { error?: string } | null)?.error || `本地数据服务错误（HTTP ${res.status}）`;
    throw new CloudDataError(message);
  }
  return payload as T;
}

/** 供客户端数据页（src/client/api.ts）复用同一个本地请求入口与错误口径 */
export { api as localRequest };

/* ---------------------------------------------------------------- 本机账号登录 */

export async function requestLocalEmailCode(email: string): Promise<{
  email: string;
  code: string;
  verificationId: string;
  expiresIn: number;
  isExistingUser: boolean;
}> {
  return api('/auth/code', { method: 'POST', body: JSON.stringify({ email }) });
}

export async function loginLocalPassword(account: string, password: string): Promise<LocalAuthResult> {
  return api('/auth/password', { method: 'POST', body: JSON.stringify({ account, password }) });
}

export async function loginLocalEmail(email: string, code: string): Promise<LocalAuthResult> {
  return api('/auth/email', { method: 'POST', body: JSON.stringify({ email, code }) });
}

export async function loginLocalOAuth(provider: 'google' | 'microsoft'): Promise<LocalAuthResult> {
  return api('/auth/oauth', { method: 'POST', body: JSON.stringify({ provider }) });
}

export async function fetchLocalMe(): Promise<{ account: LocalAuthAccount; profile: Profile }> {
  return api('/auth/me');
}

export async function logoutLocal(): Promise<void> {
  await api('/auth/logout', { method: 'POST', body: '{}' });
}


/* ------------------------------------------------------------------ 本机档案 */

export async function fetchMyProfile(_ownerId?: string): Promise<Profile | null> {
  return api<Profile>('/profile');
}

export async function ensureProfile(user: {
  id: string;
  email?: string;
  name?: string;
}): Promise<Profile> {
  // 本地没有注册流程：档案固定，首次调用即返回
  const profile = await api<Profile>('/profile');
  if (user?.email && !profile.email) {
    return api<Profile>('/profile', {
      method: 'PATCH',
      body: JSON.stringify({ email: user.email }),
    });
  }
  return profile;
}

export async function updateMyProfile(
  _ownerId: string,
  patch: { display_name?: string; email?: string },
): Promise<Profile> {
  return api<Profile>('/profile', { method: 'PATCH', body: JSON.stringify(patch) });
}

/* ---------------------------------------------------------------- 项目 */

export async function listProjects(): Promise<Project[]> {
  return api<Project[]>('/projects');
}

export async function getProject(id: number): Promise<Project | null> {
  try {
    return await api<Project>(`/projects/${id}`);
  } catch (cause) {
    if (cause instanceof CloudDataError && /不存在/.test(cause.message)) return null;
    throw cause;
  }
}

export async function createProject(input: {
  name: string;
  description?: string | null;
  group_id?: number | null;
  /** 兼容云端签名；本地忽略（owner 恒为本机用户） */
  ownerName?: string;
}): Promise<Project> {
  return api<Project>('/projects', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateProject(
  id: number,
  patch: { name?: string; description?: string | null; notes?: string | null },
): Promise<Project> {
  return api<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function deleteProject(id: number): Promise<void> {
  await api<void>(`/projects/${id}`, { method: 'DELETE' });
}

/* ---------------------------------------------------------------- 项目分组 */

export async function listProjectGroups(): Promise<ProjectGroup[]> {
  return api<ProjectGroup[]>('/groups');
}

export async function createProjectGroup(name: string): Promise<ProjectGroup> {
  return api<ProjectGroup>('/groups', { method: 'POST', body: JSON.stringify({ name }) });
}

export async function renameProjectGroup(id: number, name: string): Promise<ProjectGroup> {
  return api<ProjectGroup>(`/groups/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function deleteProjectGroup(id: number): Promise<void> {
  await api<void>(`/groups/${id}`, { method: 'DELETE' });
}

export async function arrangeProjects(
  items: Array<{ id: number; group_id: number | null; sort_order: number }>,
): Promise<void> {
  await api<void>('/projects/arrange', { method: 'POST', body: JSON.stringify({ items }) });
}

export async function arrangeProjectGroups(ids: number[]): Promise<void> {
  await api<void>('/groups/arrange', { method: 'POST', body: JSON.stringify({ ids }) });
}

/* ---------------------------------------------------------------- 记事本 */

export async function listNotebooks(projectId: number): Promise<ProjectNotebook[]> {
  return api<ProjectNotebook[]>(`/projects/${projectId}/notebooks`);
}

export async function createNotebook(projectId: number, name: string): Promise<ProjectNotebook> {
  return api<ProjectNotebook>(`/projects/${projectId}/notebooks`, {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export async function renameNotebook(id: number, name: string): Promise<ProjectNotebook> {
  return api<ProjectNotebook>(`/notebooks/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function updateNotebookContent(id: number, content: string | null): Promise<ProjectNotebook> {
  return api<ProjectNotebook>(`/notebooks/${id}`, { method: 'PATCH', body: JSON.stringify({ content }) });
}

/** 记忆某个记事本弹窗的尺寸（宽度 / 高度，null 表示恢复默认） */
export async function updateNotebookPanelSize(
  id: number,
  size: { panel_width: number | null; panel_height: number | null },
): Promise<ProjectNotebook> {
  return api<ProjectNotebook>(`/notebooks/${id}`, { method: 'PATCH', body: JSON.stringify(size) });
}

export async function deleteNotebook(id: number): Promise<void> {
  await api<void>(`/notebooks/${id}`, { method: 'DELETE' });
}

export async function arrangeNotebooks(projectId: number, ids: number[]): Promise<void> {
  await api<void>('/notebooks/arrange', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, ids }),
  });
}

/* -------- 全局记事本（不属于任何项目，project_id = null） -------- */

export async function listGlobalNotebooks(): Promise<ProjectNotebook[]> {
  return api<ProjectNotebook[]>('/notebooks/global');
}

export async function createGlobalNotebook(name: string): Promise<ProjectNotebook> {
  return api<ProjectNotebook>('/notebooks/global', { method: 'POST', body: JSON.stringify({ name }) });
}

export async function reorderGlobalNotebooks(ids: number[]): Promise<void> {
  await api<void>('/notebooks/reorder', {
    method: 'POST',
    body: JSON.stringify({ scope: 'global', project_id: null, ids }),
  });
}

/** 把项目内的记事本转为全局，或挂到另一个项目（projectId = null 即全局） */
export async function moveNotebook(id: number, projectId: number | null): Promise<ProjectNotebook> {
  return api<ProjectNotebook>(`/notebooks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ project_id: projectId }),
  });
}

/* ---------------------------------------------------------------- 提示词 */

export async function listPrompts(projectId: number): Promise<Prompt[]> {
  return api<Prompt[]>(`/projects/${projectId}/prompts`);
}

/** 本地没有管理员视角，语义上与普通列表一致 */
export async function listProjectPromptsAsAdmin(projectId: number): Promise<Prompt[]> {
  return listPrompts(projectId);
}

export async function createPrompt(projectId: number, sortOrder: number): Promise<Prompt> {
  return api<Prompt>(`/projects/${projectId}/prompts`, {
    method: 'POST',
    body: JSON.stringify({ sort_order: sortOrder }),
  });
}

export async function updatePrompt(id: number, patch: PromptPatch): Promise<Prompt> {
  return api<Prompt>(`/prompts/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function reorderPrompts(projectId: number, ids: number[]): Promise<void> {
  await api<void>('/prompts/reorder', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, ids }),
  });
}

export async function deletePrompt(id: number): Promise<void> {
  await api<void>(`/prompts/${id}`, { method: 'DELETE' });
}

/* ---------------------------------------------------------------- 网站链接（资源） */

export async function listWebsiteGroups(): Promise<WebsiteGroup[]> {
  return api<WebsiteGroup[]>('/website-groups');
}

export async function createWebsiteGroup(name: string): Promise<WebsiteGroup> {
  return api<WebsiteGroup>('/website-groups', { method: 'POST', body: JSON.stringify({ name }) });
}

export async function renameWebsiteGroup(id: number, name: string): Promise<WebsiteGroup> {
  return api<WebsiteGroup>(`/website-groups/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) });
}

export async function deleteWebsiteGroup(id: number): Promise<void> {
  await api<void>(`/website-groups/${id}`, { method: 'DELETE' });
}

export async function arrangeWebsiteGroups(ids: number[]): Promise<void> {
  await api<void>('/website-groups/arrange', { method: 'POST', body: JSON.stringify({ ids }) });
}

export async function listWebsiteCollections(): Promise<WebsiteCollection[]> {
  return api<WebsiteCollection[]>('/website-collections');
}

export async function getWebsiteCollection(id: number): Promise<WebsiteCollection | null> {
  try {
    return await api<WebsiteCollection>(`/website-collections/${id}`);
  } catch (cause) {
    if (cause instanceof CloudDataError && /不存在/.test(cause.message)) return null;
    throw cause;
  }
}

export async function createWebsiteCollection(input: {
  name: string;
  description?: string | null;
  group_id?: number | null;
}): Promise<WebsiteCollection> {
  return api<WebsiteCollection>('/website-collections', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateWebsiteCollection(
  id: number,
  patch: { name?: string; description?: string | null },
): Promise<WebsiteCollection> {
  return api<WebsiteCollection>(`/website-collections/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteWebsiteCollection(id: number): Promise<void> {
  await api<void>(`/website-collections/${id}`, { method: 'DELETE' });
}

export async function arrangeWebsiteCollections(
  items: Array<{ id: number; group_id: number | null; sort_order: number }>,
): Promise<void> {
  await api<void>('/website-collections/arrange', { method: 'POST', body: JSON.stringify({ items }) });
}

export async function listWebsiteLinks(collectionId: number): Promise<WebsiteLink[]> {
  return api<WebsiteLink[]>(`/website-collections/${collectionId}/links`);
}

export async function createWebsiteLink(collectionId: number, sortOrder: number): Promise<WebsiteLink> {
  return api<WebsiteLink>(`/website-collections/${collectionId}/links`, {
    method: 'POST',
    body: JSON.stringify({ sort_order: sortOrder }),
  });
}

export async function updateWebsiteLink(id: number, patch: WebsiteLinkPatch): Promise<WebsiteLink> {
  return api<WebsiteLink>(`/website-links/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function reorderWebsiteLinks(collectionId: number, ids: number[]): Promise<void> {
  await api<void>('/website-links/reorder', {
    method: 'POST',
    body: JSON.stringify({ collection_id: collectionId, ids }),
  });
}

export async function deleteWebsiteLink(id: number): Promise<void> {
  await api<void>(`/website-links/${id}`, { method: 'DELETE' });
}

/** 移动到其它集合（`null` = 常用网站链接）：编号与 did 不变，只换归属并落到目标末尾 */
export async function moveWebsiteLink(id: number, targetCollectionId: number | null): Promise<WebsiteLink> {
  return api<WebsiteLink>(`/website-links/${id}/move`, {
    method: 'POST',
    body: JSON.stringify({ collection_id: targetCollectionId }),
  });
}

/** 复制到其它集合（`null` = 常用网站链接）：生成新的业务编号与 did，凭据与保活一并复制 */
export async function duplicateWebsiteLink(id: number, targetCollectionId: number | null): Promise<WebsiteLink> {
  return api<WebsiteLink>(`/website-links/${id}/duplicate`, {
    method: 'POST',
    body: JSON.stringify({ collection_id: targetCollectionId }),
  });
}

/* ---------------------------------------------------------------- 账号快照 / 后台 */

export async function fetchAccount(): Promise<AccountSnapshot> {
  try {
    const me = await fetchLocalMe();
    return { profile: me.profile, isAdmin: me.account.is_admin };
  } catch {
    return { profile: null, isAdmin: false };
  }
}

export async function checkPlatformAdmin(): Promise<boolean> {
  try {
    const me = await fetchLocalMe();
    return me.account.is_admin;
  } catch {
    return false;
  }
}

export async function fetchAdminOverview(): Promise<AdminOverview> {
  const data = await api<{
    accounts: number;
    activeAccounts: number;
    disabledAccounts: number;
    newAccounts7d: number;
    projects: number;
    prompts: number;
    recentAccounts: Array<{ id: string; name: string; email: string; provider: string; status: string; created_at: string }>;
    recentProjects: Array<{ id: number; name: string; updated_at: string; prompt_count: number }>;
  }>('/admin/overview');
  return {
    tenants: data.accounts,
    activeTenants: data.activeAccounts,
    newTenants7d: data.newAccounts7d,
    disabledTenants: data.disabledAccounts,
    projects: data.projects,
    prompts: data.prompts,
    recent: data.recentAccounts.map((a) => ({
      id: 0,
      action: 'account.registered',
      target: a.email || a.name,
      actor: a.provider,
      created_at: a.created_at,
    })),
    recentProjects: data.recentProjects,
  };
}

export async function listTenants(): Promise<TenantRow[]> {
  const rows = await api<
    Array<
      Profile & {
        provider?: string;
        project_count?: number;
        prompt_count?: number;
        projects?: Array<{ id: number; name: string; updated_at: string; prompt_count: number }>;
      }
    >
  >('/admin/accounts');
  return rows.map((row) => ({
    ...row,
    tenant_status: row.tenant_status ?? 'active',
    account_type: row.account_type ?? 'tenant',
    projects: [{ count: row.project_count ?? 0 }],
  })) as TenantRow[];
}

export async function listAllProjects(): Promise<AdminProjectRow[]> {
  return api<AdminProjectRow[]>('/admin/projects');
}

export async function listAllPrompts(_limit = 5000): Promise<AdminPromptRow[]> {
  // 后台只统计数量，不读取、不展示任何提示词内容
  return [];
}

export async function listAdminAudit(limit = 100): Promise<AdminAuditRow[]> {
  return api<AdminAuditRow[]>(`/admin/audit?limit=${limit}`);
}

export async function setTenantStatus(
  ownerId: string,
  status: 'disabled' | 'active',
  reason: string,
): Promise<void> {
  await api(`/admin/accounts/${encodeURIComponent(ownerId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status, reason }),
  });
}

export async function fetchTenantNameMap(): Promise<Map<string, string>> {
  return new Map();
}

/* ---------------------------------------------------------------- 常用网站链接（不属于任何集合） */

export async function listCommonWebsiteLinks(): Promise<WebsiteLink[]> {
  return api<WebsiteLink[]>('/common-website-links');
}

export async function createCommonWebsiteLink(sortOrder: number): Promise<WebsiteLink> {
  return api<WebsiteLink>('/common-website-links', {
    method: 'POST',
    body: JSON.stringify({ sort_order: sortOrder }),
  });
}

export async function reorderCommonWebsiteLinks(ids: number[]): Promise<void> {
  await api<void>('/common-website-links/reorder', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

/* ---------------------------------------------------------------- 共享内容（快照 + 审核 + 增量同步） */

function syncQuery(since: string | null): string {
  return since ? `?since=${encodeURIComponent(since)}` : '';
}

export async function syncSharedNotebooks(since: string | null = null): Promise<SharedSyncResult<SharedNotebook>> {
  return api<SharedSyncResult<SharedNotebook>>(`/shared-notebooks/sync${syncQuery(since)}`);
}

export async function shareNotebook(notebookId: number): Promise<SharedNotebook> {
  return api<SharedNotebook>('/shared-notebooks', {
    method: 'POST',
    body: JSON.stringify({ notebook_id: notebookId }),
  });
}

export async function saveSharedNotebookToGlobal(sharedId: number): Promise<ProjectNotebook> {
  return api<ProjectNotebook>(`/shared-notebooks/${sharedId}/save`, { method: 'POST', body: '{}' });
}

export async function syncSharedWebsiteLinks(
  since: string | null = null,
): Promise<SharedSyncResult<SharedWebsiteLink>> {
  return api<SharedSyncResult<SharedWebsiteLink>>(`/shared-website-links/sync${syncQuery(since)}`);
}

export async function shareWebsiteLink(linkId: number): Promise<SharedWebsiteLink> {
  return api<SharedWebsiteLink>('/shared-website-links', {
    method: 'POST',
    body: JSON.stringify({ website_link_id: linkId }),
  });
}

export async function saveSharedWebsiteLinkToCommon(sharedId: number): Promise<WebsiteLink> {
  return api<WebsiteLink>(`/shared-website-links/${sharedId}/save`, { method: 'POST', body: '{}' });
}

/* -------- 总后台共享内容管理 -------- */

export async function listAdminSharedNotebooks(): Promise<SharedNotebook[]> {
  return api<SharedNotebook[]>('/admin/shared-notebooks');
}

export async function createPlatformSharedNotebook(input: {
  name: string;
  content: string;
}): Promise<SharedNotebook> {
  return api<SharedNotebook>('/admin/shared-notebooks', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateAdminSharedNotebook(
  id: number,
  patch: SharedNotebookPatch,
): Promise<SharedNotebook> {
  return api<SharedNotebook>(`/admin/shared-notebooks/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function listAdminSharedWebsiteLinks(): Promise<SharedWebsiteLink[]> {
  return api<SharedWebsiteLink[]>('/admin/shared-website-links');
}

export async function createPlatformSharedWebsiteLink(input: {
  name?: string | null;
  url: string;
  login_status?: WebsiteLink['login_status'];
}): Promise<SharedWebsiteLink> {
  return api<SharedWebsiteLink>('/admin/shared-website-links', { method: 'POST', body: JSON.stringify(input) });
}

export async function updateAdminSharedWebsiteLink(
  id: number,
  patch: SharedWebsiteLinkPatch,
): Promise<SharedWebsiteLink> {
  return api<SharedWebsiteLink>(`/admin/shared-website-links/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

/* ---------------------------------------------------------------- 导入 / 导出 */

/** 整库导出（备份用） */
export async function exportLocalData(): Promise<unknown> {
  return api<unknown>('/export');
}

/** 整库导入（会覆盖本机现有数据） */
export async function importLocalData(payload: unknown): Promise<unknown> {
  return api<unknown>('/import', { method: 'POST', body: JSON.stringify(payload) });
}
