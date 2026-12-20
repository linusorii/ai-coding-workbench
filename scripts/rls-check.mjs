/**
 * 云端 RLS（行级安全）越权验证。
 *
 * 为什么用浏览器跑：云端 REST 的鉴权由 SDK 内部完成（apikey + 会话令牌 + 固定头），
 * 在 Node 里手搓会得到 `401 invalid_client`。这里的做法是打开 Vite 开发服务器，
 * 在页面上下文里 `import('/src/cloud/config.ts')` 拿到**同一个** cloud 客户端，
 * 再用它做断言 —— 走的就是线上真实链路。
 *
 * 用法：
 *   1) 另开一个终端跑 `npm run dev`（vite 42433 + 本地数据服务 42435）
 *   2) 提供测试凭据（不再内置任何默认值：账号、密码、他人 uid 全部由环境变量传入）
 *        RLS_A_EMAIL=... RLS_A_PASSWORD=... RLS_OTHER_UID=... node scripts/rls-check.mjs
 *   3) 可选：提供第二个租户凭据跑"双身份隔离"用例
 *        RLS_B_EMAIL=... RLS_B_PASSWORD=... node scripts/rls-check.mjs
 *
 * 断言原则：**只验证"不该成功的操作必须失败"，不做任何会留下数据的写入**
 * （被拒绝的写入不会落库；允许成功的用例一律只读）。
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT ?? 9691);
const BASE = process.env.RLS_BASE ?? 'http://127.0.0.1:42433';
const EMAIL_A = process.env.RLS_A_EMAIL ?? '';
const PASSWORD_A = process.env.RLS_A_PASSWORD ?? '';
const EMAIL_B = process.env.RLS_B_EMAIL ?? '';
const PASSWORD_B = process.env.RLS_B_PASSWORD ?? '';
/** 用于"越权写"用例：把它当作"别人的 uid"（由调用方传入，不写死任何租户 id） */
const OTHER_UID = process.env.RLS_OTHER_UID ?? '';

if (!EMAIL_A || !PASSWORD_A || !OTHER_UID) {
  console.error(
    '缺少测试凭据：需要 RLS_A_EMAIL / RLS_A_PASSWORD / RLS_OTHER_UID；' +
      '仓库不再内置任何测试账号或租户 id（旧应用凭据已全部移除）。',
  );
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--hide-scrollbars', '--disable-dev-shm-usage', '--window-size=1280,900',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/rls-${Date.now()}`,
  'about:blank',
], { stdio: 'ignore' });
process.on('exit', () => { try { chrome.kill('SIGKILL'); } catch {} });

for (let i = 0; i < 60; i += 1) {
  try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch { /* 等待就绪 */ }
  await sleep(300);
}

const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const ws = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
const pending = new Map();
let seq = 0;
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id === undefined) return;
  const slot = pending.get(msg.id);
  if (!slot) return;
  pending.delete(msg.id);
  msg.error ? slot.reject(new Error(JSON.stringify(msg.error))) : slot.resolve(msg.result);
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', () => reject(new Error('CDP 连接失败')), { once: true });
});

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});

const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error('EVAL: ' + String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text).slice(0, 200));
  }
  return r.result.value;
};

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: BASE });
await sleep(2500);

