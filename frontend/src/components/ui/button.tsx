import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "clip-notch-sm relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-display text-sm font-semibold uppercase tracking-[0.16em] transition-all duration-150 disabled:pointer-events-none disabled:opacity-40",
  {
    variants: {
      variant: {
        primary:
          "bg-ember text-[color:var(--on-accent)] hover:bg-ember-soft shadow-[0_10px_30px_-14px_var(--accent)]",
        secondary:
          "border border-line bg-white/[0.05] text-ink hover:border-ember/50 hover:bg-white/[0.08] hover:text-ink",
        outline:
          "border border-line bg-transparent text-ink hover:border-ember/60 hover:text-ember",
        ghost: "bg-transparent text-muted hover:bg-white/5 hover:text-ink",
        danger:
          "border border-red-500/40 bg-red-500/15 text-red-400 hover:border-red-500/60 hover:bg-red-500/25 [[data-mode=light]_&]:text-red-700",
        ion: "border border-ion/40 bg-ion/10 text-ion hover:bg-ion/20",
      },
      size: {
        sm: "h-9 px-3.5 text-[13px]",
        md: "h-10 px-4",
        lg: "h-12 px-6 text-base",
        icon: "h-10 w-10 px-0",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  },
);

export interface ButtonProps
  extends ComponentProps<"button">,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return <button className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { buttonVariants };
