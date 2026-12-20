import { localRequest } from '@/cloud/data.local';

/**
 * 本地单机版的全局设置（`/api/app-settings`）：目前只有「网站登录态保活」。
 * 云端同构表见 `scripts/migrations/2026-12-19-website-keepalive.sql` 的 user_settings。
 */

export interface KeepaliveSettings {
  /** 站点没有单独设置间隔时使用的默认值（分钟） */
  default_interval_minutes: number;
  /** 关闭窗口收进托盘后是否继续保活 */
  tray_background: boolean;
}

export interface AppSettings {
  keepalive: KeepaliveSettings;
}

/** 与 server/local-api.mjs 的 KEEPALIVE_MIN/MAX_MINUTES 一致 */
export const KEEPALIVE_MIN_MINUTES = 5;
export const KEEPALIVE_MAX_MINUTES = 1440;

export const DEFAULT_KEEPALIVE_SETTINGS: KeepaliveSettings = {
  default_interval_minutes: 60,
  tray_background: true,
};

export async function fetchAppSettings(): Promise<AppSettings> {
  return localRequest<AppSettings>('/app-settings');
}

/** 只提交需要改的键（后端按白名单校验，非法值返回 400） */
export async function updateKeepaliveSettings(patch: Partial<KeepaliveSettings>): Promise<AppSettings> {
  return localRequest<AppSettings>('/app-settings', {
    method: 'PATCH',
    body: JSON.stringify({ keepalive: patch }),
  });
}
