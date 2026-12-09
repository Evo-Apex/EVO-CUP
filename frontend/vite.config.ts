import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * 全项目端口只在仓库根目录的 .env 里维护（WEB_PORT / API_PORT），
 * 这里直接读取同一份配置，避免端口散落在多个文件里各写一遍。
 */
function readRootEnv(): Record<string, string> {
  const file = path.resolve(rootDir, "../.env");
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    out[match[1]] = match[2].replace(/^["']|["']$/g, "").trim();
  }
  return out;
}

const fileEnv = readRootEnv();
const webPort = Number(process.env.WEB_PORT ?? fileEnv.WEB_PORT ?? 48773);
const apiPort = Number(process.env.API_PORT ?? fileEnv.API_PORT ?? 48880);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
    },
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY ?? `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: webPort,
    strictPort: true,
  },
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      input: {
        main: path.resolve(rootDir, "index.html"),
        admin: path.resolve(rootDir, "admin.html"),
      },
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          query: ["@tanstack/react-query"],
          motion: ["motion"],
          i18n: ["i18next", "react-i18next"],
          ui: ["lucide-react", "sonner", "clsx", "tailwind-merge", "class-variance-authority"],
        },
      },
    },
  },
});
