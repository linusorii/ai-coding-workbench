/**
 * 客户端目录与版本的唯一真源（对照 openfilm 的 `~/.openfilm-web` 约定）。
 *
 * 客户端数据落在用户目录 `~/.promptdesk`（可用 `PD_HOME` 覆盖）：
 *   <home>/data/db.json                  数据文件
 *   <home>/data/backups/db-YYYY-MM-DD.json  按天快照
 *   <home>/data/projects/<id>/files/     项目专属附件文件夹（粘贴的截图与文件）
 *   <home>/data/global/files/            全局记事本的附件文件夹
 *   <home>/runtime.json                  运行中实例登记（单实例探测 + 入口 key）
 *
 * 测试与隔离环境可分别用 `PD_DATA_DIR` / `PD_HOME` 覆盖；
 * 仓库里遗留的 `data/db.json` 只在首次使用默认目录时**复制**过去，不删除源文件。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const APP_VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
export const SNAPSHOT_NAME = /^db-\d{4}-\d{2}-\d{2}\.json$/;

export function resolveClientPaths(env = process.env) {
  const home = resolve(env.PD_HOME || join(homedir(), '.promptdesk'));
  const dataDir = resolve(env.PD_DATA_DIR || join(home, 'data'));
  return {
    root: ROOT,
    home,
    dataDir,
    dbFile: join(dataDir, 'db.json'),
    backupsDir: join(dataDir, 'backups'),
    projectsDir: join(dataDir, 'projects'),
    globalFilesDir: join(dataDir, 'global', 'files'),
    runtimeFile: join(home, 'runtime.json'),
    distDir: resolve(env.PD_DIST_DIR || join(ROOT, 'dist')),
    version: APP_VERSION,
  };
}

/**
 * 首次启动把仓库遗留数据（data/db.json + data/backups/*.json）复制到客户端数据目录。
 * 只复制不删除；已存在客户端数据或显式指定 `PD_DATA_DIR` 时不动。
 */
export function migrateLegacyData(paths, env = process.env) {
  if (env.PD_DATA_DIR) return { migrated: false, reason: 'explicit-data-dir' };
  const legacyDataDir = join(paths.root, 'data');
  const legacyDb = join(legacyDataDir, 'db.json');
  if (resolve(legacyDataDir) === resolve(paths.dataDir) || existsSync(paths.dbFile) || !existsSync(legacyDb)) {
    return { migrated: false, reason: 'nothing-to-migrate' };
  }
  mkdirSync(paths.dataDir, { recursive: true });
  mkdirSync(paths.backupsDir, { recursive: true });
  copyFileSync(legacyDb, paths.dbFile);
  let copiedBackups = 0;
  const legacyBackups = join(legacyDataDir, 'backups');
  if (existsSync(legacyBackups)) {
    for (const name of readdirSync(legacyBackups)) {
      if (!SNAPSHOT_NAME.test(name)) continue;
      const target = join(paths.backupsDir, name);
      if (existsSync(target)) continue;
      copyFileSync(join(legacyBackups, name), target);
      copiedBackups += 1;
    }
  }
  return { migrated: true, from: legacyDb, to: paths.dbFile, copiedBackups };
}
