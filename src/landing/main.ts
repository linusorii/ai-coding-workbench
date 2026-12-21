/**
 * 官网落地页脚本。
 *
 * 职责：
 *   1. 从 `/api/site/downloads` 取最新版本信息，把版本号 / 文件名 / 大小填进静态 HTML；
 *   2. 中英文切换（默认英文；localStorage 记住选择，也支持 `?lang=zh` 直达中文）；
 *   3. 按访客系统标记「当前设备」对应那张下载卡（macOS 上尽量用高熵 UA 判断芯片架构）；
 *   4. 点击下载按钮时给一个轻量的"已开始下载"提示（下载本身由 href → 302 完成）。
 *
 * 页面在 JS 未执行时也能工作：下载按钮 href 直接写在 HTML 里指向 `/api/site/download/<target>`；
 * 静态文案为英文（默认语言），脚本只负责按当前语言替换。
 */
import './landing.css';
import { DEFAULT_LANG, LANG_STORAGE_KEY, translate, isLang, type Lang, type MessageKey } from './i18n';

type DownloadKey = 'windows' | 'mac-arm64' | 'mac-x64';

interface DownloadAsset {
  name: string;
  size: number | null;
  url: string;
}

interface ReleaseInfo {
  ok: boolean;
  tag: string;
  version: string;
  publishedAt: string | null;
  assets: Partial<Record<DownloadKey, DownloadAsset>>;
}

type ReleaseState = 'loading' | 'ready' | 'error';

const TARGETS: DownloadKey[] = ['windows', 'mac-arm64', 'mac-x64'];

const root = document.documentElement;

let lang: Lang = readLang();
let release: ReleaseInfo | null = null;
let releaseState: ReleaseState = 'loading';

function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return translate(lang, key, vars);
}

function readLang(): Lang {
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('lang');
    if (isLang(fromQuery)) return fromQuery;
    const stored = window.localStorage.getItem(LANG_STORAGE_KEY);
    if (isLang(stored)) return stored;
  } catch {
    /* 隐私模式忽略 */
  }
  return DEFAULT_LANG;
}

function each(selector: string, run: (el: HTMLElement) => void): void {
  document.querySelectorAll<HTMLElement>(selector).forEach(run);
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/* ------------------------------ 静态文案与动态内容渲染 ------------------------------ */

function applyLanguage(): void {
  root.lang = lang === 'zh' ? 'zh-CN' : 'en';
  root.dataset.lang = lang;
  document.title = t('meta.title');
  const meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (meta) meta.content = t('meta.description');
  each('[data-i18n]', (el) => {
    const key = el.dataset.i18n as MessageKey | undefined;
    if (key) el.textContent = t(key);
  });
  each('[data-i18n-aria]', (el) => {
    const key = el.dataset.i18nAria as MessageKey | undefined;
    if (key) el.setAttribute('aria-label', t(key));
  });
  each('[data-lang-btn]', (el) => {
    el.setAttribute('aria-pressed', el.dataset.langBtn === lang ? 'true' : 'false');
  });
  renderDynamic();
}

function renderDynamic(): void {
  root.dataset.release = releaseState;
  const versionText = releaseState === 'ready' && release ? `v${release.version}` : t('release.latest');
  each('[data-release-version]', (el) => {
    el.textContent = versionText;
  });
  for (const target of TARGETS) {
    const asset = releaseState === 'ready' ? release?.assets[target] : undefined;
    each(`[data-asset-name="${target}"]`, (el) => {
      if (releaseState === 'loading') el.textContent = t('dl.file.loading');
      else if (releaseState === 'error') el.textContent = t('dl.file.unavailable');
      else el.textContent = asset?.name ?? t('dl.missing');
    });
    each(`[data-asset-size="${target}"]`, (el) => {
      el.textContent = asset?.size && asset.size > 0 ? formatMegabytes(asset.size) : '—';
    });
  }
  let statusText: string;
  if (releaseState === 'loading') {
    statusText = t('status.loading');
  } else if (releaseState === 'error') {
    statusText = t('status.error');
  } else {
    const version = `v${release?.version ?? ''}`;
    const date = release?.publishedAt ? formatDate(release.publishedAt) : '';
    statusText = date ? t('status.ready', { version, date }) : t('status.readyNoDate', { version });
  }
  each('[data-dl-status]', (el) => {
    el.textContent = statusText;
  });
}

async function loadRelease(force = false): Promise<void> {
  releaseState = 'loading';
  renderDynamic();
  try {
    const response = await fetch(`/api/site/downloads${force ? `?t=${Date.now()}` : ''}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as ReleaseInfo;
    if (!data?.ok || !data.version) throw new Error('版本信息格式不正确');
    release = data;
    releaseState = 'ready';
  } catch {
    release = null;
    releaseState = 'error';
  }
  renderDynamic();
}

/* ------------------------------ 平台识别 ------------------------------ */

function detectOs(): 'windows' | 'mac' | 'other' {
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  if (/win/i.test(platform) || /Windows/i.test(ua)) return 'windows';
  if (/mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return 'other';
}

function detectMacArch(): void {
  if (root.dataset.os !== 'mac') return;
  const uaData = (
    navigator as unknown as {
      userAgentData?: { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }> };
    }
  ).userAgentData;
  if (!uaData?.getHighEntropyValues) return;
  uaData
    .getHighEntropyValues(['architecture'])
    .then((values) => {
      if (values.architecture === 'arm') root.dataset.arch = 'arm';
      else if (values.architecture) root.dataset.arch = 'x64';
    })
    .catch(() => {
      /* 拿不到架构就不标：两个 macOS 卡片都保留 */
    });
}

/* ------------------------------ 交互事件 ------------------------------ */

let toastTimer = 0;

function showToast(text: string): void {
  const toast = document.querySelector<HTMLElement>('[data-toast]');
  if (!toast) return;
  toast.textContent = text;
  toast.classList.add('is-show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.classList.remove('is-show');
  }, 2600);
}

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;

  const langBtn = event.target.closest<HTMLElement>('[data-lang-btn]');
  if (langBtn) {
    const next = langBtn.dataset.langBtn;
    if (!isLang(next) || next === lang) return;
    lang = next;
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      /* 隐私模式忽略 */
    }
    applyLanguage();
    return;
  }

  const download = event.target.closest<HTMLAnchorElement>('a[data-download]');
  if (!download) return;
  const key = download.dataset.download as DownloadKey | undefined;
  if (!key || !TARGETS.includes(key)) return;
  showToast(t('toast.download', { label: t(`label.${key}` as MessageKey) }));
});

/* ------------------------------ 启动 ------------------------------ */

root.dataset.os = detectOs();
detectMacArch();
each('[data-year]', (el) => {
  el.textContent = String(new Date().getFullYear());
});
document.querySelector<HTMLButtonElement>('[data-dl-retry]')?.addEventListener('click', () => {
  void loadRelease(true);
});
applyLanguage();
void loadRelease();
