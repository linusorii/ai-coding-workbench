/**
 * 本地数据服务（AI创作工作栈 单机版）。
 *
 * 设计取舍：
 *   · 存储用 JSON 文件（`data/db.json`）而不是 SQLite —— 零原生依赖、可直接备份/带走、
 *     本机数据量（十几项目 + 几百提示词 + 若干附件）完全够用；
 *   · 单进程串行处理写请求，写盘用「临时文件 + rename」保证原子性，断电不会写出半个文件；
 *   · 对外是 REST，前端用 `src/local/client.ts` 调用，与云端 data.ts 保持同样的语义。
 *
 * 与云端版的区别（刻意如此）：
 *   · 没有登录与租户隔离 —— 本机只有一个用户，owner_id 固定为 `local`；
 *   · 没有平台管理员那套（后台在本机没有意义），admin 接口一律返回空。
 */
import { createServer } from 'node:http';
import { readFile, writeFile, rename, mkdir, stat, readdir, rm, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolveClientPaths, migrateLegacyData, SNAPSHOT_NAME } from './paths.mjs';
import { createHostApi } from './host-api.mjs';
import { randomBytes, randomInt, createHash } from 'node:crypto';

const PATHS = resolveClientPaths();
const DATA_DIR = PATHS.dataDir;
const DB_FILE = PATHS.dbFile;
const BACKUP_DIR = PATHS.backupsDir;
/** 保留最近多少份按天快照：14 份 ≈ 两周，单份不到 2MB，总量可控 */
const BACKUP_KEEP = 14;
const OWNER_ID = 'local';

const now = () => new Date().toISOString();

const EMPTY_DB = {
  meta: { version: 1, created_at: now() },
  profile: {
    id: 1,
    owner_id: OWNER_ID,
    display_name: '本地用户',
    email: '',
    tenant_status: 'active',
    account_type: 'tenant',
    created_at: now(),
    updated_at: now(),
  },
  projects: [],
  project_groups: [],
  prompts: [],
  project_notebooks: [],
  prompt_files: [],
  accounts: [],
  sessions: [],
  auth_codes: [],
  admin_audit: [],
  seq: { projects: 0, project_groups: 0, prompts: 0, project_notebooks: 0, prompt_files: 0, accounts: 0, admin_audit: 0 },
};

let db = null;
let writeChain = Promise.resolve();

/** 记事本弹窗记忆尺寸的合法范围（与前端拖动时的最小/最大约束一致） */
const PANEL_SIZE_LIMITS = {
  panel_width: { min: 420, max: 2400, label: '宽度' },
  panel_height: { min: 240, max: 2000, label: '高度' },
};

/** 旧数据没有尺寸字段时补 null，保证接口返回形状一致 */
function normalizeNotebooks(list) {
  for (const notebook of list) {
    if (notebook.panel_width === undefined) notebook.panel_width = null;
    if (notebook.panel_height === undefined) notebook.panel_height = null;
  }
}

/** 提示词状态枚举：与前端 src/lib/promptStatus.ts、云端 CHECK 约束保持一致 */
const PROMPT_STATUSES = ['pending', 'ready', 'in_progress', 'done', 'paused', 'invalid'];

/** 旧数据没有状态字段（或值非法）时统一按「待处理」处理 */
function normalizePrompts(list) {
  for (const prompt of list) {
    if (!PROMPT_STATUSES.includes(prompt.status)) prompt.status = 'pending';
  }
}

/** 校验单个尺寸字段：null 或范围内的整数；非法返回 undefined */
function readPanelSize(value, limit) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return undefined;
  if (value < limit.min || value > limit.max) return undefined;
  return value;
}

async function load() {
  if (db) return db;
  const migrated = migrateLegacyData(PATHS);
  if (migrated.migrated) {
    console.log(`[local-api] 已把仓库遗留数据复制到客户端数据目录：${migrated.to}（源文件保留）`);
  }
  try {
    const raw = await readFile(DB_FILE, 'utf8');
    db = JSON.parse(raw);
    // 兼容旧文件缺字段的情况
    db.seq = { ...EMPTY_DB.seq, ...(db.seq || {}) };
    for (const key of ['projects', 'project_groups', 'prompts', 'project_notebooks', 'prompt_files', 'accounts', 'sessions', 'auth_codes', 'admin_audit']) {
      if (!Array.isArray(db[key])) db[key] = [];
    }
    normalizeNotebooks(db.project_notebooks);
    normalizePrompts(db.prompts);
    if (!db.profile) db.profile = { ...EMPTY_DB.profile };
  } catch {
    db = structuredClone(EMPTY_DB);
    await persist();
  }
  return db;
}

/** 原子落盘：串行执行，避免并发写互相覆盖 */
function persist() {
  writeChain = writeChain.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${DB_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await rename(tmp, DB_FILE);
  }).catch((err) => {
    console.error('[local-api] 写盘失败', err);
  }).then(() => {
    // 写成功后再考虑备份：备份里的内容一定与刚写入的一致，不会备份到半个文件
    void backupIfNeeded();
  });
  return writeChain;
}

