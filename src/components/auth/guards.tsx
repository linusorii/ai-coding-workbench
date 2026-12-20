import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { Loader2, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';
import { tr } from '@/lib/i18n';

/** 登录守卫：未登录一律回到登录页，并带上回跳地址。 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, profile, sessionReady, signOut } = useAuth();
  const location = useLocation();

  if (!sessionReady) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-canvas">
        <div className="flex items-center gap-2 text-[13px] text-ink-3">
          <Loader2 size={16} className="animate-spin" /> {tr('正在恢复登录状态…')}
        </div>
      </div>
    );
  }

  if (!session) {
    /* 本机版：保留工作台外壳作为模糊背景，由 Layout 中的 LoginGate 盖在上层 */
    if (LOCAL_MODE) return <>{children}</>;
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  }

  /**
   * 租户被平台停用：整个工作区拦住，而不是"能进但保存悄悄失败"。
   * 数据库层的写策略同样会拒绝（0 行受影响），这里负责把原因说清楚。
   */
  if (profile?.tenant_status === 'disabled') {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-canvas px-6">
        <div className="w-full max-w-[420px] rounded-xl border border-line bg-surface p-7 text-center shadow-card">
          <ShieldAlert size={24} className="mx-auto text-warning" />
          <div className="mt-3 text-[15px] font-semibold text-ink-1">{tr('账号已被平台停用')}</div>
          <p className="mt-1.5 text-[12.5px] leading-6 text-ink-2">
            {tr('当前租户处于停用状态，项目与提示词只保留、不可修改。')}
            {tr('如需恢复使用，请联系平台管理员。')}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => void signOut()}
              className="h-9 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
            >
              {tr('退出登录')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}

/**
 * 平台侧守卫。
 *
 * 判定来自服务端 `is_platform_admin()`；无权限时给一张说明页而不是空白或跳走，
 * 用户能明确知道"登录是成功的，只是这个入口不属于当前账号"。
 */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { session, ready, isAdmin, adminState, recheckAdmin } = useAuth();
  const location = useLocation();

  if (!ready) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-canvas">
        <div className="flex items-center gap-2 text-[13px] text-ink-3">
          <Loader2 size={16} className="animate-spin" /> {tr('正在校验平台权限…')}
        </div>
      </div>
    );
  }

  if (!session) {
    /* 本机版：总后台拥有独立登录页（手机号 + 密码），登录后回到原后台地址 */
    if (LOCAL_MODE) {
      const next = `${location.pathname}${location.search}`;
      return <Navigate to={`/admin/login?next=${encodeURIComponent(next)}`} replace />;
    }
    return <Navigate to="/login?next=%2Fadmin" replace />;
  }

  /**
   * 已缓存"是管理员"就直接放行：后台每个接口都由服务端 `is_platform_admin()` 把关，
   * 缓存只影响首帧，不构成越权风险，却能省掉一次 1–3 秒的等待。
   */
  if (isAdmin) return <>{children}</>;

  /** 校验没完成/失败：不能说成"没有权限"，否则用户会去申请根本不缺的权限。 */
  if (adminState !== 'verified') {
    const failed = adminState === 'failed';
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-canvas px-6">
        <div className="w-full max-w-[400px] rounded-xl border border-line bg-surface p-8 text-center shadow-card">
          {failed ? (
            <>
              <ShieldAlert size={26} className="mx-auto text-warning" />
              <div className="mt-3 text-[15px] font-semibold text-ink-1">{tr('权限校验没有完成')}</div>
              <p className="mt-1.5 text-[12.5px] leading-6 text-ink-2">
                {tr('没能从服务端取回当前账号的平台权限，通常是网络或代理中断。')}
                {tr('这不代表你的账号没有权限，重试即可。')}
              </p>
              <div className="mt-5 flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void recheckAdmin()}
                  className="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
                >
                  {tr('重新校验')}
                </button>
                <Link
                  to="/projects"
                  className="inline-flex h-9 items-center rounded-lg border border-line-strong bg-surface px-4 text-[13px] font-medium text-ink-1 transition-colors hover:bg-hover"
                >
                  {tr('返回我的项目')}
                </Link>
              </div>
            </>
          ) : (
            <>
              <Loader2 size={24} className="mx-auto animate-spin text-ink-3" />
              <div className="mt-3 text-[14px] font-medium text-ink-2">{tr('正在校验平台权限…')}</div>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-canvas px-6">
        <div className="w-full max-w-[400px] rounded-xl border border-line bg-surface p-8 text-center shadow-card">
          <ShieldAlert size={26} className="mx-auto text-warning" />
          <div className="mt-3 text-[15px] font-semibold text-ink-1">{tr('当前账号没有平台权限')}</div>
          <p className="mt-1.5 text-[12.5px] leading-6 text-ink-2">
            {tr('平台总后台只对运营账号开放。你的账号可以正常使用「我的项目」，')}
            {tr('如需开通平台权限，请联系系统负责人把该账号加入平台管理员名单。')}
          </p>
          <Link
            to="/projects"
            className="mt-5 inline-flex h-9 items-center rounded-lg bg-primary px-4 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
          >
            {tr('返回我的项目')}
          </Link>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
