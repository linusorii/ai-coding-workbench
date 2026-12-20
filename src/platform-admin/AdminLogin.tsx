import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2, LockKeyhole, ShieldCheck, Smartphone } from 'lucide-react';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';
import { useI18n, tr } from '@/lib/i18n';
import { ADMIN_DOCUMENT_TITLE, useDocumentTitle } from '@/lib/useDocumentTitle';

/**
 * 总后台独立登录页（/admin/login）：
 *   · 仅手机号 + 密码登录，不提供邮箱验证码 / 第三方登录 / 注册入口；
 *   · 全屏独立布局（非工作台之上的毛玻璃弹窗），品牌面板 + 登录卡片；
 *   · 登录成功后回到 next 指定的后台地址；非管理员账号被拒绝并自动退出；
 *   · 云模式下仍走平台统一登录页 /login。
 */
export default function AdminLogin() {
  const { session, isAdmin, sessionReady, signIn, signOut } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [rejected, setRejected] = useState(false);
  useDocumentTitle(LOCAL_MODE ? ADMIN_DOCUMENT_TITLE : null);

  const next = useMemo(() => {
    const raw = params.get('next') || '/admin';
    return raw === '/admin' || raw.startsWith('/admin/') || raw === '/admin/login' ? (raw === '/admin/login' ? '/admin' : raw) : '/admin';
  }, [params]);

  useEffect(() => {
    if (!session) return;
    if (isAdmin) {
      navigate(next, { replace: true });
      return;
    }
    if (!rejected) {
      setRejected(true);
      setError(tr('该账号没有总后台权限'));
      void signOut();
    }
  }, [session, isAdmin, next, navigate, rejected, signOut]);

  if (!LOCAL_MODE) return <Navigate to="/login?next=%2Fadmin" replace />;
  if (session && isAdmin) return <Navigate to={next} replace />;

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) return;
    setError('');
    const clean = phone.trim();
    if (!/^1\d{10}$/.test(clean)) {
      setError(tr('请输入 11 位手机号'));
      return;
    }
    if (!password) {
      setError(tr('请输入密码'));
      return;
    }
    setPending(true);
    setRejected(false);
    try {
      await signIn(clean, password);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('登录失败，请稍后重试'));
    } finally {
      setPending(false);
    }
  };

  if (!sessionReady) {
    return (
      <div data-admin-login-loading className="grid min-h-[100dvh] place-items-center bg-[#f5f7f6] text-[#475467]">
        <div className="flex items-center gap-2 text-[13px]">
          <Loader2 size={16} className="animate-spin" /> {tr('正在恢复登录状态…')}
        </div>
      </div>
    );
  }

  return (
    <div data-admin-login className="flex min-h-[100dvh] w-full items-center justify-center bg-[#f5f7f6] p-5 sm:p-8">
      <form
        data-admin-login-form
        className="w-full max-w-[392px] rounded-2xl border border-[#e4e7ec] bg-white p-7 shadow-[0_18px_50px_rgba(15,46,29,0.08),0_2px_6px_rgba(15,46,29,0.04)] sm:p-8"
        onSubmit={submit}
        noValidate
      >
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-gradient-to-br from-green-400 to-[#12805c] text-[13px] font-bold text-white">
            {tr('提')}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-semibold text-[#101828]">{t.product.name}</div>
            <div className="text-[10.5px] text-[#98a2b3]">{tr('平台总后台')}</div>
          </div>
        </div>

        <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[#101828]">{tr('登录平台总后台')}</h2>
        <p className="mt-1.5 text-[12.5px] leading-5 text-[#667085]">
          {tr('请使用平台管理员手机号与密码登录。')}
        </p>

        <div className="mt-6 space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-[#344054]">{tr('手机号')}</span>
            <span className="relative block">
              <Smartphone size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#98a2b3]" />
              <input
                data-admin-login-phone
                autoFocus
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                maxLength={11}
                value={phone}
                disabled={pending}
                onChange={(event) => {
                  setPhone(event.target.value.replace(/\D/g, '').slice(0, 11));
                  if (error) setError('');
                }}
                placeholder={tr('请输入 11 位手机号')}
                className="h-11 w-full rounded-lg border border-[#d0d5dd] bg-white pl-9 pr-3 text-[14px] text-[#101828] outline-none transition-colors placeholder:text-[#98a2b3] focus:border-[#12805c] focus:ring-2 focus:ring-[#12805c]/12 disabled:opacity-60"
              />
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-[#344054]">{tr('密码')}</span>
            <span className="relative block">
              <LockKeyhole size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#98a2b3]" />
              <input
                data-admin-login-password
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                disabled={pending}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError('');
                }}
                placeholder={tr('请输入密码')}
                className="h-11 w-full rounded-lg border border-[#d0d5dd] bg-white pl-9 pr-10 text-[14px] text-[#101828] outline-none transition-colors placeholder:text-[#98a2b3] focus:border-[#12805c] focus:ring-2 focus:ring-[#12805c]/12 disabled:opacity-60"
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label={showPassword ? tr('隐藏密码') : tr('显示密码')}
                onClick={() => setShowPassword((value) => !value)}
                className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md text-[#98a2b3] transition-colors hover:bg-[#f2f4f7] hover:text-[#344054]"
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </span>
          </label>
        </div>

        {error ? (
          <div
            data-admin-login-error
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-lg border border-[#fecdca] bg-[#fef3f2] px-3 py-2 text-[12.5px] leading-5 text-[#b42318]"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        <button
          data-admin-login-submit
          type="submit"
          disabled={pending}
          className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#12805c] text-[14px] font-medium text-white transition-colors hover:bg-[#0d6b4c] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? <Loader2 size={16} className="animate-spin" /> : null}
          {pending ? tr('登录中…') : tr('登录')}
          {!pending ? <ArrowRight size={15} /> : null}
        </button>

        <div className="mt-5 flex items-center justify-center gap-1.5 text-[11.5px] text-[#98a2b3]">
          <ShieldCheck size={12} /> {tr('仅平台管理员账号可登录')}
        </div>
      </form>
    </div>
  );
}
