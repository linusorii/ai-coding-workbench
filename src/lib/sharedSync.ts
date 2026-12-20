import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { syncSharedNotebooks, syncSharedWebsiteLinks } from '@/cloud/data';
import { syncSharedNotebooksRemote, syncSharedWebsiteLinksRemote } from './sharedCloud';
import { isDesktopClient } from './surface';
import type {
  SharedNotebook,
  SharedSyncResult,
  SharedWebsiteLink,
} from '@/cloud/types';

/**
 * 共享内容客户端同步层（共享记事本 / 共享网站链接共用）。
 *
 * 数据流：云端同步接口（`?since=cursor` 增量）→ 本地按用户缓存（localStorage）→ 页面订阅。
 *  · 首次（无游标）全量只取 approved；
 *  · 之后增量取 `updated_at >= since` 的变化行：approved 写入/更新，其余状态（pending/invalid/
 *    disputed/deleted 墓碑）从本地移除；
 *  · 游标用服务端返回的 `server_time`，避免客户端时钟漂移；
 *  · 每小时自动同步一次（`SHARED_SYNC_INTERVAL_MS`），弹窗里的「同步云端数据」走同一个函数。
 */

export type SharedKind = 'notebooks' | 'websiteLinks';

/** 每小时从云端增量更新一次 */
export const SHARED_SYNC_INTERVAL_MS = 60 * 60 * 1000;

export const SHARED_KINDS: SharedKind[] = ['notebooks', 'websiteLinks'];

export interface SharedSyncStats {
  added: number;
  updated: number;
  removed: number;
  total: number;
  full: boolean;
  syncedAt: string;
}

interface SharedState<T> {
  uid: string | null;
  items: T[];
  cursor: string | null;
  syncedAt: string | null;
  syncing: boolean;
  error: string | null;
  hydrated: boolean;
}

interface CachePayload<T> {
  items: T[];
  cursor: string | null;
  syncedAt: string | null;
}

type SyncFn = (since: string | null) => Promise<SharedSyncResult<SharedNotebook> | SharedSyncResult<SharedWebsiteLink>>;

/**
 * 同步来源按运行表面分派：
 *   · 浏览器（线上站点）：连本站的共享同步接口（后台与本页同库）；
 *   · 桌面客户端：连线上实例（共享池在云端，本地库不含共享数据）。
 */
const SYNC_CALL: Record<SharedKind, SyncFn> = {
  notebooks: (since) => (isDesktopClient() ? syncSharedNotebooksRemote(since) : syncSharedNotebooks(since)),
  websiteLinks: (since) => (isDesktopClient() ? syncSharedWebsiteLinksRemote(since) : syncSharedWebsiteLinks(since)),
};

const EMPTY_STATE: SharedState<never> = {
  uid: null,
  items: [],
  cursor: null,
  syncedAt: null,
  syncing: false,
  error: null,
  hydrated: false,
};

const states: Record<SharedKind, SharedState<unknown>> = {
  notebooks: { ...EMPTY_STATE },
  websiteLinks: { ...EMPTY_STATE },
};

const listeners: Record<SharedKind, Set<() => void>> = {
  notebooks: new Set(),
  websiteLinks: new Set(),
};

const inflight: Partial<Record<SharedKind, Promise<SharedSyncStats>>> = {};

function cacheKey(kind: SharedKind, uid: string): string {
  return `promptdesk.shared.${kind}.v1.${uid}`;
}

function readCache<T>(kind: SharedKind, uid: string): CachePayload<T> | null {
  try {
    const raw = localStorage.getItem(cacheKey(kind, uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachePayload<T>>;
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return {
      items: parsed.items,
      cursor: typeof parsed.cursor === 'string' ? parsed.cursor : null,
      syncedAt: typeof parsed.syncedAt === 'string' ? parsed.syncedAt : null,
    };
  } catch {
    return null;
  }
}

function writeCache<T>(kind: SharedKind, uid: string, payload: CachePayload<T>): void {
  try {
    localStorage.setItem(cacheKey(kind, uid), JSON.stringify(payload));
  } catch {
    /* 写不进去只影响离线首帧，不影响本次内存状态 */
  }
}

function emit(kind: SharedKind): void {
  for (const listener of listeners[kind]) listener();
}

function setState<T>(kind: SharedKind, next: SharedState<T>): void {
  states[kind] = next as SharedState<unknown>;
  emit(kind);
}

/** 切换账号 / 初次挂载：把该用户的本地缓存装进内存（清掉上一个账号的状态，避免串号） */
export function hydrateShared(kind: SharedKind, uid: string | null): void {
  const current = states[kind];
  if (current.uid === uid && current.hydrated) return;
  if (!uid) {
    setState(kind, { ...EMPTY_STATE });
    return;
  }
  const cached = readCache<unknown>(kind, uid);
  setState(kind, {
    uid,
    items: cached?.items ?? [],
    cursor: cached?.cursor ?? null,
    syncedAt: cached?.syncedAt ?? null,
    syncing: false,
    error: null,
    hydrated: true,
  });
}

function sortItems<T extends { updated_at: string; id: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at ? -1 : 1;
    return b.id - a.id;
  });
}

