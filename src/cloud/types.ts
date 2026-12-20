/** 与云数据库表结构一一对应的领域类型。字段名即列名，避免一层无意义的映射。 */

export type TenantStatus = 'active' | 'disabled';
export type AccountType = 'tenant' | 'platform';

/** 提示词状态：稳定英文枚举码，中文展示见 src/lib/promptStatus.ts */
export type PromptStatus = 'pending' | 'ready' | 'in_progress' | 'done' | 'paused' | 'invalid';

export interface Profile {
  id: number;
  owner_id: string;
  email: string | null;
  display_name: string;
  tenant_status: TenantStatus;
  account_type: AccountType;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: number;
  owner_id: string;
  owner_name: string | null;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  /** 所属分组；null = 未分组 */
  group_id: number | null;
  /** 同组内的排序（1 起） */
  sort_order: number;
  /** 重要信息记事本（富文本 HTML）；null = 从未写过 */
  notes: string | null;
  /** PostgREST 聚合：`prompts(count)` 的形状 */
  prompts?: Array<{ count: number }>;
}

/** 项目记事本：项目详情里可创建多个的富文本便签 */
export interface ProjectNotebook {
  id: number;
  owner_id: string;
  project_id: number;
  name: string;
  content: string | null;
  /** 记事本编辑弹窗记忆宽度（px）；null = 未调整过，使用默认宽度 */
  panel_width: number | null;
  /** 记事本编辑弹窗记忆高度（px）；null = 未调整过，随内容自适应 */
  panel_height: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** 项目分组：卡片列表里的一个带标题栏的背景框 */
export interface ProjectGroup {
  id: number;
  owner_id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface Prompt {
  id: number;
  owner_id: string;
  project_id: number;
  code: string;
  /** 处理状态：创建默认 pending（待处理） */
  status: PromptStatus;
  module: string | null;
  content: string;
  /** 从原始提示词提炼出的通用版本（可复制后修改，不覆盖 content） */
  refined_summary: string | null;
  tool: string | null;
  model: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** 网站链接登录状态：稳定英文枚举码，中文展示见 src/lib/websiteMeta.ts */
export type WebsiteLoginStatus = 'not_logged_in' | 'active' | 'expired';

/** 网站链接集合的分组（与项目分组同构） */
export interface WebsiteGroup {
  id: number;
  did: string;
  code: string;
  owner_id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** 网站链接集合：/websites 看板上的卡片 */
export interface WebsiteCollection {
  id: number;
  did: string;
  code: string;
  owner_id: string;
  owner_name: string | null;
  name: string;
  description: string | null;
  /** 所属分组；null = 未分组 */
  group_id: number | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  /** PostgREST / 本机聚合：`links(count)` 的形状 */
  links?: Array<{ count: number }>;
}

/** 集合详情表格中的一条网站链接 */
export interface WebsiteLink {
  id: number;
  did: string;
  /** 集合内唯一业务编号（WL-0001），服务端生成，只读 */
  code: string;
  owner_id: string;
  collection_id: number;
  login_status: WebsiteLoginStatus;
  name: string | null;
  url: string | null;
  username: string | null;
  password: string | null;
  /** 登录态保活：是否启用（只针对需要登录态的站点） */
  keepalive_enabled?: boolean;
  /** 站点级保活间隔（分钟）；null = 跟随全局默认 */
  keepalive_interval_minutes?: number | null;
  keepalive_last_at?: string | null;
  keepalive_last_result?: 'ok' | 'login_required' | 'unreachable' | 'error' | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** 共享内容的来源分类：用户分享 / 平台分享 */
export type SharedSourceKind = 'user' | 'platform';

/** 共享内容的审核状态：待审核 / 审核通过 / 无效 / 异议 / 删除（删除项不再下发与展示） */
export type SharedReviewStatus = 'pending' | 'approved' | 'invalid' | 'disputed' | 'deleted';

/** 共享记事本：记事本内容的独立快照（复制而非引用），审核通过后对用户端下发 */
export interface SharedNotebook {
  id: number;
  did: string;
  /** 业务编号（SN-0001），服务端生成且只读 */
  code: string;
  name: string;
  /** 快照正文（自包含：图片内联 data URL，非图片附件为文件名文本） */
  content: string;
  source_kind: SharedSourceKind;
  source_owner_id: string | null;
  source_owner_name: string | null;
  /** 仅总后台列表返回；用户端同步/分享响应会剔除 */
  source_owner_email?: string | null;
  source_notebook_id: number | null;
  source_project_id: number | null;
  source_scope: 'global' | 'project' | 'platform';
  /** 来源上下文：全局记事本 / 项目名 / 平台分享 */
  source_context: string | null;
  review_status: SharedReviewStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** 共享网站链接：网站链接的独立快照（不含 keepalive 与个人登录状态） */
export interface SharedWebsiteLink {
  id: number;
  did: string;
  /** 业务编号（SL-0001） */
  code: string;
  name: string | null;
  url: string | null;
  username: string | null;
  password: string | null;
  login_status: WebsiteLoginStatus;
  source_kind: SharedSourceKind;
  source_owner_id: string | null;
  source_owner_name: string | null;
  source_owner_email?: string | null;
  source_collection_id: number | null;
  source_collection_name: string | null;
  review_status: SharedReviewStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

/** 增量同步响应：full=true 为全量；否则 items 为 updated_at >= since 的变化行（含非 approved 墓碑） */
export interface SharedSyncResult<T> {
  items: T[];
  server_time: string;
  full: boolean;
}

export type SharedNotebookPatch = Partial<
  Pick<SharedNotebook, 'review_status' | 'name' | 'content'>
>;

export type SharedWebsiteLinkPatch = Partial<
  Pick<SharedWebsiteLink, 'review_status' | 'name' | 'url' | 'username' | 'password' | 'login_status'>
>;

export interface PlatformSharedWebsiteLinkInput {
  name?: string | null;
  url: string;
  username?: string | null;
  password?: string | null;
  login_status?: WebsiteLoginStatus;
}

export interface AdminAuditRow {
  id: number;
  actor_id: string;
  actor_name: string | null;
  action: string;
  target: string | null;
  detail: Record<string, unknown> | null;
  created_at: string;
}

/** 列表页聚合后的租户行：档案 + 项目数。 */
export interface TenantRow extends Profile {
  projects?: Array<{ count: number }>;
  /** 本机后台补充：登录方式与提示词总数（只统计数量，不含内容） */
  provider?: string;
  prompt_count?: number;
}
