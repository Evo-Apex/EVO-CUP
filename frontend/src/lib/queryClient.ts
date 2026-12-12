import { QueryClient } from "@tanstack/react-query";

/**
 * 全局查询默认值（性能相关，改动请同步 docs/PERFORMANCE.md）。
 *
 * - staleTime 60s：数据在 1 分钟内视为新鲜，路由来回切换不会重新打接口，
 *   这也是「路由切换不重复请求」的主要开关（默认 0 会在每次 mount 时重取）。
 * - gcTime 10min：组件卸载后缓存还留 10 分钟，返回旧路由时先用缓存渲染，
 *   后台按需刷新，不会出现整页 skeleton 闪烁。
 * - refetchOnWindowFocus=false：切标签页回来不重取，避免无意义请求峰值。
 * - refetchOnReconnect=false：断网重连不整页刷，交给用户操作或失效逻辑。
 * - retry 1：只重试一次（默认 3 次会把 5xx 放大成 4 倍请求量）。
 */
export const queryTimings = {
  /** 数据保鲜期 */
  staleTime: 60_000,
  /** 卸载后缓存保留时长 */
  gcTime: 10 * 60_000,
  /** 失败重试次数 */
  retry: 1,
} as const;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: queryTimings.staleTime,
        gcTime: queryTimings.gcTime,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: (failureCount, error) => {
          const err = error as { status?: number; code?: string } | null;
          // stale_session（v33 · C3）：切号瞬间旧 token 的迟到响应 ——
          // 不是失败，是作废，重试只会再丢一次。
          if (err?.code === "stale_session") return false;
          const status = err?.status ?? 0;
          if (status >= 400 && status < 500) return false;
          return failureCount < queryTimings.retry;
        },
        retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 8_000),
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

/** 单例：整个应用（含 StrictMode 双挂载）共用同一份缓存。 */
export const queryClient = createQueryClient();
