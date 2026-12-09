import { useEffect, useRef, useState } from "react";
import { Check, Languages, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import {
  LANGUAGES,
  SKINS,
  usePreferencesStore,
  type Skin,
} from "@/store/preferences";

const SKIN_PREVIEW: Record<Skin, string[]> = {
  apex: ["#ff2e43", "#ff7a18", "#06070a"],
  ember: ["#ffc56b", "#e0348f", "#0c0807"],
  evo: ["#0f47c4", "#6b98f2", "#ffffff"],
};

export function PreferencesMenu({ align = "right" }: { align?: "left" | "right" }) {
  const { t } = useTranslation();
  const skin = usePreferencesStore((s) => s.skin);
  const mode = usePreferencesStore((s) => s.mode);
  const language = usePreferencesStore((s) => s.language);
  const setSkin = usePreferencesStore((s) => s.setSkin);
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
        className="flex h-9 items-center gap-2 border border-line/80 bg-panel/60 px-2.5 text-muted transition-colors hover:border-ember/50 hover:text-ink"
      >
        <Palette className="h-4 w-4" />
        <span className="font-mono text-[10px] uppercase tracking-[0.16em]">{currentLang?.short ?? "中"}</span>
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
            "absolute top-11 z-50 w-[22rem] border border-line bg-panel p-4 shadow-2xl",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          <div className="flex items-center justify-between border-b border-line/70 pb-2">
            <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
              {t("theme.title")}
            </span>
            <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted">UI / I18N</span>
          </div>

          <div className="mt-3">
            <div className="mb-2 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
              <Languages className="h-3 w-3" /> {t("theme.language")}
            </div>
            <div className="grid grid-cols-4 gap-1">
              {LANGUAGES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setLanguage(item.value)}
                  className={cn(
                    "border px-1 py-1.5 text-[11px] transition-colors",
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
            <div className="mb-2 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
              <Palette className="h-3 w-3" /> {t("theme.skin")}
            </div>
            <div className="space-y-1.5">
              {SKINS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setSkin(item.value)}
                  className={cn(
                    "flex w-full items-center gap-3 border px-2 py-2 text-left transition-colors",
                    skin === item.value
                      ? "border-ember/60 bg-ember/[0.06]"
                      : "border-line/70 hover:border-line",
                  )}
                >
                  <span className="flex gap-0.5">
                    {SKIN_PREVIEW[item.value].map((color) => (
                      <span key={color} className="h-7 w-2.5" style={{ background: color }} />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-sm font-semibold text-ink">{item.label}</span>
                    <span className="block truncate text-[10px] text-muted">{item.hint}</span>
                  </span>
                  {skin === item.value ? <Check className="h-4 w-4 text-ember" /> : null}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between border-t border-line/70 pt-3">
            <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted">{t("theme.mode")}</span>
            <div className="flex border border-line/70">
              <button
                type="button"
                onClick={() => setMode("system")}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 text-[11px]",
                  mode === "system" ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:text-ink",
                )}
              >
                <Monitor className="h-3 w-3" /> {t("theme.system", "跟随系统")}
              </button>
              <button
                type="button"
                onClick={() => setMode("dark")}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 text-[11px]",
                  mode === "dark" ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:text-ink",
                )}
              >
                <Moon className="h-3 w-3" /> {t("theme.dark")}
              </button>
              <button
                type="button"
                onClick={() => setMode("light")}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1.5 text-[11px]",
                  mode === "light" ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:text-ink",
                )}
              >
                <Sun className="h-3 w-3" /> {t("theme.light")}
              </button>
            </div>
          </div>
          <label className="mt-3 flex items-center justify-between border-t border-line/70 pt-3 text-[11px] text-muted">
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
