import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "clip-notch-sm relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-display text-sm font-semibold uppercase tracking-[0.16em] transition-all duration-150 disabled:pointer-events-none disabled:opacity-40",
  {
    variants: {
      variant: {
        primary:
          "bg-ember text-white hover:bg-ember-soft shadow-[0_0_26px_-10px_rgba(255,46,67,1)]",
        secondary:
          "border border-line bg-white/[0.05] text-ink hover:border-ember/50 hover:bg-white/[0.08] hover:text-white",
        outline:
          "border border-line bg-transparent text-ink hover:border-ember/60 hover:text-ember",
        ghost: "bg-transparent text-muted hover:bg-white/5 hover:text-ink",
        danger: "bg-red-600 text-white hover:bg-red-500",
        ion: "border border-ion/40 bg-ion/10 text-ion hover:bg-ion/20",
      },
      size: {
        sm: "h-8 px-3 text-[11px]",
        md: "h-10 px-4",
        lg: "h-12 px-6 text-base",
        icon: "h-9 w-9 px-0",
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
