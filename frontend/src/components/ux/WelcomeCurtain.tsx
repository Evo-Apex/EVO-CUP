import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";

import { cn } from "@/lib/utils";
import { useBrand } from "@/lib/brand";

/** 本次会话已播放过 → 标记写进 sessionStorage。 */
const SESSION_KEY = "apexnexus.curtain.shown";
/** 用户级开关：localStorage["apexnexus.curtain"] = "false" 永久关闭。 */
const DISABLE_KEY = "apexnexus.curtain";

/** 字母入场结束后整体淡出的时间点（0.8s）。 */
const HOLD_MS = 800;
/** 整体淡出时长。 */
const FADE_SECONDS = 0.42;
/** 字母之间的入场间隔。 */
const LETTER_STAGGER = 0.05;

/**
 * 开场幕布按入口皮肤展示对应站点。
 */
const BRAND = {
  /** 逐字入场的品牌词；空格字母会被渲染成不换行空格，否则 inline-block 会把空格吃掉。 */
  word: "ApexNexus",
  /** 从第几个字符开始用强调色：「CUP」单独用强调色，与页头 / 页脚字标同一套读法。 */
  accentFrom: 4,
  /** 品牌展示名：左上角固件行与加载行都读它。 */
  label: "ApexNexus",
  /** 加载行文案。 */
  bootLine: "initializing ApexNexus",
  /** 品牌图标：三平面图标。 */
  mark: "/assets/evo/evo.svg",
};

const FALSEY = new Set(["false", "0", "off", "no"]);

function readFlag(read: () => string | null): string | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** 只有「本次会话没播过 + 没被用户关掉 + 没开减弱动效」才播。 */
function shouldPlayCurtain(): boolean {
  if (typeof window === "undefined") return false;

  const disabled = readFlag(() => window.localStorage.getItem(DISABLE_KEY));
  if (disabled && FALSEY.has(disabled.trim().toLowerCase())) return false;

  const played = readFlag(() => window.sessionStorage.getItem(SESSION_KEY));
  if (played) return false;

  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;

  return true;
}

function markPlayed() {
  try {
    window.sessionStorage.setItem(SESSION_KEY, String(Date.now()));
  } catch {
    /* 隐私模式下 sessionStorage 可能抛错，忽略即可 */
  }
}

/**
 * 全屏开场幕布：品牌词逐字 blur(6px) + translateY 入场，0.8s 后整层淡出。
 * 品牌词见上面的 BRAND。
 * 层级压在一切之上（z-[100]），只播一次，Esc / 点击 SKIP 可提前跳过。
 */
export function WelcomeCurtain() {
  const [visible, setVisible] = useState<boolean>(() => shouldPlayCurtain());
  const profile = useBrand();
  const brand = profile.id === "evo-cup"
    ? { ...BRAND, word: profile.name, label: profile.name, bootLine: "initializing " + profile.name, mark: profile.logo }
    : BRAND;
  // 空格渲染成不换行空格：inline-block 会把普通空格折叠掉，"ApexNexus" 会变成 "EVOCUP"
  const letters = brand.word.split("").map((letter) => (letter === " " ? "\u00A0" : letter));

  // 入场节奏：0.8s 后整体淡出。
  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => setVisible(false), HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [visible]);

  // Esc 跳过。
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setVisible(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible]);

  // 播的时候锁住滚动，避免幕布下面页面跟着滑。
  useEffect(() => {
    if (!visible) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [visible]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence onExitComplete={markPlayed}>
      {visible ? (
        <motion.div
          key="welcome-curtain"
          // hero-dark：无论当前是亮色还是暗色，幕布始终是深色 token
          className="hero-dark fixed inset-0 z-[100] isolate flex flex-col items-center justify-center overflow-hidden bg-void text-ink"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: FADE_SECONDS, ease: "easeOut" }}
        >
          {/* 背景：主题色雾光 + HUD 网格 + 扫描线；EVO 下整层退场（skin-bg-media，v33 · F），
              品牌 mark 与字母幕保留 —— logo 是内容媒体。 */}
          <div aria-hidden className="skin-bg-media pointer-events-none absolute inset-0">
            <div
              className="absolute inset-0"
              style={{
                background:
                  "radial-gradient(52rem 34rem at 50% 44%, var(--glow-1), transparent 64%), radial-gradient(38rem 26rem at 78% 12%, var(--glow-2), transparent 58%), radial-gradient(34rem 24rem at 10% 92%, var(--glow-3), transparent 62%)",
              }}
            />
            <div className="hud-grid absolute inset-0 opacity-25" />
            <div className="scanline absolute inset-0 opacity-60" />
            <div className="absolute inset-x-0 top-1/2 h-px bg-gradient-to-r from-transparent via-ember/50 to-transparent" />
          </div>

          {/* 四角读数 */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between px-5 py-4 font-mono text-[11px] uppercase tracking-[0.32em] text-muted/70 sm:px-8"
          >
            <span>{brand.label} // BOOT SEQUENCE</span>
            <span className="hidden sm:inline">20 TEAMS · 60 SEATS</span>
          </div>

          <div className="relative flex flex-col items-center gap-5 px-6">
            <motion.img
              src={brand.mark}
              alt=""
              aria-hidden
              className="h-9 w-9 sm:h-11 sm:w-11"
              initial={{ opacity: 0, scale: 0.86, filter: "blur(8px)" }}
              animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
              transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            />

            <div
              aria-hidden
              className="flex items-end justify-center font-display text-[12.5vw] font-bold uppercase leading-[0.9] tracking-[0.04em] sm:text-[9vw] lg:text-[6.4vw]"
            >
              {letters.map((letter, index) => (
                <motion.span
                  key={`${brand.label}-${letter}-${index}`}
                  className={cn(
                    "inline-block will-change-transform",
                    index >= brand.accentFrom ? "text-ember" : "text-ink",
                  )}
                  initial={{ opacity: 0, y: 26, filter: "blur(6px)" }}
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                  transition={{
                    duration: 0.42,
                    delay: index * LETTER_STAGGER,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                >
                  {letter}
                </motion.span>
              ))}
            </div>

            <motion.div
              className="w-52 sm:w-72"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.24, ease: "easeOut" }}
            >
              <div className="h-px w-full overflow-hidden bg-line/60">
                <motion.div
                  className="h-full w-full origin-left bg-gradient-to-r from-ember via-ember-soft to-flare"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: HOLD_MS / 1000, ease: "linear" }}
                />
              </div>
              <div className="mt-2 flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.28em] text-muted">
                <span>{brand.bootLine}</span>
                <span className="text-ember">ready</span>
              </div>
            </motion.div>
          </div>

          <button
            type="button"
            onClick={() => setVisible(false)}
            className="absolute bottom-5 right-5 z-10 inline-flex items-center gap-1.5 border border-line/70 bg-panel/60 px-2.5 py-1.5 font-mono text-[13px] uppercase tracking-[0.22em] text-muted transition-colors hover:border-ember/50 hover:text-ink sm:bottom-7 sm:right-8"
          >
            跳过
            <span className="text-line">/</span>
            SKIP
            <kbd className="border border-line/70 px-1 text-[11px] leading-4">esc</kbd>
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

export default WelcomeCurtain;
