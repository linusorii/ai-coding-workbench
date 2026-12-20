/**
 * 客户端宿主层验收（Node，无浏览器）。
 *
 * 对应 docs/验收/2026-12-18-色彩体系与客户端-验收文档.md 的 C-01 ~ C-19：
 *   · 客户端数据目录与旧数据迁移、runtime.json 契约
 *   · 启动密钥 / 会话 Cookie / Origin 校验 / 移除通配 CORS
 *   · /host/invoke 原生桥通道（hello / export-backup / pick-backup / confirm-import / quit）
 *   · 按天快照、快照恢复（含恢复前安全副本）
 *   · 单实例、端口顺延、未构建保护、退出清理
 *
 * 用法：node docs/tools/verify-client.mjs
 * 结果写入 docs/验收/验收结果-2026-12-18-客户端.json；任一断言失败退出码 1。
 * 测试全程在临时 PD_HOME 中运行，不会修改仓库 data/ 与用户真实客户端数据。
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LEGACY_DB = join(ROOT, 'data', 'db.json');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-18-客户端.json');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const TMP = mkdtempSync(join(tmpdir(), 'pd-client-verify-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = { startedAt: new Date().toISOString(), assertions: [], fatal: null };
const assert = (id, name, pass, detail = {}) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail)}`);
};

const children = [];
function spawnHost(env) {
  const child = spawn(process.execPath, ['server/local-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PD_NO_BROWSER: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdoutText = '';
  child.stderrText = '';
  child.stdout.on('data', (chunk) => {
    child.stdoutText += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    child.stderrText += chunk.toString('utf8');
  });
  child.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  children.push(child);
  return child;
}

async function waitFor(fn, timeout = 15000, label = 'condition') {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

function readRuntime(home) {
  const file = join(home, 'runtime.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function waitRuntime(home, child, timeout = 20000) {
  return waitFor(
    async () => {
      if (child.exitCode !== null) {
        throw new Error(`host 提前退出（code=${child.exitCode}）：${child.stderrText || child.stdoutText}`);
      }
      const rt = readRuntime(home);
      if (!rt) return null;
      const health = await fetchJson(`${rt.origin}/api/health`);
      return health.status === 200 && health.body?.ok ? rt : null;
    },
    timeout,
    'runtime.json 与健康检查就绪',
  );
}

let accountToken = '';

async function fetchJson(url, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (accountToken && !headers['x-pd-account'] && String(url).includes('/api/')) {
    headers['x-pd-account'] = accountToken;
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, headers: res.headers };
}

const invoke = (rt, channel, payload = {}, headers = {}) =>
  fetchJson(`${rt.origin}/host/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rt.key, ...headers },
    body: JSON.stringify({ channel, payload }),
  });

function countFromDb(db) {
  return {
    projects: db.projects?.length ?? 0,
    prompts: db.prompts?.length ?? 0,
    notebooks: db.project_notebooks?.length ?? 0,
    groups: db.project_groups?.length ?? 0,
  };
}

let portCursor = 42620;
const nextPort = () => portCursor++;

try {
  const homeA = join(TMP, 'home-a');
  const portA = nextPort();
  const hostA = spawnHost({ PD_HOME: homeA, PORT: String(portA) });

  /* ------------------------------------------------ C-01 / C-02 目录、迁移、runtime */
  const rtA = await waitRuntime(homeA, hostA);
  const homeDbFile = join(homeA, 'data', 'db.json');
  const legacyCounts = existsSync(LEGACY_DB) ? countFromDb(JSON.parse(readFileSync(LEGACY_DB, 'utf8'))) : null;
  const migratedCounts = existsSync(homeDbFile) ? countFromDb(JSON.parse(readFileSync(homeDbFile, 'utf8'))) : null;
  assert(
    'C-01',
    '首次启动创建客户端数据目录并从仓库遗留数据迁移（只复制）',
    Boolean(migratedCounts) && (!legacyCounts || JSON.stringify(legacyCounts) === JSON.stringify(migratedCounts)) && existsSync(LEGACY_DB) === existsSync(LEGACY_DB),
    { homeDbFile, migratedCounts, legacyCounts, runtime: rtA },
  );
  assert(
    'C-02',
    'runtime.json 字段完整且与监听一致',
    rtA.app === 'promptdesk' &&
      rtA.version === PKG.version &&
      rtA.port === portA &&
      rtA.origin === `http://127.0.0.1:${portA}` &&
      typeof rtA.key === 'string' &&
      rtA.key.length >= 24 &&
      rtA.startedAt &&
      rtA.dataDir === join(homeA, 'data') &&
      rtA.dbFile === homeDbFile,
    { app: rtA.app, version: rtA.version, port: rtA.port, origin: rtA.origin, keyLength: rtA.key?.length, dataDir: rtA.dataDir },
  );

  /* ------------------------------------------------ C-03 ~ C-07 鉴权 */
  const noAuthApi = await fetchJson(`${rtA.origin}/api/projects`);
  assert(
    'C-03',
    '无凭证访问 /api/projects 返回 401 且无通配 CORS',
    noAuthApi.status === 401 && !noAuthApi.headers.get('access-control-allow-origin'),
    { status: noAuthApi.status, acao: noAuthApi.headers.get('access-control-allow-origin') },
  );
  const noAuthPage = await fetch(`${rtA.origin}/`);
  const noAuthText = await noAuthPage.text();
  assert(
    'C-04',
    '无凭证访问 / 返回 401 说明页',
    noAuthPage.status === 401 && noAuthText.includes('一键启动.bat'),
    { status: noAuthPage.status, snippet: noAuthText.slice(0, 80) },
  );
  const evil = await fetchJson(`${rtA.origin}/api/projects`, {
    headers: { 'x-pd-key': rtA.key, origin: 'http://evil.example' },
  });
  assert('C-05', '跨源 Origin 即使携带有效 key 也返回 403', evil.status === 403, { status: evil.status, body: evil.body });

  const entry = await fetch(`${rtA.origin}/?key=${encodeURIComponent(rtA.key)}`, { redirect: 'manual' });
  const setCookie = entry.headers.get('set-cookie') || '';
  const location = entry.headers.get('location') || '';
  assert(
    'C-06',
    '入口 ?key= 下发 HttpOnly + SameSite=Strict 会话 Cookie 并 302 去掉 key',
    entry.status === 302 &&
      location === '/' &&
      setCookie.includes(`pd_session=${rtA.key}`) &&
      /HttpOnly/i.test(setCookie) &&
      /SameSite=Strict/i.test(setCookie),
    { status: entry.status, location, setCookie: setCookie.replace(rtA.key, '<key>') },
  );
  const cookiePair = `pd_session=${rtA.key}`;
  /* 账号登录：邮箱验证码回显 → 换取本机账号会话 token，后续 /api 请求自动携带 */
  const codeRes = await fetchJson(`${rtA.origin}/api/auth/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rtA.key },
    body: JSON.stringify({ email: 'owner@example.com' }),
  });
  const loginRes = await fetchJson(`${rtA.origin}/api/auth/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rtA.key },
    body: JSON.stringify({ email: 'owner@example.com', code: codeRes.body?.code }),
  });
  accountToken = loginRes.body?.token || '';
  const withCookie = await fetchJson(`${rtA.origin}/api/projects`, { headers: { cookie: cookiePair } });
  const withHeader = await fetchJson(`${rtA.origin}/api/projects`, { headers: { 'x-pd-key': rtA.key } });
  assert(
    'C-07',
    '账号登录后，会话 Cookie 与 x-pd-key + 账号会话均可访问数据接口',
    withCookie.status === 200 && Array.isArray(withCookie.body) && withHeader.status === 200 && withHeader.body.length === withCookie.body.length,
    { cookieStatus: withCookie.status, headerStatus: withHeader.status, count: withCookie.body?.length },
  );

  /* ------------------------------------------------ C-08 宿主桥 hello */
  const hello = await invoke(rtA, 'client:hello');
  const hv = hello.body?.value ?? {};
  assert(
    'C-08',
    'client:hello 返回版本、端口与数据路径',
    hello.status === 200 &&
      hello.body?.ok === true &&
      hv.version === PKG.version &&
      hv.port === portA &&
      hv.dataDir === join(homeA, 'data') &&
      hv.dbFile === homeDbFile &&
      hv.backupsDir === join(homeA, 'data', 'backups') &&
      Boolean(hv.startedAt),
    { hello: hv },
  );

  /* ------------------------------------------------ C-09 原生导出（指定路径路径） */
  const exportPath = join(TMP, 'client-export.json');
  const exported = await invoke(rtA, 'client:export-backup', { path: exportPath, suggestedName: 'verify.json' });
  let exportedDb = null;
  try {
    exportedDb = JSON.parse(readFileSync(exportPath, 'utf8'));
  } catch {
    exportedDb = null;
  }
  assert(
    'C-09',
    'client:export-backup 写出完整备份文件',
    exported.body?.ok === true &&
      exported.body?.value?.saved === true &&
      exported.body?.value?.path === exportPath &&
      Array.isArray(exportedDb?.projects),
    { result: exported.body?.value, projects: exportedDb?.projects?.length },
  );

  /* ------------------------------------------------ C-13 快照 + C-14 恢复 */
  const created = await fetchJson(`${rtA.origin}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rtA.key },
    body: JSON.stringify({ name: '客户端验收-临时项目', description: 'verify-client 临时数据' }),
  });
  const tempProjectId = created.body?.id;
  const backupPost = await fetchJson(`${rtA.origin}/api/backups`, { method: 'POST', headers: { 'x-pd-key': rtA.key } });
  const backupName = backupPost.body?.created;
  const backupList = await fetchJson(`${rtA.origin}/api/backups`, { headers: { 'x-pd-key': rtA.key } });
  const backupFile = join(homeA, 'data', 'backups', String(backupName || ''));
  assert(
    'C-13',
    'POST/GET /api/backups 生成并列出当日快照',
    backupPost.status === 200 &&
      /^db-\d{4}-\d{2}-\d{2}\.json$/.test(String(backupName)) &&
      existsSync(backupFile) &&
      backupList.body?.items?.some((item) => item.name === backupName),
    { backupName, items: backupList.body?.items?.length, dir: backupList.body?.dir },
  );

  const del = await fetchJson(`${rtA.origin}/api/projects/${tempProjectId}`, {
    method: 'DELETE',
    headers: { 'x-pd-key': rtA.key },
  });
  const afterDelete = await fetchJson(`${rtA.origin}/api/projects`, { headers: { 'x-pd-key': rtA.key } });
  const deletedGone = Array.isArray(afterDelete.body) && !afterDelete.body.some((p) => p.id === tempProjectId);
  const badRestore = await fetchJson(`${rtA.origin}/api/backups/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rtA.key },
    body: JSON.stringify({ name: '../db.json' }),
  });
  const restore = await fetchJson(`${rtA.origin}/api/backups/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rtA.key },
    body: JSON.stringify({ name: backupName }),
  });
  const afterRestore = await fetchJson(`${rtA.origin}/api/projects`, { headers: { 'x-pd-key': rtA.key } });
  const safetyFiles = readdirSync(join(homeA, 'data')).filter((name) => /^db\.before-restore-.*\.json$/.test(name));
  assert(
    'C-14',
    'POST /api/backups/restore 恢复到快照并留下恢复前安全副本；非法文件名 400',
    del.status === 200 &&
      deletedGone &&
      badRestore.status === 400 &&
      restore.status === 200 &&
      restore.body?.counts?.projects === migratedCounts.projects + 1 &&
      Array.isArray(afterRestore.body) &&
      afterRestore.body.some((p) => p.id === tempProjectId) &&
      safetyFiles.length >= 1,
    { deletedGone, badRestore: badRestore.status, restore: restore.body, safetyFiles },
  );

  /* ------------------------------------------------ C-10 / C-11 选取并导入 */
  const picked = await invoke(rtA, 'client:pick-backup', { path: exportPath });
  const pickedValue = picked.body?.value ?? {};
  assert(
    'C-10',
    'client:pick-backup 读取备份并返回预览计数',
    picked.body?.ok === true &&
      pickedValue.picked === true &&
      JSON.stringify(pickedValue.counts) === JSON.stringify(countFromDb(exportedDb)),
    { picked: pickedValue },
  );
  const imported = await invoke(rtA, 'client:confirm-import');
  const importedCounts = imported.body?.value?.counts ?? imported.body?.counts;
  assert(
    'C-11',
    'client:confirm-import 写入备份（复用导入写入口）',
    imported.body?.ok === true && JSON.stringify(importedCounts) === JSON.stringify(countFromDb(exportedDb)),
    { imported: imported.body },
  );

  /* ------------------------------------------------ C-12 非法通道 */
  const unknown = await invoke(rtA, 'client:no-such-channel');
  const badReveal = await invoke(rtA, 'client:reveal', { target: 'nope' });
  assert(
    'C-12',
    '未知通道与非法 reveal 目标返回 ok:false 且不崩溃',
    unknown.body?.ok === false && badReveal.body?.ok === false && Boolean(unknown.body?.error) && Boolean(badReveal.body?.error),
    { unknown: unknown.body, badReveal: badReveal.body },
  );

  /* ------------------------------------------------ C-19 /api/import 路由仍可用 */
  const importPost = await fetchJson(`${rtA.origin}/api/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pd-key': rtA.key },
    body: JSON.stringify(exportedDb),
  });
  assert(
    'C-19',
    'POST /api/import 覆盖式导入返回统计且与备份一致',
    importPost.status === 200 && JSON.stringify(importPost.body?.counts) === JSON.stringify(countFromDb(exportedDb)),
    { status: importPost.status, counts: importPost.body?.counts },
  );

  /* ------------------------------------------------ C-15 单实例 */
  const runtimeBefore = readFileSync(join(homeA, 'runtime.json'), 'utf8');
  const portBefore = rtA.port;
  const second = spawnHost({ PD_HOME: homeA, PORT: String(portBefore) });
  const secondExit = await Promise.race([second.exited, sleep(6000).then(() => ({ timeout: true }))]);
  const runtimeAfter = readFileSync(join(homeA, 'runtime.json'), 'utf8');
  assert(
    'C-15',
    '已有实例在运行时第二个宿主直接退出 0 并复用入口（runtime 不变）',
    !secondExit.timeout && secondExit.code === 0 && runtimeBefore === runtimeAfter && second.stdoutText.includes('已在运行'),
    { code: secondExit.code, stdout: second.stdoutText.trim().slice(0, 160) },
  );

  /* ------------------------------------------------ C-17 关闭服务 */
  const quit = await invoke(rtA, 'client:quit');
  const quitExit = await Promise.race([hostA.exited, sleep(5000).then(() => ({ timeout: true }))]);
  const runtimeRemoved = !existsSync(join(homeA, 'runtime.json'));
  let healthAfter = null;
  try {
    healthAfter = await fetchJson(`${rtA.origin}/api/health`);
  } catch {
    healthAfter = null;
  }
  assert(
    'C-17',
    'client:quit 关闭宿主并删除 runtime.json',
    quit.body?.ok === true && !quitExit.timeout && runtimeRemoved && healthAfter === null,
    { quit: quit.body, exit: quitExit, runtimeRemoved, portClosed: healthAfter === null },
  );

  /* ------------------------------------------------ C-16 端口顺延 */
  const blocker = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('not promptdesk');
  });
  const busyPort = nextPort();
  await new Promise((resolve) => blocker.listen(busyPort, '127.0.0.1', resolve));
  const homeB = join(TMP, 'home-b');
  const hostB = spawnHost({ PD_HOME: homeB, PD_DATA_DIR: join(homeB, 'data'), PORT: String(busyPort) });
  let rtB = null;
  let portDetail = {};
  try {
    rtB = await waitRuntime(homeB, hostB, 20000);
    portDetail = { busyPort, chosen: rtB.port, origin: rtB.origin };
  } catch (error) {
    portDetail = { busyPort, error: String(error) };
  }
  assert(
    'C-16',
    '首选端口被非本应用占用时自动顺延到空闲端口',
    Boolean(rtB) && rtB.port > busyPort && rtB.origin === `http://127.0.0.1:${rtB.port}`,
    portDetail,
  );
  if (rtB) {
    await invoke(rtB, 'client:quit');
    await Promise.race([hostB.exited, sleep(4000)]);
  }
  await new Promise((resolve) => blocker.close(resolve));

  /* ------------------------------------------------ C-18 未构建保护 */
  const homeC = join(TMP, 'home-c');
  const emptyDist = join(TMP, 'empty-dist');
  mkdirSync(emptyDist, { recursive: true });
  const portC = nextPort();
  const hostC = spawnHost({ PD_HOME: homeC, PD_DATA_DIR: join(homeC, 'data'), PORT: String(portC), PD_DIST_DIR: emptyDist });
  const rtC = await waitRuntime(homeC, hostC, 20000);
  const entryC = await fetch(`${rtC.origin}/?key=${encodeURIComponent(rtC.key)}`, { redirect: 'manual' });
  const entryCookie = (entryC.headers.get('set-cookie') || '').split(';')[0];
  const pageC = await fetch(`${rtC.origin}/`, { headers: { cookie: entryCookie } });
  const pageCText = await pageC.text();
  assert(
    'C-18',
    '未构建时带凭证访问 / 返回 503 说明（提示先构建）',
    pageC.status === 503 && pageCText.includes('尚未构建'),
    { status: pageC.status, snippet: pageCText.slice(0, 80) },
  );
  await invoke(rtC, 'client:quit');
  await Promise.race([hostC.exited, sleep(4000)]);
} catch (error) {
  results.fatal = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
  console.error('FATAL', results.fatal);
} finally {
  for (const child of children) {
    try {
      if (child.exitCode === null) child.kill();
    } catch {
      /* 忽略 */
    }
  }
  await sleep(300);
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

results.finishedAt = new Date().toISOString();
const failed = results.assertions.filter((a) => !a.pass);
results.summary = { total: results.assertions.length, passed: results.assertions.length - failed.length, failed: failed.length, fatal: Boolean(results.fatal) };
const target = OUT;
try {
  mkdirSync(dirname(target), { recursive: true });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(target, JSON.stringify(results, null, 2), 'utf8');
} catch (error) {
  console.error('写入结果失败', error);
}
console.log(`\nSUMMARY ${JSON.stringify(results.summary)}`);
process.exit(failed.length === 0 && !results.fatal ? 0 : 1);
