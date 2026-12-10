import { Clock, Heart, Link2, MessageSquare, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { HallMediaPanel } from "@/features/hall/HallMedia";
import { HallShareButton } from "@/features/hall/HallShare";
import { excerpt, parseMedia, postTypeMeta } from "@/features/hall/meta";
import { MemberAvatar, PositionBadge } from "@/features/team/shared";
import { fromNow } from "@/lib/format";
import type { HallPost } from "@/lib/types";
import { cn } from "@/lib/utils";

/** 卡片上的点赞按钮：点击就地切换，不打开详情。 */
function LikeButton({
  post,
  onLike,
  pending,
}: {
  post: HallPost;
  onLike: (post: HallPost) => void;
  pending: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={post.liked}
      aria-label={post.liked ? `取消点赞，当前 ${post.likes} 个赞` : `点赞，当前 ${post.likes} 个赞`}
      disabled={pending}
      onClick={(event) => {
        event.stopPropagation();
        onLike(post);
      }}
      className={cn(
        "inline-flex items-center gap-1 border px-1.5 py-0.5 transition-colors disabled:opacity-50",
        post.liked
          ? "border-ember/50 bg-ember/10 text-ember"
          : "border-line/70 text-muted hover:border-ember/40 hover:text-ember",
      )}
    >
      <Heart className={cn("h-3 w-3", post.liked && "fill-current")} />
      <span className="tabular-nums">{post.likes ?? 0}</span>
    </button>
  );
}

export function HallCard({
  post,
  onOpen,
  onLike,
  likePending = false,
}: {
  post: HallPost;
  onOpen: (id: string) => void;
  onLike: (post: HallPost) => void;
  likePending?: boolean;
}) {
  const meta = postTypeMeta(post.type);
  const media = parseMedia(post.mediaUrl);
  const positions = Array.isArray(post.positions) ? post.positions.filter((item) => item) : [];
  const summary = excerpt(post.body, 110);

  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={`查看帖子详情：${post.title}`}
      onClick={() => onOpen(post.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(post.id);
        }
      }}
      className="group clip-notch-sm hud-frame relative flex h-full cursor-pointer flex-col overflow-hidden border border-line/80 bg-panel/70 transition-all duration-300 hover:-translate-y-1 hover:border-ember/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px bg-gradient-to-r from-transparent via-transparent to-transparent transition-all duration-300 group-hover:via-ember/90"
      />

      <HallMediaPanel post={post} variant="card" />

      <div className="flex flex-1 flex-col gap-2 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <div className="flex flex-wrap items-center gap-1.5">
            {meta.value === "recruit" && (post.slots ?? 0) > 0 ? (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.14em] text-flare">
                <Users className="h-2.5 w-2.5" />
                空缺 {post.slots} 位
              </span>
            ) : null}
            {post.region ? (
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                {post.region}
              </span>
            ) : null}
          </div>
        </div>

        <h3 className="line-clamp-2 font-display text-base font-bold leading-snug tracking-wide text-ink transition-colors group-hover:text-ember">
          {post.title}
        </h3>

        <div className="flex items-center gap-2">
          <MemberAvatar
            name={post.authorName || "未知玩家"}
            avatarUrl={post.authorAvatar}
            className="h-7 w-7 text-[12px]"
          />
          <div className="min-w-0">
            <div className="truncate font-display text-[12px] font-semibold uppercase tracking-[0.1em] text-ink">
              {post.authorName || "未知玩家"}
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {post.teamName
                ? `${post.teamName}${post.teamTag ? ` · ${post.teamTag}` : ""}`
                : "个人发布"}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {post.rankTier ? <Badge tone="muted">{post.rankTier}</Badge> : null}
          {positions.slice(0, 3).map((position, index) => (
            <PositionBadge key={`${position}-${index}`} role={position} />
          ))}
          {positions.length === 0 ? (
            <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/60">
              未标注位置
            </span>
          ) : null}
        </div>

        <p className="line-clamp-3 min-h-[2.4rem] text-[13px] leading-relaxed text-muted">
          {summary || "作者还没写正文，点开详情看看。"}
        </p>

        {media && media.platform === "external" ? (
          <a
            href={media.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            className="inline-flex max-w-full items-center gap-1 self-start border border-ion/40 bg-ion/10 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ion transition-colors hover:bg-ion/20"
          >
            <Link2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">素材外链</span>
          </a>
        ) : null}

        <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2.5 font-mono text-[12px] text-muted">
          <LikeButton post={post} onLike={onLike} pending={likePending} />

          <span className="inline-flex items-center gap-1" aria-label={`${post.commentCount ?? 0} 条评论`}>
            <MessageSquare className="h-3 w-3" />
            <span className="tabular-nums">{post.commentCount ?? 0}</span>
          </span>

          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {fromNow(post.createdAt)}
          </span>

          <div className="ml-auto">
            <HallShareButton post={post} compact />
          </div>
        </div>
      </div>
    </article>
  );
}

/** 骨架：与卡片同尺寸，加载完成时不跳动。 */
export function HallCardSkeleton() {
  return (
    <div className="clip-notch-sm flex h-full flex-col overflow-hidden border border-line/80 bg-panel/60">
      <div className="aspect-video w-full animate-pulse bg-white/5" />
      <div className="flex flex-1 flex-col gap-2.5 p-3.5">
        <div className="flex items-center justify-between">
          <div className="h-4 w-12 animate-pulse bg-white/5" />
          <div className="h-3 w-16 animate-pulse bg-white/5" />
        </div>
        <div className="h-4 w-11/12 animate-pulse bg-white/5" />
        <div className="h-4 w-2/3 animate-pulse bg-white/5" />
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 shrink-0 animate-pulse bg-white/5" />
          <div className="h-3 w-24 animate-pulse bg-white/5" />
        </div>
        <div className="flex gap-1.5">
          <div className="h-4 w-14 animate-pulse bg-white/5" />
          <div className="h-4 w-12 animate-pulse bg-white/5" />
        </div>
        <div className="h-3 w-full animate-pulse bg-white/5" />
        <div className="h-3 w-5/6 animate-pulse bg-white/5" />
        <div className="mt-auto flex items-center gap-2 border-t border-line/60 pt-2.5">
          <div className="h-5 w-12 animate-pulse bg-white/5" />
          <div className="h-5 w-9 animate-pulse bg-white/5" />
          <div className="ml-auto h-5 w-20 animate-pulse bg-white/5" />
        </div>
      </div>
    </div>
  );
}

export default HallCard;
