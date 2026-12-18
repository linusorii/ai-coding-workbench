/**
 * 客户端宿主原生能力（对照 openfilm 的 `/host/invoke` 契约）。
 *
 * 浏览器页面通过预加载桥 `window.promptdeskNative` 调用这里的通道；
 * 通道实现与传输无关，客户端宿主（server/local-server.mjs）和开发模式下的
 * local-api 都会挂载同一份 handler。
 *
 * 通道：
 *   client:hello          客户端信息（版本 / 端口 / 数据目录 / 启动时间）
 *   client:reveal         在系统资源管理器中显示数据文件 / 打开数据或备份目录
 *   client:export-backup  原生保存对话框（或显式 path）写出完整备份 JSON
 *   client:pick-backup    原生打开对话框（或显式 path）读取并校验备份，返回预览计数
 *   client:confirm-import 把已选取的备份写入本机（复用 local-api 的同一写入口）
 *   client:quit           关闭客户端宿主
 */
import { execFile, spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const MAX_BODY_BYTES = 512 * 1024;

const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;

async function runCommand(file, args) {
  try {
    const { stdout } = await execFileAsync(file, args, {
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, out: String(stdout ?? '').trim() };
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, missing: true, out: '' };
    return { ok: false, out: String(error?.stdout ?? '').trim() };
  }
}

function spawnDetached(command, args, options = {}) {
  spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, ...options }).unref();
}

/**
 * 在系统文件管理器中打开文件所在目录并选中该文件。
 *
 * Windows 的 explorer 只认「开关与路径连写、且只给路径加引号」这一种形式：
 *   explorer.exe /select,"C:\dir with space\file.txt"
 * 若交给 Node 自动加引号（整个 `/select,<path>` 被包住），explorer 会解析失败并
 * 退回「文档」目录；`windowsHide: true` 还会把新窗口隐藏，必须显式关掉。
 * macOS 用 `open -R` 选中；Linux 文件管理器没有统一的「选中」语义，退化为打开所在目录。
 */
