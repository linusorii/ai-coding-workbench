import type {
  AdminAuditRow,
  Profile,
  Project,
  ProjectGroup,
  ProjectNotebook,
  Prompt,
  TenantRow,
} from './types';

/**
 * 数据层共用的类型与错误类。
 *
 * 为什么单独一个文件：数据层现在是**双实现**——
 *   · `data.local.ts`  → 本机单机版（JSON 文件 + /api）
 *   · `data.cloud.ts`  → 云端多租户 SaaS 版（WorkBuddy 云服务 + RLS）
 * 两者对外签名完全一致，由 `data.ts` 按 `src/local-mode.ts` 的开关分派。
 * 类型放这里，避免两边各写一份后渐渐漂移。
 */

export class CloudDataError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'CloudDataError';
    this.code = code;
  }
}

export type PromptPatch = Partial<
  Pick<Prompt, 'code' | 'status' | 'module' | 'content' | 'refined_summary' | 'tool' | 'model' | 'sort_order'>
>;

/** 记事本弹窗记忆尺寸：null 表示该项使用默认（宽度 880 / 高度自适应） */
export interface NotebookPanelSize {
  panel_width: number | null;
  panel_height: number | null;
}

export interface AccountSnapshot {
  profile: Profile | null;
  isAdmin: boolean;
}

export interface AdminOverview {
  tenants: number;
  activeTenants: number;
  newTenants7d: number;
  disabledTenants: number;
  projects: number;
  prompts: number;
  recent: Array<{ id: number; action: string; target: string; actor: string; created_at: string }>;
  /** 本地版补充：记事本 / 分组 / 附件数量（云端实现不返回） */
  notebooks?: number;
  groups?: number;
  files?: number;
  /** 本地版补充：数据文件大小与路径（云端实现不返回） */
  sizeBytes?: number;
  dbFile?: string;
  /** 本地版补充：最近修改的项目（云端用 recent 审计流代替） */
  recentProjects?: Array<{ id: number; name: string; updated_at: string; prompt_count: number }>;
}

export interface AdminProjectRow extends Project {
  owner_email?: string | null;
  group_name?: string | null;
  profiles?: {
    display_name?: string | null;
    email?: string | null;
    tenant_status?: string | null;
  } | null;
}

export interface AdminPromptRow extends Prompt {
  project_name?: string | null;
  owner_email?: string | null;
  projects?: {
    name?: string | null;
    owner_name?: string | null;
    owner_id?: string | null;
  } | null;
  profiles?: {
    display_name?: string | null;
    email?: string | null;
    tenant_status?: string | null;
  } | null;
}

/** 供实现文件复用的行类型（避免各自 import 一堆） */
export type { AdminAuditRow, Profile, Project, ProjectGroup, ProjectNotebook, Prompt, TenantRow };
