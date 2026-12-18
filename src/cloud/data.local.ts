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
  type TenantRow,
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

/** 所有请求的唯一入口：统一错误文案，避免页面各自处理 */
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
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

/* ---------------------------------------------------------------- 账号快照 / 后台 */

export async function fetchAccount(): Promise<AccountSnapshot> {
  const profile = await fetchMyProfile();
  return { profile, isAdmin: false };
}

export async function checkPlatformAdmin(): Promise<boolean> {
  return false;
}

export async function fetchAdminOverview(): Promise<AdminOverview> {
  const stats = await api<{
    projects: number;
    prompts: number;
    notebooks: number;
    groups: number;
    files: number;
    sizeBytes: number;
    dbFile: string;
    recentProjects: Array<{ id: number; name: string; updated_at: string; prompt_count: number }>;
  }>('/stats');
  // 本地单机版没有租户与审计：这几项如实为 0 / 空，不用假数据填充
  return {
    tenants: 0,
    activeTenants: 0,
    newTenants7d: 0,
    disabledTenants: 0,
    projects: stats.projects,
    prompts: stats.prompts,
    recent: [],
    notebooks: stats.notebooks,
    groups: stats.groups,
    files: stats.files,
    sizeBytes: stats.sizeBytes,
    dbFile: stats.dbFile,
    recentProjects: stats.recentProjects,
  };
}

export async function listTenants(): Promise<TenantRow[]> {
  const profile = await fetchMyProfile();
  return profile ? [profile as TenantRow] : [];
}

export async function listAllProjects(): Promise<AdminProjectRow[]> {
  const projects = await listProjects();
  const groups = await listProjectGroups().catch(() => []);
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  return projects.map((project) => ({
    ...project,
    owner_email: null,
    profiles: { display_name: '本地用户', email: '', tenant_status: 'active' },
    group_name: project.group_id != null ? groupName.get(project.group_id) ?? '未分组' : '未分组',
  })) as unknown as AdminProjectRow[];
}

export async function listAllPrompts(limit = 5000): Promise<AdminPromptRow[]> {
  const projects = await listProjects();
  const rows: AdminPromptRow[] = [];
  for (const project of projects) {
    const prompts = await listPrompts(project.id);
    for (const prompt of prompts) {
      rows.push({
        ...prompt,
        project_name: project.name,
        owner_email: null,
        projects: { name: project.name, owner_name: '本地用户', owner_id: 'local' },
        profiles: { display_name: '本地用户', email: '', tenant_status: 'active' },
      });
    }
    if (rows.length >= limit) break;
  }
  return rows.slice(0, limit);
}

export async function listAdminAudit(_limit = 100): Promise<AdminAuditRow[]> {
  return [];
}

export async function setTenantStatus(
  _ownerId: string,
  _status: 'disabled' | 'active',
  _reason: string,
): Promise<void> {
  throw new CloudDataError('本地版没有租户管理功能');
}

export async function fetchTenantNameMap(): Promise<Map<string, string>> {
  return new Map();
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
