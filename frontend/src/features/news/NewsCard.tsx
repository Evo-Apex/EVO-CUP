import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { format } from "date-fns";
import { zhCN } from "date-fns/locale";
import { ArrowUpRight, Clock, Pin, UserRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { cn } from "@/lib/utils";
import type { NewsPost } from "@/lib/types";

/** GET /news?tag=&limit= 的返回结构（与后端 service.NewsList 对齐）。 */
export interface NewsListResponse {
  items: NewsPost[];
  total: number;
}

/** 没有封面时按 slug 稳定挑一张同批素材，保证每张卡片都有真实画面。 */
const FALLBACK_COVERS = [
  "/assets/covers/community-cup.webp",
  "/assets/covers/legends-lineup.webp",
  "/assets/covers/rookie-ladder.webp",
] as const;

function coverHash(slug: string): number {
  let hash = 0;
  for (let index = 0; index < slug.length; index += 1) {
    hash = (hash * 31 + slug.charCodeAt(index)) >>> 0;
  }
  return hash;
}

/** 标签统一过滤空串，避免渲染出空白徽章。 */
export function newsTags(post: Pick<NewsPost, "tags">): string[] {
  return Array.isArray(post.tags) ? post.tags.filter((tag) => tag.trim().length > 0) : [];
}

/** 卡片与详情共用：封面优先取文章自带的 coverUrl，缺失时回落到素材图。 */
export function newsCover(post: Pick<NewsPost, "coverUrl" | "slug">): string {
  const cover = (post.coverUrl ?? "").trim();
  if (cover) return cover;
  return FALLBACK_COVERS[coverHash(post.slug) % FALLBACK_COVERS.length];
}

/** 首图加载失败时的备份图：换一张，避免整块区域空掉。 */
export function newsFallbackCover(post: Pick<NewsPost, "coverUrl" | "slug">): string {
  const primary = newsCover(post);
  const index = FALLBACK_COVERS.findIndex((item) => item === primary);
  return FALLBACK_COVERS[(index + 1) % FALLBACK_COVERS.length];
}

/** 列表里的紧凑日期：2026.12.10 */
export function formatNewsDay(iso?: string | null): string {
  if (!iso) return "待发布";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "待发布";
  return format(date, "yyyy.MM.dd", { locale: zhCN });
}

/** 详情页的完整中文日期：2026 年 12 月 10 日 星期四 20:30 */
export function formatNewsDateTime(iso?: string | null): string {
  if (!iso) return "待发布";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "待发布";
  return format(date, "yyyy 年 MM 月 dd 日 EEEE HH:mm", { locale: zhCN });
}

export function formatNewsTime(iso?: string | null): string {
  if (!iso) return "--:--";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  return format(date, "HH:mm", { locale: zhCN });
}

/** 无摘要时用正文首段兜底，卡片不会出现空描述。 */
export function newsSummary(post: Pick<NewsPost, "summary" | "body">): string {
  const summary = (post.summary ?? "").trim();
  if (summary) return summary;
  return (post.body ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** 正文阅读时长估算：中文按 400 字/分钟。 */
export function readingMinutes(body: string): number {
  const chars = (body ?? "").replace(/\s+/g, "").length;
  return Math.max(1, Math.round(chars / 400));
}

/**
 * 封面容器：自带 16:9 画幅、懒加载与两级失败回落。
 * alt 必须是文章标题 —— 列表与详情都靠它给屏幕阅读器交代画面内容。
 */
export function NewsCover({
  src,
  fallback,
  alt,
  className,
  imgClassName,
  children,
}: {
  src: string;
  fallback: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState<string[]>([]);

  let current: string | null = src;
  if (failed.includes(src)) current = failed.includes(fallback) ? null : fallback;
  // alt 永远保持非空：没有标题时用通用战报描述兜底。
  const altText = alt.trim() || "作战资讯封面";

  return (
    <div className={cn("skin-bg-media relative overflow-hidden bg-panel-2", className)}>
      {current ? (
        <img
          src={current}
          alt={altText}
          loading="lazy"
          decoding="async"
          onError={() => {
            setFailed((prev) => (prev.includes(current as string) ? prev : [...prev, current as string]));
          }}
          className={cn("h-full w-full object-cover", imgClassName)}
        />
      ) : (
        <div aria-hidden="true" className="absolute inset-0 overflow-hidden bg-panel-2">
          <span className="absolute -left-12 -top-10 h-44 w-44 rounded-full bg-ember/20 blur-3xl" />
          <span className="absolute -bottom-12 right-0 h-40 w-40 rounded-full bg-ion/15 blur-3xl" />
          <span className="hud-grid absolute inset-0 opacity-30" />
        </div>
      )}
      {children}
    </div>
  );
}

function CoverTag({ tag, tone = "muted" }: { tag: string; tone?: "muted" | "ember" }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-[9rem] items-center truncate border px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.12em]",
        tone === "ember"
          ? "border-ember/40 bg-ember/10 text-ember"
          : "border-line/70 bg-black/45 text-muted backdrop-blur-sm",
      )}
    >
      {tag}
    </span>
  );
}

