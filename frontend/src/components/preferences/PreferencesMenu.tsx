import { useEffect, useRef, useState } from "react";
import { Check, Languages, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { LANGUAGES, SKINS, markSkinPicked, usePreferencesStore, type Skin } from "@/store/preferences";

/** 皮肤预览色板的明暗两态字段（与 index.css 色板一一对应）。 */
interface PreviewPalette {
  bg: string;
  panel: string;
  panel2: string;
  fg: string;
  muted: string;
  accent: string;
  onAccent: string;
}

/**
 * 三皮肤 × 明暗 = 六套主题。这里保存的是与 index.css 一一对应的真实色板，
 * 皮肤卡直接按真实层级渲染（bg 作底、panel / panel2 / muted / fg / accent 作色块）。
 */
const SKIN_PREVIEW: Record<Skin, { dark: PreviewPalette; light: PreviewPalette }> = {
  apex: {
    dark: {
      bg: "#0b0c0e",
      panel: "#14161a",
      panel2: "#1d2026",
      fg: "#f4f5f7",
      muted: "#9ca3af",
      accent: "#da292a",
      onAccent: "#ffffff",
    },
    light: {
      bg: "#f2e6d8",
      panel: "#fbf1e5",
      panel2: "#ead8c6",
      fg: "#111318",
      muted: "#4b5563",
      accent: "#da292a",
      onAccent: "#ffffff",
    },
  },
  ember: {
    dark: {
      bg: "#17110f",
      panel: "#211815",
      panel2: "#2b1f1a",
      fg: "#f5e8d8",
      muted: "#b7a293",
      accent: "#ff8a3d",
      onAccent: "#1b100a",
    },
    light: {
      bg: "#f6ecdd",
      panel: "#fff8ee",
      panel2: "#ede0ce",
      fg: "#2a1a14",
      muted: "#6c574b",
      accent: "#c25a1e",
      onAccent: "#0b0603",
    },
  },
  evo: {
    dark: {
      bg: "#0f141b",
      panel: "#161d26",
      panel2: "#1e2733",
      fg: "#e8eef6",
      muted: "#94a3b6",
      accent: "#2f7bff",
      onAccent: "#08111c",
    },
    light: {
      bg: "#e9edf2",
      panel: "#f8fafc",
      panel2: "#dde4ec",
      fg: "#111820",
      muted: "#566274",
      accent: "#1d5fd1",
      onAccent: "#f8fbff",
    },
  },
};


export function PreferencesMenu({ align = "right" }: { align?: "left" | "right" }) {
  const { t } = useTranslation();
  const skin = usePreferencesStore((s) => s.skin);
  const setSkin = usePreferencesStore((s) => s.setSkin);
  const mode = usePreferencesStore((s) => s.mode);
  const resolvedMode = usePreferencesStore((s) => s.resolvedMode);
  const language = usePreferencesStore((s) => s.language);
  const setMode = usePreferencesStore((s) => s.setMode);
  const setLanguage = usePreferencesStore((s) => s.setLanguage);
  const [open, setOpen] = useState(false);
  const [curtain, setCurtain] = useState(() => (typeof window === "undefined" ? true : window.localStorage.getItem("apexnexus.curtain") !== "false"));
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const currentLang = LANGUAGES.find((item) => item.value === language);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={t("theme.title")}
        aria-expanded={open}
        className="flex h-9 items-center gap-2 border border-line-strong bg-panel/70 px-2.5 text-muted transition-colors hover:border-ember/50 hover:text-ink"
      >
        <Palette className="h-4 w-4" />
        <span className="font-mono text-[12px] uppercase tracking-[0.16em]">{currentLang?.short ?? "中"}</span>
        {mode === "system" ? (
          <Monitor className="h-3.5 w-3.5" />
        ) : mode === "dark" ? (
          <Moon className="h-3.5 w-3.5" />
        ) : (
          <Sun className="h-3.5 w-3.5" />
        )}
      </button>

      {open ? (
        <div
          className={cn(
            "surface-float absolute z-50 max-h-[calc(100dvh-5rem)] w-[min(23rem,calc(100vw-1rem))] overflow-y-auto border border-line-strong p-4",
            align === "right" ? "right-0 top-11" : "bottom-11 left-0 top-auto",
          )}
        >
          <div className="flex items-center justify-between border-b border-line pb-2">
            <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
              {t("theme.title")}
            </span>
            <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
              {resolvedMode}
            </span>
          </div>

          <div className="mt-3">
            <div className="mb-2 flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
              <Languages className="h-3 w-3" /> {t("theme.language")}
            </div>
            <div className="grid grid-cols-4 gap-1">
              {LANGUAGES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setLanguage(item.value)}
                  className={cn(
                    "border px-1 py-1.5 text-[13px] transition-colors",
                    language === item.value
                      ? "border-ember bg-ember/10 text-ember"
                      : "border-line/70 text-muted hover:border-line hover:text-ink",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
              <span className="flex items-center gap-1.5">
                <Palette className="h-3 w-3" /> {t("theme.skin")}
              </span>
              <span className="text-[11px] tracking-[0.18em]">3 × 2 = 6 THEMES</span>
            </div>
            <div className="space-y-2">
              {SKINS.map((item) => {
                const selected = skin === item.value;
                const palettes = SKIN_PREVIEW[item.value];
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      setSkin(item.value);
                      markSkinPicked();
                    }}
                    aria-pressed={selected}
                    className={cn(
                      "flex w-full flex-col gap-2 border px-2.5 py-2.5 text-left transition-colors",
                      selected
                        ? "border-ember/60 bg-ember/[0.06]"
                        : "border-line/70 bg-panel/40 hover:border-line-strong hover:bg-panel-2/50",
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-display text-sm font-semibold text-ink">{item.label}</span>
                          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                            {item.value}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-[12px] text-muted">{item.hint}</span>
                      </span>
                      <span
                        className={cn(
                          "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border",
                          selected
                            ? "border-ember bg-ember text-[color:var(--on-accent)]"
                            : "border-line/70 text-transparent",
                        )}
                        aria-hidden="true"
                      >
                        <Check className="h-3 w-3" />
                      </span>
                    </span>

                    <span className="grid grid-cols-2 gap-1.5">
                      {(["dark", "light"] as const).map((themeMode) => {
                        const palette = palettes[themeMode];
                        return (
                          <span
                            key={themeMode}
                            className="block border p-1.5"
                            style={{ backgroundColor: palette.bg, borderColor: palette.panel2 }}
                          >
                            <span
                              className="flex items-center justify-between gap-1 font-mono text-[11px] uppercase tracking-[0.12em]"
                              style={{ color: palette.muted }}
                            >
                              <span>{themeMode === "dark" ? t("theme.dark") : t("theme.light")}</span>
                              <span style={{ color: palette.fg }}>{palette.accent.toUpperCase()}</span>
                            </span>
                            <span className="mt-1.5 flex h-3 items-stretch gap-px" aria-hidden="true">
                              <span
                                className="flex-1"
                                style={{ backgroundColor: palette.panel }}
                                title={`panel ${palette.panel}`}
                              />
                              <span
                                className="w-3"
                                style={{ backgroundColor: palette.panel2 }}
                                title={`panel2 ${palette.panel2}`}
                              />
                              <span
                                className="w-3"
                                style={{ backgroundColor: palette.muted }}
                                title={`muted ${palette.muted}`}
                              />
                              <span
                                className="w-3"
                                style={{ backgroundColor: palette.fg }}
                                title={`fg ${palette.fg}`}
                              />
                              <span
                                className="w-4"
                                style={{ backgroundColor: palette.accent }}
                                title={`accent ${palette.accent} / on ${palette.onAccent}`}
                              />
                            </span>
                          </span>
                        );
                      })}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between border-t border-line/70 pt-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">{t("theme.mode")}</span>
            <div className="flex border border-line-strong">
              <button
                type="button"
                onClick={() => setMode("system")}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 text-[13px]",
                  mode === "system" ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:text-ink",
                )}
              >
                <Monitor className="h-3 w-3" /> {t("theme.system", "跟随系统")}
              </button>
              <button
                type="button"
                onClick={() => setMode("dark")}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 text-[13px]",
                  mode === "dark" ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:text-ink",
                )}
              >
                <Moon className="h-3 w-3" /> {t("theme.dark")}
              </button>
              <button
                type="button"
                onClick={() => setMode("light")}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 text-[13px]",
                  mode === "light" ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:text-ink",
                )}
              >
                <Sun className="h-3 w-3" /> {t("theme.light")}
              </button>
            </div>
          </div>
          <label className="mt-3 flex items-center justify-between border-t border-line/70 pt-3 text-[12px] text-muted">
            <span>{t("theme.curtain", "开场幕布")}</span>
            <input
              type="checkbox"
              checked={curtain}
              onChange={(event) => {
                setCurtain(event.target.checked);
                window.localStorage.setItem("apexnexus.curtain", String(event.target.checked));
              }}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}
