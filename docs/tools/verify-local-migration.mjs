/**
 * 本地数据加载 / 身份归属 + 一键启动入口 —— 端到端验收（真实 startLocalHost + HTTP API）。
 *
 * 模拟 v0.14.6 升级后的真实库形态：
 *   · google-local 拥有全部本地私有数据（项目 / 记事本 / 网站链接等）；
 *   · v0.14.6 自动创建的空壳内置管理员 u3（无数据）且旧浏览器会话仍指向 u3；
 * 验证：
 *   A-01/A-02  startLocalHost 返回：browserEntryUrl = /admin?key=（一键启动），entryUrl = /?key=（桌面壳）；复用实例同样指向 /admin
 *   D-01       启动后空壳管理员并入 google-local：u3 会话迁移、空壳删除、手机号/密码/管理员邮箱绑定
 *   D-04       系统占位邮箱 google@local.id 改为 linusorii@gmail.com，名称改为「平台管理员」
 *   D-02       /api/projects 用管理员新登录 token 返回 14 个项目；旧 u3 会话 token 仍有效且映射到 google-local
 *
 * 用法：node docs/tools/verify-local-migration.mjs
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.PD_VERIFY_OUT || join(ROOT, 'docs', '验收', '验收结果-2026-12-20-本地数据迁移.json');
const PORT = Number(process.env.PD_VERIFY_PORT || 42882);
const TMP = mkdtempSync(join(tmpdir(), 'pd-local-migration-'));
const HOME = join(TMP, 'home');
const DATA_DIR = join(HOME, 'data');
const SEED_FILE = existsSync(join(ROOT, 'data', 'backups', 'db-2026-12-18.json'))
  ? join(ROOT, 'data', 'backups', 'db-2026-12-18.json')
  : join(ROOT, 'data', 'db.json');
const ADMIN_PHONE = '16657165727';
const ADMIN_EMAIL = 'linusorii@gmail.com';
const ADMIN_PASSWORD = 'lw123456@';
const LEGACY_TOKEN = 'legacy-u3-session-token-for-migration-check';

const results = { startedAt: new Date().toISOString(), environment: { home: HOME, port: PORT, seed: SEED_FILE }, assertions: [], evidence: {}, fatal: null };
const assert = (id, name, pass, detail) => {
  const row = { id, name, pass: Boolean(pass), detail };
  results.assertions.push(row);
  console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${id}  ${name}  ${JSON.stringify(detail ?? {})}`);
};

let host = null;
try {
  mkdirSync(DATA_DIR, { recursive: true });
  const db = JSON.parse(readFileSync(SEED_FILE, 'utf8'));
  const stamp = new Date().toISOString();
  const account = (id, seq, email, name, provider, extra = {}) => ({
    id,
    seq,
    email,
    login_email: null,
    phone: null,
    name,
    provider,
    status: 'active',
    is_admin: false,
    password_hash: null,
    created_at: stamp,
    updated_at: stamp,
    last_login_at: null,
    ...extra,
  });
  db.seq = { ...(db.seq || {}), accounts: 3 };
  db.accounts = [
    account('google-local', 1, 'google@local.id', 'Google 本机账号', 'google', { is_admin: true, created_at: '2026-12-18T15:02:49.567Z', updated_at: '2026-12-18T15:02:49.567Z' }),
    account('u2', 2, 'owner@example.com', 'owner', 'email'),
    account('u3', 3, ADMIN_EMAIL, '平台管理员', 'email', { phone: ADMIN_PHONE, is_admin: true, builtin: true }),
  ];
  const legacyHash = createHash('sha256').update(LEGACY_TOKEN).digest('hex');
  db.sessions = [
    {
      token_hash: legacyHash,
      account_id: 'u3',
      created_at: stamp,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    },
  ];
  db.profile = { ...(db.profile || {}), owner_id: 'google-local', email: 'google@local.id', display_name: 'Google 本机账号' };
  /* 所有本地私有数据归属 google-local（与真实升级前库一致） */
  for (const key of ['projects', 'project_groups', 'prompts', 'project_notebooks', 'prompt_files', 'website_groups', 'website_collections', 'website_links']) {
    for (const row of db[key] ?? []) {
      if (row && typeof row === 'object') row.owner_id = 'google-local';
    }
  }
  const projectCount = db.projects.length;
  writeFileSync(join(DATA_DIR, 'db.json'), JSON.stringify(db, null, 2), 'utf8');

  /* startLocalHost 在模块加载时读取环境变量：必须先设置再动态 import */
  process.env.PD_HOME = HOME;
  process.env.PORT = String(PORT);
  process.env.PD_NO_BROWSER = '1';
  const { startLocalHost } = await import('../../server/local-server.mjs');
  host = await startLocalHost({ openBrowser: false, reuseExisting: false, silent: true });

  const runtime = JSON.parse(readFileSync(join(HOME, 'runtime.json'), 'utf8'));
  const entryUrl = new URL(host.entryUrl);
  const browserEntryUrl = new URL(host.browserEntryUrl);
  assert(
    'A-01',
    'startLocalHost 浏览器入口 browserEntryUrl=/admin?key=（总后台），桌面入口 entryUrl=/?key=（工作台）',
    entryUrl.pathname === '/' && entryUrl.searchParams.get('key') === runtime.key && browserEntryUrl.pathname === '/admin' &&
      browserEntryUrl.searchParams.get('key') === runtime.key && browserEntryUrl.origin === host.origin,
    { origin: host.origin, entry: entryUrl.pathname, browserEntry: browserEntryUrl.pathname, hasKey: Boolean(browserEntryUrl.searchParams.get('key')) },
  );
  const reuse = await startLocalHost({ openBrowser: false, reuseExisting: true, silent: true });
  const reuseBrowser = new URL(reuse.browserEntryUrl);
  assert(
    'A-02',
    '已有实例复用时（一键启动二次打开）browserEntryUrl 仍指向 /admin?key=',
    reuse.reused === true && reuseBrowser.pathname === '/admin' && reuseBrowser.searchParams.get('key') === runtime.key,
    { reused: reuse.reused, browserEntry: reuseBrowser.pathname, origin: reuse.origin },
  );

  const base = host.origin;
  const key = runtime.key;
  const api = async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-pd-key': key, ...(token ? { 'x-pd-account': token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* empty */
    }
    return { status: res.status, data };
  };

  /* 旧 u3 会话 token 迁移后仍有效，且指向数据主人 google-local */
  const me = await api('/auth/me', { token: LEGACY_TOKEN });
  assert(
    'D-01a',
    '空壳管理员 u3 的历史会话自动迁移到数据主人 google-local（同一 token 仍有效，身份显示为管理员邮箱/手机号）',
    me.status === 200 && me.data?.account?.id === 'google-local' && me.data?.account?.email === ADMIN_EMAIL &&
      me.data?.account?.name === '平台管理员' && me.data?.account?.is_admin === true && me.data?.account?.phone === ADMIN_PHONE,
    { status: me.status, account: me.data?.account ? { id: me.data.account.id, email: me.data.account.email, name: me.data.account.name, phone: me.data.account.phone, is_admin: me.data.account.is_admin } : null },
  );

  const login = await api('/auth/password', { method: 'POST', body: { account: ADMIN_PHONE, password: ADMIN_PASSWORD } });
  const token = login.data?.token;
  const projects = await api('/projects', { token });
  const accounts = await api('/admin/accounts', { token });
  const adminProjects = await api('/admin/projects', { token });
  const loginEmail = await api('/auth/password', { method: 'POST', body: { account: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  results.evidence.migration = {
    login: { status: login.status, id: login.data?.account?.id, email: login.data?.account?.email, name: login.data?.account?.name, is_admin: login.data?.account?.is_admin },
    projects: { status: projects.status, count: Array.isArray(projects.data) ? projects.data.length : null, sample: Array.isArray(projects.data) ? projects.data.slice(0, 3).map((p) => p.name) : null },
    accounts: Array.isArray(accounts.data) ? accounts.data.map((a) => ({ id: a.owner_id, email: a.email, display: a.display_name, projects: a.project_count, role: a.account_type })) : accounts.data,
    adminProjects: { status: adminProjects.status, count: Array.isArray(adminProjects.data) ? adminProjects.data.length : null },
    emailLogin: { status: loginEmail.status, is_admin: loginEmail.data?.account?.is_admin },
  };
  assert(
    'D-02',
    `管理员手机号+密码登录后可读取本地全部 ${projectCount} 个项目（不再 0 项目），且可访问总后台项目接口`,
    login.status === 200 && projects.status === 200 && Array.isArray(projects.data) && projects.data.length === projectCount &&
      adminProjects.status === 200 && Array.isArray(adminProjects.data) && adminProjects.data.length === projectCount &&
      loginEmail.status === 200 && loginEmail.data?.account?.is_admin === true,
    results.evidence.migration,
  );
  const expectedRoles = accounts.data?.length === 2 && accounts.data.some((a) => a.owner_id === 'google-local' && a.account_type === 'platform' && a.project_count === projectCount && a.email === ADMIN_EMAIL) &&
    accounts.data.some((a) => a.owner_id === 'u2' && a.account_type === 'tenant');
  assert(
    'D-01b',
    '账号表合并为 2 个（google-local 平台管理员拥有 14 项目 + u2 普通账号）；空壳 u3 已删除',
    expectedRoles,
    results.evidence.migration.accounts,
  );

  const dbAfter = JSON.parse(readFileSync(join(DATA_DIR, 'db.json'), 'utf8'));
  const merged = dbAfter.accounts.find((item) => item.id === 'google-local');
  const sessionOwners = dbAfter.sessions.reduce((map, item) => ((map[item.account_id] = (map[item.account_id] || 0) + 1), map), {});
  results.evidence.mergedAccount = merged
    ? { id: merged.id, email: merged.email, phone: merged.phone, name: merged.name, builtin: merged.builtin, is_admin: merged.is_admin, provider: merged.provider, hashPrefix: String(merged.password_hash || '').slice(0, 12) }
    : null;
  assert(
    'D-04',
    '落盘结果：google-local 为内置管理员（邮箱 linusorii@gmail.com、手机号、平台管理员名称、scrypt 密码哈希）；无 u3 账号与 u3 会话',
    merged && merged.email === ADMIN_EMAIL && merged.phone === ADMIN_PHONE && merged.name === '平台管理员' && merged.builtin === true &&
      merged.is_admin === true && String(merged.password_hash).startsWith('scrypt$') &&
      !dbAfter.accounts.some((item) => item.id === 'u3') && !sessionOwners.u3,
    { ...results.evidence.mergedAccount, accountIds: dbAfter.accounts.map((item) => item.id), sessionOwners },
  );
} catch (error) {
  results.fatal = error instanceof Error ? error.stack || error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    await host?.close?.();
  } catch {
    /* ignore */
  }
  try {
    rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  const failed = results.assertions.filter((item) => !item.pass);
  results.summary = {
    total: results.assertions.length,
    passed: results.assertions.length - failed.length,
    failed: failed.map((item) => `${item.id} ${item.name}`),
    fatal: results.fatal,
  };
  writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');
  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(results.summary, null, 2));
  if (results.fatal || failed.length > 0) process.exitCode = 1;
}
