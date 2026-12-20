/**
 * 自动更新（electron-updater + GitHub Releases）。
 *
 * 状态机是唯一真源，渲染层只读它：
 *   idle → checking → (downloading → downloaded) | none | error
 * 检查到新版本即自动下载；下载完成发 `downloaded`，由界面提示「是否立即更新」。
 * 安装走 quitAndInstall（静默安装 + 安装完成后自动拉起新版本），只在 downloaded 状态允许。
 *
 * 更新源：打包时由 release.mjs 的 publish 配置写入 app-update.yml（GitHub Releases）。
 * 验收用 PD_UPDATE_FEED 指向本地 generic 源；安装动作可用 PD_UPDATE_DRY_RUN=1 只校验参数。
 */
import { app } from 'electron';
import electronUpdater from 'electron-updater';

/* 这个模块不随包携带 node_modules：stage 阶段用 esbuild 把 electron-updater 连同其依赖
   内联进 updater.mjs（见 desktop/scripts/stage.mjs）。asar 内的 ESM 解析器读不到
   node_modules，任何运行期外部依赖都会启动即崩。 */
const { autoUpdater } = electronUpdater;

const OVERRIDE_FEED = String(process.env.PD_UPDATE_FEED || '').trim();
const DRY_RUN = process.env.PD_UPDATE_DRY_RUN === '1';

export function createUpdater({ getWindow }) {
  let state = {
    status: 'idle',
    version: '',
    percent: 0,
    message: '',
    currentVersion: app.getVersion(),
    checkedAt: null,
  };
  let installed = false;

  const emit = () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('update:event', state);
  };
  const set = (patch) => {
    state = { ...state, ...patch };
    emit();
    return state;
  };

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  /* 只用完整安装包（不用 web installer），与 release.mjs 的 NSIS 产物一致 */
  autoUpdater.disableWebInstaller = true;
  autoUpdater.allowPrerelease = false;
  if (OVERRIDE_FEED) autoUpdater.setFeedURL({ provider: 'generic', url: OVERRIDE_FEED });

  autoUpdater.on('checking-for-update', () => set({ status: 'checking', percent: 0, message: '' }));
  autoUpdater.on('update-available', (info) => {
    set({ status: 'downloading', version: String(info?.version || ''), percent: 0, message: '' });
    /* 检查到即开始下载：用户点「检查更新」的意图就是拿到新版本 */
    autoUpdater.downloadUpdate().catch((error) => {
      set({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    });
  });
  autoUpdater.on('update-not-available', () => set({ status: 'none', percent: 0, checkedAt: Date.now() }));
  autoUpdater.on('download-progress', (progress) => {
    set({ status: 'downloading', percent: Math.max(0, Math.min(100, Math.round(progress?.percent || 0))) });
  });
  autoUpdater.on('update-downloaded', (info) => {
    set({ status: 'downloaded', version: String(info?.version || state.version), percent: 100, checkedAt: Date.now() });
  });
  autoUpdater.on('error', (error) => {
    set({ status: 'error', message: error instanceof Error ? error.message : String(error) });
  });

  async function check() {
    /* 幂等：正在检查/下载时重复触发不再发起第二遍（避免并发检查与重复下载）；
       已下载完成的包不能被一次误点丢掉，也直接返回。
       其余状态（idle / none / error）都可以重新检查 —— 失败后点一次就是重试。 */
    if (['checking', 'downloading', 'downloaded'].includes(state.status)) return state;
    if (!app.isPackaged && !OVERRIDE_FEED) {
      /* 开发模式没有 app-update.yml，也没有发布源：直接说明，不假装检查过 */
      return set({ status: 'error', message: '开发模式未配置更新源' });
    }
    set({ status: 'checking', percent: 0, message: '' });
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      set({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
    return state;
  }

  function install() {
    if (state.status !== 'downloaded') throw new Error('更新尚未下载完成');
    if (installed) return { ok: true, alreadyInstalling: true };
    installed = true;
    if (DRY_RUN) return { ok: true, dryRun: true, version: state.version };
    /* 第一个参数 true = 静默安装：用户点的是「立即重启」，不该再看到安装向导；
       第二个参数 true = 安装完成后自动拉起新版本。传 false 会让 NSIS 以向导模式启动并一直等点击。 */
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return { ok: true, version: state.version };
  }

  return {
    check,
    install,
    getState: () => state,
  };
}
