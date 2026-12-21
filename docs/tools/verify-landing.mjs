/**
 * 官网落地页与动态客户端下载验收（SITE-01..SITE-11）。
 *
 * 为什么要有这个脚本：
 *   · `/` 从工作台 SPA 改成官网，是**线上与客户端行为分叉**的地方 —— 一旦泄漏到客户端形态，
 *     用户装完客户端打开看到的就是一张官网；SITE-07 专门守这条线。
 *   · 下载按钮必须"点了就保存"，而不是把用户丢到 GitHub 页面 —— SITE-04 一路跟到最终响应，
 *     检查 `Content-Disposition: attachment`，这是"直接保存"的可验证证据。
 *   · 版本号必须跟随 GitHub 最新 tag，不能写死在页面里 —— SITE-03 同时对照 GitHub API。
 *
 * 用法：node docs/tools/verify-landing.mjs
 * 依赖：本机 Chrome（SITE-08 / SITE-11）；GitHub 不可达时 SITE-03/04 会记录在 detail 里。
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.PD_VERIFY_LANDING_PORT ?? 43031);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = join(tmpdir(), `pd-landing-verify-${Date.now()}`);
const SHOT_DIR = join(ROOT, 'docs', '验收');
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
].find((p) => existsSync(p));

const results = { suite: 'landing', startedAt: new Date().toISOString(), assertions: [], fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------------------------- 公开形态宿主 ---------------------------------- */

mkdirSync(join(HOME, 'data'), { recursive: true });
const child = spawn(process.execPath, [join(ROOT, 'server', 'public-server.mjs')], {
  cwd: ROOT,
  env: { ...process.env, PD_HOME: HOME, PORT: String(PORT), PD_NO_BROWSER: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const logs = [];
child.stdout.on('data', (chunk) => logs.push(String(chunk)));
child.stderr.on('data', (chunk) => logs.push(String(chunk)));

const stopHost = async () => {
  try {
    child.kill('SIGTERM');
    await sleep(400);
    child.kill('SIGKILL');
  } catch {
    /* 已退出 */
  }
};

/* ---------------------------------- 无头浏览器 ---------------------------------- */

let chrome = null;
let cdp = null;
let debugPort = 0;

async function startChrome() {
  if (!CHROME) return null;
  const profile = mkdtempSync(join(tmpdir(), 'pd-landing-chrome-'));
  debugPort = Number(process.env.PD_VERIFY_CDP_PORT ?? 9412);
  const proc = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--window-size=1440,1100',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (res.ok) break;
    } catch {
      /* 尚未监听 */
    }
    await sleep(300);
  }
  const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw new Error('未找到可调试页面');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.addEventListener('open', ok, { once: true });
    ws.addEventListener('error', no, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const consoleErrors = [];
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      const text = msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? '';
      consoleErrors.push(`exception: ${text}`);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(`console: ${(msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')}`);
      return;
    }
    if (!msg.id) return;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`CDP 超时：${method}`));
      }, 30000);
    });
  await send('Page.enable');
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? '页面脚本异常');
    return out.result?.value;
  };
  const goto = async (url) => {
    await send('Page.navigate', { url });
    for (let i = 0; i < 60; i += 1) {
      try {
        const state = await evaluate('document.readyState');
        const release = await evaluate('document.documentElement.dataset.release || ""');
        if (state === 'complete' && (release === 'ready' || release === 'error')) break;
      } catch {
        /* 导航中 */
      }
      await sleep(250);
    }
    await sleep(400);
  };
  const shoot = async (file) => {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(join(SHOT_DIR, file), Buffer.from(shot.data, 'base64'));
  };
  const viewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 500,
    });
    await sleep(300);
  };
  return { send, evaluate, goto, shoot, viewport, consoleErrors, proc, stop: () => proc.kill() };
}

/* ------------------------------------ 主流程 ------------------------------------ */

const fetchText = async (path) => {
  const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
  return { res, text: await res.text() };
};

/**
 * 资产直链的最终响应头。
 *
 * 为什么走 curl 而不是 fetch：`github.com` 与 `api.github.com` 的可达性经常不同（前者常需代理），
 * Node fetch 不读 `HTTPS_PROXY`，而 curl 读；需要代理时设 `PD_VERIFY_PROXY=http://127.0.0.1:8080`。
 * 只取首字节（`-r 0-0`），不下载 100MB+ 的安装包本体。
 */