/* ------------------------------------------------------------------ 备份
 * 按天留一份快照：`data/backups/db-YYYY-MM-DD.json`，保留最近 14 份。
 * 目的只有一个 —— 误删/改错时还能回到当天或更早的状态。
 * 恢复不提供 HTTP 接口（避免误点覆盖），用 `npm run restore-backup` 交互式执行。
 */
let lastBackupDay = '';
let startupBackupDone = false;

async function backupIfNeeded(force = false) {
  const today = new Date().toISOString().slice(0, 10);
  if (!force && lastBackupDay === today) return null;
  try {
    await mkdir(BACKUP_DIR, { recursive: true });
    const target = path.join(BACKUP_DIR, `db-${today}.json`);
    const tmp = `${target}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await rename(tmp, target);
    lastBackupDay = today;

    const names = (await readdir(BACKUP_DIR))
      .filter((name) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort();
    while (names.length > BACKUP_KEEP) {
      const oldest = names.shift();
      await rm(path.join(BACKUP_DIR, oldest), { force: true });
    }
    return target;
  } catch (err) {
    console.error('[local-api] 备份失败', err);
    return null;
  }
}

const nextId = (table) => {
  db.seq[table] = (db.seq[table] || 0) + 1;
  return db.seq[table];
};


/* ---------------------------------------------------------------- 账号与会话 */

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

function publicAccount(account) {
  return {
    id: account.id,
    seq: account.seq,
    email: account.email,
    name: account.name,
    provider: account.provider,
    status: account.status,
    is_admin: Boolean(account.is_admin),
    created_at: account.created_at,
    last_login_at: account.last_login_at ?? null,
    updated_at: account.updated_at ?? account.created_at,
  };
}

/** 与前端 Profile 形状对齐（owner_id 仍是账号主键字符串） */
function accountProfile(account) {
  return {
    id: account.seq ?? 1,
    owner_id: account.id,
    email: account.email,
    display_name: account.name,
    tenant_status: account.status,
    account_type: account.is_admin ? 'platform' : 'tenant',
    created_at: account.created_at,
    updated_at: account.updated_at ?? account.created_at,
  };
}

/** 首个账号接管旧版单机数据（此前没有 owner 隔离） */
function claimLegacyData(account) {
  if (db.accounts.length !== 1) return;
  for (const key of ['projects', 'project_groups', 'prompts', 'project_notebooks', 'prompt_files']) {
    for (const row of db[key]) {
      if ('owner_id' in row) row.owner_id = account.id;
    }
  }
  for (const project of db.projects) {
    if ('owner_name' in project) project.owner_name = account.name;
  }
  db.profile = accountProfile(account);
}

function pruneSessions() {
  const t = Date.now();
  db.sessions = db.sessions.filter((session) => new Date(session.expires_at).getTime() > t);
}

function createSession(account) {
  pruneSessions();
  const token = randomBytes(24).toString('hex');
  db.sessions.push({
    token_hash: hashToken(token),
    account_id: account.id,
    created_at: now(),
    expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
  });
  return token;
}

function requestToken(req) {
  const direct = req.headers['x-pd-account'];
  if (typeof direct === 'string' && direct) return direct;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7);
  return '';
}

function accountFromRequest(req) {
  const token = requestToken(req);
  if (!token) return null;
  pruneSessions();
  const hashed = hashToken(token);
  const session = db.sessions.find((item) => item.token_hash === hashed);
  if (!session) return null;
  const account = db.accounts.find((item) => item.id === session.account_id);
  if (!account || account.status !== 'active') return null;
  return account;
}

function makeAccount({ id, email, name, provider, isFirst }) {
  const account = {
    id,
    seq: nextId('accounts'),
    email,
    name,
    provider,
    status: 'active',
    is_admin: Boolean(isFirst),
    created_at: now(),
    updated_at: now(),
    last_login_at: now(),
  };
  db.accounts.push(account);
  if (isFirst) claimLegacyData(account);
  return account;
}

function requireAdmin(req) {
  return req.account && req.account.is_admin;
}

const sortBy = (arr, ...keys) => {
  const list = [...arr];
  list.sort((a, b) => {
    for (const key of keys) {
      const av = a[key] ?? 0;
      const bv = b[key] ?? 0;
      if (av === bv) continue;
      return av > bv ? 1 : -1;
    }
    return 0;
  });
  return list;
};

/** 项目对象补齐聚合计数，形状与云端 `prompts(count)` 一致 */
function withCounts(project) {
  const count = db.prompts.filter((p) => p.project_id === project.id).length;
  return { ...project, prompts: [{ count }] };
}

function nextPromptCode(projectId) {
  const used = db.prompts
    .filter((p) => p.project_id === projectId && /^PM-\d+$/.test(p.code || ''))
    .map((p) => Number(String(p.code).slice(3)));
  const next = (used.length ? Math.max(...used) : 0) + 1;
  return `PM-${String(next).padStart(4, '0')}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 24 * 1024 * 1024) {
        reject(new Error('请求体过大（上限 24MB）'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 只返回同源 JSON。客户端只服务 127.0.0.1 且由宿主层鉴权，
 * 不再下发通配 CORS（`Access-Control-Allow-Origin: *` 会让任意网页跨站改写本机数据）。
 */
function send(res, status, payload) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const fail = (res, status, message) => send(res, status, { error: message });

/** 路由表：`方法 路径模式` → 处理函数（返回 [状态码, 响应体]） */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

/** 健康检查：唯一无需启动密钥的接口，只暴露应用标识与版本（供单实例探测） */
route('GET', /^\/api\/health$/, async () => [200, { ok: true, app: 'promptdesk', version: PATHS.version }]);

/* ---------------------------------------------------------------- 登录（本机账号） */

route('POST', /^\/api\/auth\/code$/, async (_m, req) => {
  const body = await readBody(req);
  const email = String(body.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return [400, { error: '请输入正确的邮箱地址' }];
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  db.auth_codes = db.auth_codes.filter((item) => item.email !== email);
  db.auth_codes.push({ email, code, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString() });
  await persist();
  return [200, {
    email,
    code,
    verificationId: 'local',
    expiresIn: Math.round(CODE_TTL_MS / 1000),
    isExistingUser: db.accounts.some((item) => item.email === email),
  }];
});

route('POST', /^\/api\/auth\/email$/, async (_m, req) => {
  const body = await readBody(req);
  const email = String(body.email ?? '').trim().toLowerCase();
  const code = String(body.code ?? '').trim();
  if (!EMAIL_RE.test(email)) return [400, { error: '请输入正确的邮箱地址' }];
  const entry = db.auth_codes.find((item) => item.email === email);
  if (!entry || entry.code !== code) return [400, { error: '验证码不正确或已过期' }];
  if (new Date(entry.expires_at).getTime() < Date.now()) {
    db.auth_codes = db.auth_codes.filter((item) => item.email !== email);
    return [400, { error: '验证码不正确或已过期' }];
  }
  db.auth_codes = db.auth_codes.filter((item) => item.email !== email);
  let account = db.accounts.find((item) => item.email === email);
  if (account && account.status !== 'active') return [403, { error: '该账号已被管理员停用，请联系管理员' }];
  if (!account) {
    const seq = (db.seq.accounts || 0) + 1;
    account = makeAccount({
      id: `u${seq}`,
      email,
      name: email.split('@')[0],
      provider: 'email',
      isFirst: db.accounts.length === 0,
    });
  } else {
    account.last_login_at = now();
    account.updated_at = now();
  }
  const token = createSession(account);
  await persist();
  return [200, { token, account: publicAccount(account), profile: accountProfile(account) }];
});

route('POST', /^\/api\/auth\/oauth$/, async (_m, req) => {
  const body = await readBody(req);
  const provider = body.provider === 'microsoft' ? 'microsoft' : body.provider === 'google' ? 'google' : '';
  if (!provider) return [400, { error: '不支持的第三方登录方式' }];
  const id = `${provider}-local`;
  let account = db.accounts.find((item) => item.id === id);
  if (account && account.status !== 'active') return [403, { error: '该账号已被管理员停用，请联系管理员' }];
  if (!account) {
    account = makeAccount({
      id,
      email: `${provider}@local.id`,
      name: provider === 'google' ? 'Google 本机账号' : 'Microsoft 本机账号',
      provider,
      isFirst: db.accounts.length === 0,
    });
  } else {
    account.last_login_at = now();
    account.updated_at = now();
  }
  const token = createSession(account);
  await persist();
  return [200, { token, account: publicAccount(account), profile: accountProfile(account) }];
});

route('GET', /^\/api\/auth\/me$/, async (_m, req) => {
  const account = accountFromRequest(req);
  if (!account) return [401, { error: '未登录或会话已过期' }];
  return [200, { account: publicAccount(account), profile: accountProfile(account) }];
});

route('POST', /^\/api\/auth\/logout$/, async (_m, req) => {
  const token = requestToken(req);
  if (token) {
    const hashed = hashToken(token);
    db.sessions = db.sessions.filter((item) => item.token_hash !== hashed);
    await persist();
  }
  return [200, {}];
});

route('GET', /^\/api\/profile$/, async (_m, req) => [200, accountProfile(req.account)]);
route('PATCH', /^\/api\/profile$/, async (_m, req) => {
  const body = await readBody(req);
  if (typeof body.display_name === 'string' && body.display_name.trim()) {
    req.account.name = body.display_name.trim();
  }
  if (typeof body.email === 'string' && EMAIL_RE.test(body.email.trim())) {
    req.account.email = body.email.trim().toLowerCase();
  }
  req.account.updated_at = now();
  db.profile = accountProfile(req.account);
  await persist();
  return [200, accountProfile(req.account)];
});

/* ---------------------------------------------------------------- 后台管理（仅账号与统计，不管理内容） */

route('GET', /^\/api\/admin\/overview$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const accounts = db.accounts;
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const projectStats = db.projects
    .map((project) => ({
      id: project.id,
      name: project.name,
      owner_id: project.owner_id,
      owner_name: accounts.find((a) => a.id === project.owner_id)?.name ?? project.owner_name ?? '—',
      updated_at: project.updated_at,
      prompt_count: db.prompts.filter((p) => p.project_id === project.id).length,
    }))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return [200, {
    accounts: accounts.length,
    activeAccounts: accounts.filter((a) => a.status === 'active').length,
    disabledAccounts: accounts.filter((a) => a.status !== 'active').length,
    newAccounts7d: accounts.filter((a) => new Date(a.created_at).getTime() >= weekAgo).length,
    projects: db.projects.length,
    prompts: db.prompts.length,
    recentAccounts: [...accounts]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, 6)
      .map((a) => ({
        id: a.id,
        name: a.name,
        email: a.email,
        provider: a.provider,
        status: a.status,
        created_at: a.created_at,
      })),
    recentProjects: projectStats.slice(0, 6),
  }];
});

route('GET', /^\/api\/admin\/accounts$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const rows = db.accounts.map((account) => {
    const projects = db.projects
      .filter((project) => project.owner_id === account.id)
      .map((project) => ({
        id: project.id,
        name: project.name,
        updated_at: project.updated_at,
        prompt_count: db.prompts.filter((p) => p.project_id === project.id).length,
      }));
    return {
      ...accountProfile(account),
      provider: account.provider,
      project_count: projects.length,
      prompt_count: projects.reduce((sum, p) => sum + p.prompt_count, 0),
      projects: projects,
    };
  });
  return [200, rows];
});

route('PATCH', /^\/api\/admin\/accounts\/([^/]+)$/, async (m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const id = decodeURIComponent(m[1]);
  const account = db.accounts.find((item) => item.id === id);
  if (!account) return [404, { error: '账号不存在' }];
  const body = await readBody(req);
  if (body.status !== 'active' && body.status !== 'disabled') return [400, { error: '状态不合法' }];
  if (body.status === 'disabled') {
    if (account.id === req.account.id) return [400, { error: '不能停用当前登录的管理员账号' }];
    const reason = String(body.reason ?? '').trim();
    if (!reason) return [400, { error: '停用账号必须填写原因' }];
  }
  account.status = body.status;
  account.updated_at = now();
  if (body.status === 'disabled') {
    db.sessions = db.sessions.filter((session) => session.account_id !== account.id);
  }
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name,
    action: body.status === 'disabled' ? 'account.disabled' : 'account.enabled',
    target: account.id,
    detail: { email: account.email, reason: String(body.reason ?? '').trim() },
    created_at: now(),
  });
  await persist();
  return [200, accountProfile(account)];
});

