/**
 * AI创作工作栈 桌面客户端（Electron 主进程）。
 *
 * 与 OpenFilm 桌面端同一形态：Electron 提供原生窗口与系统集成，业务页面仍是同一套 React 产物，
 * 本地宿主（server/local-server.mjs）直接在主进程内启动，不依赖用户机器上另装 Node，
 * 也不打开系统浏览器。数据目录与浏览器宿主完全共用 `~/.promptdesk`（PD_HOME 可覆盖）。
 *
 * 主进程只做这些事：
 *   · 单实例锁（第二次启动聚焦已有窗口）；
 *   · 在进程内启动宿主（随机端口、会话密钥、只监听 127.0.0.1），原生文件对话框交给 Electron；
 *   · 创建窗口加载入口地址（`/?key=` 换 HttpOnly 会话 Cookie 后 302 去掉 key）；
 *   · 外链用系统浏览器打开、阻止窗口内跳转到宿主以外的地址；
 *   · 记忆窗口位置与大小；退出时关闭宿主并清理 runtime.json。
 */
import { app, BrowserWindow, clipboard, ClipboardItem, Menu, Tray, dialog, ipcMain, nativeTheme, screen, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalHost } from './server/local-server.mjs';
import { createWebsiteBrowser } from './website-browser.mjs';
import { attachContextMenu } from './context-menu.mjs';
import { createUpdater } from './updater.mjs';
import { createKeepalive } from './keepalive.mjs';
/* 保活引擎读写同一个 db 实例：同进程导出函数，不走 HTTP 鉴权往返 */
import { keepaliveStore } from './server/local-api.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === 'darwin';
/* 产品身份的单一真源（与前端 / Vite / 打包脚本共用 product.json） */
const PRODUCT = JSON.parse(readFileSync(new URL('./product.json', import.meta.url), 'utf8'));
const APP_NAME = PRODUCT.name;
const APP_ID = PRODUCT.appId;
/* 存储身份与显示名解耦：改名不迁移 Chromium userData、不丢窗口状态与单实例锁 */
const APP_STORAGE = PRODUCT.storageName;
const TITLEBAR_HEIGHT = 36;

/* 调试 / 验收用：PD_DEBUG_PORT 打开 Chromium 远程调试端口（仅本地回环） */
if (process.env.PD_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(Number(process.env.PD_DEBUG_PORT)));
}

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
/* 固定 userData 位置：APP_STORAGE 是持久化身份，不随产品显示名变化。
   验收 / 并行开发可用 PD_USER_DATA 指向隔离目录，避免与正在运行的用户实例抢单实例锁。 */
app.setPath(
  'userData',
  process.env.PD_USER_DATA ? path.resolve(process.env.PD_USER_DATA) : path.join(app.getPath('appData'), APP_STORAGE),
);

let host = null;
let mainWindow = null;
let websiteBrowser = null;
let updater = null;
let keepalive = null;
let tray = null;
let cleanupStarted = false;
/** 只有托盘「退出」或系统注销才真正关闭窗口；点窗口关闭按钮只是收进通知区域 */
let quitting = false;

/* -------------------------------------------------------- 自绘窗口顶栏配色 */

/**
 * 窗口按钮区域配色：
 * 底色固定透明，让页面（含登录弹窗的毛玻璃遮罩）透上来，避免出现比背景更深的一块；
 * 符号色跟随明暗主题（浅色 #1c1c1c，深色 #f0f0f0）。悬停 / 按下的高亮由系统绘制。
 */
const TRANSPARENT = 'rgba(0,0,0,0)';

function overlayFor(theme) {
  return theme === 'dark'
    ? { color: TRANSPARENT, symbolColor: '#f0f0f0', height: TITLEBAR_HEIGHT }
    : { color: TRANSPARENT, symbolColor: '#1c1c1c', height: TITLEBAR_HEIGHT };
}

let currentOverlay = isMac ? null : overlayFor(nativeTheme.shouldUseDarkColors ? 'dark' : 'light');

ipcMain.on('desktop:set-theme', (event, theme) => {
  if (isMac) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const overlay = overlayFor(theme === 'dark' ? 'dark' : 'light');
  try {
    win.setTitleBarOverlay(overlay);
    currentOverlay = overlay;
  } catch {
    /* 窗口正在销毁时忽略 */
  }
});

