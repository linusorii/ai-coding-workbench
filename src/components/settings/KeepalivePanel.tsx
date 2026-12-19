import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import SectionCard, { FieldLabel } from '@/components/settings/SectionCard';
import { btnPrimary, inputCls } from '@/components/settings/bits';
import { useI18n } from '@/lib/i18n';
import {
  DEFAULT_KEEPALIVE_SETTINGS,
  KEEPALIVE_MAX_MINUTES,
  KEEPALIVE_MIN_MINUTES,
  fetchAppSettings,
  updateKeepaliveSettings,
} from '@/lib/appSettings';

/**
 * 设置 › 通用 › 网站登录态保活：
 *   · 默认间隔（站点没有单独设置间隔时使用）；
 *   · 关闭窗口收进托盘后是否继续保活。
 * 生效位置在主进程定时器（desktop/keepalive.mjs）；浏览器宿主只保存设置、不执行保活。
 */
export default function KeepalivePanel({ index = 2 }: { index?: number }) {
  const { t } = useI18n();
  const g = t.settings.general;
  const [interval, setIntervalValue] = useState(String(DEFAULT_KEEPALIVE_SETTINGS.default_interval_minutes));
  const [trayBackground, setTrayBackground] = useState(DEFAULT_KEEPALIVE_SETTINGS.tray_background);
  const [saved, setSaved] = useState({
    interval: DEFAULT_KEEPALIVE_SETTINGS.default_interval_minutes,
    tray: DEFAULT_KEEPALIVE_SETTINGS.tray_background,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void fetchAppSettings()
      .then((settings) => {
        if (!alive) return;
        setIntervalValue(String(settings.keepalive.default_interval_minutes));
        setTrayBackground(settings.keepalive.tray_background);
        setSaved({ interval: settings.keepalive.default_interval_minutes, tray: settings.keepalive.tray_background });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const dirty = interval.trim() !== String(saved.interval) || trayBackground !== saved.tray;

  const save = async (): Promise<void> => {
    setError('');
    const value = Number(interval.trim());
    if (!Number.isInteger(value) || value < KEEPALIVE_MIN_MINUTES || value > KEEPALIVE_MAX_MINUTES) {
      setError(t.settings.general.keepaliveIntervalError)
      return;
    }
    setSaving(true);
    try {
      const next = await updateKeepaliveSettings({ default_interval_minutes: value, tray_background: trayBackground });
      setIntervalValue(String(next.keepalive.default_interval_minutes));
      setTrayBackground(next.keepalive.tray_background);
      setSaved({ interval: next.keepalive.default_interval_minutes, tray: next.keepalive.tray_background });
      toast.success(g.keepaliveSaved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : g.keepaliveSaved);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SectionCard title={g.keepaliveTitle} description={g.keepaliveDesc} index={index}>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block" data-keepalive-setting="default-interval">
          <FieldLabel>{g.keepaliveDefaultInterval}</FieldLabel>
          <input
            type="number"
            min={KEEPALIVE_MIN_MINUTES}
            max={KEEPALIVE_MAX_MINUTES}
            value={interval}
            onChange={(event) => setIntervalValue(event.target.value)}
            className={inputCls}
          />
          <p className="mt-1 text-[11.5px] leading-4 text-ink-3">{g.keepaliveDefaultIntervalHint}</p>
        </label>
        <div data-keepalive-setting="tray-background">
          <FieldLabel>{g.keepaliveTrayBackground}</FieldLabel>
          <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface-2 px-3 text-[13px] text-ink-1">
            <input
              type="checkbox"
              data-keepalive-tray-background=""
              checked={trayBackground}
              onChange={(event) => setTrayBackground(event.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--brand)]"
            />
            <span>{trayBackground ? g.keepaliveTrayOn : g.keepaliveTrayOff}</span>
          </label>
          <p className="mt-1 text-[11.5px] leading-4 text-ink-3">{g.keepaliveTrayBackgroundHint}</p>
        </div>
      </div>
      {error ? (
        <div className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger" data-keepalive-error>
          {error}
        </div>
      ) : null}
      <div className="mt-4 flex justify-end border-t border-line pt-4">
        <button type="button" disabled={!dirty || saving} onClick={() => void save()} className={btnPrimary} data-keepalive-save="">
          {g.save}
        </button>
      </div>
    </SectionCard>
  );
}
