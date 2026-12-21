/**
 * 线上实例「分享 → 审核 → 同步 → 保存到我的」全链路验收（API 层）。
 *
 * 为什么单独验线上：线上宿主是 `publicMode`（没有启动密钥、`/host/*` 关闭），
 * 鉴权只剩账号会话 `x-pd-account`。单实例套件（verify-shared-content）跑的是本机宿主，
 * 不能替代「线上这条路径是否仍然要求登录、是否仍能正确归属 owner」。
 *
 * 数据纪律：所有写入都记下 id，结束后清理（删除新建记事本 / 链接、共享记录标记 deleted），
 * 不给线上实例留测试垃圾。
 *
 * 用法：node docs/tools/verify-online-share.mjs [--base=…] [--sharecode=…]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, fallback) => process.argv.slice(2).find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const BASE = arg('base', 'https://ai-coding-workbench.app.workbuddy.host');
const SHARECODE = arg('sharecode', 'UPK3TDTJT7');
const OUT = join(ROOT, 'docs', '验收', '验收结果-2026-12-20-线上分享链路.json');
const PHONE = '16657165727';
const PASSWORD = 'lw123456@';

const results = { suite: 'online-share', base: BASE, assertions: [], evidence: {}, fatal: null };
const assert = (id, desc, ok, detail) => {
  results.assertions.push({ id, desc, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${desc}  ${detail ? JSON.stringify(detail).slice(0, 240) : ''}`);
};

let token = '';
const api = async (path, init = {}) => {
  const res = await fetch(`${BASE}${path}${path.includes('?') ? '&' : '?'}sharecode=${SHARECODE}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'x-pd-account': token } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body };
};

const created = { notebooks: [], links: [], collections: [], sharedNotebooks: [], sharedLinks: [] };

try {
  const login = await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ account: PHONE, password: PASSWORD }) });
  token = login.body?.token ?? '';
  assert('OS-01', '线上管理员登录成功（手机号 + 密码）', login.status === 200 && Boolean(token), { status: login.status, isAdmin: login.body?.account?.is_admin });

  /* ---------- 记事本链路 ---------- */
  let globals = await api('/api/notebooks/global');
  let sourceNotebook = Array.isArray(globals.body) ? globals.body[0] : null;
  if (!sourceNotebook) {
    const made = await api('/api/notebooks/global', { method: 'POST', body: JSON.stringify({ name: '线上分享验收记事本', content: '<p>线上分享链路验收</p>' }) });
    sourceNotebook = made.body;
    if (sourceNotebook?.id) created.notebooks.push(sourceNotebook.id);
  }
  assert('OS-02', '线上存在可分享的记事本（内容非空）', Boolean(sourceNotebook?.id) && String(sourceNotebook?.content ?? '').length > 0, { id: sourceNotebook?.id, name: sourceNotebook?.name });

  const shareNote = await api('/api/shared-notebooks', { method: 'POST', body: JSON.stringify({ notebook_id: sourceNotebook.id }) });
  const sharedNote = shareNote.body ?? {};
  if (sharedNote.id) created.sharedNotebooks.push(sharedNote.id);
  results.evidence.sharedNote = { status: shareNote.status, code: sharedNote.code, name: sharedNote.name, review: sharedNote.review_status, kind: sharedNote.source_kind };
  assert(
    'OS-03',
    '线上分享记事本生成待审核快照（code/name/pending）',
    shareNote.status === 200 && /^SN-\d+$/.test(String(sharedNote.code)) && sharedNote.review_status === 'pending' && Boolean(sharedNote.name),
    { status: shareNote.status, code: sharedNote.code, name: sharedNote.name, review: sharedNote.review_status },
  );

  const adminNotes = await api('/api/admin/shared-notebooks');
  const listed = Array.isArray(adminNotes.body) ? adminNotes.body.find((row) => row.id === sharedNote.id) : null;
  assert('OS-04', '线上总后台列表能看到该分享（审核数据可见）', Boolean(listed), { count: Array.isArray(adminNotes.body) ? adminNotes.body.length : null, found: Boolean(listed) });

  const approveNote = await api(`/api/admin/shared-notebooks/${sharedNote.id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'approved' }) });
  assert('OS-05', '线上总后台审核通过（pending → approved）', approveNote.status === 200 && approveNote.body?.review_status === 'approved', { status: approveNote.status, review: approveNote.body?.review_status });

  const syncNotes = await api('/api/shared-notebooks/sync');
  const syncedNote = Array.isArray(syncNotes.body?.items) ? syncNotes.body.items.find((row) => row.id === sharedNote.id) : null;
  assert('OS-06', '线上用户端同步可拉取已通过审核的共享记事本', Boolean(syncedNote), { count: syncNotes.body?.items?.length, full: syncNotes.body?.full });

  const saveNote = await api(`/api/shared-notebooks/${sharedNote.id}/save`, { method: 'POST' });
  if (saveNote.body?.id) created.notebooks.push(saveNote.body.id);
  assert('OS-07', '「保存到我的全局记事本」生成独立副本', saveNote.status === 200 && Boolean(saveNote.body?.id) && saveNote.body?.id !== sourceNotebook.id, { status: saveNote.status, newId: saveNote.body?.id });

  /* ---------- 网站链接链路（链接挂在集合下，没有平铺的 /api/website-links 列表） ---------- */
  const collections = await api('/api/website-collections');
  let collection = Array.isArray(collections.body) ? collections.body[0] : null;
  if (!collection?.id) {
    const made = await api('/api/website-collections', { method: 'POST', body: JSON.stringify({ name: '线上分享验收集合' }) });
    collection = made.body;
    if (collection?.id) created.collections.push(collection.id);
  }
  const collectionLinks = await api(`/api/website-collections/${collection.id}/links`);
  let sourceLink = Array.isArray(collectionLinks.body) ? collectionLinks.body[0] : null;
  if (!sourceLink?.id) {
    const made = await api(`/api/website-collections/${collection.id}/links`, { method: 'POST', body: JSON.stringify({}) });
    sourceLink = made.body;
    if (sourceLink?.id) {
      created.links.push(sourceLink.id);
      await api(`/api/website-links/${sourceLink.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: '线上分享验收链接', url: 'https://example.com/share-check' }),
      });
    }
  }
  assert('OS-08', '线上存在可分享的网站链接（集合内链接）', Boolean(sourceLink?.id), { collection: collection?.id, link: sourceLink?.id });

  const shareLink = await api('/api/shared-website-links', { method: 'POST', body: JSON.stringify({ website_link_id: sourceLink.id }) });
  const sharedLink = shareLink.body ?? {};
  if (sharedLink.id) created.sharedLinks.push(sharedLink.id);
  results.evidence.sharedLink = { status: shareLink.status, code: sharedLink.code, review: sharedLink.review_status, keys: Object.keys(sharedLink) };
  assert(
    'OS-09',
    '线上分享网站链接生成待审核快照，且不含账号 / 密码字段',
    shareLink.status === 200 && /^SL-\d+$/.test(String(sharedLink.code)) && sharedLink.review_status === 'pending' && !('username' in sharedLink) && !('password' in sharedLink),
    { status: shareLink.status, code: sharedLink.code, hasUsername: 'username' in sharedLink, hasPassword: 'password' in sharedLink },
  );

  const adminLinks = await api('/api/admin/shared-website-links');
  const listedLink = Array.isArray(adminLinks.body) ? adminLinks.body.find((row) => row.id === sharedLink.id) : null;
  assert('OS-10', '线上总后台列表能看到该共享网站链接', Boolean(listedLink), { count: Array.isArray(adminLinks.body) ? adminLinks.body.length : null });

  const approveLink = await api(`/api/admin/shared-website-links/${sharedLink.id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'approved' }) });
  const syncLinks = await api('/api/shared-website-links/sync');
  const syncedLink = Array.isArray(syncLinks.body?.items) ? syncLinks.body.items.find((row) => row.id === sharedLink.id) : null;
  assert('OS-11', '线上审核通过后同步可拉取共享网站链接', approveLink.status === 200 && Boolean(syncedLink), { patch: approveLink.status, review: approveLink.body?.review_status, synced: Boolean(syncedLink) });

  const saveLink = await api(`/api/shared-website-links/${sharedLink.id}/save`, { method: 'POST' });
  if (saveLink.body?.id) created.links.push(saveLink.body.id);
  const commons = await api('/api/common-website-links');
  const inCommon = Array.isArray(commons.body) ? commons.body.find((row) => row.id === saveLink.body?.id) : null;
  assert('OS-12', '「保存到我的常用网站链接」生成副本且出现在常用链接列表', saveLink.status === 200 && Boolean(inCommon), { status: saveLink.status, newId: saveLink.body?.id, inCommon: Boolean(inCommon) });

  /* ---------- 权限边界 ---------- */
  const anonymousShare = await fetch(`${BASE}/api/shared-notebooks?sharecode=${SHARECODE}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notebook_id: sourceNotebook.id }),
  });
  assert('OS-13', '线上未登录不能分享（会话仍然是必要条件）', anonymousShare.status === 401, { status: anonymousShare.status });
} catch (error) {
  results.fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error('FATAL', results.fatal);
} finally {
  /* 清理：删副本 → 删临时源 → 共享记录软删 */
  const cleanup = [];
  for (const id of [...new Set(created.notebooks)]) cleanup.push(api(`/api/notebooks/${id}`, { method: 'DELETE' }).then((r) => `notebook#${id}:${r.status}`));
  for (const id of [...new Set(created.links)]) cleanup.push(api(`/api/website-links/${id}`, { method: 'DELETE' }).then((r) => `link#${id}:${r.status}`));
  for (const id of [...new Set(created.collections)]) cleanup.push(api(`/api/website-collections/${id}`, { method: 'DELETE' }).then((r) => `col#${id}:${r.status}`));
  for (const id of created.sharedNotebooks) cleanup.push(api(`/api/admin/shared-notebooks/${id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'deleted' }) }).then((r) => `shnb#${id}:${r.status}`));
  for (const id of created.sharedLinks) cleanup.push(api(`/api/admin/shared-website-links/${id}`, { method: 'PATCH', body: JSON.stringify({ review_status: 'deleted' }) }).then((r) => `shwl#${id}:${r.status}`));
  results.cleanup = await Promise.all(cleanup).catch(() => []);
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
