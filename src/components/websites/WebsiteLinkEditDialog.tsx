import { useState } from 'react';
import { Eye, EyeOff, Loader2, Save } from 'lucide-react';
import { toast } from 'sonner';
import type { WebsiteLink, WebsiteLoginStatus } from '@/cloud/types';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { WebsiteTagsInput } from '@/components/websites/WebsiteTagsInput';
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  WEBSITE_CATEGORY_OPTIONS,
  WEBSITE_LOGIN_STATUS_OPTIONS,
  normalizeWebsiteCategory,
  normalizeWebsiteLoginStatus,
  normalizeWebsiteTags,
  parseWebsiteUrl,
  websiteLoginStatusOption,
} from '@/lib/websiteMeta';

/**
 * 整条网站链接的编辑表单（更多 → 编辑）。
 * 编号由服务端生成且只读，只在标题下方说明中展示，不提供编号输入框；
 * 下拉框统一用 Radix Select（系统表面 / 边框 / 阴影令牌），明暗主题一致，不用原生 `<select>`。
 */
export function WebsiteLinkEditDialog({
  link,
  suggestions,
  onClose,
  onSaved,
}: {
  link: WebsiteLink | null;
  suggestions: string[];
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
      <DialogContent
        showCloseButton={false}
        data-website-edit-dialog=""
        className="max-h-[92vh] w-[min(720px,calc(100vw-24px))] max-w-none overflow-y-auto sm:max-w-none"
      >
        <DialogHeader>
          <DialogTitle className="text-[16px]">{tr('编辑网站链接')}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {link ? `${link.code} · ${tr('保存后立即生效，表格中的单元格会同步更新。')}` : ''}
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <WebsiteLinkForm key={link.id} link={link} suggestions={suggestions} onClose={onClose} onSaved={onSaved} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function WebsiteLinkForm({
  link,
  suggestions,
  onClose,
  onSaved,
}: {
  link: WebsiteLink;
  suggestions: string[];
  onClose: () => void;
  onSaved: (next: WebsiteLink) => void;
}) {
  const [loginStatus, setLoginStatus] = useState<WebsiteLoginStatus>(normalizeWebsiteLoginStatus(link.login_status));
  const [name, setName] = useState(link.name ?? '');
  const [category, setCategory] = useState<string>(normalizeWebsiteCategory(link.category) ?? '__none__');
  const [tags, setTags] = useState<string[]>(normalizeWebsiteTags(link.tags));
  const [url, setUrl] = useState(link.url ?? '');
  const [username, setUsername] = useState(link.username ?? '');
  const [password, setPassword] = useState(link.password ?? '');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (): Promise<void> => {
    setError('');
    const parsedUrl = parseWebsiteUrl(url);
    if (parsedUrl.error) {
      setError(parsedUrl.error);
      return;
    }
    setSaving(true);
    try {
      const next = await updateWebsiteLink(link.id, {
        login_status: normalizeWebsiteLoginStatus(loginStatus),
        name: name.trim().slice(0, 120) || null,
        category: category === '__none__' ? null : normalizeWebsiteCategory(category),
        tags: normalizeWebsiteTags(tags),
        url: parsedUrl.url,
        username: username.trim() || null,
        password: password || null,
      });
      toast.success(tr('网站链接已保存'));
      onSaved(next);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr('保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const statusDot = websiteLoginStatusOption(loginStatus).dotClassName;

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('登录状态')}</span>
          <Select value={loginStatus} onValueChange={(value) => setLoginStatus(normalizeWebsiteLoginStatus(value))}>
            <SelectTrigger
              aria-label={tr('登录状态')}
              data-website-status-select=""
              className="h-9 w-full border-line bg-surface-2 text-[13px] text-ink-1 focus-visible:border-brand"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', statusDot)} />
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent position="popper" className="z-[120]">
              {WEBSITE_LOGIN_STATUS_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value} data-login-status-option={option.value}>
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', option.dotClassName)} />
                  {tr(option.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('分类')}</span>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger
              aria-label={tr('分类')}
              data-website-category-select=""
              className="h-9 w-full border-line bg-surface-2 text-[13px] text-ink-1 focus-visible:border-brand"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="z-[120]">
              <SelectItem value="__none__">{tr('未分类')}</SelectItem>
              {WEBSITE_CATEGORY_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {tr(option.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <label className="block">
        <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('名称')}</span>
        <Input
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          placeholder={tr('例如：公司后台 / 创作工具')}
          className="h-9 text-[13px]"
        />
      </label>

      <div>
        <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('标签')}</span>
        <WebsiteTagsInput tags={tags} suggestions={suggestions} onChange={setTags} />
      </div>

      <label className="block">
        <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('网站链接')}</span>
        <Input
          value={url}
          maxLength={2048}
          onChange={(event) => setUrl(event.target.value)}
          placeholder={tr('https://example.com')}
          className="h-9 text-[13px]"
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('账号')}</span>
          <Input
            value={username}
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setUsername(event.target.value)}
            placeholder={tr('登录账号 / 邮箱 / 手机号')}
            className="h-9 text-[13px]"
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('密码')}</span>
          <div className="relative">
            <Input
              type={showPassword ? 'text' : 'password'}
              value={password}
              maxLength={500}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={tr('登录密码')}
              className="h-9 pr-10 text-[13px]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? tr('隐藏密码') : tr('显示密码')}
              title={showPassword ? tr('隐藏密码') : tr('显示密码')}
              className="absolute right-1.5 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink-1"
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>
      </div>

      {error ? (
        <div className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger" data-edit-error>
          {error}
        </div>
      ) : null}

      <DialogFooter className="gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          className="h-9 rounded-md border border-line-strong bg-surface px-3.5 text-[13px] text-ink-1 transition-colors hover:bg-hover"
        >
          {tr('取消')}
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3.5 text-[13px] font-medium text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-60"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {tr('保存')}
        </button>
      </DialogFooter>
    </form>
  );
}
