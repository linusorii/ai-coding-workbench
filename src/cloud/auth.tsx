import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { CloudSession } from '@tencent-ai/workbuddy-cloud-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { cloud } from './config';
import {
  fetchLocalMe,
  getAccountToken,
  loginLocalEmail,
  loginLocalOAuth,
  loginLocalPassword,
  logoutLocal,
  requestLocalEmailCode,
  setAccountToken,
  type LocalAuthResult,
} from './data.local';
import { checkPlatformAdmin, ensureProfile, fetchAccount, updateMyProfile } from './data';
import { LOCAL_MODE } from '@/local-mode';
import { clearWorkspaceCache, readCache, writeCache } from './cache';
import type { Profile } from './types';

/**
 * 身份上下文：登录态、租户档案、平台管理员标记。
 *
 * 身份的唯一来源是 `cloud.auth` 的会话；`profiles` 里那一行只是展示资料。
 * 平台管理员判定也来自服务端（`is_platform_admin()`），前端不自行推断。
 */

interface SignUpInput {
  email: string;
  code: string;
  password: string;
  verificationId: string;
  isExistingUser: boolean;
  displayName?: string;
}

interface AuthContextValue {
  session: CloudSession | null;
  profile: Profile | null;
  isAdmin: boolean;
  /**
   * 平台权限的校验状态。
   *
   * `checking` 与 `failed` **不能**当作"无权限"显示 —— 网络失败被渲染成
   * 「当前账号没有平台权限」，用户会去申请权限，而真正的问题在网络上。
   * 只有 `verified` 才允许说"没有权限"。
   */
  adminState: AdminState;
  /** 会话是否已恢复（不等待档案与管理员标记） */
  sessionReady: boolean;
  /** 会话 + 档案都已就绪 */
  ready: boolean;
  /** 恢复会话超时（网络卡住），已按未登录处理 */
  restoreError: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  requestEmailCode: (email: string) => Promise<{ verificationId: string; isExistingUser: boolean; devCode?: string }>;
  completeSignUp: (input: SignUpInput) => Promise<void>;
  /** 第三方登录（本机版直接使用本机 ID，不真连 Google / Microsoft） */
  oauthSignIn: (provider: 'google' | 'microsoft') => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  recheckAdmin: () => Promise<void>;
}

export type AdminState = 'checking' | 'verified' | 'failed';

/** 会话恢复的等待上限：超过就按未登录放行，避免白屏转圈 */
const RESTORE_TIMEOUT_MS = 12_000;

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * 把平台返回的英文错误转成用户能懂的一句话。
 *
 * 外部用户第一次注册最常踩的两个坑：邮箱带 `+` 别名（平台正则直接拒绝，
 * 原始报错是一整串 `invalid SendVerificationCodeRequest.Email: value does not match regex pattern ...`），
 * 以及发码太频繁。这两种都不该把平台原文甩给用户。
 */
function readable(message: string | undefined, fallback: string): string {
  const raw = message?.trim();
  if (!raw) return fallback;
  if (/SendVerificationCodeRequest\.Email|does not match regex/i.test(raw)) {
    return '邮箱格式不受支持：请用常见邮箱（如 name@example.com），不要使用带 + 的别名地址。';
  }
  if (/rate.?limit|too many|quota|频繁/i.test(raw)) {
    return '操作太频繁，请等一分钟后再试。';
  }
  return raw;
}

function CloudAuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<CloudSession | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminState, setAdminState] = useState<AdminState>('checking');
  const [sessionReady, setSessionReady] = useState(false);
  const [ready, setReady] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const hydratedFor = useRef<string | null>(null);

  /**
   * 恢复身份时**先放行外壳、再补档案**：
   * 页面骨架与项目查询不必等「档案 + 管理员标记」回来，肉眼上的首屏因此提前一个往返。
   * 停用拦截仍以 profile 为准，档案到达后立即生效（读接口本就不受停用影响，
   * 写接口始终由数据库策略拒绝）。
   */
  const hydrate = useCallback(async (next: CloudSession) => {
    setSession(next);
    setSessionReady(true);

    const cached = readCache<{ profile: Profile | null; isAdmin: boolean }>(`account:${next.user.id}`);
    if (cached) {
      setProfile(cached.data.profile);
      setIsAdmin(cached.data.isAdmin);
    }

    /** 同一用户只真正拉取一次（StrictMode / INITIAL_SESSION 会重复触发） */
    if (hydratedFor.current === next.user.id) return;
    hydratedFor.current = next.user.id;

    try {
      const account = await fetchAccount();
      const row = account.profile ?? (await ensureProfile(next.user));
      setProfile(row);
      setIsAdmin(account.isAdmin);
      setAdminState('verified');
      writeCache(`account:${next.user.id}`, { profile: row, isAdmin: account.isAdmin });
    } catch {
      /** 网络失败保留缓存展示；不做登出 —— 写操作仍由数据库策略兜底 */
      setAdminState((current) => (current === 'verified' ? current : 'failed'));
    }
  }, []);

  const clear = useCallback(() => {
    setSession(null);
    /** 退出登录后状态是**确定**的（无会话），不能继续保持"恢复中" */
    setSessionReady(true);
    setProfile(null);
    setIsAdmin(false);
    setAdminState('checking');
    hydratedFor.current = null;
  }, []);

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async (): Promise<void> => {
      let timer = 0;
      try {
        /**
         * 会话读取必须有超时。
         *
         * `getSession()` 在有会话时会走续期请求，网络卡住时能一直挂着；
         * 而 `sessionReady` 只有拿到会话才会在 hydrate 里置真，
         * 于是"没有会话"和"请求挂住"都会让整个应用停在「正在恢复登录状态…」。
         * 这里分开处理：超时就按未登录放行，并告诉用户是超时而不是没登录。
         */
        const result = await Promise.race([
          cloud.auth.getSession().then((value) => ({ kind: 'session' as const, value })),
          new Promise<{ kind: 'timeout' }>((resolve) => {
            timer = window.setTimeout(() => resolve({ kind: 'timeout' }), RESTORE_TIMEOUT_MS);
          }),
        ]);
        if (result.kind === 'timeout') {
          if (!cancelled) setRestoreError(true);
          return;
        }
        const { data } = result.value;
        if (!cancelled && data) await hydrate(data);
      } catch {
        /* 会话读取失败按未登录处理，登录页会给出明确错误 */
      } finally {
        window.clearTimeout(timer);
        if (!cancelled) {
          // ★ 无论有没有会话、成功还是失败，都必须结束"恢复中"
          setSessionReady(true);
          setReady(true);
        }
      }
    };

    void bootstrap();

    /**
     * 只把「退出登录」交给事件处理。
     *
     * 之前这里对所有事件（含订阅时回放的 INITIAL_SESSION）都调 hydrate，
     * 与上面的 bootstrap getSession 形成**两条并行的身份恢复路径**：
     * 每次打开页面都会把 current_account 与项目列表各请求两遍，
     * 在单次往返 1–3 秒的云数据库上，就是白白多等一个来回。
     */
    const unsubscribe = cloud.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && !cancelled) clear();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [hydrate, clear]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const { data, error } = await cloud.auth.signInWithPassword({ email, password });
      if (error || !data) throw new Error(readable(error?.message, '登录失败，请检查账号与密码'));
      const account = await fetchAccount();
      const row = account.profile ?? (await ensureProfile({ ...data.user, email: data.user.email ?? email }));
      if (row.tenant_status === 'disabled') {
        await cloud.auth.signOut();
        clear();
        throw new Error('该账号已被平台停用，请联系平台管理员');
      }
      setSession(data);
      setSessionReady(true);
      setProfile(row);
      setIsAdmin(account.isAdmin);
      setAdminState('verified');
    },
    [clear],
  );

  const requestEmailCode = useCallback(async (email: string) => {
    const { data, error } = await cloud.auth.sendOtp({ email });
    if (error || !data) throw new Error(readable(error?.message, '验证码发送失败，请稍后重试'));
    return { verificationId: data.verificationId, isExistingUser: data.isExistingUser };
  }, []);

  const completeSignUp = useCallback(
    async (input: SignUpInput) => {
      const { data, error } = await cloud.auth.verifyOtp({
        email: input.email,
        verificationId: input.verificationId,
        token: input.code,
        password: input.isExistingUser ? undefined : input.password,
        isExistingUser: input.isExistingUser,
      });
      if (error || !data) throw new Error(readable(error?.message, '注册失败，请确认验证码是否正确'));

      /**
       * 注册接口返回的 user 可能不带 email / name，导致档案落成"未命名租户"。
       * 这里用表单里的邮箱与租户名补齐，保证档案从一开始就是可辨认的。
       */
      const row = await ensureProfile({
        id: data.user.id,
        email: data.user.email ?? input.email,
        name: data.user.name ?? input.displayName?.trim(),
      });

      const desired = input.displayName?.trim() || input.email.split('@')[0];
      const patch: { display_name?: string; email?: string } = {};
      if (desired && desired !== row.display_name) patch.display_name = desired;
      if (!row.email) patch.email = input.email;

      if (Object.keys(patch).length > 0) {
        const updated = await updateMyProfile(row.owner_id, patch);
        setProfile(updated);
      } else {
        setProfile(row);
      }
      setSession(data);
      setSessionReady(true);
      const admin = await checkPlatformAdmin().catch(() => null);
      setIsAdmin(admin === true);
      setAdminState(admin === null ? 'failed' : 'verified');
    },
    [],
  );

  const signOut = useCallback(async () => {
    try {
      await cloud.auth.signOut();
    } finally {
      clearWorkspaceCache();
      clear();
    }
  }, [clear]);

  const refreshProfile = useCallback(async () => {
    if (!session) return;
    const row = await ensureProfile(session.user);
    setProfile(row);
  }, [session]);

  /** 权限校验失败后的重试：重新向服务端取一次判定，不刷新整页。 */
  const recheckAdmin = useCallback(async () => {
    if (!session) return;
    setAdminState('checking');
    try {
      const admin = await checkPlatformAdmin();
      setIsAdmin(admin);
      setAdminState('verified');
    } catch {
      setAdminState('failed');
    }
  }, [session]);

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        isAdmin,
        adminState,
        sessionReady,
        ready,
        restoreError,
        signIn,
        requestEmailCode,
        completeSignUp,
        oauthSignIn: async () => {
          throw new Error('云端版暂不支持第三方登录');
        },
        signOut,
        refreshProfile,
        recheckAdmin,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

