import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export function Progress({ value, className }: { value: number; className?: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div className={cn("h-1.5 w-full overflow-hidden bg-white/10", className)}>
      <div
        className="h-full bg-gradient-to-r from-ember to-flare transition-[width] duration-500"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse bg-white/5", className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-ember",
        className,
      )}
    />
  );
}

export function Separator({ className }: ComponentProps<"div">) {
  return <div className={cn("h-px w-full bg-line/70", className)} />;
}
