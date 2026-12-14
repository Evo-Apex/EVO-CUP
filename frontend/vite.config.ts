import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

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

/**
 * 产物分目录：hash 化的构建产物进 /static/（可 immutable 缓存一年），
 * public/ 里文件名稳定的图片/图标仍留在 /assets/（只给 7 天缓存）。
 * 两者混在 /assets/ 会让「文件名不变」的图片被一年 immutable 缓存钉死。
 */
const BUILD_ASSETS_DIR = "static";

/**
 * 构建期预压缩：为 dist 里的文本产物生成 .gz（可选 .br），
 * 配合 nginx 的 gzip_static on，静态资源直接用磁盘上的压缩文件，
 * 省掉每次请求的实时压缩 CPU。BROTLI=1 时额外生成 .br（需要带 brotli 模块的 nginx）。
 */
function precompressAssets(): Plugin {
  const compressible = /\.(?:js|mjs|css|html|svg|json|webmanifest|txt|xml|map)$/i;
  const minBytes = 1024;
  let outDir = path.resolve(rootDir, "dist");

  return {
    name: "apexnexus:precompress",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (!fs.existsSync(outDir)) return;
      const withBrotli = process.env.BROTLI === "1";
      let gzCount = 0;
      let brCount = 0;
      let rawTotal = 0;
      let gzTotal = 0;

      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
            continue;
          }
          if (!compressible.test(entry.name)) continue;
          const raw = fs.readFileSync(full);
          if (raw.length < minBytes) continue;

          const gz = zlib.gzipSync(raw, { level: 9 });
          if (gz.length >= raw.length) continue;
          fs.writeFileSync(`${full}.gz`, gz);
          gzCount += 1;
          rawTotal += raw.length;
          gzTotal += gz.length;

          if (withBrotli) {
            const br = zlib.brotliCompressSync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
            });
            if (br.length < raw.length) {
              fs.writeFileSync(`${full}.br`, br);
              brCount += 1;
            }
          }
        }
      };

      walk(outDir);
      const saved = rawTotal > 0 ? Math.round((1 - gzTotal / rawTotal) * 100) : 0;
      // eslint-disable-next-line no-console
      console.log(
        `\n  precompress: ${gzCount} 个 .gz${withBrotli ? ` / ${brCount} 个 .br` : ""}` +
          `（${(rawTotal / 1024).toFixed(0)} KiB → ${(gzTotal / 1024).toFixed(0)} KiB，省 ${saved}%）`,
      );
    },
  };
}

/**
 * 三方库分块：只拆首屏壳（AppShell + CommandPalette）真正会用到的库，
 * 其余（date-fns 除外——它被壳里的 CommandPalette 用到、本来就在首屏）跟着页面走。
 *
 * 为什么给 admin 单独命名是反优化的：Rollup 会把 manualChunks 出来的 chunk
 * 变成入口的静态 import，于是 index.html 里多出一条
 * <link rel="modulepreload" href="/static/admin-*.js">，首屏白拉 38 KiB(gzip)
 * 的管理后台代码。admin 已经通过 App.tsx 的 lazy() 天然独立成 AdminApp-*.js，
 * 实测不在首屏 preload 列表里，所以这里不再手动命名它。
 */
function manualChunks(id: string): string | undefined {
  const norm = id.replace(/\\/g, "/");
  if (!norm.includes("/node_modules/")) return undefined;

  if (/node_modules\/(?:react|react-dom|scheduler)\//.test(norm)) return "react";
  if (/node_modules\/react-router/.test(norm)) return "router";
  if (/node_modules\/@tanstack\/(?:react-query|query-core)\//.test(norm)) return "query";
  if (/node_modules\/(?:motion|framer-motion|motion-dom|motion-utils)\//.test(norm)) return "motion";
  if (/node_modules\/lucide-react\//.test(norm)) return "icons";
  if (/node_modules\/(?:i18next|react-i18next)\//.test(norm)) return "i18n";
  // 首屏壳用到的轻量库：命令面板 / toast / 类名合并 / 状态
  if (/node_modules\/(?:cmdk|sonner|clsx|tailwind-merge|class-variance-authority|zustand)\//.test(norm)) {
    return "shell";
  }
  return undefined;
}

export default defineConfig({
  plugins: [react(), tailwindcss(), precompressAssets()],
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
      // 上传后的图片由 API 直接托管（生产是 nginx 反代），开发时也要走代理。
      "/uploads": {
        target: process.env.VITE_API_PROXY ?? `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: webPort,
    strictPort: true,
  },
  esbuild: {
    // 生产包里不保留 debugger；console.error/warn 保留，排查线上问题还要用。
    drop: ["debugger"],
    legalComments: "none",
  },
  build: {
    // 目标现代浏览器（Chrome/Edge 87+、Safari 14+），少转译一批语法，产物更小。
    target: "es2020",
    // 生产默认不出 sourcemap；要排查线上问题时用 SOURCE_MAP=1 单独构建。
    sourcemap: process.env.SOURCE_MAP === "1",
    cssCodeSplit: true,
    minify: "esbuild",
    // 小于 4 KiB 的资源内联成 data URI，省一次请求；再大就独立文件走缓存。
    assetsInlineLimit: 4096,
    assetsDir: BUILD_ASSETS_DIR,
    chunkSizeWarningLimit: 700,
    reportCompressedSize: true,
    // 目标浏览器都支持 modulepreload，去掉 Vite 的 polyfill 省一段内联脚本。
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        manualChunks,
      },
    },
  },
});
