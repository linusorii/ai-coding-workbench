/**
 * Electron 预加载桥（窗口层）。
 *
 * 只暴露窗口层需要的能力：平台、主题同步、窗口信息，以及「资源 › 网站链接」的内嵌浏览器通道
 * （WebContentsView 由主进程创建与绘制，页面只传 URL / 凭据 / 占位矩形并接收状态事件）。
 * 业务数据能力仍走 `window.promptdeskNative`（/host/invoke），不要混在一起。
 */
const { contextBridge, ipcRenderer } = require('electron');

/* 标题栏高度：唯一真源在 desktop/main.mjs 的 TITLEBAR_HEIGHT（同时决定 titleBarOverlay 高度）。
   装载期同步取一次，页面里的自绘顶栏与全屏内嵌浏览顶栏都用它渲染，窗口 chrome 只有一处定义。 */
const titleBarHeight = ipcRenderer.sendSync('desktop:titlebar-height');

contextBridge.exposeInMainWorld('promptdeskDesktop', {
  platform: process.platform,
  titleBarHeight,
  setTheme(theme) {
    ipcRenderer.send('desktop:set-theme', theme === 'dark' ? 'dark' : 'light');
  },
  setOverlay(colors) {
    if (!colors || typeof colors !== 'object') return;
    ipcRenderer.send('desktop:set-overlay', {
      color: typeof colors.color === 'string' ? colors.color : '',
      symbolColor: typeof colors.symbolColor === 'string' ? colors.symbolColor : '',
    });
  },
  info() {
    return ipcRenderer.invoke('desktop:info');
  },
  /** 自动更新：check 会检查并自动下载；install 只在 downloaded 状态可用（静默安装并重启） */
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    state: () => ipcRenderer.invoke('update:state'),
    onEvent(listener) {
      if (typeof listener !== 'function') return () => undefined;
      const wrapped = (_event, payload) => {
        try {
          listener(payload);
        } catch {
          /* 渲染层回调异常不影响主进程事件派发 */
        }
      };
      ipcRenderer.on('update:event', wrapped);
      return () => ipcRenderer.removeListener('update:event', wrapped);
    },
  },
  /** 富文本剪贴板：由主进程原子写入 text/plain + text/html (+ 单图 image/png)，不受窗口失焦影响 */
  clipboard: {
    writeRich: (payload) =>
      ipcRenderer.invoke('desktop:clipboard-write', {
        text: typeof payload?.text === 'string' ? payload.text : '',
        html: typeof payload?.html === 'string' ? payload.html : '',
        png: payload?.png ?? null,
      }),
  },
  /** 网站登录态保活：probe 自动探测间隔（保存站点时）、run 立即保活一次、state 查看上次结果 */
  keepalive: {
    probe: (url) => ipcRenderer.invoke('keepalive:probe', typeof url === 'string' ? url : ''),
    state: () => ipcRenderer.invoke('keepalive:state'),
    run: () => ipcRenderer.invoke('keepalive:run'),
  },
  /** 窗口控制：close 与点原生关闭按钮同一条 close 事件（关闭即收进通知区域），quit 才真正退出 */
  window: {
    close: () => ipcRenderer.invoke('desktop:window-control', 'close'),
    show: () => ipcRenderer.invoke('desktop:window-control', 'show'),
    quit: () => ipcRenderer.invoke('desktop:window-control', 'quit'),
  },
  website: {
    open(input) {
      return ipcRenderer.invoke('website:open', {
        url: typeof input?.url === 'string' ? input.url : '',
        username: typeof input?.username === 'string' ? input.username : null,
        password: typeof input?.password === 'string' ? input.password : null,
        title: typeof input?.title === 'string' ? input.title : null,
      });
    },
    close() {
      return ipcRenderer.invoke('website:close');
    },
    reload() {
      return ipcRenderer.invoke('website:reload');
    },
    setBounds(rect) {
      if (!rect || typeof rect !== 'object') return;
      const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0);
      ipcRenderer.send('website:set-bounds', {
        x: num(rect.x),
        y: num(rect.y),
        width: num(rect.width),
        height: num(rect.height),
      });
    },
    onEvent(listener) {
      if (typeof listener !== 'function') return () => undefined;
      const wrapped = (_event, payload) => {
        try {
          listener(payload);
        } catch {
          /* 渲染层回调异常不影响主进程事件派发 */
        }
      };
      ipcRenderer.on('website:event', wrapped);
      return () => ipcRenderer.removeListener('website:event', wrapped);
    },
    openExternal(url) {
      return ipcRenderer.invoke('website:open-external', typeof url === 'string' ? url : '');
    },
  },
});
