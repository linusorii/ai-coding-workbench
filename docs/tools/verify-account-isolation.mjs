/**
 * 账号隔离验收（服务端真机，隔离 PD_HOME）。
 *
 * 验的是「安装包不能带别人的身份」这条边界：
 *   ACCT-A 全新安装（已初始化的空库）→ 不预建任何账号
 *   ACCT-B 旧版单机库升级（有数据、无 accounts）→ 只建一个无凭据占位管理员，不含具体人身份
 *   ACCT-C 已有账号的库启动 → 邮箱/名字/手机/密码哈希原样保留，不被改写
 *   ACCT-D 全新安装后首个登录者 → 成为唯一账号与管理员，身份是自己的
 *
 * 背景：历史上 `local-api.mjs` 硬编码了平台方的邮箱/手机/密码，`normalizeAccounts()`
 * 不仅会为新安装创建那个身份，还会在每次启动时把数据主人改写成它 ——
 * 表现就是「发给用户的安装包，用户登录后仍显示平台方的名字与邮箱」。
 *
 * 用法：node docs/tools/verify-account-isolation.mjs
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LEGACY = join(ROOT, 'data', 'backups', 'db-2026-12-18.json');
const CURRENT = join(homedir(), '.promptdesk', 'data', 'db.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EMPTY_DB = JSON.stringify({
  accounts: [],
  sessions: [],
  projects: [],
  project_groups: [],
  prompts: [],
  project_notebooks: [],
  prompt_files: [],
  website_groups: [],
  website_collections: [],
  website_links: [],
  seq: {},
});

let portSeq = 42491;
const boot = async (home, dbContent = null, extraEnv = {}) => {
  mkdirSync(join(home, 'data'), { recursive: true });
  if (dbContent !== null) writeFileSync(join(home, 'data', 'db.json'), dbContent);
  const port = portSeq++;
  const child = spawn(process.execPath, ['server/local-api.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PD_HOME: home, PD_API_PORT: String(port), ...extraEnv },
    stdio: 'ignore',
  });
  await sleep(2600);
  const read = () => {
    try {
      return JSON.parse(readFileSync(join(home, 'data', 'db.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  const stop = async () => {
    child.kill('SIGKILL');
    await sleep(400);
  };
  return { port, read, stop };
};

const shape = (accounts) =>
  (accounts ?? []).map((a) => ({
    email: a.email ?? null,
    name: a.name ?? null,
    phone: a.phone ?? null,
    hash: a.password_hash ?? null,
    is_admin: Boolean(a.is_admin),
    builtin: Boolean(a.builtin),
  }));

const results = [];
const check = (id, desc, ok, detail) => {
  results.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${desc} ${detail ? JSON.stringify(detail) : ''}`);
};

/* ---- A + D：全新安装与首个登录者 ---- */
const homeA = mkdtempSync(join(tmpdir(), 'pd-acct-empty-'));
const serverA = await boot(homeA, EMPTY_DB);
check('ACCT-A', '全新安装不预建任何账号', shape(serverA.read()?.accounts).length === 0, {
  count: shape(serverA.read()?.accounts).length,
});

const EMAIL = 'fresh.user@example.com';
const login = await (async () => {
  const codeRes = await fetch(`http://127.0.0.1:${serverA.port}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL }),
  });
  const codeData = await codeRes.json().catch(() => ({}));
  const res = await fetch(`http://127.0.0.1:${serverA.port}/api/auth/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, code: codeData.code }),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.token) return { ok: false, status: res.status };
  const meRes = await fetch(`http://127.0.0.1:${serverA.port}/api/auth/me`, {
    headers: { 'x-pd-account': data.token },
  });
  const me = await meRes.json().catch(() => ({}));
  return { ok: true, account: me.account ?? null };
})();
const accountsAfterLogin = shape(serverA.read()?.accounts);
check(
  'ACCT-D',
  '首个登录者成为唯一账号与管理员，且身份是自己的',
  login.ok &&
    login.account?.email === EMAIL &&
    login.account?.is_admin === true &&
    accountsAfterLogin.length === 1 &&
    accountsAfterLogin[0].email === EMAIL &&
    accountsAfterLogin[0].is_admin === true,
  { login: { ok: login.ok, email: login.account?.email, is_admin: login.account?.is_admin }, accounts: accountsAfterLogin },
);
await serverA.stop();
rmSync(homeA, { recursive: true, force: true });

/* ---- B：旧版单机库升级 ---- */
const homeB = mkdtempSync(join(tmpdir(), 'pd-acct-legacy-'));
mkdirSync(join(homeB, 'data'), { recursive: true });
copyFileSync(LEGACY, join(homeB, 'data', 'db.json'));
const serverB = await boot(homeB);
const accountsB = shape(serverB.read()?.accounts);
const placeholder = accountsB[0] ?? null;
check(
  'ACCT-B',
  '旧库升级只建一个无凭据占位管理员，且不含具体人身份',
  accountsB.length === 1 &&
    placeholder?.email === null &&
    placeholder?.phone === null &&
    placeholder?.hash === null &&
    placeholder?.is_admin === true,
  { count: accountsB.length, account: placeholder },
);
await serverB.stop();
rmSync(homeB, { recursive: true, force: true });

/* ---- C：已有账号的库，身份原样保留 ---- */
if (!existsSync(CURRENT)) {
  console.log('SKIP ACCT-C 找不到当前安装的数据库');
} else {
  const before = shape(JSON.parse(readFileSync(CURRENT, 'utf8')).accounts);
  const homeC = mkdtempSync(join(tmpdir(), 'pd-acct-current-'));
  mkdirSync(join(homeC, 'data'), { recursive: true });
  copyFileSync(CURRENT, join(homeC, 'data', 'db.json'));
  const serverC = await boot(homeC);
  const after = shape(serverC.read()?.accounts);
  const same =
    before.length === after.length &&
    before.every((row) =>
      after.some(
        (next) =>
          next.email === row.email &&
          next.name === row.name &&
          next.phone === row.phone &&
          next.hash === row.hash,
      ),
    );
  check('ACCT-C', '已有账号的邮箱/名字/手机/密码哈希启动后原样保留', same, {
    before: before.map((r) => ({ email: r.email, name: r.name })),
    after: after.map((r) => ({ email: r.email, name: r.name })),
  });
  await serverC.stop();
  rmSync(homeC, { recursive: true, force: true });
}

/* ---- E/F/G：种子管理员的凭据补空（只补空、绝不覆盖、未配置不生效）---- */
const SEED_DB = join(ROOT, 'server', 'seed', 'db.seed.json');
const passwordLogin = async (port, account, password) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account, password }),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: Boolean(data.token) };
};

