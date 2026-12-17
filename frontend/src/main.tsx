import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "sonner";

import App from "@/App";
import "@/i18n";
import { queryClient } from "@/lib/queryClient";
import { loadSiteSettings } from "@/lib/siteSettings";
import { applySiteSettings } from "@/store/preferences";
import "./index.css";

/**
 * 启动顺序：先拉站点设置 → 定皮肤 → 再渲染。
 *
 * 皮肤决定首屏的 <html data-skin>。如果先渲染再异步补站点设置，EVO 分站的用户会先看到
 * 一帧 apex 主题（侧栏、页脚、配色全是主站）再跳过去，也就是俗称的「闪一下」。
 * 代价是首屏多等一次 /api/public/settings（最多 2 秒；失败按空设置继续，见 lib/siteSettings.ts），
 * 换来的是一次渲染就是对的皮肤。
 * 回灌(2026-12-17)：93ca3e8 合并把这段 bootstrap 整块丢了，SKINS 收窄与默认主题
 * 落地全死——补回。
 */
async function bootstrap() {
  await loadSiteSettings();
  // 命中 EVO 域名且用户还没存过皮肤 → 这里把皮肤落成 evo（写 localStorage + <html data-skin>）；
  // 后台 lock=true 时则强制 evo 且不改本地存储，切换器里也只剩 evo。
  applySiteSettings();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
          <Toaster
            theme="dark"
            position="top-right"
            toastOptions={{
              style: {
                background: "#0b0d13",
                border: "1px solid #1d2230",
                color: "#e9edf6",
                fontSize: "12px",
              },
            }}
          />
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}

void bootstrap();