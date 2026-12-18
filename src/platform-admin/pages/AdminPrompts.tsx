import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import { downloadAttachment } from '@/cloud/attachments';
import { fetchTenantNameMap, listAllPrompts, type AdminPromptRow } from '@/cloud/data';
import { formatDateTime } from '@/lib/datetime';
import { richToText, sanitizeRich, toEditorHtml } from '@/lib/richtext';
import { Empty, Loading, Modal, PageHead } from '../ui';
import { tr } from '@/lib/i18n';

/**
 * 后台详情里的附件同样可下载：prompt_files 的读策略对平台管理员放行，
 * 不接这个点击就变成了"看着像按钮、点了没反应"的假交互。
 */
function onAttachmentClick(event: React.MouseEvent<HTMLDivElement>): void {
  const chip = (event.target as HTMLElement).closest('[data-attachment]');
  if (!chip) return;
  event.preventDefault();
  void downloadAttachment(
    Number(chip.getAttribute('data-file') ?? 0),
    chip.getAttribute('data-name') ?? tr('附件'),
  ).catch((cause) => {
    toast.error(cause instanceof Error ? cause.message : tr('附件下载失败'));
  });
}

export default function AdminPrompts() {
  const { data, isPending, error } = useQuery({
    queryKey: ['admin', 'prompts'],
    queryFn: async () => {
      const [prompts, names] = await Promise.all([listAllPrompts(300), fetchTenantNameMap()]);
      return { prompts, names };
    },
  });
  const [keyword, setKeyword] = useState('');
  const [detail, setDetail] = useState<AdminPromptRow | null>(null);

  const visible = useMemo(() => {
    const rows = data?.prompts ?? [];
    const key = keyword.trim().toLowerCase();
    if (!key) return rows;
    return rows.filter((row) =>
      [row.code, row.module ?? '', richToText(row.content), richToText(row.refined_summary), row.tool ?? '', row.model ?? '', row.projects?.name ?? '']
        .join('\n')
        .toLowerCase()
        .includes(key),
    );
  }, [data?.prompts, keyword]);

  if (isPending) return <Loading />;
  if (error) {
    return <div className="card text-[13px] text-red-600">{tr('提示词加载失败：{error}', { error: error instanceof Error ? error.message : tr('未知错误') })}</div>;
  }

  return (
    <div>
      <PageHead
        title={tr('提示词总览')}
        desc={tr('最近 300 条提示词（按创建时间倒序）。用于了解平台内容规模与质量，平台侧不改写租户内容。')}
        extra={
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder={tr('搜索编号、内容、项目')}
              className="input input-icon-left h-9 w-[260px]"
            />
          </div>
        }
      />

      <div className="card !p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px]">
            <thead>
              <tr>
                <th className="th">{tr('编号')}</th>
                <th className="th">{tr('租户 / 项目')}</th>
                <th className="th">{tr('模块')}</th>
                <th className="th">{tr('提示词内容')}</th>
                <th className="th">{tr('提炼总结')}</th>
                <th className="th">{tr('工具')}</th>
                <th className="th">{tr('模型')}</th>
                <th className="th">{tr('创建时间')}</th>
                <th className="th th-ops">{tr('操作')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((prompt) => (
                <tr key={prompt.id} className="align-top hover:bg-gray-50/60">
                  <td className="td font-mono text-[11px] text-ink-2">{prompt.code}</td>
                  <td className="td">
                    <div className="max-w-[180px] truncate text-[12.5px]">
                      {data?.names.get(prompt.projects?.owner_id ?? '') ?? '—'}
                    </div>
                    <div className="max-w-[180px] truncate text-[11px] text-ink-3">
                      {prompt.projects?.name || '—'}
                    </div>
                  </td>
                  <td className="td max-w-[110px] truncate text-[12px]">{prompt.module || '—'}</td>
                  <td className="td">
                    <div className="clamp-2 max-w-[320px] whitespace-pre-wrap text-[12px] leading-5 text-ink-2">
                      {richToText(prompt.content).trim() || tr('（空内容）')}
                    </div>
                  </td>
                  <td className="td">
                    <div className="clamp-2 max-w-[260px] whitespace-pre-wrap text-[12px] leading-5 text-ink-2">
                      {richToText(prompt.refined_summary).trim() || '—'}
                    </div>
                  </td>
                  <td className="td max-w-[100px] truncate text-[12px]">{prompt.tool || '—'}</td>
                  <td className="td max-w-[100px] truncate text-[12px]">{prompt.model || '—'}</td>
                  <td className="td whitespace-nowrap text-[11.5px] text-ink-2">{formatDateTime(prompt.created_at)}</td>
                  <td className="td">
                    <div className="flex justify-end">
                      <button type="button" className="btn btn-sm" onClick={() => setDetail(prompt)}>
                        {tr('详情')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visible.length === 0 ? <Empty text={keyword.trim() ? tr('没有匹配的提示词') : tr('还没有提示词')} /> : null}
      </div>

      {detail ? (
        <Modal title={`提示词 ${detail.code}`} width="720px" onClose={() => setDetail(null)}>
          <div className="mb-3 grid grid-cols-2 gap-3 text-[12px]">
            <Info label={tr('租户')} value={data?.names.get(detail.projects?.owner_id ?? '') ?? '—'} />
            <Info label={tr('项目')} value={detail.projects?.name ?? '—'} />
            <Info label={tr('模块')} value={detail.module || '—'} />
            <Info label={tr('更新时间')} value={formatDateTime(detail.updated_at)} />
            <Info label={tr('使用工具')} value={detail.tool || '—'} />
            <Info label={tr('使用模型')} value={detail.model || '—'} />
          </div>
          <div className="mb-1.5 text-[11px] uppercase tracking-wide text-ink-3">{tr('提示词内容')}</div>
          <div
            className="rt-view max-h-[40vh] overflow-auto rounded-lg border border-gray-200 bg-gray-50/60 px-4 py-3 text-[12.5px] leading-6 text-ink"
            onClick={onAttachmentClick}
            dangerouslySetInnerHTML={{ __html: sanitizeRich(toEditorHtml(detail.content)) }}
          />
          <div className="mb-1.5 mt-3 text-[11px] uppercase tracking-wide text-ink-3">{tr('提炼总结（通用版）')}</div>
          <div
            className="rt-view max-h-[26vh] overflow-auto rounded-lg border border-gray-200 bg-gray-50/60 px-4 py-3 text-[12.5px] leading-6 text-ink"
            onClick={onAttachmentClick}
            dangerouslySetInnerHTML={{ __html: sanitizeRich(toEditorHtml(detail.refined_summary)) }}
          />
        </Modal>
      ) : null}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50/60 px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-wide text-ink-3">{label}</div>
      <div className="mt-0.5 truncate text-ink">{value}</div>
    </div>
  );
}
