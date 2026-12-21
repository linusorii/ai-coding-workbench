import { cloud } from './config';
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
 * 数据访问层 —— 云端多租户 SaaS 实现。
 *
 * 由 `data.ts` 在 `LOCAL_MODE === false` 时选用（见 src/local-mode.ts）。
 * 切到云端版发布前必须确认：数据库里有 project_notebooks 表、当前账号拥有该应用。
 *
 * 三条纪律：
 * 1. 页面不直接调用 `cloud.database`，所有查询都在这里收口，错误文案与查询口径不会分叉；
 * 2. 任何查询都**不传 owner_id** —— 租户隔离由数据库 RLS 依据登录会话判定，
 *    前端过滤只影响"看到什么"，不构成安全边界；
 * 3. 写操作一律链 `.select()`：返回空数组意味着 RLS 拦掉了这一行，
 *    必须当成失败抛给调用方，不能当成功。
 */

interface DbErrorShape {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
}

type DbResult<T> = { data: T | null; error: DbErrorShape | null };

function friendly(error: DbErrorShape): CloudDataError {
  const map: Record<string, string> = {
    '42501': '没有权限执行该操作',
    '23505': '该记录已存在',
    '42P01': '数据表尚未创建，请先完成数据库初始化',
    '23503': '关联数据不存在或已被删除',
  };
  return new CloudDataError((error.code && map[error.code]) || error.message || '数据库操作失败', error.code);
}

function unwrap<T>(result: DbResult<T>): T {
  if (result.error) throw friendly(result.error);
  if (result.data === null) throw new CloudDataError('未返回数据');
  return result.data;
}

/** 当前登录用户的 auth uid：只用于工作台的视图范围，不作为安全边界（安全由 RLS 负责）。 */
async function currentOwnerId(): Promise<string> {
  const { data } = await cloud.auth.getSession();
  const id = data?.user?.id;
  if (!id) throw new CloudDataError('登录状态已失效，请重新登录');
  return id;
}

/* ------------------------------------------------------------------ 租户档案 */

export async function fetchMyProfile(ownerId?: string): Promise<Profile | null> {
  const result = await cloud.database
    .from('profiles')
    .select('*')
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (result.error) throw friendly(result.error);
  return (result.data as Profile | null) ?? null;
}

/**
 * 登录后的档案补齐。
 *
 * 正常注册流程会在注册页写入档案；这里兜住两种异常：历史账号没有档案、
 * 或注册页写入在跳转前失败。
 *
 * ★ 必须按用户去重（`pendingProfiles`）：注册成功的一瞬间，
 *   `completeSignUp` 与 `onAuthStateChange` 会**同时**补齐档案，
 *   两个并发 insert 必然有一个撞唯一约束 —— 用户看到的是"注册失败"，
 *   但账号其实已经建好了。去重后两次调用共享同一个 Promise。
 */
const pendingProfiles = new Map<string, Promise<Profile>>();

export function ensureProfile(user: {
  id: string;
  email?: string;
  name?: string;
}): Promise<Profile> {
  const running = pendingProfiles.get(user.id);
  if (running) return running;

  const task = ensureProfileOnce(user).finally(() => {
    pendingProfiles.delete(user.id);
  });
  pendingProfiles.set(user.id, task);
  return task;
}

async function ensureProfileOnce(user: {
  id: string;
  email?: string;
  name?: string;
}): Promise<Profile> {
  const existing = await fetchMyProfile(user.id);
  if (existing) return existing;

  const fallbackName = user.email?.split('@')[0]?.trim() || '未命名租户';
  const displayName = user.name?.trim() || fallbackName;

  const { data, error } = await cloud.database
    .from('profiles')
    .insert({ email: user.email ?? null, display_name: displayName })
    .select()
    .single();

  if (error) {
    // 并发/跨标签页写入：等一次读事务可见后重取，而不是把 23505 抛给用户。
    if (error.code === '23505') {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        const again = await fetchMyProfile(user.id);
        if (again) return again;
      }
    }
    throw friendly(error);
  }
  return data as Profile;
}

