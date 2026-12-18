/**
 * 客户端预加载桥（对照 openfilm 的 apps/web/shell/native-web.js）。
 *
 * 在页面主模块之前加载，把宿主的 `/host/invoke` 包装成 `window.promptdeskNative`；
 * 页面只依赖这套契约，不直接感知宿主实现（客户端宿主 / 开发代理）。
 * 鉴权依赖同源会话 Cookie（由 `/?key=` 入口下发），跨源请求会被宿主拒绝。
 */
(function () {
  async function invoke(channel, payload) {
    var response;
    try {
      response = await fetch('/host/invoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: channel, payload: payload == null ? {} : payload }),
      });
    } catch (error) {
      throw new Error('本机服务没有响应：请确认 PromptDesk 客户端仍在运行');
    }
    var body = null;
    try {
      body = await response.json();
    } catch (error) {
      body = null;
    }
    if (!response.ok) {
      throw new Error((body && body.error) || '客户端宿主返回 ' + response.status);
    }
    if (!body || body.ok === false) {
      throw new Error((body && body.error) || '客户端宿主调用失败');
    }
    return body.value;
  }

  window.promptdeskNative = {
    platform: 'web',
    hello: function () {
      return invoke('client:hello');
    },
    reveal: function (target) {
      return invoke('client:reveal', { target: target });
    },
    exportBackup: function (options) {
      return invoke('client:export-backup', options == null ? {} : options);
    },
    pickBackup: function (options) {
      return invoke('client:pick-backup', options == null ? {} : options);
    },
    confirmImport: function () {
      return invoke('client:confirm-import');
    },
    quit: function () {
      return invoke('client:quit');
    },
  };
})();
