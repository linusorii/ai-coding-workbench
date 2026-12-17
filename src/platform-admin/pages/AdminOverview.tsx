import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  ArrowUpRight,
  Building2,
  Database,
  Download,
  FolderKanban,
  HardDrive,
  MessagesSquare,
  NotebookPen,
  ShieldOff,
  UserPlus,
} from 'lucide-react';
import { Link } from 'react-router';
import { fetchAdminOverview, listAdminAudit, listTenants } from '@/cloud/data';
import { LOCAL_MODE } from '@/local-mode';
import { formatBytes } from '@/cloud/attachments';
import { formatDateTime } from '@/lib/datetime';
import { Empty, Loading, PageHead, StatusBadge } from '../ui';
import { actionLabel } from '../labels';

/**
 * 运营概览：只展示能从数据库直接算出来的事实。
 *
 * 没有"活跃用户 / 留存 / 收入"这类当前数据模型算不出来的指标 —— 占位数字比空着更糟，
 * 它会让运营把假数据当成真的。
 */
export default function AdminOverview() {
  return LOCAL_MODE ? <LocalDataOverview /> : <CloudAdminOverview />;
}

function CloudAdminOverview() {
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
          概览加载失败：{error instanceof Error ? error.message : '未知错误'}
        </div>
      </div>
    );
  }

  const { overview, tenants, audit } = data;

  return (
    <div>
      <PageHead
        title="运营概览"
        desc="平台侧的租户与内容规模。数字直接来自云数据库，按当前时刻统计。"
        extra={
          <Link to="/admin/tenants" className="btn btn-sm">
            租户管理 <ArrowUpRight size={13} />
          </Link>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi icon={<Building2 size={14} />} label="租户总数" value={overview.tenants} />
        <Kpi icon={<UserPlus size={14} />} label="近 7 日新增" value={overview.newTenants7d} />
        <Kpi icon={<ShieldOff size={14} />} label="已停用租户" value={overview.disabledTenants} />
        <Kpi icon={<FolderKanban size={14} />} label="项目总数" value={overview.projects} />
        <Kpi icon={<MessagesSquare size={14} />} label="提示词总数" value={overview.prompts} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
        <div className="card">
          <div className="card-title">
            <span>最近注册的租户</span>
            <Link to="/admin/tenants" className="text-[12px] font-normal text-brand hover:underline">
              全部
            </Link>
          </div>
          {tenants.length === 0 ? (
            <Empty text="还没有租户注册" />
          ) : (
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">租户</th>
                  <th className="th">状态</th>
                  <th className="th">项目</th>
                  <th className="th">注册时间</th>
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
                        label={tenant.tenant_status === 'active' ? '正常' : '已停用'}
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
            <span>平台操作记录</span>
            <Link to="/admin/audit" className="text-[12px] font-normal text-brand hover:underline">
              全部
            </Link>
          </div>
          {audit.length === 0 ? (
            <Empty text="暂无平台操作" />
          ) : (
            <ul className="space-y-2.5">
              {audit.map((row) => (
                <li key={row.id} className="flex items-start justify-between gap-3 border-b border-gray-100 pb-2.5 last:border-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="text-[12.5px] text-ink">
                      {row.actor_name || '平台账号'} · {actionLabel(row.action)}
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

/**
 * 本地单机版的数据总览。
 *
 * 只显示能从本机数据算出来的事实：项目 / 提示词 / 记事本 / 分组数量、数据文件大小、
 * 最近修改的项目。没有"活跃用户、留存、收入"这类本机算不出的指标 —— 编不出来就不显示。
 */
function LocalDataOverview() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'local-stats'],
    queryFn: fetchAdminOverview,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });

  if (isPending) return <Loading />;
  if (error) {
    return (
      <div className="card">
        <div className="text-[13px] text-red-600">
          概览加载失败：{error instanceof Error ? error.message : '未知错误'}（本地数据服务可能没运行）
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHead
        title="数据总览"
        desc="本机 data/db.json 的规模、大小与最近变动。数字由本地服务实时统计，不含云端数据。"
        extra={
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              void (async () => {
                const res = await fetch('/api/export');
                if (!res.ok) return;
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = `promptdesk-backup-${new Date().toISOString().slice(0, 10)}.json`;
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 10_000);
              })();
            }}
          >
            <Download size={13} /> 导出数据备份
          </button>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi icon={<FolderKanban size={14} />} label="项目" value={data.projects} />
        <Kpi icon={<MessagesSquare size={14} />} label="提示词" value={data.prompts} />
        <Kpi icon={<NotebookPen size={14} />} label="记事本" value={data.notebooks ?? 0} />
        <Kpi icon={<Building2 size={14} />} label="分组" value={data.groups ?? 0} />
        <Kpi
          icon={<HardDrive size={14} />}
          label="数据文件"
          value={formatBytes(data.sizeBytes ?? 0)}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <div className="card">
          <div className="card-title">
            <span>最近修改的项目</span>
            <Link to="/admin/projects" className="text-[12px] font-normal text-brand hover:underline">
              全部
            </Link>
          </div>
          {(data.recentProjects ?? []).length === 0 ? (
            <Empty text="还没有项目" />
          ) : (
            <table className="w-full">
              <thead>
                <tr>
                  <th className="th">项目</th>
                  <th className="th">提示词</th>
                  <th className="th">最近修改</th>
                </tr>
              </thead>
              <tbody>
                {(data.recentProjects ?? []).map((row) => (
                  <tr key={row.id}>
                    <td className="td">
                      <Link
                        to={`/projects/${row.id}`}
                        className="max-w-[240px] truncate font-medium text-ink hover:text-brand"
                      >
                        {row.name}
                      </Link>
                    </td>
                    <td className="td font-mono text-[12px]">{row.prompt_count}</td>
                    <td className="td text-[12px] text-ink-2">{formatDateTime(row.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="card">
          <div className="card-title">
            <span>数据文件</span>
            <span className="text-[11.5px] font-normal text-ink-3">复制该文件即完成备份</span>
          </div>
          <div className="space-y-2.5 text-[12.5px] leading-5">
            <div className="flex items-start gap-2">
              <Database size={13} className="mt-0.5 shrink-0 text-ink-3" />
              <code className="min-w-0 break-all rounded-sm bg-gray-50 px-1.5 py-0.5 font-mono text-[11.5px] text-ink-2">
                {data.dbFile ?? 'data/db.json'}
              </code>
            </div>
            <div className="flex items-center justify-between text-ink-2">
              <span className="text-ink-3">文件大小</span>
              <span className="font-mono">{formatBytes(data.sizeBytes ?? 0)}</span>
            </div>
            <div className="flex items-center justify-between text-ink-2">
              <span className="text-ink-3">附件</span>
              <span className="font-mono">{data.files ?? 0} 个</span>
            </div>
            <div className="flex items-center justify-between text-ink-2">
              <span className="text-ink-3">数据范围</span>
              <span>单机 · 仅本机</span>
            </div>
            <p className="border-t border-gray-100 pt-2 text-[11.5px] leading-5 text-ink-3">
              本地版没有租户与操作审计：这两块依赖云端多租户模型，本机不存在对应数据，因此不在此展示。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
