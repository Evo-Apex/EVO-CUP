import type { DropBoard, DropMode, PlayerProfile, TournamentView } from "@/lib/types";

let authToken: string | null = null;

/**
 * 会话已切换、响应作废的错误码（v33 · C3）。
 * queryClient 的 retry 见到它直接丢弃：不是失败，是旧 token 的迟到响应。
 */
export const STALE_SESSION_CODE = "stale_session";

/** 由 auth store 在登录/恢复会话时写入。 */
export function setAuthToken(token: string | null) {
  authToken = token;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = "error") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface ApiEnvelope<T> {
  data: T;
}

interface ApiErrorEnvelope {
  error?: { code?: string; message?: string };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // 发时快照（v33 · C3）：模块级 token 可能在请求在途时被换掉。
  const sentWith = authToken;
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }

  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers });
  } catch (error) {
    // fetch 抛错只有一种含义：请求根本没到服务端（离线、域名解析失败、/api 反代没配、跨域被拦）。
    // 统一翻译成人能看懂的一句话，别让页面只显示 "Failed to fetch"。
    throw new ApiError(
      "无法连接接口服务：请检查站点 /api 反向代理与跨域配置（" + ((error as Error).message || "网络错误") + "）",
      0,
      "network_error",
    );
  }

  // 切号竞态守卫（v33 · C3）：登录测试账号再切回自己时，旧 token 的在途轮询
  // 会陆续 resolve —— invalidateQueries 只标 stale、不取消在途 promise，
  // 迟到的响应照样写进 react-query 缓存，界面就「还是上一个账号」。
  // token 已变说明这份响应属于旧会话：抛 stale_session 作废
  // （retry 不重试、缓存不落笔）；auth 路径豁免——登录/注册本身就会换 token。
  if (
    sentWith !== authToken &&
    !path.startsWith("/auth/login") &&
    !path.startsWith("/auth/register")
  ) {
    throw new ApiError("会话已切换，丢弃过期响应", 0, STALE_SESSION_CODE);
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (response.status === 401 && authToken && !path.startsWith("/auth/login") && !path.startsWith("/auth/register")) {
    authToken = null;
    if (typeof window !== "undefined") {
      window.localStorage.removeItem("apexnexus.auth");
      window.dispatchEvent(new Event("apexnexus:unauthorized"));
      if (!window.location.pathname.startsWith("/login")) window.location.assign("/login");
    }
  }

  if (!response.ok) {
    const err = (payload as ApiErrorEnvelope | null)?.error;
    throw new ApiError(
      err?.message || `请求失败（HTTP ${response.status}）`,
      response.status,
      err?.code || "error",
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }
  if (payload === null) {
    // 200 但拿不到 JSON：最常见的是 /api 被改写成了首页 HTML（反代漏配）或网关返回了错误页。
    // 以前这里会抛 "Cannot read properties of null"，前端只能显示一句无从下手的报错。
    throw new ApiError(
      "接口返回了非 JSON 响应：请检查 /api 反向代理是否指到后端（HTTP " + response.status + "）",
      response.status,
      "invalid_response",
    );
  }
  return (payload as ApiEnvelope<T>).data;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "PATCH",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "PUT",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),

  /**
   * 跳点板：读公开、可带登录态（登录后返回 myTeamId / canPick）。
   * mode 仅在「还没有任何选点」时生效：后端会把它落库并重排顺位；
   * 一旦有队伍已选点，后端忽略 mode（防止换参数洗掉别人的顺序）。
   * :idOrSlug 与后端 pathID 一致，slug 也能取到同一块板子。
   */
  dropBoard: (idOrSlug: string, mode?: DropMode) =>
    request<DropBoard>(
      `/tournaments/${encodeURIComponent(idOrSlug)}/drop-board${
        mode ? `?mode=${encodeURIComponent(mode)}` : ""
      }`,
    ),

  /** 当前顺位队伍的队长提交点位；POI 不可重复，重复会返回 409。 */
  pickDropPOI: (idOrSlug: string, poi: string) =>
    request<DropBoard>(`/tournaments/${encodeURIComponent(idOrSlug)}/drop-board/pick`, {
      method: "POST",
      body: JSON.stringify({ poi }),
    }),

  /** 选手卡片。后端暂时没有这个接口时，调用方用公开数据兜底（见 features/player）。 */
  playerProfile: (userId: string) =>
    request<PlayerProfile>(`/players/${encodeURIComponent(userId)}`),

  /** 管理端重置跳点板：清空选点与顺位，可选换地图 / 换模式（staff 或主办人）。 */
  resetDropBoard: (
    idOrSlug: string,
    body: { map?: string; mode?: DropMode } = {},
  ) =>
    request<DropBoard>(
      `/admin/tournaments/${encodeURIComponent(idOrSlug)}/drop-board/reset`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  /** 组织者（主播/爱好者）自己办的赛事列表。 */
  organizerTournaments: () =>
    request<{ items: TournamentView[] }>("/organizer/tournaments"),

  /** 组织者编辑自己办的赛事（状态/参赛门槛等后台字段会被后端拒绝）。 */
  patchOrganizerTournament: (idOrSlug: string, body: Record<string, unknown>) =>
    request<TournamentView>(`/organizer/tournaments/${encodeURIComponent(idOrSlug)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  /** 组织者重置自己赛事的跳点板。 */
  resetOrganizerDropBoard: (
    idOrSlug: string,
    body: { map?: string; mode?: DropMode } = {},
  ) =>
    request<DropBoard>(
      `/organizer/tournaments/${encodeURIComponent(idOrSlug)}/drop-board/reset`,
      { method: "POST", body: JSON.stringify(body) },
    ),
};

export const qk = {
  tournaments: (status?: string) => ["tournaments", status ?? "all"] as const,
  tournament: (idOrSlug: string) => ["tournament", idOrSlug] as const,
  standings: (idOrSlug: string) => ["standings", idOrSlug] as const,
  matches: (idOrSlug: string) => ["matches", idOrSlug] as const,
  spectator: (idOrSlug: string) => ["spectator", idOrSlug] as const,
  myTeams: () => ["my-teams"] as const,
  myLft: () => ["my-lft"] as const,
  lft: (role?: string, tier?: string) => ["lft", role ?? "", tier ?? ""] as const,
  invites: () => ["invites"] as const,
  me: () => ["me"] as const,
  calendar: (from?: string, to?: string) => ["calendar", from ?? "", to ?? ""] as const,
  news: (tag?: string) => ["news", tag ?? "all"] as const,
  newsDetail: (slug: string) => ["news", "detail", slug] as const,
  points: (division: string, tab: string) => ["points", division, tab] as const,
  admin: (resource: string, params?: string) => ["admin", resource, params ?? ""] as const,
  hall: (type?: string) => ["hall", type ?? "all"] as const,
  hallDetail: (id: string) => ["hall", "detail", id] as const,
  feedback: () => ["feedback"] as const,
  adminAnalytics: (days: number) => ["admin", "analytics", String(days)] as const,
  notifications: () => ["notifications"] as const,
  adminAudit: (limit?: number) => ["admin", "audit", String(limit ?? 50)] as const,
  /** 跳点板：以赛事 id 为键，pick 成功后直接失效同一把键。 */
  dropBoard: (idOrSlug: string) => ["drop-board", idOrSlug] as const,
  /** 选手卡片。 */
  player: (userId: string) => ["player", userId] as const,
  /** 组织者自己的赛事列表。 */
  organizerTournaments: () => ["organizer-tournaments"] as const,
};
