/**
 * Electron 预加载桥（窗口层，仅此三项）。
 *
 * 页面主题在 React 里，系统窗口按钮在窗口层：主题变化时通过 IPC 把明暗同步给主进程，
 * 由主进程调用 BrowserWindow.setTitleBarOverlay 给窗口按钮着色。
 * 业务数据能力仍走 `window.promptdeskNative`（/host/invoke），不要混在一起。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('promptdeskDesktop', {
  platform: process.platform,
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
});
