import { useState } from 'react';
import { CloudDownload, Loader2, ShieldAlert } from 'lucide-react';
import { cloud } from '@/cloud/config';
import { importLocalData } from '@/cloud/data';
import { useAuth } from '@/cloud/auth';
import { tr } from '@/lib/i18n';

/**
 * 从云端把现有数据搬到本机（一次性工具）。
 *
 * 只在本地版需要：切换存储后本机是空库，而旧数据还在 WorkBuddy 云服务里。
 * 这里用云端账号登录一次、把项目/提示词/分组/附件整包读出，再覆盖写入本机 `data/db.json`。
 * 导入是覆盖式的，所以界面上把「会覆盖本机数据」说清楚，不让人误点。
 */
export default function ImportFromCloud() {
  const { refreshProfile } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ projects: number; prompts: number; groups: number } | null>(null);

  const run = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError('');
    setDone(null);
    setLog([]);
    const push = (line: string) => setLog((prev) => [...prev, line]);

    try {
      push(tr('登录云端账号…'));
      const { data, error: signInError } = await cloud.auth.signInWithPassword({ email, password });
      if (signInError || !data?.user) {
        throw new Error(signInError?.message || tr('云端登录失败，请检查邮箱与密码'));
      }
      const uid = data.user.id;
      push(tr('已登录（{uid}…），开始读取数据', { uid: uid.slice(0, 6) }));

      const need = async <T,>(label: string, promise: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> => {
        const { data: rows, error: queryError } = await promise;
        if (queryError) {
          const message = (queryError as { message?: string }).message || tr('查询失败');
          throw new Error(tr('{label}：{message}', { label, message }));
        }
        push(tr('{label} {count} 条', { label, count: String(Array.isArray(rows) ? rows.length : 0) }));
        return (rows ?? []) as T;
      };

      const groups = await need<unknown[]>(
        tr('分组'),
        cloud.database.from('project_groups').select('*').eq('owner_id', uid),
      );
      const projects = await need<unknown[]>(
        tr('项目'),
        cloud.database.from('projects').select('*').eq('owner_id', uid),
      );
      const prompts = await need<unknown[]>(
        tr('提示词'),
        cloud.database.from('prompts').select('*').eq('owner_id', uid),
      );

      // 附件可能包含较大 base64，单独读并容错（老库可能没有这张表）
      let files: unknown[] = [];
      try {
        files = await need<unknown[]>(tr('附件'), cloud.database.from('prompt_files').select('*').eq('owner_id', uid));
      } catch {
        push(tr('附件读取失败（可忽略，仅附件缺失）'));
      }

      const profileRow = await need<unknown[]>(
        tr('档案'),
        cloud.database.from('profiles').select('*').eq('owner_id', uid).limit(1),
      );

      push(tr('写入本机…'));
      const localProfile = (profileRow[0] ?? {}) as Record<string, unknown>;
      await importLocalData({
        profile: {
          owner_id: 'local',
          display_name: (localProfile.display_name as string) || tr('本地用户'),
          email: (localProfile.email as string) || email,
          tenant_status: 'active',
          account_type: 'tenant',
        },
        projects,
        project_groups: groups,
        prompts,
        project_notebooks: [],
        prompt_files: files,
      });

      const result = { projects: projects.length, prompts: prompts.length, groups: groups.length };
      setDone(result);
      push(tr('完成：请刷新页面查看'));
      await refreshProfile();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('导入失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[560px]">
      <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink-1">{tr('从云端导入数据')}</h1>
      <p className="mt-1.5 text-[12.5px] leading-5 text-ink-2">
        {tr('把以前存在 WorkBuddy 云服务里的项目、提示词、分组与附件搬到本机。用当年那个云端账号登录一次即可。')}
      </p>

      <div className="mt-4 rounded-lg bg-warning-soft px-3 py-2 text-[11.5px] leading-5 text-ink-2">
        <ShieldAlert size={13} className="mr-1 inline text-warning" />
        {tr('导入会覆盖本机现有数据。如果本机已经有内容，请先在侧边栏「导出数据备份」存一份。')}
      </div>

      <form
        className="mt-4 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <label className="block">
          <span className="mb-1 block text-[12px] text-ink-2">{tr('云端账号邮箱')}</span>
          <input
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="h-9 w-full rounded-md border border-line bg-surface-2 px-3 text-[13px] text-ink-1 outline-none transition-colors focus:border-brand"
            placeholder="name@example.com"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] text-ink-2">{tr('密码')}</span>
          <input
            type="password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="h-9 w-full rounded-md border border-line bg-surface-2 px-3 text-[13px] text-ink-1 outline-none transition-colors focus:border-brand"
          />
        </label>

        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <CloudDownload size={14} />}
          {tr('读取并导入本机')}
        </button>
      </form>

      {error ? (
        <div className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-[12px] text-danger">
          {error}
        </div>
      ) : null}

      {log.length > 0 ? (
        <pre className="mt-3 max-h-48 overflow-auto rounded-md border border-line bg-surface-2 px-3 py-2 font-mono text-[11px] leading-5 text-ink-3">
          {log.join('\n')}
        </pre>
      ) : null}

      {done ? (
        <div className="mt-3 rounded-md bg-success-soft px-3 py-2 text-[12px] text-ink-1">
          {tr('导入完成：{projects} 个项目 · {prompts} 条提示词 · {groups} 个分组。', {
            projects: String(done.projects),
            prompts: String(done.prompts),
            groups: String(done.groups),
          })}
          <a href="/projects" className="ml-2 text-brand underline">
            {tr('打开我的项目')}
          </a>
        </div>
      ) : null}
    </div>
  );
}
