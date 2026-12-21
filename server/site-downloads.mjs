/**
 * 官网「客户端下载」数据源 —— 永远跟随 GitHub 最新 Release（最新 tag）。
 *
 * 为什么放在服务端而不是页面里直连 GitHub：
 *   · 浏览器直连 api.github.com 会吃匿名限额（每 IP 每小时 60 次），官网一被打开就耗尽；
 *   · 页面只需要知道「当前版本号 + 三端文件链接」，由服务端缓存后下发，页面零外部依赖。
 *
 * 两级来源：
 *   1. 主路径：GitHub REST `releases/latest`（带 ETag 条件请求，304 不计入限额）；
 *   2. 备路径：`github.com/<owner>/<repo>/releases/latest` 的 301 Location 解析出 tag，
 *      再按打包产物命名约定拼出三端直链 —— 不占 API 配额，API 限流时仍能拿到最新版本。
 * 失败时：有上次成功结果就用它（短期重试），没有才抛错 —— 不编造版本号。
 *
 * 仓库标识来自 `product.json` 的 `github`，与桌面端更新源同一处真源。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PRODUCT = JSON.parse(readFileSync(join(ROOT, 'product.json'), 'utf8'));

const OWNER = PRODUCT.github?.owner ?? '';
const REPO = PRODUCT.github?.repo ?? '';
/** 10 分钟缓存：版本发布后最多 10 分钟官网就能看到新 tag，同时把 GitHub 请求压到每小时个位数 */
const DEFAULT_TTL_MS = Number(process.env.PD_DOWNLOAD_TTL_MS ?? 10 * 60 * 1000);
const REQUEST_TIMEOUT_MS = 8000;

/** 三个下载目标：Windows 安装包、macOS Apple Silicon、macOS Intel */
export const DOWNLOAD_TARGETS = ['windows', 'mac-arm64', 'mac-x64'];

/** 资产命名约定（与 desktop/scripts/release.mjs 的 artifactName 一致）；锚定结尾，天然排除 .blockmap 与 .zip */
const ASSET_PATTERNS = {
  windows: /^ai-coding-workbench-setup-.+-x64\.exe$/i,
  'mac-arm64': /^ai-coding-workbench-.+-arm64\.dmg$/i,
  'mac-x64': /^ai-coding-workbench-.+-x64\.dmg$/i,
};

/** 按命名约定拼出三端资产（供 301 备路径使用） */
function assetsFromConvention(tag, version, assetBase) {
  const names = {
    windows: `ai-coding-workbench-setup-${version}-x64.exe`,
    'mac-arm64': `ai-coding-workbench-${version}-arm64.dmg`,
    'mac-x64': `ai-coding-workbench-${version}-x64.dmg`,
  };
  const assets = {};
  for (const target of DOWNLOAD_TARGETS) {
    assets[target] = {
      name: names[target],
      size: null,
      url: `${assetBase}/${encodeURIComponent(tag)}/${encodeURIComponent(names[target])}`,
    };
  }
  return assets;
}

/** 把 GitHub Release JSON 收敛成页面需要的形状 */
function shapeFromRelease(body, fallbackTag = '') {
  const tag = String(body?.tag_name ?? fallbackTag);
  const version = tag.replace(/^v/, '');
  const assets = {};
  for (const asset of body?.assets ?? []) {
    const name = String(asset?.name ?? '');
    for (const target of DOWNLOAD_TARGETS) {
      if (assets[target]) continue;
      if (ASSET_PATTERNS[target].test(name)) {
        assets[target] = {
          name,
          size: typeof asset.size === 'number' ? asset.size : null,
          url: String(asset.browser_download_url ?? ''),
        };
      }
    }
  }
  return {
    tag,
    version,
    name: String(body?.name ?? tag),
    publishedAt: body?.published_at ?? null,
    htmlUrl: body?.html_url ?? null,
    assets,
  };
}

/**
 * 创建下载服务（可注入 fetch / 时钟 / ttl，便于单测）。
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.ttlMs]
 * @param {() => number} [options.now]
 * @param {string} [options.owner]
 * @param {string} [options.repo]
 * @param {string} [options.token]  GitHub token（可选；只用于提高 API 限额）
 */
export function createDownloadsService(options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const owner = options.owner ?? OWNER;
  const repo = options.repo ?? REPO;
  const token = options.token ?? process.env.GITHUB_TOKEN ?? '';

  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  const latestPageUrl = `https://github.com/${owner}/${repo}/releases/latest`;
  const assetBase = `https://github.com/${owner}/${repo}/releases/download`;

  /** @type {{ data: any, etag: string | null, expiresAt: number } | null} */
  let cache = null;
  /** 并发去重：同一时刻只允许一个请求在飞 */
  let inflight = null;

  const requestHeaders = () => ({
    Accept: 'application/vnd.github+json',
    'User-Agent': 'promptdesk-site',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  });

  async function fetchFromApi(etag) {
    const res = await fetchImpl(apiUrl, {
      headers: { ...requestHeaders(), ...(etag ? { 'If-None-Match': etag } : {}) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 304) return { notModified: true, etag: etag ?? null, body: null };
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    return { notModified: false, etag: res.headers.get('etag'), body: await res.json() };
  }

  async function fetchFromRedirect() {
    const res = await fetchImpl(latestPageUrl, {
      redirect: 'manual',
      headers: { 'User-Agent': 'promptdesk-site' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const location = res.headers.get('location') ?? '';
    const match = /\/releases\/tag\/([^/?#]+)/.exec(location);
    if (!match) throw new Error('GitHub releases/latest 未返回 tag 重定向');
    const tag = decodeURIComponent(match[1]);
    const version = tag.replace(/^v/, '');
    return {
      tag,
      version,
      name: tag,
      publishedAt: null,
      htmlUrl: `${assetBase.replace('/releases/download', '')}/releases/tag/${encodeURIComponent(tag)}`,
      assets: assetsFromConvention(tag, version, assetBase),
    };
  }

  async function refresh() {
    const startedAt = now();
    try {
      const result = await fetchFromApi(cache?.etag ?? null);
      if (result.notModified && cache) {
        cache.expiresAt = startedAt + ttlMs;
        return cache.data;
      }
      const data = shapeFromRelease(result.body);
      if (!data.tag) throw new Error('GitHub Release 缺少 tag_name');
      cache = { data, etag: result.etag ?? null, expiresAt: startedAt + ttlMs };
      return data;
    } catch (apiError) {
      try {
        const data = await fetchFromRedirect();
        cache = { data, etag: null, expiresAt: startedAt + ttlMs };
        return data;
      } catch {
        /* 两条路径都失败：有旧结果就短期复用（1 分钟内重试），没有就把主路径的错误抛出去 */
        if (cache) {
          cache.expiresAt = startedAt + Math.min(ttlMs, 60_000);
          return cache.data;
        }
        throw apiError;
      }
    }
  }

  /** 最新 Release 信息（含三端资产） */
  async function getLatest() {
    if (cache && cache.expiresAt > now()) return cache.data;
    if (!inflight) {
      inflight = refresh().finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }

  /** 解析某个下载目标的直链；未知目标返回 null */
  async function resolve(target) {
    if (!DOWNLOAD_TARGETS.includes(target)) return null;
    const data = await getLatest();
    const asset = data.assets?.[target];
    if (!asset?.url) return null;
    return { target, tag: data.tag, version: data.version, ...asset };
  }

  return { getLatest, resolve };
}

/** 进程级单例：路由层直接用 */
export const siteDownloads = createDownloadsService();