ipcMain.on('desktop:set-overlay', (event, colors) => {
  if (isMac) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const hex = /^#[0-9a-fA-F]{6}$/;
  const symbolColor =
    typeof colors?.symbolColor === 'string' && hex.test(colors.symbolColor) ? colors.symbolColor : null;
  if (!symbolColor) return;
  /* 底色始终透明，只接收符号色，避免页面把按钮区域刷成一块深色 */
  const overlay = { color: TRANSPARENT, symbolColor, height: TITLEBAR_HEIGHT };
  try {
    win.setTitleBarOverlay(overlay);
    currentOverlay = overlay;
  } catch {
    /* 窗口正在销毁时忽略 */
  }
});

/* 标题栏高度是窗口 chrome 的唯一真源：preload 在装载期同步取一次，
   页面里的自绘顶栏（[data-app-titlebar]）与全屏内嵌浏览顶栏都按这个值渲染，
   不再各自写死像素，避免三者出现高度差。 */
ipcMain.on('desktop:titlebar-height', (event) => {
  event.returnValue = TITLEBAR_HEIGHT;
});

ipcMain.handle('desktop:info', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return {
    platform: process.platform,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    titleBarHeight: TITLEBAR_HEIGHT,
    overlay: currentOverlay,
    maximized: Boolean(win && !win.isDestroyed() && win.isMaximized()),
    visible: Boolean(win && !win.isDestroyed() && win.isVisible()),
    tray: Boolean(tray),
  };
});

/**
 * 窗口控制通道：渲染层与自动验收共用同一条路径。
 * `close` 走 BrowserWindow.close()，与点原生关闭按钮触发的是同一个 close 事件（因此同样收进通知区域）。
 */
/* 网站登录态保活：间隔自动探测（保存站点时）+ 手动立即保活 + 状态查询（验收用） */
ipcMain.handle('keepalive:probe', (_event, url) =>
  keepalive ? keepalive.probe(url) : { detected: false, intervalMinutes: null, reason: 'not-ready' },
);
ipcMain.handle('keepalive:state', () => (keepalive ? keepalive.state() : { running: false, lastRun: null }));
ipcMain.handle('keepalive:run', () => (keepalive ? keepalive.runNow() : null));

/* 富文本剪贴板原子写入：渲染层把物化好的 text/plain + text/html (+ 单图 image/png) 交过来，
   由主进程用 W3C ClipboardItem + clipboard.write 一次提交。
   主进程写入不依赖渲染端文档焦点：原生右键菜单弹出、窗口失焦后依然成功（navigator.clipboard.write 会 NotAllowedError）。 */
ipcMain.handle('desktop:clipboard-write', async (_event, payload) => {
  try {
    const text = typeof payload?.text === 'string' ? payload.text : '';
    const html = typeof payload?.html === 'string' ? payload.html : '';
    const record = { 'text/plain': text, 'text/html': html };
    if (payload?.png) {
      const bytes = payload.png instanceof Uint8Array ? payload.png : new Uint8Array(payload.png);
      record['image/png'] = new Blob([bytes], { type: 'image/png' });
    }
    await clipboard.write([new ClipboardItem(record)]);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

/* 自动更新：状态机在主进程（updater.mjs），渲染层只读状态与触发动作 */
ipcMain.handle('update:check', () => (updater ? updater.check() : { status: 'error', message: '更新器未就绪' }));
ipcMain.handle('update:install', () => {
  if (!updater) throw new Error('更新器未就绪');
  return updater.install();
});
ipcMain.handle('update:state', () => (updater ? updater.getState() : { status: 'idle' }));

ipcMain.handle('desktop:window-control', (_event, action) => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, reason: 'no-window' };
  if (action === 'close') {
    mainWindow.close();
    return { ok: true, visible: mainWindow.isVisible() };
  }
  if (action === 'show') {
    focusMainWindow();
    return { ok: true, visible: mainWindow.isVisible() };
  }
  if (action === 'quit') {
    quitting = true;
    app.quit();
    return { ok: true };
  }
  return { ok: false, reason: 'unknown-action' };
});

/* -------------------------------------------------------- 资源 › 网站链接内嵌浏览 */

function isMainSender(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);
}

ipcMain.handle('website:open', async (event, payload) => {
  if (!isMainSender(event)) throw new Error('只有主窗口可以打开内嵌浏览器');
  if (!websiteBrowser) throw new Error('内嵌浏览器尚未就绪');
  return websiteBrowser.open(payload || {});
});

