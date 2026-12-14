import { useRef, type CSSProperties, type MouseEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface SpotlightCardProps {
  children: ReactNode;
  className?: string;
  /** 跟随鼠标的高光颜色，默认红色系。 */
  spotlightColor?: string;
}

/**
 * 鼠标跟随高光卡片：把指针位置写进 --x / --y，由径向渐变层消费。
 * 高光层 pointer-events-none，不挡内部链接与按钮。
 */
export function SpotlightCard({
  children,
  className,
  spotlightColor = "rgba(255,46,67,0.18)",
}: SpotlightCardProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  const handleMove = (event: MouseEvent<HTMLDivElement>) => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    node.style.setProperty("--x", `${Math.round(event.clientX - rect.left)}px`);
    node.style.setProperty("--y", `${Math.round(event.clientY - rect.top)}px`);
  };

  return (
    <div
      ref={ref}
      onMouseMove={handleMove}
      className={cn(
        "group relative overflow-hidden border border-line bg-panel/60 transition-colors duration-300 hover:border-ember/40",
        className,
      )}
      style={{ "--spot-color": spotlightColor } as CSSProperties}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{
          background:
            "radial-gradient(340px circle at var(--x, 50%) var(--y, 0%), var(--spot-color), transparent 72%)",
        }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60 [background-image:linear-gradient(135deg,rgba(255,255,255,0.04),transparent_45%)]"
      />
      <div className="relative h-full">{children}</div>
    </div>
  );
}

export default SpotlightCard;
