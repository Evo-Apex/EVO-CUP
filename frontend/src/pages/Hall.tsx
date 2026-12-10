import { LogIn, Plus, RefreshCw, Share2, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { GradientText } from "@/components/fx/GradientText";
import { EmptyState } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { CreatePostDialog } from "@/features/hall/CreatePostDialog";
import { HallCard, HallCardSkeleton } from "@/features/hall/HallCard";
import { EMPTY_FILTER, HallFilters, isFilterDirty, type HallFilterState } from "@/features/hall/HallFilters";
import { LftStrip } from "@/features/hall/LftStrip";
import { hallBoardUrl, shareLink } from "@/features/hall/HallShare";
import { POST_TYPES, postTypeMeta } from "@/features/hall/meta";
import { PostDetailDialog } from "@/features/hall/PostDetailDialog";
import { useHallLike, useHallList, useQueryErrorToast } from "@/features/hall/hooks";
import type { HallPost, HallPostType } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/** 每个分类的空态文案：空列表时告诉用户下一步能干嘛，而不是只丢一句「暂无数据」。 */
const EMPTY_COPY: Record<HallPostType, { title: string; description: string }> = {
  recruit: {
    title: "还没有战队在招募",
    description: "换个位置或清空筛选再看看；缺人的队长也可以自己发一条招募帖。",
  },
  lfg: {
    title: "还没有人在求组",
    description: "自由人市场也在挂牌，或者直接在这里发一条求组帖，让队长主动来找你。",
  },
  clip: {
    title: "还没有素材帖",
    description: "有高光集锦就贴 YouTube 或 B 站链接，会自动生成外链卡。",
  },
};

export default function Hall() {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);

  const [searchParams, setSearchParams] = useSearchParams();
  const initialType = searchParams.get("type");
  const [type, setType] = useState<HallPostType>(
    initialType === "lfg" || initialType === "clip" || initialType === "recruit" ? initialType : "recruit",
  );
  const [filters, setFilters] = useState<HallFilterState>(EMPTY_FILTER);
  const [rankTerm, setRankTerm] = useState("");
  const [queryTerm, setQueryTerm] = useState("");
  const [createOpen, setCreateOpen] = useState(false);

  // 输入保持即时反馈，请求按 350/400ms 防抖发出，避免每敲一个字打一次接口。
  useEffect(() => {
    const timer = window.setTimeout(() => setRankTerm(filters.rank.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [filters.rank]);

  useEffect(() => {
    const timer = window.setTimeout(() => setQueryTerm(filters.q.trim()), 400);
    return () => window.clearTimeout(timer);
  }, [filters.q]);

  const listQuery = useHallList({
    type,
    role: filters.role === "all" ? undefined : filters.role,
    rank: rankTerm.length > 0 ? rankTerm : undefined,
    q: queryTerm.length > 0 ? queryTerm : undefined,
  });

  useQueryErrorToast(
    listQuery.isError,
    listQuery.isError ? (listQuery.error as Error).message : undefined,
    "大厅加载失败",
  );

  const likeMutation = useHallLike();
  const list = listQuery.data?.items ?? [];
  const meta = postTypeMeta(type);
  const dirty = isFilterDirty(filters);

  const totalLikes = useMemo(
    () => list.reduce((sum, post) => sum + (post.likes ?? 0), 0),
    [list],
  );

  // 详情弹窗用 `?post=` 承载：分享链接、刷新、前进后退都能回到同一条帖子。
  const activeId = searchParams.get("post") ?? "";
  const openPost = (id: string) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("post", id);
      return next;
    });
  };
  const closePost = () => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("post");
        return next;
      },
      { replace: true },
    );
  };

  const handleLike = (post: HallPost) => {
    if (!token) {
      toast.error("登录后才能点赞");
      return;
    }
    likeMutation.mutate({ id: post.id, liked: !post.liked });
  };

  const handleCreated = (post: HallPost) => {
    toast.success("发布成功，大厅里已经能看到这条帖子");
    if (post.type) setType(post.type);
  };

  const empty = EMPTY_COPY[type];

  return (
    <div className="space-y-6">
      {/* 页头 */}
      <header className="relative overflow-hidden border-b border-line/70 pb-6">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
              <span className="h-px w-8 bg-ember" />
              SQUAD HALL · 组队大厅
            </div>
            <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.03em] text-ink sm:text-5xl">
              <GradientText>组队大厅</GradientText>
            </h1>
            <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.3em] text-muted">
              SQUAD HALL
            </p>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
              找队友、找战队、晒精彩素材。招募帖写清空缺位与要求，求组帖亮出段位与定位，素材帖直接贴视频链接。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {token ? (
              <Button size="lg" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                发布帖子
              </Button>
            ) : (
              <Link to="/login">
                <Button size="lg">
                  <LogIn className="h-4 w-4" />
                  登录后发帖
                </Button>
              </Link>
            )}
            <Button
              size="lg"
              variant="secondary"
              onClick={() => void listQuery.refetch()}
              disabled={listQuery.isFetching}
            >
              <RefreshCw className={cn("h-4 w-4", listQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
            <Button
              size="lg"
              variant="secondary"
              onClick={() =>
                void shareLink({
                  title: "ApexNexus 组队大厅",
                  text: "找队友、找战队、晒精彩素材，都在这一个大厅里。",
                  url: hallBoardUrl(),
                })
              }
            >
              <Share2 className="h-4 w-4" />
              分享大厅
            </Button>
          </div>
        </div>

        <div className="relative mt-5 grid gap-px border border-line/60 bg-line/40 sm:grid-cols-3">
          <div className="bg-void/80 px-4 py-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">当前分类</div>
            <div className="mt-1 font-display text-lg font-semibold tracking-[0.06em] text-ink">
              {meta.label}
              <span className="ml-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                {meta.en}
              </span>
            </div>
          </div>
          <div className="bg-void/80 px-4 py-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">命中</div>
            <div className="mt-1 font-display text-lg font-semibold tabular-nums text-ember">
              {listQuery.isLoading ? "—" : `${list.length} 条`}
            </div>
          </div>
          <div className="bg-void/80 px-4 py-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">合计点赞</div>
            <div className="mt-1 font-display text-lg font-semibold tabular-nums text-ion">
              {listQuery.isLoading ? "—" : totalLikes}
            </div>
          </div>
        </div>
      </header>

      {!token ? (
        <div className="flex flex-wrap items-center gap-3 border border-line/80 bg-white/[0.03] p-4">
          <LogIn className="h-4 w-4 text-ember" />
          <p className="text-xs text-muted">
            当前为只读浏览。登录后可以发帖、点赞与评论。
          </p>
          <Link to="/login" className="ml-auto">
            <Button size="sm" variant="secondary">
              登录账号
            </Button>
          </Link>
        </div>
      ) : null}

      {/* 三 Tab：招募 / 求组 / 素材 */}
      <div className="grid gap-px border border-line/80 bg-line/40 sm:grid-cols-3" aria-label="大厅分类">
        {POST_TYPES.map((item) => {
          const active = type === item.value;
          return (
            <button
              key={item.value}
              type="button"
              aria-pressed={active}
              onClick={() => setType(item.value)}
              className={cn(
                "group relative flex items-center gap-3 px-4 py-3 text-left transition-colors",
                active ? "bg-panel/90" : "bg-void/70 hover:bg-panel/60",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "clip-notch-sm flex h-9 w-9 shrink-0 items-center justify-center border font-display text-sm",
                  active ? "border-ember/60 bg-ember/15 text-ember" : "border-line text-muted",
                )}
              >
                {item.glyph}
              </span>
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "font-display text-sm font-semibold uppercase tracking-[0.12em]",
                      active ? "text-ember" : "text-ink",
                    )}
                  >
                    {item.label}
                  </span>
                  <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted/70">
                    {item.en}
                  </span>
                </span>
                <span className="mt-0.5 block truncate text-[10px] leading-relaxed text-muted">
                  {item.hint}
                </span>
              </span>
              {active ? <span className="absolute inset-x-0 bottom-0 h-0.5 bg-ember" /> : null}
            </button>
          );
        })}
      </div>

      {/* 筛选：位置 / 段位 / 关键词 */}
      <HallFilters
        value={filters}
        onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
        onReset={() => setFilters(EMPTY_FILTER)}
        hitCount={list.length}
      />

      {/* 列表 */}
      {type === "lfg" ? <LftStrip /> : null}

      <section aria-label={`${meta.label}帖列表`}>
        {listQuery.isLoading ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <HallCardSkeleton />
            <HallCardSkeleton />
            <HallCardSkeleton />
            <HallCardSkeleton />
            <HallCardSkeleton />
            <HallCardSkeleton />
          </div>
        ) : listQuery.isError ? (
          <EmptyState
            title="大厅加载失败"
            description={(listQuery.error as Error).message}
            icon={<Users className="h-6 w-6" />}
            action={
              <Button variant="secondary" onClick={() => void listQuery.refetch()}>
                重新加载
              </Button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState
            title={dirty ? "没有符合筛选条件的帖子" : empty.title}
            description={
              dirty
                ? "放宽位置 / 段位 / 关键词，或者直接重置筛选看看全部内容。"
                : empty.description
            }
            icon={<Users className="h-6 w-6" />}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {dirty ? (
                  <Button variant="secondary" onClick={() => setFilters(EMPTY_FILTER)}>
                    重置筛选
                  </Button>
                ) : null}
                {token ? (
                  <Button onClick={() => setCreateOpen(true)}>
                    <Plus className="h-4 w-4" />
                    发布{meta.label}帖
                  </Button>
                ) : (
                  <Link to="/login">
                    <Button>登录后发帖</Button>
                  </Link>
                )}
              </div>
            }
          />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.22em] text-muted">
                <span className="h-px w-6 bg-ember/70" />
                {meta.en} · 共 {list.length} 条
                {listQuery.isFetching ? (
                  <span className="inline-flex items-center gap-1.5 text-ember">
                    <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ember" />
                    同步中
                  </span>
                ) : null}
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/70">
                点击卡片查看详情与评论
              </span>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {list.map((post) => (
                <HallCard
                  key={post.id}
                  post={post}
                  onOpen={openPost}
                  onLike={handleLike}
                  likePending={likeMutation.isPending && likeMutation.variables?.id === post.id}
                />
              ))}
            </div>
          </>
        )}
      </section>

      <CreatePostDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        presetType={type}
        user={user}
        onCreated={handleCreated}
      />

      <PostDetailDialog postId={activeId} open={activeId.length > 0} onOpenChange={(next) => {
        if (!next) closePost();
      }} />
    </div>
  );
}
