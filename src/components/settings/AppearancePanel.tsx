import { AnimatePresence, motion } from 'framer-motion';
import { Check, Languages, Monitor, Moon, Sun } from 'lucide-react';
import SectionCard from '@/components/settings/SectionCard';
import { EXPO } from '@/components/settings/bits';
import { Switch } from '@/components/ui/switch';
import { useTheme } from '@/hooks/useTheme';
import type { Theme } from '@/hooks/useTheme';
import { setDensity, setInterfacePref, usePrefs } from '@/components/settings/prefs';
import { useI18n } from '@/lib/i18n';
import type { Language } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/* ------------------------- mini dashboard previews ------------------------ */

interface MockTokens {
  bg: string;
  surface: string;
  surface2: string;
  border: string;
  ink: string;
  ink3: string;
}

const LIGHT: MockTokens = {
  bg: '#ededed',
  surface: '#ffffff',
  surface2: 'rgba(0, 0, 0, 0.055)',
  border: 'rgba(0, 0, 0, 0.085)',
  ink: '#1c1c1c',
  ink3: '#666666',
};

const DARK: MockTokens = {
  bg: '#141414',
  surface: '#202020',
  surface2: 'rgba(255, 255, 255, 0.08)',
  border: 'rgba(240, 240, 255, 0.075)',
  ink: '#f0f0f0',
  ink3: '#8c8c94',
};

const CHART_LINE = 'M0 22 L15 18 L30 20 L45 12 L60 15 L75 8 L90 11 L105 5 L120 8';

/** Tiny code-drawn mock dashboard painted in the *target* theme's tokens. */
function MiniDash({ t }: { t: MockTokens }) {
  return (
    <div className="flex h-full w-full" style={{ background: t.bg }}>
      <div
        className="flex w-[24px] shrink-0 flex-col items-center gap-1.5 border-r py-2"
        style={{ borderColor: t.border, background: t.surface }}
      >
        <div className="h-2.5 w-2.5 rounded-[3px]" style={{ background: 'var(--accent)' }} />
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-1.5 w-3 rounded-full"
            style={{ background: i === 0 ? 'var(--accent)' : t.surface2 }}
          />
        ))}
      </div>
      <div className="min-w-0 flex-1 p-2">
        <div className="h-1.5 w-10 rounded-full" style={{ background: t.ink3, opacity: 0.55 }} />
        <div className="mt-1.5 grid grid-cols-3 gap-1.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-[4px] border p-1" style={{ background: t.surface, borderColor: t.border }}>
              <div className="h-1 w-4 rounded-full" style={{ background: t.ink3, opacity: 0.5 }} />
              <div className="mt-1 h-1.5 w-5 rounded-full" style={{ background: t.ink, opacity: 0.85 }} />
            </div>
          ))}
        </div>
        <div className="mt-1.5 rounded-[4px] border p-1" style={{ background: t.surface, borderColor: t.border }}>
          <svg viewBox="0 0 120 28" className="block h-7 w-full" preserveAspectRatio="none" aria-hidden="true">
            <path d={`${CHART_LINE} L120 28 L0 28 Z`} fill="var(--accent)" opacity={0.14} stroke="none" />
            <path d={CHART_LINE} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
}

const MODES: ReadonlyArray<{
  id: Theme;
  labelKey: 'light' | 'dark' | 'system';
  captionKey: 'lightCaption' | 'darkCaption' | 'systemCaption';
  icon: typeof Sun;
}> = [
  { id: 'light', labelKey: 'light', captionKey: 'lightCaption', icon: Sun },
  { id: 'dark', labelKey: 'dark', captionKey: 'darkCaption', icon: Moon },
  { id: 'system', labelKey: 'system', captionKey: 'systemCaption', icon: Monitor },
];