function mergeResult<T extends { id: number; updated_at: string; review_status: string }>(
  kind: SharedKind,
  uid: string,
  state: SharedState<T>,
  result: SharedSyncResult<T>,
): SharedSyncStats {
  const map = new Map<number, T>(result.full ? [] : state.items.map((item) => [item.id, item]));
  let added = 0;
  let updated = 0;
  let removed = 0;
  for (const item of result.items) {
    const approved = item.review_status === 'approved';
    const existing = map.get(item.id);
    if (approved) {
      if (!existing) {
        added += 1;
      } else if (existing.updated_at !== item.updated_at || existing.review_status !== item.review_status) {
        updated += 1;
      }
      map.set(item.id, item);
    } else if (existing) {
      map.delete(item.id);
      removed += 1;
    }
  }
  const items = sortItems([...map.values()]);
  const syncedAt = result.server_time;
  setState(kind, {
    uid,
    items,
    cursor: result.server_time,
    syncedAt,
    syncing: false,
    error: null,
    hydrated: true,
  });
  writeCache(kind, uid, { items, cursor: result.server_time, syncedAt });
  return { added, updated, removed, total: items.length, full: result.full, syncedAt };
}

/** 增量同步（手动按钮与每小时自动同步共用同一入口；并发调用共享同一个请求） */
export function syncShared(kind: SharedKind, uid: string | null): Promise<SharedSyncStats> {
  if (!uid) return Promise.reject(new Error('未登录'));
  hydrateShared(kind, uid);
  const existing = inflight[kind];
  if (existing) return existing;
  const state = states[kind] as SharedState<unknown>;
  setState(kind, { ...state, syncing: true, error: null, uid });
  const task = (async (): Promise<SharedSyncStats> => {
    try {
      const result = await SYNC_CALL[kind](state.cursor);
      const current = states[kind] as SharedState<{ id: number; updated_at: string; review_status: string }>;
      return mergeResult(kind, uid, current.uid === uid ? current : { ...current, items: [] }, result as SharedSyncResult<{ id: number; updated_at: string; review_status: string }>);
    } catch (cause) {
      const latest = states[kind];
      setState(kind, {
        ...latest,
        syncing: false,
        error: cause instanceof Error ? cause.message : '同步失败',
      });
      throw cause;
    } finally {
      delete inflight[kind];
    }
  })();
  inflight[kind] = task;
  return task;
}

export function subscribeShared(kind: SharedKind, listener: () => void): () => void {
  listeners[kind].add(listener);
  return () => {
    listeners[kind].delete(listener);
  };
}

export function getSharedState<T>(kind: SharedKind): SharedState<T> {
  return states[kind] as SharedState<T>;
}

export interface SharedResource<T> {
  items: T[];
  syncedAt: string | null;
  syncing: boolean;
  error: string | null;
  sync: () => Promise<SharedSyncStats>;
}

/** 组件读取某个共享资源：传入 uid（未登录传 null），返回列表与手动同步函数 */
export function useSharedResource<T>(kind: SharedKind, uid: string | null): SharedResource<T> {
  useEffect(() => {
    hydrateShared(kind, uid);
  }, [kind, uid]);
  const state = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeShared(kind, listener), [kind]),
    () => states[kind] as SharedState<T>,
    () => EMPTY_STATE as SharedState<T>,
  );
  const sync = useCallback(() => syncShared(kind, uid), [kind, uid]);
  return {
    items: state.uid === uid ? state.items : [],
    syncedAt: state.uid === uid ? state.syncedAt : null,
    syncing: state.uid === uid ? state.syncing : false,
    error: state.uid === uid ? state.error : null,
    sync,
  };
}

/**
 * 应用壳里的同步观察者：
 *   · 挂载 / 切换账号时按需补齐本地缓存，缓存过期（>1 小时）或没有缓存时立刻做一次增量同步；
 *   · 之后每 `SHARED_SYNC_INTERVAL_MS` 同步一次（两个共享资源）。
 * 常量暴露在 data 属性上，供端到端验收断言定时器真实注册。
 */
export function useHourlySharedSync(uid: string | null): void {
  useEffect(() => {
    if (!uid) return;
    const run = (): void => {
      for (const kind of SHARED_KINDS) {
        hydrateShared(kind, uid);
        void syncShared(kind, uid).catch(() => undefined);
      }
    };
    const due = SHARED_KINDS.some((kind) => {
      hydrateShared(kind, uid);
      const state = states[kind];
      if (!state.syncedAt) return true;
      return Date.now() - new Date(state.syncedAt).getTime() >= SHARED_SYNC_INTERVAL_MS;
    });
    if (due) run();
    const timer = window.setInterval(run, SHARED_SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [uid]);
}
