import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// 前端固定使用冷门高位端口 15173，代理到后端 18080，避免与本机其他项目冲突。
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 15173,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY ?? "http://127.0.0.1:18080",
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 15173,
    strictPort: true,
  },
});
