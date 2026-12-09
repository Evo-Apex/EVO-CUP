import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

export interface AuroraProps {
  /** 外层定位与尺寸覆盖，默认 fixed inset-0。 */
  className?: string;
  /** 整体亮度，0 关到 1 全亮，默认 1。 */
  intensity?: number;
}

/**
 * 纯 CSS 多层径向渐变光斑：红 / 橙 / 青三色各自缓慢漂移。
 * 不用 canvas，也不做 filter blur（用渐变软边），几乎零主线程开销。
 * 亮度写成继承的 CSS 变量，调用方仍可用 opacity-* 工具类二次调暗。
 */
export function Aurora({ className, intensity = 1 }: AuroraProps) {
  const alpha = Number.isFinite(intensity) ? Math.max(0, Math.min(1.2, intensity)) : 1;

  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none fixed inset-0 overflow-hidden", className)}
      style={{ "--fx-aurora-intensity": alpha } as CSSProperties}
    >
      <span className="fx-aurora-blob fx-aurora-a" />
      <span className="fx-aurora-blob fx-aurora-b" />
      <span className="fx-aurora-blob fx-aurora-c" />
    </div>
  );
}

export default Aurora;