if (!existsSync(SEED_DB)) {
  console.log('SKIP ACCT-E/F/G 找不到 server/seed/db.seed.json');
} else {
  const seed = JSON.parse(readFileSync(SEED_DB, 'utf8'));
  const seedAdmin = (seed.accounts ?? []).find((a) => a.is_admin) ?? null;
  const seedAccount = seedAdmin?.email ?? '';

  /* G：未配置 PD_ADMIN_PASSWORD → 保持无哈希（默认行为不变） */
  const homeG = mkdtempSync(join(tmpdir(), 'pd-acct-seed-plain-'));
  const serverG = await boot(homeG, readFileSync(SEED_DB, 'utf8'));
  const adminG = shape(serverG.read()?.accounts).find((a) => a.is_admin) ?? null;
  const loginG = await passwordLogin(serverG.port, seedAccount, 'bootstrap-pass-1');
  check(
    'ACCT-G',
    '未配置 PD_ADMIN_PASSWORD 时，种子管理员保持无哈希（默认行为不变）',
    adminG?.hash === null && loginG.status === 401,
    { hash: adminG?.hash ?? null, loginStatus: loginG.status },
  );
  await serverG.stop();
  rmSync(homeG, { recursive: true, force: true });

  /* E：配置 PD_ADMIN_PASSWORD 且哈希为空 → 补写一次，密码登录可用 */
  const BOOTSTRAP = 'bootstrap-pass-1';
  const homeE = mkdtempSync(join(tmpdir(), 'pd-acct-seed-fill-'));
  const serverE = await boot(homeE, readFileSync(SEED_DB, 'utf8'), { PD_ADMIN_PASSWORD: BOOTSTRAP });
  const adminE = shape(serverE.read()?.accounts).find((a) => a.is_admin) ?? null;
  const loginE = await passwordLogin(serverE.port, seedAccount, BOOTSTRAP);
  check(
    'ACCT-E',
    '种子管理员哈希为空且配置了 PD_ADMIN_PASSWORD 时补写一次，密码登录成功',
    Boolean(adminE?.hash) && loginE.status === 200 && loginE.ok,
    { hashFilled: Boolean(adminE?.hash), loginStatus: loginE.status },
  );
  const hashAfterE = adminE?.hash ?? null;
  await serverE.stop();

  /* F：库里已有哈希 → 换一个部署密码重启，哈希不变、原密码仍可用、新密码不生效 */
  const serverF = await boot(homeE, null, { PD_ADMIN_PASSWORD: 'another-pass-2' });
  const adminF = shape(serverF.read()?.accounts).find((a) => a.is_admin) ?? null;
  const loginOld = await passwordLogin(serverF.port, seedAccount, BOOTSTRAP);
  const loginNew = await passwordLogin(serverF.port, seedAccount, 'another-pass-2');
  check(
    'ACCT-F',
    '已有密码哈希不被部署配置覆盖（只补空）：原密码可登录，新部署密码无效',
    adminF?.hash === hashAfterE && loginOld.status === 200 && loginNew.status === 401,
    { hashUnchanged: adminF?.hash === hashAfterE, oldPw: loginOld.status, newPw: loginNew.status },
  );
  await serverF.stop();
  rmSync(homeE, { recursive: true, force: true });
}

console.log(
  'SUMMARY',
  JSON.stringify({
    total: results.length,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).map((r) => r.id),
  }),
);
if (results.some((r) => !r.ok)) process.exitCode = 1;
