import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { listAllProjects, type AdminProjectRow } from '@/cloud/data';
import { formatDateTime } from '@/lib/datetime';
import { Empty, Loading, PageHead } from '../ui';
import { tr } from '@/lib/i18n';

/** 创作项目：只展示项目名称、归属账号与提示词数量，不读取 / 不展示提示词内容。 */
export default function AdminProjects() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'projects'],
    queryFn: listAllProjects,
  });
  const [keyword, setKeyword] = useState('');

  const visible = useMemo(() => {
    const rows = data ?? [];
    const key = keyword.trim().toLowerCase();
    if (!key) return rows;
    return rows.filter((row) =>
      [row.name, row.owner_name ?? '', row.profiles?.display_name ?? '', row.profiles?.email ?? '']
        .join('\n')
        .toLowerCase()
        .includes(key),
    );
  }, [data, keyword]);

  if (isPending) return <Loading />;
  if (error) {
    return <div className="card text-[13px] text-red-600">{tr('创作项目加载失败：{error}', { error: error instanceof Error ? error.message : tr('未知错误') })}</div>;
  }

  const rows: AdminProjectRow[] = data ?? [];
  const totalPrompts = rows.reduce((sum, row) => sum + (row.prompts?.[0]?.count ?? 0), 0);

  return (
    <div>
      <PageHead
        title={tr('创作项目')}
        desc={tr('按账号查看每个创作项目有多少条提示词。平台侧只读数量，不查看、不编辑具体内容。')}
        extra={
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder={tr('搜索项目或账号')}
              className="input input-icon-left h-9 w-[240px]"
            />
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap gap-3 text-[12px] text-ink-2">
        <span className="rounded-full border border-gray-200 bg-white px-3 py-1">{tr('项目总数：')}<b className="font-mono text-ink">{rows.length}</b></span>
        <span className="rounded-full border border-gray-200 bg-white px-3 py-1">{tr('提示词总数：')}<b className="font-mono text-ink">{totalPrompts}</b></span>
      </div>

      <div className="card !p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr>
                <th className="th">{tr('项目')}</th>
                <th className="th">{tr('所属账号')}</th>
                <th className="th">{tr('提示词数量')}</th>
                <th className="th">{tr('创建时间')}</th>
                <th className="th">{tr('更新时间')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((project) => (
                <tr key={project.id} className="hover:bg-gray-50/60">
                  <td className="td">
                    <div className="max-w-[280px] truncate font-medium text-ink">{project.name}</div>
                    <div className="font-mono text-[10.5px] text-ink-3">#{project.id}</div>
                  </td>
                  <td className="td">
                    <div className="truncate text-[12.5px]">
                      {project.profiles?.display_name || project.owner_name || '—'}
                    </div>
                    <div className="truncate text-[11px] text-ink-3">{project.profiles?.email || ''}</div>
                  </td>
                  <td className="td font-mono text-[13px] font-semibold text-ink">{project.prompts?.[0]?.count ?? 0}</td>
                  <td className="td text-[12px] text-ink-2">{formatDateTime(project.created_at)}</td>
                  <td className="td text-[12px] text-ink-2">{formatDateTime(project.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visible.length === 0 ? <Empty text={keyword.trim() ? tr('没有匹配的项目') : tr('还没有项目')} /> : null}
      </div>
    </div>
  );
}
