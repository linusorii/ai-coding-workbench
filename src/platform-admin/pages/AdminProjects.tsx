import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { listAllProjects, listProjectPromptsAsAdmin, type AdminProjectRow } from '@/cloud/data';
import { formatDateTime } from '@/lib/datetime';
import { richToText } from '@/lib/richtext';
import { Empty, Loading, Modal, PageHead, StatusBadge } from '../ui';

export default function AdminProjects() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'projects'],
    queryFn: listAllProjects,
  });
  const [keyword, setKeyword] = useState('');
  const [detail, setDetail] = useState<AdminProjectRow | null>(null);

  const visible = useMemo(() => {
    const rows = data ?? [];
    const key = keyword.trim().toLowerCase();
    if (!key) return rows;
    return rows.filter((row) =>
      [row.name, row.description ?? '', row.profiles?.display_name ?? '', row.profiles?.email ?? '']
        .join('\n')
        .toLowerCase()
        .includes(key),
    );
  }, [data, keyword]);

  if (isPending) return <Loading />;
  if (error) {
    return <div className="card text-[13px] text-red-600">项目加载失败：{error instanceof Error ? error.message : '未知错误'}</div>;
  }

  return (
    <div>
      <PageHead
        title="项目总览"
        desc="全平台的项目清单。平台侧只读：可以查看项目与其提示词，不能代租户修改内容。"
        extra={
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索项目或租户"
              className="input h-9 w-[240px] pl-8"
            />
          </div>
        }
      />

      <div className="card !p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead>
              <tr>
                <th className="th">项目</th>
                <th className="th">所属租户</th>
                <th className="th">租户状态</th>
                <th className="th">提示词</th>
                <th className="th">创建时间</th>
                <th className="th">更新时间</th>
                <th className="th th-ops">操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((project) => (
                <tr key={project.id} className="hover:bg-gray-50/60">
                  <td className="td">
                    <div className="max-w-[260px] truncate font-medium text-ink">{project.name}</div>
                    <div className="max-w-[260px] truncate text-[11.5px] text-ink-3">
                      {project.description?.trim() || '暂无描述'}
                    </div>
                  </td>
                  <td className="td">
                    <div className="truncate text-[12.5px]">{project.profiles?.display_name || '—'}</div>
                    <div className="truncate text-[11px] text-ink-3">{project.profiles?.email || ''}</div>
                  </td>
                  <td className="td">
                    <StatusBadge
                      status={project.profiles?.tenant_status ?? ''}
                      tone={project.profiles?.tenant_status === 'active' ? 'green' : 'red'}
                      label={project.profiles?.tenant_status === 'active' ? '正常' : '已停用'}
                    />
                  </td>
                  <td className="td font-mono text-[12px]">{project.prompts?.[0]?.count ?? 0}</td>
                  <td className="td text-[12px] text-ink-2">{formatDateTime(project.created_at)}</td>
                  <td className="td text-[12px] text-ink-2">{formatDateTime(project.updated_at)}</td>
                  <td className="td">
                    <div className="flex justify-end">
                      <button type="button" className="btn btn-sm" onClick={() => setDetail(project)}>
                        查看提示词
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visible.length === 0 ? <Empty text={keyword.trim() ? '没有匹配的项目' : '还没有项目'} /> : null}
      </div>

      {detail ? (
        <ProjectPromptsModal project={detail} onClose={() => setDetail(null)} />
      ) : null}
    </div>
  );
}

function ProjectPromptsModal({ project, onClose }: { project: AdminProjectRow; onClose: () => void }) {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'project-prompts', project.id],
    queryFn: () => listProjectPromptsAsAdmin(project.id),
  });

  return (
    <Modal title={`提示词 · ${project.name}`} width="920px" onClose={onClose}>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3">
        <span>租户：{project.profiles?.display_name || '—'}</span>
        <span>共 {data?.length ?? project.prompts?.[0]?.count ?? 0} 条</span>
        <span>只读视图</span>
      </div>

      {isPending ? (
        <Loading />
      ) : error ? (
        <div className="text-[12.5px] text-red-600">
          加载失败：{error instanceof Error ? error.message : '未知错误'}
        </div>
      ) : (data?.length ?? 0) === 0 ? (
        <Empty text="该项目还没有提示词" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px]">
            <thead>
              <tr>
                <th className="th w-[42px]">#</th>
                <th className="th w-[92px]">编号</th>
                <th className="th w-[120px]">模块</th>
                <th className="th">提示词内容</th>
                <th className="th">提炼总结</th>
                <th className="th w-[110px]">使用工具</th>
                <th className="th w-[110px]">使用模型</th>
              </tr>
            </thead>
            <tbody>
              {data?.map((prompt, index) => (
                <tr key={prompt.id} className="align-top">
                  <td className="td font-mono text-[11.5px] text-ink-3">{String(index + 1).padStart(2, '0')}</td>
                  <td className="td font-mono text-[11px]">{prompt.code}</td>
                  <td className="td text-[12px]">{prompt.module || '—'}</td>
                  <td className="td">
                    <div className="clamp-2 max-w-[330px] whitespace-pre-wrap text-[12px] leading-5 text-ink-2">
                      {richToText(prompt.content).trim() || '（空）'}
                    </div>
                  </td>
                  <td className="td">
                    <div className="clamp-2 max-w-[240px] whitespace-pre-wrap text-[12px] leading-5 text-ink-2">
                      {richToText(prompt.refined_summary).trim() || '—'}
                    </div>
                  </td>
                  <td className="td text-[12px]">{prompt.tool || '—'}</td>
                  <td className="td text-[12px]">{prompt.model || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
