/**
 * 生成线上实例的初始数据（`server/seed/db.seed.json`）。
 *
 * 存在的理由：全新部署的数据目录是空的，总后台登录后只能看到 0 个项目；
 * 线上实例需要一个「已归属内置管理员」的初始库，才能开箱可用。
 *
 * 只做三件事，都是确定性的：
 *   1. 把种子库的账号表重建为唯一的内置管理员（邮箱 / 手机号取 local-api 的同一常量，不另立真源）；
 *   2. 把所有业务数据的 owner_id / owner_name 归属到这个管理员；
 *   3. 重置会话、验证码、序号。
 *
 * 用法：node scripts/build-cloud-seed.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'data', 'backups', 'db-2026-12-18.json');
const target = path.join(root, 'server', 'seed', 'db.seed.json');

/* 与 local-api.mjs 保持同一常量来源：这里不重复写死邮箱/手机号 */
const apiSource = readFileSync(path.join(root, 'server', 'local-api.mjs'), 'utf8');
const readConst = (name) => {
  const match = new RegExp(`const ${name} = '([^']*)'`).exec(apiSource);
  if (!match) throw new Error(`未在 server/local-api.mjs 找到常量 ${name}`);
  return match[1];
};
const ADMIN_EMAIL = readConst('BUILTIN_ADMIN_EMAIL');
const ADMIN_PHONE = readConst('BUILTIN_ADMIN_PHONE');

const seed = JSON.parse(readFileSync(source, 'utf8'));
const stamp = new Date().toISOString();
const adminId = 'u1';

const admin = {
  id: adminId,
  seq: 1,
  email: ADMIN_EMAIL,
  login_email: null,
  phone: ADMIN_PHONE,
  name: '平台管理员',
  provider: 'email',
  status: 'active',
  is_admin: true,
  builtin: true,
  password_hash: null,
  created_at: stamp,
  updated_at: stamp,
  last_login_at: null,
};

const businessTables = [
  'projects',
  'project_groups',
  'prompts',
  'project_notebooks',
  'prompt_files',
  'website_groups',
  'website_collections',
  'website_links',
];
for (const table of businessTables) {
  if (!Array.isArray(seed[table])) seed[table] = [];
  for (const row of seed[table]) {
    if ('owner_id' in row || table !== 'prompt_files') row.owner_id = adminId;
    if ('owner_name' in row) row.owner_name = admin.name;
  }
}

/*
 * 历史数据里带着旧应用（另一账号下的托管实例）的部署信息：域名、分享码与明文测试密码。
 * 这些内容随种子进入新实例只会误导用户、并留下失效凭据，种子阶段直接剔除。
 */
const OBSOLETE_DEPLOY = /promptdesk-44591|LBRZNWR2L6|Promptdesk2026/;
const droppedRows = [];
const dropObsolete = (rows, label) =>
  rows.filter((row) => {
    const text = `${String(row.title ?? row.name ?? '')}${String(row.content ?? '')}${String(row.description ?? '')}`;
    if (!OBSOLETE_DEPLOY.test(text)) return true;
    droppedRows.push(`${label}#${row.id}`);
    return false;
  });
seed.prompts = dropObsolete(seed.prompts, 'prompt');
seed.project_notebooks = dropObsolete(seed.project_notebooks, 'notebook');
/* 项目本身保留（里面有真实提示词），只清掉写着旧应用地址的描述 */
for (const project of seed.projects) {
  if (OBSOLETE_DEPLOY.test(String(project.description ?? ''))) {
    project.description = null;
    droppedRows.push(`project#${project.id}:description`);
  }
}

seed.accounts = [admin];
seed.sessions = [];
seed.auth_codes = [];
seed.admin_audit = [];seed.seq = {
  ...(seed.seq ?? {}),
  accounts: 1,
  sessions: 0,
  admin_audit: 0,
};
seed.profile = {
  id: 1,
  owner_id: adminId,
  email: ADMIN_EMAIL,
  display_name: admin.name,
  tenant_status: 'active',
  account_type: 'platform',
  created_at: stamp,
  updated_at: stamp,
};

mkdirSync(path.dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(seed, null, 2)}\n`, 'utf8');

console.log(
  `[seed] ${path.relative(root, target)}：项目 ${seed.projects.length}、提示词 ${seed.prompts.length}、` +
    `记事本 ${seed.project_notebooks.length}、附件 ${seed.prompt_files.length}；归属 ${ADMIN_EMAIL}`,
);
if (droppedRows.length > 0) console.log(`[seed] 已剔除旧应用部署信息：${droppedRows.join('、')}`);
