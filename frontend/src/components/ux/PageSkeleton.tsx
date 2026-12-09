import { useTranslation } from "react-i18next";

import { Skeleton } from "@/components/ui/misc";
import { cn } from "@/lib/utils";

function Bar({ className }: { className?: string }) {
  return <div className={cn("bg-line/50", className)} />;
}

/**
 * 通用页面骨架：页头 + 统计条 + 3 列卡片 + 表格行脉冲。
 * 主要用作路由懒加载的 Suspense fallback，也可给页面首屏 loading 复用。
 */
export function PageSkeleton({
  cards = 3,
  rows = 6,
  className,
}: {
  cards?: number;
  rows?: number;
  className?: string;
}) {
  const { t } = useTranslation();

  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={cn("space-y-6", className)}
    >
      <span className="sr-only">{t("common.loading")}</span>

      {/* 页头 */}
      <div className="relative overflow-hidden border-b border-line/70 pb-6">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative space-y-3">
          <div className="flex items-center gap-2">
            <span className="h-px w-8 bg-ember/50" />
            <Skeleton className="h-2.5 w-28 sm:w-36" />
          </div>
          <Skeleton className="h-9 w-52 max-w-[72%] sm:h-11 sm:w-80" />
          <div className="space-y-2 pt-1">
            <Skeleton className="h-3 w-full max-w-2xl" />
            <Skeleton className="h-3 w-3/5 max-w-xl" />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-20" />
            <Skeleton className="hidden h-8 w-28 sm:block" />
          </div>
        </div>
      </div>

      {/* 统计条 */}
      <div className="grid grid-cols-2 gap-px border border-line/50 bg-line/30 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="bg-void/60 px-3.5 py-3">
            <Skeleton className="h-2 w-14" />
            <Skeleton className="mt-2 h-6 w-16 sm:w-20" />
          </div>
        ))}
      </div>

      {/* 3 列卡片 */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: cards }).map((_, index) => (
          <div key={index} className="overflow-hidden border border-line/80 bg-panel/60">
            <Skeleton className="h-32 w-full" />
            <div className="space-y-2.5 p-4">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-5/6" />
              <div className="flex items-center gap-2 border-t border-line/50 pt-3">
                <Skeleton className="h-6 w-6 shrink-0" />
                <Skeleton className="h-3 w-24" />
                <Skeleton className="ml-auto h-3 w-10" />
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* 表格行脉冲：每行错开一点延迟，形成下行的节拍 */}
      <div className="overflow-hidden border border-line/70 bg-panel/40">
        <div className="grid grid-cols-[2rem_1fr_4.5rem_3.5rem] items-center gap-3 border-b border-line/70 bg-void/50 px-4 py-2.5 sm:grid-cols-[2.5rem_1fr_6rem_5rem_5rem]">
          <Bar className="h-2 w-4" />
          <Bar className="h-2 w-20" />
          <Bar className="ml-auto h-2 w-10" />
          <Bar className="ml-auto h-2 w-8" />
          <Bar className="ml-auto hidden h-2 w-10 sm:block" />
        </div>

        {Array.from({ length: rows }).map((_, index) => (
          <div
            key={index}
            className="animate-pulse border-b border-line/40 px-4 py-3 last:border-b-0"
            style={{ animationDelay: `${index * 90}ms` }}
          >
            <div className="grid grid-cols-[2rem_1fr_4.5rem_3.5rem] items-center gap-3 sm:grid-cols-[2.5rem_1fr_6rem_5rem_5rem]">
              <Bar className="h-3 w-3" />
              <div className="flex min-w-0 items-center gap-2.5">
                <Bar className="h-7 w-7 shrink-0" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Bar className="h-3 w-1/3 min-w-[4rem]" />
                  <Bar className="h-2.5 w-1/5 min-w-[2.5rem] opacity-70" />
                </div>
              </div>
              <Bar className="ml-auto h-3 w-10" />
              <Bar className="ml-auto h-3 w-6" />
              <Bar className="ml-auto hidden h-3 w-10 sm:block" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default PageSkeleton;
