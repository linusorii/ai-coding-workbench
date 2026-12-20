import { useState } from 'react';
import { Loader2, LogOut, ShieldCheck } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { tr } from '@/lib/i18n';
import {
  getSharedCloudAccount,
  isSharedCloudSignedIn,
  loginSharedCloud,
  clearSharedCloudSession,
  type SharedCloudAccount,
} from '@/lib/sharedCloud';

/**
 * 云端共享账号登录条（桌面客户端专用）。
 *
 * 只有「共享记事本 / 共享网站链接」上云，其余数据留在本机；所以桌面端需要一条独立的
 * 云端账号登录入口：登录后分享才能归属到你、后台审核记录才能对上人。
 * 浏览器（线上站点）本来就是同源登录，不渲染这条。
 */
export function SharedCloudLoginBar({ onSignedIn }: { onSignedIn?: () => void }) {
  const [signedIn, setSignedIn] = useState(isSharedCloudSignedIn());
  const [account, setAccount] = useState<SharedCloudAccount | null>(getSharedCloudAccount());
  const [open, setOpen] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  const submit = async (): Promise<void> => {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const next = await loginSharedCloud(identifier.trim(), password);
      setAccount(next);
      setSignedIn(true);
      setOpen(false);
      setPassword('');
      onSignedIn?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('登录失败'));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <div
        data-shared-cloud-bar=""
        className="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft bg-surface-2 px-3 py-1.5 text-[11.5px] text-ink-2"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ShieldCheck size={12} className="shrink-0 text-ink-3" />
          {signedIn ? (
            <span className="truncate">
              {tr('云端共享账号：{name}', { name: account?.name || account?.email || tr('已登录') })}
            </span>
          ) : (
            <span className="truncate">{tr('分享到共享池需要登录云端账号，其它数据仍保存在本机')}</span>
          )}
        </span>
        {signedIn ? (
          <button
            type="button"
            data-shared-cloud-logout=""
            onClick={() => {
              clearSharedCloudSession();
              setSignedIn(false);
              setAccount(null);
            }}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11.5px] text-ink-3 transition-colors hover:bg-hover hover:text-ink-1"
          >
            <LogOut size={11} /> {tr('退出')}
          </button>
        ) : (
          <button
            type="button"
            data-shared-cloud-login=""
            onClick={() => setOpen(true)}
            className="inline-flex h-6 shrink-0 items-center rounded-md border border-line-strong bg-surface px-2 text-[11.5px] text-ink-2 transition-colors hover:bg-hover hover:text-ink-1"
          >
            {tr('登录云端账号')}
          </button>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-shared-cloud-login-dialog="" className="w-[min(400px,calc(100vw-32px))] sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="text-[16px]">{tr('登录云端共享账号')}</DialogTitle>
            <DialogDescription className="text-[12px] text-ink-3">
              {tr('用于分享与同步共享池；你的项目、提示词、记事本仍只保存在本机。')}
            </DialogDescription>
          </DialogHeader>
          <form
            className="mt-3 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="block">
              <span className="mb-1 block text-[12px] text-ink-2">{tr('手机号或邮箱')}</span>
              <input
                data-shared-cloud-account=""
                autoFocus
                value={identifier}
                onChange={(event) => {
                  setIdentifier(event.target.value);
                  if (error) setError('');
                }}
                className="input h-9 w-full"
                placeholder={tr('例如 16657165727')}
                autoComplete="username"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] text-ink-2">{tr('密码')}</span>
              <input
                data-shared-cloud-password=""
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError('');
                }}
                className="input h-9 w-full"
                placeholder={tr('请输入密码')}
                autoComplete="current-password"
              />
            </label>
            {error ? (
              <p data-shared-cloud-error="" className="rounded-md bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger">
                {error}
              </p>
            ) : null}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex h-8 items-center rounded-md border border-line px-3 text-[12px] text-ink-2 hover:bg-hover"
              >
                {tr('取消')}
              </button>
              <button
                type="submit"
                data-shared-cloud-submit=""
                disabled={pending || !identifier.trim() || !password}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-[12px] font-medium text-white hover:bg-brand-strong disabled:opacity-60"
              >
                {pending ? <Loader2 size={12} className="animate-spin" /> : null}
                {tr('登录')}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
