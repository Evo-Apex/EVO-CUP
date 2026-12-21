import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/* 后台运营台基础件                                                            */
/*   · 只吃设计 token（bg-void/panel/panel-2、text-ink/muted/ember、border-line） */
/*   · 一律直角，不用 hud-frame / clip-notch / panel-sheen，避免像前台舞台      */
/* -------------------------------------------------------------------------- */

export type AdminTone = "ember" | "flare" | "ink" | "muted";

export const TONE_TEXT: Record<AdminTone, string> = {
  ember: "text-ember",
  flare: "text-flare",
  ink: "text-ink",
  muted: "text-muted",
};

export const TONE_BAR: Record<AdminTone, string> = {
  ember: "bg-ember",
  flare: "bg-flare",
  ink: "bg-ink/70",
  muted: "bg-muted/40",
};

/** 页面级抬头：eyebrow / title / description / actions，一条 hairline 收口。 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  meta,
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="border-b border-line pb-3.5">
      <div className="flex flex-wrap items-start justify-between gap-x-5 gap-y-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-3 w-[3px] shrink-0 bg-ember" />
            <span className="font-mono text-[11px] uppercase tracking-[0.3em] text-ember/90">
              {eyebrow}
            </span>
          </div>
          <h1 className="mt-2 font-display text-[28px] font-bold uppercase leading-[1.04] tracking-[0.04em] text-ink sm:text-[34px]">
            {title}
          </h1>
          {description ? (
            <p className="mt-2 max-w-3xl text-[14px] leading-relaxed text-muted">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {meta ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
          {meta}
        </div>
      ) : null}
    </header>
  );
}

/** 面板：直角、1px hairline、底比页面亮一档。 */
export function Panel({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("min-w-0 border border-line bg-panel", className)} {...props} />;
}

/** 面板标题条：标题 + 计数/说明 + 右侧操作。 */
export function PanelHead({
  title,
  hint,
  icon: Icon,
  actions,
  className,
}: {
  title: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line bg-panel-2/50 px-4 py-2.5",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {Icon ? <Icon className="h-4 w-4 shrink-0 text-ember" /> : null}
        <h2 className="truncate font-display text-[14px] font-semibold uppercase tracking-[0.1em] text-ink">
          {title}
        </h2>
        {hint ? (
          <span className="truncate font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
            {hint}
          </span>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/** 核心指标块：顶部 2px 色条区分红/青，数字走 display 字体。 */
export function Metric({
  label,
  value,
  hint,
  icon: Icon,
  tone = "ember",
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: AdminTone;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "group relative min-w-0 border border-line bg-panel px-4 py-3.5 transition-colors hover:bg-panel-2/40",
        className,
      )}
    >
      <span
        className={cn(
          "absolute inset-x-0 top-0 h-[2px] opacity-80",
          tone === "ember" ? "bg-ember" : tone === "flare" ? "bg-flare" : "bg-line",
        )}
      />
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
            {label}
          </div>
          <div className="mt-1.5 font-display text-[34px] font-bold leading-none tracking-[-0.01em] text-ink sm:text-[40px]">
            {value}
          </div>
        </div>
        {Icon ? (
          <span
            className={cn(
              "grid h-8 w-8 shrink-0 place-items-center border border-line bg-void/40",
              TONE_TEXT[tone === "ink" || tone === "muted" ? "muted" : tone],
            )}
          >
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
      </div>
      {hint ? <div className="mt-2 truncate text-[12px] text-muted">{hint}</div> : null}
    </div>
  );
}

/** 面板内筛选条。 */
export function Toolbar({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-end gap-x-3 gap-y-2.5 border-b border-line bg-panel-2/30 px-4 py-3",
        className,
      )}
      {...props}
    />
  );
}

/** 筛选条里的小字段（自带 mono 小标签）。 */
export function ToolbarField({
  label,
  htmlFor,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <label
        htmlFor={htmlFor}
        className="mb-1 block font-mono text-[11px] uppercase tracking-[0.2em] text-muted"
      >
        {label}
      </label>
      {children}
    </div>
  );
}

/** 表格外壳：窄屏横向滚动，不挤压列宽。 */
export function TableWrap({
  className,
  minWidth = "min-w-[720px]",
  children,
}: {
  className?: string;
  minWidth?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("w-full overflow-x-auto", className)}>
      <table className={cn("w-full border-collapse text-[13px]", minWidth)}>{children}</table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead>
      <tr className="border-b border-line bg-panel-2/60 text-left font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
        {children}
      </tr>
    </thead>
  );
}

export function TH({ className, ...props }: ComponentProps<"th">) {
  return <th className={cn("whitespace-nowrap px-3 py-2.5 font-medium", className)} {...props} />;
}

export function TR({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      className={cn(
        "border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/50",
        className,
      )}
      {...props}
    />
  );
}

export function TD({ className, ...props }: ComponentProps<"td">) {
  return <td className={cn("px-3 py-2.5 align-middle", className)} {...props} />;
}

/** 面板内空态。 */
export function EmptyBlock({
  title,
  hint,
  action,
  icon: Icon,
  className,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "border border-dashed border-line bg-void/30 px-4 py-9 text-center",
        className,
      )}
    >
      {Icon ? <Icon className="mx-auto h-5 w-5 text-muted/70" /> : null}
      <p className="mt-2 font-display text-[13px] tracking-[0.06em] text-ink">{title}</p>
      {hint ? <p className="mt-1 text-[13px] leading-relaxed text-muted">{hint}</p> : null}
      {action ? <div className="mt-3 flex justify-center">{action}</div> : null}
    </div>
  );
}

