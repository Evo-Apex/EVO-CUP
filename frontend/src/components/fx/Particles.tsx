import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

export interface ParticlesProps {
  className?: string;
  /** 粒子数量，默认 60。 */
  quantity?: number;
  /** 粒子与连线颜色，默认 rgba(255,46,67,.55)。 */
  color?: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

const LINK_DISTANCE = 120;

/**
 * 极简 canvas 粒子场：60 个粒子 + 120px 连线阈值。
 * - DPR 适配（上限 2，避免 4K 屏上过度绘制）
 * - ResizeObserver 监听容器尺寸
 * - 离屏 / 切后台 / 卸载时全部停掉 rAF
 * - prefers-reduced-motion 时只画一帧静态图
 */
export function Particles({
  className,
  quantity = 60,
  color = "rgba(255,46,67,.55)",
}: ParticlesProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const total = Math.max(0, Math.floor(quantity));
    if (total === 0) return;

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let particles: Particle[] = [];
    let raf = 0;
    let lastTime = 0;
    let onScreen = true;
    let destroyed = false;

    const spawn = (): Particle[] =>
      Array.from({ length: total }, () => ({
        x: Math.random() * Math.max(1, width),
        y: Math.random() * Math.max(1, height),
        vx: (Math.random() - 0.5) * 0.28,
        vy: (Math.random() - 0.5) * 0.28,
        r: 0.7 + Math.random() * 1.5,
      }));

    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      // 只改后备缓冲尺寸，CSS 尺寸交给 inset-0 / h-full / w-full。
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      particles = spawn();
    };

    const paint = () => {
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;

      for (let i = 0; i < particles.length; i += 1) {
        const a = particles[i];
        for (let j = i + 1; j < particles.length; j += 1) {
          const b = particles[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist > LINK_DISTANCE) continue;
          ctx.globalAlpha = (1 - dist / LINK_DISTANCE) * 0.45;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      ctx.globalAlpha = 1;
      for (const p of particles) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const step = (time: number) => {
      if (destroyed) return;
      if (!onScreen) {
        raf = 0;
        return;
      }
      const delta = lastTime ? Math.min(3, (time - lastTime) / 16.667) : 1;
      lastTime = time;

      for (const p of particles) {
        p.x += p.vx * delta;
        p.y += p.vy * delta;
        if (p.x < -8) p.x = width + 8;
        if (p.x > width + 8) p.x = -8;
        if (p.y < -8) p.y = height + 8;
        if (p.y > height + 8) p.y = -8;
      }

      paint();
      raf = window.requestAnimationFrame(step);
    };

    const start = () => {
      if (raf !== 0 || destroyed || reduced || !onScreen) return;
      lastTime = 0;
      raf = window.requestAnimationFrame(step);
    };

    const stop = () => {
      if (raf !== 0) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        start();
      }
    };

    measure();
    paint();
    start();

    const handleResize = () => {
      measure();
      paint();
      if (reduced) return;
      stop();
      start();
    };

    const resizeObserver =
      typeof ResizeObserver === "function" ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(canvas);

    const intersectionObserver =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver(
            (entries) => {
              onScreen = entries[0]?.isIntersecting ?? true;
              if (onScreen) {
                start();
              } else {
                stop();
              }
            },
            { threshold: 0 },
          )
        : null;
    intersectionObserver?.observe(canvas);

    window.addEventListener("resize", handleResize);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      destroyed = true;
      stop();
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [quantity, color]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn("pointer-events-none absolute inset-0 block h-full w-full", className)}
    />
  );
}

export default Particles;
