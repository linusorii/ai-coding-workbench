import { useSyncExternalStore } from 'react';

/**
 * 外观偏好引擎：密度 / 动效 / 实时指示器。
 *
 * 颜色令牌由 `src/index.css` 的 openfilm 设计令牌唯一提供（明暗各一套），
 * 本模块不再向根节点写入 `--accent` 等颜色变量 —— 令牌只有一个真源，
 * 即使浏览器里残留旧版本存下的 `vantage-accent` 也不会改变配色。
 */

export type Density = 'comfortable' | 'compact';

export interface InterfacePrefs {
  reduceMotion: boolean;
  liveIndicators: boolean;
  weekStartsMonday: boolean;
}

interface PrefsState {
  density: Density;
  iface: InterfacePrefs;
}

const KEYS = {
  density: 'vantage-density',
  reduceMotion: 'vantage-pref-reduce-motion',
  liveIndicators: 'vantage-pref-live-indicators',
  weekMonday: 'vantage-pref-week-monday',
} as const;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function readState(): PrefsState {
  const density: Density = readStorage(KEYS.density) === 'compact' ? 'compact' : 'comfortable';
  return {
    density,
    iface: {
      reduceMotion: readStorage(KEYS.reduceMotion) === '1',
      liveIndicators: readStorage(KEYS.liveIndicators) !== '0', // default on
      weekStartsMonday: readStorage(KEYS.weekMonday) === '1',
    },
  };
}

let state: PrefsState = readState();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

/** Global CSS backing density / motion / live-indicator prefs. Injected once. */
function ensureStyleTag() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('vantage-prefs-style')) return;
  const style = document.createElement('style');
  style.id = 'vantage-prefs-style';
  style.textContent = `
html[data-density="compact"] .v-card { padding: 14px; }
html[data-density="compact"] td, html[data-density="compact"] th { padding-top: 6px; padding-bottom: 6px; }
html.v-reduce-motion *, html.v-reduce-motion *::before, html.v-reduce-motion *::after {
  animation-duration: 0.01ms !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0.01ms !important;
  scroll-behavior: auto !important;
}
html.v-hide-live .v-live-dot { display: none; }
`;
  document.head.appendChild(style);
}

function applyAll() {
  if (typeof document === 'undefined') return;
  ensureStyleTag();
  const el = document.documentElement;
  el.dataset.density = state.density;
  el.classList.toggle('v-reduce-motion', state.iface.reduceMotion);
  el.classList.toggle('v-hide-live', !state.iface.liveIndicators);
}

/* Boot: apply stored prefs immediately (eagerly imported from main.tsx). */
if (typeof document !== 'undefined') {
  applyAll();
}

function setState(next: Partial<PrefsState>) {
  state = { ...state, ...next };
  applyAll();
  emit();
}

/* ------------------------------ public API ------------------------------ */

export function subscribePrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setDensity(density: Density) {
  writeStorage(KEYS.density, density);
  setState({ density });
}

export function setInterfacePref(key: keyof InterfacePrefs, value: boolean) {
  const storageKey =
    key === 'reduceMotion' ? KEYS.reduceMotion : key === 'liveIndicators' ? KEYS.liveIndicators : KEYS.weekMonday;
  writeStorage(storageKey, value ? '1' : '0');
  setState({ iface: { ...state.iface, [key]: value } });
}

/** React binding for the appearance panel. */
export function usePrefs(): PrefsState {
  return useSyncExternalStore(subscribePrefs, () => state, () => state);
}
