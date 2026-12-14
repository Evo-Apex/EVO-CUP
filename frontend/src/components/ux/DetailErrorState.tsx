import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowLeft, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 详情页（赛事 / 战队 / 资讯）统一的错误态。
 *
 * 之前三个页面各自用 EmptyState，页面里没有 h1，交互也各不相同
 * （有的只有「重新加载」，有的只有「返回列表」）。这里收口成一套：
 * 主标题用 h1、一句人话、返回列表 + 重新加载，读屏与 SEO 都能拿到主标题。
 */
export function DetailErrorState({
  title,
  description,
  backTo,
  backLabel,
  onRetry,
  retrying = false,
  eyebrow = "ERROR / DETAIL",
  icon,
  className,
}: {
  title: string;
  description?: string;
  backTo: string;
  backLabel: string;
  onRetry?: () => void;
  retrying?: boolean;
  eyebrow?: string;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-labelledby="detail-error-title"
      className={cn(
        "mx-auto flex w-full max-w-2xl flex-col items-center justify-center border border-dashed border-line/80 bg-void/40 px-5 py-12 text-center sm:px-8",
        className,
      )}
    >
      <div className="mb-3 flex h-12 w-12 items-center justify-center border border-flare/40 bg-flare/10 text-flare">
        {icon ?? <AlertTriangle className="h-6 w-6" />}
      </div>
      <p className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember">{eyebrow}</p>
      <h1
        id="detail-error-title"
        className="mt-2 font-display text-2xl font-bold uppercase leading-tight tracking-[0.04em] text-ink sm:text-3xl"
      >
        {title}
      </h1>
      <p className="mt-2 max-w-md text-xs leading-relaxed text-muted">
        {description || "网络或服务异常，稍后重试一次；如果一直失败，请把当前链接反馈给我们。"}
      </p>

      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <Link to={backTo}>
          <Button variant="secondary">
            <ArrowLeft className="h-4 w-4" />
            {backLabel}
          </Button>
        </Link>
        {onRetry ? (
          <Button onClick={onRetry} disabled={retrying}>
            <RefreshCw className={cn("h-4 w-4", retrying && "animate-spin")} />
            {retrying ? "重新加载中…" : "重新加载"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export default DetailErrorState;
