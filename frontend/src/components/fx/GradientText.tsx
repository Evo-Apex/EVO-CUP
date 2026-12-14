import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface GradientTextProps {
  children: ReactNode;
  className?: string;
  /** 渐变停靠色，默认 红 → 橙 → 金。 */
  colors?: string[];
}

const DEFAULT_COLORS = ["var(--accent)", "var(--accent-soft)"];

export function GradientText({ children, className, colors = DEFAULT_COLORS }: GradientTextProps) {
  const stops = colors.length >= 2 ? colors : DEFAULT_COLORS;
  const ramp = [...stops, stops[0]].join(", ");

  return (
    <span
      className={cn("fx-gradient-text inline-block", className)}
      style={{ backgroundImage: `linear-gradient(100deg, ${ramp})` }}
    >
      {children}
    </span>
  );
}

export default GradientText;
