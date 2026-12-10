import { api } from "@/lib/api";
import type { HallComment, HallPost, HallPostType } from "@/lib/types";

/**
 * 组队大厅接口层：
 * GET  /api/hall?type=&role=&rank=&q=  → {items}
 * GET  /api/hall/:id                   → {post, comments}
 * POST /api/hall                       → HallPost
 * POST /api/hall/:id/like              → {likes, liked}
 * POST /api/hall/:id/comments {body}   → HallComment
 */

export interface HallQuery {
  type?: HallPostType;
  role?: string;
  rank?: string;
  q?: string;
}

export interface HallListResponse {
  items: HallPost[];
}

export interface HallDetailResponse {
  post: HallPost;
  comments: HallComment[];
}

/** 点赞接口的返回按「尽力对齐」处理：只认数值与布尔，缺了就沿用乐观值。 */
export interface HallLikeResult {
  likes?: number;
  liked?: boolean;
}

export interface CreateHallPostInput {
  type: HallPostType;
  title: string;
  body: string;
  rankTier: string;
  positions: string[];
  region: string;
  contact: string;
  mediaUrl: string;
  coverUrl: string;
  slots: number;
}

export const hallKeys = {
  all: ["hall"] as const,
  lists: () => ["hall", "list"] as const,
  list: (query: HallQuery) =>
    ["hall", "list", query.type ?? "", query.role ?? "", query.rank ?? "", query.q ?? ""] as const,
  detail: (id: string) => ["hall", "detail", id] as const,
};

/** 只带上非空筛选参数，避免 `?type=&role=` 这类空值把后端筛选逻辑带偏。 */
export function hallListPath(query: HallQuery): string {
  const params = new URLSearchParams();
  if (query.type) params.set("type", query.type);
  if (query.role) params.set("role", query.role);
  if (query.rank) params.set("rank", query.rank);
  if (query.q) params.set("q", query.q);
  const search = params.toString();
  return search.length > 0 ? `/hall?${search}` : "/hall";
}

export function fetchHallList(query: HallQuery): Promise<HallListResponse> {
  return api.get<HallListResponse>(hallListPath(query));
}

export function fetchHallDetail(id: string): Promise<HallDetailResponse> {
  return api.get<HallDetailResponse>(`/hall/${encodeURIComponent(id)}`);
}

/** 空链接字段不发，交给后端走默认值，免得空串被当成非法 URL 打回。 */
export function createHallPost(input: CreateHallPostInput): Promise<HallPost> {
  const payload: Record<string, unknown> = {
    type: input.type,
    title: input.title,
    body: input.body,
    rankTier: input.rankTier,
    positions: input.positions,
    region: input.region,
    contact: input.contact,
    slots: input.slots,
  };
  if (input.mediaUrl) payload.mediaUrl = input.mediaUrl;
  if (input.coverUrl) payload.coverUrl = input.coverUrl;
  return api.post<HallPost>("/hall", payload);
}

export function toggleHallLike(id: string): Promise<HallLikeResult> {
  return api.post<HallLikeResult>(`/hall/${encodeURIComponent(id)}/like`);
}

export function createHallComment(id: string, body: string): Promise<HallComment> {
  return api.post<HallComment>(`/hall/${encodeURIComponent(id)}/comments`, { body });
}
