/**
 * 网站链接登录态保活（主进程）。
 *
 * 为什么需要它：内嵌浏览的 Cookie 落在 `persist:website-links` 分区里，重启后仍在；
 * 但站点侧的「多久没操作就退出」是服务端空闲 TTL，长时间不发请求照样作废会话。
 * 保活 = 到期后用同一分区再发一次已登录请求，让站点续期（Set-Cookie）并顺带把
 * 会话级 Cookie（无过期时间，退出即丢）重写成持久 Cookie（用户已明确同意）。
 *
 * 边界（不做的事）：
 *   · 不保存/不使用账号密码重新登录 —— 保活只延长现有会话，不绕过登录；
 *   · 不解析页面语义判断「已登录」，只做保守判定：最终 URL 是登录路径或页面含密码框 → login_required；
 *   · 只在应用运行期间起作用（关闭窗口可收进托盘继续跑，需 tray_background 开启）。
 *
 * 数据访问通过同进程的 local-api `keepaliveStore()`（同一 db 实例，不走 HTTP 鉴权往返）。
 */
import { session } from 'electron';
import { WEBSITE_PARTITION } from './website-browser.mjs';

const TICK_MS = 30_000;
const START_DELAY_MS = 5_000;
const PROBE_TIMEOUT_MS = 12_000;
const REQUEST_TIMEOUT_MS = 15_000;
const SESSION_COOKIE_DAYS = 30;
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 1440;

