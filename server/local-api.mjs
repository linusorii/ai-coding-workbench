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
import { createHostApi, revealFile } from './host-api.mjs';
import { siteDownloads, DOWNLOAD_TARGETS } from './site-downloads.mjs';
import { randomBytes, randomInt, createHash, scryptSync, timingSafeEqual } from 'node:crypto';

const PATHS = resolveClientPaths();
const DATA_DIR = PATHS.dataDir;
const DB_FILE = PATHS.dbFile;
const BACKUP_DIR = PATHS.backupsDir;
/** 保留最近多少份按天快照：14 份 ≈ 两周，单份不到 2MB，总量可控 */
const BACKUP_KEEP = 14;
const OWNER_ID = 'local';
/** 单个附件上限：粘贴截图/文件按原始字节落盘，不做静默截断 */
const FILE_MAX_BYTES = 20 * 1024 * 1024;
/** 仅栅格图按图片标签处理（可缩略图/原图预览）；svg 等按文件处理 */
const IMAGE_MIME = /^image\/(png|jpeg|webp|gif|bmp|avif)$/i;
const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
  'application/pdf': '.pdf',
};
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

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
  website_groups: [],
  website_collections: [],
  website_links: [],
  /* 全局设置：网站登录态保活（默认间隔分钟数 + 关闭窗口后是否仍后台保活） */
  settings: {
    keepalive: {
      default_interval_minutes: 60,
      tray_background: true,
    },
  },
  project_notebooks: [],
  prompt_files: [],
  accounts: [],
  sessions: [],
  auth_codes: [],
  admin_audit: [],
  /* 共享内容池：用户/平台分享的只读快照（与个人数据完全分离，审核通过后才对用户下发） */
  shared_notebooks: [],
  shared_website_links: [],
  seq: {
    projects: 0,
    project_groups: 0,
    prompts: 0,
    website_groups: 0,
    website_collections: 0,
    website_links: 0,
    project_notebooks: 0,
    prompt_files: 0,
    accounts: 0,
    admin_audit: 0,
    shared_notebooks: 0,
    shared_website_links: 0,
  },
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

/* ------------------------------------------------------------ 网站链接（资源）领域规则 */

const WEBSITE_LOGIN_STATUSES = ['not_logged_in', 'active', 'expired'];
/* 登录态保活：间隔单位分钟，夹在 [5, 1440]，null = 跟随全局默认 */
const KEEPALIVE_MIN_MINUTES = 5;
const KEEPALIVE_MAX_MINUTES = 1440;
const DEFAULT_KEEPALIVE_INTERVAL = 60;
const WEBSITE_KEEPALIVE_RESULTS = ['ok', 'login_required', 'unreachable', 'error'];
const REMOVED_WEBSITE_FIELDS = ['category', 'tags'];
const WEBSITE_URL_LENGTH_MAX = 2048;
const WEBSITE_URL_ERROR = '请输入以 http:// 或 https:// 开头的有效网址';

/** 业务编号：按前缀 + 位数生成下一个未被占用的编号（扫描既有编号，绝不复用） */
function allocatePrefixedCode(taken, prefix, width) {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let max = 0;
  for (const code of taken) {
    const match = pattern.exec(code);
    if (match) max = Math.max(max, Number(match[1]));
  }
  let n = max + 1;
  let code = `${prefix}-${String(n).padStart(width, '0')}`;
  while (taken.has(code)) {
    n += 1;
    code = `${prefix}-${String(n).padStart(width, '0')}`;
  }
  return code;
}

/** 生成带业务前缀的 did（全局唯一，写入时查重） */
function allocatePrefixedDid(taken, prefix) {
  for (;;) {
    const did = `${prefix}_${randomBytes(12).toString('hex')}`;
    if (!taken.has(did)) return did;
  }
}

