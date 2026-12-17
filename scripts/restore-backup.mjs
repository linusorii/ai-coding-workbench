/**
 * 从按天快照恢复本地数据。
 *
 * 用法：
 *   node scripts/restore-backup.mjs --list
 *   node scripts/restore-backup.mjs --file db-2026-10-31.json
 *
 * 安全措施：
 *   1. 覆盖前先把**当前** data/db.json 另存为 db.before-restore-<时间戳>.json，
 *      恢复错了还能换回来；
 *   2. 只接受 backups 目录里的文件名，不接受任意路径（防止误传别的文件）；
 *   3. 恢复后提示重启服务 —— 运行中的进程内存里还是旧数据，不重启会写回去。
 */
import { readdir, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';

const DATA_DIR = path.join(process.cwd(), 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const args = process.argv.slice(2);
const listOnly = args.includes('--list');
const fileIndex = args.indexOf('--file');
const target = fileIndex >= 0 ? args[fileIndex + 1] : null;

const prettySize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
};

let names = [];
try {
  names = (await readdir(BACKUP_DIR)).filter((n) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse();
} catch {
  names = [];
}

if (names.length === 0) {
  console.log(`没有找到备份。备份目录：${BACKUP_DIR}`);
  console.log('备份会在服务每天第一次写入数据时自动生成。');
  process.exit(0);
}

if (listOnly || !target) {
  console.log(`备份目录：${BACKUP_DIR}\n`);
  for (const name of names) {
    const info = await stat(path.join(BACKUP_DIR, name));
    console.log(`  ${name}   ${prettySize(info.size).padStart(9)}   ${info.mtime.toLocaleString('zh-CN')}`);
  }
  console.log('\n恢复：node scripts/restore-backup.mjs --file <文件名>');
  process.exit(0);
}

// 只允许 backups 目录里的文件名，挡掉路径穿越
if (!/^db-\d{4}-\d{2}-\d{2}\.json$/.test(target) || !names.includes(target)) {
  console.error(`无效的备份文件名：${target}`);
  console.error('用 --list 查看可用备份。');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const safety = path.join(DATA_DIR, `db.before-restore-${stamp}.json`);

try {
  await copyFile(DB_FILE, safety);
  console.log(`已保存当前数据：${path.basename(safety)}`);
} catch {
  console.log('当前 db.json 不存在，跳过备份（首次恢复属于正常情况）');
}

await copyFile(path.join(BACKUP_DIR, target), DB_FILE);
console.log(`已恢复：${target} → data/db.json`);
console.log('\n请重启服务（关闭 一键启动.bat 窗口后重新双击），否则运行中的进程会用手里的旧数据覆盖回去。');