ipcMain.handle('website:close', async (event) => {
  if (!isMainSender(event)) return { closed: false };
  return websiteBrowser ? websiteBrowser.close() : { closed: false };
});

ipcMain.handle('website:reload', async (event) => {
  if (!isMainSender(event) || !websiteBrowser) throw new Error('内嵌浏览器尚未就绪');
  return websiteBrowser.reload();
});

ipcMain.on('website:set-bounds', (event, rect) => {
  if (!isMainSender(event) || !websiteBrowser || !rect || typeof rect !== 'object') return;
  websiteBrowser.setBounds(rect);
});

ipcMain.handle('website:open-external', async (event, url) => {
  if (!isMainSender(event) || !websiteBrowser) throw new Error('内嵌浏览器尚未就绪');
  return websiteBrowser.openExternal(url);
});

/* ---------------------------------------------------------------- 窗口状态 */

function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function readWindowState() {
  try {
    const raw = JSON.parse(readFileSync(stateFile(), 'utf8'));
    const width = Number(raw.width);
    const height = Number(raw.height);
    const state = {
      width: Number.isFinite(width) ? Math.max(1024, Math.min(3600, Math.round(width))) : 1320,
      height: Number.isFinite(height) ? Math.max(680, Math.min(2400, Math.round(height))) : 840,
    };
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const bounds = { x: Math.round(raw.x), y: Math.round(raw.y), width: state.width, height: state.height };
      const visible = screen.getAllDisplays().some((display) => {
        const area = display.workArea;
        return (
          bounds.x < area.x + area.width - 80 &&
          bounds.x + bounds.width > area.x + 80 &&
          bounds.y < area.y + area.height - 40 &&
          bounds.y + bounds.height > area.y + 40
        );
      });
      if (visible) {
        state.x = bounds.x;
        state.y = bounds.y;
      }
    }
    if (raw.maximized === true) state.maximized = true;
    return state;
  } catch {
    return { width: 1320, height: 840 };
  }
}

function saveWindowState(win) {
  try {
    if (!win || win.isDestroyed()) return;
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    mkdirSync(path.dirname(stateFile()), { recursive: true });
    writeFileSync(stateFile(), JSON.stringify({ ...bounds, maximized }, null, 2), 'utf8');
  } catch {
    /* 窗口状态只是体验优化，写失败不影响退出 */
  }
}

/* -------------------------------------------------------------------- 菜单 */

