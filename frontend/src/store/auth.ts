import { create } from "zustand";

import { setAuthToken } from "@/lib/api";
import type { User } from "@/lib/types";

const STORAGE_KEY = "apexnexus.auth";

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
    setAuthToken(token);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token, user }));
    set({ token, user });
  },
  setUser: (user) => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: get().token, user }));
    set({ user });
  },
  logout: () => {
    setAuthToken(null);
    window.localStorage.removeItem(STORAGE_KEY);
    set({ token: null, user: null });
  },
}));

export function isAdmin(user: User | null | undefined): boolean {
  return user?.role === "admin" || user?.role === "maintainer";
}