const LOGIN_PATH_RE = /(^|\/)(login|signin|sign-in|signin\b|auth|passport|sso|cas)(\/|$|\?)/i;
const PASSWORD_INPUT_RE = /<input[^>]+type\s*=\s*["']password["']/i;

function safeHttpUrl(raw) {
  try {
    const url = new URL(String(raw ?? '').trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function createKeepalive({ store, getWindow }) {
  let timer = null;
  let startTimer = null;
  let busy = false;
  let lastRun = null;

  const ses = () => session.fromPartition(WEBSITE_PARTITION);

  /**
   * 自动探测保活间隔：先访问一次站点（让站点下发/刷新 Cookie），
   * 再从分区里取该站点「剩余有效期最短的持久 Cookie」的一半作为间隔。
   * 检测不到（没有 Cookie / 全是会话级 / 不可达）→ detected:false，由调用方回落到全局默认。
   */
  async function probe(rawUrl) {
    const url = safeHttpUrl(rawUrl);
    if (!url) return { detected: false, intervalMinutes: null, reason: 'invalid-url' };
    await ses()
      .fetch(url.toString(), { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
      .catch(() => null);
    const cookies = await ses()
      .cookies.get({ url: url.toString() })
      .catch(() => []);
    const nowSec = Date.now() / 1000;
    let shortest = null;
    for (const cookie of cookies) {
      if (typeof cookie.expirationDate !== 'number') continue;
      const remain = cookie.expirationDate - nowSec;
      if (remain <= 0) continue;
      if (shortest === null || remain < shortest) shortest = remain;
    }
    if (shortest === null) return { detected: false, intervalMinutes: null, reason: 'no-expiring-cookie' };
    const minutes = Math.min(
      MAX_INTERVAL_MINUTES,
      Math.max(MIN_INTERVAL_MINUTES, Math.round(shortest / 2 / 60)),
    );
    return { detected: true, intervalMinutes: minutes, reason: 'cookie-expiry' };
  }

  /**
   * 会话级 Cookie 重写为持久 Cookie（30 天）：Chromium 退出时会清理会话级 Cookie，
   * 重写后重启客户端仍保留。已有过期时间的持久 Cookie 不动。
   */
  async function persistSessionCookies(rawUrl) {
    const url = safeHttpUrl(rawUrl);
    if (!url) return 0;
    const jar = ses();
    const cookies = await jar.cookies.get({ url: url.origin }).catch(() => []);
    const expirationDate = Math.floor(Date.now() / 1000) + SESSION_COOKIE_DAYS * 86400;
    let rewritten = 0;
    for (const cookie of cookies) {
      if (typeof cookie.expirationDate === 'number') continue;
      const host = String(cookie.domain || '').replace(/^\./, '');
      if (!host) continue;
      const secure = Boolean(cookie.secure) || url.protocol === 'https:';
      const details = {
        url: `${secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`,
        name: cookie.name,
        value: cookie.value,
        path: cookie.path || '/',
        secure: Boolean(cookie.secure),
        httpOnly: Boolean(cookie.httpOnly),
        sameSite: cookie.sameSite,
        expirationDate,
      };
      /* __Host- 前缀规定不允许携带 Domain；其余保留原 domain 以覆盖同一主机 */
      if (!cookie.name.startsWith('__Host-') && cookie.domain) details.domain = cookie.domain;
      try {
        await jar.cookies.set(details);
        rewritten += 1;
      } catch {
        /* 个别 Cookie 被站点属性拒绝覆写时跳过，不影响其它 */
      }
    }
    return rewritten;
  }

  /** 用同一分区的已登录会话访问一次站点，判断会话是否仍有效 */
  async function checkSession(rawUrl) {
    const url = safeHttpUrl(rawUrl);
    if (!url) return { result: 'unreachable', finalUrl: '' };
    let response;
    try {
      response = await ses().fetch(url.toString(), {
        method: 'GET',
        redirect: 'follow',
        headers: { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { result: 'unreachable', finalUrl: '' };
    }
    const finalUrl = response.url || url.toString();
    if (response.status >= 400) return { result: 'unreachable', finalUrl };
    const body = await response.text().catch(() => '');
    let pathname = url.pathname;
    try {
      pathname = new URL(finalUrl).pathname;
    } catch {
      /* 保持原 pathname */
    }
    if (LOGIN_PATH_RE.test(pathname) || PASSWORD_INPUT_RE.test(body)) {
      return { result: 'login_required', finalUrl };
    }
    return { result: 'ok', finalUrl };
  }

  async function tick({ force = false } = {}) {
    if (busy) return lastRun;
    const settings = store.getSettings();
    const win = getWindow?.();
    const visible = Boolean(win && !win.isDestroyed() && win.isVisible());
    /* 托盘常驻关闭时：窗口收进托盘后不做后台请求（设置里可开「关闭窗口后仍保活」） */
    if (!force && !settings.keepalive.tray_background && !visible) {
      lastRun = { at: new Date().toISOString(), skipped: 'window-hidden', checked: 0, results: [] };
      return lastRun;
    }
    busy = true;
    try {
      const links = store.listLinks();
      const nowMs = Date.now();
      const due = [];
      for (const link of links) {
        if (!link.keepalive_enabled || !link.url) continue;
        const interval = link.keepalive_interval_minutes ?? settings.keepalive.default_interval_minutes;
        const last = link.keepalive_last_at ? Date.parse(link.keepalive_last_at) : 0;
        if (force || !last || nowMs - last >= interval * 60_000) due.push(link);
      }
      const results = [];
      for (const link of due) {
        const rewritten = await persistSessionCookies(link.url).catch(() => 0);
        const outcome = await checkSession(link.url);
        const patch = {
          keepalive_last_at: new Date().toISOString(),
          keepalive_last_result: outcome.result,
        };
        /* 只做保守回写：失效才从 active 降级为 expired；保活成功可把 expired 拉回 active */
        if (outcome.result === 'login_required' && link.login_status === 'active') patch.login_status = 'expired';
        if (outcome.result === 'ok' && link.login_status === 'expired') patch.login_status = 'active';
        await store.patchLink(link.id, patch);
        results.push({ id: link.id, result: outcome.result, rewritten, finalUrl: outcome.finalUrl });
      }
      lastRun = { at: new Date().toISOString(), checked: due.length, results };
      return lastRun;
    } finally {
      busy = false;
    }
  }

  return {
    probe,
    runNow: () => tick({ force: true }),
    tick: () => tick(),
    state: () => ({ running: Boolean(timer), lastRun }),
    start() {
      if (timer || startTimer) return;
      /* 启动后稍等再跑第一次，避开启动期的窗口/宿主初始化 */
      startTimer = setTimeout(() => {
        startTimer = null;
        void tick().catch(() => undefined);
        timer = setInterval(() => void tick().catch(() => undefined), TICK_MS);
        if (typeof timer.unref === 'function') timer.unref();
      }, START_DELAY_MS);
    },
    stop() {
      if (startTimer) clearTimeout(startTimer);
      if (timer) clearInterval(timer);
      startTimer = null;
      timer = null;
    },
  };
}