route('GET', /^\/api\/admin\/projects$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const rows = db.projects.map((project) => {
    const owner = db.accounts.find((a) => a.id === project.owner_id);
    const count = db.prompts.filter((p) => p.project_id === project.id).length;
    return {
      id: project.id,
      name: project.name,
      owner_id: project.owner_id,
      owner_name: owner?.name ?? project.owner_name ?? '—',
      created_at: project.created_at,
      updated_at: project.updated_at,
      prompts: [{ count }],
      profiles: owner
        ? { display_name: owner.name, email: owner.email, tenant_status: owner.status }
        : null,
    };
  });
  return [200, rows];
});

route('GET', /^\/api\/admin\/audit$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  return [200, [...db.admin_audit].sort((a, b) => b.id - a.id).slice(0, 100)];
});

/* ---------------------------------------------------------------- 当前账号的项目 */

route('GET', /^\/api\/projects$/, async (_m, req) => [
  200,
  sortBy(db.projects.filter((project) => project.owner_id === req.account.id), 'sort_order', 'created_at').map(withCounts),
]);

/** 概览统计：全部来自本机数据，不估算、不补默认值 */
route('GET', /^\/api\/stats$/, async (_m, req) => {
  let sizeBytes = 0;
  try {
    sizeBytes = (await stat(DB_FILE)).size;
  } catch {
    sizeBytes = 0;
  }
  const myProjects = db.projects.filter((p) => p.owner_id === req.account.id);
  const myProjectIds = new Set(myProjects.map((p) => p.id));
  const myPrompts = db.prompts.filter((p) => myProjectIds.has(p.project_id));
  const myPromptIds = new Set(myPrompts.map((p) => p.id));
  const recentProjects = [...myProjects]
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .slice(0, 6)
    .map((p) => ({
      id: p.id,
      name: p.name,
      updated_at: p.updated_at,
      prompt_count: myPrompts.filter((x) => x.project_id === p.id).length,
    }));
  return [
    200,
    {
      projects: myProjects.length,
      prompts: myPrompts.length,
      notebooks: db.project_notebooks.filter((n) => n.owner_id === req.account.id).length,
      groups: db.project_groups.filter((g) => g.owner_id === req.account.id).length,
      files: db.prompt_files.filter((f) => myPromptIds.has(f.prompt_id)).length,
      sizeBytes,
      dbFile: DB_FILE,
      recentProjects,
    },
  ];
});

