/**
 * 线上发布后的验收（可重复执行，不需要浏览器）。
 *
 * 目的：证明「只换了代码、没动数据」，而不是只看一眼首页有没有报错。
 *
 * 检查项：
 *   OL-01 /api/health 版本等于本地 package.json 的版本（未发布时必然失败，这是它的价值）
 *   OL-02 管理员账号可登录（密码哈希在库里，重部署不得丢失）
 *   OL-03 项目数与提示词数与发布前基线一致
 *   OL-04 共享记事本 / 共享网站链接条数与发布前基线一致
 *   OL-05 账号数不少于基线（免登录共享会持续新增设备影子账号，只增不减）
 *   OL-06 /admin 返回 HTML（总后台入口未被打坏）
 *
 * 用法（凭据不写进代码，走环境变量）：
 *   PD_BASE=https://ai-coding-workbench.app.workbuddy.host \
 *   PD_SHARECODE=xxxx PD_ADMIN_ACCOUNT=you@example.com PD_ADMIN_PASSWORD=*** \
 *   node docs/tools/verify-online-release.mjs
 *
 * 说明：同目录重新发布复用同一 sandboxId，数据落在这个沙箱内，所以「数据条数不变」是可断言的；
 * 若走「先下线再重新发布」，沙箱会被换掉，下面的数据断言一定会失败 —— 这正是要拦住的误操作。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const BASE = (process.env.PD_BASE ?? 'https://ai-coding-workbench.app.workbuddy.host').replace(/\/$/, '');
const SHARECODE = process.env.PD_SHARECODE ?? 'UPK3TDTJT7';
const ACCOUNT = process.env.PD_ADMIN_ACCOUNT ?? '';
const PASSWORD = process.env.PD_ADMIN_PASSWORD ?? '';

/** 2026-12-21 02:55 线上实测基线（0.14.11，发布 0.14.14 前记录） */
const BASELINE = { projects: 14, prompts: 17, sharedNotebooks: 2, sharedLinks: 1, accounts: 31 };

const withShare = (path) => `${BASE}${path}${path.includes('?') ? '&' : '?'}sharecode=${SHARECODE}`;

const results = [];
const check = (id, desc, ok, detail) => {
  results.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}  ${detail === undefined ? '' : JSON.stringify(detail).slice(0, 240)}`);
};

async function getJson(path, token) {
  const res = await fetch(withShare(path), {
    headers: token ? { 'x-pd-account': token } : {},
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* 非 JSON 由调用方判断 */
  }
  return { status: res.status, data, text };
}

let token = '';
try {
  /* OL-01 版本 */
  const health = await getJson('/api/health');
  const version = health.data?.version ?? null;
  check('OL-01', `线上版本等于本地 package.json（期望 ${PKG.version}）`, version === PKG.version, {
    online: version,
    local: PKG.version,
  });

  /* OL-02 管理员可登录 */
  if (!ACCOUNT || !PASSWORD) {
    check('OL-02', '管理员可登录', false, { skipped: '未提供 PD_ADMIN_ACCOUNT / PD_ADMIN_PASSWORD' });
  } else {
    const res = await fetch(withShare('/api/auth/password'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: ACCOUNT, password: PASSWORD }),
    });
    const body = await res.json().catch(() => ({}));
    token = body.token ?? '';
    check('OL-02', '管理员可登录（库内密码哈希未丢失）', res.status === 200 && Boolean(token), {
      status: res.status,
      admin: body.account?.is_admin ?? null,
      email: body.account?.email ?? null,
    });
  }

  if (token) {
    /* OL-03 项目 / 提示词 */
    const projects = await getJson('/api/projects', token);
    const projectRows = Array.isArray(projects.data) ? projects.data : [];
    let prompts = 0;
    for (const project of projectRows) {
      const rows = await getJson(`/api/projects/${project.id}/prompts`, token);
      if (Array.isArray(rows.data)) prompts += rows.data.length;
    }
    check(
      'OL-03',
      '项目数与提示词数与发布前基线一致',
      projectRows.length === BASELINE.projects && prompts === BASELINE.prompts,
      { projects: projectRows.length, prompts, baseline: { projects: BASELINE.projects, prompts: BASELINE.prompts } },
    );

    /* OL-04 共享池 */
    const notebooks = await getJson('/api/admin/shared-notebooks', token);
    const links = await getJson('/api/admin/shared-website-links', token);
    const notebookRows = Array.isArray(notebooks.data) ? notebooks.data.length : -1;
    const linkRows = Array.isArray(links.data) ? links.data.length : -1;
    check(
      'OL-04',
      '共享记事本与共享网站链接条数与发布前基线一致',
      notebookRows === BASELINE.sharedNotebooks && linkRows === BASELINE.sharedLinks,
      {
        notebooks: notebookRows,
        links: linkRows,
        baseline: { notebooks: BASELINE.sharedNotebooks, links: BASELINE.sharedLinks },
      },
    );

    /* OL-05 账号只增不减 */
    const accounts = await getJson('/api/admin/accounts', token);
    const accountRows = Array.isArray(accounts.data) ? accounts.data.length : -1;
    check('OL-05', '账号数不少于基线（设备影子账号只增不减）', accountRows >= BASELINE.accounts, {
      accounts: accountRows,
      baseline: BASELINE.accounts,
    });
  }

  /* OL-06 总后台入口 */
  const adminRes = await fetch(withShare('/admin'));
  const adminHtml = await adminRes.text();
  check('OL-06', '/admin 返回 HTML 页面（总后台入口可用）', adminRes.status === 200 && /<html/i.test(adminHtml), {
    status: adminRes.status,
    length: adminHtml.length,
  });
} catch (cause) {
  console.log('FATAL', cause instanceof Error ? cause.message : String(cause));
  results.push({ id: 'FATAL', desc: String(cause), ok: false });
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} 通过`);
if (passed !== results.length) process.exitCode = 1;
