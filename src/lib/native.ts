import { tr } from '@/lib/i18n';
/**
 * 客户端预加载桥的类型门面（`public/native-web.js` ↔ 宿主 `/host/invoke`）。
 *
 * 页面只依赖这里暴露的契约；不直接散写 `window.promptdeskNative`。
 * 桥只在客户端宿主或本地开发（Vite 代理 /host）下存在，云端构建不调用它。
 */

export interface ClientHello {
  /** desktop = Electron 桌面客户端；web = 一键启动.bat / 浏览器宿主 */
  flavor: 'web' | 'desktop';
  mode: 'client';
  version: string;
  port: number;
  origin: string;
  home: string;
  dataDir: string;
  dbFile: string;
  backupsDir: string;
  startedAt: string;
}

export interface BackupCounts {
  projects: number;
  prompts: number;
  notebooks: number;
  groups: number;
}

export interface BackupPreview {
  picked: boolean;
  name?: string;
  path?: string;
  size?: number;
  counts?: BackupCounts;
}

export interface NativeBridge {
  platform: string;
  hello(): Promise<ClientHello>;
  reveal(target: 'db' | 'data' | 'backups'): Promise<{ ok: boolean; target: string }>;
  exportBackup(options?: { path?: string; suggestedName?: string }): Promise<{ saved: boolean; path?: string }>;
  pickBackup(options?: { path?: string }): Promise<BackupPreview>;
  confirmImport(): Promise<{ imported: boolean; counts: BackupCounts; source?: string }>;
  quit(): Promise<{ ok: boolean }>;
}

declare global {
  interface Window {
    promptdeskNative?: NativeBridge;
  }
}

export function getClientBridge(): NativeBridge {
  const bridge = typeof window !== 'undefined' ? window.promptdeskNative : undefined;
  if (!bridge) throw new Error('客户端桥接未加载：请通过 一键启动.bat 或桌面客户端打开 AI创作工作栈');
  return bridge;
}

export function errorText(cause: unknown, fallback: string): string {
  /* 本地宿主返回的中文错误同样走词典，保证英文模式下提示条也一致 */
  const raw = cause instanceof Error && cause.message ? cause.message : fallback;
  return tr(raw);
}
