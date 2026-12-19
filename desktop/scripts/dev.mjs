/**
 * 开发运行桌面客户端：整理暂存目录 → 用本地 Electron 打开（加载同一套 dist 与本地宿主）。
 * 调试时可设 PD_DEBUG_PORT=9333 打开 Chromium 远程调试端口。
 */
import { spawn } from 'node:child_process';
import { stageApp } from './stage.mjs';
import { ensureElectron } from './electron.mjs';

const { stageDir } = stageApp();
const electron = ensureElectron();
/* 某些宿主环境（如 WorkBuddy 桌面端自身）会注入 ELECTRON_RUN_AS_NODE=1，
   那会让 Electron 退化成普通 Node 进程；启动桌面客户端前必须清掉 */
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [stageDir, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
