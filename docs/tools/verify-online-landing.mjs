/**
 * 线上官网 + 管理后台 —— 部署后核验（纯 HTTP，无浏览器依赖）。
 *
 * 存在的理由：本地 `verify-landing` 只能证明「这份源码的本地形态是对的」，
 * 证明不了线上跑的是不是这一版。线上部署是否生效必须用线上 URL 直接量：
 *   O-01 `/api/health` 的 version 等于本次要发的版本
 *   O-02 `/` 是官网（`data-site="landing"`），体积落在官网区间（不是 SPA）
 *   O-03 `/` 不再出现 GitHub 字样（v0.14.15 起的要求）
 *   O-04 `/` 页脚不再有 `/projects` 与 `/admin` 入口
 *   O-05 `/api/site/downloads` 公开可用，tag 跟随 GitHub 最新 Release
 *   O-06 `/api/site/download/windows` 302 到 `releases/download/<tag>/`
 *   O-07 `/admin` 仍是后台 SPA（`assets/index-*`）
 *
 * 用法：
 *   node docs/tools/verify-online-landing.mjs
 *   node docs/tools/verify-online-landing.mjs --base=https://xxx.app.workbuddy.host --sharecode=XXXX --expect-version=0.14.15
 * 退出码：全部通过 0，否则 1。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, fallback) => {
  const hit = process.argv.slice(2).find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const PRODUCT = JSON.parse(readFileSync(join(ROOT, 'product.json'), 'utf8'));
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const BASE = arg('base', PRODUCT.cloud?.baseUrl ?? '').replace(/\/$/, '');
const SHARECODE = arg('sharecode', PRODUCT.cloud?.shareCode ?? '');
const EXPECT_VERSION = arg('expect-version', PKG.version);
const OUT = join(ROOT, 'docs', '验收', `验收结果-${new Date().toISOString().slice(0, 10)}-线上落地页.json`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = { startedAt: new Date().toISOString(), base: BASE, expectVersion: EXPECT_VERSION, assertions: [], fatal: null };
const assert = (id, name, pass, detail = {}) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};

/** 公开页面统一带 sharecode；接口同样接受该参数 */
const url = (path) => `${BASE}${path}${path.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(SHARECODE)}`;

async function get(path, init = {}) {
  const response = await fetch(url(path), { redirect: 'manual', ...init, signal: AbortSignal.timeout(25000) });
  return response;
}

try {
  if (!BASE || !SHARECODE) throw new Error('缺少 base 或 sharecode（product.json 的 cloud 段）');

  /* O-01 版本 */
  const healthRes = await get('/api/health');
  const health = await healthRes.json().catch(() => null);
  assert('O-01', `线上 /api/health 版本等于本次发布版本 ${EXPECT_VERSION}`,
    healthRes.status === 200 && health?.version === EXPECT_VERSION,
    { status: healthRes.status, version: health?.version, expect: EXPECT_VERSION });

  /* O-02 官网 */
  const landingRes = await get('/');
  const landing = await landingRes.text();
  const landingBytes = Buffer.byteLength(landing, 'utf8');
  assert('O-02', '线上 `/` 是官网落地页（data-site="landing"），不是工作台 SPA',
    landingRes.status === 200 &&
      landing.includes('data-site="landing"') &&
      !landing.includes('id="root"') &&
      landingBytes > 12000 && landingBytes < 26000,
    { status: landingRes.status, bytes: landingBytes, hasLanding: landing.includes('data-site="landing"'), hasSpaRoot: landing.includes('id="root"') });

  /* O-03 无 GitHub 文案 */
  const githubHits = [...landing.matchAll(/.{0,30}GitHub.{0,30}/g)].map((match) => match[0]);
  assert('O-03', '线上页面不再出现 GitHub 字样（实现说明已下线）',
    githubHits.length === 0,
    { hits: githubHits.slice(0, 5), count: githubHits.length });

  /* O-04 页脚无工作台/后台入口 */
  const hasProjectsLink = landing.includes('href="/projects"');
  const hasAdminLink = landing.includes('href="/admin"');
  assert('O-04', '线上页脚不再有 /projects（打开工作台）与 /admin（管理后台）入口',
    hasProjectsLink === false && hasAdminLink === false,
    { hasProjectsLink, hasAdminLink });

  /* O-05 下载信息跟随最新 Release */
  const downloadsRes = await get('/api/site/downloads');
  const downloads = await downloadsRes.json().catch(() => null);
  const ghRes = await fetch(`https://api.github.com/repos/${PRODUCT.github?.owner}/${PRODUCT.github?.repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'promptdesk-verify-online' },
    signal: AbortSignal.timeout(25000),
  }).catch(() => null);
  const ghLatest = ghRes?.ok ? await ghRes.json() : null;
  const assets = downloads?.assets ?? {};
  assert('O-05', '线上 /api/site/downloads 公开可用，tag 跟随 GitHub 最新 Release，三端资产齐全',
    downloadsRes.status === 200 &&
      downloads?.ok === true &&
      (ghLatest === null || downloads.tag === ghLatest.tag_name) &&
      ['windows', 'mac-arm64', 'mac-x64'].every((target) => Boolean(assets[target]?.url)),
    { status: downloadsRes.status, tag: downloads?.tag, ghTag: ghLatest?.tag_name ?? null, targets: Object.keys(assets).sort() });

  /* O-06 下载 302 */
  const redirect = await get('/api/site/download/windows');
  const location = redirect.headers.get('location') ?? '';
  assert('O-06', '线上 /api/site/download/windows 302 到 GitHub Release 资产直链',
    redirect.status === 302 && /\/releases\/download\//.test(location),
    { status: redirect.status, location: location.slice(0, 120) });

  /* O-07 后台仍是 SPA */
  const adminRes = await get('/admin');
  const admin = await adminRes.text();
  assert('O-07', '线上 /admin 仍是后台 SPA（引用 assets/index-*），未被官网接管',
    adminRes.status === 200 && /<script[^>]+assets\/index-/.test(admin) && !admin.includes('data-site="landing"'),
    { status: adminRes.status, hasBundle: /<script[^>]+assets\/index-/.test(admin) });

  if (ghLatest === null) console.log('提示：GitHub API 不可达，O-05 未做 tag 对照（仅校验资产齐全）');
} catch (error) {
  results.fatal = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
  console.error('FATAL', results.fatal);
} finally {
  results.finishedAt = new Date().toISOString();
  results.summary = {
    total: results.assertions.length,
    passed: results.assertions.filter((row) => row.pass).length,
    failed: results.assertions.filter((row) => !row.pass).map((row) => row.id),
  };
  try {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(results, null, 2));
  } catch {
    /* 验收产物写不进去不影响结论 */
  }
  console.log(`\nSUMMARY ${results.summary.passed}/${results.summary.total}  ${OUT}`);
  await sleep(0);
  if (results.summary.failed.length || results.fatal) process.exitCode = 1;
}