/** 统一错误块（不可用时给出重试）。 */
export function ErrorBlock({
  title,
  message,
  onRetry,
  retryLabel = "重试",
}: {
  title: string;
  message: string;
  onRetry: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border border-ember/40 bg-ember/5 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
          {title}
        </div>
        <p className="mt-0.5 break-words font-mono text-[12px] leading-relaxed text-muted">
          {message}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="h-3.5 w-3.5" />
        {retryLabel}
      </Button>
    </div>
  );
}

/** 表格骨架行。 */
export function SkeletonRows({ rows = 6, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("space-y-1 p-2", className)}>
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="h-7 animate-pulse bg-line/40" />
      ))}
    </div>
  );
}

/** 指标块骨架。 */
export function SkeletonTiles({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="border border-line bg-panel px-3 py-2.5">
          <div className="h-2 w-16 animate-pulse bg-line/50" />
          <div className="mt-2.5 h-6 w-20 animate-pulse bg-line/50" />
          <div className="mt-2 h-1.5 w-24 animate-pulse bg-line/40" />
        </div>
      ))}
    </div>
  );
}

/** 细比例条。 */
export function MiniBar({
  value,
  tone = "ember",
  className,
}: {
  value: number;
  tone?: AdminTone;
  className?: string;
}) {
  const width = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return (
    <div className={cn("h-1 w-full overflow-hidden bg-line/60", className)}>
      <div
        className={cn("h-full transition-[width] duration-500", TONE_BAR[tone])}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

/** mono 小字（接口名、计数单位、时间） */
export function Meta({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn("font-mono text-[11px] uppercase tracking-[0.18em] text-muted", className)}
      {...props}
    />
  );
}

/** 数字：等宽 + 表格对齐。 */
export function Num({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn("font-mono text-[12px] tabular-nums text-ink", className)}
      {...props}
    />
  );
}

/**
 * 下划线标签栏（波 P20 抽共享）：内容区视图切换的标准位——左对齐、ember 下划线、
 * 未选 muted。赛事战队管理 / 用户成绩管理共用这套观感，替代原来浮在内容区中间的
 * 方框按钮（波 P20 布局重设计：选择器进页头动作区，标签回归下划线栏）。
 */
export function AdminTabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: { key: T; label: ReactNode; count?: number }[];
  value: T;
  onChange: (key: T) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1 border-b border-line", className)}>
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          onClick={() => onChange(tab.key)}
          className={cn(
            "-mb-px flex items-center gap-1.5 border-b-2 px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.14em] transition-colors",
            value === tab.key
              ? "border-ember text-ink"
              : "border-transparent text-muted hover:text-ink",
          )}
        >
          {tab.label}
          {typeof tab.count === "number" ? (
            <span
              className={cn(
                "font-mono text-[11px] tabular-nums",
                value === tab.key ? "text-ember" : "text-muted",
              )}
            >
              {tab.count}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
