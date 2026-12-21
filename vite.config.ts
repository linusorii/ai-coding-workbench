import path from "path"
import { readFileSync } from "node:fs"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

/**
 * 产品名 / 副标题的唯一真源。index.html 用 `%PRODUCT_NAME%` / `%PRODUCT_TAGLINE%`
 * 占位，构建与开发时由下面的插件替换；桌面打包脚本读同一份 product.json。
 */
const PRODUCT = JSON.parse(
  readFileSync(new URL("./product.json", import.meta.url), "utf8"),
) as { name: string; tagline: string }

/**
 * 端口：本地固定 42433；云端部署时平台会注入 PORT，必须跟着它走，
 * 否则沙箱里的服务不在约定端口上，反向代理会 502。
 */
const port = Number(process.env.PORT ?? 42433)

// https://vite.dev/config/
export default defineConfig({
  /**
   * 部署在域名根路径，用绝对 base。
   * 相对 `./` 在深层路由（/projects/1）刷新时会把 assets 解析到 /projects/assets 而 404。
   */
  base: '/',
  /**
   * 不再挂 `plugin-inspect-react-code`：它会给 Fragment 注入 `code-path` prop，
   * 在控制台刷出大量 `Invalid prop code-path supplied to React.Fragment` 警告，
   * 还会连带 `state update before mount`。那是开发期定位工具，用户看到只会以为有 bug。
   */
  plugins: [
    react(),
    {
      name: "product-identity",
      transformIndexHtml(html) {
        return html
          .replaceAll("%PRODUCT_NAME%", PRODUCT.name)
          .replaceAll("%PRODUCT_TAGLINE%", PRODUCT.tagline)
      },
    },
  ],
  server: {
    /**
     * 本地开发只监听回环地址。
     *
     * 默认 `host: 'localhost'` 在本机会解析成 `::1`，Vite 只监听 IPv6，
     * 预览面板/代理按 `127.0.0.1:42433` 探活探不到，会退回静态目录并导致资源 404；
     * 这里显式绑 `127.0.0.1`：既满足探活，又不把开发服务暴露到局域网。
     *
     * 云端沙箱需要的是 `preview`（见下）——它由 `scripts/serve.mjs` 用
     * `--host 0.0.0.0` 显式启动，不受这里影响。
     */
    host: '127.0.0.1',
    port,
    strictPort: true,
    /**
     * HMR 也必须指名 127.0.0.1：vite client 默认连 window.location.host，
     * 浏览器用 localhost 访问时先解析 ::1 失败，再回退也会报错（控制台噪音）。
     */
    hmr: { host: '127.0.0.1', port: 42433 },
    /** 云端域名由平台分配，无法预先枚举；关闭 Host 校验 */
    allowedHosts: true,
    /**
     * 本地数据服务（`server/local-api.mjs`）跑在 42435：数据接口 `/api` 与
     * 客户端宿主原生通道 `/host` 都代理过去，开发态与客户端宿主保持同一套契约。
     */
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:42435',
        changeOrigin: true,
      },
      '/host': {
        target: 'http://127.0.0.1:42435',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port,
    strictPort: true,
    allowedHosts: true,
  },
  /**
   * 预构建被懒加载页面首次才用到的依赖。
   *
   * 不写这项时，第一次进入「我的项目」会触发 Vite 现场发现新依赖并重建，
   * 正在执行的动态 import 会拿到 504，页面表现为“分块加载失败”。
   * 列在这里的包在服务启动时就完成预构建，首次导航不再有这一拍。
   */
  optimizeDeps: {
    include: [
      'sonner',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-alert-dialog',
      'recharts',
    ],
  },
  build: {
    rollupOptions: {
      /**
       * 两个入口：
       *   · index.html   —— 工作台应用（桌面客户端与线上 /projects、/admin 等使用）；
       *   · landing.html —— 官网单页，线上公开形态的根路径 `/`（见 server/local-server.mjs）。
       * 官网是独立入口，不把 React 应用/状态/登录逻辑带进首屏。
       */
      input: {
        index: path.resolve(__dirname, 'index.html'),
        landing: path.resolve(__dirname, 'landing.html'),
      },
      output: {
        // Routes are lazy-loaded in src/App.tsx; these groups keep the stable
        // vendor code in its own long-cacheable chunks so an app-code deploy
        // does not invalidate React / framer-motion in the browser cache.
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router'],
          motion: ['framer-motion'],
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