/**
 * 本机版身份：必须通过邮箱验证码或 Google / Microsoft 本机登录。
 *
 * 会话 token 存在 localStorage，由 data.local 的请求层自动带 `x-pd-account`。
 * 未登录时 session 为 null：RequireAuth 仍渲染 Layout（背景可被模糊看到），
 * 由 Layout 中的 LoginGate 弹出不可关闭的登录弹窗。
 */
function LocalAuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<CloudSession | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);

  const applyResult = useCallback(
    (result: LocalAuthResult) => {
      setAccountToken(result.token);
      setSession(
        {
          user: { id: result.account.id, email: result.account.email, name: result.account.name },
        } as unknown as CloudSession,
      );
      setProfile(result.profile);
      setIsAdmin(result.account.is_admin);
      setSessionReady(true);
      void queryClient.invalidateQueries();
    },
    [queryClient],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const token = getAccountToken();
      if (!token) {
        setSessionReady(true);
        return;
      }
      try {
        const me = await fetchLocalMe();
        if (cancelled) return;
        setSession(
          {
            user: { id: me.account.id, email: me.account.email, name: me.account.name },
          } as unknown as CloudSession,
        );
        setProfile(me.profile);
        setIsAdmin(me.account.is_admin);
      } catch {
        setAccountToken(null);
      } finally {
        if (!cancelled) setSessionReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const value: AuthContextValue = {
    session,
    profile,
    isAdmin,
    adminState: sessionReady ? 'verified' : 'checking',
    sessionReady,
    ready: sessionReady,
    restoreError: false,
    signIn: async (account: string, password: string) => {
      applyResult(await loginLocalPassword(account, password));
    },
    requestEmailCode: async (email: string) => {
      const result = await requestLocalEmailCode(email);
      return {
        verificationId: result.verificationId,
        isExistingUser: result.isExistingUser,
        devCode: result.code,
      };
    },
    completeSignUp: async (input: SignUpInput) => {
      applyResult(await loginLocalEmail(input.email, input.code));
    },
    oauthSignIn: async (provider: 'google' | 'microsoft') => {
      applyResult(await loginLocalOAuth(provider));
    },
    signOut: async () => {
      try {
        await logoutLocal();
      } catch {
        /* 会话已过期也允许退出 */
      }
      setAccountToken(null);
      setSession(null);
      setProfile(null);
      setIsAdmin(false);
      queryClient.clear();
    },
    refreshProfile: async () => {
      if (!getAccountToken()) return;
      try {
        const me = await fetchLocalMe();
        setProfile(me.profile);
        setIsAdmin(me.account.is_admin);
      } catch {
        /* 忽略瞬时错误 */
      }
    },
    recheckAdmin: async () => {
      if (!getAccountToken()) return;
      try {
        const me = await fetchLocalMe();
        setIsAdmin(me.account.is_admin);
      } catch {
        /* ignore */
      }
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  return LOCAL_MODE ? (
    <LocalAuthProvider>{children}</LocalAuthProvider>
  ) : (
    <CloudAuthProvider>{children}</CloudAuthProvider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return value;
}
