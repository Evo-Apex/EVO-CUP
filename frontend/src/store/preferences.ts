import { create } from "zustand";

export type ThemeMode = "system" | "dark" | "light";
export type ResolvedMode = "dark" | "light";
export type Language = "zh-CN" | "en-US" | "ja-JP" | "ko-KR" | "es-ES" | "pt-BR" | "fr-FR" | "de-DE";

const STORAGE_KEY = "apexnexus.preferences";

export const LANGUAGES: { value: Language; label: string; short: string }[] = [
  { value: "zh-CN", label: "简体中文", short: "中" },
  { value: "en-US", label: "English", short: "EN" },
  { value: "ja-JP", label: "日本語", short: "日" },
  { value: "ko-KR", label: "한국어", short: "한" },
  { value: "es-ES", label: "Español", short: "ES" },
  { value: "pt-BR", label: "Português", short: "PT" },
  { value: "fr-FR", label: "Français", short: "FR" },
  { value: "de-DE", label: "Deutsch", short: "DE" },
];

function prefersLight(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: light)").matches;
}

export function resolveMode(mode: ThemeMode): ResolvedMode {
  if (mode === "system") return prefersLight() ? "light" : "dark";
  return mode;
}

interface PreferencesState {
  mode: ThemeMode;
  resolvedMode: ResolvedMode;
  language: Language;
  setMode: (mode: ThemeMode) => void;
  setLanguage: (language: Language) => void;
}

interface StoredPreferences {
  mode: ThemeMode;
  language: Language;
}

function readStored(): StoredPreferences {
  const fallback: StoredPreferences = { mode: "system", language: "zh-CN" };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<{ mode: ThemeMode; language: Language }>;
    return {
      mode: parsed.mode === "light" || parsed.mode === "dark" || parsed.mode === "system" ? parsed.mode : fallback.mode,
      language: LANGUAGES.some((l) => l.value === parsed.language) ? (parsed.language as Language) : fallback.language,
    };
  } catch {
    return fallback;
  }
}

const initial = readStored();

/**
 * 把偏好落到 <html> 上。皮肤恒为 evo —— data-skin="evo" 是唯一的皮肤
 * （index.css 的 token 区只有一套变量），明暗双模式由 data-mode 承担。
 */
export function applyPreferences(mode: ThemeMode, language: Language) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const resolved = resolveMode(mode);
  root.dataset.skin = "evo";
  root.dataset.mode = resolved;
  root.dataset.modePreference = mode;
  root.lang = language;
  root.style.colorScheme = resolved;
}

applyPreferences(initial.mode, initial.language);

export const usePreferencesStore = create<PreferencesState>((set, get) => {
  const persist = () => {
    const { mode, language } = get();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode, language }));
    applyPreferences(mode, language);
    set({ resolvedMode: resolveMode(mode) });
  };

  return {
    ...initial,
    resolvedMode: resolveMode(initial.mode),
    setMode: (mode) => {
      set({ mode });
      persist();
    },
    setLanguage: (language) => {
      set({ language });
      persist();
    },
  };
});

if (typeof window !== "undefined" && window.matchMedia) {
  const media = window.matchMedia("(prefers-color-scheme: light)");
  const onChange = () => {
    // 后台钉死暗色（见 AdminApp useAdminDarkMode）：人在 /admin 时系统切浅色
    // 不跟——否则运营到一半系统翻白，后台会闪一帧。
    if (window.location.pathname.startsWith("/admin")) return;
    const { mode, language } = usePreferencesStore.getState();
    if (mode === "system") {
      applyPreferences(mode, language);
      usePreferencesStore.setState({ resolvedMode: resolveMode(mode) });
    }
  };
  media.addEventListener("change", onChange);
}