export async function updateMyProfile(
  ownerId: string,
  patch: { display_name?: string; email?: string },
): Promise<Profile> {
  const { data, error } = await cloud.database
    .from('profiles')
    .update(patch)
    .eq('owner_id', ownerId)
    .select();
  if (error) throw friendly(error);
  const rows = (data as Profile[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('档案不存在或无权修改');
  return rows[0];
}

/* ---------------------------------------------------------------------- 项目 */

/**
 * 工作台的项目列表。
 *
 * ★ 必须显式按 owner_id 过滤：平台管理员的 RLS 读策略是"可见全部"，
 *   不加这个条件时，管理员进自己的「我的项目」会看到其他租户的项目。
 *   这里的过滤是**视图范围**（我的项目 = 我的），安全边界仍由 RLS 负责；
 *   后台的跨租户列表走 `listAllProjects()`，不复用这个函数。
 */
export async function listProjects(): Promise<Project[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('projects')
    .select('id, owner_id, owner_name, name, description, group_id, sort_order, created_at, updated_at, prompts(count)')
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: true })
    // 历史数据 sort_order 全是 0，用创建时间倒序兜底，保持"新项目在前"的既有观感
    .order('created_at', { ascending: false });
  return unwrap(result) as unknown as Project[];
}

/* ---------------------------------------------------------------- 项目分组 */

export async function listProjectGroups(): Promise<ProjectGroup[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('project_groups')
    .select('*')
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  return unwrap(result) as unknown as ProjectGroup[];
}

export async function createProjectGroup(name: string): Promise<ProjectGroup> {
  const { data, error } = await cloud.database
    .from('project_groups')
    .insert({ name: name.trim() })
    .select()
    .single();
  if (error) throw friendly(error);
  return data as ProjectGroup;
}

