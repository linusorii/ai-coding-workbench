import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2, Mail, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/cloud/auth';
import { LAYER_BASE_Z } from '@/lib/layerDepth';
import { useI18n, tr } from '@/lib/i18n';

type LoginMode = 'password' | 'email';

/**
 * 首次进入本机客户端的登录门槛：
 * 覆盖在工作台之上的居中弹窗，背景模糊可见，但不可关闭（无 X、无遮罩点击关闭、Escape 无效）。
 *
 * 两种登录方式：
 *   · 账号密码登录：账号支持邮箱或手机号；平台总后台入口（/admin）默认展示这一模式；
 *   · 邮箱验证码登录：验证码在演示模式下由服务端直接回显并自动填入输入框。
 * 另保留 Google / Microsoft 本机登录按钮，不请求真实第三方。
 */
export default function LoginGate({ defaultMode = 'email' }: { defaultMode?: LoginMode }) {
  const { requestEmailCode, completeSignUp, oauthSignIn, signIn } = useAuth();
  const { t } = useI18n();
  const [mode, setMode] = useState<LoginMode>(defaultMode);
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<'password' | 'email' | 'google' | 'microsoft' | null>(null);

  const switchMode = (next: LoginMode): void => {
    if (pending || sending || next === mode) return;
    setMode(next);
    setError('');
  };

  const sendCode = async () => {
    if (sending || pending) return;
    setError('');
    const value = email.trim();
    if (!value) {
      setError(tr('请输入邮箱'));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError(tr('请输入正确的邮箱地址'));
      return;
    }
    setSending(true);
    try {
      const result = await requestEmailCode(value);
      setCode(result.devCode ?? '');
      setSent(true);
      toast.success(tr('验证码已发送，并已回显到上方输入框（演示模式）。'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('验证码请求失败，请稍后重试'));
    } finally {
      setSending(false);
    }
  };

  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError('');
    if (!account.trim() || !password) {
      setError(tr('请填写账号与密码'));
      return;
    }
    setPending('password');
    try {
      await signIn(account.trim(), password);
      toast.success(tr('登录成功'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('登录失败，请稍后重试'));
    } finally {
      setPending(null);
    }
  };

  const submitEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError('');
    if (!sent) {
      await sendCode();
      return;
    }
    if (code.trim().length < 4) {
      setError(tr('请输入 6 位验证码'));
      return;
    }
    setPending('email');
    try {
      await completeSignUp({
        email: email.trim(),
        code: code.trim(),
        password: '',
        verificationId: 'local',
        isExistingUser: false,
      });
      toast.success(tr('登录成功'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('登录失败，请稍后重试'));
    } finally {
      setPending(null);
    }
  };

  const oauth = async (provider: 'google' | 'microsoft') => {
    if (pending || sending) return;
    setError('');
    setPending(provider);
    try {
      await oauthSignIn(provider);
      toast.success(tr('登录成功'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('第三方登录失败，请稍后重试'));
    } finally {
      setPending(null);
    }
  };

  const busy = pending !== null || sending;
  const inputCls =
    'h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand disabled:opacity-60';
  const tabCls = (active: boolean): string =>
    `h-8 rounded-md text-[12.5px] font-medium transition-colors ${
      active
        ? 'bg-surface text-ink-1 shadow-sm'
        : 'text-ink-3 hover:text-ink-1'
    } disabled:opacity-60`;

  return (
    <div
      data-login-gate-backdrop
      className="fixed inset-0 flex items-center justify-center p-4"
      style={{
        zIndex: LAYER_BASE_Z,
        background: 'color-mix(in srgb, var(--canvas) 26%, transparent)',
        backdropFilter: 'blur(20px) saturate(160%)',
        WebkitBackdropFilter: 'blur(20px) saturate(160%)',
      }}
    >
      <div
        data-login-gate
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-gate-title"
        className="max-h-[calc(100dvh-32px)] w-full max-w-[420px] overflow-y-auto rounded-2xl border border-line bg-surface p-6 shadow-pop"
      >
        <div className="flex items-center gap-2.5">
          <img src="/logo.svg" alt="" className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold tracking-[-0.01em] text-ink-1">{t.product.name}</div>
            <div className="truncate text-[10.5px] text-ink-3">{t.product.tagline}</div>
          </div>
        </div>

        <h2 id="login-gate-title" className="mt-5 text-[18px] font-semibold tracking-[-0.01em] text-ink-1">
          {tr('登录 AI创作工作栈')}
        </h2>
        <p className="mt-1 text-[12.5px] leading-5 text-ink-3">
          {tr('首次使用需要先登录，登录后才能进入工作台。')}
        </p>

        <div
          role="tablist"
          aria-label={tr('登录方式')}
          className="mt-4 grid grid-cols-2 gap-1 rounded-lg bg-surface-2 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'password'}
            data-login-mode="password"
            disabled={busy}
            onClick={() => switchMode('password')}
            className={tabCls(mode === 'password')}
          >
            {tr('账号密码登录')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'email'}
            data-login-mode="email"
            disabled={busy}
            onClick={() => switchMode('email')}
            className={tabCls(mode === 'email')}
          >
            {tr('邮箱验证码登录')}
          </button>
        </div>

        {mode === 'password' ? (
          <form className="mt-4 space-y-3.5" onSubmit={submitPassword} noValidate>
            <label className="block">
              <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('账号')}</span>
              <span className="relative block">
                <UserRound size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
                <input
                  data-login-account
                  autoFocus
                  type="text"
                  inputMode="email"
                  autoComplete="username"
                  value={account}
                  disabled={busy}
                  onChange={(event) => {
                    setAccount(event.target.value);
                    if (error) setError('');
                  }}
                  placeholder={tr('邮箱或手机号')}
                  className={inputCls + ' pl-9'}
                />
              </span>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('密码')}</span>
              <span className="relative block">
                <input
                  data-login-password
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  disabled={busy}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (error) setError('');
                  }}
                  placeholder={tr('请输入密码')}
                  className={inputCls + ' pr-10'}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={showPassword ? tr('隐藏密码') : tr('显示密码')}
                  onClick={() => setShowPassword((value) => !value)}
                  className="absolute right-1 top-1 grid h-8 w-8 place-items-center rounded-sm text-ink-3 transition-colors hover:text-ink-1"
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </span>
            </label>

            {error ? (
              <div
                data-login-error
                role="alert"
                className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-[12.5px] leading-5 text-danger"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            ) : null}

            <button
              data-login-password-submit
              type="submit"
              disabled={busy}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary text-[13.5px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending === 'password' ? <Loader2 size={15} className="animate-spin" /> : null}
              {pending === 'password' ? tr('登录中…') : tr('登录')}
              {pending !== 'password' ? <ArrowRight size={15} /> : null}
            </button>
          </form>
        ) : (
          <form className="mt-4 space-y-3.5" onSubmit={submitEmail} noValidate>
            <label className="block">
              <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('邮箱')}</span>
              <span className="relative block">
                <Mail size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
                <input
                  data-login-email
                  autoFocus
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  disabled={busy}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (error) setError('');
                  }}
                  placeholder="you@example.com"
                  className={inputCls + ' pl-9'}
                />
              </span>
            </label>

            <div>
              <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('验证码')}</span>
              <div className="flex gap-2">
                <input
                  data-login-code
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  disabled={busy}
                  onChange={(event) => {
                    setCode(event.target.value.replace(/\D/g, '').slice(0, 6));
                    if (error) setError('');
                  }}
                  placeholder={tr('6 位验证码')}
                  className={inputCls + ' min-w-0 flex-1 font-mono tracking-[0.18em]'}
                />
                <button
                  data-login-send-code
                  type="button"
                  disabled={busy}
                  onClick={() => void sendCode()}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-md border border-line-strong bg-surface px-3.5 text-[12.5px] font-medium text-ink-1 transition-colors hover:bg-hover disabled:opacity-60"
                >
                  {sending ? <Loader2 size={14} className="animate-spin" /> : null}
                  {sending ? tr('发送中…') : sent ? tr('重新获取') : tr('获取验证码')}
                </button>
              </div>
              {sent ? (
                <p data-login-code-hint className="mt-1.5 text-[11.5px] leading-4 text-ink-3">
                  {tr('验证码已发送，并已回显到上方输入框（演示模式）。')}
                </p>
              ) : null}
            </div>

            {error ? (
              <div
                data-login-error
                role="alert"
                className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-[12.5px] leading-5 text-danger"
              >
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            ) : null}

            <button
              data-login-submit
              type="submit"
              disabled={busy}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary text-[13.5px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending === 'email' ? <Loader2 size={15} className="animate-spin" /> : null}
              {pending === 'email' ? tr('登录中…') : sent ? tr('登录') : tr('发送验证码并登录')}
              {pending !== 'email' ? <ArrowRight size={15} /> : null}
            </button>
          </form>
        )}

        <div className="my-4 flex items-center gap-3">
          <span className="h-px flex-1 bg-line" />
          <span className="text-[11px] text-ink-3">{tr('或使用第三方账号登录')}</span>
          <span className="h-px flex-1 bg-line" />
        </div>

        <div className="grid gap-2">
          <button
            data-login-oauth="google"
            type="button"
            disabled={busy}
            onClick={() => void oauth('google')}
            title={tr('本机演示模式：点击后直接以本机 Google 账号登录')}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-line-strong bg-surface text-[13px] font-medium text-ink-1 transition-colors hover:bg-hover disabled:opacity-60"
          >
            {pending === 'google' ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true" data-google-logo>
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
            )}
            {tr('使用 Google 登录')}
          </button>
          <button
            data-login-oauth="microsoft"
            type="button"
            disabled={busy}
            onClick={() => void oauth('microsoft')}
            title={tr('本机演示模式：点击后直接以本机 Microsoft 账号登录')}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-line-strong bg-surface text-[13px] font-medium text-ink-1 transition-colors hover:bg-hover disabled:opacity-60"
          >
            {pending === 'microsoft' ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <svg width="15" height="15" viewBox="0 0 21 21" aria-hidden="true" data-microsoft-logo>
                <rect x="0" y="0" width="10" height="10" fill="#F25022" />
                <rect x="11" y="0" width="10" height="10" fill="#7FBA00" />
                <rect x="0" y="11" width="10" height="10" fill="#00A4EF" />
                <rect x="11" y="11" width="10" height="10" fill="#FFB900" />
              </svg>
            )}
            {tr('使用 Microsoft 登录')}
          </button>
        </div>
      </div>
    </div>
  );
}
