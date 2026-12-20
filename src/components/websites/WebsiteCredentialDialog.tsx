import { useState } from 'react';
import { Eye, EyeOff, KeyRound, Loader2, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { WebsiteLink } from '@/cloud/types';
import { updateWebsiteLink } from '@/cloud/data';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { tr } from '@/lib/i18n';
import { websiteLinkDisplayName } from '@/lib/websiteMeta';

/**
 * 账号密码管理弹窗（双击表格「账号密码」列打开）。
 *
 * 与单元格自动保存不同，凭据是成对语义：显式「保存」才落库，取消 / Esc / 点遮罩不产生任何修改。
 * 密码输入默认 password 类型，眼睛按钮切换显示；列表单元格始终只显示遮罩。
 */
export function WebsiteCredentialDialog({
  link,
  onClose,
  onSaved,
}: {
  link: WebsiteLink | null;
  onClose: () => void;
  onSaved: (next: WebsiteLink) => void;
}) {
  return (
    <Dialog
      open={link !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[440px] sm:max-w-[440px]" data-website-credentials-dialog="">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[16px]">
            <KeyRound size={16} className="text-ink-3" /> {tr('账号密码')}
          </DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {link ? `${websiteLinkDisplayName(link)} · ${link.code}` : ''}
          </DialogDescription>
        </DialogHeader>
        {link ? <CredentialForm key={link.id} link={link} onClose={onClose} onSaved={onSaved} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CredentialForm({
  link,
  onClose,
  onSaved,
}: {
  link: WebsiteLink;
  onClose: () => void;
  onSaved: (next: WebsiteLink) => void;
}) {
  const [username, setUsername] = useState(link.username ?? '');
  const [password, setPassword] = useState(link.password ?? '');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const hasSaved = Boolean(link.username || link.password);

  const submit = async (patch: { username: string | null; password: string | null }, mode: 'save' | 'clear') => {
    setError('');
    setBusy(mode);
    try {
      const next = await updateWebsiteLink(link.id, patch);
      toast.success(mode === 'clear' ? tr('已清除已保存的账号密码') : tr('账号密码已保存'));
      onSaved(next);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('保存失败'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit({ username: username.trim() || null, password: password || null }, 'save');
      }}
    >
      <label className="block">
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('账号')}</span>
        <Input
          autoFocus
          value={username}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setUsername(event.target.value)}
          placeholder={tr('登录账号 / 邮箱 / 手机号')}
          data-credential-username=""
          className="h-10 text-[13px]"
        />
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">{tr('密码')}</span>
        <div className="relative">
          <Input
            type={showPassword ? 'text' : 'password'}
            value={password}
            maxLength={500}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={tr('登录密码')}
            data-credential-password=""
            className="h-10 pr-10 text-[13px]"
          />
          <button
            type="button"
            onClick={() => setShowPassword((value) => !value)}
            aria-label={showPassword ? tr('隐藏密码') : tr('显示密码')}
            title={showPassword ? tr('隐藏密码') : tr('显示密码')}
            className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
          >
            {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
      </label>

      {error ? (
        <div className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger">{error}</div>
      ) : null}

      <DialogFooter className="gap-2 pt-1 sm:justify-between">
        {hasSaved ? (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void submit({ username: null, password: null }, 'clear')}
            className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-danger transition-colors hover:bg-danger-soft disabled:opacity-60"
          >
            {busy === 'clear' ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            {tr('清除已保存的账号密码')}
          </button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
          >
            {tr('取消')}
          </button>
          <button
            type="submit"
            disabled={busy !== null}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
          >
            {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {tr('保存')}
          </button>
        </div>
      </DialogFooter>
    </form>
  );
}