function normalizeWebsiteUrlServer(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { url: null, error: null };
  if (text.length > WEBSITE_URL_LENGTH_MAX) return { url: null, error: WEBSITE_URL_ERROR };
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text) ? text : `https://${text}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { url: null, error: WEBSITE_URL_ERROR };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { url: null, error: WEBSITE_URL_ERROR };
  if (!parsed.hostname || /\s/.test(candidate)) return { url: null, error: WEBSITE_URL_ERROR };
  const normalized = parsed.toString();
  if (normalized.length > WEBSITE_URL_LENGTH_MAX) return { url: null, error: WEBSITE_URL_ERROR };
  return { url: normalized, error: null };
}

/**
 * 补全旧数据 / 导入包缺的 did、业务编号、枚举、标签、时间戳。
 * did 全局唯一；业务编号集合级 / 账号级唯一；已有合法值不覆盖。
 */
/** 全局设置归一化：保留未知键，只保证 keepalive 两个字段合法 */
function normalizeSettings() {
  const raw = db.settings && typeof db.settings === 'object' ? db.settings : {};
  const k = raw.keepalive && typeof raw.keepalive === 'object' ? raw.keepalive : {};
  const interval = Number(k.default_interval_minutes);
  db.settings = {
    ...raw,
    keepalive: {
      default_interval_minutes:
        Number.isInteger(interval) && interval >= KEEPALIVE_MIN_MINUTES && interval <= KEEPALIVE_MAX_MINUTES
          ? interval
          : DEFAULT_KEEPALIVE_INTERVAL,
      tray_background: typeof k.tray_background === 'boolean' ? k.tray_background : true,
    },
  };
}

function normalizeWebsiteData() {
  const stamp = now();

  const groupDids = new Set();
  const seenGroupCodes = new Set();
  for (const group of db.website_groups) {
    if (!group.created_at) group.created_at = stamp;
    if (!group.updated_at) group.updated_at = group.created_at;
    if (!group.did || groupDids.has(group.did)) group.did = allocatePrefixedDid(groupDids, 'wgrp');
    groupDids.add(group.did);
    const groupCodeKey = `${group.owner_id}|${group.code}`;
    if (!group.code || seenGroupCodes.has(groupCodeKey)) {
      // 只在「其他行的编号」里查重：自身合法编号不得被当成冲突而重排
      const taken = new Set(
        db.website_groups
          .filter((item) => item !== group && item.owner_id === group.owner_id && item.code)
          .map((item) => item.code),
      );
      group.code = allocatePrefixedCode(taken, 'WG', 4);
    }
    seenGroupCodes.add(`${group.owner_id}|${group.code}`);
    if (typeof group.name !== 'string') group.name = String(group.name ?? '').trim();
    if (!Number.isFinite(Number(group.sort_order))) group.sort_order = 0;
  }

  const collectionDids = new Set();
  const seenCollectionCodes = new Set();
  for (const collection of db.website_collections) {
    if (!collection.created_at) collection.created_at = stamp;
    if (!collection.updated_at) collection.updated_at = collection.created_at;
    if (!collection.did || collectionDids.has(collection.did)) {
      collection.did = allocatePrefixedDid(collectionDids, 'wcol');
    }
    collectionDids.add(collection.did);
    const collectionCodeKey = `${collection.owner_id}|${collection.code}`;
    if (!collection.code || seenCollectionCodes.has(collectionCodeKey)) {
      const taken = new Set(
        db.website_collections
          .filter((item) => item !== collection && item.owner_id === collection.owner_id && item.code)
          .map((item) => item.code),
      );
      collection.code = allocatePrefixedCode(taken, 'WC', 4);
    }
    seenCollectionCodes.add(`${collection.owner_id}|${collection.code}`);
    if (!('description' in collection)) collection.description = null;
    if (!('group_id' in collection)) collection.group_id = null;
    if (!Number.isFinite(Number(collection.sort_order))) collection.sort_order = 0;
  }

  const linkDids = new Set();
  const seenLinkCodes = new Set();
  for (const link of db.website_links) {
    if (!link.created_at) link.created_at = stamp;
    if (!link.updated_at) link.updated_at = link.created_at;
    if (!link.did || linkDids.has(link.did)) link.did = allocatePrefixedDid(linkDids, 'wlnk');
    linkDids.add(link.did);
    // collection_id = null 表示「常用网站链接」（不归属任何集合，与全局记事本同构）
    if (!('collection_id' in link)) link.collection_id = null;
    const linkCodeKey = `${link.owner_id}|${link.collection_id ?? 'common'}|${link.code}`;
    if (!link.code || seenLinkCodes.has(linkCodeKey)) {
      const taken = new Set(
        db.website_links
          .filter(
            (item) =>
              item !== link &&
              item.owner_id === link.owner_id &&
              (item.collection_id ?? null) === (link.collection_id ?? null) &&
              item.code,
          )
          .map((item) => item.code),
      );
      link.code = allocatePrefixedCode(taken, 'WL', 4);
    }
    seenLinkCodes.add(`${link.owner_id}|${link.collection_id ?? 'common'}|${link.code}`);
    if (!WEBSITE_LOGIN_STATUSES.includes(link.login_status)) link.login_status = 'not_logged_in';
    if (!('name' in link)) link.name = null;
    // 分类 / 标签字段已彻底移除：历史数据（db.json / 导入包）加载时清理残留键
    for (const field of REMOVED_WEBSITE_FIELDS) delete link[field];
    if (link.url !== null && link.url !== undefined) {
      const parsed = normalizeWebsiteUrlServer(link.url);
      link.url = parsed.error ? null : parsed.url;
    } else {
      link.url = null;
    }
    if (!('username' in link)) link.username = null;
    if (!('password' in link)) link.password = null;
    if (typeof link.keepalive_enabled !== 'boolean') link.keepalive_enabled = false;
    if (
      !Number.isInteger(link.keepalive_interval_minutes) ||
      link.keepalive_interval_minutes < KEEPALIVE_MIN_MINUTES ||
      link.keepalive_interval_minutes > KEEPALIVE_MAX_MINUTES
    ) {
      link.keepalive_interval_minutes = null;
    }
    if (!('keepalive_last_at' in link)) link.keepalive_last_at = null;
    if (!WEBSITE_KEEPALIVE_RESULTS.includes(link.keepalive_last_result)) link.keepalive_last_result = null;
    if (!Number.isFinite(Number(link.sort_order))) link.sort_order = 0;
  }
}

/* ------------------------------------------------------------ 共享内容池（审核 + 快照）
 * 两个集合（shared_notebooks / shared_website_links）是可被所有登录用户读取的公共池：
 *   · 分享 = 服务端读取原记录生成独立快照（复制而非引用；记事本内附件物化为自包含内容）；
 *   · 审核 = 总后台控制 review_status，只有 approved 对用户端下发；
 *   · 同步 = 用户端按 since 游标增量拉取（含非 approved 墓碑，用于移除下架的共享项）。
 */

const SHARED_REVIEW_STATUSES = ['pending', 'approved', 'invalid', 'disputed', 'deleted'];
const SHARED_SOURCE_KINDS = ['user', 'platform'];
const SHARED_SCOPES = ['global', 'project', 'platform'];
const SHARED_NOTEBOOK_CODE_PREFIX = 'SN';
const SHARED_LINK_CODE_PREFIX = 'SL';
/** 分享快照（含物化后的内联图片）上限：既保护 db.json 体积，也保护同步请求 */
const SHARED_CONTENT_MAX_BYTES = 16 * 1024 * 1024;

function normalizeSharedData() {
  const stamp = now();

  const notebookDids = new Set();
  const notebookCodes = new Set();
  for (const row of db.shared_notebooks) {
    if (!row.created_at) row.created_at = stamp;
    if (!row.updated_at) row.updated_at = row.created_at;
    if (!row.did || notebookDids.has(row.did)) row.did = allocatePrefixedDid(notebookDids, 'shnb');
    notebookDids.add(row.did);
    if (!row.code || notebookCodes.has(row.code)) {
      row.code = allocatePrefixedCode(notebookCodes, SHARED_NOTEBOOK_CODE_PREFIX, 4);
    }
    notebookCodes.add(row.code);
    if (!SHARED_SOURCE_KINDS.includes(row.source_kind)) row.source_kind = 'user';
    if (!SHARED_REVIEW_STATUSES.includes(row.review_status)) row.review_status = 'pending';
    if (typeof row.name !== 'string' || !row.name.trim()) row.name = '未命名记事本';
    if (typeof row.content !== 'string') row.content = row.content == null ? '' : String(row.content);
    if (!SHARED_SCOPES.includes(row.source_scope)) {
      row.source_scope = row.source_kind === 'platform' ? 'platform' : row.source_project_id ? 'project' : 'global';
    }
    for (const key of [
      'source_owner_id',
      'source_owner_name',
      'source_owner_email',
      'source_notebook_id',
      'source_project_id',
      'source_context',
      'reviewed_by',
      'reviewed_at',
    ]) {
      if (!(key in row)) row[key] = null;
    }
  }

  const linkDids = new Set();
  const linkCodes = new Set();
  for (const row of db.shared_website_links) {
    if (!row.created_at) row.created_at = stamp;
    if (!row.updated_at) row.updated_at = row.created_at;
    if (!row.did || linkDids.has(row.did)) row.did = allocatePrefixedDid(linkDids, 'shwl');
    linkDids.add(row.did);
    if (!row.code || linkCodes.has(row.code)) {
      row.code = allocatePrefixedCode(linkCodes, SHARED_LINK_CODE_PREFIX, 4);
    }
    linkCodes.add(row.code);
    if (!SHARED_SOURCE_KINDS.includes(row.source_kind)) row.source_kind = 'user';
    if (!SHARED_REVIEW_STATUSES.includes(row.review_status)) row.review_status = 'pending';
    if (!WEBSITE_LOGIN_STATUSES.includes(row.login_status)) row.login_status = 'not_logged_in';
    if (!('name' in row)) row.name = null;
    if (!('url' in row)) row.url = null;
    /* 凭据只属于用户的个人网站链接：共享池快照不携带账号密码（历史残留键在此清除） */
    delete row.username;
    delete row.password;
    for (const key of [
      'source_owner_id',
      'source_owner_name',
      'source_owner_email',
      'source_collection_id',
      'source_collection_name',
      'reviewed_by',
      'reviewed_at',
    ]) {
      if (!(key in row)) row[key] = null;
    }
  }
}

/** 用户端下发的共享行不暴露分享者邮箱（仅总后台可见） */
function publicSharedRow(row) {
  const { source_owner_email: _email, ...rest } = row;
  return rest;
}

function sortSharedRows(rows) {
  return [...rows].sort((a, b) => {
    const at = String(a.updated_at || '');
    const bt = String(b.updated_at || '');
    if (at !== bt) return at > bt ? -1 : 1;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  });
}

function decodeHtmlEntities(value) {
  return String(value ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function readAttachmentBuffer(file) {
  if (!file) return null;
  if (file.data) {
    try {
      return Buffer.from(String(file.data), 'base64');
    } catch {
      return null;
    }
  }
  const abs = resolveDataPath(file.storage_path);
  if (!abs || !existsSync(abs)) return null;
  try {
    return await readFile(abs);
  } catch {
    return null;
  }
}

/** 记事本快照物化：附件引用 → 自包含内容（图片内联 data URL；非图片 → 文件名文本） */
async function materializeSharedNotebookContent(ownerId, html) {
  let out = String(html ?? '');
  const replacementFor = async (fileId, fallbackName) => {
    const file = db.prompt_files.find((item) => item.id === Number(fileId) && item.owner_id === ownerId);
    const name = (file && file.name) || fallbackName || '附件';
    if (!file || !IMAGE_MIME.test(String(file.mime || ''))) return escapeHtml(name);
    const buffer = await readAttachmentBuffer(file);
    if (!buffer) return escapeHtml(name);
    return `<img src="data:${file.mime};base64,${buffer.toString('base64')}" alt="${escapeHtml(name)}">`;
  };

  const anchorRe = /<a\b[^>]*\bdata-attachment\b[^>]*>[\s\S]*?<\/a>/gi;
  for (const match of [...out.matchAll(anchorRe)]) {
    const tag = match[0];
    const fileMatch = /\bdata-file="(\d+)"/i.exec(tag);
    if (!fileMatch) continue;
    const nameMatch = /\bdata-name="([^"]*)"/i.exec(tag);
    const textMatch = />([\s\S]*?)<\/a>/i.exec(tag);
    const fallback = decodeHtmlEntities(nameMatch ? nameMatch[1] : (textMatch ? textMatch[1] : '')).trim() || '附件';
    const replacement = await replacementFor(fileMatch[1], fallback);
    out = out.split(tag).join(replacement);
  }

  const legacyImgRe = /<img\b[^>]*\bsrc="\/api\/files\/(\d+)\/raw"[^>]*>/gi;
  for (const match of [...out.matchAll(legacyImgRe)]) {
    const tag = match[0];
    const altMatch = /\balt="([^"]*)"/i.exec(tag);
    const replacement = await replacementFor(match[1], decodeHtmlEntities(altMatch ? altMatch[1] : '') || '附件');
    out = out.split(tag).join(replacement);
  }

  if (Buffer.byteLength(out, 'utf8') > SHARED_CONTENT_MAX_BYTES) {
    throw Object.assign(new Error('记事本内附件过大，无法分享（含图片快照上限 16MB）'), { statusCode: 400 });
  }
  return out;
}

/** 是否有可分享内容（文字 / 表格 / 图片 / 附件都算），纯空白或空段落不算 */
function hasShareableNotebookContent(content) {
  const html = String(content ?? '');
  if (/\bdata-attachment\b/i.test(html)) return true;
  if (/<img\b/i.test(html)) return true;
  const bare = decodeHtmlEntities(html.replace(/<[^>]*>/g, '')).replace(/\u00a0/g, ' ').trim();
  return bare.length > 0;
}

function validReviewStatus(value) {
  return SHARED_REVIEW_STATUSES.includes(value);
}

/* ------------------------------------------------------------ 附件存储（项目文件夹）
 * 文件本体落在 `<dataDir>/projects/<projectId>/files/`（全局记事本在 `<dataDir>/global/files/`），
 * db.json 的 prompt_files 只保存元数据（did / 业务编号 / 存储路径 / 时间戳）。
 * 旧版 base64 记录在加载或导入时物化为磁盘文件，导出快照时再把内容内嵌回 data，保证备份完整。
 */

const fileKind = (mime) => (IMAGE_MIME.test(String(mime || '')) ? 'image' : 'file');

function folderForProject(projectId) {
  return projectId === null || projectId === undefined ? 'global/files' : `projects/${projectId}/files`;
}

function folderAbs(folder) {
  return path.join(DATA_DIR, ...String(folder).split('/'));
}

/** 只允许 dataDir 之内的相对路径，防止路径穿越 */
function resolveDataPath(relative) {
  if (!relative) return null;
  const root = path.resolve(DATA_DIR);
  const abs = path.resolve(root, ...String(relative).split('/'));
  return abs.startsWith(root + path.sep) ? abs : null;
}

function stampForName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function extensionForMime(mime) {
  return MIME_EXT[String(mime || '').toLowerCase()] ?? '';
}

/** 清洗成安全的单段文件名：去掉路径、控制字符、Windows 非法字符与尾随点/空格 */
function sanitizeFileName(raw, fallback = '粘贴文件') {
  let name = String(raw ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  name = name.replace(/[. ]+$/g, '');
  if (!name || name === '.' || name === '..') name = fallback;
  if (WINDOWS_RESERVED_NAME.test(name)) name = `_${name}`;
  if (name.length > 120) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = `${name.slice(0, 120 - ext.length)}${ext}`;
  }
  return name || fallback;
}

function splitFileName(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

function fileFolderOf(file) {
  if (file.storage_path) {
    const index = file.storage_path.lastIndexOf('/');
    return index >= 0 ? file.storage_path.slice(0, index) : '';
  }
  return file.folder || folderForProject(file.project_id ?? null);
}

function newDid(taken) {
  for (;;) {
    const did = `fil_${randomBytes(12).toString('hex')}`;
    if (!taken.has(did)) return did;
  }
}

/** 业务编号：优先由记录 id 派生 PF-000001，冲突时向后顺延；绝不复用已存在的编号 */
function allocateFileCode(taken, id) {
  let n = Math.max(1, Number(id) || 1);
  let code = `PF-${String(n).padStart(6, '0')}`;
  while (taken.has(code)) {
    n += 1;
    code = `PF-${String(n).padStart(6, '0')}`;
  }
  return code;
}

function fileMeta(file) {
  const folder = fileFolderOf(file);
  return {
    id: file.id,
    did: file.did,
    code: file.code,
    owner_id: file.owner_id,
    project_id: file.project_id ?? null,
    prompt_id: file.prompt_id ?? null,
    notebook_id: file.notebook_id ?? null,
    name: file.name,
    mime: file.mime || 'application/octet-stream',
    size: Number(file.size) || 0,
    kind: file.kind || fileKind(file.mime),
    folder,
    storage_path: file.storage_path || '',
    url: `/api/files/${file.id}/raw`,
    created_at: file.created_at,
    updated_at: file.updated_at || file.created_at,
  };
}

/** 为旧数据 / 导入数据补齐附件元数据；已有的合法 did / 业务编号不覆盖 */
function normalizeFiles(list) {
  const dids = new Set();
  const codes = new Set();
  for (const file of list) {
    if (!file.created_at) file.created_at = now();
    if (!file.updated_at) file.updated_at = file.created_at;
    if (!file.mime) file.mime = 'application/octet-stream';
    if (!file.kind) file.kind = fileKind(file.mime);
    if (!('prompt_id' in file)) file.prompt_id = null;
    if (!('notebook_id' in file)) file.notebook_id = null;
    if (!('project_id' in file)) {
      const prompt = db.prompts.find((p) => p.id === file.prompt_id);
      const notebook = db.project_notebooks.find((n) => n.id === file.notebook_id);
      file.project_id = prompt ? prompt.project_id : notebook ? (notebook.project_id ?? null) : null;
    }
    if (!('folder' in file) && file.storage_path) {
      const index = file.storage_path.lastIndexOf('/');
      file.folder = index >= 0 ? file.storage_path.slice(0, index) : '';
    }
    if (!file.did || dids.has(file.did)) file.did = newDid(dids);
    dids.add(file.did);
    if (!file.code || codes.has(file.code)) file.code = allocateFileCode(codes, file.id);
    codes.add(file.code);
  }
}

/** 在指定文件夹内找一个不冲突的存储名并写入（wx 原子占位，避免并发同名覆盖） */
async function writeUniqueFile(folder, desiredName, buffer) {
  const dir = folderAbs(folder);
  await mkdir(dir, { recursive: true });
  const taken = new Set(
    db.prompt_files
      .filter((file) => (file.storage_path ? fileFolderOf(file) === folder : false))
      .map((file) => path.basename(file.storage_path)),
  );
  const [base, ext] = splitFileName(desiredName);
  for (let attempt = 1; ; attempt += 1) {
    const candidate = attempt === 1 ? desiredName : `${base} (${attempt})${ext}`;
    if (taken.has(candidate)) continue;
    try {
      await writeFile(path.join(dir, candidate), buffer, { flag: 'wx' });
      return candidate;
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
  }
}

/** 把 prompt_files 里旧版 / 导入快照内嵌的 base64 物化为磁盘文件；失败则保留 data 不丢内容 */
async function materializeFileData() {
  let changed = false;
  for (const file of db.prompt_files) {
    if (!file.data) continue;
    try {
      const buffer = Buffer.from(String(file.data), 'base64');
      const existingAbs = resolveDataPath(file.storage_path);
      if (existingAbs) {
        // 快照内嵌的 data 是导出时的权威内容：文件缺失时重建，内容不一致时以快照为准覆盖
        let needsWrite = !existsSync(existingAbs);
        if (!needsWrite) {
          try {
            needsWrite = !(await readFile(existingAbs)).equals(buffer);
          } catch {
            needsWrite = true;
          }
        }
        if (needsWrite) {
          await mkdir(path.dirname(existingAbs), { recursive: true });
          await writeFile(existingAbs, buffer);
        }
        file.name = path.basename(existingAbs);
      } else {
        const folder = folderForProject(file.project_id ?? null);
        const desired = sanitizeFileName(file.name || `附件-${file.id}`, `附件-${file.id}`);
        const storedName = await writeUniqueFile(folder, desired, buffer);
        file.folder = folder;
        file.storage_path = `${folder}/${storedName}`;
        file.name = storedName;
      }
      file.size = buffer.length;
      if (!file.kind) file.kind = fileKind(file.mime);
      if (!file.updated_at) file.updated_at = now();
      delete file.data;
      changed = true;
    } catch (err) {
      console.error('[local-api] 附件物化失败', file.id, err);
    }
  }
  return changed;
}

async function unlinkStoredFile(file) {
  if (!file.storage_path) return;
  if (db.prompt_files.some((other) => other.id !== file.id && other.storage_path === file.storage_path)) return;
  const abs = resolveDataPath(file.storage_path);
  if (!abs) return;
  await rm(abs, { force: true }).catch(() => undefined);
}

/** 移除满足条件的附件记录并清理磁盘文件（引用同一路径的记录仍存在时保留文件） */
async function removeFileRecordsWhere(predicate) {
  const removed = [];
  db.prompt_files = db.prompt_files.filter((file) => {
    if (!predicate(file)) return true;
    removed.push(file);
    return false;
  });
  for (const file of removed) await unlinkStoredFile(file);
  return removed.length;
}

function readBinaryBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('文件超过上限');
        error.code = 'TOO_LARGE';
        reject(error);
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function load() {
  if (db) return db;
  const migrated = migrateLegacyData(PATHS);
  if (migrated.migrated) {
    console.log(`[local-api] 已把仓库遗留数据复制到客户端数据目录：${migrated.to}（源文件保留）`);
  }
  let normalizedChanged = false;
  try {
    const raw = await readFile(DB_FILE, 'utf8');
    db = JSON.parse(raw);
    // 兼容旧文件缺字段的情况
    db.seq = { ...EMPTY_DB.seq, ...(db.seq || {}) };
    for (const key of [
      'projects',
      'project_groups',
      'prompts',
      'website_groups',
      'website_collections',
      'website_links',
      'project_notebooks',
      'prompt_files',
      'accounts',
      'sessions',
      'auth_codes',
      'admin_audit',
      'shared_notebooks',
      'shared_website_links',
    ]) {
      if (!Array.isArray(db[key])) db[key] = [];
    }
    const beforeNormalize = JSON.stringify({
      accounts: db.accounts,
      sessions: db.sessions,
      sharedWebsiteLinks: db.shared_website_links,
    });
    normalizeNotebooks(db.project_notebooks);
    normalizePrompts(db.prompts);
    normalizeWebsiteData();
    normalizeSharedData();
    normalizeAccounts();
    normalizedChanged =
      beforeNormalize !==
      JSON.stringify({
        accounts: db.accounts,
        sessions: db.sessions,
        sharedWebsiteLinks: db.shared_website_links,
      });
    for (const table of ['shared_notebooks', 'shared_website_links']) {
      db.seq[table] = Math.max(
        Number(db.seq[table]) || 0,
        ...db[table].map((row) => Number(row.id) || 0),
        0,
      );
    }
    normalizeSettings();
    if (!db.profile) db.profile = { ...EMPTY_DB.profile };
  } catch {
    db = structuredClone(EMPTY_DB);
    await persist();
  }
  normalizeFiles(db.prompt_files);
  const maxFileId = db.prompt_files.reduce((max, file) => Math.max(max, Number(file.id) || 0), 0);
  db.seq.prompt_files = Math.max(Number(db.seq.prompt_files) || 0, maxFileId);
  if ((await materializeFileData()) || normalizedChanged) await persist();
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
/** 内置平台总后台登录账号（邮箱或手机号均可登录，同一账号） */
/**
 * 可选：为「全新实例」预置一个可登录的后台管理员（仅云端/自建部署用环境变量配置）。
 *
 * **代码里不允许出现任何具体人的身份**：桌面客户端是单用户本机应用，用户自己第一个
 * 登录的账号就是数据主人；历史上这里硬编码了平台方的邮箱/手机/密码，导致
 *   ① 每个新安装首次启动就带上了同一个人的身份；
 *   ② 每次启动还会把数据主人改写成那个人（见 normalizeAccounts 的旧实现）。
 */
const SEED_ADMIN_EMAIL = (process.env.PD_ADMIN_EMAIL ?? '').trim();
const SEED_ADMIN_PHONE = (process.env.PD_ADMIN_PHONE ?? '').trim();
const SEED_ADMIN_PASSWORD = process.env.PD_ADMIN_PASSWORD ?? '';
const SEED_ADMIN_NAME = (process.env.PD_ADMIN_NAME ?? '').trim() || '平台管理员';

const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

/** 密码只保存 scrypt 哈希，db.json 与接口响应都不出现明文 */
function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  if (!saltHex || !hashHex) return false;
  try {
    const actual = scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
    const expected = Buffer.from(hashHex, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * 本机工作区数据归属：账号在本地私有表里拥有的行数。
 * 用于把内置管理员身份绑定到已有本地数据的主人，避免出现「管理员登录后看不到本机数据」。
 */
/**
 * 本机是否已经有任何业务数据（用于区分「全新实例」与「旧版数据升级」）。
 * 只有后者才需要一个占位管理员来接管数据。
 */
function hasAnyBusinessData() {
  for (const key of [
    'projects',
    'project_groups',
    'prompts',
    'project_notebooks',
    'prompt_files',
    'website_groups',
    'website_collections',
    'website_links',
  ]) {
    if ((db[key] ?? []).length > 0) return true;
  }
  return false;
}

function accountDataCount(ownerId) {
  let count = 0;
  for (const key of [
    'projects',
    'project_groups',
    'prompts',
    'project_notebooks',
    'prompt_files',
    'website_groups',
    'website_collections',
    'website_links',
  ]) {
    for (const row of db[key] ?? []) {
      if (row.owner_id === ownerId) count += 1;
    }
  }
  return count;
}

/** 本机账号是否已经建立过工作区（已有人类账号，或已有数据归属到某个现役账号） */
function hasWorkspaceIdentity() {
  if (db.accounts.some((account) => !account.builtin)) return true;
  const ids = new Set(db.accounts.map((account) => account.id));
  for (const key of ['projects', 'project_groups', 'prompts', 'project_notebooks', 'prompt_files', 'website_groups', 'website_collections', 'website_links']) {
    if ((db[key] ?? []).some((row) => row.owner_id && ids.has(row.owner_id))) return true;
  }
  return false;
}

/**
 * 账号归一化 + 内置管理员账号兜底：
 *   · 老账号补齐 phone / password_hash / login_email 字段（空值，不伪造密码）；
 *   · 确保总后台管理员账号存在且可用指定账号（邮箱或手机号）与密码登录；
 *   · **绑定本地工作区主人**：若已有一个账号拥有本机私有数据，而内置管理员还是空账号
 *     （v0.14.6 自动创建的空壳账号），把管理员身份并入该数据主人：迁移会话 → 删除空壳账号
 *     → 绑定手机号 / 密码 / 登录邮箱。这样升级后用户直接用管理员账号登录即可看到本地数据，
 *     原先通过 Google / Microsoft 本机登录的会话与数据也保持连续。
 *   · 启动、导入、恢复快照后都走同一入口，保证配置不会因导入而丢失。
 */
function normalizeAccounts() {
  const stamp = now();
  for (const account of db.accounts) {
    if (!account.created_at) account.created_at = stamp;
    if (!account.updated_at) account.updated_at = account.created_at;
    if (!('phone' in account)) account.phone = null;
    if (!('password_hash' in account)) account.password_hash = null;
    if (!('login_email' in account)) account.login_email = null;
  }

  /* 结构管理员：已标记 is_admin 的账号优先；否则按部署配置的种子身份匹配 */
  let admin = db.accounts.find((account) => account.is_admin);
  if (!admin && SEED_ADMIN_EMAIL) {
    const key = SEED_ADMIN_EMAIL.toLowerCase();
    admin = db.accounts.find(
      (account) =>
        String(account.email ?? '').toLowerCase() === key ||
        String(account.login_email ?? '').toLowerCase() === key ||
        (SEED_ADMIN_PHONE !== '' && String(account.phone ?? '') === SEED_ADMIN_PHONE),
    );
  }

  /* 空壳管理员（无本地数据）并入唯一的数据主人：迁移会话后删除空壳，身份与数据合一 */
  if (admin && accountDataCount(admin.id) === 0) {
    const dataOwners = db.accounts.filter(
      (account) => account !== admin && !account.builtin && accountDataCount(account.id) > 0,
    );
    if (dataOwners.length === 1) {
      const target = dataOwners[0];
      for (const session of db.sessions) {
        if (session.account_id === admin.id) session.account_id = target.id;
      }
      db.accounts = db.accounts.filter((account) => account !== admin);
      admin = target;
    }
  }

  /* 还没有管理员匹配：若本机只有唯一数据主人，直接绑定它，不另起空壳账号 */
  if (!admin) {
    const dataOwners = db.accounts.filter((account) => accountDataCount(account.id) > 0);
    if (dataOwners.length === 1) admin = dataOwners[0];
  }

  /**
   * 全新实例（无账号、无业务数据）**不预建任何账号**：
   * 首个登录的人由 makeAccount(isFirst) 自然成为管理员与数据主人。
   * 预建「无主管理员」会让真正登录的人拿不到 is_admin，也会让空库天生带上别人身份。
   */
  if (!admin && db.accounts.length === 0 && !hasAnyBusinessData()) return;

  /* 有业务数据却没有任何账号（旧版单机数据升级）：建一个**无凭据**的占位管理员接管数据 */
  if (!admin) {
    let seq = nextId('accounts');
    while (db.accounts.some((account) => account.id === `u${seq}`)) seq = nextId('accounts');
    admin = {
      id: `u${seq}`,
      seq,
      email: SEED_ADMIN_EMAIL || null,
      login_email: null,
      phone: SEED_ADMIN_PHONE || null,
      name: SEED_ADMIN_NAME,
      provider: 'local',
      status: 'active',
      is_admin: true,
      builtin: true,
      password_hash: SEED_ADMIN_PASSWORD ? hashPassword(SEED_ADMIN_PASSWORD) : null,
      created_at: stamp,
      updated_at: stamp,
      last_login_at: null,
    };
    db.accounts.push(admin);
  }

  /**
   * 只补结构，**绝不改写身份**：邮箱、手机、名字、密码属于用户，代码不得覆盖。
   * 旧实现在这里把数据主人强行改成平台方身份，是「每个安装都显示同一个人」的直接原因。
   */
  if (!admin.is_admin || admin.status !== 'active') {
    admin.is_admin = true;
    admin.status = 'active';
    admin.updated_at = stamp;
  }

  /**
   * 凭据补空（只在部署期显式配置 `PD_ADMIN_PASSWORD` 时生效）。
   *
   * 场景：云端种子里的管理员是**身份锚点**，本身可以没有 password_hash —— 这样从种子起的新沙箱
   * 只能靠邮箱验证码登录，密码登录恒 401。而部署期配置原先只作用于「无管理员 + 有业务数据」的
   * 旧库升级分支，对「种子里已有管理员记录」是空转：env 配了也不会生效。
   *
   * 规则：**只补空，绝不覆盖**。已有哈希说明密码由该账号自己设定过，部署配置不得冲掉它；
   * 未配置时整段不执行，代码里依旧不出现任何具体人的身份。
   */
  if (SEED_ADMIN_PASSWORD && !admin.password_hash) {
    admin.password_hash = hashPassword(SEED_ADMIN_PASSWORD);
    admin.updated_at = stamp;
  }
}

function publicAccount(account) {
  return {
    id: account.id,
    seq: account.seq,
    email: account.email,
    login_email: account.login_email ?? null,
    phone: account.phone ?? null,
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

/** 首个账号接管旧版单机数据（此前没有 owner 隔离）：只在数据尚未归属任何现役账号时执行 */
function claimLegacyData(account) {
  const accountIds = new Set(db.accounts.map((item) => item.id));
  const alreadyOwned = [
    'projects',
    'project_groups',
    'prompts',
    'project_notebooks',
    'prompt_files',
    'website_groups',
    'website_collections',
    'website_links',
  ].some((key) =>
    (db[key] ?? []).some((row) => row.owner_id && row.owner_id !== account.id && accountIds.has(row.owner_id)),
  );
  if (alreadyOwned) return;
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
    login_email: null,
    phone: null,
    name,
    provider,
    status: 'active',
    is_admin: Boolean(isFirst),
    password_hash: null,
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

/**
 * 倒序（键值大的在前）。提示词与网站链接两张表统一用「sort_order 越大越靠前」：
 * 新建时取 max+1 即落在最上方，调序时把视觉顺序换算成 n-1 的递减编号，序号列自然从大到小。
 */
const sortByDesc = (arr, ...keys) => {
  const list = [...arr];
  list.sort((a, b) => {
    for (const key of keys) {
      const av = a[key] ?? 0;
      const bv = b[key] ?? 0;
      if (av === bv) continue;
      return av > bv ? -1 : 1;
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

function withWebsiteCollectionCounts(collection) {
  const count = db.website_links.filter((link) => link.collection_id === collection.id).length;
  return { ...collection, links: [{ count }] };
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
function send(res, status, payload, headers) {
  if (Buffer.isBuffer(payload)) {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
    res.end(payload);
    return;
  }
  const body = payload === undefined ? '' : JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

const fail = (res, status, message) => send(res, status, { error: message });

/** 路由表：`方法 路径模式` → 处理函数（返回 [状态码, 响应体]） */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

/** 健康检查：唯一无需启动密钥的接口，只暴露应用标识与版本（供单实例探测） */
route('GET', /^\/api\/health$/, async () => [200, { ok: true, app: 'promptdesk', version: PATHS.version }]);

/* ---------------------------------------------------------------- 官网下载（公开） */
/**
 * 官网落地页用的客户端下载信息：跟随 GitHub 最新 Release（最新 tag）。
 * 与账号无关、无需登录；数据源解析与缓存在 server/site-downloads.mjs。
 */
route('GET', /^\/api\/site\/downloads$/, async () => {
  try {
    const data = await siteDownloads.getLatest();
    return [200, { ok: true, ...data }];
  } catch {
    return [503, { ok: false, error: '暂时无法获取 GitHub 最新版本信息' }];
  }
});

/**
 * 点击下载 → 302 到 GitHub Release 资产直链。
 * 最终响应带 Content-Disposition: attachment，浏览器直接保存文件，不会落到 GitHub 页面。
 */
route('GET', /^\/api\/site\/download\/([a-z0-9-]+)$/, async (match) => {
  const target = match[1];
  if (!DOWNLOAD_TARGETS.includes(target)) return [404, { ok: false, error: '未知的下载目标' }];
  try {
    const asset = await siteDownloads.resolve(target);
    if (!asset) return [404, { ok: false, error: '最新版本中没有该平台的安装包' }];
    return [302, undefined, { Location: asset.url }];
  } catch {
    return [503, { ok: false, error: '暂时无法获取 GitHub 最新版本信息' }];
  }
});

/* ---------------------------------------------------------------- 登录（本机账号） */

route('POST', /^\/api\/auth\/password$/, async (_m, req) => {
  const body = await readBody(req);
  const accountKey = String(body.account ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  if (!accountKey || !password) return [400, { error: '请填写账号与密码' }];
  const account = db.accounts.find(
    (item) =>
      String(item.email ?? '').toLowerCase() === accountKey ||
      String(item.login_email ?? '').toLowerCase() === accountKey ||
      String(item.phone ?? '') === accountKey ||
      String(item.id ?? '').toLowerCase() === accountKey,
  );
  if (!account || !account.password_hash || !verifyPassword(password, account.password_hash)) {
    return [401, { error: '账号或密码不正确' }];
  }
  if (account.status !== 'active') return [403, { error: '该账号已被管理员停用，请联系管理员' }];
  account.last_login_at = now();
  account.updated_at = now();
  const token = createSession(account);
  await persist();
  return [200, { token, account: publicAccount(account), profile: accountProfile(account) }];
});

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
      isFirst: !hasWorkspaceIdentity(),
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
      isFirst: !hasWorkspaceIdentity(),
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

/* ---------------------------------------------------------------- 总后台：共享内容管理 */

function readSharedNotebookInput(body, { requireAll = false } = {}) {
  const patch = {};
  if (requireAll || 'name' in body) {
    const name = String(body.name ?? '').trim();
    if (!name) return { error: '共享记事本名称不能为空' };
    if (name.length > 200) return { error: '共享记事本名称不能超过 200 个字符' };
    patch.name = name;
  }
  if (requireAll || 'content' in body) {
    if (typeof body.content !== 'string') return { error: '共享记事本内容格式不正确' };
    if (!hasShareableNotebookContent(body.content)) return { error: '共享记事本内容不能为空' };
    if (Buffer.byteLength(body.content, 'utf8') > SHARED_CONTENT_MAX_BYTES) {
      return { error: '共享记事本内容过大（上限 16MB）' };
    }
    patch.content = body.content;
  }
  return { patch };
}

route('GET', /^\/api\/admin\/shared-notebooks$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  return [200, sortSharedRows(db.shared_notebooks.filter((row) => row.review_status !== 'deleted'))];
});

route('POST', /^\/api\/admin\/shared-notebooks$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const body = await readBody(req);
  const input = readSharedNotebookInput(body, { requireAll: true });
  if (input.error) return [400, { error: input.error }];
  const takenCodes = new Set(db.shared_notebooks.map((row) => row.code).filter(Boolean));
  const takenDids = new Set(db.shared_notebooks.map((row) => row.did).filter(Boolean));
  const stamp = now();
  const shared = {
    id: nextId('shared_notebooks'),
    did: allocatePrefixedDid(takenDids, 'shnb'),
    code: allocatePrefixedCode(takenCodes, SHARED_NOTEBOOK_CODE_PREFIX, 4),
    name: input.patch.name,
    content: input.patch.content,
    source_kind: 'platform',
    source_owner_id: 'platform',
    source_owner_name: req.account.name || '平台管理员',
    source_owner_email: req.account.email,
    source_notebook_id: null,
    source_project_id: null,
    source_scope: 'platform',
    source_context: '平台分享',
    review_status: 'approved',
    reviewed_by: req.account.id,
    reviewed_at: stamp,
    created_at: stamp,
    updated_at: stamp,
  };
  db.shared_notebooks.push(shared);
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name || req.account.email,
    action: 'shared_notebook.create_platform',
    target: shared.code,
    detail: { name: shared.name },
    created_at: stamp,
  });
  await persist();
  return [200, shared];
});

route('PATCH', /^\/api\/admin\/shared-notebooks\/(\d+)$/, async (m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const row = db.shared_notebooks.find((item) => item.id === Number(m[1]));
  if (!row || row.review_status === 'deleted') return [404, { error: '共享记事本不存在' }];
  const body = await readBody(req);
  const input = readSharedNotebookInput(body);
  if (input.error) return [400, { error: input.error }];
  const patch = { ...input.patch };
  if ('review_status' in body) {
    if (!validReviewStatus(body.review_status)) {
      return [400, { error: `审核状态不合法，可选值：${SHARED_REVIEW_STATUSES.join(' / ')}` }];
    }
    patch.review_status = body.review_status;
  }
  if (!Object.keys(patch).length) return [400, { error: '没有可更新的字段' }];
  const stamp = now();
  if ('review_status' in patch) {
    row.reviewed_by = req.account.id;
    row.reviewed_at = stamp;
  }
  Object.assign(row, patch);
  row.updated_at = stamp;
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name || req.account.email,
    action: 'review_status' in patch ? 'shared_notebook.review' : 'shared_notebook.update',
    target: row.code,
    detail: { review_status: row.review_status, fields: Object.keys(patch) },
    created_at: stamp,
  });
  await persist();
  return [200, row];
});

function readSharedWebsiteLinkInput(body, { partial = true } = {}) {
  const patch = {};
  if (!partial || 'login_status' in body) {
    const status = body.login_status ?? 'not_logged_in';
    if (!WEBSITE_LOGIN_STATUSES.includes(status)) {
      return { error: `登录状态不合法，可选值：${WEBSITE_LOGIN_STATUSES.join(' / ')}` };
    }
    patch.login_status = status;
  }
  if (!partial || 'name' in body) {
    const name = readWebsiteText(body.name, '名称', 120);
    if (name.error) return { error: name.error };
    patch.name = name.value;
  }
  if (!partial || 'url' in body) {
    if (body.url !== null && typeof body.url !== 'string') return { error: WEBSITE_URL_ERROR };
    const parsed = normalizeWebsiteUrlServer(body.url);
    if (parsed.error || !parsed.url) return { error: WEBSITE_URL_ERROR };
    patch.url = parsed.url;
  }
  return { patch };
}

route('GET', /^\/api\/admin\/shared-website-links$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  return [200, sortSharedRows(db.shared_website_links.filter((row) => row.review_status !== 'deleted'))];
});

route('POST', /^\/api\/admin\/shared-website-links$/, async (_m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const body = await readBody(req);
  const input = readSharedWebsiteLinkInput(body, { partial: false });
  if (input.error) return [400, { error: input.error }];
  const takenCodes = new Set(db.shared_website_links.map((row) => row.code).filter(Boolean));
  const takenDids = new Set(db.shared_website_links.map((row) => row.did).filter(Boolean));
  const stamp = now();
  const shared = {
    id: nextId('shared_website_links'),
    did: allocatePrefixedDid(takenDids, 'shwl'),
    code: allocatePrefixedCode(takenCodes, SHARED_LINK_CODE_PREFIX, 4),
    login_status: input.patch.login_status,
    name: input.patch.name,
    url: input.patch.url,
    source_kind: 'platform',
    source_owner_id: 'platform',
    source_owner_name: req.account.name || '平台管理员',
    source_owner_email: req.account.email,
    source_collection_id: null,
    source_collection_name: '平台分享',
    review_status: 'approved',
    reviewed_by: req.account.id,
    reviewed_at: stamp,
    created_at: stamp,
    updated_at: stamp,
  };
  db.shared_website_links.push(shared);
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name || req.account.email,
    action: 'shared_website_link.create_platform',
    target: shared.code,
    detail: { name: shared.name, url: shared.url },
    created_at: stamp,
  });
  await persist();
  return [200, shared];
});

route('PATCH', /^\/api\/admin\/shared-website-links\/(\d+)$/, async (m, req) => {
  if (!requireAdmin(req)) return [403, { error: '需要平台管理员权限' }];
  const row = db.shared_website_links.find((item) => item.id === Number(m[1]));
  if (!row || row.review_status === 'deleted') return [404, { error: '共享网站链接不存在' }];
  const body = await readBody(req);
  const input = readSharedWebsiteLinkInput(body);
  if (input.error) return [400, { error: input.error }];
  const patch = { ...input.patch };
  if ('review_status' in body) {
    if (!validReviewStatus(body.review_status)) {
      return [400, { error: `审核状态不合法，可选值：${SHARED_REVIEW_STATUSES.join(' / ')}` }];
    }
    patch.review_status = body.review_status;
  }
  if (!Object.keys(patch).length) return [400, { error: '没有可更新的字段' }];
  const stamp = now();
  if ('review_status' in patch) {
    row.reviewed_by = req.account.id;
    row.reviewed_at = stamp;
  }
  Object.assign(row, patch);
  row.updated_at = stamp;
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name || req.account.email,
    action: 'review_status' in patch ? 'shared_website_link.review' : 'shared_website_link.update',
    target: row.code,
    detail: { review_status: row.review_status, fields: Object.keys(patch) },
    created_at: stamp,
  });
  await persist();
  return [200, row];
});

/* ---------------------------------------------------------------- 当前账号的项目 */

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
      files: db.prompt_files.filter((f) => f.owner_id === req.account.id).length,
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
  await removeFileRecordsWhere((f) => removedPrompts.includes(f.prompt_id) || f.project_id === id);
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
  return [200, sortByDesc(db.prompts.filter((p) => p.project_id === projectId), 'sort_order', 'id')];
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
  // 编号由服务端生成且只读：即使旧客户端发送 code 也明确拒绝，避免编号被改写
  if ('code' in body) return [400, { error: '编号由系统生成，不可修改' }];
  // 先校验再写入：非法状态返回 400 时不留下半截修改
  if ('status' in body && !PROMPT_STATUSES.includes(body.status)) {
    return [400, { error: `状态不合法，可选值：${PROMPT_STATUSES.join(' / ')}` }];
  }
  for (const key of ['status', 'module', 'content', 'refined_summary', 'tool', 'model', 'sort_order']) {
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
  await removeFileRecordsWhere((f) => f.prompt_id === prompt.id);
  const project = db.projects.find((p) => p.id === prompt.project_id);
  if (project) project.updated_at = now();
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/prompts\/reorder$/, async (_m, req) => {
  const { project_id, ids } = await readBody(req);
  const owned = db.projects.some((p) => p.id === project_id && p.owner_id === req.account.id);
  if (!owned) return [404, { error: '项目不存在' }];
  const list = Array.isArray(ids) ? ids : [];
  list.forEach((id, index) => {
    const prompt = db.prompts.find((p) => p.id === id && p.project_id === project_id);
    /* 视觉顺序从顶到底 → 递减编号（顶部最大），与列表的倒序渲染保持同一方向 */
    if (prompt) prompt.sort_order = list.length - index;
  });
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 网站链接（资源） */

const ownedWebsiteGroup = (req, id) => db.website_groups.find((g) => g.id === id && g.owner_id === req.account.id);
const ownedWebsiteCollection = (req, id) =>
  db.website_collections.find((c) => c.id === id && c.owner_id === req.account.id);
const ownedWebsiteLink = (req, id) => db.website_links.find((l) => l.id === id && l.owner_id === req.account.id);

/** 读取必填 / 可选文本字段：返回 { value } 或 { error } */
function readWebsiteText(raw, label, max, { required = false } = {}) {
  if (raw === null || raw === undefined) {
    return required ? { error: `请填写${label}` } : { value: null };
  }
  if (typeof raw !== 'string') return { error: `${label}格式不正确` };
  const text = raw.trim();
  if (required && !text) return { error: `请填写${label}` };
  if (text.length > max) return { error: `${label}不能超过 ${max} 个字符` };
  return { value: text || null };
}

function readWebsiteCollectionInput(body, { partial = false } = {}) {
  const out = {};
  if (!partial || 'name' in body) {
    const name = readWebsiteText(body.name, '集合名称', 60, { required: true });
    if (name.error) return name;
    out.name = name.value;
  }
  if ('description' in body) {
    const description = readWebsiteText(body.description, '集合描述', 200);
    if (description.error) return description;
    out.description = description.value;
  }
  if ('group_id' in body) {
    if (body.group_id === null || body.group_id === '') {
      out.group_id = null;
    } else {
      const groupId = Number(body.group_id);
      if (!Number.isInteger(groupId) || groupId <= 0) return { error: '所属分组不合法' };
      out.group_id = groupId;
    }
  }
  return { value: out };
}

/* ---------------------------------------------------------------- 全局设置 */

route('GET', /^\/api\/app-settings$/, async () => [200, db.settings]);

route('PATCH', /^\/api\/app-settings$/, async (_m, req) => {
  const body = await readBody(req);
  if (!body || typeof body !== 'object') return [400, { error: '请求体格式不正确' }];
  const next = structuredClone(db.settings);
  if ('keepalive' in body) {
    const k = body.keepalive;
    if (!k || typeof k !== 'object') return [400, { error: 'keepalive 设置格式不正确' }];
    if ('default_interval_minutes' in k) {
      const v = k.default_interval_minutes;
      if (!Number.isInteger(v) || v < KEEPALIVE_MIN_MINUTES || v > KEEPALIVE_MAX_MINUTES) {
        return [400, { error: `默认保活间隔需为 ${KEEPALIVE_MIN_MINUTES}–${KEEPALIVE_MAX_MINUTES} 分钟的整数` }];
      }
      next.keepalive.default_interval_minutes = v;
    }
    if ('tray_background' in k) {
      if (typeof k.tray_background !== 'boolean') return [400, { error: 'tray_background 必须是布尔值' }];
      next.keepalive.tray_background = k.tray_background;
    }
  }
  db.settings = next;
  await persist();
  return [200, db.settings];
});

route('GET', /^\/api\/website-groups$/, async (_m, req) => [
  200,
  sortBy(
    db.website_groups.filter((group) => group.owner_id === req.account.id),
    'sort_order',
    'created_at',
  ),
]);

route('POST', /^\/api\/website-groups$/, async (_m, req) => {
  const body = await readBody(req);
  const name = readWebsiteText(body.name, '分组名称', 40, { required: true });
  if (name.error) return [400, { error: name.error }];
  const mine = db.website_groups.filter((group) => group.owner_id === req.account.id);
  const maxSort = mine.reduce((max, group) => Math.max(max, group.sort_order || 0), 0);
  const takenCodes = new Set(mine.map((group) => group.code).filter(Boolean));
  const takenDids = new Set(db.website_groups.map((group) => group.did).filter(Boolean));
  const stamp = now();
  const group = {
    id: nextId('website_groups'),
    did: allocatePrefixedDid(takenDids, 'wgrp'),
    code: allocatePrefixedCode(takenCodes, 'WG', 4),
    owner_id: req.account.id,
    name: name.value,
    sort_order: maxSort + 1,
    created_at: stamp,
    updated_at: stamp,
  };
  db.website_groups.push(group);
  await persist();
  return [200, group];
});

route('PATCH', /^\/api\/website-groups\/(\d+)$/, async (m, req) => {
  const group = ownedWebsiteGroup(req, Number(m[1]));
  if (!group) return [404, { error: '分组不存在或无权修改' }];
  const body = await readBody(req);
  const name = readWebsiteText(body.name, '分组名称', 40, { required: true });
  if (name.error) return [400, { error: name.error }];
  group.name = name.value;
  group.updated_at = now();
  await persist();
  return [200, group];
});

route('DELETE', /^\/api\/website-groups\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.website_groups.findIndex((group) => group.id === id && group.owner_id === req.account.id);
  if (index < 0) return [404, { error: '分组不存在或无权删除' }];
  db.website_groups.splice(index, 1);
  // 与云端外键 ON DELETE SET NULL 一致：集合回到「未分组」
  for (const collection of db.website_collections) {
    if (collection.group_id === id && collection.owner_id === req.account.id) collection.group_id = null;
  }
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/website-groups\/arrange$/, async (_m, req) => {
  const { ids } = await readBody(req);
  (Array.isArray(ids) ? ids : []).forEach((id, index) => {
    const group = ownedWebsiteGroup(req, Number(id));
    if (group) group.sort_order = index + 1;
  });
  await persist();
  return [200, {}];
});

route('GET', /^\/api\/website-collections$/, async (_m, req) => {
  const list = db.website_collections
    .filter((collection) => collection.owner_id === req.account.id)
    .sort(
      (a, b) =>
        (a.sort_order || 0) - (b.sort_order || 0) ||
        String(b.created_at).localeCompare(String(a.created_at)),
    );
  return [200, list.map(withWebsiteCollectionCounts)];
});

route('POST', /^\/api\/website-collections$/, async (_m, req) => {
  const body = await readBody(req);
  const input = readWebsiteCollectionInput(body);
  if (input.error) return [400, { error: input.error }];
  const { name, description = null, group_id = null } = input.value;
  if (group_id !== null && !ownedWebsiteGroup(req, group_id)) {
    return [404, { error: '目标分组不存在' }];
  }
  const mine = db.website_collections.filter((collection) => collection.owner_id === req.account.id);
  const siblings = mine.filter((collection) => (collection.group_id ?? null) === group_id);
  const maxSort = siblings.reduce((max, collection) => Math.max(max, collection.sort_order || 0), 0);
  const takenCodes = new Set(mine.map((collection) => collection.code).filter(Boolean));
  const takenDids = new Set(db.website_collections.map((collection) => collection.did).filter(Boolean));
  const stamp = now();
  const collection = {
    id: nextId('website_collections'),
    did: allocatePrefixedDid(takenDids, 'wcol'),
    code: allocatePrefixedCode(takenCodes, 'WC', 4),
    owner_id: req.account.id,
    owner_name: req.account.name,
    name,
    description,
    group_id,
    sort_order: maxSort + 1,
    created_at: stamp,
    updated_at: stamp,
  };
  db.website_collections.push(collection);
  await persist();
  return [200, withWebsiteCollectionCounts(collection)];
});

route('GET', /^\/api\/website-collections\/(\d+)$/, async (m, req) => {
  const collection = ownedWebsiteCollection(req, Number(m[1]));
  if (!collection) return [404, { error: '集合不存在' }];
  return [200, withWebsiteCollectionCounts(collection)];
});

route('PATCH', /^\/api\/website-collections\/(\d+)$/, async (m, req) => {
  const collection = ownedWebsiteCollection(req, Number(m[1]));
  if (!collection) return [404, { error: '集合不存在或无权修改' }];
  const body = await readBody(req);
  const input = readWebsiteCollectionInput(body, { partial: true });
  if (input.error) return [400, { error: input.error }];
  if ('group_id' in input.value && input.value.group_id !== null) {
    if (!ownedWebsiteGroup(req, input.value.group_id)) return [404, { error: '目标分组不存在' }];
  }
  Object.assign(collection, input.value);
  collection.updated_at = now();
  await persist();
  return [200, withWebsiteCollectionCounts(collection)];
});

route('DELETE', /^\/api\/website-collections\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.website_collections.findIndex(
    (collection) => collection.id === id && collection.owner_id === req.account.id,
  );
  if (index < 0) return [404, { error: '集合不存在或无权删除' }];
  db.website_collections.splice(index, 1);
  db.website_links = db.website_links.filter((link) => link.collection_id !== id);
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/website-collections\/arrange$/, async (_m, req) => {
  const { items } = await readBody(req);
  for (const item of Array.isArray(items) ? items : []) {
    const collection = ownedWebsiteCollection(req, Number(item?.id));
    if (!collection) continue;
    const groupId = item.group_id === null || item.group_id === undefined ? null : Number(item.group_id);
    if (groupId !== null && !ownedWebsiteGroup(req, groupId)) {
      return [404, { error: '目标分组不存在' }];
    }
    collection.group_id = groupId;
    const sortOrder = Number(item.sort_order);
    collection.sort_order = Number.isFinite(sortOrder) ? sortOrder : 0;
  }
  await persist();
  return [200, {}];
});

route('GET', /^\/api\/website-collections\/(\d+)\/links$/, async (m, req) => {
  const collection = ownedWebsiteCollection(req, Number(m[1]));
  if (!collection) return [404, { error: '集合不存在' }];
  return [
    200,
    sortByDesc(
      db.website_links.filter((link) => link.collection_id === collection.id),
      'sort_order',
      'id',
    ),
  ];
});

route('POST', /^\/api\/website-collections\/(\d+)\/links$/, async (m, req) => {
  const collection = ownedWebsiteCollection(req, Number(m[1]));
  if (!collection) return [404, { error: '集合不存在' }];
  const body = await readBody(req);
  const siblings = db.website_links.filter((link) => link.collection_id === collection.id);
  const maxSort = siblings.reduce((max, link) => Math.max(max, link.sort_order || 0), 0);
  const takenCodes = new Set(siblings.map((link) => link.code).filter(Boolean));
  const takenDids = new Set(db.website_links.map((link) => link.did).filter(Boolean));
  const requestedSort = Number(body.sort_order);
  const stamp = now();
  const link = {
    id: nextId('website_links'),
    did: allocatePrefixedDid(takenDids, 'wlnk'),
    code: allocatePrefixedCode(takenCodes, 'WL', 4),
    owner_id: req.account.id,
    collection_id: collection.id,
    login_status: 'not_logged_in',
    name: null,
    url: null,
    username: null,
    password: null,
    keepalive_enabled: false,
    keepalive_interval_minutes: null,
    keepalive_last_at: null,
    keepalive_last_result: null,
    sort_order: Number.isFinite(requestedSort) && requestedSort > 0 ? requestedSort : maxSort + 1,
    created_at: stamp,
    updated_at: stamp,
  };
  db.website_links.push(link);
  collection.updated_at = stamp;
  await persist();
  return [200, link];
});

route('PATCH', /^\/api\/website-links\/(\d+)$/, async (m, req) => {
  const link = ownedWebsiteLink(req, Number(m[1]));
  if (!link) return [404, { error: '网站链接不存在或无权修改' }];
  const body = await readBody(req);
  if ('code' in body) return [400, { error: '编号由系统生成，不可修改' }];
  const removed = REMOVED_WEBSITE_FIELDS.filter((field) => field in body);
  if (removed.length > 0) return [400, { error: '分类、标签字段已移除，不再支持写入' }];

  // 先完整校验再写入：任何字段非法都返回 400，内存里不留下半截修改
  const patch = {};
  if ('login_status' in body) {
    if (!WEBSITE_LOGIN_STATUSES.includes(body.login_status)) {
      return [400, { error: `登录状态不合法，可选值：${WEBSITE_LOGIN_STATUSES.join(' / ')}` }];
    }
    patch.login_status = body.login_status;
  }
  if ('name' in body) {
    const name = readWebsiteText(body.name, '名称', 120);
    if (name.error) return [400, { error: name.error }];
    patch.name = name.value;
  }
  if ('url' in body) {
    if (body.url !== null && typeof body.url !== 'string') return [400, { error: WEBSITE_URL_ERROR }];
    const parsed = normalizeWebsiteUrlServer(body.url);
    if (parsed.error) return [400, { error: parsed.error }];
    patch.url = parsed.url;
  }
  if ('username' in body) {
    const username = readWebsiteText(body.username, '账号', 200);
    if (username.error) return [400, { error: username.error }];
    patch.username = username.value;
  }
  if ('password' in body) {
    if (body.password === null || body.password === undefined || body.password === '') {
      patch.password = null;
    } else if (typeof body.password !== 'string') {
      return [400, { error: '密码格式不正确' }];
    } else if (body.password.length > 500) {
      return [400, { error: '密码不能超过 500 个字符' }];
    } else {
      patch.password = body.password;
    }
  }

  if ('keepalive_enabled' in body) {
    if (typeof body.keepalive_enabled !== 'boolean') return [400, { error: 'keepalive_enabled 必须是布尔值' }];
    patch.keepalive_enabled = body.keepalive_enabled;
  }
  if ('keepalive_interval_minutes' in body) {
    const rawValue = body.keepalive_interval_minutes;
    if (rawValue === null) {
      patch.keepalive_interval_minutes = null;
    } else if (
      !Number.isInteger(rawValue) ||
      rawValue < KEEPALIVE_MIN_MINUTES ||
      rawValue > KEEPALIVE_MAX_MINUTES
    ) {
      return [400, { error: `保活间隔需为 ${KEEPALIVE_MIN_MINUTES}–${KEEPALIVE_MAX_MINUTES} 分钟的整数` }];
    } else {
      patch.keepalive_interval_minutes = rawValue;
    }
  }
  if ('keepalive_last_at' in body) {
    const rawValue = body.keepalive_last_at;
    if (rawValue === null || rawValue === undefined) {
      patch.keepalive_last_at = null;
    } else if (typeof rawValue !== 'string' || Number.isNaN(Date.parse(rawValue))) {
      return [400, { error: 'keepalive_last_at 需为 ISO 时间或 null' }];
    } else {
      patch.keepalive_last_at = new Date(rawValue).toISOString();
    }
  }
  if ('keepalive_last_result' in body) {
    const rawValue = body.keepalive_last_result;
    if (rawValue === null) {
      patch.keepalive_last_result = null;
    } else if (!WEBSITE_KEEPALIVE_RESULTS.includes(rawValue)) {
      return [400, { error: `keepalive_last_result 可选值：${WEBSITE_KEEPALIVE_RESULTS.join(' / ')}` }];
    } else {
      patch.keepalive_last_result = rawValue;
    }
  }

  Object.assign(link, patch);
  const stamp = now();
  link.updated_at = stamp;
  const collection = db.website_collections.find((item) => item.id === link.collection_id);
  if (collection) collection.updated_at = stamp;
  await persist();
  return [200, link];
});

/**
 * 移动到其它集合 / 到常用网站链接（collection_id = null）。
 * 移动是「同一条内容换归属」：编号与 did 保持不变，只改归属与排序（落到目标末尾）。
 */
route('POST', /^\/api\/website-links\/(\d+)\/move$/, async (m, req) => {
  const link = ownedWebsiteLink(req, Number(m[1]));
  if (!link) return [404, { error: '网站链接不存在或无权移动' }];
  const body = await readBody(req);
  const target = body.collection_id === null || body.collection_id === undefined ? null : Number(body.collection_id);
  if (target !== null && !Number.isFinite(target)) return [400, { error: '目标集合不合法' }];
  if ((link.collection_id ?? null) === target) return [400, { error: '已经在目标位置' }];
  if (target !== null && !ownedWebsiteCollection(req, target)) return [404, { error: '目标集合不存在或无权访问' }];
  const siblings = db.website_links.filter(
    (item) => item.owner_id === link.owner_id && (item.collection_id ?? null) === target,
  );
  const maxSort = siblings.reduce((max, item) => Math.max(max, item.sort_order || 0), 0);
  const stamp = now();
  const previous = link.collection_id ?? null;
  link.collection_id = target;
  link.sort_order = maxSort + 1;
  link.updated_at = stamp;
  for (const id of [previous, target]) {
    if (id === null) continue;
    const collection = db.website_collections.find((item) => item.id === id);
    if (collection) collection.updated_at = stamp;
  }
  await persist();
  return [200, link];
});

/**
 * 复制到其它集合 / 常用网站链接。
 * 复制是「新内容」：必须生成新的业务编号与 did（编号是身份，不能与原行共用）；
 * 账号、密码与保活设置一并复制 —— 否则复制出来的是残缺条目。
 */
route('POST', /^\/api\/website-links\/(\d+)\/duplicate$/, async (m, req) => {
  const link = ownedWebsiteLink(req, Number(m[1]));
  if (!link) return [404, { error: '网站链接不存在或无权复制' }];
  const body = await readBody(req);
  const target = body.collection_id === null || body.collection_id === undefined ? null : Number(body.collection_id);
  if (target !== null && !Number.isFinite(target)) return [400, { error: '目标集合不合法' }];
  if (target !== null && !ownedWebsiteCollection(req, target)) return [404, { error: '目标集合不存在或无权访问' }];
  const copy = insertWebsiteLink(req.account.id, target, {
    login_status: link.login_status,
    name: link.name,
    url: link.url,
    username: link.username,
    password: link.password,
    keepalive_enabled: link.keepalive_enabled,
    keepalive_interval_minutes: link.keepalive_interval_minutes,
    keepalive_last_at: link.keepalive_last_at,
    keepalive_last_result: link.keepalive_last_result,
  });
  if (target !== null) {
    const collection = db.website_collections.find((item) => item.id === target);
    if (collection) collection.updated_at = now();
  }
  await persist();
  return [200, copy];
});

route('DELETE', /^\/api\/website-links\/(\d+)$/, async (m, req) => {
  const id = Number(m[1]);
  const index = db.website_links.findIndex((link) => link.id === id && link.owner_id === req.account.id);
  if (index < 0) return [404, { error: '网站链接不存在或无权删除' }];
  const [link] = db.website_links.splice(index, 1);
  const collection = db.website_collections.find((item) => item.id === link.collection_id);
  if (collection) collection.updated_at = now();
  await persist();
  return [200, {}];
});

route('POST', /^\/api\/website-links\/reorder$/, async (_m, req) => {
  const { collection_id, ids } = await readBody(req);
  const collection = ownedWebsiteCollection(req, Number(collection_id));
  if (!collection) return [404, { error: '集合不存在' }];
  const list = Array.isArray(ids) ? ids : [];
  list.forEach((id, index) => {
    const link = db.website_links.find((item) => item.id === Number(id) && item.collection_id === collection.id);
    /* 与提示词同一方向：视觉顶部编号最大 */
    if (link) link.sort_order = list.length - index;
  });
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 常用网站链接（collection_id = null） */

/** 常用网站链接：不属于任何集合的我的网站链接（与全局记事本同构） */
const commonWebsiteLinks = (req) =>
  db.website_links.filter((link) => link.owner_id === req.account.id && (link.collection_id ?? null) === null);

/** 在指定归属（集合或常用）下新建一条网站链接；编号按归属范围唯一，did 全局唯一 */
function insertWebsiteLink(ownerId, collectionId, fields = {}) {
  const siblingWhere = (link) =>
    link.owner_id === ownerId && (link.collection_id ?? null) === (collectionId ?? null);
  const siblings = db.website_links.filter(siblingWhere);
  const maxSort = siblings.reduce((max, link) => Math.max(max, link.sort_order || 0), 0);
  const takenCodes = new Set(siblings.map((link) => link.code).filter(Boolean));
  const takenDids = new Set(db.website_links.map((link) => link.did).filter(Boolean));
  const requestedSort = Number(fields.sort_order);
  const stamp = now();
  const link = {
    id: nextId('website_links'),
    did: allocatePrefixedDid(takenDids, 'wlnk'),
    code: allocatePrefixedCode(takenCodes, 'WL', 4),
    owner_id: ownerId,
    collection_id: collectionId ?? null,
    login_status: fields.login_status ?? 'not_logged_in',
    name: fields.name ?? null,
    url: fields.url ?? null,
    username: fields.username ?? null,
    password: fields.password ?? null,
    keepalive_enabled: fields.keepalive_enabled ?? false,
    keepalive_interval_minutes: fields.keepalive_interval_minutes ?? null,
    keepalive_last_at: fields.keepalive_last_at ?? null,
    keepalive_last_result: fields.keepalive_last_result ?? null,
    sort_order: Number.isFinite(requestedSort) && requestedSort > 0 ? requestedSort : maxSort + 1,
    created_at: stamp,
    updated_at: stamp,
  };
  db.website_links.push(link);
  return link;
}

route('GET', /^\/api\/common-website-links$/, async (_m, req) => [
  200,
  sortByDesc(commonWebsiteLinks(req), 'sort_order', 'id'),
]);

route('POST', /^\/api\/common-website-links$/, async (_m, req) => {
  const body = await readBody(req);
  const link = insertWebsiteLink(req.account.id, null, { sort_order: body.sort_order });
  await persist();
  return [200, link];
});

route('POST', /^\/api\/common-website-links\/reorder$/, async (_m, req) => {
  const { ids } = await readBody(req);
  const list = Array.isArray(ids) ? ids : [];
  list.forEach((id, index) => {
    const link = db.website_links.find((item) => item.id === Number(id) && item.owner_id === req.account.id && item.collection_id === null);
    if (link) link.sort_order = list.length - index;
  });
  await persist();
  return [200, {}];
});

/* ---------------------------------------------------------------- 共享网站链接（快照 + 审核 + 增量同步） */

route('GET', /^\/api\/shared-website-links\/sync$/, async (_m, req) => {
  const url = new URL(req.url, 'http://localhost');
  const since = url.searchParams.get('since') || '';
  const full = !since || Number.isNaN(Date.parse(since));
  const rows = full
    ? db.shared_website_links.filter((row) => row.review_status === 'approved')
    : db.shared_website_links.filter((row) => String(row.updated_at || '') >= since);
  return [
    200,
    {
      items: sortSharedRows(rows).map(publicSharedRow),
      server_time: now(),
      full,
    },
  ];
});

route('POST', /^\/api\/shared-website-links$/, async (_m, req) => {
  const body = await readBody(req);
  const linkId = Number(body.website_link_id);
  const link = ownedWebsiteLink(req, linkId);
  if (!link) return [404, { error: '网站链接不存在或无权分享' }];
  if (!link.url) return [400, { error: '请先填写有效的网站链接再分享' }];
  const collection = link.collection_id
    ? db.website_collections.find((item) => item.id === link.collection_id)
    : null;
  const takenCodes = new Set(db.shared_website_links.map((row) => row.code).filter(Boolean));
  const takenDids = new Set(db.shared_website_links.map((row) => row.did).filter(Boolean));
  const stamp = now();
  const shared = {
    id: nextId('shared_website_links'),
    did: allocatePrefixedDid(takenDids, 'shwl'),
    code: allocatePrefixedCode(takenCodes, SHARED_LINK_CODE_PREFIX, 4),
    name: link.name ?? null,
    url: link.url,
    /* 公共池不继承分享者的账号密码、登录态与保活配置（那都是个人链接的私有数据） */
    login_status: 'not_logged_in',
    source_kind: 'user',
    source_owner_id: req.account.id,
    source_owner_name: req.account.name || req.account.email,
    source_owner_email: req.account.email,
    source_collection_id: link.collection_id ?? null,
    source_collection_name: collection ? collection.name : '常用网站链接',
    review_status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    created_at: stamp,
    updated_at: stamp,
  };
  db.shared_website_links.push(shared);
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name || req.account.email,
    action: 'shared_website_link.share',
    target: shared.code,
    detail: { link_id: link.id, collection_id: link.collection_id ?? null },
    created_at: stamp,
  });
  await persist();
  return [200, publicSharedRow(shared)];
});

route('POST', /^\/api\/shared-website-links\/(\d+)\/save$/, async (m, req) => {
  const shared = db.shared_website_links.find(
    (row) => row.id === Number(m[1]) && row.review_status === 'approved',
  );
  if (!shared) return [404, { error: '共享网站链接不存在或未通过审核' }];
  const link = insertWebsiteLink(req.account.id, null, {
    name: shared.name,
    url: shared.url,
    login_status: 'not_logged_in',
  });
  await persist();
  return [200, link];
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
  await removeFileRecordsWhere((f) => f.notebook_id === id);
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

/* ---------------------------------------------------------------- 客户端身份（设备影子账号） */

/**
 * 桌面客户端只有一个**本地账号**，用户能进工作台就说明已经登录；
 * 共享只是同一产品内的一次数据同步，不该再要一次人工凭据。
 *
 * 结构性做法：云端为「同一台机器的同一个本地账号」自动建一个**设备影子账号**，
 * 签发长期会话并让客户端持久化；此后所有共享请求自动携带，用户全程无感。
 *
 * 安全边界（不可放宽）：
 *   · provider = 'device'，is_admin = false；
 *   · 无 password_hash、无 phone、无真实 email —— 无法走账号密码 / 验证码登录；
 *   · 只能凭客户端本地持有的 secret（首次随机生成并本地保存）换取会话。
 */
const DEVICE_PROVIDER = 'device';

/** 影子账号 id 由 client_id 派生：同一 (设备, 本地账号) 永远映射到同一个账号，不重复建号 */
function deviceAccountId(clientId) {
  return `dev_${createHash('sha256').update(clientId).digest('hex').slice(0, 16)}`;
}

route('POST', /^\/api\/shared-clients\/session$/, async (_m, req) => {
  const body = await readBody(req);
  const clientId = typeof body.client_id === 'string' ? body.client_id.trim().slice(0, 200) : '';
  const secret = typeof body.secret === 'string' ? body.secret.trim() : '';
  if (!clientId) return [400, { error: '缺少客户端标识' }];
  if (secret.length < 24) return [400, { error: '客户端凭据无效' }];
  const ownerName = typeof body.owner_name === 'string' && body.owner_name.trim() ? body.owner_name.trim().slice(0, 120) : '';
  const ownerEmail = typeof body.owner_email === 'string' && body.owner_email.trim() ? body.owner_email.trim().slice(0, 200) : '';

  const id = deviceAccountId(clientId);
  const secretHash = hashToken(secret);
  let account = db.accounts.find((item) => item.id === id);
  let created = false;

  if (!account) {
    let seq = nextId('accounts');
    while (db.accounts.some((item) => item.id === `u${seq}`)) seq = nextId('accounts');
    account = {
      id,
      seq,
      email: null,
      login_email: null,
      phone: null,
      name: ownerName || '客户端用户',
      provider: DEVICE_PROVIDER,
      status: 'active',
      is_admin: false,
      password_hash: null,
      device_id: clientId,
      device_secret_hash: secretHash,
      owner_email: ownerEmail || null,
      created_at: now(),
      updated_at: now(),
      last_login_at: now(),
    };
    db.accounts.push(account);
    created = true;
  } else {
    if (account.provider !== DEVICE_PROVIDER) return [403, { error: '该标识已被占用' }];
    if (account.device_secret_hash !== secretHash) return [403, { error: '客户端身份校验失败' }];
    if (account.status !== 'active') return [403, { error: '该客户端已被停用' }];
    /* 本地账号改名 / 换邮箱后，后台展示随之更新（归属不变） */
    if (ownerName && ownerName !== account.name) {
      account.name = ownerName;
      account.updated_at = now();
    }
    if (ownerEmail && ownerEmail !== account.owner_email) {
      account.owner_email = ownerEmail;
      account.updated_at = now();
    }
    account.last_login_at = now();
  }

  const token = createSession(account);
  await persist();
  return [200, { token, account: publicAccount(account), created }];
});

/* ---------------------------------------------------------------- 共享记事本（快照 + 审核 + 增量同步） */


/**
 * 写入一条共享记事本快照。
 *
 * 两个入口共用这一条写入路径（否则 did / 编号 / 审核状态 / 审计会分叉）：
 *   · 线上实例内用户端：`POST /api/shared-notebooks`，body 传 `notebook_id`，服务端负责物化附件；
 *   · 桌面客户端：`POST /api/shared-notebooks/publish`，body 直接传**自包含快照**
 *     （客户端本地记事本的图片本来就是内联 data URL，服务端不需要再物化）。
 *
 * `client_ref` 是客户端生成的幂等键：同一个记事本重复点分享，不会堆出多条待审核记录。
 */
function insertSharedNotebookSnapshot({
  account,
  name,
  content,
  sourceNotebookId = null,
  sourceProjectId = null,
  sourceScope = 'global',
  sourceContext = null,
  clientRef = null,
}) {
  const takenCodes = new Set(db.shared_notebooks.map((row) => row.code).filter(Boolean));
  const takenDids = new Set(db.shared_notebooks.map((row) => row.did).filter(Boolean));
  const stamp = now();
  const shared = {
    id: nextId('shared_notebooks'),
    did: allocatePrefixedDid(takenDids, 'shnb'),
    code: allocatePrefixedCode(takenCodes, SHARED_NOTEBOOK_CODE_PREFIX, 4),
    name: (name || '').trim() || '未命名记事本',
    content,
    client_ref: clientRef,
    source_kind: 'user',
    source_owner_id: account.id,
    source_owner_name: account.name || account.email,
    source_owner_email: account.email,
    source_notebook_id: sourceNotebookId,
    source_project_id: sourceProjectId,
    source_scope: SHARED_SCOPES.includes(sourceScope) ? sourceScope : 'global',
    source_context: sourceContext,
    review_status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    created_at: stamp,
    updated_at: stamp,
  };
  db.shared_notebooks.push(shared);
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: account.id,
    actor_name: account.name || account.email,
    action: 'shared_notebook.share',
    target: shared.code,
    detail: { notebook_id: sourceNotebookId, project_id: sourceProjectId, client_ref: clientRef },
    created_at: stamp,
  });
  return shared;
}

/**
 * 写入一条共享网站链接快照（同样两个入口共用）。
 * 快照**永不携带账号密码** —— 凭据只属于用户个人的网站链接。
 */
function insertSharedWebsiteLinkSnapshot({
  account,
  name = null,
  url,
  loginStatus = 'not_logged_in',
  sourceCollectionId = null,
  sourceCollectionName = '常用网站链接',
  clientRef = null,
}) {
  const takenCodes = new Set(db.shared_website_links.map((row) => row.code).filter(Boolean));
  const takenDids = new Set(db.shared_website_links.map((row) => row.did).filter(Boolean));
  const stamp = now();
  const shared = {
    id: nextId('shared_website_links'),
    did: allocatePrefixedDid(takenDids, 'shwl'),
    code: allocatePrefixedCode(takenCodes, SHARED_LINK_CODE_PREFIX, 4),
    name: name ?? null,
    url,
    /* 公共池不继承分享者的登录态（那是个人链接的私有运行状态） */
    login_status: loginStatus,
    client_ref: clientRef,
    source_kind: 'user',
    source_owner_id: account.id,
    source_owner_name: account.name || account.email,
    source_owner_email: account.email,
    source_collection_id: sourceCollectionId,
    source_collection_name: sourceCollectionName,
    review_status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    created_at: stamp,
    updated_at: stamp,
  };
  db.shared_website_links.push(shared);
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: account.id,
    actor_name: account.name || account.email,
    action: 'shared_website_link.share',
    target: shared.code,
    detail: { url, collection_id: sourceCollectionId, client_ref: clientRef },
    created_at: stamp,
  });
  return shared;
}

/**
 * 跨端分享：桌面客户端把**本地**记事本快照直接提交到云端共享池。
 * 客户端没有服务端库里的 notebook_id，因此这里以内容为准（已自包含），不再二次物化。
 */
route('POST', /^\/api\/shared-notebooks\/publish$/, async (_m, req) => {
  const body = await readBody(req);
  const content = typeof body.content === 'string' ? body.content : '';
  if (!hasShareableNotebookContent(content)) return [400, { error: '记事本内容为空，无法分享' }];
  if (Buffer.byteLength(content, 'utf8') > SHARED_CONTENT_MAX_BYTES) {
    return [400, { error: '共享记事本内容过大（上限 16MB）' }];
  }
  const clientRef = typeof body.client_ref === 'string' && body.client_ref.trim() ? body.client_ref.trim().slice(0, 200) : null;
  if (clientRef) {
    const existing = db.shared_notebooks.find(
      (row) => row.client_ref === clientRef && row.source_owner_id === req.account.id && row.review_status !== 'deleted',
    );
    if (existing) return [200, publicSharedRow(existing)];
  }
  const shared = insertSharedNotebookSnapshot({
    account: req.account,
    name: body.name,
    content,
    sourceNotebookId: Number.isFinite(Number(body.source_notebook_id)) ? Number(body.source_notebook_id) : null,
    sourceProjectId: Number.isFinite(Number(body.source_project_id)) ? Number(body.source_project_id) : null,
    sourceScope: body.source_scope,
    sourceContext: typeof body.source_context === 'string' ? body.source_context.slice(0, 200) : null,
    clientRef,
  });
  await persist();
  return [200, publicSharedRow(shared)];
});

/** 跨端分享：桌面客户端提交本地网站链接（名称 + 网址，不含账号密码） */
route('POST', /^\/api\/shared-website-links\/publish$/, async (_m, req) => {
  const body = await readBody(req);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : null;
  const parsed = normalizeWebsiteUrlServer(body.url);
  if (parsed.error || !parsed.url) return [400, { error: WEBSITE_URL_ERROR }];
  const clientRef = typeof body.client_ref === 'string' && body.client_ref.trim() ? body.client_ref.trim().slice(0, 200) : null;
  if (clientRef) {
    const existing = db.shared_website_links.find(
      (row) => row.client_ref === clientRef && row.source_owner_id === req.account.id && row.review_status !== 'deleted',
    );
    if (existing) return [200, publicSharedRow(existing)];
  }
  const shared = insertSharedWebsiteLinkSnapshot({
    account: req.account,
    name,
    url: parsed.url,
    sourceCollectionName: typeof body.source_collection_name === 'string' && body.source_collection_name.trim()
      ? body.source_collection_name.trim().slice(0, 200)
      : '常用网站链接',
    clientRef,
  });
  await persist();
  return [200, publicSharedRow(shared)];
});


route('GET', /^\/api\/shared-notebooks\/sync$/, async (_m, req) => {
  const url = new URL(req.url, 'http://localhost');
  const since = url.searchParams.get('since') || '';
  const full = !since || Number.isNaN(Date.parse(since));
  const rows = full
    ? db.shared_notebooks.filter((row) => row.review_status === 'approved')
    : db.shared_notebooks.filter((row) => String(row.updated_at || '') >= since);
  return [
    200,
    {
      items: sortSharedRows(rows).map(publicSharedRow),
      server_time: now(),
      full,
    },
  ];
});

route('POST', /^\/api\/shared-notebooks$/, async (_m, req) => {
  const body = await readBody(req);
  const notebook = db.project_notebooks.find(
    (item) => item.id === Number(body.notebook_id) && item.owner_id === req.account.id,
  );
  if (!notebook) return [404, { error: '记事本不存在或无权分享' }];
  if (!hasShareableNotebookContent(notebook.content)) {
    return [400, { error: '记事本内容为空，无法分享' }];
  }
  let content;
  try {
    content = await materializeSharedNotebookContent(req.account.id, notebook.content ?? '');
  } catch (err) {
    if (err?.statusCode === 400) return [400, { error: err.message }];
    throw err;
  }
  const project = notebook.project_id
    ? db.projects.find((item) => item.id === notebook.project_id)
    : null;
  const takenCodes = new Set(db.shared_notebooks.map((row) => row.code).filter(Boolean));
  const takenDids = new Set(db.shared_notebooks.map((row) => row.did).filter(Boolean));
  const stamp = now();
  const shared = {
    id: nextId('shared_notebooks'),
    did: allocatePrefixedDid(takenDids, 'shnb'),
    code: allocatePrefixedCode(takenCodes, SHARED_NOTEBOOK_CODE_PREFIX, 4),
    name: (notebook.name || '').trim() || '未命名记事本',
    content,
    source_kind: 'user',
    source_owner_id: req.account.id,
    source_owner_name: req.account.name || req.account.email,
    source_owner_email: req.account.email,
    source_notebook_id: notebook.id,
    source_project_id: notebook.project_id ?? null,
    source_scope: notebook.project_id === null ? 'global' : 'project',
    source_context: notebook.project_id === null ? '全局记事本' : (project ? project.name : '项目记事本'),
    review_status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    created_at: stamp,
    updated_at: stamp,
  };
  db.shared_notebooks.push(shared);
  db.admin_audit.push({
    id: nextId('admin_audit'),
    actor_id: req.account.id,
    actor_name: req.account.name || req.account.email,
    action: 'shared_notebook.share',
    target: shared.code,
    detail: { notebook_id: notebook.id, project_id: notebook.project_id ?? null },
    created_at: stamp,
  });
  await persist();
  return [200, publicSharedRow(shared)];
});

route('POST', /^\/api\/shared-notebooks\/(\d+)\/save$/, async (m, req) => {
  const shared = db.shared_notebooks.find(
    (row) => row.id === Number(m[1]) && row.review_status === 'approved',
  );
  if (!shared) return [404, { error: '共享记事本不存在或未通过审核' }];
  const maxSort = db.project_notebooks
    .filter((item) => item.owner_id === req.account.id && item.project_id === null)
    .reduce((max, item) => Math.max(max, item.sort_order || 0), 0);
  const stamp = now();
  const notebook = {
    id: nextId('project_notebooks'),
    owner_id: req.account.id,
    project_id: null,
    name: shared.name,
    content: shared.content,
    panel_width: null,
    panel_height: null,
    sort_order: maxSort + 1,
    created_at: stamp,
    updated_at: stamp,
  };
  db.project_notebooks.push(notebook);
  await persist();
  return [200, notebook];
});

/* ---------------------------------------------------------------- 附件 */

/**
 * 上传：请求体为文件原始二进制流，元信息通过查询参数传递。
 * 归属：prompt_id（提示词附件）或 project_id（记事本等）至少一个可选；都不传 = 全局。
 */
route('POST', /^\/api\/files$/, async (_m, req) => {
  const url = new URL(req.url, 'http://localhost');
  const params = url.searchParams;
  const rawPrompt = params.get('prompt_id');
  const rawProject = params.get('project_id');
  const rawNotebook = params.get('notebook_id');
  let promptId = rawPrompt !== null && rawPrompt !== '' ? Number(rawPrompt) : null;
  let projectId = rawProject !== null && rawProject !== '' ? Number(rawProject) : null;
  let notebookId = rawNotebook !== null && rawNotebook !== '' ? Number(rawNotebook) : null;
  if (promptId !== null && (!Number.isInteger(promptId) || promptId <= 0)) {
    return [400, { error: 'prompt_id 不合法' }];
  }
  if (projectId !== null && (!Number.isInteger(projectId) || projectId <= 0)) {
    return [400, { error: 'project_id 不合法' }];
  }
  if (notebookId !== null && (!Number.isInteger(notebookId) || notebookId <= 0)) {
    return [400, { error: 'notebook_id 不合法' }];
  }
  if (promptId !== null && notebookId !== null) {
    return [400, { error: '附件不能同时挂在提示词与记事本下' }];
  }
  if (promptId !== null) {
    const prompt = db.prompts.find((p) => p.id === promptId && p.owner_id === req.account.id);
    if (!prompt) return [404, { error: '提示词不存在或无权访问' }];
    if (projectId !== null && projectId !== prompt.project_id) {
      return [400, { error: '提示词与项目不匹配' }];
    }
    projectId = prompt.project_id;
  }
  if (notebookId !== null) {
    const notebook = db.project_notebooks.find((n) => n.id === notebookId && n.owner_id === req.account.id);
    if (!notebook) return [404, { error: '记事本不存在或无权访问' }];
    if (rawProject !== null && rawProject !== '' && projectId !== (notebook.project_id ?? null)) {
      return [400, { error: '记事本与项目不匹配' }];
    }
    projectId = notebook.project_id ?? null;
  }
  if (projectId !== null) {
    const project = db.projects.find((p) => p.id === projectId && p.owner_id === req.account.id);
    if (!project) return [404, { error: '项目不存在或无权访问' }];
  }

  let buffer;
  try {
    buffer = await readBinaryBody(req, FILE_MAX_BYTES);
  } catch (err) {
    if (err?.code === 'TOO_LARGE') {
      return [413, { error: `文件超过 ${FILE_MAX_BYTES / 1024 / 1024}MB 上限` }];
    }
    throw err;
  }

  const mime = String(params.get('mime') || 'application/octet-stream').slice(0, 160);
  const kind = fileKind(mime);
  const fallbackName =
    kind === 'image' ? `截图-${stampForName()}${extensionForMime(mime)}` : `粘贴文件-${stampForName()}`;
  const desiredName = sanitizeFileName(params.get('name') || '', fallbackName);
  const folder = folderForProject(projectId);
  const storedName = await writeUniqueFile(folder, desiredName, buffer);

  const id = nextId('prompt_files');
  const dids = new Set(db.prompt_files.map((file) => file.did).filter(Boolean));
  const codes = new Set(db.prompt_files.map((file) => file.code).filter(Boolean));
  const stamp = now();
  const file = {
    id,
    did: newDid(dids),
    code: allocateFileCode(codes, id),
    owner_id: req.account.id,
    project_id: projectId,
    prompt_id: promptId,
    notebook_id: notebookId,
    name: storedName,
    mime,
    size: buffer.length,
    kind,
    folder,
    storage_path: `${folder}/${storedName}`,
    created_at: stamp,
    updated_at: stamp,
  };
  db.prompt_files.push(file);
  await persist();
  return [200, fileMeta(file)];
});

route('GET', /^\/api\/files\/(\d+)$/, async (m, req) => {
  const file = db.prompt_files.find((f) => f.id === Number(m[1]) && f.owner_id === req.account.id);
  if (!file) return [404, { error: '附件不存在' }];
  return [200, fileMeta(file)];
});

/**
 * 在系统文件管理器中打开附件所在目录并选中文件。
 *
 * 只按记录里的 storage_path 定位，且必须落在数据目录内（resolveDataPath 已挡住穿越），
 * 文件不存在时明确报错而不是打开一个空目录。`PD_REVEAL_DRY_RUN=1` 供自动化验收使用：
 * 完整走权限与存在性校验，但不真的弹出资源管理器，并把绝对路径回给测试断言。
 */
route('POST', /^\/api\/files\/(\d+)\/reveal$/, async (m, req) => {
  const file = db.prompt_files.find((f) => f.id === Number(m[1]) && f.owner_id === req.account.id);
  if (!file) return [404, { error: '附件不存在' }];
  const abs = resolveDataPath(file.storage_path);
  if (!abs) return [404, { error: '附件还没有落盘，无法定位所在文件夹' }];
  let info;
  try {
    info = await stat(abs);
  } catch {
    return [404, { error: '附件文件缺失，无法定位所在文件夹' }];
  }
  if (!info.isFile()) return [400, { error: '附件路径不是文件' }];
  if (process.env.PD_REVEAL_DRY_RUN === '1') {
    return [200, { ok: true, dry_run: true, path: abs, name: file.name }];
  }
  revealFile(abs);
  return [200, { ok: true, name: file.name, folder: fileFolderOf(file) }];
});

route('GET', /^\/api\/files\/(\d+)\/raw$/, async (m, req) => {
  const file = db.prompt_files.find((f) => f.id === Number(m[1]) && f.owner_id === req.account.id);
  if (!file) return [404, { error: '附件不存在' }];
  let buffer = null;
  const abs = resolveDataPath(file.storage_path);
  if (abs && existsSync(abs)) {
    try {
      buffer = await readFile(abs);
    } catch {
      buffer = null;
    }
  }
  if (!buffer && file.data) {
    try {
      buffer = Buffer.from(String(file.data), 'base64');
    } catch {
      buffer = null;
    }
  }
  if (!buffer) return [404, { error: '附件文件缺失' }];
  const name = encodeURIComponent(file.name || `file-${file.id}`);
  return [
    200,
    buffer,
    {
      'Content-Type': file.mime || 'application/octet-stream',
      'Content-Length': String(buffer.length),
      'Content-Disposition': `inline; filename*=UTF-8''${name}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
    },
  ];
});

