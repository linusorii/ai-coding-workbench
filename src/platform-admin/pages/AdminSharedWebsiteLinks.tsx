import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Save } from 'lucide-react';
import { toast } from 'sonner';
import {
  createPlatformSharedWebsiteLink,
  listAdminSharedWebsiteLinks,
  updateAdminSharedWebsiteLink,
} from '@/cloud/data';
import type { SharedReviewStatus, SharedWebsiteLink } from '@/cloud/types';
import { formatDateTime } from '@/lib/datetime';
import { tr } from '@/lib/i18n';
import { EMPTY_SHARED_FILTERS, type SharedFilterState } from '@/lib/sharedContent';
import { PASSWORD_MASK, WEBSITE_LOGIN_STATUS_OPTIONS, normalizeWebsiteLoginStatus, parseWebsiteUrl } from '@/lib/websiteMeta';
import { Empty, Loading, Modal, PageHead } from '../ui';
import {
  SharedAdminFilters,
  SharedReviewSelect,
  SharedSourceBadge,
} from '../shared';
import { errorText } from '../errorText';

/**
 * 总后台 · 共享网站链接管理：
 *   · 与共享记事本管理同构：搜索 + 来源分类 + 审核状态筛选；
 *   · 用户分享默认待审核；平台分享由管理员新建（直接审核通过）并可编辑/删除；
 *   · 状态可选：待审核 / 审核通过 / 无效 / 异议 / 删除。
 */
