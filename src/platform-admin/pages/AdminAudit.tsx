import { useQuery } from '@tanstack/react-query';
import { listAdminAudit } from '@/cloud/data';
import { formatDateTime } from '@/lib/datetime';
import { Empty, Loading, PageHead } from '../ui';
import { actionLabel } from '../labels';
import { tr } from '@/lib/i18n';

export default function AdminAudit() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'audit'],
    queryFn: () => listAdminAudit(200),
  });

  if (isPending) return <Loading />;
  if (error) {
    return <div className="card text-[13px] text-red-600">{tr('审计加载失败：{error}', { error: error instanceof Error ? error.message : tr('未知错误') })}</div>;
  }

  const rows = data ?? [];

  return (
    <div>
      <PageHead
        title={tr('操作审计')}
        desc={tr('平台侧敏感操作留痕。记录由数据库函数在完成变更的同一事务里写入，不能由前端伪造或删除。')}
      />

      <div className="card !p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px]">
            <thead>
              <tr>
                <th className="th w-[170px]">{tr('时间')}</th>
                <th className="th w-[160px]">{tr('操作人')}</th>
                <th className="th w-[150px]">{tr('动作')}</th>
                <th className="th">{tr('对象')}</th>
                <th className="th">{tr('详情')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="align-top hover:bg-gray-50/60">
                  <td className="td whitespace-nowrap text-[12px] text-ink-2">{formatDateTime(row.created_at, true)}</td>
                  <td className="td">
                    <div className="text-[12.5px]">{row.actor_name || tr('平台账号')}</div>
                    <div className="max-w-[150px] truncate font-mono text-[10.5px] text-ink-3">{row.actor_id}</div>
                  </td>
                  <td className="td text-[12.5px]">{actionLabel(row.action)}</td>
                  <td className="td max-w-[220px] break-all font-mono text-[11px] text-ink-2">{row.target || '—'}</td>
                  <td className="td">
                    <pre className="max-w-[420px] whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-ink-2">
                      {row.detail ? JSON.stringify(row.detail, null, 2) : '—'}
                    </pre>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 0 ? <Empty text={tr('还没有平台操作记录')} /> : null}
      </div>
    </div>
  );
}