route('POST', /^\/api\/projects\/arrange$/, async (_m, req) => {
  const { items } = await readBody(req);
  for (const item of items ?? []) {
    const project = db.projects.find((p) => p.id === item.id && p.owner_id === req.account.id);
    if (!project) continue;
    project.group_id = item.group_id ?? null;
    project.sort_order = item.sort_order ?? 0;
  }
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/projects$/, async (_m, req) => {
  const body = await readBody(req);
  const maxSort = db.projects
    .filter((p) => p.owner_id === req.account.id && (p.group_id ?? null) === (body.group_id ?? null))
    .reduce((max, p) => Math.max(max, p.sort_order || 0), 0);
  const project = {
    id: nextId('projects'),
    owner_id: req.account.id,
    owner_name: req.account.name,
    name: String(body.name ?? '').trim(),
    description: body.description ?? null,
    group_id: body.group_id ?? null,
    sort_order: maxSort + 1,
    created_at: now(),
    updated_at: now(),
  };
  db.projects.push(project);
  await persist();
  return [200, withCounts(project)];
});

route('GET', /^\/api\/projects\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const project = db.projects.find((p) => p.id === id && p.owner_id === req.account.id);
  if (!project) return [404, { error: '项目不存在' }];
  return [200, withCounts(project)];
});