route('DELETE', /^\/api\/files\/(\d+)$/, async (m, req) => {
  const file = db.prompt_files.find((f) => f.id === Number(m[1]) && f.owner_id === req.account.id);
  if (!file) return [404, { error: '附件不存在' }];
  await removeFileRecordsWhere((candidate) => candidate.id === file.id);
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
  for (const table of [
    'projects',
    'project_groups',
    'prompts',
    'website_groups',
    'website_collections',
    'website_links',
    'project_notebooks',
    'prompt_files',
    'shared_notebooks',
    'shared_website_links',
  ]) {
    const list = Array.isArray(db[table]) ? db[table] : [];
    db[table] = list;
    db.seq[table] = list.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
  }
  normalizeNotebooks(db.project_notebooks);
  normalizePrompts(db.prompts);
  normalizeWebsiteData();
  normalizeSharedData();
  normalizeAccounts();
  normalizeSettings();
  normalizeFiles(db.prompt_files);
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
  // 导入包可能带着旧版 base64 或导出快照内嵌的文件内容：一律物化到项目文件夹
  await materializeFileData();
  await persist();
  return { imported: true, counts };
}

/** 当前数据完整快照（等写队列落盘后返回副本）——导出接口与宿主「导出备份」共用。
 * 磁盘上的附件以 base64 内嵌进快照副本（db.json 本身仍保持轻量）。 */
export async function getDataSnapshot() {
  await load();
  await writeChain;
  const snapshot = structuredClone(db);
  for (const file of snapshot.prompt_files ?? []) {
    if (file.data) continue;
    const abs = resolveDataPath(file.storage_path);
    if (!abs || !existsSync(abs)) continue;
    try {
      file.data = (await readFile(abs)).toString('base64');
    } catch {
      /* 单文件读失败不阻断整库导出 */
    }
  }
  return snapshot;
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
  await materializeFileData();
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
  /* 客户端身份端点自带 (client_id, secret) 认证，不需要预先有会话，否则永远换不到第一个会话 */
  const publicApi =
    pathname === '/api/health' ||
    pathname.startsWith('/api/auth/') ||
    pathname === '/api/site/downloads' ||
    pathname.startsWith('/api/site/download/') ||
    pathname === '/api/shared-clients/session';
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
      const [status, body, headers] = await entry.handler(match, req);
      send(res, status, body, headers);
    } catch (err) {
      console.error('[local-api]', pathname, err);
      fail(res, 500, err instanceof Error ? err.message : '服务内部错误');
    }
    return;
  }
  fail(res, 404, `未实现的接口：${req.method} ${pathname}`);
}

