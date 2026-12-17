import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { listAllProjects, listTenants, setTenantStatus } from '@/cloud/data';
import type { AdminProjectRow } from '@/cloud/data';
import type { TenantRow } from '@/cloud/types';
import { formatDateTime } from '@/lib/datetime';
import { ConfirmModal, Empty, Loading, Modal, PageHead, StatusBadge, useToast } from '../ui';

interface ProjectStat {
  projects: number;
  prompts: number;
}

export default function AdminTenants() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'tenants'],
    queryFn: async () => {
      const [tenants, projects] = await Promise.all([listTenants(), listAllProjects()]);
      return { tenants, projects };
    },
  });

  const [keyword, setKeyword] = useState('');
  const [detail, setDetail] = useState<TenantRow | null>(null);
  const [target, setTarget] = useState<TenantRow | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const stats = useMemo(() => {
    const map = new Map<string, ProjectStat>();
    for (const project of data?.projects ?? []) {
      const current = map.get(project.owner_id) ?? { projects: 0, prompts: 0 };
      current.projects += 1;
      current.prompts += project.prompts?.[0]?.count ?? 0;
      map.set(project.owner_id, current);
    }
    return map;
  }, [data?.projects]);

  const visible = useMemo(() => {
    const key = keyword.trim().toLowerCase();
    const rows = data?.tenants ?? [];
    if (!key) return rows;
    return rows.filter(
      (row) => row.display_name.toLowerCase().includes(key) || (row.email ?? '').toLowerCase().includes(key),
    );
  }, [data?.tenants, keyword]);

  const projectsOf = (ownerId: string): AdminProjectRow[] =>
    (data?.projects ?? []).filter((project) => project.owner_id === ownerId);

  const confirmToggle = async (): Promise<void> => {
    if (!target) return;
    const next = target.tenant_status === 'active' ? 'disabled' : 'active';
    if (next === 'disabled' && !reason.trim()) {
      toast('停用租户必须填写原因，将写入平台审计');
      return;
    }
    setBusy(true);
    try {
      await setTenantStatus(target.owner_id, next, reason.trim());
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      toast(next === 'disabled' ? '租户已停用，其写入操作将被数据库拒绝' : '租户已恢复');
      setTarget(null);
      setReason('');
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  if (isPending) return <Loading />;
  if (error) {
    return <div className="card text-[13px] text-red-600">租户加载失败：{error instanceof Error ? error.message : '未知错误'}</div>;
  }

  return (
    <div>
      <PageHead
        title="租户管理"
        desc="每个注册账号是一个租户。停用后该租户的所有写入会被数据库行级策略拒绝，登录也会被拒绝。"
        extra={
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索租户名或邮箱"
              className="input h-9 w-[240px] pl-8"
            />
          </div>
        }
      />

      <div className="card !p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px]">
            <thead>
              <tr>
                <th className="th">租户</th>
                <th className="th">邮箱</th>
                <th className="th">状态</th>
                <th className="th">项目</th>
                <th className="th">提示词</th>
                <th className="th">注册时间</th>
                <th className="th th-ops">操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((tenant) => {
                const stat = stats.get(tenant.owner_id) ?? { projects: 0, prompts: 0 };
                return (
                  <tr key={tenant.owner_id} className="hover:bg-gray-50/60">
                    <td className="td">
                      <div className="max-w-[200px] truncate font-medium text-ink">{tenant.display_name}</div>
                      <div className="max-w-[200px] truncate font-mono text-[10.5px] text-ink-3">
                        {tenant.owner_id}
                      </div>
                    </td>
                    <td className="td max-w-[220px] truncate text-[12px] text-ink-2">{tenant.email || '—'}</td>
                    <td className="td">
                      <StatusBadge
                        status={tenant.tenant_status}
                        tone={tenant.tenant_status === 'active' ? 'green' : 'red'}
                        label={tenant.tenant_status === 'active' ? '正常' : '已停用'}
                      />
                    </td>
                    <td className="td font-mono text-[12px]">{stat.projects}</td>
                    <td className="td font-mono text-[12px]">{stat.prompts}</td>
                    <td className="td text-[12px] text-ink-2">{formatDateTime(tenant.created_at)}</td>
                    <td className="td">
                      <div className="flex justify-end gap-1.5">
                        <button type="button" className="btn btn-sm" onClick={() => setDetail(tenant)}>
                          查看
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${tenant.tenant_status === 'active' ? 'btn-danger' : ''}`}
                          onClick={() => {
                            setTarget(tenant);
                            setReason('');
                          }}
                        >
                          {tenant.tenant_status === 'active' ? '停用' : '启用'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {visible.length === 0 ? <Empty text={keyword.trim() ? '没有匹配的租户' : '还没有租户注册'} /> : null}
      </div>

      {detail ? (
        <Modal title={`租户详情 · ${detail.display_name}`} width="640px" onClose={() => setDetail(null)}>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-[12.5px]">
              <Info label="租户名称" value={detail.display_name} />
              <Info label="邮箱" value={detail.email || '—'} />
              <Info label="注册时间" value={formatDateTime(detail.created_at)} />
              <Info label="状态" value={detail.tenant_status === 'active' ? '正常' : '已停用'} />
              <Info label="租户标识" value={detail.owner_id} mono />
              <Info
                label="规模"
                value={`${stats.get(detail.owner_id)?.projects ?? 0} 个项目 · ${
                  stats.get(detail.owner_id)?.prompts ?? 0
                } 条提示词`}
              />
            </div>

            <div>
              <div className="mb-2 text-[12.5px] font-medium text-ink">项目（只读）</div>
              {projectsOf(detail.owner_id).length === 0 ? (
                <div className="rounded-lg border border-dashed border-gray-200 py-6 text-center text-[12px] text-ink-3">
                  该租户还没有创建项目
                </div>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className="th">项目</th>
                      <th className="th">提示词</th>
                      <th className="th">创建时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projectsOf(detail.owner_id).map((project) => (
                      <tr key={project.id}>
                        <td className="td">{project.name}</td>
                        <td className="td font-mono text-[12px]">{project.prompts?.[0]?.count ?? 0}</td>
                        <td className="td text-[12px] text-ink-2">{formatDateTime(project.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </Modal>
      ) : null}

      {target ? (
        <ConfirmModal
          title={target.tenant_status === 'active' ? '停用租户' : '恢复租户'}
          danger={target.tenant_status === 'active'}
          confirmText={busy ? '处理中…' : target.tenant_status === 'active' ? '确认停用' : '确认启用'}
          requireReason={target.tenant_status === 'active'}
          reason={reason}
          onReasonChange={setReason}
          onClose={() => {
            if (!busy) setTarget(null);
          }}
          onConfirm={() => {
            if (!busy) void confirmToggle();
          }}
          message={
            target.tenant_status === 'active' ? (
              <>
                停用后，「{target.display_name}」将无法登录，且数据库会拒绝其全部写入
                （项目、提示词）。已存在的数据不会被删除，恢复后立即可用。
              </>
            ) : (
              <>恢复后，「{target.display_name}」可以重新登录并继续编辑自己的项目与提示词。</>
            )
          }
        />
      ) : null}
    </div>
  );
}

function Info({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50/60 px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-wide text-ink-3">{label}</div>
      <div className={`mt-0.5 break-all text-ink ${mono ? 'font-mono text-[11px]' : ''}`}>{value}</div>
    </div>
  );
}
