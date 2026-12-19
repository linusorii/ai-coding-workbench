import { useEffect, useState } from 'react';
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
import { tr } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { desktopKeepalive } from '@/lib/desktop';
import {
  DEFAULT_KEEPALIVE_SETTINGS,
  KEEPALIVE_MAX_MINUTES,
  KEEPALIVE_MIN_MINUTES,
  fetchAppSettings,
} from '@/lib/appSettings';
import {
  WEBSITE_LOGIN_STATUS_OPTIONS,
  normalizeWebsiteLoginStatus,
  parseWebsiteUrl,
  websiteLoginStatusOption,
} from '@/lib/websiteMeta';

/**
 * 整条网站链接的编辑表单（更多 → 编辑）。
 *
 * 字段顺序与表格列一致：登录状态 / 名称 → 网站链接 → 账号 / 密码；
 * 编号不出现在界面中；弹窗宽度与单元格编辑弹窗一致（880px）。
 * 下拉框统一用 Radix Select（系统表面 / 边框 / 阴影令牌），明暗主题一致，不用原生 `<select>`。
 */
export function WebsiteLinkEditDialog({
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
      <DialogContent
        showCloseButton={false}
        data-website-edit-dialog=""
        className="max-h-[92vh] w-[min(880px,calc(100vw-24px))] max-w-none overflow-y-auto sm:max-w-none"
      >
        <DialogHeader>
          <DialogTitle className="text-[16px]">{tr('编辑网站链接')}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">
            {tr('保存后立即生效，表格中的单元格会同步更新。')}
          </DialogDescription>
        </DialogHeader>
        {link ? <WebsiteLinkForm key={link.id} link={link} onClose={onClose} onSaved={onSaved} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function WebsiteLinkForm({
  link,
  onClose,
  onSaved,
}: {
  link: WebsiteLink;
  onClose: () => void;
  onSaved: (next: WebsiteLink) => void;
}) {
  const [loginStatus, setLoginStatus] = useState<WebsiteLoginStatus>(normalizeWebsiteLoginStatus(link.login_status));
  const [name, setName] = useState(link.name ?? '');
  const [url, setUrl] = useState(link.url ?? '');
  const [username, setUsername] = useState(link.username ?? '');
  const [password, setPassword] = useState(link.password ?? '');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  /* 登录态保活：站点级开关 + 间隔（留空 = 保存时自动探测，探测不到跟随全局默认） */
  const [keepaliveEnabled, setKeepaliveEnabled] = useState(Boolean(link.keepalive_enabled));
  const [keepaliveInterval, setKeepaliveInterval] = useState(
    link.keepalive_interval_minutes ? String(link.keepalive_interval_minutes) : '',
  );
  const [defaultInterval, setDefaultInterval] = useState<number>(DEFAULT_KEEPALIVE_SETTINGS.default_interval_minutes);

  useEffect(() => {
    let alive = true;
    void fetchAppSettings()
      .then((settings) => {
        if (alive) setDefaultInterval(settings.keepalive.default_interval_minutes);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (): Promise<void> => {
    setError('');
    const parsedUrl = parseWebsiteUrl(url);
    if (parsedUrl.error) {
      setError(parsedUrl.error);
      return;
    }
    /* 间隔：手填优先并校验范围；留空时保存阶段再自动探测 */
    let intervalValue: number | null = null;
    const rawInterval = keepaliveInterval.trim();
    if (rawInterval) {
      const parsedInterval = Number(rawInterval);
      if (!Number.isInteger(parsedInterval) || parsedInterval < KEEPALIVE_MIN_MINUTES || parsedInterval > KEEPALIVE_MAX_MINUTES) {
        setError(
          tr('保活间隔需为 {min}–{max} 分钟的整数', { min: KEEPALIVE_MIN_MINUTES, max: KEEPALIVE_MAX_MINUTES }),
        );
        return;
      }
      intervalValue = parsedInterval;
    }
    setSaving(true);
    let autoDetected = false;
    try {
      if (keepaliveEnabled && intervalValue === null && parsedUrl.url) {
        const bridge = desktopKeepalive();
        if (bridge) {
          const probed = await bridge.probe(parsedUrl.url).catch(() => null);
          if (probed?.detected && probed.intervalMinutes) {
            intervalValue = probed.intervalMinutes;
            autoDetected = true;
          }
        }
      }
      const next = await updateWebsiteLink(link.id, {
        login_status: normalizeWebsiteLoginStatus(loginStatus),
        name: name.trim().slice(0, 120) || null,
        url: parsedUrl.url,
        username: username.trim() || null,
        password: password || null,
        keepalive_enabled: keepaliveEnabled,
        keepalive_interval_minutes: intervalValue,
      });
      toast.success(
        autoDetected && intervalValue !== null
          ? tr('已保存，并按站点 Cookie 自动设置保活间隔 {minutes} 分钟', { minutes: intervalValue })
          : tr('网站链接已保存'),
      );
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
      <div className="grid gap-4 sm:grid-cols-2">
        <div data-website-edit-field="login_status">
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

        <label className="block" data-website-edit-field="name">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('名称')}</span>
          <Input
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder={tr('例如：公司后台 / 创作工具')}
            className="h-9 text-[13px]"
          />
        </label>
      </div>

      <label className="block" data-website-edit-field="url">
        <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('网站链接')}</span>
        <Input
          value={url}
          maxLength={2048}
          onChange={(event) => setUrl(event.target.value)}
          placeholder={tr('https://example.com')}
          className="h-9 text-[13px]"
        />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block" data-website-edit-field="username">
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
        <label className="block" data-website-edit-field="password">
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

      <div className="grid gap-4 sm:grid-cols-2">
        <div data-website-edit-field="keepalive">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('登录态保活')}</span>
          <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-[13px] text-ink-1">
            <input
              type="checkbox"
              data-keepalive-enabled=""
              checked={keepaliveEnabled}
              onChange={(event) => setKeepaliveEnabled(event.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--brand)]"
            />
            <span className="truncate">{tr('定时刷新登录态（仅需登录的站点）')}</span>
          </label>
        </div>
        <label className="block" data-website-edit-field="keepalive-interval">
          <span className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr('保活间隔（分钟）')}</span>
          <Input
            type="number"
            min={KEEPALIVE_MIN_MINUTES}
            max={KEEPALIVE_MAX_MINUTES}
            value={keepaliveInterval}
            disabled={!keepaliveEnabled}
            onChange={(event) => setKeepaliveInterval(event.target.value)}
            placeholder={tr('留空：保存时自动检测，检测不到用默认（{minutes} 分钟）', { minutes: defaultInterval })}
            className="h-9 text-[13px]"
          />
        </label>
      </div>

      {link.keepalive_last_at ? (
        <div className="text-[12px] text-ink-3" data-keepalive-last="">
          {tr('上次保活：{time}', { time: new Date(link.keepalive_last_at).toLocaleString() })}
          {' · '}
          {tr(
            link.keepalive_last_result === 'ok'
              ? '登录态正常'
              : link.keepalive_last_result === 'login_required'
                ? '登录态失效'
                : link.keepalive_last_result === 'unreachable'
                  ? '站点无法访问'
                  : '保活出错',
          )}
        </div>
      ) : null}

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