const PROXY = process.env.PD_VERIFY_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy || '';
async function curlFinalHeaders(url) {
  const args = [...(PROXY ? ['-x', PROXY] : []), '-sS', '-L', '-r', '0-0', '-D', '-', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null', '--max-time', '45', url];
  const { stdout } = await execFileAsync('curl', args, { maxBuffer: 2 * 1024 * 1024 });
  const blocks = stdout.split(/\r?\n\r?\n/).filter((block) => block.trim());
  const last = blocks[blocks.length - 1] ?? '';
  return {
    status: Number((/^HTTP\/[\d.]+ (\d{3})/m.exec(last) ?? [])[1] ?? 0),
    disposition: (/content-disposition:\s*([^\r\n]+)/i.exec(last) ?? [])[1] ?? '',
  };
}

/** GitHub 最新 tag：先 Node fetch，失败再 curl（同样受 PD_VERIFY_PROXY 影响） */
async function githubLatestTag(repo) {
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'promptdesk-verify' },
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) return (await res.json()).tag_name ?? null;
  } catch {
    /* 落到 curl */
  }
  try {
    const args = [...(PROXY ? ['-x', PROXY] : []), '-sS', '--max-time', '25', '-H', 'Accept: application/vnd.github+json', '-H', 'User-Agent: promptdesk-verify', url];
    const { stdout } = await execFileAsync('curl', args, { maxBuffer: 4 * 1024 * 1024 });
    return JSON.parse(stdout).tag_name ?? null;
  } catch {
    return null;
  }
}

