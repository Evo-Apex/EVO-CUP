import { create } from "zustand";

export type Skin = "apex" | "ember" | "evo";
export type ThemeMode = "dark" | "light";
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
  { value: "apex", label: "霓虹突击", hint: "暗黑机甲 · 红橙 HUD" },
  { value: "ember", label: "余烬缎带", hint: "暖黑舞台 · 鎏金紫红" },
  { value: "evo", label: "EVO 三平面", hint: "黑白蓝 · 0 圆角斜切" },
];

interface PreferencesState {
  skin: Skin;
  mode: ThemeMode;
  language: Language;
  setSkin: (skin: Skin) => void;
  setMode: (mode: ThemeMode) => void;
  toggleMode: () => void;
  setLanguage: (language: Language) => void;
}

function readStored(): { skin: Skin; mode: ThemeMode; language: Language } {
  const fallback = { skin: "apex" as Skin, mode: "dark" as ThemeMode, language: "zh-CN" as Language };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<{ skin: Skin; mode: ThemeMode; language: Language }>;
    return {
      skin: parsed.skin && SKINS.some((s) => s.value === parsed.skin) ? parsed.skin : fallback.skin,
      mode: parsed.mode === "light" ? "light" : "dark",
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
  root.dataset.skin = skin;
  root.dataset.mode = mode;
  root.lang = language;
  root.style.colorScheme = mode;
}

applyPreferences(initial.skin, initial.mode, initial.language);

export const usePreferencesStore = create<PreferencesState>((set, get) => {
  const persist = () => {
    const { skin, mode, language } = get();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ skin, mode, language }));
    applyPreferences(skin, mode, language);
  };

  return {
    ...initial,
    setSkin: (skin) => {
      set({ skin });
      persist();
    },
    setMode: (mode) => {
      set({ mode });
      persist();
    },
    toggleMode: () => {
      set({ mode: get().mode === "dark" ? "light" : "dark" });
      persist();
    },
    setLanguage: (language) => {
      set({ language });
      persist();
    },
  };
});
