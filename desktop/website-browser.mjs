/**
 * 桌面客户端内嵌浏览器（Electron WebContentsView）。
 *
 * 职责单一：在桌面主窗口的目标矩形里承载一个真实的 Chromium 页面，并使用持久化会话分区
 * `persist:website-links` 保存 Cookie / localStorage —— 关闭弹窗、重开、重启客户端后登录态仍在。
 *
 * 自动登录（仅同源、保守）：
 *   · 只向「与记录 URL 完全同源」的顶层页面注入凭据，跨域登录页一律不填；
 *   · 仅在页面存在可见密码框 + 可见账号输入框时填写；
 *   · 最多尝试 3 次，随后交还用户手动登录；不重复提交同一文档；
 *   · 成功后由页面回写登录状态；检测到登录页且原本为登录态正常时由页面回写失效。
 *
 * 安全：凭据只经 IPC 从渲染进程传入主进程再注入当前视图，不进入 URL、日志或控制台。
 */
import { WebContentsView, shell, app, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachContextMenu } from './context-menu.mjs';

const PARTITION = 'persist:website-links';
/** 内嵌浏览与登录态保活共用同一持久化分区（Cookie 的落盘位置） */
export const WEBSITE_PARTITION = PARTITION;
const EMBEDDED_PRELOAD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'embedded-preload.cjs');
const MAX_ATTEMPTS = 3;
const RECHECK_MS = 2500;

