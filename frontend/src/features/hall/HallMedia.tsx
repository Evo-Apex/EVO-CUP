import { ExternalLink, Play } from "lucide-react";
import { useState } from "react";

import { postTypeMeta, parseMedia } from "@/features/hall/meta";
import type { HallPost } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * 素材区：三种形态按优先级回落
 * 1) 素材链接是 YouTube / B 站 → 外链视频卡（平台角标 + 在新窗口观看）
 * 2) 有封面链接 → 16:9 封面图
 * 3) 都没有 → 带类型字符的渐变占位，卡片不会出现空洞
 */
export function HallMediaPanel({
  post,
  variant = "card",
  className,
}: {
  post: HallPost;
  variant?: "card" | "detail";
  className?: string;
}) {
  const media = parseMedia(post.mediaUrl);
  const cover = (post.coverUrl ?? "").trim();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const video = media && media.platform !== "external" ? media : null;
  const shell = cn(
    "relative w-full overflow-hidden border-b border-line/60 bg-void",
    variant === "card" ? "aspect-video" : "aspect-video max-h-[300px]",
    className,
  );

  if (video) {
    const thumb = video.thumb;
    const thumbBroken = thumb !== null && failedSrc === thumb;

    return (
      <a
        href={video.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => event.stopPropagation()}
        aria-label={`在新窗口打开 ${video.label} 视频`}
        className={cn(shell, "group/video block")}
      >
        {thumb && !thumbBroken ? (
          <img
            src={thumb}
            alt={`${post.title} 的视频缩略图`}
            loading="lazy"
            decoding="async"
            onError={() => setFailedSrc(thumb)}
            className="h-full w-full object-cover opacity-85 transition-transform duration-700 group-hover/video:scale-[1.04]"
          />
        ) : (
          <VideoBackdrop label={video.label} />
        )}

        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/35 to-transparent" />

        <span className="absolute left-2 top-2 inline-flex items-center gap-1 border border-ember/40 bg-ember/15 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-ember backdrop-blur-sm">
          <Play className="h-2.5 w-2.5" />
          {video.label}
        </span>
        <span className="absolute right-2 top-2 border border-line/70 bg-void/70 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted backdrop-blur-sm">
          外链
        </span>

        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="clip-notch-sm flex h-11 w-11 items-center justify-center border border-ember/50 bg-ember/20 text-ember backdrop-blur-sm transition-transform duration-300 group-hover/video:scale-110">
            <Play className="h-4 w-4" />
          </span>
        </span>

        <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
          <span className="truncate">{video.id ? `ID ${video.id}` : "外部素材"}</span>
          <span className="inline-flex shrink-0 items-center gap-1 text-ember">
            新窗口观看
            <ExternalLink className="h-2.5 w-2.5" />
          </span>
        </div>
      </a>
    );
  }

  if (cover.length > 0 && failedSrc !== cover) {
    return (
      <div className={shell}>
        <img
          src={cover}
          alt={post.title}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(cover)}
          className="h-full w-full object-cover opacity-85 saturate-[0.95] transition-transform duration-700 group-hover:scale-[1.04]"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-panel via-panel/45 to-transparent" />
        <div className="scanline pointer-events-none absolute inset-0 opacity-60" />
      </div>
    );
  }

  const meta = postTypeMeta(post.type);

  return (
    <div className={shell}>
      <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
        <span className="absolute -left-10 -top-12 h-40 w-40 rounded-full bg-ember/20 blur-3xl" />
        <span className="absolute -bottom-14 right-0 h-40 w-40 rounded-full bg-ion/15 blur-3xl" />
        <span className="hud-grid absolute inset-0 opacity-25" />
      </div>
      <div className="relative flex h-full flex-col items-center justify-center gap-1.5">
        <span className="font-display text-2xl leading-none text-ember/70" aria-hidden="true">
          {meta.glyph}
        </span>
        <span className="font-mono text-[12px] uppercase tracking-[0.26em] text-muted">
          {meta.en}
        </span>
      </div>
    </div>
  );
}

/** B 站与普通外链没有稳定可用的直链缩略图，用统一底图撑住画幅。 */
function VideoBackdrop({ label }: { label: string }) {
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden bg-panel-2">
      <span className="absolute -left-8 top-0 h-36 w-36 rounded-full bg-flare/20 blur-3xl" />
      <span className="absolute -bottom-10 right-2 h-32 w-32 rounded-full bg-ember/20 blur-3xl" />
      <span className="hud-grid absolute inset-0 opacity-30" />
      <span className="absolute inset-0 flex items-center justify-center font-display text-3xl tracking-[0.2em] text-muted/60">
        {label}
      </span>
    </div>
  );
}

export default HallMediaPanel;