route('PATCH', /^\/api\/projects\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const project = db.projects.find((p) => p.id === id && p.owner_id === req.account.id);
  if (!project) return [404, { error: '项目不存在或无权修改' }];
  const body = await readBody(req);
  for (const key of ['name', 'description', 'notes']) {
    if (key in body) project[key] = body[key];
  }
  project.updated_at = now();
  await persist();
  return [200, withCounts(project)];
});

route('DELETE', /^\/api\/projects\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.projects.findIndex((p) => p.id === id && p.owner_id === req.account.id);
  if (index < 0) return [404, { error: '项目不存在或无权删除' }];
  db.projects.splice(index, 1);
  const removedPrompts = db.prompts.filter((p) => p.project_id === id).map((p) => p.id);
  db.prompts = db.prompts.filter((p) => p.project_id !== id);
  db.prompt_files = db.prompt_files.filter((f) => !removedPrompts.includes(f.prompt_id));
  db.project_notebooks = db.project_notebooks.filter((n) => n.project_id !== id);
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 分组 */

route('GET', /^\/api\/groups$/, async (_m, req) => [200, sortBy(db.project_groups.filter((g) => g.owner_id === req.account.id), 'sort_order', 'created_at')]);

route('POST', /^\/api\/groups$/, async (_m, req) => {
  const body = await readBody(req);
  const name = String(body.name ?? '').trim();
  if (!name) return [400, { error: '请填写分组名称' }];
  const maxSort = db.project_groups.filter((g) => g.owner_id === req.account.id).reduce((max, g) => Math.max(max, g.sort_order || 0), 0);
  const group = {
    id: nextId('project_groups'),
    owner_id: req.account.id,
    name,
    sort_order: maxSort + 1,
    created_at: now(),
    updated_at: now(),
  };
  db.project_groups.push(group);
  await persist();
  return [200, group];
});

route('PATCH', /^\/api\/groups\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const group = db.project_groups.find((g) => g.id === id && g.owner_id === req.account.id);
  if (!group) return [404, { error: '分组不存在或无权修改' }];
  const body = await readBody(req);
  if (typeof body.name === 'string') group.name = body.name.trim();
  group.updated_at = now();
  await persist();
  return [200, group];
});

