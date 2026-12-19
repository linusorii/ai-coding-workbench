import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertCircle, ArrowRight, CheckCircle2, Loader2 } from 'lucide-react';
import AuthShell from '@/components/auth/AuthShell';
import { useAuth } from '@/cloud/auth';
import { tr } from '@/lib/i18n';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Challenge {
  email: string;
  verificationId: string;
  isExistingUser: boolean;
}

/**
 * 注册：邮箱验证码 + 设置密码。
 *
 * 平台的身份服务要求"先验证邮箱归属，再建立密码账号"，因此注册页必然包含一次
 * 验证码校验 —— 这不是多余步骤，而是账号可找回、邮箱可信的前提。
 */
export default function Register() {
  const { requestEmailCode, completeSignUp } = useAuth();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearInterval(timer.current);
    };
  }, []);

  function startCooldown(): void {
    setCooldown(60);
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => {
      setCooldown((value) => {
        if (value <= 1) {
          if (timer.current !== null) window.clearInterval(timer.current);
          return 0;
        }
        return value - 1;
      });
    }, 1000);
  }

  async function sendCode(): Promise<void> {
    if (sending || cooldown > 0) return;
    setError('');
    setNotice('');
    const target = email.trim();
    if (!EMAIL_RE.test(target)) {
      setError(tr('请输入正确的邮箱地址'));
      return;
    }
    setSending(true);
    try {
      const result = await requestEmailCode(target);
      setChallenge({ email: target, ...result });
      startCooldown();
      setNotice(
        result.isExistingUser
          ? tr('该邮箱已注册，请直接登录；如需重置密码请联系平台管理员。')
          : tr('验证码已发送，请查收邮箱（含垃圾邮件目录）。'),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('验证码发送失败'));
    } finally {
      setSending(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    setError('');

    const target = email.trim();
    if (!EMAIL_RE.test(target)) return setError(tr('请输入正确的邮箱地址'));
    if (!challenge || challenge.email !== target) return setError(tr('请先获取当前邮箱的验证码'));
    if (challenge.isExistingUser) return setError(tr('该邮箱已注册，请直接登录'));
    if (!/^\d{6}$/.test(code.trim())) return setError(tr('请输入 6 位验证码'));
    if (password.length < 8) return setError(tr('密码至少 8 位'));
    if (password !== confirm) return setError(tr('两次输入的密码不一致'));

    setPending(true);
    try {
      await completeSignUp({
        email: target,
        code: code.trim(),
        password,
        verificationId: challenge.verificationId,
        isExistingUser: challenge.isExistingUser,
        displayName: displayName.trim() || undefined,
      });
      navigate('/projects', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('注册失败，请稍后重试'));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthShell
      title={tr('注册')}
      subtitle={tr('一个账号可以创建多个项目，项目之间彼此隔离。')}
      footer={
        <span>
          {tr('已经有账号了？')}
          <Link to="/login" className="ml-1 font-medium text-brand hover:underline">
            {tr('直接登录')}
          </Link>
        </span>
      }
    >
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
            {tr('租户名称')}<span className="text-ink-3">{tr('（可选，默认取邮箱前缀）')}</span>
          </span>
          <input
            className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
            placeholder={tr('例如：张三的工作室')}
            maxLength={40}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('邮箱')}</span>
          <input
            className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setChallenge(null);
              setNotice('');
              if (error) setError('');
            }}
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('邮箱验证码')}</span>
          <span className="flex gap-2">
            <input
              className="h-10 min-w-0 flex-1 rounded-md border border-line bg-surface-2 px-3 text-[13.5px] tracking-[0.2em] text-ink-1 outline-none transition-colors placeholder:tracking-normal placeholder:text-ink-3 focus:border-brand"
              inputMode="numeric"
              maxLength={6}
              placeholder={tr('6 位数字')}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
            />
            <button
              type="button"
              onClick={() => void sendCode()}
              disabled={sending || cooldown > 0}
              className="h-10 shrink-0 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] font-medium text-ink-1 transition-colors hover:bg-hover disabled:cursor-not-allowed disabled:text-ink-3"
            >
              {sending ? tr('发送中…') : cooldown > 0 ? `{tr('{s}s 后重发', { s: String(cooldown) })}` : tr('获取验证码')}
            </button>
          </span>
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('密码')}</span>
            <input
              className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
              type="password"
              autoComplete="new-password"
              placeholder={tr('至少 8 位')}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('确认密码')}</span>
            <input
              className="h-10 w-full rounded-md border border-line bg-surface-2 px-3 text-[13.5px] text-ink-1 outline-none transition-colors placeholder:text-ink-3 focus:border-brand"
              type="password"
              autoComplete="new-password"
              placeholder={tr('再输一次')}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </label>
        </div>

        {notice ? (
          <div className="flex items-start gap-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-[12.5px] leading-5 text-ink-2">
            <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-success" />
            <span>{notice}</span>
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-[12.5px] leading-5 text-danger"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary text-[13.5px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? <Loader2 size={15} className="animate-spin" /> : null}
          {pending ? tr('创建中…') : tr('创建账号')}
          {!pending ? <ArrowRight size={15} /> : null}
        </button>
      </form>

      <p className="mt-5 text-[11.5px] leading-5 text-ink-3">
        {tr('注册完成后你会得到一个独立租户空间，可以在其中创建任意多个项目；')}
        {tr('其他租户无法读写你的项目与提示词。')}
      </p>
    </AuthShell>
  );
}
