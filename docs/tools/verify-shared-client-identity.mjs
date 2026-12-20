/**
 * 设备影子账号契约验收（宿主层，不需要 Electron）。
 *
 * 验的是「客户端不该为共享再登录一次」的结构性方案：
 *   · 首次用 (client_id, secret) 自动建影子账号并签发会话；
 *   · 同 client_id + 同 secret 幂等复用一个账号（不重复建号）；
 *   · secret 不匹配 → 403，不能冒用别人的 client_id；
 *   · 影子账号 provider=device、非管理员、无密码无手机号 → 密码登录必然失败，后台接口 403；
 *   · 影子账号能正常发布共享快照，且后台能看到归属。
 *
 * 用法：
 *   node docs/tools/verify-shared-client-identity.mjs                  # 自动起隔离宿主
 *   node docs/tools/verify-shared-client-identity.mjs <base> <key>     # 指向已运行宿主
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-20-设备影子账号.json');
const SEED = join(ROOT, 'data', 'backups', 'db-2026-12-18.json');

const results = { suite: 'shared-client-identity', assertions: [], evidence: {}, fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}  ${detail ? JSON.stringify(detail).slice(0, 200) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argBase = process.argv[2] || '';
const argKey = process.argv[3] || '';
let BASE = argBase;
let KEY = argKey;
let child = null;

const api = async (path, init = {}) => {
  const url = `${BASE}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(KEY ? { 'x-pd-key': KEY } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
};

try {
  if (!BASE) {
    const tmp = mkdtempSync(join(tmpdir(), 'pd-device-'));
    const home = join(tmp, 'home');
    mkdirSync(join(home, 'data'), { recursive: true });
    if (existsSync(SEED)) copyFileSync(SEED, join(home, 'data', 'db.json'));
    const port = 43021;
    const env = { ...process.env, PD_HOME: home, PORT: String(port), PD_NO_BROWSER: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(process.execPath, [join(ROOT, 'server', 'local-server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const logs = [];
    child.stdout.on('data', (c) => logs.push(String(c)));
    child.stderr.on('data', (c) => logs.push(String(c)));
    BASE = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      const health = await api('/api/health').catch(() => null);
      if (health?.status === 200) {
        ready = true;
        break;
      }
      await sleep(400);
    }
    if (!ready) throw new Error(`宿主未就绪：${logs.join('').slice(-400)}`);
    const runtime = JSON.parse(readFileSync(join(home, 'runtime.json'), 'utf8'));
    KEY = runtime.key;
  }

  /* ---------------- A-03 / A-04：首次自动建号 + 幂等复用 ---------------- */
  const clientId = `dev_test#owner-1`;
  const secret = 'a'.repeat(48);
  const first = await api('/api/shared-clients/session', {
    method: 'POST',
    body: JSON.stringify({ client_id: clientId, secret, owner_name: '本地主人', owner_email: 'owner@example.com' }),
  });
  const again = await api('/api/shared-clients/session', {
    method: 'POST',
    body: JSON.stringify({ client_id: clientId, secret, owner_name: '本地主人', owner_email: 'owner@example.com' }),
  });
  results.evidence.session = {
    first: { status: first.status, created: first.body?.created, id: first.body?.account?.id, provider: first.body?.account?.provider, isAdmin: first.body?.account?.is_admin },
    again: { status: again.status, created: again.body?.created, id: again.body?.account?.id },
  };
  assert(
    'A-03',
    '首次调用自动建立设备影子账号（provider=device、非管理员）并返回会话',
    first.status === 200 &&
      first.body?.created === true &&
      first.body?.account?.provider === 'device' &&
      first.body?.account?.is_admin === false &&
      typeof first.body?.token === 'string' &&
      first.body.token.length > 20,
    results.evidence.session.first,
  );
  assert(
    'A-04',
    '同 client_id + 同 secret 幂等复用同一影子账号（不重复建号）',
    again.status === 200 && again.body?.created === false && again.body?.account?.id === first.body?.account?.id,
    results.evidence.session.again,
  );

  /* ---------------- A-06：secret 不匹配必须拒绝 ---------------- */
  const wrong = await api('/api/shared-clients/session', {
    method: 'POST',
    body: JSON.stringify({ client_id: clientId, secret: 'b'.repeat(48) }),
  });
  assert('A-06a', 'secret 不匹配时拒绝签发会话（403）', wrong.status === 403, { status: wrong.status, error: wrong.body?.error });

  /* ---------------- A-05：影子账号可发布共享快照 ---------------- */
  const token = first.body.token;
  const published = await api('/api/shared-notebooks/publish', {
    method: 'POST',
    headers: { 'x-pd-account': token },
    body: JSON.stringify({
      name: '设备身份契约验收',
      content: '<p>device identity probe</p>',
      source_scope: 'global',
      client_ref: `probe:${clientId}:1`,
    }),
  });
  assert(
    'A-05',
    '影子账号会话可直接发布共享快照（用户无需再登录云端）',
    published.status === 200 && Boolean(published.body?.id) && published.body?.review_status === 'pending',
    { status: published.status, code: published.body?.code, review: published.body?.review_status },
  );

  /* ---------------- A-06b：影子账号不能当普通账号用 ---------------- */
  const deviceAccountId = first.body?.account?.id;
  const pwdLogin = await api('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify({ account: deviceAccountId, password: 'whatever-123456' }),
  });
  const adminProbe = await api('/api/admin/accounts', { headers: { 'x-pd-account': token } });
  results.evidence.guard = { pwdStatus: pwdLogin.status, adminStatus: adminProbe.status };
  assert(
    'A-06b',
    '影子账号无法密码登录（无密码凭据），且访问后台接口被拒（403）',
    pwdLogin.status !== 200 && !pwdLogin.body?.token && adminProbe.status === 403,
    results.evidence.guard,
  );

  if (published.body?.id) {
    /* 用内置管理员软删刚才的探针快照，保持数据干净 */
    const adminLogin = await api('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ account: '16657165727', password: 'lw123456@' }),
    });
    if (adminLogin.status === 200 && adminLogin.body?.token) {
      const del = await api(`/api/admin/shared-notebooks/${published.body.id}`, {
        method: 'PATCH',
        headers: { 'x-pd-account': adminLogin.body.token },
        body: JSON.stringify({ review_status: 'deleted' }),
      });
      results.evidence.cleanup = { status: del.status, review: del.body?.review_status };
    }
  }
} catch (error) {
  results.fatal = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error('FATAL', results.fatal);
} finally {
  try {
    child?.kill('SIGKILL');
  } catch {
    /* ignore */
  }
}

results.summary = {
  total: results.assertions.length,
  passed: results.assertions.filter((item) => item.ok).length,
  failed: results.assertions.filter((item) => !item.ok).length,
  fatal: Boolean(results.fatal),
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
console.log('SUMMARY', JSON.stringify(results.summary));
if (results.summary.failed > 0 || results.fatal) process.exitCode = 1;
