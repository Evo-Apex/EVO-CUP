import { useEffect, useState, type ReactNode } from "react";
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "motion/react";

import { cn } from "@/lib/utils";

export interface TiltCardProps {
  children: ReactNode;
  className?: string;
  /** 最大倾斜角度，默认 10 度。 */
  max?: number;
}

/**
 * 3D 倾斜卡片：motion 的 MotionValue + useSpring 做平滑，
 * 触屏 / 窄屏 / prefers-reduced-motion 下一律不倾斜。
 */
export function TiltCard({ children, className, max = 10 }: TiltCardProps) {
  const reduceMotion = useReducedMotion();
  const [enabled, setEnabled] = useState(false);

  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const smoothX = useSpring(pointerX, { stiffness: 220, damping: 26, mass: 0.6 });
  const smoothY = useSpring(pointerY, { stiffness: 220, damping: 26, mass: 0.6 });

  const rotateY = useTransform(smoothX, [-0.5, 0.5], [-max, max]);
  const rotateX = useTransform(smoothY, [-0.5, 0.5], [max, -max]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;

    const query = window.matchMedia("(hover: hover) and (pointer: fine)");
    const sync = () => {
      setEnabled(query.matches && window.innerWidth >= 768 && !reduceMotion);
    };

    sync();
    query.addEventListener("change", sync);
    window.addEventListener("resize", sync);
    return () => {
      query.removeEventListener("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, [reduceMotion]);

  return (
    <motion.div
      className={cn("relative", className)}
      style={{ rotateX, rotateY, transformPerspective: 1000, transformStyle: "preserve-3d" }}
      onMouseMove={(event) => {
        if (!enabled) return;
        const rect = event.currentTarget.getBoundingClientRect();
        pointerX.set((event.clientX - rect.left) / Math.max(1, rect.width) - 0.5);
        pointerY.set((event.clientY - rect.top) / Math.max(1, rect.height) - 0.5);
      }}
      onMouseLeave={() => {
        pointerX.set(0);
        pointerY.set(0);
      }}
    >
      {children}
    </motion.div>
  );
}

export default TiltCard;