route('DELETE', /^\/api\/groups\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.project_groups.findIndex((g) => g.id === id && g.owner_id === req.account.id);
  if (index < 0) return [404, { error: '分组不存在或无权删除' }];
  db.project_groups.splice(index, 1);
  // 与云端外键 ON DELETE SET NULL 一致：项目回到「未分组」
  for (const project of db.projects) {
    if (project.group_id === id && project.owner_id === req.account.id) project.group_id = null;
  }
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/groups\/arrange$/, async (_m, req) => {
  const { ids } = await readBody(req);
  (ids ?? []).forEach((id, index) => {
    const group = db.project_groups.find((g) => g.id === id && g.owner_id === req.account.id);
    if (group) group.sort_order = index + 1;
  });
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 提示词 */

route('GET', /^\/api\/projects\/(\d+)\/prompts$/, async (m, req) => {
  const projectId = Number(m[1]);
  const owned = db.projects.some((p) => p.id === projectId && p.owner_id === req.account.id);
  if (!owned) return [404, { error: '项目不存在' }];
  return [200, sortBy(db.prompts.filter((p) => p.project_id === projectId), 'sort_order', 'id')];
});

route('POST', /^\/api\/projects\/(\d+)\/prompts$/, async (m, req) => {
  const projectId = Number(m[1]);
  const project = db.projects.find((p) => p.id === projectId && p.owner_id === req.account.id);
  if (!project) return [404, { error: '项目不存在' }];
  const body = await readBody(req);
  const maxSort = db.prompts
    .filter((p) => p.project_id === projectId)
    .reduce((max, p) => Math.max(max, p.sort_order || 0), 0);
  const prompt = {
    id: nextId('prompts'),
    owner_id: req.account.id,
    project_id: projectId,
    code: nextPromptCode(projectId),
    status: 'pending',
    module: null,
    content: '',
    refined_summary: null,
    tool: null,
    model: null,
    sort_order: body.sort_order ?? maxSort + 1,
    created_at: now(),
    updated_at: now(),
  };
  db.prompts.push(prompt);
  project.updated_at = now();
  await persist();
  return [200, prompt];
});

route('PATCH', /^\/api\/prompts\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const prompt = db.prompts.find((p) => p.id === id && p.owner_id === req.account.id);
  if (!prompt) return [404, { error: '提示词不存在或无权修改' }];
  const body = await readBody(req);
  // 先校验再写入：非法状态返回 400 时不留下半截修改
  if ('status' in body && !PROMPT_STATUSES.includes(body.status)) {
    return [400, { error: `状态不合法，可选值：${PROMPT_STATUSES.join(' / ')}` }];
  }
  for (const key of ['code', 'status', 'module', 'content', 'refined_summary', 'tool', 'model', 'sort_order']) {
    if (key in body) prompt[key] = body[key];
  }
  prompt.updated_at = now();
  const project = db.projects.find((p) => p.id === prompt.project_id);
  if (project) project.updated_at = now();
  await persist();
  return [200, prompt];
});

route('DELETE', /^\/api\/prompts\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.prompts.findIndex((p) => p.id === id && p.owner_id === req.account.id);
  if (index < 0) return [404, { error: '提示词不存在或无权删除' }];
  const [prompt] = db.prompts.splice(index, 1);
  db.prompt_files = db.prompt_files.filter((f) => f.prompt_id !== prompt.id);
  const project = db.projects.find((p) => p.id === prompt.project_id);
  if (project) project.updated_at = now();
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/prompts\/reorder$/, async (_m, req) => {
  const { project_id, ids } = await readBody(req);
  const owned = db.projects.some((p) => p.id === project_id && p.owner_id === req.account.id);
  if (!owned) return [404, { error: '项目不存在' }];
  (ids ?? []).forEach((id, index) => {
    const prompt = db.prompts.find((p) => p.id === id && p.project_id === project_id);
    if (prompt) prompt.sort_order = index + 1;
  });
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 记事本 */

route('GET', /^\/api\/notebooks\/global$/, async (_m, req) => [
  200,
  sortBy(db.project_notebooks.filter((n) => n.project_id === null && n.owner_id === req.account.id), 'sort_order', 'id'),
]);

route('POST', /^\/api\/notebooks\/global$/, async (_m, req) => {
  const body = await readBody(req);
  const name = String(body.name ?? '').trim();
  if (!name) return [400, { error: '记事本名称不能为空' }];
  const maxSort = db.project_notebooks
    .filter((n) => n.project_id === null && n.owner_id === req.account.id)
    .reduce((max, n) => Math.max(max, n.sort_order || 0), 0);
  const notebook = {
    id: nextId('project_notebooks'),
    owner_id: req.account.id,
    project_id: null,
    name,
    content: null,
    panel_width: null,
    panel_height: null,
    sort_order: maxSort + 1,
    created_at: now(),
    updated_at: now(),
  };
  db.project_notebooks.push(notebook);
  await persist();
  return [200, notebook];
});

route('POST', /^\/api\/notebooks\/reorder$/, async (_m, req) => {
  const { scope, project_id, ids } = await readBody(req);
  const isGlobal = scope === 'global' || project_id === null;
  (ids ?? []).forEach((id, index) => {
    const notebook = db.project_notebooks.find((n) => n.id === id && n.owner_id === req.account.id);
    if (!notebook) return;
    if (isGlobal && notebook.project_id === null) notebook.sort_order = index + 1;
    if (!isGlobal && notebook.project_id === project_id) notebook.sort_order = index + 1;
  });
  await persist();
  return [200, {}];
});

route('GET', /^\/api\/projects\/(\d+)\/notebooks$/, async (m, req) => {
  const projectId = Number(m[1]);
  const owned = db.projects.some((p) => p.id === projectId && p.owner_id === req.account.id);
  if (!owned) return [404, { error: '项目不存在' }];
  return [200, sortBy(db.project_notebooks.filter((n) => n.project_id === projectId), 'sort_order', 'id')];
});

route('POST', /^\/api\/projects\/(\d+)\/notebooks$/, async (m, req) => {
  const projectId = Number(m[1]);
  const project = db.projects.find((p) => p.id === projectId && p.owner_id === req.account.id);
  if (!project) return [404, { error: '项目不存在' }];
  const body = await readBody(req);
  const name = String(body.name ?? '').trim();
  if (!name) return [400, { error: '记事本名称不能为空' }];
  const maxSort = db.project_notebooks
    .filter((n) => n.project_id === projectId)
    .reduce((max, n) => Math.max(max, n.sort_order || 0), 0);
  const notebook = {
    id: nextId('project_notebooks'),
    owner_id: req.account.id,
    project_id: projectId,
    name,
    content: null,
    panel_width: null,
    panel_height: null,
    sort_order: maxSort + 1,
    created_at: now(),
    updated_at: now(),
  };
  db.project_notebooks.push(notebook);
  await persist();
  return [200, notebook];
});

route('PATCH', /^\/api\/notebooks\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const notebook = db.project_notebooks.find((n) => n.id === id && n.owner_id === req.account.id);
  if (!notebook) return [404, { error: '记事本不存在或无权修改' }];
  const body = await readBody(req);

  // 先完成全部校验再写入，避免校验失败时内存里留下半截修改
  const panelPatch = {};
  for (const key of ['panel_width', 'panel_height']) {
    if (!(key in body)) continue;
    const limit = PANEL_SIZE_LIMITS[key];
    const value = readPanelSize(body[key], limit);
    if (value === undefined) {
      return [400, { error: `弹窗${limit.label}必须是 ${limit.min}–${limit.max} 之间的整数，或 null` }];
    }
    panelPatch[key] = value;
  }
  let targetProject;
  if ('project_id' in body) {
    targetProject = body.project_id === null ? null : Number(body.project_id);
    if (targetProject !== null && !db.projects.some((p) => p.id === targetProject && p.owner_id === req.account.id)) {
      return [404, { error: '目标项目不存在' }];
    }
  }

  if (typeof body.name === 'string') notebook.name = body.name.trim();
  if ('content' in body) notebook.content = body.content;
  Object.assign(notebook, panelPatch);
  // 转为全局（project_id: null）或挂到另一个项目
  if ('project_id' in body) {
    notebook.project_id = targetProject;
    const siblings = db.project_notebooks.filter(
      (n) => n.id !== notebook.id && (n.project_id ?? null) === targetProject,
    );
    notebook.sort_order = siblings.reduce((max, n) => Math.max(max, n.sort_order || 0), 0) + 1;
  }
  notebook.updated_at = now();
  await persist();
  return [200, notebook];
});

route('DELETE', /^\/api\/notebooks\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.project_notebooks.findIndex((n) => n.id === id && n.owner_id === req.account.id);
  if (index < 0) return [404, { error: '记事本不存在或无权删除' }];
  db.project_notebooks.splice(index, 1);
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/notebooks\/arrange$/, async (_m, req) => {
  const { project_id, ids } = await readBody(req);
  if (!db.projects.some((p) => p.id === project_id && p.owner_id === req.account.id)) return [404, { error: '项目不存在' }];
  (ids ?? []).forEach((id, index) => {
    const notebook = db.project_notebooks.find((n) => n.id === id && n.project_id === project_id && n.owner_id === req.account.id);
    if (notebook) notebook.sort_order = index + 1;
  });
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 附件 */

route('POST', /^\/api\/files$/, async (_m, req) => {
  const body = await readBody(req);
  const promptId = Number(body.prompt_id);
  const prompt = db.prompts.find((p) => p.id === promptId && p.owner_id === req.account.id);
  if (!prompt) {
    return [400, { error: '附件必须挂在存在的提示词下' }];
  }
  const file = {
    id: nextId('prompt_files'),
    owner_id: req.account.id,
    prompt_id: promptId,
    name: String(body.name ?? '附件'),
    mime: body.mime ?? null,
    size: Number(body.size ?? 0),
    data: String(body.data ?? ''),
    created_at: now(),
  };
  db.prompt_files.push(file);
  await persist();
  return [200, { id: file.id, name: file.name, size: file.size, mime: file.mime }];
});

route('GET', /^\/api\/files\/(\d+)$/, async (m, req) => {
  const file = db.prompt_files.find((f) => f.id === Number(m[1]) && f.owner_id === req.account.id);
  if (!file) return [404, { error: '附件不存在' }];
  return [200, file];
});

route('DELETE', /^\/api\/files\/(\d+)$/, async (m, req) => {
  const index = db.prompt_files.findIndex((f) => f.id === Number(m[1]) && f.owner_id === req.account.id);
  if (index < 0) return [404, { error: '附件不存在' }];
  db.prompt_files.splice(index, 1);
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 导入 / 导出 / 快照 */

route('GET', /^\/api\/backups$/, async () => {
  let names = [];
  try {
    names = (await readdir(BACKUP_DIR)).filter((n) => SNAPSHOT_NAME.test(n)).sort().reverse();
  } catch {
    names = [];
  }
  const list = [];
  for (const name of names) {
    try {
      const info = await stat(path.join(BACKUP_DIR, name));
      list.push({ name, size: info.size, createdAt: info.mtime.toISOString() });
    } catch {
      /* 跳过读不到的文件 */
    }
  }
  return [200, { dir: BACKUP_DIR, keep: BACKUP_KEEP, items: list }];
});

route('POST', /^\/api\/backups$/, async () => {
  const target = await backupIfNeeded(true);
  if (!target) return [500, { error: '备份失败，请检查客户端数据目录写入权限' }];
  return [200, { created: path.basename(target) }];
});

/** 把导入 / 恢复的数据包放进内存并重算序号（不落盘）；唯一的数据包规范化入口 */
function applyImportedDb(incoming) {
  db = {
    ...structuredClone(EMPTY_DB),
    ...incoming,
    profile: { ...EMPTY_DB.profile, ...(incoming.profile || {}) },
    meta: { ...EMPTY_DB.meta, ...(incoming.meta || {}) },
  };
  db.seq = { ...EMPTY_DB.seq, ...(db.seq || {}) };
  for (const table of ['projects', 'project_groups', 'prompts', 'project_notebooks', 'prompt_files']) {
    const list = Array.isArray(db[table]) ? db[table] : [];
    db[table] = list;
    db.seq[table] = list.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
  }
  normalizeNotebooks(db.project_notebooks);
  normalizePrompts(db.prompts);
  return {
    projects: db.projects.length,
    prompts: db.prompts.length,
    notebooks: db.project_notebooks.length,
    groups: db.project_groups.length,
  };
}

/** 导入写入口：POST /api/import 与宿主 client:confirm-import 共用同一份逻辑 */
export async function importDataPayload(incoming) {
  if (!incoming || !Array.isArray(incoming.projects)) throw new Error('导入数据格式不正确');
  await load();
  // 覆盖前先把当前数据另存一份安全副本，导入错了还能换回来
  if (existsSync(DB_FILE)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await copyFile(DB_FILE, path.join(DATA_DIR, `db.before-import-${stamp}.json`)).catch(() => undefined);
  }
  const counts = applyImportedDb(incoming);
  await persist();
  return { imported: true, counts };
}

/** 当前数据完整快照（等写队列落盘后返回副本）——导出接口与宿主「导出备份」共用 */
export async function getDataSnapshot() {
  await load();
  await writeChain;
  return structuredClone(db);
}

export async function ensureLocalData() {
  await load();
}

route('POST', /^\/api\/backups\/restore$/, async (_m, req) => {
  const body = await readBody(req);
  const name = String(body?.name ?? '');
  if (!SNAPSHOT_NAME.test(name)) return [400, { error: '无效的快照文件名' }];
  const source = path.join(BACKUP_DIR, name);
  if (!existsSync(source)) return [404, { error: `快照不存在：${name}` }];
  let snapshot;
  try {
    snapshot = JSON.parse(await readFile(source, 'utf8'));
  } catch {
    return [400, { error: '快照文件不是合法 JSON' }];
  }
  if (!snapshot || !Array.isArray(snapshot.projects)) return [400, { error: '快照内容不是有效的 AI创作工作栈 数据' }];
  // 覆盖前给当前数据留安全副本（文件名固定前缀，和离线恢复脚本保持一致）
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safety = path.join(DATA_DIR, `db.before-restore-${stamp}.json`);
  if (existsSync(DB_FILE)) await copyFile(DB_FILE, safety);
  const counts = applyImportedDb(snapshot);
  await persist();
  return [200, { restored: true, name, safety: path.basename(safety), counts }];
});

route('GET', /^\/api\/export$/, async () => [200, await getDataSnapshot()]);

route('POST', /^\/api\/import$/, async (_m, req) => {
  const incoming = await readBody(req);
  if (!incoming || !Array.isArray(incoming.projects)) return [400, { error: '导入数据格式不正确' }];
  return [200, await importDataPayload(incoming)];
});

/* ---------------------------------------------------------------- 服务 */

export async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/')) {
    fail(res, 404, 'not found');
    return;
  }
  await load();
  if (!startupBackupDone) {
    startupBackupDone = true;
    void backupIfNeeded(true);
  }
  const publicApi = pathname === '/api/health' || pathname.startsWith('/api/auth/');
  if (!publicApi) {
    const account = accountFromRequest(req);
    if (!account) return fail(res, 401, '请先登录账号');
    req.account = account;
  }
  for (const entry of routes) {
    if (entry.method !== req.method) continue;
    const match = entry.pattern.exec(pathname);
    if (!match) continue;
    try {
      const [status, body] = await entry.handler(match, req);
      send(res, status, body);
    } catch (err) {
      console.error('[local-api]', pathname, err);
      fail(res, 500, err instanceof Error ? err.message : '服务内部错误');
    }
    return;
  }
  fail(res, 404, `未实现的接口：${req.method} ${pathname}`);
}

/**
 * 单独运行（开发模式：Vite 把 /api 与 /host 代理过来）。
 * 生产客户端模式下由 server/local-server.mjs 在同端口直接挂载 handle 与宿主通道，
 * 加上启动密钥与会话 Cookie；这里只绑回环地址，供本机开发用。
 */
export function startLocalApi(port = Number(process.env.PD_API_PORT ?? 42435)) {
  const origin = `http://127.0.0.1:${port}`;
  const hostApi = createHostApi({
    paths: PATHS,
    origin,
    startedAt: new Date().toISOString(),
    getSnapshot: getDataSnapshot,
    importData: importDataPayload,
    quit: () => process.exit(0),
  });
  void load().then(() => backupIfNeeded(true));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', origin);
    if (url.pathname.startsWith('/host/')) {
      void hostApi.handle(req, res);
      return;
    }
    void handle(req, res);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[local-api] ${origin}  (data: ${DB_FILE})`);
  });
  return server;
}

if (process.argv[1] && process.argv[1].endsWith('local-api.mjs')) {
  startLocalApi();
}
