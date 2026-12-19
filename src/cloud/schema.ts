import type {
  AdminAuditRow,
  Profile,
  Project,
  ProjectGroup,
  ProjectNotebook,
  Prompt,
  WebsiteCollection,
  WebsiteGroup,
  WebsiteLink,
} from './types';

/**
 * 数据库结构类型（手写维护）。
 *
 * 只声明应用实际用到的表与函数。`Insert` / `Update` 用 `Partial<Row>`：
 * 默认值（owner_id、created_at、code 触发器）由数据库填充，调用方按需传列即可。
 *
 * 修改 `db/` 里的表结构时，这里要同步 —— 它是编译期的唯一结构描述。
 */
type TableDef<Row> = {
  Row: Row;
  Insert: Partial<Row>;
  Update: Partial<Row>;
  Relationships: [];
};

export interface Database {
  public: {
    Tables: {
      profiles: TableDef<Profile>;
      projects: TableDef<Project>;
      prompts: TableDef<Prompt>;
      project_groups: TableDef<ProjectGroup>;
      website_groups: TableDef<WebsiteGroup>;
      website_collections: TableDef<WebsiteCollection>;
      website_links: TableDef<WebsiteLink>;
      /** 项目记事本：多个自定义命名的富文本便签 */
      project_notebooks: TableDef<ProjectNotebook>;
      /** 提示词附件：文件本体（base64）单独一张表，避免拖慢 prompts 的列表查询 */
      prompt_files: TableDef<{
        id: number;
        owner_id: string;
        prompt_id: number;
        name: string;
        mime: string | null;
        size: number;
        data: string;
        created_at: string;
      }>;
      admin_audit: TableDef<AdminAuditRow>;
      platform_admins: TableDef<{ user_id: string; name: string | null; created_at: string }>;
    };
    Views: { [_ in never]: never };
    Functions: {
      is_platform_admin: { Args: Record<string, never>; Returns: boolean };
      current_account: {
        Args: Record<string, never>;
        Returns: { profile: Profile | null; is_admin: boolean };
      };
      admin_overview: {
        Args: Record<string, never>;
        Returns: {
          tenants: number;
          disabled: number;
          projects: number;
          prompts: number;
          new7d: number;
        };
      };
      admin_set_tenant_status: {
        Args: { p_owner_id: string; p_status: string; p_reason: string };
        Returns: undefined;
      };
      /** 按给定 id 顺序重写 sort_order（拖拽排序） */
      reorder_prompts: {
        Args: { p_project_id: number; p_ids: number[] };
        Returns: undefined;
      };
      /** 项目卡片：整表提交 group_id + sort_order */
      arrange_projects: {
        Args: { p_items: Array<{ id: number; group_id: number | null; sort_order: number }> };
        Returns: undefined;
      };
      /** 分组容器排序 */
      arrange_project_groups: {
        Args: { p_ids: number[] };
        Returns: undefined;
      };
      /** 记事本标签拖拽排序 */
      arrange_notebooks: {
        Args: { p_project_id: number; p_ids: number[] };
        Returns: undefined;
      };
      arrange_website_collections: {
        Args: { p_items: Array<{ id: number; group_id: number | null; sort_order: number }> };
        Returns: undefined;
      };
      arrange_website_groups: {
        Args: { p_ids: number[] };
        Returns: undefined;
      };
      reorder_website_links: {
        Args: { p_collection_id: number; p_ids: number[] };
        Returns: undefined;
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
}
