/**
 * 线上实例入口（WorkBuddy 托管 / 任意 Node 容器）。
 *
 * 与桌面客户端共用同一套宿主实现（`startLocalHost`），区别只在运行形态：
 *   · 监听 0.0.0.0:$PORT（平台注入 PORT）；
 *   · 页面公开访问，数据由账号会话（`x-pd-account`）与 owner 隔离保护，不再依赖本机启动密钥；
 *   · `/host/invoke`（桌面原生能力）关闭。
 *
 * 首次启动且数据目录为空时写入 `server/seed/db.seed.json`（内置管理员拥有种子项目），
 * 让新实例开箱可用；已有数据则原样加载，不做任何覆盖。
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { resolveClientPaths } from './paths.mjs';
import { startLocalHost } from './local-server.mjs';

const paths = resolveClientPaths();
const seedFile = path.join(paths.root, 'server', 'seed', 'db.seed.json');

if (!existsSync(paths.dbFile) && existsSync(seedFile)) {
  mkdirSync(paths.dataDir, { recursive: true });
  copyFileSync(seedFile, paths.dbFile);
  console.log(`[promptdesk] 线上实例首次启动：已写入初始数据 ${paths.dbFile}`);
}

process.env.PD_PUBLIC = '1';
process.env.PD_NO_BROWSER = '1';

const host = await startLocalHost({ publicMode: true, reuseExisting: false, openBrowser: false });
console.log(`[promptdesk] 线上实例已就绪：0.0.0.0:${host.port}（数据：${paths.dbFile}）`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void host.close().finally(() => process.exit(0));
  });
}
