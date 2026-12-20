/**
 * 工作台快照缓存（stale-while-revalidate）。
 *
 * 为什么需要：云数据库单次往返 1–3 秒，而项目/提示词列表在多数会话里并不会变化。
 * 每次打开都从零转圈，体感就是"本地部署却加载很慢"。
 *
 * 做法：成功查询后把结果与时间戳写进 localStorage，下次进入先用缓存渲染，
 * 同时**立即**向服务端重新验证；拿到新数据后覆盖。
 * 缓存按用户 / 项目分键，不跨租户复用；退出登录时整体清除。
 *
 * 这不是"离线假数据"：缓存只用于首帧，服务端结果一到就替换；
 * 写操作仍然直连数据库，未命中缓存时走正常的 loading 态。
 */
const PREFIX = 'promptdesk.cache.';

export interface Cached<T> {
  at: number;
  data: T;
}

export function readCache<T>(key: string): Cached<T> | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Cached<T>;
    if (typeof parsed?.at !== 'number' || parsed.data === undefined) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeCache<T>(key: string, data: T): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data }));
  } catch {
    /* 配额/隐私模式：缓存失败不影响功能 */
  }
}

export function removeCache(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* 忽略 */
  }
}

/** 退出登录时清掉全部工作台缓存（同一浏览器换账号不残留上一个租户的列表） */
export function clearWorkspaceCache(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* 忽略 */
  }
}
