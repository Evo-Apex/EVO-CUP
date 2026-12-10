let authToken: string | null = null;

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
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }

  const response = await fetch(`/api${path}`, { ...init, headers });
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
};

export const qk = {
  tournaments: (status?: string) => ["tournaments", status ?? "all"] as const,
  tournament: (idOrSlug: string) => ["tournament", idOrSlug] as const,
  standings: (idOrSlug: string) => ["standings", idOrSlug] as const,
  matches: (idOrSlug: string) => ["matches", idOrSlug] as const,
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
  dropBoard: (tournamentId: string) => ["drop-board", tournamentId] as const,
  feedback: () => ["feedback"] as const,
  adminAnalytics: (days: number) => ["admin", "analytics", String(days)] as const,
  notifications: () => ["notifications"] as const,
  adminAudit: (limit?: number) => ["admin", "audit", String(limit ?? 50)] as const,
};
