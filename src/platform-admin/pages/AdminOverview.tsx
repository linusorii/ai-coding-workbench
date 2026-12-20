import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ArrowUpRight, Building2, FolderKanban, MessagesSquare, ShieldOff, UserPlus } from 'lucide-react';
import { Link } from 'react-router';
import { fetchAdminOverview, listAdminAudit, listTenants } from '@/cloud/data';
import { formatDateTime } from '@/lib/datetime';
import { Empty, Loading, PageHead, StatusBadge } from '../ui';
import { actionLabel } from '../labels';
import { tr } from '@/lib/i18n';

/**
 * 运营概览：只展示能从数据库直接算出来的事实。
 *
 * 没有"活跃用户 / 留存 / 收入"这类当前数据模型算不出来的指标 —— 占位数字比空着更糟，
 * 它会让运营把假数据当成真的。
 */
export default function AdminOverview() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'overview'],
    queryFn: async () => {
      const [overview, tenants, audit] = await Promise.all([
        fetchAdminOverview(),
        listTenants(),
        listAdminAudit(8),
      ]);
      return { overview, tenants: tenants.slice(0, 6), audit };
    },
  });

  if (isPending) return <Loading />;
  if (error) {
    return (
      <div className="card">
        <div className="text-[13px] text-red-600">
          {tr('概览加载失败：{error}', {
            error: error instanceof Error ? error.message : tr('未知错误'),
          })}
        </div>
      </div>
    );
  }

  const { overview, tenants, audit } = data;

  return (
    <div>
      <PageHead
        title={tr('运营概览')}
        desc={tr('平台侧的用户账号与项目规模统计。数字直接来自当前账号数据，按当前时刻统计。')}
        extra={
          <Link to="/admin/accounts" className="btn btn-sm">
            {tr('用户账号')}<ArrowUpRight size={13} />
          </Link>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi icon={<Building2 size={14} />} label={tr('账号总数')} value={overview.tenants} />
        <Kpi icon={<UserPlus size={14} />} label={tr('近 7 日新增账号')} value={overview.newTenants7d} />
        <Kpi icon={<ShieldOff size={14} />} label={tr('已停用账号')} value={overview.disabledTenants} />
        <Kpi icon={<FolderKanban size={14} />} label={tr('项目总数')} value={overview.projects} />
        <Kpi icon={<MessagesSquare size={14} />} label={tr('提示词总数')} value={overview.prompts} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
        <div className="card">
          <div className="card-title">
            <span>{tr('最近注册的账号')}</span>
            <Link to="/admin/accounts" className="text-[12px] font-normal text-brand hover:underline">
              {tr('全部')}
            </Link>
          </div>
          {tenants.length === 0 ? (
            <Empty text={tr('还没有账号注册')} />
          ) : (
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">{tr('账号')}</th>
                  <th className="th">{tr('状态')}</th>
                  <th className="th">{tr('项目')}</th>
                  <th className="th">{tr('注册时间')}</th>
                </tr>
              </thead>
              <tbody>
                {tenants.map((tenant) => (
                  <tr key={tenant.owner_id}>
                    <td className="td">
                      <div className="max-w-[180px] truncate font-medium text-ink">{tenant.display_name}</div>
                      <div className="max-w-[180px] truncate text-[11.5px] text-ink-3">{tenant.email || '—'}</div>
                    </td>
                    <td className="td">
                      <StatusBadge
                        status={tenant.tenant_status}
                        tone={tenant.tenant_status === 'active' ? 'green' : 'red'}
                        label={tenant.tenant_status === 'active' ? tr('正常') : tr('已停用')}
                      />
                    </td>
                    <td className="td font-mono text-[12px]">{tenant.projects?.[0]?.count ?? 0}</td>
                    <td className="td text-[12px] text-ink-2">{formatDateTime(tenant.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <div className="card-title">
            <span>{tr('管理员操作记录')}</span>
            
          </div>
          {audit.length === 0 ? (
            <Empty text={tr('暂无平台操作')} />
          ) : (
            <ul className="space-y-2.5">
              {audit.map((row) => (
                <li key={row.id} className="flex items-start justify-between gap-3 border-b border-gray-100 pb-2.5 last:border-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="text-[12.5px] text-ink">
                      {row.actor_name || tr('平台账号')} · {actionLabel(row.action)}
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-ink-3">
                      {row.target || '—'}
                      {row.detail && typeof row.detail.reason === 'string' && row.detail.reason
                        ? ` · ${row.detail.reason}`
                        : ''}
                    </div>
                  </div>
                  <div className="shrink-0 text-[11px] text-ink-3">{formatDateTime(row.created_at)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function Kpi({ icon, label, value }: { icon: ReactNode; label: string; value: ReactNode }) {
  return (
    <div className="card !p-4">
      <div className="flex items-center gap-1.5 text-ink-3">
        {icon}
        <span className="kpi-label">{label}</span>
      </div>
      <div className="kpi-value mt-1.5">
        {typeof value === 'number' ? value.toLocaleString('zh-CN') : value}
      </div>
    </div>
  );
}
