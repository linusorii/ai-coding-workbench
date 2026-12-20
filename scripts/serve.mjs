import { spawn } from 'node:child_process'

/**
 * 生产启动入口（云端沙箱用）。
 *
 * 存在的理由：平台的 startCmd 不经过 shell 展开，`--port $PORT` 会变成 `--port`（缺值）直接报错；
 * 而 vite.config 里的端口回退是本地开发用的 42433，沙箱只暴露 3000。
 * 这个小脚本把两者接上：优先读环境变量 PORT，没有就退回 3000，再显式传给 `vite preview`。
 */
const port = process.env.PORT || '3000'
const child = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', 'preview', '--host', '0.0.0.0', '--port', port, '--strictPort'],
  { stdio: 'inherit', env: process.env },
)

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
