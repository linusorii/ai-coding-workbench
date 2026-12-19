/**
 * 内嵌浏览视图专用 preload：只做 UA-CH（Client Hints）补丁，不向页面暴露任何能力。
 *
 * Electron 视图的 navigator.userAgentData.brands 只有 Not:A-Brand + Chromium，
 * Google 账号登录据此判定「此浏览器或应用可能不安全」，把账号步骤重定向到
 * accounts.google.com/v3/signin/rejected。这里在主世界把 Google Chrome brand
 * 补齐到与 buildUserAgent() 同版本，与 website-browser.mjs 里对 Google 域名的
 * sec-ch-ua 请求头改写保持一致（请求头 + JS 两侧必须同一套 brand 列表）。
 */
const { webFrame } = require('electron');

const chrome = process.versions.chrome || '130.0.0.0';
const major = chrome.split('.')[0];

const source = `(() => {
  /* 内嵌浏览不暴露平台认证器（passkey）：Google 登录一旦探测到就展示「Sign in with a passkey」
     并调用 navigator.credentials.get，拉起 Windows Security「Insert your security key」对话框，
     挡住密码登录。只让探测返回不可用（不改 credentials API 本身，避免破坏 Google 的登录脚本），
     页面就不会走 passkey，直接是密码输入。 */
  try {
    if (window.PublicKeyCredential) {
      const no = () => Promise.resolve(false);
      try { PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = no; } catch (e) {}
      try { PublicKeyCredential.isConditionalMediationAvailable = no; } catch (e) {}
    }
  } catch (e) {}
  /* 真实 Chrome 页面存在 chrome.loadTimes / csi / app；Electron 缺这几个会让指纹检测判定非 Chrome */
  const c = window.chrome || (window.chrome = {});
  if (!c.loadTimes) c.loadTimes = () => ({ commitLoadTime: performance.timeOrigin / 1000, connectionInfo: 'h2', finishDocumentLoadTime: 0, finishLoadTime: 0, firstPaintAfterLoadTime: 0, firstPaintTime: 0, navigationType: 'Other', npnNegotiatedProtocol: 'h2', requestTime: performance.timeOrigin / 1000, startLoadTime: performance.timeOrigin / 1000, wasAlternateProtocolAvailable: false, wasFetchedViaSpdy: true, wasNpnNegotiated: true });
  if (!c.csi) c.csi = () => ({ onloadT: performance.timing && performance.timing.loadEventEnd || 0, pageT: performance.now(), startE: performance.timeOrigin, tran: 15 });
  if (!c.app) c.app = { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' } };
  const data = navigator.userAgentData;
  if (!data || !Array.isArray(data.brands)) return;
  if (data.brands.some((b) => b.brand === 'Google Chrome')) return;
  const brands = [...data.brands, { brand: 'Google Chrome', version: ${JSON.stringify(major)} }];
  const fullVersionList = [
    { brand: 'Not:A-Brand', version: '8.0.0.0' },
    { brand: 'Chromium', version: ${JSON.stringify(chrome)} },
    { brand: 'Google Chrome', version: ${JSON.stringify(chrome)} },
  ];
  const platform = data.platform;
  const mobile = data.mobile;
  const getHighEntropyValues = data.getHighEntropyValues.bind(data);
  const patched = {
    brands,
    mobile,
    platform,
    getHighEntropyValues(hints) {
      return getHighEntropyValues(hints).then((values) => ({
        ...values,
        brands,
        fullVersionList,
        fullVersion: ${JSON.stringify(chrome)},
        uaFullVersion: ${JSON.stringify(chrome)},
      }));
    },
    toJSON() {
      return { brands, mobile, platform };
    },
  };
  try {
    Object.defineProperty(Navigator.prototype, 'userAgentData', {
      configurable: true,
      get() {
        return patched;
      },
    });
  } catch (e) {
    /* 页面自行冻结原型时保持原样 */
  }
})();`;

try {
  const run = webFrame.executeJavaScript(source);
  if (run && typeof run.catch === 'function') run.catch(() => undefined);
} catch {
  /* 视图已销毁或环境不支持时忽略 */
}
