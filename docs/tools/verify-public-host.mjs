/**
 * 线上实例形态（`publicMode`）验收。
 *
 * 验的是「这套代码放到公开域名上能不能真的跑起来」，与客户端形态的区别正是风险点：
 *   · 页面不再需要启动密钥（过去 /admin 无 key 会得到 401 门禁页）；
 *   · `/api/*` 仍然必须有账号会话，不能因为去掉密钥就变成人人可读；
 *   · `/host/*`（桌面原生能力）必须关闭，否则线上会暴露「导出到磁盘 / 退出进程」；
 *   · 首启必须有种子数据，否则总后台登录后只能看到 0 个项目。
 *
 * 用法：node docs/tools/verify-public-host.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.PD_VERIFY_PORT ?? 43011);
const BASE = `http://127.0.0.1:${PORT}`;
const HOME = join(tmpdir(), `pd-public-verify-${Date.now()}`);
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-20-线上实例形态.json');
const PHONE = '16657165727';
/**
 * 种子管理员本身没有密码哈希（凭据属于账号自己，仓库里不留任何人的密码），
 * 所以这里用**部署期配置**注入一次：既验证"账号隔离后仍能进后台"，
 * 也顺带验证 `normalizeAccounts` 的"只补空"规则在生产入口上真的生效。
 */
const PASSWORD = process.env.PD_VERIFY_ADMIN_PASSWORD ?? 'verify-public-9';

const results = { suite: 'public-host', startedAt: new Date().toISOString(), assertions: [], fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}`);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

mkdirSync(join(HOME, 'data'), { recursive: true });
const child = spawn(process.execPath, [join(ROOT, 'server', 'public-server.mjs')], {
  cwd: ROOT,
  env: { ...process.env, PD_HOME: HOME, PORT: String(PORT), PD_NO_BROWSER: '1', PD_ADMIN_PASSWORD: PASSWORD },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const logs = [];
child.stdout.on('data', (chunk) => logs.push(String(chunk)));
child.stderr.on('data', (chunk) => logs.push(String(chunk)));

const stop = async () => {
  try {
    child.kill('SIGTERM');
    await sleep(400);
    child.kill('SIGKILL');
  } catch {
    /* 已退出 */
  }
  try {
    rmSync(HOME, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
  } catch {
    /* 平台安全删除可能拒绝，临时目录由系统回收 */
  }
};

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
  if (!ready) throw new Error(`线上实例未就绪：${logs.join('').slice(-400)}`);

  const health = await (await fetch(`${BASE}/api/health`)).json();
  assert('P-01', '健康检查公开可用且标识为 promptdesk', health.ok === true && health.app === 'promptdesk', health);

  const rootRes = await fetch(`${BASE}/`);
  const rootHtml = await rootRes.text();
  const adminRes = await fetch(`${BASE}/admin`);
  const adminHtml = await adminRes.text();
  const gate = (html) => html.includes('客户端正在运行');
  assert(
    'P-02',
    '页面公开访问：/ 与 /admin 均 200 且不是启动密钥门禁页',
    rootRes.status === 200 && adminRes.status === 200 && !gate(rootHtml) && !gate(adminHtml),
    { root: rootRes.status, admin: adminRes.status, gate: gate(rootHtml) || gate(adminHtml) },
  );

  const hostRes = await fetch(`${BASE}/host/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel: 'client:hello' }),
  });
  assert('P-03', '桌面原生能力通道线上关闭（/host/invoke → 501）', hostRes.status === 501, { status: hostRes.status });

  const unauthorized = await fetch(`${BASE}/api/projects`);
  assert('P-04', '未登录读取项目被拒（去掉启动密钥不等于公开数据）', unauthorized.status === 401, {
    status: unauthorized.status,
  });

  const loginRes = await fetch(`${BASE}/api/auth/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: PHONE, password: PASSWORD }),
  });
  const login = await loginRes.json();
  assert('P-05', '内置管理员手机号 + 密码登录成功且为管理员', loginRes.ok && Boolean(login.token) && login.account?.is_admin === true, {
    status: loginRes.status,
    account: login.account ? { email: login.account.email, phone: login.account.phone, is_admin: login.account.is_admin } : null,
  });

  const projectsRes = await fetch(`${BASE}/api/projects`, { headers: { 'x-pd-account': login.token } });
  const projects = await projectsRes.json();
  assert('P-06', '首启写入种子数据：管理员可见 14 个项目', projectsRes.ok && Array.isArray(projects) && projects.length === 14, {
    status: projectsRes.status,
    count: Array.isArray(projects) ? projects.length : null,
  });

  const dbFile = join(HOME, 'data', 'db.json');
  const dbText = existsSync(dbFile) ? readFileSync(dbFile, 'utf8') : '';
  const obsoleteHits = ['promptdesk-44591', 'LBRZNWR2L6', 'Promptdesk2026'].filter((needle) => dbText.includes(needle));
  assert('P-07', '线上初始数据不含旧应用地址、分享码与测试密码', obsoleteHits.length === 0, { obsoleteHits });

  assert(
    'P-08',
    '页面由宿主自身提供（/ 为官网落地页、/admin 为 SPA 壳，均与 /api/* 同源，不依赖 vite preview）',
    rootHtml.includes('data-site="landing"') && adminHtml.includes('assets/index-') && projectsRes.status === 200,
    { rootIsLanding: rootHtml.includes('data-site="landing"'), adminHasAssets: adminHtml.includes('assets/index-') },
  );
} catch (error) {
  results.fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  await stop();
}

results.finishedAt = new Date().toISOString();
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
