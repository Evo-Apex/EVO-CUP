import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { AUTH_CHANGED_EVENT, useAuthStore } from "@/store/auth";

/**
 * 身份类缓存的顶层键前缀：换号时整组取消 + 移除。
 *
 * 这些键的数据全部属于「某一个账号」——me / 我的战队 / 邀请 / 通知 / 反馈 /
 * 选手卡 / 整个 admin 域。赛事、资讯、公告等内容键与账号无关，保留。
 */
const IDENTITY_KEY_ROOTS = new Set([
  "me",
  "auth-me",
  "shop",
  "my-teams",
  "my-lft",
  "invites",
  "notifications",
  "feedback",
  "player",
  "admin",
]);

/** 启动时校验本地 token；账号被清空/改密时自动登出，避免“账号不存在”。 */
export function AuthBootstrap() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (useAuthStore.getState().token) {
      void api.get("/auth/me").catch(() => undefined);
    }

    // 切号残留清洗（v33 · C3）：api.ts 的 stale_session 守卫作废了迟到响应本身，
    // 这里再把「上一个账号留下的缓存」一次性清掉——cancelQueries 掐掉还在飞的，
    // removeQueries 摘掉已落盘的；在用的组件随即以新 token 重取。
    const onAuthChanged = () => {
      void queryClient.cancelQueries();
      queryClient.removeQueries({
        predicate: (query) => {
          const [root] = query.queryKey as [unknown];
          return typeof root === "string" && IDENTITY_KEY_ROOTS.has(root);
        },
      });
    };
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
  }, [queryClient]);

  return null;
}
