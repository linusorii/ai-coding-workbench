import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AlertCircle, ArrowRight, Eye, EyeOff, Loader2 } from 'lucide-react';
import AuthShell from '@/components/auth/AuthShell';
import { Navigate } from 'react-router';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';

/**
 * 登录：邮箱 + 密码。
 *
 * 错误一律就地展示（不弹 toast）：认证失败时用户需要看清楚"错在哪一项"，
 * 三秒后消失的提示恰好把这条信息藏起来了。
 */
export default function Login() {
  const { signIn, restoreError } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  const next = params.get('next') || (location.state as { from?: string } | null)?.from || '/projects';

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setError('');

    if (!email.trim() || !password) {
      setError('请填写邮箱与密码');
      return;
    }

    setPending(true);
    try {
      await signIn(email.trim(), password);
      navigate(next, { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败，请稍后重试');
    } finally {
      setPending(false);
    }
  }

  // 本地单机版没有登录：直接回工作台
  if (LOCAL_MODE) return <Navigate to="/projects" replace />;

  return (
    <AuthShell
      title="登录"
      subtitle="使用注册邮箱与密码进入你的工作台。"
      footer={
        <span>
          还没有账号？
          <Link to="/register" className="ml-1 font-medium text-brand hover:underline">
            注册一个
          </Link>
        </span>
      }
    >
      {restoreError ? (
        <div className="mb-4 rounded-md border border-warning/30 bg-warning/[0.07] px-3 py-2 text-[12px] leading-5 text-ink-2">
          上次登录状态恢复超时（网络较慢），已按未登录处理。重新登录即可，账号数据不受影响。
        </div>
      ) : null}

      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">邮箱</span>
          <input
            className="h-10 w-full rounded-md border border-line-strong bg-surface px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (error) setError('');
            }}
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">密码</span>
          <span className="relative block">
            <input
              className="h-10 w-full rounded-md border border-line-strong bg-surface px-3 pr-10 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="至少 8 位"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (error) setError('');
              }}
            />
            <button
              type="button"
              className="absolute right-1 top-1 grid h-8 w-8 place-items-center rounded-sm text-ink-3 hover:text-ink-1"
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </span>
        </label>

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-danger/25 bg-danger/[0.06] px-3 py-2 text-[12.5px] leading-5 text-danger"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-brand text-[13.5px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? <Loader2 size={15} className="animate-spin" /> : null}
          {pending ? '登录中…' : '登录'}
          {!pending ? <ArrowRight size={15} /> : null}
        </button>
      </form>

      <p className="mt-5 text-[11.5px] leading-5 text-ink-3">
        登录即表示你同意本系统的数据使用约定：提示词内容仅用于你自己的项目管理，
        平台管理员可在总后台查看租户与项目的归属信息。
      </p>
    </AuthShell>
  );
}