function ModeCard({ mode, index }: { mode: (typeof MODES)[number]; index: number }) {
  const { theme, setTheme } = useTheme();
  const { t } = useI18n();
  const a = t.settings.appearance;
  const selected = theme === mode.id;
  const Icon = mode.icon;

  return (
    <motion.button
      type="button"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.07, duration: 0.4, ease: EXPO }}
      whileTap={{ scale: 0.98 }}
      onClick={() => setTheme(mode.id)}
      aria-pressed={selected}
      className="group w-[180px] max-w-full text-left"
    >
      <div
        className={cn(
          'relative h-[110px] overflow-hidden rounded-md border transition-[border-color,box-shadow] duration-200',
          selected
            ? 'border-transparent shadow-[0_0_0_2px_var(--accent)]'
            : 'border-line group-hover:border-line-strong',
        )}
      >
        {mode.id === 'system' ? (
          <div className="flex h-full">
            <div className="h-full w-1/2 overflow-hidden border-r" style={{ borderColor: DARK.border }}>
              <MiniDash t={LIGHT} />
            </div>
            <div className="h-full w-1/2 overflow-hidden">
              <MiniDash t={DARK} />
            </div>
          </div>
        ) : (
          <MiniDash t={mode.id === 'light' ? LIGHT : DARK} />
        )}
        <AnimatePresence>
          {selected && (
            <motion.span
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.8, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 400, damping: 22 }}
              className="absolute right-2 top-2 grid h-5 w-5 place-items-center rounded-full bg-brand text-on-accent shadow-pop"
            >
              <Check size={12} strokeWidth={3} />
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <Icon size={14} className={selected ? 'text-brand' : 'text-ink-3'} />
        <span className={cn('text-[13px] font-medium', selected ? 'text-ink-1' : 'text-ink-2')}>{a[mode.labelKey]}</span>
        <span className="text-[11px] text-ink-3">· {a[mode.captionKey]}</span>
      </div>
    </motion.button>
  );
}

/* ------------------------------ language toggle --------------------------- */

const LANGUAGES: ReadonlyArray<{ id: Language; labelKey: 'zhLabel' | 'enLabel'; captionKey: 'zhCaption' | 'enCaption' }> = [
  { id: 'zh', labelKey: 'zhLabel', captionKey: 'zhCaption' },
  { id: 'en', labelKey: 'enLabel', captionKey: 'enCaption' },
];

function LanguageSection() {
  const { language, setLanguage, t } = useI18n();
  const a = t.settings.appearance;

  return (
    <SectionCard title={a.languageTitle} description={a.languageDesc} index={1}>
      <div data-language-section className="grid gap-3 sm:grid-cols-2">
        {LANGUAGES.map((item) => {
          const selected = language === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-language-option={item.id}
              aria-pressed={selected}
              onClick={() => setLanguage(item.id)}
              className={cn(
                'flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition-colors duration-150',
                selected
                  ? 'border-brand bg-brand-soft text-ink-1'
                  : 'border-line bg-surface text-ink-2 hover:border-line-strong hover:bg-hover hover:text-ink-1',
              )}
            >
              <span className="flex min-w-0 items-center gap-3">
                <span
                  className={cn(
                    'grid h-9 w-9 shrink-0 place-items-center rounded-md',
                    selected ? 'bg-surface text-brand' : 'bg-surface-2 text-ink-3',
                  )}
                >
                  <Languages size={16} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{a[item.labelKey]}</span>
                  <span className="block truncate text-[11.5px] text-ink-3">{a[item.captionKey]}</span>
                </span>
              </span>
              {selected ? (
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand text-on-accent">
                  <Check size={12} strokeWidth={3} />
                </span>
              ) : (
                <span className="h-5 w-5 shrink-0 rounded-full border border-line-strong" aria-hidden />
              )}
            </button>
          );
        })}
      </div>
    </SectionCard>
  );
}

/* ------------------------------ density toggle ---------------------------- */

