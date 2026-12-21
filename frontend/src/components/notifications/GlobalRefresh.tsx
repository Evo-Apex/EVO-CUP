import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, RefreshCw, Zap } from "lucide-react";

import { toast } from "sonner";

import { cn } from "@/lib/utils";

/** 自动刷新档位（秒）。0 = 关。存 localStorage，跨标签页/刷新都记得。 */
const STORAGE_KEY = "anx.autorefresh";
const OPTIONS: { seconds: number; label: string }[] = [
  { seconds: 0, label: "关" },
  { seconds: 60, label: "1 分钟" },
  { seconds: 300, label: "5 分钟" },
  { seconds: 900, label: "15 分钟" },
];

function readStored(): number {
  if (typeof window === "undefined") return 0;
  const raw = Number(window.localStorage.getItem(STORAGE_KEY) ?? 0);
  return OPTIONS.some((o) => o.seconds === raw) ? raw : 0;
}

/**
 * 波 P28：顶栏全局刷新。
 *
 * - 手动：点一下把 react-query 缓存全部作废——活跃组件立刻重取，
 *   等于整站刷新但不闪 skeleton（波 P27 之前只能 F5）。
 * - 自动：1/5/15 分钟定时作废「活跃」查询（挂着的标签页才重取，
 *   后台缓存留着），只在标签页可见时打，避免后台页签白烧请求。
 *   场景是运营双开：A 窗口审队、B 窗口看前台，开了自动刷新后
 *   B 窗口最多延迟一个档位就把审核结果带回来，不用手动 F5。
 */
export function GlobalRefresh() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [seconds, setSeconds] = useState(readStored);
  const [spinning, setSpinning] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const refreshNow = () => {
    setSpinning(true);
    void queryClient.invalidateQueries().then(() => {
      // invalidate 不等重取完成；用微任务+短窗给渲染一帧，转圈不至于闪一下就没
      window.setTimeout(() => setSpinning(false), 450);
    });
    toast.success("全站数据已刷新");
  };

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void queryClient.invalidateQueries({ type: "active" });
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [seconds, queryClient]);

  const pick = (value: number) => {
    setSeconds(value);
    window.localStorage.setItem(STORAGE_KEY, String(value));
    setOpen(false);
    toast.success(value === 0 ? "自动刷新已关" : `自动刷新：每 ${OPTIONS.find((o) => o.seconds === value)?.label ?? value}`);
  };

  const current = OPTIONS.find((o) => o.seconds === seconds) ?? OPTIONS[0];

  return (
    <div ref={rootRef} className="relative">
      <div className="flex items-stretch">
        <button
          type="button"
          aria-label="刷新全站数据"
          title="刷新全站数据"
          onClick={refreshNow}
          className="flex h-9 w-9 items-center justify-center border border-line/80 bg-panel/60 text-muted transition-colors hover:border-ember/50 hover:text-ink"
        >
          <RefreshCw className={cn("h-4 w-4", spinning && "animate-spin")} />
        </button>
        <button
          type="button"
          aria-label="自动刷新设置"
          aria-expanded={open}
          title={`自动刷新：${current.label}`}
          onClick={() => setOpen((value) => !value)}
          className={cn(
            "-ml-px hidden h-9 items-center gap-1 border border-line/80 bg-panel/60 px-1.5 text-muted transition-colors hover:text-ink sm:flex",
            seconds > 0 && "border-ember/50 text-ember",
          )}
        >
          <Zap className="h-3.5 w-3.5" />
          {seconds > 0 ? <span className="font-mono text-[10px] uppercase">{current.seconds >= 60 ? `${current.seconds / 60}m` : `${current.seconds}s`}</span> : null}
        </button>
      </div>

      {open ? (
        <div className="absolute right-0 top-11 z-50 w-44 border border-line bg-panel p-1 shadow-2xl">
          <div className="px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
            自动刷新
          </div>
          {OPTIONS.map((option) => (
            <button
              key={option.seconds}
              type="button"
              onClick={() => pick(option.seconds)}
              className={cn(
                "flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[13px] transition-colors hover:bg-white/5",
                option.seconds === seconds ? "text-ember" : "text-ink/85",
              )}
            >
              <span>{option.label}</span>
              {option.seconds === seconds ? <Check className="h-3.5 w-3.5" /> : null}
            </button>
          ))}
          <p className="border-t border-line/60 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-muted">
            只重取当前打开的页面数据；后台标签页不烧请求。
          </p>
        </div>
      ) : null}
    </div>
  );
}