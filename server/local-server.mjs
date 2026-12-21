/**
 * AI创作工作栈 客户端宿主（本地 Node 宿主）。
 *
 * 既可作为独立进程启动（`node server/local-server.mjs` / 一键启动.bat / 浏览器模式），
 * 也可被桌面客户端（Electron 主进程 `desktop/main.mjs`）直接 import 后在进程内启动
 * （`startLocalHost({ openBrowser: false, dialogs, onQuit })`）。
 *
 * 一个进程同时提供：
 *   · `/api/*`       本地数据服务（server/local-api.mjs，数据在客户端数据目录）
 *   · `/host/invoke` 原生能力通道（server/host-api.mjs，预加载桥 window.promptdeskNative 调用）
 *   · 其它路径       `dist/` 静态产物（SPA fallback 到 index.html）
 *
 * 两种运行形态（同一套实现，靠 `publicMode` 区分，不复制逻辑）：
 *   · 客户端形态（默认）——只监听 127.0.0.1；启动生成一次性密钥，入口 `/?key=<key>` 换 HttpOnly 会话
 *     Cookie，之后同源请求凭 Cookie 访问，脚本可用 `x-pd-key` 头；拒绝非回环 Host / 跨源 Origin / 跨站请求；
 *     单实例复用 runtime.json；原生能力通道 `/host/invoke` 可用。
 *   · 云端托管形态（`publicMode`）——监听 0.0.0.0:$PORT，页面本身公开访问（不再需要启动密钥），
 *     数据由账号会话（`x-pd-account`）与 owner 隔离保护；`/host/invoke` 是桌面专属能力，线上关闭。
 *
 * 客户端约束（仅客户端形态）：首选端口 42433，被其它程序占用时顺延；启动后自动打开默认浏览器
 * （PD_NO_BROWSER=1 可关闭，供测试）。
 */
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, stat, writeFile, rename, unlink, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { resolveClientPaths, migrateLegacyData } from './paths.mjs';
import {
  handle as handleApi,
  ensureLocalData,
  getDataSnapshot,
  importDataPayload,
} from './local-api.mjs';
import { createHostApi } from './host-api.mjs';

