import { localRequest } from '@/cloud/data.local';
import type { AdminOverview } from '@/cloud/data.types';
import type { BackupCounts } from '@/lib/native';

/**
 * 客户端数据页（/data）专用的本地接口封装。
 *
 * 与数据门面（src/cloud/data.ts）分开：备份 / 快照 / 恢复只在本机客户端存在，
 * 云端多租户实现没有对应概念，不应污染双实现的函数签名。
 */

export interface BackupSnapshot {
  name: string;
  size: number;
  createdAt: string;
}

export interface BackupList {
  dir: string;
  keep: number;
  items: BackupSnapshot[];
}

export interface RestoreResult {
  restored: boolean;
  name: string;
  safety: string;
  counts: BackupCounts;
}

export const fetchClientStats = (): Promise<AdminOverview> => localRequest<AdminOverview>('/stats');

export const fetchBackups = (): Promise<BackupList> => localRequest<BackupList>('/backups');

export const createBackup = (): Promise<{ created: string }> =>
  localRequest<{ created: string }>('/backups', { method: 'POST' });

export const restoreBackup = (name: string): Promise<RestoreResult> =>
  localRequest<RestoreResult>('/backups/restore', { method: 'POST', body: JSON.stringify({ name }) });

export const importBackupPayload = (payload: unknown): Promise<{ imported: boolean; counts: BackupCounts }> =>
  localRequest<{ imported: boolean; counts: BackupCounts }>('/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