function revealFile(file) {
  if (isWindows) {
    const target = String(file).replace(/"/g, '');
    return spawnDetached('explorer.exe', [`/select,"${target}"`], {
      windowsHide: false,
      windowsVerbatimArguments: true,
    });
  }
  if (isMac) return spawnDetached('open', ['-R', file]);
  return spawnDetached('xdg-open', [path.dirname(file)]);
}

export { revealFile };

function openFolder(dir) {
  if (isWindows) return spawnDetached('explorer.exe', [dir]);
  if (isMac) return spawnDetached('open', [dir]);
  return spawnDetached('xdg-open', [dir]);
}

async function saveDialog(defaultName, defaultDir) {
  if (isWindows) {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '$d = New-Object System.Windows.Forms.SaveFileDialog',
      `$d.Title = ${psQuote('导出 PromptDesk 备份')}`,
      `$d.FileName = ${psQuote(defaultName)}`,
      `$d.InitialDirectory = ${psQuote(defaultDir)}`,
      "$d.Filter = 'PromptDesk 备份 (*.json)|*.json|所有文件 (*.*)|*.*'",
      '$d.OverwritePrompt = $true',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }',
    ].join('; ');
    const result = await runCommand('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
    if (result.missing) throw new Error('找不到 PowerShell，无法打开保存对话框');
    return result.out || null;
  }
  if (isMac) {
    const name = defaultName.replace(/"/g, '\\"');
    const dir = defaultDir.replace(/"/g, '\\"');
    const script = `POSIX path of (choose file name with prompt "导出 PromptDesk 备份" default name "${name}" default location POSIX file "${dir}")`;
    const result = await runCommand('osascript', ['-e', script]);
    return result.ok && result.out ? result.out : null;
  }
  const result = await runCommand('zenity', [
    '--file-selection',
    '--save',
    '--confirm-overwrite',
    '--title=导出 PromptDesk 备份',
    `--filename=${path.join(defaultDir, defaultName)}`,
    '--file-filter=JSON | *.json',
  ]);
  if (result.missing) throw new Error('找不到 zenity，无法打开保存对话框');
  return result.out || null;
}

async function openDialog(defaultDir, title) {
  if (isWindows) {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      `$d.Title = ${psQuote(title)}`,
      `$d.InitialDirectory = ${psQuote(defaultDir)}`,
      "$d.Filter = 'PromptDesk 备份 (*.json)|*.json|所有文件 (*.*)|*.*'",
      '$d.CheckFileExists = $true',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }',
    ].join('; ');
    const result = await runCommand('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
    if (result.missing) throw new Error('找不到 PowerShell，无法打开文件对话框');
    return result.out || null;
  }
  if (isMac) {
    const script = `POSIX path of (choose file with prompt "${title.replace(/"/g, '\\"')}" of type {"json"})`;
    const result = await runCommand('osascript', ['-e', script]);
    return result.ok && result.out ? result.out : null;
  }
  const result = await runCommand('zenity', [
    '--file-selection',
    `--title=${title}`,
    `--filename=${path.join(defaultDir, '/')}`,
    '--file-filter=JSON | *.json',
  ]);
  if (result.missing) throw new Error('找不到 zenity，无法打开文件对话框');
  return result.out || null;
}

function countBackup(payload) {
  return {
    projects: Array.isArray(payload?.projects) ? payload.projects.length : 0,
    prompts: Array.isArray(payload?.prompts) ? payload.prompts.length : 0,
    notebooks: Array.isArray(payload?.project_notebooks) ? payload.project_notebooks.length : 0,
    groups: Array.isArray(payload?.project_groups) ? payload.project_groups.length : 0,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

/**
 * @param {object} options
 * @param {ReturnType<import('./paths.mjs').resolveClientPaths>} options.paths
 * @param {string} options.origin       当前宿主 origin（如 http://127.0.0.1:42433）
 * @param {string} options.startedAt    进程启动时间（ISO）
 * @param {() => Promise<object>} options.getSnapshot 读当前完整数据（等写队列落盘后返回）
 * @param {(payload: object) => Promise<object>} options.importData 与本机导入接口同一写入口
 * @param {() => void} options.quit     关闭宿主
 * @param {null | { saveBackup?: Function, openBackup?: Function }} [options.dialogs]
 *   原生文件对话框（Electron 桌面壳传入；缺省时独立宿主走 PowerShell / osascript / zenity）
 */
export function createHostApi({ paths, origin, startedAt, getSnapshot, importData, quit, dialogs = null }) {
  let pendingImport = null;
  const port = Number(new URL(origin).port);

  const channels = {
    'client:hello': async () => ({
      flavor: dialogs ? 'desktop' : 'web',
      mode: 'client',
      version: paths.version,
      port,
      origin,
      home: paths.home,
      dataDir: paths.dataDir,
      dbFile: paths.dbFile,
      backupsDir: paths.backupsDir,
      startedAt,
    }),

    'client:reveal': async ({ target } = {}) => {
      if (target === 'db') {
        if (!existsSync(paths.dbFile)) throw new Error('数据文件还不存在，请先进行一次写入');
        revealFile(paths.dbFile);
      } else if (target === 'data') {
        if (!existsSync(paths.dataDir)) throw new Error('数据目录还不存在');
        openFolder(paths.dataDir);
      } else if (target === 'backups') {
        if (!existsSync(paths.backupsDir)) throw new Error('备份目录还不存在，请先生成一份快照');
        openFolder(paths.backupsDir);
      } else {
        throw new Error(`未知的显示目标：${String(target)}`);
      }
      return { ok: true, target };
    },

    'client:export-backup': async ({ path: explicitPath, suggestedName } = {}) => {
      const safeName = String(suggestedName || '').replace(/[^\w.\-\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
      const defaultName = safeName || `ai-creation-workstack-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const target = explicitPath
        ? path.resolve(String(explicitPath))
        : dialogs?.saveBackup
          ? await dialogs.saveBackup(defaultName, paths.dataDir)
          : await saveDialog(defaultName, paths.dataDir);
      if (!target) return { saved: false };
      const snapshot = await getSnapshot();
      await writeFile(target, JSON.stringify(snapshot, null, 2), 'utf8');
      return { saved: true, path: target };
    },

    'client:pick-backup': async ({ path: explicitPath } = {}) => {
      const file = explicitPath
        ? path.resolve(String(explicitPath))
        : dialogs?.openBackup
          ? await dialogs.openBackup(paths.backupsDir, '选择 PromptDesk 备份文件')
          : await openDialog(paths.backupsDir, '选择 PromptDesk 备份文件');
      if (!file) return { picked: false };
      const info = await stat(file);
      if (info.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 64MB，无法导入');
      let payload;
      try {
        payload = JSON.parse(await readFile(file, 'utf8'));
      } catch {
        throw new Error('备份文件不是合法 JSON');
      }
      if (!payload || !Array.isArray(payload.projects)) {
        throw new Error('这不是 PromptDesk 备份文件（缺少 projects 列表）');
      }
      pendingImport = { path: file, payload };
      return { picked: true, name: path.basename(file), path: file, size: info.size, counts: countBackup(payload) };
    },

    'client:confirm-import': async () => {
      if (!pendingImport) throw new Error('还没有选取备份文件');
      const { path: source, payload } = pendingImport;
      pendingImport = null;
      const result = await importData(payload);
      return { ...result, source };
    },

    'client:quit': async () => {
      setTimeout(() => quit(), 150);
      return { ok: true };
    },
  };

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', origin);
    if (url.pathname !== '/host/invoke') {
      sendJson(res, 404, { ok: false, error: '没有这个宿主路由' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '宿主通道只接受 POST' });
      return;
    }
    try {
      const body = await readBody(req);
      const channel = String(body?.channel ?? '');
      const handler = channels[channel];
      if (!handler) throw new Error(`没有这个宿主通道：${channel}`);
      const value = await handler(body?.payload ?? {});
      sendJson(res, 200, { ok: true, value });
    } catch (error) {
      sendJson(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { handle, channels };
}