const paths = resolveClientPaths();
const HOST = '127.0.0.1';
const PREFERRED_PORT = Number(process.env.PORT ?? 42433);
const MAX_PORT_TRIES = 30;
const SESSION_COOKIE = 'pd_session';
const KEY = randomBytes(24).toString('hex');
const STARTED_AT = new Date().toISOString();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function openUrl(url) {
  if (process.env.PD_NO_BROWSER === '1') return;
  if (!/^https?:\/\//i.test(String(url ?? ''))) return;
  const child =
    process.platform === 'win32'
      ? spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
      : process.platform === 'darwin'
        ? spawn('open', [url], { detached: true, stdio: 'ignore' })
        : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function writeRuntime(runtime) {
  // 先写临时文件再原子替换，避免并发读到半个 runtime.json
  await mkdir(paths.home, { recursive: true });
  const tmp = `${paths.runtimeFile}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(runtime, null, 2), 'utf8');
  await rename(tmp, paths.runtimeFile);
}

function cleanupRuntimeSync() {
  try {
    const runtime = JSON.parse(readFileSync(paths.runtimeFile, 'utf8'));
    if (runtime.pid === process.pid) rmSync(paths.runtimeFile, { force: true });
  } catch {
    /* 文件不存在或不是本进程登记 */
  }
}
process.on('exit', cleanupRuntimeSync);

/** 已有实例健康时返回它的 runtime（单实例复用） */
async function runningInstance() {
  if (!existsSync(paths.runtimeFile)) return null;
  try {
    const runtime = JSON.parse(readFileSync(paths.runtimeFile, 'utf8'));
    if (runtime?.app !== 'promptdesk' || typeof runtime.origin !== 'string' || typeof runtime.key !== 'string') return null;
    const response = await fetch(`${runtime.origin}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return null;
    const health = await response.json();
    return health?.ok === true && health?.app === 'promptdesk' ? runtime : null;
  } catch {
    return null;
  }
}

function safeEqual(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseCookie(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

function authorized(req, url) {
  const header = req.headers['x-pd-key'];
  if (typeof header === 'string' && safeEqual(header, KEY)) return true;
  const cookie = parseCookie(req.headers.cookie)[SESSION_COOKIE];
  if (cookie && safeEqual(cookie, KEY)) return true;
  const queryKey = url.searchParams.get('key');
  return typeof queryKey === 'string' && safeEqual(queryKey, KEY);
}

function loopbackHost(hostHeader, port) {
  const host = String(hostHeader ?? '').toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function sameOrigin(originHeader, port) {
  const origin = String(originHeader ?? '').toLowerCase();
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

const GATE_PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI创作工作栈 客户端</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #ededed; color: #1c1c1c; font: 14px/1.6 system-ui, 'PingFang SC', 'Microsoft YaHei', sans-serif; }
  @media (prefers-color-scheme: dark) { body { background: #141414; color: #f0f0f0; } .card { background: #202020; border-color: rgba(240,240,255,.075); } p { color: #a3a3a3; } }
  .card { max-width: 440px; margin: 24px; padding: 28px; border: 1px solid rgba(0,0,0,.085); border-radius: 16px; background: #ffffff; }
  h1 { margin: 0 0 8px; font-size: 18px; } p { margin: 0; color: #525252; }
  code { font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; }
</style></head>
<body><div class="card">
  <h1>AI创作工作栈 客户端正在运行</h1>
  <p>请双击项目目录里的 <code>一键启动.bat</code> 打开客户端；直接输入地址访问需要启动器签发的本次会话。</p>
</div></body></html>`;

async function staticTarget(distDir, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return { error: 400 };
  }
  const base = path.resolve(distDir);
  const target = path.resolve(base, relative || 'index.html');
  const inside = target === base || target.startsWith(base + path.sep);
  if (!inside) return { error: 403 };
  return { base, relative, target };
}

async function serveStatic(res, method, distDir, pathname) {
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
    return;
  }
  const indexFile = path.join(distDir, 'index.html');
  if (!existsSync(indexFile)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('尚未构建前端：请先运行 npm run build，或直接使用 一键启动.bat（会自动构建）。');
    return;
  }
  const resolved = await staticTarget(distDir, pathname);
  if (resolved.error) {
    res.writeHead(resolved.error, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('bad path');
    return;
  }
  const { base, relative, target } = resolved;
  try {
    const info = await stat(target);
    if (info.isDirectory()) throw new Error('dir');
    const body = await readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      // 带 hash 的产物可以长缓存；index.html / 其它入口每次校验
      'Cache-Control': relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(method === 'HEAD' ? undefined : body);
    return;
  } catch {
    // SPA fallback：非资源请求回 index.html；带扩展名的缺失资源如实 404
    if (/\.[a-z0-9]+$/i.test(relative) && !relative.endsWith('.html')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const html = await readFile(path.join(base, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(method === 'HEAD' ? undefined : html);
  }
}

/**
 * 启动客户端宿主。
 *
 * @param {object} [options]
 * @param {boolean} [options.openBrowser]   是否自动打开系统默认浏览器（默认读 PD_NO_BROWSER）
 * @param {boolean} [options.reuseExisting] 是否复用已有独立宿主实例（桌面壳传 false，用 Electron 单实例锁）
 * @param {null | { saveBackup?: (defaultName: string, defaultDir: string) => Promise<string | null>, openBackup?: (defaultDir: string, title?: string) => Promise<string | null> }} [options.dialogs]
 *   原生文件对话框（Electron 桌面壳传入 `dialog.showSaveDialog/showOpenDialog`；独立宿主留空走系统命令）
 * @param {null | (() => void)} [options.onQuit] 页面调用 `client:quit` 时的回调（桌面壳传 `() => app.quit()`）
 * @param {boolean} [options.silent]        不打印启动日志（桌面壳自带日志策略）
 * @param {boolean} [options.publicMode]    云端托管形态：监听 0.0.0.0:$PORT、页面公开、关闭原生能力通道
 * @returns {Promise<{ origin: string, port: number, entryUrl: string, reused: boolean, close: () => Promise<void> }>}
 */
export async function startLocalHost(options = {}) {
  const {
    openBrowser = process.env.PD_NO_BROWSER !== '1',
    reuseExisting = true,
    dialogs = null,
    onQuit = null,
    silent = false,
    publicMode = process.env.PD_PUBLIC === '1',
  } = options;
  const log = (...args) => {
    if (!silent) console.log(...args);
  };

  /* 1. 首次使用默认目录时，把仓库遗留数据复制到客户端数据目录（只复制不删除） */
  const migrated = migrateLegacyData(paths);
  if (migrated.migrated) {
    log(`[promptdesk] 已把仓库遗留数据复制到客户端数据目录：${migrated.to}`);
  }

  /* 2. 单实例：已有健康实例则只打开新入口并退出（仅客户端形态；云端形态每个实例独立） */
  if (reuseExisting && !publicMode) {
    const existing = await runningInstance();
    if (existing) {
      /* 一键启动（浏览器宿主）直接进入总后台；桌面壳不使用复用分支，仍加载工作台 */
      const adminUrl = `${existing.origin}/admin?key=${encodeURIComponent(existing.key)}&v=${Date.now()}`;
      const entryUrl = `${existing.origin}/?key=${encodeURIComponent(existing.key)}&v=${Date.now()}`;
      log(`AI创作工作栈 客户端已在运行：${existing.origin}（已为您打开页面）`);
      if (openBrowser) openUrl(adminUrl);
      return {
        origin: existing.origin,
        port: Number(existing.port),
        entryUrl,
        browserEntryUrl: adminUrl,
        reused: true,
        close: async () => {},
      };
    }
  }

  /* 3. 先把本机数据加载起来（失败在启动阶段直接暴露） */
  await ensureLocalData();

  let hostApi = null;
  /** 云端形态只认平台注入的单一端口，不做顺延（容器只暴露一个端口） */
  const preferredPort = publicMode ? Number(process.env.PORT ?? 3000) : PREFERRED_PORT;
  const portTries = publicMode ? 1 : MAX_PORT_TRIES;
  let currentPort = preferredPort;

  const server = createServer((req, res) => {
    void (async () => {
      const port = server.address()?.port ?? currentPort;
      /* 客户端形态用固定回环地址；云端形态按请求 Host 解析（域名由平台分配，不在代码里写死） */
      const base = publicMode ? `http://${req.headers.host ?? 'localhost'}` : `http://${HOST}:${port}`;
      const url = new URL(req.url ?? '/', base);
      const pathname = url.pathname;

      /* 本机限制只在客户端形态生效：云端实例就是给域名访问的，不能按回环判断 */
      if (!publicMode) {
        if (!loopbackHost(req.headers.host, port)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('只接受本机回环地址访问');
          return;
        }
        if (req.headers.origin && !sameOrigin(req.headers.origin, port)) {
          sendJson(res, 403, { error: '拒绝跨源请求' });
          return;
        }
        if (req.headers['sec-fetch-site'] === 'cross-site') {
          sendJson(res, 403, { error: '拒绝跨站请求' });
          return;
        }
      }

      // 健康检查是唯一无需启动密钥的接口（只返回应用标识与版本，供单实例探测）
      if (pathname === '/api/health' && req.method === 'GET') {
        await handleApi(req, res);
        return;
      }

      /* 云端形态没有启动密钥：页面公开，数据由账号会话与 owner 隔离保护 */
      if (!publicMode && !authorized(req, url)) {
        if (pathname.startsWith('/api/') || pathname.startsWith('/host/')) {
          sendJson(res, 401, { error: '未授权的本机请求：请通过桌面客户端或 一键启动.bat 打开 AI创作工作栈' });
        } else {
          res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(GATE_PAGE);
        }
        return;
      }

      // 入口带 key：换会话 Cookie 后 302 到去掉 key 的地址（key 不留在地址栏与历史记录里）
      if (!publicMode && url.searchParams.has('key')) {
        const next = new URL(url);
        next.searchParams.delete('key');
        const location = `${next.pathname}${next.search}` || '/';
        res.writeHead(302, {
          Location: location,
          'Set-Cookie': `${SESSION_COOKIE}=${KEY}; HttpOnly; SameSite=Strict; Path=/`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (pathname.startsWith('/host/')) {
        /* 原生能力通道（导出备份到本地磁盘 / 文件管理器定位 / 退出客户端）是桌面专属：线上不暴露 */
        if (publicMode) {
          sendJson(res, 501, { ok: false, error: '线上实例不支持本机原生能力' });
          return;
        }
        if (!hostApi) {
          sendJson(res, 503, { ok: false, error: '宿主尚未就绪' });
          return;
        }
        await hostApi.handle(req, res);
        return;
      }
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res);
        return;
      }
      /**
       * 官网落地页只在**线上公开形态**承担根路径。
       *
       * 桌面客户端与「一键启动.bat」的本地浏览器宿主（非 publicMode）访问 `/` 必须仍是工作台 SPA ——
       * 否则用户装完客户端打开看到的是一张官网。
       * `/admin` 与其它业务路由在任何形态下都走 SPA，后台入口不受影响。
       */
      const isLandingPath = pathname === '/' || pathname === '/landing.html' || pathname === '/index.html';
      if (publicMode && isLandingPath && existsSync(path.join(paths.distDir, 'landing.html'))) {
        await serveStatic(res, req.method, paths.distDir, '/landing.html');
        return;
      }
      await serveStatic(res, req.method, paths.distDir, pathname);
    })().catch((error) => {
      console.error('[promptdesk] 请求处理失败', error);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '客户端内部错误' }));
      } else {
        res.end();
      }
    });
  });

  /* 4. 监听端口；客户端形态被非本应用占用时顺延，云端形态只绑定平台给定端口 */
  let listening = false;
  for (let attempt = 0; attempt < portTries; attempt += 1) {
    const port = preferredPort + attempt;
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, publicMode ? '0.0.0.0' : HOST);
      });
      currentPort = port;
      listening = true;
      break;
    } catch (error) {
      if (error?.code === 'EADDRINUSE') continue;
      throw error;
    }
  }
  if (!listening) {
    throw new Error(
      publicMode
        ? `端口 ${preferredPort} 被占用，无法启动线上实例`
        : `端口 ${preferredPort}–${preferredPort + portTries - 1} 均被占用，无法启动客户端`,
    );
  }

  const origin = `${publicMode ? 'http://0.0.0.0' : `http://${HOST}`}:${currentPort}`;
  if (!publicMode && currentPort !== preferredPort) {
    log(`[promptdesk] 端口 ${preferredPort} 已被其它程序占用，改用 ${currentPort}`);
  }
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    cleanupRuntimeSync();
    await new Promise((resolve) => {
      server.close(() => resolve());
      // 客户端退出时不必等 keep-alive 空闲连接自然到期
      server.closeAllConnections?.();
    });
    await unlink(paths.runtimeFile).catch(() => undefined);
  };
  if (publicMode) {
    /* 云端实例没有可用的原生能力（文件对话框 / 退出客户端都无意义），不创建通道 */
    hostApi = null;
  } else {
    hostApi = createHostApi({
      paths,
      origin,
      startedAt: STARTED_AT,
      getSnapshot: getDataSnapshot,
      importData: importDataPayload,
      dialogs,
      quit: () => {
        if (onQuit) onQuit();
        else void shutdown();
      },
    });

    /* 5. 登记运行中实例（单实例探测 + 启动器复用入口）；云端实例不写 runtime，避免与本机客户端混淆 */
    const runtime = {
      app: 'promptdesk',
      version: paths.version,
      pid: process.pid,
      port: currentPort,
      origin,
      key: KEY,
      startedAt: STARTED_AT,
      home: paths.home,
      dataDir: paths.dataDir,
      dbFile: paths.dbFile,
    };
    await writeRuntime(runtime);
  }

  /* 桌面壳加载工作台入口；浏览器/一键启动加载总后台入口（云端形态页面公开，不需要启动密钥） */
  const entryUrl = publicMode ? `${origin}/` : `${origin}/?key=${encodeURIComponent(KEY)}`;
  const browserEntryUrl = publicMode ? `${origin}/admin` : `${origin}/admin?key=${encodeURIComponent(KEY)}`;
  if (!silent) {
    console.log('\n  AI创作工作栈 客户端已启动');
    console.log(`  页面：${origin}`);
    console.log(`  数据：${paths.dbFile}`);
    console.log(`  备份：${paths.backupsDir}`);
    console.log('  关闭本窗口或按 Ctrl+C 即可停止客户端\n');
  }
  if (openBrowser && !publicMode) openUrl(browserEntryUrl);
  return { origin, port: currentPort, entryUrl, browserEntryUrl, reused: false, close: shutdown };
}

/** 独立进程入口（`npm run client` / 一键启动.bat）；被 desktop/main.mjs import 时不执行 */
const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  startLocalHost()
    .then((host) => {
      if (host.reused) {
        process.exit(0);
        return;
      }
      const stop = () => {
        void host.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((error) => {
      console.error('\n[promptdesk] 客户端启动失败：', error instanceof Error ? error.message : error);
      if (error?.code === 'EADDRINUSE') console.error('  端口被占用，请关闭占用该端口的程序后重试。');
      process.exit(1);
    });
}