function DensityToggle() {
  const { density } = usePrefs();
  const { t } = useI18n();
  const a = t.settings.appearance;
  const compact = density === 'compact';
  const rows = [
    { name: 'Nimbus Labs', plan: 'Scale' },
    { name: 'Ferrostack', plan: 'Growth' },
    { name: 'Bluepine Co.', plan: 'Trial' },
  ];

  return (
    <div>
      <div className="flex w-fit items-center gap-0.5 rounded-pill bg-surface-2 p-0.5">
        {(['comfortable', 'compact'] as const).map((d) => {
          const active = d === density;
          return (
            <button
              key={d}
              type="button"
              onClick={() => setDensity(d)}
              className={cn(
                'relative rounded-pill px-3.5 py-1.5 text-[12px] font-medium capitalize transition-colors duration-150',
                active ? 'text-ink-1' : 'text-ink-3 hover:text-ink-2',
              )}
            >
              {active && (
                <motion.span
                  layoutId="density-thumb"
                  transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                  className="absolute inset-0 rounded-pill border border-line bg-surface shadow-card"
                />
              )}
              <span className="relative z-10">{d === 'comfortable' ? a.comfortable : a.compact}</span>
            </button>
          );
        })}
      </div>

      {/* sample table — row heights tween with density */}
      <div className="mt-3 overflow-hidden rounded-md border border-line">
        <div className="flex h-8 items-center gap-3 border-b border-line bg-surface-2 px-3 text-[10px] font-semibold uppercase tracking-[0.06em] text-ink-3">
          <span className="w-24">{a.customer}</span>
          <span>{a.plan}</span>
        </div>
        {rows.map((r) => (
          <motion.div
            key={r.name}
            animate={{ height: compact ? 36 : 44 }}
            transition={{ duration: 0.3, ease: EXPO }}
            className="flex items-center gap-3 border-b border-line px-3 last:border-b-0"
          >
            <span className="h-4 w-4 shrink-0 rounded-full" style={{ background: 'var(--accent-soft)' }} />
            <span className="w-24 truncate text-[12px] text-ink-1">{r.name}</span>
            <span className="rounded-sm px-1.5 py-0.5 text-[10px] font-medium" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
              {r.plan}
            </span>
          </motion.div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-ink-3">{a.densityHint}</p>
    </div>
  );
}

/* ------------------------------ panel ------------------------------------- */

const INTERFACE_SWITCHES: ReadonlyArray<{
  key: 'reduceMotion' | 'liveIndicators' | 'weekStartsMonday';
}> = [{ key: 'reduceMotion' }, { key: 'liveIndicators' }, { key: 'weekStartsMonday' }];

export default function AppearancePanel() {
  const prefs = usePrefs();
  const { t } = useI18n();
  const a = t.settings.appearance;

  return (
    <div className="flex flex-col gap-5">
      <SectionCard title={a.themeTitle} description={a.themeDesc} index={0}>
        <div className="flex flex-wrap gap-4">
          {MODES.map((m, i) => (
            <ModeCard key={m.id} mode={m} index={i} />
          ))}
        </div>
      </SectionCard>

      <LanguageSection />

      <SectionCard title={a.densityTitle} description={a.densityDesc} index={2}>
        <DensityToggle />
      </SectionCard>

      <SectionCard title={a.interfaceTitle} description={a.interfaceDesc} index={3}>
        <div className="flex flex-col divide-y divide-line">
          {INTERFACE_SWITCHES.map((row) => {
            const title = a[row.key];
            const description = a[`${row.key}Desc` as const];
            return (
              <div key={row.key} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div>
                  <div className="text-[13px] font-medium text-ink-1">{title}</div>
                  <div className="text-[12px] text-ink-3">{description}</div>
                </div>
                <Switch
                  checked={prefs.iface[row.key]}
                  onCheckedChange={(v) => setInterfacePref(row.key, v)}
                  aria-label={title}
                />
              </div>
            );
          })}
        </div>
      </SectionCard>
    </div>
  );
}