try {
  let ready = false;
  for (let i = 0; i < 80; i += 1) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(800) });
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* 尚未监听 */
    }
    await sleep(250);
  }
  if (!ready) throw new Error(`公开形态宿主未就绪：${logs.join('').slice(-400)}`);

  /* SITE-01 根路径 = 官网 */
  const root = await fetchText('/');
  const rootH1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(root.text)?.[1]?.replace(/<[^>]+>/g, ' ').trim() ?? '';
  assert(
    'SITE-01',
    '线上根路径 / 返回官网落地页（不是工作台 SPA）',
    root.res.status === 200 &&
      root.text.includes('data-site="landing"') &&
      !root.text.includes('id="root"') &&
      /Put your AI work/.test(rootH1),
    { status: root.res.status, h1: rootH1.slice(0, 80), hasRoot: root.text.includes('id="root"') },
  );

  /* SITE-02 后台不受影响 */
  const admin = await fetchText('/admin');
  assert(
    'SITE-02',
    '/admin 仍是后台 SPA（入口产物 assets/index- 存在）',
    admin.res.status === 200 && admin.text.includes('id="root"') && /assets\/index-[A-Za-z0-9_-]+\.js/.test(admin.text),
    { status: admin.res.status, entry: /assets\/index-[A-Za-z0-9_-]+\.js/.exec(admin.text)?.[0] ?? null },
  );

  /* SITE-03 下载数据源跟随最新 tag */
  const dlRes = await fetch(`${BASE}/api/site/downloads`);
  const dl = await dlRes.json();
  const tag = String(dl.tag ?? '');
  const targets = ['windows', 'mac-arm64', 'mac-x64'];
  const assetsOk =
    targets.every((key) => {
      const asset = dl.assets?.[key];
      return asset?.name && typeof asset.url === 'string' && asset.url.includes(`/releases/download/${tag}/`);
    }) && !JSON.stringify(dl).includes('.blockmap');
  let githubTag = null;
  const repo = JSON.parse(readFileSync(join(ROOT, 'product.json'), 'utf8')).github?.repo;
  githubTag = await githubLatestTag(repo);
  assert(
    'SITE-03',
    '/api/site/downloads 公开可用，三端资产齐全且 tag 跟随 GitHub 最新 Release',
    dlRes.ok && dl.ok === true && /^v\d+\.\d+\.\d+$/.test(tag) && dl.version === tag.replace(/^v/, '') && assetsOk && (!githubTag || githubTag === tag),
    { tag, version: dl.version, githubTag, assets: Object.fromEntries(targets.map((k) => [k, dl.assets?.[k]?.name ?? null])) },
  );

  /* SITE-04 302 + attachment（点击即保存） */
  const redirects = {};
  for (const target of targets) {
    const res = await fetch(`${BASE}/api/site/download/${target}`, { redirect: 'manual' });
    const location = res.headers.get('location') ?? '';
    let attachment;
    try {
      attachment = await curlFinalHeaders(location);
    } catch (error) {
      attachment = { status: 0, disposition: '', error: error instanceof Error ? error.message : String(error) };
    }
    redirects[target] = {
      status: res.status,
      location: location.slice(0, 120),
      locationHasAsset: location.includes(`/releases/download/${tag}/`),
      attachment,
    };
  }
  const attachmentsOk = targets.every((key) => redirects[key].attachment?.status === 206 || redirects[key].attachment?.status === 200) &&
    targets.every((key) => /attachment/i.test(redirects[key].attachment?.disposition ?? ''));
  assert(
    'SITE-04',
    '三端下载均 302 到对应资产，最终响应 Content-Disposition: attachment（浏览器直接保存）',
    targets.every((key) => redirects[key].status === 302 && redirects[key].locationHasAsset) && attachmentsOk,
    redirects,
  );

  /* SITE-05 白名单不扩大 */
  const unknown = await fetch(`${BASE}/api/site/download/nope`, { redirect: 'manual' });
  const otherSite = await fetch(`${BASE}/api/site/anything-else`);
  const projects = await fetch(`${BASE}/api/projects`);
  assert(
    'SITE-05',
    '未知下载目标 404；公开白名单按完整路径精确匹配（/api/site/* 其余仍 401，/api/projects 仍 401）',
    unknown.status === 404 && otherSite.status === 401 && projects.status === 401,
    { unknown: unknown.status, otherSite: otherSite.status, projects: projects.status },
  );

  /* SITE-06 数据源单元测试 */
  const { createDownloadsService } = await import(pathToFileURL(join(ROOT, 'server', 'site-downloads.mjs')).href);
  const releaseBody = (tagName, extra = []) => ({
    tag_name: tagName,
    name: tagName,
    published_at: '2026-12-21T10:00:00Z',
    html_url: `https://github.com/o/r/releases/tag/${tagName}`,
    assets: [
      { name: `ai-coding-workbench-setup-${tagName.replace(/^v/, '')}-x64.exe`, size: 100, browser_download_url: `https://github.com/o/r/releases/download/${tagName}/win.exe` },
      { name: `ai-coding-workbench-${tagName.replace(/^v/, '')}-arm64.dmg`, size: 200, browser_download_url: `https://github.com/o/r/releases/download/${tagName}/arm.dmg` },
      { name: `ai-coding-workbench-${tagName.replace(/^v/, '')}-x64.dmg`, size: 300, browser_download_url: `https://github.com/o/r/releases/download/${tagName}/x64.dmg` },
      { name: `ai-coding-workbench-setup-${tagName.replace(/^v/, '')}-x64.exe.blockmap`, size: 9, browser_download_url: `https://github.com/o/r/releases/download/${tagName}/win.blockmap` },
      { name: 'source.zip', size: 9, browser_download_url: 'https://github.com/o/r/releases/download/x/source.zip' },
      ...extra,
    ],
  });
  const makeFetch = (script) => {
    const calls = [];
    const impl = async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers ?? {} });
      const step = script[calls.length - 1];
      if (!step) throw new Error(`未预期的第 ${calls.length} 次请求：${url}`);
      return step(String(url), init, calls.length);
    };
    return { impl, calls };
  };

  const filtered = makeFetch([async () => new Response(JSON.stringify(releaseBody('v1.2.3')), { status: 200, headers: { etag: 'W/"1"' } })]);
  const svcFiltered = createDownloadsService({ fetchImpl: filtered.impl, owner: 'o', repo: 'r', ttlMs: 1000, now: () => 0 });
  const only = await svcFiltered.getLatest();
  assert(
    'SITE-06a',
    '资产筛选只认三端安装包（.blockmap 与 zip 被排除）',
    Object.keys(only.assets).length === 3 && !Object.values(only.assets).some((a) => /blockmap|\.zip$/.test(a.name)) && only.version === '1.2.3',
    { assets: Object.fromEntries(Object.entries(only.assets).map(([k, v]) => [k, v.name])) },
  );

  let clock = 0;
  const ttlFetch = makeFetch([
    async () => new Response(JSON.stringify(releaseBody('v1.2.3')), { status: 200, headers: { etag: 'W/"1"' } }),
  ]);
  const svcTtl = createDownloadsService({ fetchImpl: ttlFetch.impl, owner: 'o', repo: 'r', ttlMs: 60000, now: () => clock });
  await svcTtl.getLatest();
  clock = 30000;
  await svcTtl.getLatest();
  assert('SITE-06b', 'TTL 内重复读取不重复请求 GitHub（缓存生效）', ttlFetch.calls.length === 1, { calls: ttlFetch.calls.length });

  clock = 120000;
  const notModified = makeFetch([
    async () => new Response(JSON.stringify(releaseBody('v1.2.3')), { status: 200, headers: { etag: 'W/"1"' } }),
    async (_url, init) => {
      const sent = JSON.stringify(init?.headers ?? {});
      return sent.includes('If-None-Match')
        ? new Response(null, { status: 304 })
        : new Response(JSON.stringify(releaseBody('v9.9.9')), { status: 200, headers: { etag: 'W/"2"' } });
    },
  ]);
  const svc304 = createDownloadsService({ fetchImpl: notModified.impl, owner: 'o', repo: 'r', ttlMs: 60000, now: () => clock });
  clock = 0;
  const first = await svc304.getLatest();
  clock = 120000;
  const second = await svc304.getLatest();
  assert(
    'SITE-06c',
    '过期后带 If-None-Match 条件请求，304 复用缓存（不计限额、不降级版本）',
    notModified.calls.length === 2 && second.tag === first.tag && JSON.stringify(notModified.calls[1].headers).includes('If-None-Match'),
    { calls: notModified.calls.length, tag: second.tag },
  );

  clock = 0;
  const stale = makeFetch([
    async () => new Response(JSON.stringify(releaseBody('v1.2.3')), { status: 200, headers: { etag: 'W/"1"' } }),
    async () => new Response('rate limited', { status: 403 }),
    async () => {
      throw new Error('redirect unreachable');
    },
  ]);
  const svcStale = createDownloadsService({ fetchImpl: stale.impl, owner: 'o', repo: 'r', ttlMs: 60000, now: () => clock });
  const fresh = await svcStale.getLatest();
  clock = 120000;
  const reused = await svcStale.getLatest();
  let noCacheThrew = false;
  try {
    const failing = createDownloadsService({
      fetchImpl: async () => {
        throw new Error('network down');
      },
      owner: 'o',
      repo: 'r',
      ttlMs: 60000,
    });
    await failing.getLatest();
  } catch {
    noCacheThrew = true;
  }
  assert(
    'SITE-06d',
    'GitHub 失败时复用上次成功结果（stale），无缓存才抛错（不编造版本号）',
    reused.tag === fresh.tag && stale.calls.length === 3 && noCacheThrew,
    { tag: reused.tag, calls: stale.calls.length, noCacheThrew },
  );

  const fallback = makeFetch([
    async () => new Response('quota', { status: 403 }),
    async () =>
      new Response(null, {
        status: 301,
        headers: { location: 'https://github.com/o/r/releases/tag/v2.0.0' },
      }),
  ]);
  const svcFallback = createDownloadsService({ fetchImpl: fallback.impl, owner: 'o', repo: 'r', ttlMs: 60000, now: () => clock });
  const viaRedirect = await svcFallback.getLatest();
  assert(
    'SITE-06e',
    'API 限流时用 releases/latest 的 301 解析 tag 兜底（备路径不占限额）',
    viaRedirect.tag === 'v2.0.0' && Object.keys(viaRedirect.assets).length === 3,
    { tag: viaRedirect.tag, assets: Object.keys(viaRedirect.assets) },
  );

  /* SITE-07 客户端形态不受影响 */
  const clientHome = join(tmpdir(), `pd-landing-client-${Date.now()}`);
  mkdirSync(join(clientHome, 'data'), { recursive: true });
  const previousHome = process.env.PD_HOME;
  const previousPublic = process.env.PD_PUBLIC;
  process.env.PD_HOME = clientHome;
  delete process.env.PD_PUBLIC;
  let clientHost = null;
  try {
    const { startLocalHost } = await import(pathToFileURL(join(ROOT, 'server', 'local-server.mjs')).href);
    clientHost = await startLocalHost({ openBrowser: false, reuseExisting: false, silent: true, publicMode: false });
    const key = new URL(clientHost.entryUrl).searchParams.get('key') ?? '';
    const entry = await fetch(`${clientHost.origin}/`, { headers: { 'x-pd-key': key } });
    const html = await entry.text();
    const landingDirect = await fetch(`${clientHost.origin}/landing.html`, { headers: { 'x-pd-key': key } });
    const landingHtml = await landingDirect.text();
    assert(
      'SITE-07',
      '客户端形态 / 仍是工作台 SPA（落地页不泄漏到桌面/一键启动），landing.html 只能被直接访问',
      entry.status === 200 && html.includes('id="root"') && !html.includes('data-site="landing"') && landingDirect.status === 200 && landingHtml.includes('data-site="landing"'),
      { status: entry.status, hasRoot: html.includes('id="root"'), entryUrl: clientHost.entryUrl.replace(/key=[^&]+/, 'key=***') },
    );
  } finally {
    if (clientHost) await clientHost.close().catch(() => {});
    if (previousHome === undefined) delete process.env.PD_HOME;
    else process.env.PD_HOME = previousHome;
    if (previousPublic === undefined) delete process.env.PD_PUBLIC;
    else process.env.PD_PUBLIC = previousPublic;
    try {
      rmSync(clientHome, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
    } catch {
      /* 系统回收 */
    }
  }

  /* SITE-08 / SITE-11 浏览器实测 */
  if (!CHROME) {
    assert('SITE-08', '浏览器实测：版本/大小渲染、下载链接、点击反馈、无控制台异常、390px 无横向滚动', false, { reason: '未找到 Chrome' });
    assert('SITE-11', '中英文切换：默认英文、切中文后刷新保持、?lang=zh 直达', false, { reason: '未找到 Chrome' });
  } else {
    cdp = await startChrome();
    await cdp.goto(`${BASE}/`);
    const snapshot = await cdp.evaluate(`(() => {
      const root = document.documentElement;
      const q = (s) => document.querySelector(s);
      const all = (s) => [...document.querySelectorAll(s)];
      return {
        lang: root.lang,
        dataLang: root.dataset.lang,
        release: root.dataset.release,
        title: document.title,
        h1: q('h1')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
        status: q('[data-dl-status]')?.textContent ?? '',
        versions: all('[data-release-version]').map((el) => el.textContent),
        sizes: all('[data-asset-size]').map((el) => el.textContent),
        names: all('[data-asset-name]').map((el) => el.textContent),
        hrefs: all('a[data-download]').map((el) => el.getAttribute('href')),
        pressed: all('[data-lang-btn]').map((el) => el.getAttribute('aria-pressed')),
        headerLinks: all('header a').map((el) => el.getAttribute('href')),
        year: q('[data-year]')?.textContent ?? '',
      };
    })()`);

    await cdp.shoot('验收-2026-12-21-官网-桌面.png');

    // 点击 Windows 按钮：拦掉默认导航，只验"已开始下载"提示
    const toast = await cdp.evaluate(`(() => {
      const link = document.querySelector('a[data-download="windows"]');
      const guard = (event) => event.preventDefault();
      document.addEventListener('click', guard, { capture: true, once: true });
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      document.removeEventListener('click', guard, true);
      const el = document.querySelector('[data-toast]');
      return { text: el?.textContent ?? '', shown: el?.classList.contains('is-show') ?? false };
    })()`);
    await sleep(200);

    const noOverflow = await cdp.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth');
    const errors = cdp.consoleErrors.filter((line) => !/favicon|net::ERR_ABORTED/i.test(line));
    assert(
      'SITE-08',
      '浏览器实测：版本/大小/文件名由接口渲染、下载链接指向本站接口、点击有"已开始下载"提示、无控制台异常、1440px 无横向滚动',
      snapshot.release === 'ready' &&
        snapshot.versions.every((v) => v === `v${dl.version}`) &&
        snapshot.sizes.length >= 3 &&
        snapshot.sizes.every((s) => /^\d+\.\d MB$/.test(s)) &&
        targets.every((t) => snapshot.names.includes(dl.assets?.[t]?.name)) &&
        snapshot.hrefs.length >= 3 &&
        snapshot.hrefs.every((h) => h?.startsWith('/api/site/download/')) &&
        toast.shown &&
        toast.text.length > 0 &&
        noOverflow &&
        errors.length === 0,
      { release: snapshot.release, versions: [...new Set(snapshot.versions)], sizes: snapshot.sizes, names: snapshot.names, hrefs: snapshot.hrefs, toast, noOverflow, errors },
    );

    /* 中英文：默认英文 → 切中文 → 刷新保持 → 切回英文 → ?lang=zh 直达 */
    const defaultState = {
      lang: snapshot.lang,
      dataLang: snapshot.dataLang,
      title: snapshot.title,
      h1: snapshot.h1,
      pressed: snapshot.pressed,
      status: snapshot.status,
    };
    const zh = await cdp.evaluate(`(() => {
      document.querySelector('[data-lang-btn="zh"]').click();
      const root = document.documentElement;
      return {
        lang: root.lang,
        dataLang: root.dataset.lang,
        title: document.title,
        h1: document.querySelector('h1').innerText.replace(/\\s+/g, ' ').trim(),
        status: document.querySelector('[data-dl-status]').textContent,
        pressed: [...document.querySelectorAll('[data-lang-btn]')].map((el) => el.getAttribute('aria-pressed')),
        stored: localStorage.getItem('pd-landing-lang'),
      };
    })()`);
    await cdp.shoot('验收-2026-12-21-官网-中文.png');
    await cdp.send('Page.reload');
    await cdp.goto(`${BASE}/`);
    const afterReload = await cdp.evaluate('({ lang: document.documentElement.lang, stored: localStorage.getItem("pd-landing-lang") })');
    const backToEn = await cdp.evaluate(`(() => {
      document.querySelector('[data-lang-btn="en"]').click();
      return { lang: document.documentElement.lang, stored: localStorage.getItem('pd-landing-lang') };
    })()`);
    await cdp.goto(`${BASE}/?lang=zh`);
    const viaQuery = await cdp.evaluate('({ lang: document.documentElement.lang, h1: document.querySelector("h1").innerText.replace(/\\s+/g, " ").trim() })');

    await cdp.viewport(390, 844);
    await cdp.goto(`${BASE}/?lang=en`);
    const mobile = await cdp.evaluate(`(() => {
      const de = document.documentElement;
      return {
        scrollW: de.scrollWidth,
        clientW: de.clientWidth,
        headerLinks: [...document.querySelectorAll('header a')].map((el) => el.getAttribute('href')),
      };
    })()`);
    await cdp.shoot('验收-2026-12-21-官网-移动端.png');
    await cdp.viewport(1440, 1100);

    const noAdminInHeader = mobile.headerLinks.every((href) => !/\/admin/.test(href ?? '') && !/^https?:/.test(href ?? ''));
    assert(
      'SITE-11',
      '中英文：默认英文、切中文后刷新保持、切回英文、?lang=zh 直达；顶栏无管理后台入口；390px 无横向滚动',
      defaultState.lang === 'en' &&
        defaultState.dataLang === 'en' &&
        /^AI Creation Workstack/.test(defaultState.title) &&
        /Put your AI work/i.test(defaultState.h1) &&
        defaultState.pressed.join(',') === 'true,false' &&
        zh.lang === 'zh-CN' &&
        zh.dataLang === 'zh' &&
        /AI创作工作栈/.test(zh.title) &&
        /把 AI 创作资源/.test(zh.h1) &&
        zh.pressed.join(',') === 'false,true' &&
        zh.stored === 'zh' &&
        afterReload.lang === 'zh-CN' &&
        afterReload.stored === 'zh' &&
        backToEn.lang === 'en' &&
        backToEn.stored === 'en' &&
        viaQuery.lang === 'zh-CN' &&
        /把 AI 创作资源/.test(viaQuery.h1) &&
        noAdminInHeader &&
        mobile.scrollW <= mobile.clientW &&
        errors.length === 0,
      { defaultState, zh, afterReload, backToEn, viaQuery, noAdminInHeader, mobile, errors },
    );
  }
} catch (error) {
  results.fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    cdp?.stop();
  } catch {
    /* 已退出 */
  }
  await stopHost();
  try {
    rmSync(HOME, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
  } catch {
    /* 系统回收 */
  }
}

results.finishedAt = new Date().toISOString();
results.summary = {
  total: results.assertions.length,
  passed: results.assertions.filter((item) => item.ok).length,
  failed: results.assertions.filter((item) => !item.ok).length,
  fatal: Boolean(results.fatal),
};
mkdirSync(SHOT_DIR, { recursive: true });
writeFileSync(join(SHOT_DIR, '验收结果-2026-12-21-官网落地页.json'), `${JSON.stringify(results, null, 2)}\n`, 'utf8');
console.log('SUMMARY', JSON.stringify(results.summary));
if (results.summary.failed > 0 || results.fatal) process.exitCode = 1;
