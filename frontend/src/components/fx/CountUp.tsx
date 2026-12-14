import { useEffect, useState } from "react";
import { useReducedMotion } from "motion/react";

import { cn } from "@/lib/utils";

export interface CountUpProps {
  to: number;
  from?: number;
  /** 动画时长（毫秒），默认 1500。 */
  duration?: number;
  suffix?: string;
  className?: string;
}

function decimalsOf(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const text = String(value);
  const dot = text.indexOf(".");
  if (dot === -1) return 0;
  return Math.min(2, text.length - dot - 1);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * 数字滚动：挂载后立即从 from 递增到 to（rAF 驱动）。
 * 首屏之外的数据面板也能在加载完成后显示正确值，不依赖滚动触发。
 */
export function CountUp({
  to,
  from = 0,
  duration = 1500,
  suffix,
  className,
}: CountUpProps) {
  const reduceMotion = useReducedMotion();
  const [value, setValue] = useState(reduceMotion ? to : from);
  const decimals = decimalsOf(to);

  useEffect(() => {
    if (reduceMotion) {
      setValue(to);
      return;
    }

    let raf = 0;
    let startedAt = 0;
    const total = Math.max(1, duration);

    const tick = (now: number) => {
      if (!startedAt) startedAt = now;
      const progress = Math.min(1, (now - startedAt) / total);
      setValue(from + (to - from) * easeOutCubic(progress));
      if (progress < 1) {
        raf = window.requestAnimationFrame(tick);
      } else {
        setValue(to);
      }
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [reduceMotion, from, to, duration]);

  const text = decimals > 0 ? value.toFixed(decimals) : Math.round(value).toLocaleString("en-US");

  return (
    <span className={cn("tabular-nums", className)}>
      {text}
      {suffix ? (
        <span className="ml-1 font-mono text-[0.42em] font-medium tracking-[0.18em] text-muted">
          {suffix}
        </span>
      ) : null}
    </span>
  );
}

export default CountUp;