import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { api } from "@/lib/api";
import type { User } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

/**
 * 拉一次 GET /auth/me，并把结果写回 auth store。
 *
 * 为什么需要它：审核状态是赛事组在后台改的，而 store 里的 user 只在登录 / 保存资料时
 * 才会更新。会话途中被审核通过（或驳回）后，「建队 / 申请入队」这些按 verifyStatus
 * 置灰的入口会一直停在旧状态，用户只能靠重新登录解决。
 *
 * 60 秒 staleTime 足够：这是一份只影响按钮可用性的轻量快照，
 * 真正写操作仍由后端逐次判权。
 */
export function useFreshMe(): void {
  const token = useAuthStore((state) => state.token);
  const setUser = useAuthStore((state) => state.setUser);

  const query = useQuery({
    queryKey: ["auth-me"],
    queryFn: () => api.get<User>("/auth/me"),
    enabled: Boolean(token),
    staleTime: 60_000,
  });

  useEffect(() => {
    const fresh = query.data;
    if (fresh && typeof fresh === "object" && fresh.id) setUser(fresh);
  }, [query.data, setUser]);
}