/**
 * 桌面端保活引擎的数据访问口（同进程调用，不走 HTTP）：
 * 主进程需要 Electron session 发请求、读写却必须落在同一个 db 实例上，
 * 所以由本模块导出最小集合，校验只在这里做一次（与 PATCH 路由同一组常量）。
 */
export async function keepaliveStore() {
  await load();
  return {
    getSettings: () => structuredClone(db.settings),
    listLinks: () =>
      db.website_links.map((link) => ({
        id: link.id,
        url: link.url,
        login_status: link.login_status,
        keepalive_enabled: link.keepalive_enabled,
        keepalive_interval_minutes: link.keepalive_interval_minutes,
        keepalive_last_at: link.keepalive_last_at,
        keepalive_last_result: link.keepalive_last_result,
      })),
    /** 保活引擎回写：只允许 last_at / last_result / login_status 三个字段 */
    patchLink: async (id, patch) => {
      const link = db.website_links.find((item) => item.id === Number(id));
      if (!link) return null;
      if (typeof patch.login_status === 'string') {
        if (!WEBSITE_LOGIN_STATUSES.includes(patch.login_status)) return null;
        link.login_status = patch.login_status;
      }
      if (typeof patch.keepalive_last_at === 'string' && !Number.isNaN(Date.parse(patch.keepalive_last_at))) {
        link.keepalive_last_at = new Date(patch.keepalive_last_at).toISOString();
      }
      if (WEBSITE_KEEPALIVE_RESULTS.includes(patch.keepalive_last_result)) {
        link.keepalive_last_result = patch.keepalive_last_result;
      }
      const stamp = now();
      link.updated_at = stamp;
      const collection = db.website_collections.find((item) => item.id === link.collection_id);
      if (collection) collection.updated_at = stamp;
      await persist();
      return {
        id: link.id,
        login_status: link.login_status,
        keepalive_last_at: link.keepalive_last_at,
        keepalive_last_result: link.keepalive_last_result,
      };
    },
  };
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
