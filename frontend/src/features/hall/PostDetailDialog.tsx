import { Copy, Heart, Loader2, LogIn, MessageSquare, Send, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { HallMediaPanel } from "@/features/hall/HallMedia";
import { HallShareButton } from "@/features/hall/HallShare";
import { useHallComment, useHallDetail, useHallLike, useQueryErrorToast } from "@/features/hall/hooks";
import { contactLabel, parseMedia, postTypeMeta, regionLabel } from "@/features/hall/meta";
import { copyToClipboard, MemberAvatar, PositionBadge } from "@/features/team/shared";
import { fromNow } from "@/lib/format";
import type { HallPost } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

const COMMENT_MAX = 240;

/** 详情里的点赞：未登录先提示，登录后走同一套乐观更新。 */
function DetailLike({
  post,
  onLike,
  pending,
}: {
  post: HallPost;
  onLike: (post: HallPost) => void;
  pending: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={post.liked ? "primary" : "secondary"}
      aria-pressed={post.liked}
      aria-label={post.liked ? "取消点赞" : "点赞"}
      disabled={pending}
      onClick={() => onLike(post)}
    >
      {pending ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Heart className={cn("h-3.5 w-3.5", post.liked && "fill-current")} />
      )}
      <span className="tabular-nums">{post.likes ?? 0}</span>
    </Button>
  );
}

/**
 * 帖子详情弹窗：正文 + 素材区 + 联系信息 + 点赞 + 评论列表与评论输入。
 * 数据走 GET /api/hall/:id，打开时才请求，关掉就停。
 */
