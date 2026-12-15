import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 whitespace-nowrap border px-2 py-0.5 font-mono text-[12px] uppercase tracking-[0.14em] leading-5",
  {
    variants: {
      tone: {
        default: "border-line bg-white/[0.04] text-muted",
        ember: "border-ember/40 bg-ember/10 text-ember",
        flare: "border-flare/40 bg-flare/10 text-flare",
        ion: "border-ion/40 bg-ion/10 text-ion",
        success: "border-success/40 bg-success/10 text-success",
        warning: "border-warning/40 bg-warning/10 text-warning",
        muted: "border-line bg-void/40 text-muted",
        // 红框：要玩家注意的问题（如战队还没通过审核），和按钮的 danger 同一套红
        danger: "border-red-500/40 bg-red-500/10 text-red-400 [[data-mode=light]_&]:text-red-700",
      },
    },
    defaultVariants: { tone: "default" },
  },
);

export interface BadgeProps extends ComponentProps<"span">, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export { badgeVariants };
