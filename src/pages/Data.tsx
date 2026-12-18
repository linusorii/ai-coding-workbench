import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Check,
  CloudDownload,
  Copy,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  History,
  Info,
  Loader2,
  MessagesSquare,
  NotebookPen,
  Power,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  createBackup,
  fetchBackups,
  fetchClientStats,
  restoreBackup,
  type BackupSnapshot,
} from '@/client/api';
import { formatBytes } from '@/cloud/attachments';
import { clearWorkspaceCache } from '@/cloud/cache';
import { formatDateTime } from '@/lib/datetime';
import { errorText, getClientBridge, type BackupPreview } from '@/lib/native';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * 数据与备份（本地客户端专属页，/data）。
 *
 * 数据只在本机：页面展示客户端宿主信息（client:hello）、数据规模（/api/stats）、
 * 按天快照（/api/backups）与最近修改的项目；危险操作（恢复快照 / 覆盖导入 / 关闭服务）
 * 一律先弹确认，并在文案里说清当前数据会怎样被处理。
 */
export default function Data() {
  const queryClient = useQueryClient();
  const [restoreTarget, setRestoreTarget] = useState<BackupSnapshot | null>(null);
  const [importPreview, setImportPreview] = useState<BackupPreview | null>(null);
  const [quitOpen, setQuitOpen] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [copied, setCopied] = useState(false);
  const [picking, setPicking] = useState(false);

  const helloQuery = useQuery({
    queryKey: ['client', 'hello'],
    queryFn: () => getClientBridge().hello(),
    staleTime: Infinity,
    retry: false,
  });
  const statsQuery = useQuery({
    queryKey: ['client', 'stats'],
    queryFn: fetchClientStats,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const backupsQuery = useQuery({
    queryKey: ['client', 'backups'],
    queryFn: fetchBackups,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const refreshAll = async (): Promise<void> => {
    clearWorkspaceCache();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['client'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
      queryClient.invalidateQueries({ queryKey: ['project-groups'] }),
      queryClient.invalidateQueries({ queryKey: ['notebooks'] }),
      queryClient.invalidateQueries({ queryKey: ['prompts'] }),
    ]);
  };

  const backupNow = useMutation({
    mutationFn: createBackup,
    onSuccess: async (result) => {
      toast.success(`已创建快照 ${result.created}`);
      await queryClient.invalidateQueries({ queryKey: ['client'] });
    },
    onError: (cause) => toast.error(errorText(cause, '创建快照失败')),
  });

  const restore = useMutation({
    mutationFn: (name: string) => restoreBackup(name),
    onSuccess: async (result) => {
      setRestoreTarget(null);
      await refreshAll();
      toast.success(`已恢复到 ${result.name}，恢复前数据已存为 ${result.safety}`);
    },
    onError: (cause) => toast.error(errorText(cause, '恢复快照失败')),
  });

  const doExport = async (): Promise<void> => {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const result = await getClientBridge().exportBackup({ suggestedName: `promptdesk-backup-${today}.json` });
      if (result.saved) toast.success(`备份已保存到 ${result.path}`);
    } catch (cause) {
      toast.error(errorText(cause, '导出备份失败'));
    }
  };

  const doReveal = async (target: 'db' | 'data' | 'backups'): Promise<void> => {
    try {
      await getClientBridge().reveal(target);
    } catch (cause) {
      toast.error(errorText(cause, '打开目录失败'));
    }
  };

  const doPickImport = async (): Promise<void> => {
    if (picking) return;
    setPicking(true);
    try {
      const preview = await getClientBridge().pickBackup();
      if (preview.picked) setImportPreview(preview);
    } catch (cause) {
      toast.error(errorText(cause, '读取备份文件失败'));
    } finally {
      setPicking(false);
    }
  };

  const confirmImport = useMutation({
    mutationFn: () => getClientBridge().confirmImport(),
    onSuccess: async (result) => {
      setImportPreview(null);
      await refreshAll();
      toast.success(
        `已导入 ${result.counts.projects} 个项目 · ${result.counts.prompts} 条提示词，原数据已另存为安全副本`,
      );
    },
    onError: (cause) => toast.error(errorText(cause, '导入失败')),
  });

  const confirmQuit = useMutation({
    mutationFn: () => getClientBridge().quit(),
    onSuccess: () => {
      setQuitOpen(false);
      setStopped(true);
    },
    onError: (cause) => toast.error(errorText(cause, '关闭本地服务失败')),
  });

  const copyPath = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('复制失败，请手动选中路径复制');
    }
  };

  if (stopped) {
    return (
      <div data-client-stopped className="mx-auto flex min-h-[60vh] max-w-[520px] items-center justify-center">
        <div className="v-card flex w-full flex-col items-center gap-3 px-6 py-10 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-surface-2 text-ink-2">
            <Power size={20} />
          </span>
          <div className="text-[15px] font-semibold text-ink-1">本地客户端服务已停止</div>
          <p className="text-[12.5px] leading-5 text-ink-2">
            可以关闭这个页面了。下次使用请双击项目目录里的 <code className="font-mono text-[11.5px]">一键启动.bat</code>，
            数据仍然保存在本机客户端目录中。
          </p>
        </div>
      </div>
    );
  }

  const hello = helloQuery.data;
  const stats = statsQuery.data;
  const backups = backupsQuery.data?.items ?? [];

  return (
    <div className="mx-auto max-w-[1080px] space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-ink-1">数据与备份</h1>
          <p className="mt-1 text-[13px] leading-5 text-ink-2">
            提示词数据只保存在这台电脑上，由本地客户端宿主读写；每天自动留一份快照，可随时导出或恢复。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-action="export-backup"
            onClick={() => void doExport()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] font-medium text-ink-1 transition-colors hover:bg-hover"
          >
            <Download size={15} /> 导出备份
          </button>
          <button
            type="button"
            data-action="backup-now"
            onClick={() => backupNow.mutate()}
            disabled={backupNow.isPending}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {backupNow.isPending ? <Loader2 size={14} className="animate-spin" /> : <Archive size={15} />}
            立即备份
          </button>
        </div>
      </header>

      {/* 数据概览 */}
      {statsQuery.isPending ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {[0, 1, 2, 3, 4].map((index) => (
            <div key={index} className="h-[86px] animate-pulse rounded-xl border border-line bg-surface-2" />
          ))}
        </div>
      ) : statsQuery.error ? (
        <div className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2.5 text-[12.5px] text-danger">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" />
          <span>数据概览加载失败：{errorText(statsQuery.error, '未知错误')}</span>
        </div>
      ) : stats ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatTile icon={<Database size={13} />} label="项目" value={stats.projects} />
          <StatTile icon={<MessagesSquare size={13} />} label="提示词" value={stats.prompts} />
          <StatTile icon={<NotebookPen size={13} />} label="记事本" value={stats.notebooks ?? 0} />
          <StatTile icon={<FolderOpen size={13} />} label="分组" value={stats.groups ?? 0} />
          <StatTile icon={<HardDrive size={13} />} label="数据文件" value={formatBytes(stats.sizeBytes ?? 0)} />
        </div>
      ) : null}

      {/* 客户端信息 */}
      <section data-client-info className="v-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-ink-1">本机客户端</h2>
            <p className="mt-0.5 text-[12px] text-ink-3">
              {hello?.flavor === 'desktop'
                ? '桌面客户端：独立窗口运行，数据仍保存在本机数据目录。'
                : '浏览器宿主：页面在浏览器中运行，数据由本机进程读写。'}
            </p>
          </div>
          {hello ? (
            <span className="inline-flex items-center gap-1.5 rounded-pill bg-surface-2 px-2.5 py-1 text-[11.5px] font-medium text-ink-2">
              <span className="v-live-dot" /> v{hello.version}
            </span>
          ) : null}
        </div>

        {helloQuery.isPending ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="h-[42px] animate-pulse rounded-md bg-surface-2" />
            ))}
          </div>
        ) : helloQuery.error || !hello ? (
          <div className="mt-4 flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2.5 text-[12.5px] text-danger">
            <TriangleAlert size={14} className="mt-0.5 shrink-0" />
            <span>客户端信息读取失败：{errorText(helloQuery.error, '宿主没有响应')}</span>
          </div>
        ) : (
          <>
            <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <InfoRow label="版本">{hello.version}</InfoRow>
              <InfoRow label="本机地址">
                <span className="font-mono text-[12px]">{hello.origin}</span>
                <span className="ml-2 text-ink-3">端口 {hello.port}</span>
              </InfoRow>
              <InfoRow label="数据文件">
                <code className="break-all font-mono text-[11.5px] text-ink-2">{hello.dbFile}</code>
                <button
                  type="button"
                  onClick={() => void copyPath(hello.dbFile)}
                  aria-label="复制数据文件路径"
                  className="ml-1.5 inline-flex h-6 w-6 translate-y-1 items-center justify-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
                >
                  {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
                </button>
              </InfoRow>
              <InfoRow label="备份目录">
                <code className="break-all font-mono text-[11.5px] text-ink-2">{hello.backupsDir}</code>
              </InfoRow>
              <InfoRow label="启动时间">{formatDateTime(hello.startedAt)}</InfoRow>
              <InfoRow label="数据目录">
                <code className="break-all font-mono text-[11.5px] text-ink-2">{hello.dataDir}</code>
              </InfoRow>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line-soft pt-3">
              <button
                type="button"
                data-action="reveal-db"
                onClick={() => void doReveal('db')}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                <Database size={13} /> 在资源管理器中显示数据文件
              </button>
              <button
                type="button"
                data-action="open-data-dir"
                onClick={() => void doReveal('data')}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                <FolderOpen size={13} /> 打开数据目录
              </button>
              <button
                type="button"
                data-action="open-backups-dir"
                onClick={() => void doReveal('backups')}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink-1 transition-colors hover:bg-hover"
              >
                <FolderOpen size={13} /> 打开备份目录
              </button>
            </div>
          </>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
        {/* 按天快照 */}
        <section className="v-card flex min-w-0 flex-col p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-ink-1">
                <History size={15} className="text-ink-3" /> 按天快照
              </h2>
              <p className="mt-0.5 text-[12px] text-ink-3">
                服务每天第一次写入时自动生成，保留最近 {backupsQuery.data?.keep ?? 14} 份；恢复前会把当前数据另存为安全副本。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void backupsQuery.refetch()}
              aria-label="刷新快照列表"
              title="刷新快照列表"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
            >
              <RefreshCw size={13} className={backupsQuery.isFetching ? 'animate-spin' : undefined} />
            </button>
          </div>

          <div className="mt-3 min-h-0 flex-1">
            {backupsQuery.isPending ? (
              <div className="space-y-1.5">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="h-[46px] animate-pulse rounded-lg bg-surface-2" />
                ))}
              </div>
            ) : backupsQuery.error ? (
              <div className="rounded-lg bg-danger-soft px-3 py-2.5 text-[12.5px] text-danger">
                快照列表加载失败：{errorText(backupsQuery.error, '未知错误')}
              </div>
            ) : backups.length === 0 ? (
              <div className="grid min-h-[92px] place-items-center rounded-lg border border-dashed border-line-strong text-[12px] text-ink-3">
                还没有快照，点右上角「立即备份」生成第一份。
              </div>
            ) : (
              <ul className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line">
                {backups.map((item) => (
                  <li
                    key={item.name}
                    data-backup-item={item.name}
                    className="flex items-center gap-3 bg-surface px-3 py-2.5 transition-colors hover:bg-hover"
                  >
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-surface-2 text-ink-2">
                      <Archive size={14} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[12px] text-ink-1">{item.name}</div>
                      <div className="mt-0.5 text-[11px] text-ink-3">
                        {formatBytes(item.size)} · {formatDateTime(item.createdAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-action="restore-backup"
                      onClick={() => setRestoreTarget(item)}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] text-ink-1 transition-colors hover:bg-hover"
                    >
                      <Upload size={12} /> 恢复
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <div className="flex min-w-0 flex-col gap-4">
          {/* 最近修改的项目 */}
          <section className="v-card p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold text-ink-1">最近修改的项目</h2>
              <Link to="/projects" className="text-[12px] font-medium text-brand hover:underline">
                全部
              </Link>
            </div>
            {statsQuery.isPending ? (
              <div className="mt-3 space-y-2">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="h-8 animate-pulse rounded-md bg-surface-2" />
                ))}
              </div>
            ) : (stats?.recentProjects ?? []).length === 0 ? (
              <div className="mt-3 text-[12.5px] text-ink-3">还没有项目。</div>
            ) : (
              <ul className="mt-2 divide-y divide-line-soft">
                {(stats?.recentProjects ?? []).map((row) => (
                  <li key={row.id} className="flex items-center gap-3 py-2 first:pt-1 last:pb-1">
                    <Link
                      to={`/projects/${row.id}`}
                      className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink-1 hover:text-brand"
                      title={row.name}
                    >
                      {row.name}
                    </Link>
                    <span className="shrink-0 font-mono text-[11px] text-ink-3">{row.prompt_count} 条</span>
                    <span className="hidden shrink-0 text-[11px] text-ink-3 sm:inline">{formatDateTime(row.updated_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 导入与迁移 */}
          <section className="v-card p-5">
            <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-ink-1">
              <Info size={15} className="text-ink-3" /> 导入与迁移
            </h2>
            <div className="mt-3 space-y-2">
              <button
                type="button"
                data-action="import-backup"
                onClick={() => void doPickImport()}
                disabled={picking}
                className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:bg-hover disabled:opacity-60"
              >
                {picking ? <Loader2 size={15} className="animate-spin text-ink-3" /> : <Upload size={15} className="text-ink-3" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium text-ink-1">从备份文件导入</span>
                  <span className="mt-0.5 block text-[11.5px] text-ink-3">选择之前导出的 JSON 备份，覆盖前会自动留安全副本。</span>
                </span>
              </button>
              <Link
                to="/import"
                className="flex items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2.5 transition-colors hover:bg-hover"
              >
                <CloudDownload size={15} className="text-ink-3" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium text-ink-1">从云端导入旧数据</span>
                  <span className="mt-0.5 block text-[11.5px] text-ink-3">用早期云端账号登录一次，把旧项目搬到本机（一次性迁移工具）。</span>
                </span>
              </Link>
            </div>
            <div className="mt-3 flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[11.5px] leading-5 text-ink-2">
              <ShieldAlert size={13} className="mt-0.5 shrink-0 text-warning" />
              <span>恢复快照、导入备份都会覆盖本机当前数据；覆盖前会自动生成一份安全副本，仍建议先「导出备份」。</span>
            </div>
          </section>

          {/* 关闭服务 */}
          <section className="v-card flex items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-ink-1">关闭本地服务</div>
              <div className="mt-0.5 text-[11.5px] leading-5 text-ink-3">
                停止宿主进程后本页将无法读写数据，直到重新运行 一键启动.bat。
              </div>
            </div>
            <button
              type="button"
              data-action="quit-client"
              onClick={() => setQuitOpen(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-[12px] text-ink-1 transition-colors hover:border-danger hover:text-danger"
            >
              <Power size={13} /> 关闭服务
            </button>
          </section>
        </div>
      </div>

      {/* 恢复快照确认 */}
      <Dialog open={restoreTarget !== null} onOpenChange={(open) => (!open ? setRestoreTarget(null) : undefined)}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <TriangleAlert size={16} className="text-danger" /> 恢复快照
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              将用快照 <span className="font-mono text-[12px] text-ink-1">{restoreTarget?.name}</span> 覆盖当前全部数据：
              {stats ? `当前 ${stats.projects} 个项目 · ${stats.prompts} 条提示词` : '当前数据'} 会回到生成该快照时的状态。
              恢复前会自动把当前数据另存为 <span className="font-mono text-[11.5px] text-ink-1">db.before-restore-*.json</span> 安全副本。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => setRestoreTarget(null)}
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={restore.isPending}
              onClick={() => restoreTarget && restore.mutate(restoreTarget.name)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {restore.isPending ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              确认恢复
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 导入确认 */}
      <Dialog open={importPreview !== null} onOpenChange={(open) => (!open ? setImportPreview(null) : undefined)}>
        <DialogContent className="max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <TriangleAlert size={16} className="text-warning" /> 从备份文件导入
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              已选取 <span className="font-mono text-[12px] text-ink-1">{importPreview?.name}</span>
              {typeof importPreview?.size === 'number' ? `（${formatBytes(importPreview.size)}）` : ''}，包含{' '}
              {importPreview?.counts?.projects ?? 0} 个项目 · {importPreview?.counts?.prompts ?? 0} 条提示词 ·{' '}
              {importPreview?.counts?.notebooks ?? 0} 个记事本 · {importPreview?.counts?.groups ?? 0} 个分组。
              导入会覆盖本机现有数据，覆盖前会自动另存一份 <span className="font-mono text-[11.5px] text-ink-1">db.before-import-*.json</span> 安全副本。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => setImportPreview(null)}
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={confirmImport.isPending}
              onClick={() => confirmImport.mutate()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {confirmImport.isPending ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              确认导入并覆盖
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 关闭服务确认 */}
      <Dialog open={quitOpen} onOpenChange={(open) => (!open ? setQuitOpen(false) : undefined)}>
        <DialogContent className="max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[16px]">
              <Power size={16} className="text-danger" /> 关闭本地服务
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-ink-2">
              关闭后本机宿主进程会退出，当前页面无法继续读写数据（数据本身不受影响）。
              下次使用请重新双击 <span className="font-mono text-[12px] text-ink-1">一键启动.bat</span>。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => setQuitOpen(false)}
              className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={confirmQuit.isPending}
              onClick={() => confirmQuit.mutate()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-danger px-3.5 text-[13px] font-medium text-on-danger transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {confirmQuit.isPending ? <Loader2 size={14} className="animate-spin" /> : <Power size={14} />}
              关闭服务
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatTile({ icon, label, value }: { icon: ReactNode; label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-panel px-4 py-3.5">
      <div className="flex items-center gap-1.5 text-ink-3">
        {icon}
        <span className="text-[11px] font-medium uppercase tracking-[0.04em]">{label}</span>
      </div>
      <div className="tnum mt-1.5 text-[21px] font-semibold leading-7 tracking-[-0.01em] text-ink-1">
        {typeof value === 'number' ? value.toLocaleString('zh-CN') : value}
      </div>
    </div>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-ink-3">{label}</dt>
      <dd className="mt-0.5 min-w-0 break-words text-[12.5px] leading-5 text-ink-1">{children}</dd>
    </div>
  );
}