export function PostDetailDialog({
  postId,
  open,
  onOpenChange,
}: {
  postId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const token = useAuthStore((state) => state.token);
  const detail = useHallDetail(postId, open);
  const likeMutation = useHallLike();
  const commentMutation = useHallComment(postId);
  const [draft, setDraft] = useState("");

  useQueryErrorToast(
    detail.isError,
    detail.isError ? (detail.error as Error).message : undefined,
    "帖子详情加载失败",
  );

  // 换帖子或关掉弹窗时清空草稿，避免把上一条的评论带到下一条。
  useEffect(() => {
    setDraft("");
  }, [postId, open]);

  const post = detail.data?.post;
  const comments = detail.data?.comments ?? [];
  const meta = postTypeMeta(post?.type);
  const media = parseMedia(post?.mediaUrl);

  const handleLike = (target: HallPost) => {
    if (!token) {
      toast.error("登录后才能点赞");
      return;
    }
    likeMutation.mutate({ id: target.id, liked: !target.liked });
  };

  const handleCopyContact = async () => {
    const value = (post?.contact ?? "").trim();
    if (value.length === 0) {
      toast.error("这条帖子没有留联系方式");
      return;
    }
    const ok = await copyToClipboard(value);
    if (ok) toast.success("联系方式已复制");
    else toast.error("复制失败，请手动选中联系方式");
  };

  const submitComment = () => {
    const value = draft.trim();
    if (value.length === 0) return;
    commentMutation.mutate(value, { onSuccess: () => setDraft("") });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={post?.title ?? "帖子详情"}
      description={
        post
          ? `${meta.label} · ${post.authorName || "未知玩家"} · ${fromNow(post.createdAt)}`
          : "正在拉取帖子内容"
      }
      className="max-w-2xl"
    >
      {detail.isLoading ? (
        <div className="space-y-3" role="status" aria-busy="true" aria-live="polite">
          <Skeleton className="aspect-video w-full" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-11/12" />
          <Skeleton className="h-3 w-4/5" />
          <div className="space-y-2 pt-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        </div>
      ) : detail.isError ? (
        <div className="flex flex-col items-center gap-3 border border-dashed border-line/80 bg-void/40 px-6 py-10 text-center">
          <p className="font-display text-base tracking-wide text-ink">帖子加载失败</p>
          <p className="max-w-sm text-xs leading-relaxed text-muted">
            {(detail.error as Error).message}
          </p>
          <Button variant="secondary" onClick={() => void detail.refetch()}>
            重新加载
          </Button>
        </div>
      ) : !post ? (
        <div className="border border-dashed border-line/80 bg-void/40 px-6 py-10 text-center">
          <p className="font-display text-base tracking-wide text-ink">这条帖子已经不在了</p>
          <p className="mt-1 text-xs text-muted">它可能被作者删除，或者链接不对。</p>
        </div>
      ) : (
        <div className="max-h-[64vh] space-y-3.5 overflow-y-auto pr-1">
          <HallMediaPanel post={post} variant="detail" className="border border-line/70" />

          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={meta.tone}>{meta.label}</Badge>
            {post.rankTier ? <Badge tone="muted">{post.rankTier}</Badge> : null}
            {post.positions.map((position, index) => (
              <PositionBadge key={`${position}-${index}`} role={position} />
            ))}
            {post.type === "recruit" && (post.slots ?? 0) > 0 ? (
              <span className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.14em] text-flare">
                <Users className="h-3 w-3" />
                空缺 {post.slots} 位
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-line/70 py-2 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
            <span>地区 {regionLabel(post.region)}</span>
            <span className="inline-flex items-center gap-1">
              联系 {contactLabel(post.contact)}
              {post.contact ? (
                <button
                  type="button"
                  onClick={() => void handleCopyContact()}
                  aria-label="复制联系方式"
                  className="text-muted transition-colors hover:text-ember"
                >
                  <Copy className="h-3 w-3" />
                </button>
              ) : null}
            </span>
            {post.teamName ? <span>战队 {post.teamName}</span> : null}
            {media && media.platform !== "external" ? (
              <a
                href={media.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-ember transition-colors hover:text-ember-soft"
              >
                {media.label} 外链
              </a>
            ) : null}
          </div>

          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink/90">
            {post.body}
          </p>

          <div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-3">
            <DetailLike
              post={post}
              onLike={handleLike}
              pending={likeMutation.isPending && likeMutation.variables?.id === post.id}
            />
            <span className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
              <MessageSquare className="h-3 w-3" />
              {post.commentCount ?? comments.length} 条评论
            </span>
            <div className="ml-auto flex items-center gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                作者 {post.authorName || "未知玩家"}
              </span>
              <HallShareButton post={post} />
            </div>
          </div>

          <section aria-label="评论列表" className="space-y-2">
            <h3 className="font-display text-xs font-semibold uppercase tracking-[0.18em] text-ink">
              评论 {comments.length > 0 ? `· ${comments.length}` : ""}
            </h3>

            {comments.length === 0 ? (
              <p className="border border-dashed border-line/80 bg-void/40 px-3 py-6 text-center text-[12px] text-muted">
                还没有人评论，抢个沙发把需求聊清楚。
              </p>
            ) : (
              <ul className="space-y-2">
                {comments.map((comment) => (
                  <li
                    key={comment.id}
                    className="flex gap-2 border border-line/70 bg-void/40 p-2.5"
                  >
                    <MemberAvatar
                      name={comment.username || "玩家"}
                      avatarUrl={comment.avatarUrl}
                      className="h-7 w-7 text-[12px]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-display text-[12px] font-semibold uppercase tracking-[0.08em] text-ink">
                          {comment.username || "玩家"}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                          {fromNow(comment.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted">
                        {comment.body}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {token ? (
            <div className="space-y-2">
              <Textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="聊两句：缺什么位置、什么时候能打……"
                maxLength={COMMENT_MAX}
                className="min-h-20"
                aria-label="评论内容"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                  {draft.trim().length} / {COMMENT_MAX}
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={commentMutation.isPending || draft.trim().length === 0}
                  onClick={submitComment}
                >
                  {commentMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  发表评论
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 border border-line/70 bg-void/40 p-2.5">
              <LogIn className="h-3.5 w-3.5 text-ember" />
              <p className="text-[12px] text-muted">登录后才能点赞和评论</p>
              <Link to="/login" className="ml-auto" onClick={() => onOpenChange(false)}>
                <Button size="sm" variant="secondary">
                  去登录
                </Button>
              </Link>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

export default PostDetailDialog;