function buildMenu() {
  const viewItems = [
    { role: 'reload', label: '重新加载' },
    { role: 'togglefullscreen', label: '切换全屏' },
  ];
  if (!app.isPackaged || process.env.PD_DEBUG_PORT) {
    viewItems.push({ type: 'separator' }, { role: 'toggleDevTools', label: '开发者工具' });
  }
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { role: 'about', label: `关于 ${APP_NAME}` },
              { type: 'separator' },
              { role: 'hide', label: `隐藏 ${APP_NAME}` },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '显示全部' },
              { type: 'separator' },
              { role: 'quit', label: `退出 ${APP_NAME}` },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    { label: '视图', submenu: viewItems },
    {
      label: '窗口',
      submenu: isMac
        ? [
            { role: 'minimize', label: '最小化' },
            { role: 'zoom', label: '缩放' },
            { type: 'separator' },
            { role: 'front', label: '前置全部窗口' },
          ]
        : [
            { role: 'minimize', label: '最小化' },
            { role: 'close', label: '关闭' },
          ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

/* ---------------------------------------------------------------- 原生对话框 */

const nativeDialogs = {
  saveBackup: async (defaultName, defaultDir) => {
    const options = {
      title: `导出 ${APP_NAME} 备份`,
      defaultPath: path.join(defaultDir, defaultName),
      filters: [
        { name: `${APP_NAME} 备份`, extensions: ['json'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    };
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  },
  openBackup: async (defaultDir, title = `选择 ${APP_NAME} 备份文件`) => {
    const options = {
      title,
      defaultPath: defaultDir,
      properties: ['openFile'],
      filters: [
        { name: `${APP_NAME} 备份`, extensions: ['json'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    };
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  },
};

/* -------------------------------------------------------------------- 窗口 */

function createWindow(entryUrl) {
  const state = readWindowState();
  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    ...(state.x !== undefined && state.y !== undefined ? { x: state.x, y: state.y } : {}),
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141414' : '#ededed',
    autoHideMenuBar: !isMac,
    icon: path.join(here, 'icon.png'),
    /* OpenFilm 同款：隐藏系统标题栏，页面自绘 36px 顶栏；Windows/Linux 的系统窗口按钮按主题着色叠加 */
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 12, y: 11 } }
      : { titleBarOverlay: currentOverlay ?? overlayFor('light') }),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged || Boolean(process.env.PD_DEBUG_PORT),
    },
  });

  if (state.maximized) mainWindow.maximize();
  /* 右键菜单：Electron 没有默认菜单，不注册就没有复制/剪切入口（复制走页面的物化链路） */
  attachContextMenu(mainWindow.webContents, { window: mainWindow });
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  /* 站内链接留在窗口内；外链交给系统默认浏览器，不在客户端里新开窗口 */
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const target = new URL(targetUrl);
      const self = new URL(host.origin);
      if (target.origin !== self.origin) {
        event.preventDefault();
        if (/^https?:$/i.test(target.protocol)) void shell.openExternal(targetUrl).catch(() => {});
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3 /* ERR_ABORTED：302 换 Cookie 后的正常中断 */) return;
    console.error(`[promptdesk] 页面加载失败 ${code} ${description} ${validatedUrl}`);
  });

  mainWindow.on('close', (event) => {
    saveWindowState(mainWindow);
    if (quitting) return;
    /* 关闭 = 收进 Windows 通知区域（macOS/Linux 为菜单栏/托盘）：保留窗口与会话，点托盘图标原样回来 */
    event.preventDefault();
    mainWindow.hide();
  });
  mainWindow.on('closed', () => {
    websiteBrowser?.close();
    mainWindow = null;
  });

  void mainWindow.loadURL(entryUrl);
}

/** 通知区域图标与菜单：单击恢复主窗口，「退出」才真正结束进程 */
function createTray() {
  if (tray) return;
  const iconPath = path.join(here, 'icon.png');
  if (!existsSync(iconPath)) return;
  tray = new Tray(iconPath);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `打开 ${APP_NAME}`, click: () => focusMainWindow() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', () => focusMainWindow());
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/* -------------------------------------------------------------------- 生命周期 */

async function cleanupHost() {
  cleanupStarted = true;
  try {
    websiteBrowser?.close();
  } catch {
    /* 视图已销毁 */
  }
  try {
    await host?.close();
  } catch {
    /* 宿主已退出或端口已释放 */
  }
  host = null;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => focusMainWindow());

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(buildMenu());
    websiteBrowser = createWebsiteBrowser({
      getWindow: () => mainWindow,
      emit: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('website:event', event);
      },
    });
    try {
      host = await startLocalHost({
        openBrowser: false,
        reuseExisting: false,
        silent: true,
        dialogs: nativeDialogs,
        onQuit: () => app.quit(),
      });
    } catch (error) {
      dialog.showErrorBox(
        `${APP_NAME} 启动失败`,
        `${error instanceof Error ? error.message : String(error)}\n\n请确认本机数据目录可写后重试。`,
      );
      app.exit(1);
      return;
    }
    createWindow(host.entryUrl);
    createTray();
    updater = createUpdater({ getWindow: () => mainWindow });
    try {
      keepalive = createKeepalive({ store: await keepaliveStore(), getWindow: () => mainWindow });
      keepalive.start();
    } catch (error) {
      /* 保活是增强能力：初始化失败不能阻断客户端启动 */
      console.error('[promptdesk] 保活引擎初始化失败', error);
      keepalive = null;
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && host) createWindow(host.entryUrl);
      else focusMainWindow();
    });
  }).catch((error) => {
    dialog.showErrorBox(`${APP_NAME} 启动失败`, error instanceof Error ? error.message : String(error));
    app.exit(1);
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });

  app.on('will-quit', () => {
    try {
      tray?.destroy();
    } catch {
      /* 已销毁 */
    }
    tray = null;
  });

  app.on('before-quit', (event) => {
    quitting = true;
    keepalive?.stop();
    if (!host || cleanupStarted) return;
    event.preventDefault();
    void cleanupHost().finally(() => app.quit());
  });
}
