import { create } from "zustand";

import { setAuthToken } from "@/lib/api";
import type { User } from "@/lib/types";

const STORAGE_KEY = "apexnexus.auth";

/**
 * 换号广播（v33 · C3）。
 *
 * setAuth 检测到 user.id 变化（登录 / 切号 / 登出）时派发；
 * 监听方各清各的身份态：AuthBootstrap 取消在途请求 + 清身份缓存，
 * useUnread 清零红点计数，聊天 SSE 重订阅。
 * detail 是新账号 id（登出为 null），纯通知不带数据。
 */
export const AUTH_CHANGED_EVENT = "apexnexus:auth-changed";

function emitAuthChanged(userId: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<string | null>(AUTH_CHANGED_EVENT, { detail: userId }));
}

interface AuthState {
  token: string | null;
  user: User | null;
  setAuth: (token: string, user: User) => void;
  setUser: (user: User) => void;
  logout: () => void;
}

function readStored(): { token: string | null; user: User | null } {
  if (typeof window === "undefined") return { token: null, user: null };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { token: null, user: null };
    const parsed = JSON.parse(raw) as { token?: string; user?: User };
    return { token: parsed.token ?? null, user: parsed.user ?? null };
  } catch {
    return { token: null, user: null };
  }
}

const initial = readStored();
setAuthToken(initial.token);

export const useAuthStore = create<AuthState>((set, get) => ({
  token: initial.token,
  user: initial.user,
  setAuth: (token, user) => {
    // 换号判定用 id 而不是引用：登录接口每次回新 user 对象，
    // 同一个人重新登录不该触发身份缓存清洗。
    const prevId = get().user?.id ?? null;
    setAuthToken(token);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token, user }));
    set({ token, user });
    if (prevId !== user.id) emitAuthChanged(user.id);
  },
  setUser: (user) => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: get().token, user }));
    set({ user });
  },
  logout: () => {
    setAuthToken(null);
    window.localStorage.removeItem(STORAGE_KEY);
    set({ token: null, user: null });
    emitAuthChanged(null);
  },
}));

// 跨标签页同步（v33 · C3）：A 标签页挂着测试账号、B 标签页切回自己时，
// A 的内存 store 原本永远停在旧账号（readStored 只在模块加载时跑一次），
// 且 A 上任何 setUser 会把旧 user 写回 localStorage 盖掉 B 的写入。
// storage 事件让 A 跟着走——只同步内存、不回写 localStorage：
// 这次写入本来就是另一个标签页干的，回写等于把旧值又盖回去。
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const stored = readStored();
    const prev = useAuthStore.getState();
    if (stored.token === prev.token && (stored.user?.id ?? null) === (prev.user?.id ?? null)) {
      return;
    }
    setAuthToken(stored.token);
    useAuthStore.setState({ token: stored.token, user: stored.user });
    emitAuthChanged(stored.user?.id ?? null);
  });
}

export function isAdmin(user: User | null | undefined): boolean {
  return user?.role === "admin" || user?.role === "maintainer";
}