export async function renameProjectGroup(id: number, name: string): Promise<ProjectGroup> {
  const { data, error } = await cloud.database
    .from('project_groups')
    .update({ name: name.trim() })
    .eq('id', id)
    .select();
  if (error) throw friendly(error);
  const rows = (data as ProjectGroup[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('分组不存在或无权修改');
  return rows[0];
}

/** 删除分组：项目不会被删，`projects.group_id` 由外键置空（回到未分组） */
export async function deleteProjectGroup(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('project_groups').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as ProjectGroup[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('分组不存在或无权删除');
}

/**
 * 一次落库整张看板的排布：每项写 group_id + sort_order。
 *
 * 拖拽会产生"跨组 + 组内重排"的组合变化，逐条 PATCH 会有 n 次往返而且中途失败会留下半截顺序；
 * 这里整表提交，失败就整次回滚（前端同时把本地状态回滚）。
 */
export async function arrangeProjects(
  items: Array<{ id: number; group_id: number | null; sort_order: number }>,
): Promise<void> {
  const { error } = await cloud.database.rpc('arrange_projects', { p_items: items });
  if (error) throw friendly(error);
}

export async function arrangeProjectGroups(ids: number[]): Promise<void> {
  const { error } = await cloud.database.rpc('arrange_project_groups', { p_ids: ids });
  if (error) throw friendly(error);
}

/** 项目记事本：多个自定义命名的富文本便签，标签可拖动排序 */

export async function listNotebooks(projectId: number): Promise<ProjectNotebook[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('project_notebooks')
    .select('*')
    .eq('project_id', projectId)
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });
  return unwrap(result) as unknown as ProjectNotebook[];
}

export async function createNotebook(projectId: number, name: string): Promise<ProjectNotebook> {
  const { data, error } = await cloud.database
    .from('project_notebooks')
    .insert({ project_id: projectId, name: name.trim() })
    .select()
    .single();
  if (error) throw friendly(error);
  return data as ProjectNotebook;
}

export async function renameNotebook(id: number, name: string): Promise<ProjectNotebook> {
  const { data, error } = await cloud.database
    .from('project_notebooks')
    .update({ name: name.trim() })
    .eq('id', id)
    .select();
  if (error) throw friendly(error);
  const rows = (data as ProjectNotebook[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('记事本不存在或无权修改');
  return rows[0];
}

export async function updateNotebookContent(id: number, content: string | null): Promise<ProjectNotebook> {
  const { data, error } = await cloud.database
    .from('project_notebooks')
    .update({ content })
    .eq('id', id)
    .select();
  if (error) throw friendly(error);
  const rows = (data as ProjectNotebook[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('记事本不存在或无权修改');
  return rows[0];
}

/** 记忆某个记事本弹窗的尺寸（宽度 / 高度，null 表示恢复默认） */
export async function updateNotebookPanelSize(
  id: number,
  size: { panel_width: number | null; panel_height: number | null },
): Promise<ProjectNotebook> {
  const { data, error } = await cloud.database
    .from('project_notebooks')
    .update({ panel_width: size.panel_width, panel_height: size.panel_height })
    .eq('id', id)
    .select();
  if (error) throw friendly(error);
  const rows = (data as ProjectNotebook[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('记事本不存在或无权修改');
  return rows[0];
}

/** 删除记事本：行级联属于表本身，无需额外清理 */
export async function deleteNotebook(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('project_notebooks').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as ProjectNotebook[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('记事本不存在或无权删除');
}

/** 标签拖拽排序：一次 RPC 重写整组 sort_order（SECURITY INVOKER，RLS 兜底） */
export async function arrangeNotebooks(projectId: number, ids: number[]): Promise<void> {
  const { error } = await cloud.database.rpc('arrange_notebooks', {
    p_project_id: projectId,
    p_ids: ids,
  });
  if (error) throw friendly(error);
}

export async function getProject(id: number): Promise<Project | null> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('projects')
    .select('id, owner_id, owner_name, name, description, group_id, sort_order, created_at, updated_at, prompts(count)')
    .eq('id', id)
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (result.error) throw friendly(result.error);
  return (result.data as unknown as Project | null) ?? null;
}

export async function createProject(input: {
  name: string;
  description?: string | null;
  group_id?: number | null;
  ownerName?: string;
}): Promise<Project> {
  const { data, error } = await cloud.database
    .from('projects')
    .insert({
      name: input.name,
      description: input.description?.trim() || null,
      owner_name: input.ownerName?.trim() || null,
      ...(input.group_id !== undefined ? { group_id: input.group_id } : {}),
    })
    .select()
    .single();
  if (error) throw friendly(error);
  return data as Project;
}

export async function updateProject(
  id: number,
  patch: { name?: string; description?: string | null; notes?: string | null },
): Promise<Project> {
  const { data, error } = await cloud.database.from('projects').update(patch).eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as Project[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('项目不存在或无权修改');
  return rows[0];
}

export async function deleteProject(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('projects').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as Project[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('项目不存在或无权删除');
}

/* -------------------------------------------------------------------- 提示词 */

export async function listPrompts(projectId: number): Promise<Prompt[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('prompts')
    .select('*')
    .eq('project_id', projectId)
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: false })
    .order('id', { ascending: false });
  return unwrap(result) as Prompt[];
}

/** 平台侧查看任意项目的提示词（只读），不受工作台 owner 过滤影响。 */
export async function listProjectPromptsAsAdmin(projectId: number): Promise<Prompt[]> {
  const result = await cloud.database
    .from('prompts')
    .select('*')
    .eq('project_id', projectId)
    .order('sort_order', { ascending: false })
    .order('id', { ascending: false });
  return unwrap(result) as Prompt[];
}

export async function createPrompt(projectId: number, sortOrder: number): Promise<Prompt> {
  const { data, error } = await cloud.database
    .from('prompts')
    .insert({ project_id: projectId, content: '', status: 'pending', sort_order: sortOrder })
    .select()
    .single();
  if (error) throw friendly(error);
  return data as Prompt;
}


export async function updatePrompt(id: number, patch: PromptPatch): Promise<Prompt> {
  const { data, error } = await cloud.database.from('prompts').update(patch).eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as Prompt[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('提示词不存在或无权修改');
  return rows[0];
}

/**
 * 拖拽排序：一次 RPC 把整组 id 的 sort_order 重写成 1..n。
 *
 * 不做逐行 PATCH —— n 次往返在 1–3 秒的云链路上会明显卡顿，而且中途失败会留下半截顺序。
 * 函数是 SECURITY INVOKER，UPDATE 仍走 `prompts_update_own` 策略，越权改别人的行会被 RLS 拦掉。
 */
export async function reorderPrompts(projectId: number, ids: number[]): Promise<void> {
  const { error } = await cloud.database.rpc('reorder_prompts', {
    p_project_id: projectId,
    p_ids: ids,
  });
  if (error) throw friendly(error);
}

export async function deletePrompt(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('prompts').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as Prompt[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('提示词不存在或无权删除');
}

/* ---------------------------------------------------------------- 网站链接（资源） */

export async function listWebsiteGroups(): Promise<WebsiteGroup[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('website_groups')
    .select('*')
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  return unwrap(result) as unknown as WebsiteGroup[];
}

export async function createWebsiteGroup(name: string): Promise<WebsiteGroup> {
  const { data, error } = await cloud.database
    .from('website_groups')
    .insert({ name: name.trim() })
    .select()
    .single();
  if (error) throw friendly(error);
  return data as WebsiteGroup;
}

export async function renameWebsiteGroup(id: number, name: string): Promise<WebsiteGroup> {
  const { data, error } = await cloud.database
    .from('website_groups')
    .update({ name: name.trim() })
    .eq('id', id)
    .select();
  if (error) throw friendly(error);
  const rows = (data as WebsiteGroup[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('分组不存在或无权修改');
  return rows[0];
}

export async function deleteWebsiteGroup(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('website_groups').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as WebsiteGroup[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('分组不存在或无权删除');
}

export async function arrangeWebsiteGroups(ids: number[]): Promise<void> {
  const { error } = await cloud.database.rpc('arrange_website_groups', { p_ids: ids });
  if (error) throw friendly(error);
}

const COLLECTION_SELECT =
  'id, did, code, owner_id, owner_name, name, description, group_id, sort_order, created_at, updated_at, links(count)';

export async function listWebsiteCollections(): Promise<WebsiteCollection[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('website_collections')
    .select(COLLECTION_SELECT)
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: false });
  return unwrap(result) as unknown as WebsiteCollection[];
}

export async function getWebsiteCollection(id: number): Promise<WebsiteCollection | null> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('website_collections')
    .select(COLLECTION_SELECT)
    .eq('id', id)
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (result.error) throw friendly(result.error);
  return (result.data as unknown as WebsiteCollection | null) ?? null;
}

export async function createWebsiteCollection(input: {
  name: string;
  description?: string | null;
  group_id?: number | null;
}): Promise<WebsiteCollection> {
  const { data, error } = await cloud.database
    .from('website_collections')
    .insert({
      name: input.name,
      description: input.description?.trim() || null,
      ...(input.group_id !== undefined ? { group_id: input.group_id } : {}),
    })
    .select('*')
    .single();
  if (error) throw friendly(error);
  return data as WebsiteCollection;
}

export async function updateWebsiteCollection(
  id: number,
  patch: { name?: string; description?: string | null },
): Promise<WebsiteCollection> {
  const { data, error } = await cloud.database
    .from('website_collections')
    .update(patch)
    .eq('id', id)
    .select('*');
  if (error) throw friendly(error);
  const rows = (data as WebsiteCollection[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('集合不存在或无权修改');
  return rows[0];
}

export async function deleteWebsiteCollection(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('website_collections').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as WebsiteCollection[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('集合不存在或无权删除');
}

export async function arrangeWebsiteCollections(
  items: Array<{ id: number; group_id: number | null; sort_order: number }>,
): Promise<void> {
  const { error } = await cloud.database.rpc('arrange_website_collections', { p_items: items });
  if (error) throw friendly(error);
}

export async function listWebsiteLinks(collectionId: number): Promise<WebsiteLink[]> {
  const ownerId = await currentOwnerId();
  const result = await cloud.database
    .from('website_links')
    .select('*')
    .eq('collection_id', collectionId)
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: false })
    .order('id', { ascending: false });
  return unwrap(result) as unknown as WebsiteLink[];
}

export async function createWebsiteLink(collectionId: number, sortOrder: number): Promise<WebsiteLink> {
  const { data, error } = await cloud.database
    .from('website_links')
    .insert({ collection_id: collectionId, sort_order: sortOrder })
    .select('*')
    .single();
  if (error) throw friendly(error);
  return data as WebsiteLink;
}

export async function updateWebsiteLink(id: number, patch: WebsiteLinkPatch): Promise<WebsiteLink> {
  const { data, error } = await cloud.database.from('website_links').update(patch).eq('id', id).select('*');
  if (error) throw friendly(error);
  const rows = (data as WebsiteLink[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('网站链接不存在或无权修改');
  return rows[0];
}

export async function deleteWebsiteLink(id: number): Promise<void> {
  const { data, error } = await cloud.database.from('website_links').delete().eq('id', id).select();
  if (error) throw friendly(error);
  const rows = (data as WebsiteLink[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('网站链接不存在或无权删除');
}

/** 目标位置的排队序号：同集合内最大的 sort_order + 1（落到末尾） */
async function nextWebsiteLinkSortOrder(collectionId: number | null): Promise<number> {
  const ownerId = await currentOwnerId();
  let query = cloud.database
    .from('website_links')
    .select('sort_order')
    .eq('owner_id', ownerId)
    .order('sort_order', { ascending: false })
    .limit(1);
  if (collectionId === null) query = query.is('collection_id', null);
  else query = query.eq('collection_id', collectionId);
  const result = await query;
  const rows = unwrap(result) as unknown as Array<{ sort_order: number | null }>;
  return (rows[0]?.sort_order ?? 0) + 1;
}

/** 移动到其它集合（`null` = 常用网站链接）：编号与 did 不变，只换归属并落到目标末尾 */
export async function moveWebsiteLink(id: number, targetCollectionId: number | null): Promise<WebsiteLink> {
  const sortOrder = await nextWebsiteLinkSortOrder(targetCollectionId);
  const { data, error } = await cloud.database
    .from('website_links')
    .update({ collection_id: targetCollectionId, sort_order: sortOrder })
    .eq('id', id)
    .select('*');
  if (error) throw friendly(error);
  const rows = (data as WebsiteLink[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('网站链接不存在或无权移动');
  return rows[0];
}

/** 复制到其它集合（`null` = 常用网站链接）：生成新的业务编号与 did，凭据与保活一并复制 */
export async function duplicateWebsiteLink(id: number, targetCollectionId: number | null): Promise<WebsiteLink> {
  const source = await cloud.database.from('website_links').select('*').eq('id', id).single();
  const row = unwrap(source) as unknown as WebsiteLink;
  const sortOrder = await nextWebsiteLinkSortOrder(targetCollectionId);
  const { data, error } = await cloud.database
    .from('website_links')
    .insert({
      collection_id: targetCollectionId,
      sort_order: sortOrder,
      login_status: row.login_status,
      name: row.name,
      url: row.url,
      username: row.username,
      password: row.password,
      keepalive_enabled: row.keepalive_enabled,
      keepalive_interval_minutes: row.keepalive_interval_minutes,
    })
    .select('*')
    .single();
  if (error) throw friendly(error);
  return data as WebsiteLink;
}

export async function reorderWebsiteLinks(collectionId: number, ids: number[]): Promise<void> {
  const { error } = await cloud.database.rpc('reorder_website_links', {
    p_collection_id: collectionId,
    p_ids: ids,
  });
  if (error) throw friendly(error);
}

/* ---------------------------------------------------------------- 平台总后台 */


/**
 * 一次 RPC 同时取回「当前租户档案 + 是否平台管理员」。
 *
 * 之前是 `profiles` 查询与 `is_platform_admin()` 两次请求串/并行，每次进入工作台
 * 都要多一个往返；合并后登录态恢复少一跳。
 */
export async function fetchAccount(): Promise<AccountSnapshot> {
  const { data, error } = await cloud.database.rpc('current_account');
  if (error) throw friendly(error);
  const row = (data ?? {}) as { profile?: Profile | null; is_admin?: boolean };
  return { profile: row.profile ?? null, isAdmin: row.is_admin === true };
}

export async function checkPlatformAdmin(): Promise<boolean> {
  const { data, error } = await cloud.database.rpc('is_platform_admin');
  if (error) throw friendly(error);
  return data === true;
}


export async function fetchAdminOverview(): Promise<AdminOverview> {
  /**
   * 一次 RPC 拿到全部口径：分五次 `count` 查询既慢，又会因为客户端拿不到
   * `Content-Range` 的风险而显示成 0（已在验收中实际踩到）。
   * 函数内部先校验平台管理员身份，非管理员调用直接 42501。
   */
  const { data, error } = await cloud.database.rpc('admin_overview');
  if (error) throw friendly(error);
  const row = (data ?? {}) as Partial<{
    tenants: number;
    disabled: number;
    projects: number;
    prompts: number;
    new7d: number;
  }>;
  return {
    tenants: row.tenants ?? 0,
    // admin_overview() 不返回"活跃租户"与"审计流"，这两个字段由各自页面单独查询，
    // 这里补齐类型要求的值：活跃 = 总数 - 停用（口径与数据库一致），审计流为空数组。
    activeTenants: Math.max(0, (row.tenants ?? 0) - (row.disabled ?? 0)),
    disabledTenants: row.disabled ?? 0,
    projects: row.projects ?? 0,
    prompts: row.prompts ?? 0,
    newTenants7d: row.new7d ?? 0,
    recent: [],
  };
}

export async function listTenants(): Promise<TenantRow[]> {
  const result = await cloud.database
    .from('profiles')
    .select('*, projects(count)')
    .eq('account_type', 'tenant')
    .order('created_at', { ascending: false });
  return unwrap(result) as unknown as TenantRow[];
}

export async function listAllProjects(): Promise<AdminProjectRow[]> {
  const result = await cloud.database
    .from('projects')
    .select('*, profiles(display_name, email, tenant_status), prompts(count)')
    .order('created_at', { ascending: false });
  return unwrap(result) as unknown as AdminProjectRow[];
}

export async function listAllPrompts(limit = 200): Promise<AdminPromptRow[]> {
  const result = await cloud.database
    .from('prompts')
    .select('*, projects(name, owner_id)')
    .order('created_at', { ascending: false })
    .limit(limit);
  return unwrap(result) as unknown as AdminPromptRow[];
}

export async function listAdminAudit(limit = 100): Promise<AdminAuditRow[]> {
  const result = await cloud.database
    .from('admin_audit')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  return unwrap(result) as AdminAuditRow[];
}

export async function setTenantStatus(
  ownerId: string,
  status: 'active' | 'disabled',
  reason: string,
): Promise<void> {
  const { error } = await cloud.database.rpc('admin_set_tenant_status', {
    p_owner_id: ownerId,
    p_status: status,
    p_reason: reason,
  });
  if (error) throw friendly(error);
}

/** 租户名对照：owner_id → 显示名（后台列表做行内映射，避免逐行再查）。 */
export async function fetchTenantNameMap(): Promise<Map<string, string>> {
  const rows = await listTenants();
  return new Map(rows.map((row) => [row.owner_id, row.display_name]));
}

/* -------- 全局记事本（不属于任何项目，project_id = null） -------- */

export async function listGlobalNotebooks(): Promise<ProjectNotebook[]> {
  const result = await cloud.database
    .from('project_notebooks')
    .select('*')
    .is('project_id', null)
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });
  return unwrap(result) as unknown as ProjectNotebook[];
}

export async function createGlobalNotebook(name: string): Promise<ProjectNotebook> {
  const { data, error } = await cloud.database
    .from('project_notebooks')
    .insert({ project_id: null, name: name.trim() })
    .select()
    .single();
  if (error) throw friendly(error);
  return data as ProjectNotebook;
}

/**
 * 全局标签排序：`arrange_notebooks(project_id, ids)` 依赖具体项目，全局没有 project_id，
 * 因此逐条更新。数量级很小（几十个），并发发出即可。
 */
export async function reorderGlobalNotebooks(ids: number[]): Promise<void> {
  const results = await Promise.all(
    ids.map((id, index) =>
      cloud.database.from('project_notebooks').update({ sort_order: index + 1 }).eq('id', id).select(),
    ),
  );
  for (const result of results) {
    const rows = (result.data as ProjectNotebook[] | null) ?? [];
    if (rows.length === 0) throw new CloudDataError('记事本不存在或无权修改');
  }
}

/** 把记事本转为全局，或挂到另一个项目 */
export async function moveNotebook(id: number, projectId: number | null): Promise<ProjectNotebook> {
  const { data, error } = await cloud.database
    .from('project_notebooks')
    .update({ project_id: projectId })
    .eq('id', id)
    .select();
  if (error) throw friendly(error);
  const rows = (data as ProjectNotebook[] | null) ?? [];
  if (rows.length === 0) throw new CloudDataError('记事本不存在或无权修改');
  return rows[0];
}

/* -------- 常用网站链接（collection_id = null） -------- */

export async function listCommonWebsiteLinks(): Promise<WebsiteLink[]> {
  const result = await cloud.database.rpc('list_common_website_links');
  return unwrap(result) as unknown as WebsiteLink[];
}

export async function createCommonWebsiteLink(sortOrder: number): Promise<WebsiteLink> {
  const result = await cloud.database.rpc('create_common_website_link', { p_sort_order: sortOrder });
  return unwrap(result) as unknown as WebsiteLink;
}

export async function reorderCommonWebsiteLinks(ids: number[]): Promise<void> {
  const { error } = await cloud.database.rpc('reorder_common_website_links', { p_ids: ids });
  if (error) throw friendly(error);
}

/* -------- 共享内容（快照 + 审核 + 增量同步） -------- */

export async function syncSharedNotebooks(since: string | null = null): Promise<SharedSyncResult<SharedNotebook>> {
  const result = await cloud.database.rpc('shared_notebooks_sync', { p_since: since });
  return unwrap(result) as unknown as SharedSyncResult<SharedNotebook>;
}

export async function shareNotebook(notebookId: number): Promise<SharedNotebook> {
  const result = await cloud.database.rpc('share_notebook_to_shared', { p_notebook_id: notebookId });
  return unwrap(result) as unknown as SharedNotebook;
}

export async function saveSharedNotebookToGlobal(sharedId: number): Promise<ProjectNotebook> {
  const result = await cloud.database.rpc('save_shared_notebook_to_global', { p_shared_id: sharedId });
  return unwrap(result) as unknown as ProjectNotebook;
}

export async function syncSharedWebsiteLinks(
  since: string | null = null,
): Promise<SharedSyncResult<SharedWebsiteLink>> {
  const result = await cloud.database.rpc('shared_website_links_sync', { p_since: since });
  return unwrap(result) as unknown as SharedSyncResult<SharedWebsiteLink>;
}

export async function shareWebsiteLink(linkId: number): Promise<SharedWebsiteLink> {
  const result = await cloud.database.rpc('share_website_link_to_shared', { p_link_id: linkId });
  return unwrap(result) as unknown as SharedWebsiteLink;
}

export async function saveSharedWebsiteLinkToCommon(sharedId: number): Promise<WebsiteLink> {
  const result = await cloud.database.rpc('save_shared_website_link_to_common', { p_shared_id: sharedId });
  return unwrap(result) as unknown as WebsiteLink;
}

/* -------- 总后台共享内容管理 -------- */

export async function listAdminSharedNotebooks(): Promise<SharedNotebook[]> {
  const result = await cloud.database.rpc('admin_list_shared_notebooks');
  return unwrap(result) as unknown as SharedNotebook[];
}

export async function createPlatformSharedNotebook(input: {
  name: string;
  content: string;
}): Promise<SharedNotebook> {
  const result = await cloud.database.rpc('admin_create_platform_shared_notebook', {
    p_name: input.name,
    p_content: input.content,
  });
  return unwrap(result) as unknown as SharedNotebook;
}

export async function updateAdminSharedNotebook(
  id: number,
  patch: SharedNotebookPatch,
): Promise<SharedNotebook> {
  const result = await cloud.database.rpc('admin_update_shared_notebook', { p_id: id, p_patch: patch });
  return unwrap(result) as unknown as SharedNotebook;
}

export async function listAdminSharedWebsiteLinks(): Promise<SharedWebsiteLink[]> {
  const result = await cloud.database.rpc('admin_list_shared_website_links');
  return unwrap(result) as unknown as SharedWebsiteLink[];
}

export async function createPlatformSharedWebsiteLink(input: {
  name?: string | null;
  url: string;
  login_status?: WebsiteLink['login_status'];
}): Promise<SharedWebsiteLink> {
  const result = await cloud.database.rpc('admin_create_platform_shared_website_link', { p_input: input });
  return unwrap(result) as unknown as SharedWebsiteLink;
}

export async function updateAdminSharedWebsiteLink(
  id: number,
  patch: SharedWebsiteLinkPatch,
): Promise<SharedWebsiteLink> {
  const result = await cloud.database.rpc('admin_update_shared_website_link', { p_id: id, p_patch: patch });
  return unwrap(result) as unknown as SharedWebsiteLink;
}

/* -------- 整库导入导出：只有单机版有意义 -------- */

export async function exportLocalData(): Promise<unknown> {
  throw new CloudDataError('云端版没有"整库导出"：数据在云数据库中，请用备份或 SQL 导出');
}

export async function importLocalData(_payload: unknown): Promise<unknown> {
  throw new CloudDataError('云端版不支持整库导入（会覆盖多租户数据）');
}
