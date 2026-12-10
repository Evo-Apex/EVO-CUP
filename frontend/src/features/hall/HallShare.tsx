import { Share2 } from "lucide-react";
import type { MouseEvent } from "react";
import { toast } from "sonner";

import { postTypeMeta } from "@/features/hall/meta";
import { copyToClipboard } from "@/features/team/shared";
import type { HallPost } from "@/lib/types";
import { cn } from "@/lib/utils";

/** 大厅帖的分享地址：用 `?post=` 深链，打开就自动弹详情。 */
export function hallShareUrl(postId: string): string {
  if (typeof window === "undefined") return `/hall?post=${postId}`;
  return `${window.location.origin}/hall?post=${postId}`;
}

/** 大厅本身的分享地址。 */
export function hallBoardUrl(): string {
  if (typeof window === "undefined") return "/hall";
  return `${window.location.origin}/hall`;
}

/**
 * 分享的单一实现：能调起系统分享面板就用它，否则回落成「复制链接」。
 * 卡片、详情、页头都用它，保证三处的分享行为完全一致。
 */
export async function shareLink(payload: { title: string; text?: string; url: string }): Promise<void> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share(payload);
      return;
    } catch {
      // 用户主动取消：静默返回，不要退回复制，免得替用户做了没要求的事。
      return;
    }
  }

  const ok = await copyToClipboard(payload.url);
  if (ok) toast.success("链接已复制，发给队友吧");
  else toast.error("复制失败，请手动复制地址栏链接");
}

/**
 * 大厅专用分享按钮。卡片有 overflow-hidden，所以刻意不做下拉菜单，避免被裁掉。
 */
export function HallShareButton({
  post,
  compact = false,
  className,
}: {
  post: HallPost;
  compact?: boolean;
  className?: string;
}) {
  const meta = postTypeMeta(post.type);

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    // 卡片整体可点击，分享按钮不能顺带把详情弹出来。
    event.stopPropagation();
    event.preventDefault();

    void shareLink({
      title: post.title,
      text: `${post.authorName || "玩家"} 在组队大厅发布的${meta.label}帖：${post.title}`,
      url: hallShareUrl(post.id),
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={`分享帖子：${post.title}`}
      title="分享帖子"
      className={cn(
        "inline-flex items-center justify-center gap-1 border border-line/70 text-muted transition-colors hover:border-ember/40 hover:text-ember",
        compact ? "h-5 w-6" : "h-8 px-2.5",
        className,
      )}
    >
      <Share2 className="h-3 w-3" />
      {compact ? null : <span className="font-display text-[10px] uppercase tracking-[0.16em]">分享</span>}
    </button>
  );
}

export default HallShareButton;
