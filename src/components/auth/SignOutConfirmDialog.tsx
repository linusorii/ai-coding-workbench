import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Loader2, LogIn, LogOut, ShieldCheck, UserRound } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAuth } from '@/cloud/auth';
import { LOCAL_MODE } from '@/local-mode';
import { tr } from '@/lib/i18n';

/**
 * 退出登录的唯一确认弹窗。
 *
 * 为什么需要确认：本机数据按账号隔离，「退出登录」不删数据但会**改变当前以谁的身份读数据**。
 * 用户点下去最需要知道三件事，缺一件就会误判成「数据没了」或「别人能看到我的」：
 *   ① 数据不会被删除；② 必须用同一账号重新登录才能加载；③ 换账号只看到那个账号自己的内容。
 *
 * 为什么只有一份实现：本机与在线两个入口语义相同，两套实现必然演化出两种行为
 * （一边问、一边不问），用户无法形成稳定预期。这里把「确认 + 登出 + 去向」收在一处，
 * 入口只负责把 open 置为 true。
 *
 * 层级：用 AlertDialog（`useLayerZIndex()` 按嵌套深度分配），不写死 z。
 */
export function SignOutConfirmDialog({
  open,
  onOpenChange,
  email,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  /** 当前账号邮箱：让用户确认自己退的是哪个账号 */
  email: string;
}) {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);

  const confirm = async (): Promise<void> => {
    if (pending) return;
    setPending(true);
    try {
      await signOut();
      onOpenChange(false);
      /* 本机版不跳转：session 变空后 Layout 会盖上不可关闭的登录门槛，工作台外壳留作背景。
         在线版有独立的登录页，保持原有去向。 */
      if (!LOCAL_MODE) navigate('/login', { replace: true });
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        /* 登出过程中不允许被 Esc / 遮罩打断，避免「点了取消但已经在退出」的错觉 */
        if (!pending) onOpenChange(next);
      }}
    >
      <AlertDialogContent data-signout-confirm="" className="sm:max-w-[460px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-[16px]">
            <LogOut size={16} className="shrink-0 text-ink-2" />
            {tr('退出登录？')}
          </AlertDialogTitle>
          {/* 说明文字用自己的字号：AlertDialogDescription 默认 text-sm，asChild 合并类名时
              外层字号会被它盖掉，所以把 text-[12.5px] 直接写在块级元素上，不受类名顺序影响 */}
          <AlertDialogDescription asChild>
            <div className="text-ink-2">
              <p className="text-[12.5px] leading-5">
                {tr('将要退出账号')}{' '}
                <span data-signout-account="" className="font-medium text-ink-1">
                  {email || tr('当前账号')}
                </span>
              </p>
              <ul className="mt-3 space-y-2 text-[12.5px] leading-5">
                {[
                  {
                    icon: ShieldCheck,
                    text: tr('退出不会删除任何数据：项目、提示词与网站链接仍保存在本机。'),
                  },
                  {
                    icon: LogIn,
                    text: tr('需要用同一个账号重新登录，才能加载该账号的数据。'),
                  },
                  {
                    icon: UserRound,
                    text: tr('换成其它账号登录，只会看到那个账号自己的内容。'),
                  },
                ].map(({ icon: Icon, text }) => (
                  <li key={text} className="flex gap-2">
                    <Icon size={14} className="mt-0.5 shrink-0 text-ink-3" />
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            data-signout-cancel=""
            disabled={pending}
            className="h-8 rounded-md border-line-strong px-3 text-[12.5px]"
          >
            {tr('取消')}
          </AlertDialogCancel>
          <button
            type="button"
            data-signout-confirm-action=""
            disabled={pending}
            onClick={() => void confirm()}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-[12.5px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? <Loader2 size={13} className="animate-spin" /> : <LogOut size={13} />}
            {pending ? tr('正在退出…') : tr('退出登录')}
          </button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
