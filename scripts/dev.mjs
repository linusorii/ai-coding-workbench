/**
 * 开发用：同时起本地数据服务（42435）与 Vite（42433，已代理 /api）。
 * 任一进程退出就一起收尾，避免留下孤儿进程占端口。
 */
import { spawn } from 'node:child_process';

const children = [];
const run = (command, args, label) => {
  const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  children.push(child);
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) console.error(`[${label}] 退出码 ${code}`);
    shutdown();
  });
  return child;
};

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* 忽略 */
    }
  }
  setTimeout(() => process.exit(0), 200);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

run(process.execPath, ['server/local-api.mjs'], 'api');
run(process.execPath, ['node_modules/vite/bin/vite.js'], 'vite');