/** 常规资讯卡片：16:9 封面 + 标题 + 摘要 + 作者 / 阅读时长。 */
export function NewsCard({
  post,
  className,
  compact = false,
}: {
  post: NewsPost;
  className?: string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const tags = newsTags(post);
  const summary = newsSummary(post);

  return (
    <Link to={`/news/${post.slug}`} className={cn("group block h-full", className)}>
      <article className="hud-frame clip-notch-sm relative flex h-full flex-col overflow-hidden border border-line/80 bg-panel/70 transition-all duration-300 group-hover:-translate-y-1 group-hover:border-ember/50">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px bg-gradient-to-r from-transparent via-transparent to-transparent transition-all duration-300 group-hover:via-ember/90"
        />

        <NewsCover
          src={newsCover(post)}
          fallback={newsFallbackCover(post)}
          alt={post.title}
          className="aspect-video w-full shrink-0"
          imgClassName="opacity-85 saturate-[0.95] transition-transform duration-700 group-hover:scale-[1.06]"
        >
          <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/45 to-transparent" />
          <div className="scanline absolute inset-0 opacity-70" />
          <div className="absolute inset-x-2.5 top-2.5 z-10 flex flex-wrap items-center gap-1.5">
            {post.pinned ? (
              <Badge tone="ember" className="gap-1">
                <Pin className="h-2.5 w-2.5" />
                {t("news.pinned", "置顶")}
              </Badge>
            ) : null}
            {tags[0] ? <CoverTag tag={tags[0]} /> : null}
          </div>
          <div className="absolute inset-x-2.5 bottom-2 z-10 flex items-center justify-between gap-2">
            <span className="font-mono text-[12px] tracking-[0.14em] text-white/70">
              {formatNewsDay(post.publishedAt ?? post.createdAt)}
            </span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-white/60 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-ember" />
          </div>
        </NewsCover>

        <div className="flex flex-1 flex-col gap-2 p-3.5">
          <h3 className="line-clamp-2 font-display text-base font-bold leading-snug tracking-wide text-ink transition-colors group-hover:text-ember">
            {post.title}
          </h3>
          {compact ? null : (
            <p className="line-clamp-2 min-h-[2.1rem] text-[13px] leading-relaxed text-muted">
              {summary || "暂无摘要。"}
            </p>
          )}

          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line/60 pt-2 font-mono text-[12px] tracking-[0.1em] text-muted">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <UserRound className="h-3 w-3 shrink-0" />
              <span className="truncate">{post.authorName || "编辑部"}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1">
              <Clock className="h-3 w-3" />
              {readingMinutes(post.body)} 分钟
            </span>
          </div>
        </div>
      </article>
    </Link>
  );
}

/** 置顶大卡：鼠标跟随高光 + 渐变遮罩，封面固定 16:9。 */
export function PinnedNewsCard({ post, className }: { post: NewsPost; className?: string }) {
  const { t } = useTranslation();
  const tags = newsTags(post);

  return (
    <SpotlightCard
      className={cn("clip-notch-sm hud-frame h-full", className)}
      spotlightColor="color-mix(in srgb, var(--accent) 22%, transparent)"
    >
      <Link to={`/news/${post.slug}`} className="group grid h-full md:grid-cols-2">
        <NewsCover
          src={newsCover(post)}
          fallback={newsFallbackCover(post)}
          alt={post.title}
          className="aspect-video w-full md:self-center"
          imgClassName="opacity-90 saturate-[0.95] transition-transform duration-700 group-hover:scale-[1.05]"
        >
          <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/30 to-transparent md:bg-gradient-to-r" />
          <div className="scanline absolute inset-0 opacity-60" />
          <div className="absolute left-3 top-3 z-10 flex flex-wrap items-center gap-1.5">
            <Badge tone="ember" className="gap-1">
              <Pin className="h-2.5 w-2.5" />
              {t("news.pinned", "置顶")}
            </Badge>
            <span className="border border-line/70 bg-black/45 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.2em] text-ember backdrop-blur-sm">
              FEATURED
            </span>
          </div>
        </NewsCover>

        <div className="relative flex flex-col justify-center gap-3 p-5 lg:p-6">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[12px] uppercase tracking-[0.3em] text-ember/80">
            <span className="h-px w-6 bg-ember/70" />
            OPS BRIEFING
          </div>

          <h2 className="line-clamp-3 font-display text-2xl font-bold leading-tight tracking-wide text-white transition-colors group-hover:text-ember lg:text-[28px]">
            {post.title}
          </h2>

          <p className="line-clamp-3 text-xs leading-relaxed text-muted lg:text-[13px]">
            {newsSummary(post)}
          </p>

          {tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <CoverTag key={tag} tag={tag} tone="ember" />
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3 font-mono text-[12px] tracking-[0.12em] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3 w-3 text-flare" />
              {t("news.publishedAt", "发布于")} {formatNewsDateTime(post.publishedAt ?? post.createdAt)}
            </span>
            <span className="inline-flex items-center gap-1 font-display text-[12px] uppercase tracking-[0.18em] text-ember">
              {t("news.readMore", "阅读全文")}
              <ArrowUpRight className="h-3.5 w-3.5" />
            </span>
          </div>
        </div>
      </Link>
    </SpotlightCard>
  );
}

/** 列表骨架：形状与 NewsCard 一致，避免加载完成时跳动。 */
export function NewsCardSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div className="clip-notch-sm flex h-full flex-col overflow-hidden border border-line/80 bg-panel/60">
      <div className="aspect-video w-full animate-pulse bg-white/5" />
      <div className="flex flex-1 flex-col gap-2.5 p-3.5">
        <div className="h-4 w-11/12 animate-pulse bg-white/5" />
        {compact ? null : <div className="h-3 w-full animate-pulse bg-white/5" />}
        <div className="mt-auto h-px w-full bg-line/60" />
        <div className="flex items-center justify-between gap-2">
          <div className="h-3 w-20 animate-pulse bg-white/5" />
          <div className="h-3 w-14 animate-pulse bg-white/5" />
        </div>
      </div>
    </div>
  );
}

/** 置顶骨架：左右分栏，与 PinnedNewsCard 同尺寸。 */
export function PinnedNewsSkeleton() {
  return (
    <div className="clip-notch-sm grid h-full border border-line/80 bg-panel/60 md:grid-cols-2">
      <div className="aspect-video w-full animate-pulse bg-white/5 md:self-center" />
      <div className="flex flex-col justify-center gap-3 p-5 lg:p-6">
        <div className="h-3 w-24 animate-pulse bg-white/5" />
        <div className="h-6 w-full animate-pulse bg-white/5" />
        <div className="h-6 w-3/4 animate-pulse bg-white/5" />
        <div className="h-3 w-full animate-pulse bg-white/5" />
        <div className="h-3 w-5/6 animate-pulse bg-white/5" />
        <div className="flex gap-1.5">
          <div className="h-4 w-14 animate-pulse bg-white/5" />
          <div className="h-4 w-10 animate-pulse bg-white/5" />
        </div>
      </div>
    </div>
  );
}

export default NewsCard;
