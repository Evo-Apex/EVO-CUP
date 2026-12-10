import { Link } from "react-router-dom";
import { Compass, Crosshair, MapPinOff, SignalZero, Target, Trophy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type DiagnosticTone = "ember" | "ion" | "muted";

interface Diagnostic {
  label: string;
  value: string;
  tone: DiagnosticTone;
}

const DIAGNOSTICS: Diagnostic[] = [
  { label: "信号强度", value: "0.00 dBm", tone: "ember" },
  { label: "路由跳数", value: "-- / --", tone: "muted" },
  { label: "网关", value: "48880 · 无响应", tone: "ion" },
];

const TONE_CLASS: Record<DiagnosticTone, string> = {
  ember: "text-ember",
  ion: "text-ion",
  muted: "text-muted/80",
};

function RadarScope() {
  return (
    <div className="relative h-40 w-40 select-none sm:h-48 sm:w-48">
      <div className="absolute inset-0 rounded-full border border-line/80 bg-[radial-gradient(circle,color-mix(in_srgb,var(--accent)_7%,transparent),transparent_68%)]" />
      <div className="absolute inset-5 rounded-full border border-line/60" />
      <div className="absolute inset-10 rounded-full border border-line/50" />
      <div className="absolute inset-[3.75rem] rounded-full border border-ember/25" />

      <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-line/50" />
      <div className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-line/50" />
      <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 rotate-45 bg-line/30" />
      <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 -rotate-45 bg-line/30" />

      <div className="absolute inset-0 animate-spin rounded-full bg-[conic-gradient(from_0deg,color-mix(in_srgb,var(--accent)_34%,transparent),color-mix(in_srgb,var(--accent)_6%,transparent)_50deg,transparent_100deg)] [animation-duration:3.5s]" />
      <div className="absolute inset-0 animate-ping rounded-full border border-ember/60 [animation-duration:2.8s]" />

      <span className="absolute left-[63%] top-[34%] h-1.5 w-1.5 rounded-full bg-ember shadow-[0_0_10px_2px_var(--accent)]" />
      <span className="absolute left-[36%] top-[66%] h-1 w-1 rounded-full bg-ion/70" />
      <Target className="absolute inset-0 m-auto h-5 w-5 text-ion/50" />
    </div>
  );
}

export default function NotFound() {
  return (
    <div className="relative py-4">
      <div className="hud-frame clip-notch scanline relative overflow-hidden border border-line/80 bg-panel/60">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-40 [mask-image:radial-gradient(80%_70%_at_50%_40%,black,transparent)]" />
        <div className="pointer-events-none absolute inset-y-0 -left-1/3 w-1/3 animate-scan bg-gradient-to-r from-transparent via-ember/10 to-transparent" />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(30rem_22rem_at_50%_0%,color-mix(in_srgb,var(--accent)_14%,transparent),transparent_62%)]" />

        <div className="relative flex items-center justify-between gap-3 border-b border-line/70 px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.26em]">
          <span className="inline-flex items-center gap-2 text-ember">
            <SignalZero className="h-3 w-3" />
            信号丢失
          </span>
          <span className="text-muted/70">ERR · HTTP 404</span>
        </div>

        <div className="relative flex flex-col items-center px-4 py-10 sm:px-8 sm:py-14">
          <RadarScope />

          <div className="relative mt-8">
            <span className="pointer-events-none absolute inset-x-0 top-1 select-none text-center font-display text-7xl font-bold tracking-[0.1em] text-ember/20 blur-[3px] sm:text-8xl">
              404
            </span>
            <span className="relative select-none font-display text-7xl font-bold tracking-[0.1em] text-ink sm:text-8xl">
              404
            </span>
          </div>

          <h1 className="mt-5 text-center font-display text-2xl font-bold uppercase tracking-[0.16em] text-ink sm:text-3xl">
            信号丢失 · 该扇区不存在
          </h1>
          <p className="mt-2 text-center font-mono text-[12px] uppercase tracking-[0.34em] text-ember">
            SECTOR NOT FOUND
          </p>
          <p className="mt-4 max-w-lg text-center text-sm leading-relaxed text-muted">
            这个坐标上没有部署任何节点 —— 页面可能已下线、战队已解散，或者链接拼错了。
            回到指挥中心重新规划路线，赛事目录与战队频道一直在跑。
          </p>

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <Link to="/">
              <Button size="lg">
                <Compass className="h-4 w-4" />
                返回指挥中心
              </Button>
            </Link>
            <Link to="/tournaments">
              <Button size="lg" variant="secondary">
                <Trophy className="h-4 w-4" />
                查看赛事
              </Button>
            </Link>
          </div>

          <div className="mt-10 grid w-full max-w-xl grid-cols-3 divide-x divide-line/60 border border-line/70 bg-void/45">
            {DIAGNOSTICS.map((item) => (
              <div key={item.label} className="px-3 py-3 text-center">
                <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                  {item.label}
                </div>
                <div className={cn("mt-1 font-mono text-[12px] tabular-nums", TONE_CLASS[item.tone])}>
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          <p className="mt-5 inline-flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.24em] text-muted/60">
            <Crosshair className="h-3 w-3 text-ember/70" />
            建议重新扫描 / 使用站内导航
          </p>
        </div>

        <div className="relative flex items-center justify-between gap-3 border-t border-line/70 px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.26em] text-muted/60">
          <span>SCAN · 0 HIT</span>
          <span className="inline-flex items-center gap-1.5">
            <MapPinOff className="h-3 w-3" />
            坐标无效
          </span>
        </div>
      </div>
    </div>
  );
}

