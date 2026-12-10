import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Download, ExternalLink, Info } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import { copyText, downloadText } from "./clipboard";

/* -------------------------------------------------------------------------- */
/* 面板骨架                                                                    */
/* -------------------------------------------------------------------------- */

export function ToolPanel({
  title,
  eyebrow,
  hint,
  actions,
  children,
  className,
}: {
  title: string;
  eyebrow?: string;
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("p-4 sm:p-5", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-line/60 pb-3">
        <div className="min-w-0">
          {eyebrow ? (
            <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember/90">{eyebrow}</div>
          ) : null}
          <h2 className="mt-0.5 font-display text-lg font-semibold uppercase tracking-[0.05em] text-ink">
            {title}
          </h2>
          {hint ? <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{hint}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </Card>
  );
}

/** 静态参考提示条：每个数据模块顶部都挂一条，明确「不是实时接口」。 */
export function StaticNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 border border-line/70 bg-panel-2/50 px-3 py-2 text-[12px] leading-relaxed text-muted",
        className,
      )}
    >
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember/80" />
      <p className="min-w-0">{children}</p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 复制 / 下载                                                                 */
/* -------------------------------------------------------------------------- */

export function CopyButton({
  value,
  label = "复制",
  successMessage,
  variant = "secondary",
  size = "sm",
  iconOnly = false,
  className,
}: {
  value: string;
  label?: string;
  successMessage?: string;
  variant?: "primary" | "secondary" | "outline" | "ghost" | "ion";
  size?: "sm" | "md" | "icon";
  iconOnly?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const handle = async () => {
    const ok = await copyText(value, successMessage ?? "已复制到剪贴板");
    if (!ok) return;
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={() => void handle()}
      className={className}
      aria-label={label}
      title={label}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {iconOnly ? null : <span>{copied ? "已复制" : label}</span>}
    </Button>
  );
}

export function DownloadButton({
  filename,
  content,
  label = "下载",
  size = "sm",
  variant = "ghost",
  className,
}: {
  filename: string;
  content: string;
  label?: string;
  size?: "sm" | "md" | "icon";
  variant?: "primary" | "secondary" | "outline" | "ghost" | "ion";
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={() => downloadText(filename, content)}
      className={className}
      aria-label={`下载 ${filename}`}
    >
      <Download className="h-3.5 w-3.5" />
      <span>{label}</span>
    </Button>
  );
}

/* -------------------------------------------------------------------------- */
/* 代码块                                                                      */
/* -------------------------------------------------------------------------- */

export function CodeBlock({
  value,
  filename,
  caption,
  downloadable = true,
  maxHeight = "max-h-[420px]",
  copyLabel = "复制全文",
  downloadName,
  className,
}: {
  value: string;
  filename: string;
  caption?: ReactNode;
  downloadable?: boolean;
  maxHeight?: string;
  copyLabel?: string;
  downloadName?: string;
  className?: string;
}) {
  return (
    <div className={cn("border border-line/70 bg-void/70", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 px-3 py-2">
        <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{filename}</span>
        <div className="flex items-center gap-1.5">
          <CopyButton value={value} size="sm" variant="ghost" label={copyLabel} successMessage={`已复制 ${filename}`} />
          {downloadable ? (
            <DownloadButton
              filename={downloadName ?? filename}
              content={value}
              size="sm"
              variant="ghost"
            />
          ) : null}
        </div>
      </div>
      <pre className={cn("overflow-auto p-3 font-mono text-[12px] leading-relaxed text-ink", maxHeight)}>
        <code>{value}</code>
      </pre>
      {caption ? (
        <div className="border-t border-line/60 px-3 py-2 text-[12px] leading-relaxed text-muted">{caption}</div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 小组件                                                                      */
/* -------------------------------------------------------------------------- */

export function Chip({
  active,
  onClick,
  children,
  className,
  title,
}: {
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={title}
      onClick={onClick}
      className={cn(
        "border px-2.5 py-1 font-display text-[13px] uppercase tracking-[0.12em] transition-colors",
        active
          ? "border-ember/60 bg-ember/10 text-ember"
          : "border-line/70 bg-void/40 text-muted hover:border-ember/40 hover:text-ink",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function LinkRow({
  title,
  desc,
  href,
  badge,
}: {
  title: string;
  desc: string;
  href: string;
  badge?: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex items-start justify-between gap-3 border border-line/70 bg-void/40 px-3 py-2.5 transition-colors hover:border-ember/50 hover:bg-panel-2/60"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-display text-sm font-semibold text-ink group-hover:text-ember">{title}</span>
          {badge}
        </div>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{desc}</p>
      </div>
      <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted group-hover:text-ember" />
    </a>
  );
}

/** 小号数据格：武器卡 / 服务器卡复用 */
export function MiniStat({
  label,
  value,
  suffix,
  tone = "ink",
}: {
  label: string;
  value: ReactNode;
  suffix?: string;
  tone?: "ink" | "ember" | "flare" | "ion";
}) {
  const color =
    tone === "ember" ? "text-ember" : tone === "flare" ? "text-flare" : tone === "ion" ? "text-ion" : "text-ink";
  return (
    <div className="border-l border-line/70 pl-2.5">
      <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">{label}</div>
      <div className={cn("mt-0.5 font-display text-sm font-semibold tabular-nums", color)}>
        {value}
        {suffix ? <span className="ml-0.5 text-[12px] font-normal text-muted">{suffix}</span> : null}
      </div>
    </div>
  );
}

/** 模块小标题 + 说明：面板内部分区用 */
export function SubHeading({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
      <h3 className="font-display text-xs font-semibold uppercase tracking-[0.2em] text-ink">{children}</h3>
      {hint ? <span className="text-[12px] text-muted">{hint}</span> : null}
    </div>
  );
}
