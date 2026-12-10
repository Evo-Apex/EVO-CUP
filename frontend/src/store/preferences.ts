import { create } from "zustand";

export type Skin = "apex" | "ember" | "evo";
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

export const SKINS: { value: Skin; label: string; hint: string }[] = [
  { value: "apex", label: "ALGS 全球系列", hint: "红橙黑撞色 · 转播 HUD" },
  { value: "ember", label: "余烬缎带", hint: "暖黑舞台 · 鎏金紫红" },
  { value: "evo", label: "EVO 三平面", hint: "黑白蓝 · 0 圆角斜切" },
];

function prefersLight(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: light)").matches;
}

export function resolveMode(mode: ThemeMode): ResolvedMode {
  if (mode === "system") return prefersLight() ? "light" : "dark";
  return mode;
}

interface PreferencesState {
  skin: Skin;
  mode: ThemeMode;
  resolvedMode: ResolvedMode;
  language: Language;
  setSkin: (skin: Skin) => void;
  setMode: (mode: ThemeMode) => void;
  setLanguage: (language: Language) => void;
}

function readStored(): { skin: Skin; mode: ThemeMode; language: Language } {
  const fallback = { skin: "apex" as Skin, mode: "system" as ThemeMode, language: "zh-CN" as Language };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<{ skin: Skin; mode: ThemeMode; language: Language }>;
    return {
      skin: parsed.skin && SKINS.some((s) => s.value === parsed.skin) ? parsed.skin : fallback.skin,
      mode: parsed.mode === "light" || parsed.mode === "dark" || parsed.mode === "system" ? parsed.mode : fallback.mode,
      language: LANGUAGES.some((l) => l.value === parsed.language) ? (parsed.language as Language) : fallback.language,
    };
  } catch {
    return fallback;
  }
}

const initial = readStored();

export function applyPreferences(skin: Skin, mode: ThemeMode, language: Language) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const resolved = resolveMode(mode);
  root.dataset.skin = skin;
  root.dataset.mode = resolved;
  root.dataset.modePreference = mode;
  root.lang = language;
  root.style.colorScheme = resolved;
}

applyPreferences(initial.skin, initial.mode, initial.language);

export const usePreferencesStore = create<PreferencesState>((set, get) => {
  const persist = () => {
    const { skin, mode, language } = get();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ skin, mode, language }));
    applyPreferences(skin, mode, language);
    set({ resolvedMode: resolveMode(mode) });
  };

  return {
    ...initial,
    resolvedMode: resolveMode(initial.mode),
    setSkin: (skin) => {
      set({ skin });
      persist();
    },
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
    const { skin, mode, language } = usePreferencesStore.getState();
    if (mode === "system") {
      applyPreferences(skin, mode, language);
      usePreferencesStore.setState({ resolvedMode: resolveMode(mode) });
    }
  };
  media.addEventListener("change", onChange);
}