function buildUserAgent() {
  const chrome = process.versions.chrome || '130.0.0.0';
  const platform =
    process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : process.platform === 'linux'
        ? 'X11; Linux x86_64'
        : 'Windows NT 10.0; Win64; x64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

/**
 * 保留请求头兜底：即使调试器通道被占用，Google 域名请求的 sec-ch-ua 仍与真实 Chrome 一致。
 */
let googleHintsReady = false;
function alignGoogleClientHints() {
  if (googleHintsReady) return;
  googleHintsReady = true;
  const chrome = process.versions.chrome || '130.0.0.0';
  const major = chrome.split('.')[0];
  const secChUa = `"Not:A-Brand";v="8", "Chromium";v="${major}", "Google Chrome";v="${major}"`;
  const secChUaFull = `"Not:A-Brand";v="8.0.0.0", "Chromium";v="${chrome}", "Google Chrome";v="${chrome}"`;
  session.fromPartition(PARTITION).webRequest.onBeforeSendHeaders(
    { urls: ['https://accounts.google.com/*', 'https://*.google.com/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      headers['sec-ch-ua'] = secChUa;
      headers['sec-ch-ua-full-version-list'] = secChUaFull;
      callback({ requestHeaders: headers });
    },
  );
}

function validHttpUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > 2048) return null;
  try {
    const parsed = new URL(text);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function originOf(raw) {
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

/** 只读探测：页面是否有可见密码框（以及可用于自动登录的账号输入框）；返回文档标识避免同文档重复提交 */
const PROBE_SCRIPT = `(() => {
  const visible = (el) => {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };
  const rawPasswords = Array.from(document.querySelectorAll('input[type="password"]'));
  const passwords = rawPasswords.filter(visible);
  const docKey = location.href + '#' + Math.round(performance.timeOrigin || 0);
  if (passwords.length === 0) return JSON.stringify({ hasPassword: false, docKey });
  return JSON.stringify({ hasPassword: true, docKey });
})()`;

/** 填表并提交：仅在页面上有可见密码框时执行；使用原生 setter + input/change 事件兼容 React/Vue */
const fillScript = (username, password) => `(() => {
  const username = ${JSON.stringify(username ?? '')};
  const password = ${JSON.stringify(password ?? '')};
  const visible = (el) => {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };
  const setValue = (el, value) => {
    try {
      const proto = Object.getPrototypeOf(el);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, value);
      else el.value = value;
    } catch { el.value = value; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const visiblePasswords = Array.from(document.querySelectorAll('input[type="password"]')).filter(visible);
  const pwd = visiblePasswords[0];
  if (!pwd) return JSON.stringify({ filled: false, submitted: false });
  const textTypes = ['text', 'email', 'tel', 'number', 'search', ''];
  let container = pwd.closest('form');
  if (!container) {
    let node = pwd.parentElement;
    for (let i = 0; i < 8 && node && node !== document.body; i += 1) {
      const hasText = Array.from(node.querySelectorAll('input')).some((el) => visible(el) && textTypes.includes((el.getAttribute('type') || 'text').toLowerCase()));
      if (hasText && node.querySelectorAll('input[type="password"]').length === 1) { container = node; break; }
      node = node.parentElement;
    }
  }
  container = container || pwd.parentElement || document.body;
  const textInputs = Array.from(container.querySelectorAll('input')).filter((el) => {
    if (!visible(el) || el.disabled || el.readOnly) return false;
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    return textTypes.includes(type);
  });
  let user = textInputs.filter((el) => Boolean(el.compareDocumentPosition(pwd) & Node.DOCUMENT_POSITION_FOLLOWING)).pop() || textInputs[0];
  if (!user && username) {
    const anyText = Array.from(document.querySelectorAll('input')).filter((el) => {
      if (!visible(el) || el.disabled || el.readOnly) return false;
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      return textTypes.includes(type) && el !== pwd;
    });
    user = anyText[anyText.length - 1] || null;
  }
  if (user && username) setValue(user, username);
  setValue(pwd, password);
  if (!password) return JSON.stringify({ filled: Boolean(user), submitted: false });
  const buttons = Array.from(container.querySelectorAll('button, input[type="submit"]')).filter(visible);
  const submit = buttons.find((el) => (el.getAttribute('type') || '').toLowerCase() === 'submit')
    || buttons.find((el) => /登录|登入|sign\\s*in|log\\s*in|login|continue|next|下一步/i.test((el.textContent || el.value || '').trim()));
  if (submit && !submit.disabled) {
    submit.click();
    return JSON.stringify({ filled: true, submitted: true });
  }
  const form = pwd.closest('form');
  if (form) {
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
    return JSON.stringify({ filled: true, submitted: true });
  }
  pwd.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  pwd.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  pwd.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  return JSON.stringify({ filled: true, submitted: false });
})()`;

export function createWebsiteBrowser({ getWindow, emit }) {
  let view = null;
  let target = null;
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let attempts = 0;
  let submitted = false;
  /** 本次打开内已确认自动登录成功：后续同文档/跳转的 no-password 探测不得把状态降回 ready */
  let autoLoginSucceeded = false;
  let lastSubmittedKey = '';
  let generation = 0;
  let recheckTimer = null;
  let inspecting = false;
  let inspectAgain = false;

  const send = (event) => {
    try {
      emit(event);
    } catch {
      /* 主窗口正在销毁时忽略 */
    }
  };
  const sendStatus = (state, message) => send({ type: 'status', state, message: message || '' });

  function clearRecheck() {
    if (recheckTimer) {
      clearTimeout(recheckTimer);
      recheckTimer = null;
    }
  }

  function applyBounds() {
    if (!view || view.webContents.isDestroyed()) return;
    const width = Math.max(0, Math.round(bounds.width));
    const height = Math.max(0, Math.round(bounds.height));
    try {
      view.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width, height });
    } catch {
      /* 窗口最小化等瞬态忽略 */
    }
  }

  async function probe(wc) {
    try {
      const raw = await wc.executeJavaScript(PROBE_SCRIPT, false);
      const parsed = JSON.parse(String(raw));
      return { hasPassword: Boolean(parsed.hasPassword), docKey: String(parsed.docKey || '') };
    } catch {
      return null;
    }
  }

  function currentOriginOk() {
    if (!view || !target) return false;
    return originOf(view.webContents.getURL()) === target.origin;
  }

  function scheduleRecheck(gen) {
    clearRecheck();
    const check = async (remaining) => {
      if (gen !== generation || !view || !target || !submitted) return;
      const wc = view.webContents;
      if (wc.isDestroyed()) return;
      const result = await probe(wc);
      if (gen !== generation || !view || !submitted) return;
      if (result && !result.hasPassword) {
        submitted = false;
        autoLoginSucceeded = true;
        sendStatus('logged-in');
        return;
      }
      if (remaining > 1) {
        recheckTimer = setTimeout(() => void check(remaining - 1), RECHECK_MS);
      } else {
        submitted = false;
        sendStatus('autologin-failed', '登录表单仍然存在，请手动完成登录');
      }
    };
    recheckTimer = setTimeout(() => void check(2), RECHECK_MS);
  }

  async function inspectOnce(gen) {
    if (gen !== generation || !view || !target) return;
    const wc = view.webContents;
    if (wc.isDestroyed()) return;
    const result = await probe(wc);
    if (gen !== generation || !view || !target || wc.isDestroyed()) return;
    if (!result) {
      sendStatus('ready');
      return;
    }

    if (!result.hasPassword) {
      if (submitted) {
        submitted = false;
        clearRecheck();
        autoLoginSucceeded = true;
        sendStatus('logged-in');
      } else if (!autoLoginSucceeded) {
        sendStatus('ready');
      }
      return;
    }

    // 同一文档已经提交过：等待跳转 / 页面重查，不重复提交
    if (result.docKey === lastSubmittedKey && submitted) return;

    if (submitted) {
      // 提交后页面回到带登录表单的新文档：视为一次失败尝试，受次数上限约束
      submitted = false;
      clearRecheck();
    }

    const hasCredential = Boolean(target.username && target.password);
    if (!hasCredential) {
      sendStatus('login-required');
      return;
    }
    if (!currentOriginOk()) {
      sendStatus('login-required', '登录页与保存的网址不同源，已跳过自动填写，请手动登录');
      return;
    }
    if (attempts >= MAX_ATTEMPTS) {
      sendStatus('autologin-failed');
      return;
    }

    attempts += 1;
    sendStatus('logging-in');
    let fillResult;
    try {
      fillResult = JSON.parse(String(await wc.executeJavaScript(fillScript(target.username, target.password), true)));
    } catch {
      fillResult = null;
    }
    if (gen !== generation || !view || wc.isDestroyed()) return;
    if (fillResult && fillResult.submitted) {
      submitted = true;
      lastSubmittedKey = result.docKey;
      scheduleRecheck(gen);
    } else {
      sendStatus('autologin-failed', '未能自动提交登录表单，请手动登录');
    }
  }

  function scheduleInspect(gen) {
    if (gen !== generation) return;
    if (inspecting) {
      inspectAgain = true;
      return;
    }
    inspecting = true;
    void (async () => {
      try {
        do {
          inspectAgain = false;
          await inspectOnce(gen);
        } while (inspectAgain && gen === generation);
      } finally {
        inspecting = false;
      }
    })();
  }

  function close() {
    generation += 1;
    clearRecheck();
    if (view) {
      const dying = view;
      view = null;
      try {
        const win = getWindow();
        win?.contentView?.removeChildView(dying);
      } catch {
        /* 窗口已销毁 */
      }
      try {
        dying.webContents.close();
      } catch {
        /* 已关闭 */
      }
    }
    target = null;
    attempts = 0;
    submitted = false;
    autoLoginSucceeded = false;
    lastSubmittedKey = '';
    inspecting = false;
    inspectAgain = false;
    return { closed: true };
  }

  async function open(input = {}) {
    const url = validHttpUrl(input.url);
    if (!url) throw new Error('网站链接无效：只支持 http:// 或 https://');
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('主窗口不可用');

    close();
    generation += 1;
    const gen = generation;
    target = {
      url,
      origin: originOf(url),
      username: typeof input.username === 'string' ? input.username : '',
      password: typeof input.password === 'string' ? input.password : '',
    };
    attempts = 0;
    submitted = false;
    autoLoginSucceeded = false;
    lastSubmittedKey = '';
    alignGoogleClientHints();

    const next = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        preload: EMBEDDED_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    view = next;
    try {
      next.setBackgroundColor('#ffffff');
    } catch {
      /* 旧版本无此方法时忽略（视图仍为默认背景） */
    }
    const wc = next.webContents;
    wc.setUserAgent(buildUserAgent());
    /* 内嵌网页同样需要右键菜单：编辑项 + 复制链接 + 重新加载（主进程统一注册） */
    attachContextMenu(wc, { window: win, reload: true });

    win.contentView.addChildView(next);
    applyBounds();

    wc.on('did-start-loading', () => {
      if (gen !== generation) return;
      sendStatus('loading');
    });
    wc.on('did-navigate', (_event, navigatedUrl) => {
      if (gen !== generation) return;
      send({ type: 'url', url: navigatedUrl });
    });
    wc.on('did-navigate-in-page', (_event, navigatedUrl) => {
      if (gen !== generation) return;
      send({ type: 'url', url: navigatedUrl });
    });
    wc.on('page-title-updated', (_event, title) => {
      if (gen !== generation) return;
      send({ type: 'title', title });
    });
    wc.on('dom-ready', () => {
      if (gen === generation) scheduleInspect(gen);
    });
    wc.on('did-finish-load', () => {
      if (gen === generation) scheduleInspect(gen);
    });
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      if (gen !== generation || !isMainFrame || errorCode === -3) return;
      if (validatedUrl && !/^https?:/i.test(validatedUrl)) return;
      sendStatus('error', `${errorDescription || '加载失败'}（${errorCode}）`);
    });
    /**
     * 新窗口一律开成独立子窗口并保留 window.opener：
     * 第三方登录（OAuth）依赖 opener 接收回调与 postMessage，把弹窗 URL 直接导航到当前视图
     * 会替换掉原页面、丢掉它的 state，登录必然失败。子窗口与内嵌视图同属持久化分区，Cookie 共享。
     */
    const popupHandler = (parentWindow) => ({ url: popupUrl }) => {
      const safe = validHttpUrl(popupUrl);
      if (!safe) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 760,
          minWidth: 420,
          minHeight: 520,
          autoHideMenuBar: true,
          show: true,
          backgroundColor: '#ffffff',
          ...(parentWindow && !parentWindow.isDestroyed() ? { parent: parentWindow } : {}),
        },
      };
    };
    next.webContents.setWindowOpenHandler(popupHandler(win));
    next.webContents.on('did-create-window', (child) => {
      child.webContents.setUserAgent(buildUserAgent());
      child.webContents.setWindowOpenHandler(popupHandler(child));
    });

    sendStatus('opening');
    try {
      await wc.loadURL(url);
    } catch (cause) {
      if (gen === generation && view) {
        sendStatus('error', cause instanceof Error ? cause.message : '页面加载失败');
      }
    }
    return { opened: true };
  }

  return {
    open,
    close,
    reload: () => {
      if (!view || view.webContents.isDestroyed()) throw new Error('内嵌浏览器未打开');
      view.webContents.reload();
      return { ok: true };
    },
    setBounds: (rect = {}) => {
      const pick = (value, fallback) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : fallback);
      bounds = {
        x: pick(rect.x, bounds.x),
        y: pick(rect.y, bounds.y),
        width: pick(rect.width, bounds.width),
        height: pick(rect.height, bounds.height),
      };
      applyBounds();
    },
    openExternal: async (rawUrl) => {
      const url = validHttpUrl(rawUrl);
      if (!url) throw new Error('网站链接无效：只支持 http:// 或 https://');
      if (process.env.PD_OPEN_EXTERNAL_DRY_RUN === '1') return { opened: true, dryRun: true, url };
      await shell.openExternal(url);
      return { opened: true };
    },
  };
}
