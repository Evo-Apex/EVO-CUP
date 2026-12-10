import { useEffect } from "react";

import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

/** 启动时校验本地 token；账号被清空/改密时自动登出，避免“账号不存在”。 */
export function AuthBootstrap() {
  useEffect(() => {
    if (!useAuthStore.getState().token) return;
    void api.get("/auth/me").catch(() => undefined);
  }, []);
  return null;
}