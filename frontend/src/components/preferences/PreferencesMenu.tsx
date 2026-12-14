import { useEffect, useRef, useState } from "react";
import { Languages, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { LANGUAGES, usePreferencesStore } from "@/store/preferences";


export function PreferencesMenu({ align = "right" }: { align?: "left" | "right" }) {
  const { t } = useTranslation();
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
