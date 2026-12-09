import { useEffect, useRef, useState } from "react";
import { Check, Copy, Link2, Share2 } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";

const SHARE_TARGETS = [
  { key: "x", label: "X", build: (url: string, text: string) => `https://twitter.com/intent/tweet?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}` },
  { key: "telegram", label: "Telegram", build: (url: string, text: string) => `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}` },
  { key: "weibo", label: "微博", build: (url: string, text: string) => `https://service.weibo.com/share/share.php?url=${encodeURIComponent(url)}&title=${encodeURIComponent(text)}` },
];

export function ShareMenu({
  title,
  text,
  url,
  compact = false,
  className,
}: {
  title: string;
  text?: string;
  url?: string;
  compact?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  const shareUrl = url ?? (typeof window !== "undefined" ? window.location.href : "");
  const shareText = text ?? title;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      toast.success("链接已复制");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("复制失败，请手动复制地址栏链接");
    }
  };

  const nativeShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title, text: shareText, url: shareUrl });
        setOpen(false);
        return;
      } catch {
        /* 用户取消时静默 */
      }
    }
    setOpen((value) => !value);
  };

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => void nativeShare()}
        className={cn(
          "inline-flex items-center gap-2 border border-line/80 bg-panel/60 text-muted transition-colors hover:border-ember/50 hover:text-ink",
          compact ? "h-8 w-8 justify-center" : "h-9 px-3",
        )}
        aria-label={`分享：${title}`}
      >
        <Share2 className="h-3.5 w-3.5" />
        {compact ? null : <span className="font-display text-[11px] uppercase tracking-[0.16em]">分享</span>}
      </button>

      {open ? (
        <div className="absolute right-0 top-10 z-50 w-56 border border-line bg-panel p-2 shadow-2xl">
          <button
            type="button"
            onClick={() => void copy()}
            className="flex w-full items-center gap-2 px-2 py-2 text-left text-xs text-ink hover:bg-white/5"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-muted" />}
            复制链接
          </button>
          {SHARE_TARGETS.map((target) => (
            <button
              key={target.key}
              type="button"
              onClick={() => {
                window.open(target.build(shareUrl, shareText), "_blank", "noopener,noreferrer");
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 px-2 py-2 text-left text-xs text-ink hover:bg-white/5"
            >
              <Link2 className="h-3.5 w-3.5 text-muted" />
              分享到 {target.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
