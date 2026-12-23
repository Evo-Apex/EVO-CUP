import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { api } from "@/lib/api";
import type { User } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

/**
 * 拉一次 GET /auth/me，并把结果写回 auth store。
 *
 * 为什么需要它：审核状态是赛事组在后台改的，而 store 里的 user 只在登录 / 保存资料时
 * 才会更新。会话途中被审核通过（或驳回）后，「建队 / 报名」这些按 verifyStatus
 * 置灰的入口会一直停在旧状态，用户只能靠重新登录解决。
 *
 * 波 P28 增强：回焦即重取 + 2 分钟兜底轮询。
 * 运营双开场景（A 窗口审队、B 窗口看前台）：B 标签页切回来的瞬间
 * 就重拉一次 /auth/me，建队 / 报名按钮跟着审核结果亮，最多再兜底 2 分钟。
 */
export function useFreshMe(): void {
  const token = useAuthStore((state) => state.token);
  const userID = useAuthStore((state) => state.user?.id);
  const setUser = useAuthStore((state) => state.setUser);

  const query = useQuery({
    queryKey: ["auth-me", userID],
    queryFn: () => api.get<User>("/auth/me"),
    enabled: Boolean(token && userID),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: 120_000,
  });

  useEffect(() => {
    const fresh = query.data;
    const current = useAuthStore.getState();
    // 切换账号后，上一会话的资料不得覆盖新令牌对应的用户。
    if (fresh?.id && fresh.id === current.user?.id && token && token === current.token) setUser(fresh);
  }, [query.data, setUser, token]);
}