export default function AdminSharedWebsiteLinks() {
  const queryClient = useQueryClient();
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'shared-website-links'],
    queryFn: listAdminSharedWebsiteLinks,
  });
  const [filters, setFilters] = useState<SharedFilterState>(EMPTY_SHARED_FILTERS);
  const [editing, setEditing] = useState<{ mode: 'create' } | { mode: 'edit'; item: SharedWebsiteLink } | null>(null);

  const review = useMutation({
    mutationFn: ({ id, status }: { id: number; status: SharedReviewStatus }) =>
      updateAdminSharedWebsiteLink(id, { review_status: status }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'shared-website-links'] });
      toast.success(tr('审核状态已更新'));
    },
    onError: (cause: unknown) => {
      toast.error(errorText(cause, tr('操作失败')));
    },
  });

  const rows = useMemo(() => data ?? [], [data]);
  const visible = useMemo(() => {
    const key = filters.keyword.trim().toLowerCase();
    return rows.filter((row) => {
      if (filters.source !== 'all' && row.source_kind !== filters.source) return false;
      if (filters.status !== 'all' && row.review_status !== filters.status) return false;
      if (!key) return true;
      return [
        row.code,
        row.name ?? '',
        row.url ?? '',
        row.username ?? '',
        row.source_owner_name ?? '',
        row.source_owner_email ?? '',
        row.source_collection_name ?? '',
      ]
        .join('\n')
        .toLowerCase()
        .includes(key);
    });
  }, [rows, filters]);

  if (isPending) return <Loading />;
  if (error) {
    return (
      <div className="card text-[13px] text-red-600">
        {tr('共享网站链接加载失败：{error}', {
          error: error instanceof Error ? error.message : tr('未知错误'),
        })}
      </div>
    );
  }

  return (
    <div>
      <PageHead
        title={tr('共享网站链接')}
        desc={tr('管理用户分享与平台分享的共享网站链接。用户分享默认「待审核」，审核通过后才会下发给用户端；平台可新建平台分享并编辑内容。')}
        extra={
          <button
            type="button"
            data-admin-shared-website-create=""
            className="btn btn-primary h-9"
            onClick={() => setEditing({ mode: 'create' })}
          >
            <Plus size={14} /> {tr('新建平台分享')}
          </button>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2" data-admin-shared-website-toolbar="">
        <SharedAdminFilters value={filters} onChange={setFilters} />
      </div>

      <div className="mb-3 flex flex-wrap gap-2 text-[12px] text-ink-2">
        <span className="rounded-full border border-gray-200 bg-white px-3 py-1">
          {tr('当前结果：')}
          <b className="font-mono text-ink">{visible.length}</b>
        </span>
        <span className="rounded-full border border-gray-200 bg-white px-3 py-1">
          {tr('待审核：')}
          <b className="font-mono text-ink">{rows.filter((row) => row.review_status === 'pending').length}</b>
        </span>
      </div>

      <div className="card !p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px]">
            <thead>
              <tr>
                <th className="th w-[86px]">{tr('编号')}</th>
                <th className="th w-[170px]">{tr('名称')}</th>
                <th className="th">{tr('网站链接')}</th>
                <th className="th w-[160px]">{tr('账号 / 密码')}</th>
                <th className="th w-[170px]">{tr('来源')}</th>
                <th className="th w-[128px]">{tr('审核状态')}</th>
                <th className="th w-[132px]">{tr('更新时间')}</th>
                <th className="th th-ops w-[104px]">{tr('操作')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id} data-admin-shared-website-row={row.id} className="align-top hover:bg-gray-50/60">
                  <td className="td font-mono text-[11px] text-ink-2">{row.code}</td>
                  <td className="td">
                    <div className="max-w-[170px] truncate text-[12.5px] font-medium text-ink" title={row.name ?? ''}>
                      {row.name || tr('未命名网站')}
                    </div>
                    <div className="max-w-[170px] truncate font-mono text-[10px] text-ink-3">{row.did}</div>
                  </td>
                  <td className="td">
                    <div className="max-w-[260px] truncate text-[12px] text-ink-2" title={row.url ?? ''}>
                      {row.url || '—'}
                    </div>
                  </td>
                  <td className="td">
                    <div className="max-w-[160px] truncate text-[12px] text-ink-1">{row.username || '—'}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-ink-3">{row.password ? PASSWORD_MASK : tr('未设置密码')}</div>
                  </td>
                  <td className="td">
                    <SharedSourceBadge
                      kind={row.source_kind}
                      owner={row.source_owner_name ? `${row.source_owner_name}${row.source_owner_email ? ` · ${row.source_owner_email}` : ''}` : ''}
                    />
                    <div className="mt-1 max-w-[160px] truncate text-[10.5px] text-ink-3">
                      {row.source_collection_name || '—'}
                    </div>
                  </td>
                  <td className="td">
                    <SharedReviewSelect
                      itemId={row.id}
                      value={row.review_status}
                      onChange={(status) => review.mutate({ id: row.id, status })}
                    />
                    {row.reviewed_at ? (
                      <div className="mt-1 whitespace-nowrap text-[10px] text-ink-3">{formatDateTime(row.reviewed_at)}</div>
                    ) : null}
                  </td>
                  <td className="td whitespace-nowrap text-[11.5px] text-ink-2">{formatDateTime(row.updated_at)}</td>
                  <td className="td">
                    <div className="flex justify-end">
                      <button
                        type="button"
                        data-admin-shared-website-edit={row.id}
                        className="btn btn-sm"
                        onClick={() => setEditing({ mode: 'edit', item: row })}
                      >
                        {tr('查看 / 编辑')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visible.length === 0 ? (
          <Empty
            text={
              filters.keyword.trim() || filters.source !== 'all' || filters.status !== 'all'
                ? tr('没有匹配的共享网站链接')
                : tr('还没有共享网站链接分享')
            }
          />
        ) : null}
      </div>

      {editing ? (
        <SharedWebsiteLinkFormModal
          key={editing.mode === 'edit' ? editing.item.id : 'create'}
          mode={editing.mode}
          item={editing.mode === 'edit' ? editing.item : null}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function SharedWebsiteLinkFormModal({
  mode,
  item,
  onClose,
}: {
  mode: 'create' | 'edit';
  item: SharedWebsiteLink | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(item?.name ?? '');
  const [url, setUrl] = useState(item?.url ?? '');
  const [username, setUsername] = useState(item?.username ?? '');
  const [password, setPassword] = useState(item?.password ?? '');
  const [loginStatus, setLoginStatus] = useState(normalizeWebsiteLoginStatus(item?.login_status ?? 'not_logged_in'));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (): Promise<void> => {
    setError('');
    const parsed = parseWebsiteUrl(url);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: name.trim() || null,
        url: parsed.url ?? '',
        username: username.trim() || null,
        password: password || null,
        login_status: loginStatus,
      };
      if (mode === 'create') {
        await createPlatformSharedWebsiteLink(payload);
        toast.success(tr('平台分享已创建并直接审核通过'));
      } else if (item) {
        await updateAdminSharedWebsiteLink(item.id, payload);
        toast.success(tr('共享网站链接已保存'));
      }
      await queryClient.invalidateQueries({ queryKey: ['admin', 'shared-website-links'] });
      onClose();
    } catch (cause) {
      setError(errorText(cause, tr('保存失败')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={mode === 'create' ? tr('新建平台分享网站链接') : tr('编辑共享网站链接 · {code}', { code: item?.code ?? '' })}
      width="560px"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {tr('取消')}
          </button>
          <button
            type="button"
            data-admin-shared-website-submit=""
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void submit()}
          >
            <Save size={14} /> {saving ? tr('保存中…') : tr('保存')}
          </button>
        </>
      }
    >
      {item ? (
        <div className="mb-3 flex flex-wrap gap-2 text-[11.5px] text-ink-2">
          <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-1 font-mono">{item.code}</span>
          <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-1">
            {tr('来源：')}
            {tr(item.source_kind === 'platform' ? '平台分享' : '用户分享')}
          </span>
          {item.source_collection_name ? (
            <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-1">
              {tr('来源集合：')}
              {item.source_collection_name}
            </span>
          ) : null}
          {item.source_owner_email ? (
            <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-1">{item.source_owner_email}</span>
          ) : null}
        </div>
      ) : null}
      <div className="grid gap-3">
        <label className="flabel">
          {tr('名称')}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            data-admin-shared-website-name=""
            className="input"
            placeholder={tr('网站名称（可选）')}
          />
        </label>
        <label className="flabel">
          {tr('网站链接')}
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            data-admin-shared-website-url=""
            className="input"
            placeholder="https://example.com"
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flabel">
            {tr('账号')}
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              data-admin-shared-website-username=""
              className="input"
              placeholder={tr('登录账号（可选）')}
            />
          </label>
          <label className="flabel">
            {tr('密码')}
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              data-admin-shared-website-password=""
              className="input"
              placeholder={tr('登录密码（可选）')}
            />
          </label>
        </div>
        <label className="flabel">
          {tr('登录状态')}
          <select
            value={loginStatus}
            onChange={(event) => setLoginStatus(normalizeWebsiteLoginStatus(event.target.value))}
            data-admin-shared-website-status=""
            className="input h-9"
          >
            {WEBSITE_LOGIN_STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {tr(option.label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-600">
          {error}
        </div>
      ) : null}
    </Modal>
  );
}