/** 在页面里执行一组断言；返回 [{ name, ok, detail }] */
const runAssertions = (email, password, label) => evaluate(`(async () => {
  const { cloud } = await import('/src/cloud/config.ts');
  const results = [];
  const push = (name, ok, detail, applicable = true) =>
    results.push({ name, ok, detail: String(detail ?? '').slice(0, 160), applicable });

  // 先确保是干净会话
  try { await cloud.auth.signOut(); } catch {}

  /* ---------- 匿名访问 ---------- */
  {
    const read = await cloud.database.from('projects').select('id').limit(1);
    push('[匿名] 读 projects 必须失败',
      !!read.error || (Array.isArray(read.data) && read.data.length === 0),
      read.error ? read.error.message : 'rows=' + (read.data ? read.data.length : 0));

    const write = await cloud.database.from('projects').insert({ name: '__rls_anon__' }).select();
    push('[匿名] 写 projects 必须失败', !!write.error, write.error ? write.error.message : 'unexpected success');
  }

  /* ---------- 登录 ---------- */
  const signIn = await cloud.auth.signInWithPassword({ email: '${email}', password: '${password}' });
  if (signIn.error || !signIn.data) {
    push('[${label}] 登录', false, signIn.error ? signIn.error.message : 'no session');
    return results;
  }
  const uid = signIn.data.user.id;
  push('[${label}] 登录', true, uid);

  // 身份类型决定哪些用例有效：平台管理员按设计可以读全平台数据，
  // 用它来验证"租户隔离"会得到假通过，必须显式区分。
  const probe = await cloud.database.rpc('admin_overview');
  const isAdmin = !probe.error;
  push('[${label}] 身份识别', true, isAdmin ? '平台管理员（租户隔离用例不适用）' : '普通租户');

  /* ---------- 越权写：把 owner_id 伪造成别人 ---------- */
  {
    const res = await cloud.database
      .from('projects')
      .insert({ name: '__rls_other_owner__', owner_id: '${OTHER_UID}' })
      .select();
    push('[${label}] 以他人 owner_id 插入 projects 必须被拒', !!res.error,
      res.error ? res.error.message : 'unexpected success rows=' + (res.data ? res.data.length : 0));
  }

  /* ---------- 列级权限：profiles 只允许改 display_name / email ---------- */
  {
    const res = await cloud.database
      .from('profiles')
      .update({ tenant_status: 'disabled' })
      .eq('owner_id', uid)
      .select();
    push('[${label}] 自行修改 tenant_status 必须被拒', !!res.error || (Array.isArray(res.data) && res.data.length === 0),
      res.error ? res.error.message : 'rows=' + (res.data ? res.data.length : 0));
  }

  /* ---------- 平台表：普通角色不可读 ---------- */
  {
    const admins = await cloud.database.from('platform_admins').select('*').limit(5);
    push('[${label}] 读 platform_admins 必须为空或报错',
      !!admins.error || (Array.isArray(admins.data) && admins.data.length === 0),
      admins.error ? admins.error.message : 'rows=' + (admins.data ? admins.data.length : 0));

    const audit = await cloud.database.from('admin_audit').select('*').limit(5);
    push('[${label}] 读 admin_audit 必须为空或报错',
      !!audit.error || (Array.isArray(audit.data) && audit.data.length === 0),
      audit.error ? audit.error.message : 'rows=' + (audit.data ? audit.data.length : 0));
  }

  /* ---------- 非管理员越权调用管理函数 ---------- */
  if (!isAdmin) {
    const rpc = await cloud.database.rpc('admin_overview');
    push('[${label}] 非管理员调用 admin_overview 必须被拒',
      !!rpc.error,
      rpc.error ? rpc.error.message : 'unexpected success: ' + JSON.stringify(rpc.data ?? {}).slice(0, 60));
  } else {
    push('[${label}] 非管理员调用 admin_overview 必须被拒', false,
      '当前身份是平台管理员，无法验证这一条（需要普通租户身份）', false);
  }

  /* ---------- 自己的数据必须可读写（正向对照，证明不是"全拒"） ---------- */
  {
    const mine = await cloud.database.from('projects').select('id,name').limit(3);
    push('[${label}] 读自己的 projects 应成功', !mine.error,
      mine.error ? mine.error.message : 'rows=' + (mine.data ? mine.data.length : 0));
  }

  window.__rls = { uid, email: '${email}' };
  return results;
})()`);

const report = { startedAt: new Date().toISOString(), base: BASE, runs: [] };

try {
  report.runs.push({ label: 'A', results: await runAssertions(EMAIL_A, PASSWORD_A, 'A') });
  if (EMAIL_B && PASSWORD_B) {
    // 双身份用例：B 读不到 A 的项目
    const cross = await evaluate(`(async () => {
      const { cloud } = await import('/src/cloud/config.ts');
      const out = [];
      const signIn = await cloud.auth.signInWithPassword({ email: '${EMAIL_B}', password: '${PASSWORD_B}' });
      if (signIn.error || !signIn.data) return [{ name: '[B] 登录', ok: false, detail: signIn.error ? signIn.error.message : 'no session' }];
      out.push({ name: '[B] 登录', ok: true, detail: signIn.data.user.id });

      // A 的项目：B 必须看不到（注意：A 若为平台管理员，B 仍然不该看到 A 以外的行 —— 这里只验证 B 自己范围）
      const aProjects = await cloud.database.from('projects').select('id,owner_id,name').eq('owner_id', '${OTHER_UID}');
      const visible = Array.isArray(aProjects.data) ? aProjects.data.filter((row) => row.owner_id === '${OTHER_UID}').length : 0;
      out.push({ name: '[B] 读取他人 owner_id 的项目必须为 0 行', ok: !aProjects.error && visible === 0,
        detail: aProjects.error ? aProjects.error.message : 'visible=' + visible });

      const write = await cloud.database.from('projects').insert({ name: '__rls_cross__', owner_id: '${OTHER_UID}' }).select();
      out.push({ name: '[B] 以他人 owner_id 插入必须被拒', ok: !!write.error, detail: write.error ? write.error.message : 'unexpected success' });
      return out;
    })()`);
    report.runs.push({ label: 'B(交叉)', results: cross });
  } else {
    report.runs.push({
      label: 'B(交叉)',
      skipped: '未提供 RLS_B_EMAIL / RLS_B_PASSWORD，跳过双身份隔离用例',
    });
  }
} catch (err) {
  report.error = err instanceof Error ? err.message : String(err);
}

report.finishedAt = new Date().toISOString();
const all = report.runs.flatMap((run) => run.results ?? []);
const applicable = all.filter((r) => r.applicable !== false);
report.summary = {
  total: applicable.length,
  passed: applicable.filter((r) => r.ok).length,
  failed: applicable.filter((r) => !r.ok).map((r) => r.name),
  notApplicable: all.filter((r) => r.applicable === false).map((r) => r.name),
  skipped: report.runs.filter((r) => r.skipped).map((r) => r.label),
  /** 整体结论：只有全部适用用例通过、且双身份用例真实执行过，才算"隔离已验证" */
  isolationVerified: Boolean(EMAIL_B && PASSWORD_B) && applicable.every((r) => r.ok),
};

const outFile = `${process.env.TEMP}/rls-report.json`;
writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
console.log(`\n报告已写入：${outFile}`);
process.exit(0);
