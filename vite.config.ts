import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { inspectAttr } from 'plugin-inspect-react-code'

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [inspectAttr(), react()],
  server: {
    port: 42433,
    strictPort: true,
  },
  build: {
    rollupOptions: {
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
