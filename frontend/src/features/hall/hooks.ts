import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import {
  createHallComment,
  createHallPost,
  fetchHallDetail,
  fetchHallList,
  hallKeys,
  toggleHallLike,
  type CreateHallPostInput,
  type HallDetailResponse,
  type HallLikeResult,
  type HallListResponse,
  type HallQuery,
} from "@/features/hall/api";
import type { HallPost } from "@/lib/types";

/**
 * 大厅数据 hooks：
 * - useHallList / useHallDetail 负责读
 * - useHallLike 走乐观更新，失败回滚并 toast
 * - useHallCreatePost / useHallComment 负责写，成功后失效相关缓存
 */

/** 单条帖子的点赞补丁：`liked` 没变就不动计数，避免重复点击把数字点歪。 */
function patchPost(post: HallPost, id: string, liked: boolean): HallPost {
  if (post.id !== id) return post;
  const delta = liked === post.liked ? 0 : liked ? 1 : -1;
  return { ...post, liked, likes: Math.max(0, (post.likes ?? 0) + delta) };
}

/** 同一个改写函数吃两种缓存形态：列表 `{items}` 与详情 `{post, comments}`。 */
function patchCache(data: unknown, id: string, liked: boolean): unknown {
  if (!data || typeof data !== "object") return data;

  const list = data as Partial<HallListResponse>;
  if (Array.isArray(list.items)) {
    return { ...(data as HallListResponse), items: list.items.map((item) => patchPost(item, id, liked)) };
  }

  const detail = data as Partial<HallDetailResponse>;
  if (detail.post) {
    return { ...(data as HallDetailResponse), post: patchPost(detail.post, id, liked) };
  }

  return data;
}

export function useHallList(query: HallQuery) {
  return useQuery({
    queryKey: hallKeys.list(query),
    queryFn: () => fetchHallList(query),
    staleTime: 30_000,
    // 切 Tab / 改筛选时保留上一批结果，骨架只在首屏出现，不闪。
    placeholderData: keepPreviousData,
  });
}

export function useHallDetail(id: string, open: boolean) {
  return useQuery({
    queryKey: hallKeys.detail(id),
    queryFn: () => fetchHallDetail(id),
    enabled: open && id.length > 0,
    staleTime: 15_000,
  });
}

interface LikeVars {
  id: string;
  liked: boolean;
}

interface LikeContext {
  snapshot: [QueryKey, unknown][];
}

export function useHallLike() {
  const queryClient = useQueryClient();

  return useMutation<HallLikeResult, Error, LikeVars, LikeContext>({
    mutationFn: (vars) => toggleHallLike(vars.id),

    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: hallKeys.all });
      const snapshot = queryClient.getQueriesData({ queryKey: hallKeys.all });
      queryClient.setQueriesData({ queryKey: hallKeys.all }, (data) =>
        patchCache(data, vars.id, vars.liked),
      );
      return { snapshot };
    },

    onError: (error, _vars, context) => {
      for (const [key, data] of context?.snapshot ?? []) {
        queryClient.setQueryData(key, data);
      }
      toast.error(error.message || "点赞失败，请稍后重试");
    },

    onSuccess: () => {
      // 服务端数值可能和乐观值有偏差（并发点赞），后台对齐一次即可，不打断交互。
      void queryClient.invalidateQueries({ queryKey: hallKeys.all });
    },
  });
}

export function useHallCreatePost(onCreated?: (post: HallPost) => void) {
  const queryClient = useQueryClient();

  return useMutation<HallPost, Error, CreateHallPostInput>({
    mutationFn: (input) => createHallPost(input),
    onSuccess: (post) => {
      void queryClient.invalidateQueries({ queryKey: hallKeys.all });
      if (post) onCreated?.(post);
    },
    onError: (error) => toast.error(error.message || "发帖失败，请稍后重试"),
  });
}

export function useHallComment(postId: string) {
  const queryClient = useQueryClient();

  return useMutation<unknown, Error, string>({
    mutationFn: (body) => createHallComment(postId, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: hallKeys.detail(postId) });
      void queryClient.invalidateQueries({ queryKey: hallKeys.lists() });
      toast.success("评论已发布");
    },
    onError: (error) => toast.error(error.message || "评论失败，请稍后重试"),
  });
}

/** 查询失败只 toast 一次：同一条错误重复渲染不反复弹。 */
export function useQueryErrorToast(isError: boolean, message: string | undefined, scope: string) {
  const lastRef = useRef<string>("");

  useEffect(() => {
    if (!isError) {
      lastRef.current = "";
      return;
    }
    if (!message) return;
    if (lastRef.current === message) return;
    lastRef.current = message;
    toast.error(`${scope}：${message}`);
  }, [isError, message, scope]);
}
