/**
 * 本地单机版服务：一个进程同时提供
 *   · `/api/*`  → 本地数据（server/local-api.mjs，数据在 data/db.json）
 *   · 其它路径  → `dist/` 静态产物（SPA fallback 到 index.html）
 *
 * 这样日常使用只需要一个端口 http://127.0.0.1:42433 ，不再依赖 Vite、
 * 也不依赖任何云端服务与账号。
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { handle as handleApi } from './local-api.mjs';

const PORT = Number(process.env.PORT ?? 42433);
const HOST = process.env.HOST ?? '127.0.0.1';
const ROOT = path.join(process.cwd(), 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

async function serveStatic(pathname, res) {
  const relative = decodeURIComponent(pathname).replace(/^\/+/, '');
  const target = path.join(ROOT, relative || 'index.html');
  const safe = target.startsWith(ROOT) ? target : path.join(ROOT, 'index.html');

  try {
    const info = await stat(safe);
    if (info.isDirectory()) throw new Error('dir');
    const body = await readFile(safe);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(safe).toLowerCase()] ?? 'application/octet-stream',
      // 带 hash 的产物可以长缓存；index.html 每次校验
      'Cache-Control': relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(body);
    return;
  } catch {
    // SPA fallback
    try {
      const html = await readFile(path.join(ROOT, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(html);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('未找到 dist/index.html：请先运行 npm run build');
    }
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  if (url.pathname.startsWith('/api/')) {
    void handleApi(req, res);
    return;
  }
  void serveStatic(url.pathname, res);
});

server.listen(PORT, HOST, () => {
  console.log(`\n  PromptDesk 本地版已启动：http://${HOST}:${PORT}`);
  console.log(`  数据文件：${path.join(process.cwd(), 'data', 'db.json')}\n`);
});
