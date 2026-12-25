import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Newspaper, Pin, RefreshCw, Signal } from "lucide-react";

import { Seo } from "@/components/Seo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, PageHeader, SectionTitle, Stat } from "@/components/hud";
import { CountUp } from "@/components/fx/CountUp";
import { NewsFilters, type NewsTagCount } from "@/features/news/NewsFilters";
import {
  NewsCard,
  NewsCardSkeleton,
  PinnedNewsCard,
  PinnedNewsSkeleton,
  formatNewsDay,
  formatNewsTime,
  newsTags,
  type NewsListResponse,
} from "@/features/news/NewsCard";
import { api, qk } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { NewsPost } from "@/lib/types";
import { Pagination } from "@/components/Pagination";

/**
 * 波 P103：每页 50 篇（分页条的 pageSize），offset 由 1-based 页码换算。
 * 关键词仍在本地过滤（接口不支持 q），只过滤当前页。
 */
const LIST_LIMIT = 50;

function publishedAtOf(post: NewsPost): number {
  const raw = post.publishedAt ?? post.createdAt;
  const time = new Date(raw).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/** 右栏：最新发布 + 标签分布，给置顶大卡配一块同高的情报面板。 */
function NewsRail({
  latest,
  tags,
  activeTag,
  onTagChange,
}: {
  latest: NewsPost[];
  tags: NewsTagCount[];
  activeTag: string;
  onTagChange: (tag: string) => void;
}) {
  const { t } = useTranslation();
  const maxCount = tags.reduce((max, item) => Math.max(max, item.count), 0) || 1;

  return (
    <div className="flex h-full flex-col gap-3">
      <Card className="p-4">
        <div className="flex items-center justify-between border-b border-line/60 pb-2">
          <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-white">
            {t("news.latest", "最新发布")}
          </span>
          <span className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">LATEST</span>
        </div>
        <ul className="mt-1 divide-y divide-line/40">
          {latest.length === 0 ? (
            <li className="py-6 text-center text-xs text-muted">暂无发布记录</li>
          ) : (
            latest.map((post) => (
              <li key={post.id}>
                <Link to={`/news/${post.slug}`} className="group block py-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] tracking-[0.14em] text-ember/80">
                      {formatNewsDay(post.publishedAt ?? post.createdAt)}
                    </span>
                    <span className="h-px flex-1 bg-line/60" />
                    <span className="font-mono text-[11px] tracking-[0.12em] text-muted/70">
                      {formatNewsTime(post.publishedAt ?? post.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink transition-colors group-hover:text-ember">
                    {post.title}
                  </p>
                </Link>
              </li>
            ))
          )}
        </ul>
      </Card>

      <Card className="flex-1 p-4">
        <div className="flex items-center justify-between border-b border-line/60 pb-2">
          <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-white">
            {t("news.topics", "标签雷达")}
          </span>
          <Signal className="h-3.5 w-3.5 text-ion" />
        </div>
        <div className="mt-2 space-y-1.5">
          {tags.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted">还没有打标签的情报</p>
          ) : (
            tags.slice(0, 6).map((item) => {
              const active = activeTag === item.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => onTagChange(active ? "" : item.tag)}
                  aria-pressed={active}
                  className={cn(
                    "group block w-full text-left",
                    active ? "text-ember" : "text-muted hover:text-ink",
                  )}
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[12px] tracking-[0.12em]">
                    <span className="truncate">{item.tag}</span>
                    <span className={cn("shrink-0 tabular-nums", active ? "text-ember" : "text-muted/70")}>
                      {item.count}
                    </span>
                  </div>
                  <div className="mt-1 h-1 w-full overflow-hidden bg-white/[0.06]">
                    <div
                      className={cn(
                        "h-full transition-all duration-500",
                        active ? "bg-ember" : "bg-ember/45 group-hover:bg-ember/70",
                      )}
                      style={{ width: `${Math.max(6, Math.round((item.count / maxCount) * 100))}%` }}
                    />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </Card>
    </div>
  );
}

export default function News() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  // 标签与关键词都能从 /news?tag=xxx&q=yyy 恢复，分享/刷新不丢筛选。
  const [activeTag, setActiveTag] = useState(() => searchParams.get("tag") ?? "");
  const [keyword, setKeyword] = useState(() => searchParams.get("q") ?? "");
  const syncedFilterRef = useRef(`${activeTag}|${keyword}`);
  // 波 P103：列表分页态。page 是 1-based（Pagination 的契约）；
  // 标签或关键词一变就回第 1 页，免得筛出来的结果落在上一页的区间里。
  const [page, setPage] = useState(1);
  const listRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setPage(1);
  }, [activeTag, keyword]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const tag = activeTag.trim();
      const q = keyword.trim();
      const key = `${tag}|${q}`;
      if (syncedFilterRef.current === key) return;
      syncedFilterRef.current = key;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (tag) next.set("tag", tag);
          else next.delete("tag");
          if (q) next.set("q", q);
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [activeTag, keyword, setSearchParams]);

  // 波 P103：列表带 limit/offset 取真分页；queryKey 带 page，每页各自缓存。
  const listQuery = useQuery({
    queryKey: [...qk.news(activeTag || undefined), page],
    queryFn: () =>
      api.get<NewsListResponse>(
        `/news?limit=${LIST_LIMIT}&offset=${(page - 1) * LIST_LIMIT}${
          activeTag ? `&tag=${encodeURIComponent(activeTag)}` : ""
        }`,
      ),
  });

  // 波 P103：未筛选快照——标签雷达、最新发布、页头统计都不跟着当前页归零。
  // 未筛选的第 1 页列表本身就是这份数据，所以那一种情况由 enabled 挡掉，不白发请求。
  const overviewActive = activeTag !== "" || page > 1;
  const overviewQuery = useQuery({
    queryKey: qk.news(),
    queryFn: () => api.get<NewsListResponse>(`/news?limit=${LIST_LIMIT}`),
    enabled: overviewActive,
  });

  const items = listQuery.data?.items ?? [];
  // 后端回的真总数（分页条用它算页数，不是本页条数）。
  const pageTotal = listQuery.data?.total ?? 0;
  const overviewItems = overviewActive ? (overviewQuery.data?.items ?? []) : items;
  const statsReady = overviewActive ? overviewQuery.isSuccess : listQuery.isSuccess;

  const publishedCount = overviewActive ? (overviewQuery.data?.total ?? 0) : pageTotal;
  const pinnedCount = overviewItems.filter((post) => post.pinned).length;

  const tagMap = new Map<string, number>();
  for (const post of overviewItems) {
    for (const tag of newsTags(post)) tagMap.set(tag, (tagMap.get(tag) ?? 0) + 1);
  }
  const tagCounts: NewsTagCount[] = [...tagMap.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"))
    .slice(0, 12);

  const latest = [...overviewItems].sort((a, b) => publishedAtOf(b) - publishedAtOf(a)).slice(0, 5);

  const normalizedKeyword = keyword.trim().toLowerCase();
  const filtered = normalizedKeyword
    ? items.filter((post) =>
        [post.title, post.summary, post.authorName, post.slug, ...newsTags(post)]
          .join(" ")
          .toLowerCase()
          .includes(normalizedKeyword),
      )
    : items;

  // 波 P103：置顶大卡只在第 1 页出现（后端置顶优先，第 1 页才带得到它）。
  const featured = page === 1 ? (filtered.find((post) => post.pinned) ?? null) : null;
  const rest = featured ? filtered.filter((post) => post.id !== featured.id) : filtered;

  // 波 P103：翻页后滚回归档区顶部。
  const changePage = (next: number) => {
    setPage(next);
    window.requestAnimationFrame(() => {
      listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const jsonLd = useMemo(
    () => ({
      "@context": "https://schema.org",
      "@type": "Blog",
      name: `ApexNexus ${t("news.title", "作战资讯")}`,
      description: t("news.subtitle", "赛事预告、版本动态与社区规则，由官方裁判组发布。"),
      inLanguage: "zh-CN",
    }),
    [t],
  );

  return (
    <>
      <Seo
        title={t("news.title", "作战资讯")}
        description={t("news.subtitle", "赛事预告、版本动态与社区规则，由官方裁判组发布。")}
        canonicalPath="/news"
        jsonLd={jsonLd}
      />

      <div className="space-y-5">
        <PageHeader
          eyebrow="OPS BRIEFING"
          title={t("news.title", "作战资讯")}
          description={t("news.subtitle", "赛事预告、版本动态与社区规则，由官方裁判组发布。")}
          actions={
            <div className="flex items-end gap-2">
              <div className="grid grid-cols-2 gap-px border border-line/60 bg-line/30">
                <div className="bg-void/60 px-4 py-2.5">
                  <Stat
                    className="border-l-0 pl-0"
                    label={t("news.published", "已发布")}
                    value={statsReady ? <CountUp to={publishedCount} duration={900} /> : "—"}
                    suffix="篇"
                    accent="ember"
                  />
                </div>
                <div className="bg-void/60 px-4 py-2.5">
                  <Stat
                    className="border-l-0 pl-0"
                    label={t("news.pinnedCount", "置顶")}
                    value={statsReady ? <CountUp to={pinnedCount} duration={900} /> : "—"}
                    suffix="条"
                    accent="flare"
                  />
                </div>
              </div>
              <Button
                variant="secondary"
                size="icon"
                aria-label={t("news.refresh", "刷新资讯")}
                onClick={() => {
                  void listQuery.refetch();
                  if (overviewActive) void overviewQuery.refetch();
                }}
                disabled={listQuery.isFetching}
              >
                <RefreshCw className={cn("h-4 w-4", listQuery.isFetching && "animate-spin")} />
              </Button>
            </div>
          }
        />

        <NewsFilters
          tags={tagCounts}
          activeTag={activeTag}
          onTagChange={setActiveTag}
          keyword={keyword}
          onKeywordChange={setKeyword}
          resultCount={normalizedKeyword ? filtered.length : pageTotal || filtered.length}
          loading={listQuery.isLoading || listQuery.isFetching}
        />

        {listQuery.isLoading ? (
          <div className="space-y-6">
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="lg:col-span-8">
                <PinnedNewsSkeleton />
              </div>
              <div className="hidden gap-3 lg:col-span-4 lg:flex lg:flex-col">
                <div className="h-64 animate-pulse border border-line/80 bg-panel/60" />
                <div className="flex-1 animate-pulse border border-line/80 bg-panel/60" />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, index) => (
                <NewsCardSkeleton key={index} />
              ))}
            </div>
          </div>
        ) : listQuery.isError ? (
          <EmptyState
            icon={<Signal className="h-8 w-8" />}
            title={t("news.errorTitle", "情报链路中断")}
            description={(listQuery.error as Error)?.message || "没能取到资讯列表，稍后重试一次。"}
            action={
              <Button variant="secondary" size="sm" onClick={() => void listQuery.refetch()}>
                {t("common.retry", "重试")}
              </Button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Newspaper className="h-8 w-8" />}
            title={
              normalizedKeyword
                ? t("news.noMatch", "没有匹配的情报")
                : activeTag
                  ? t("news.emptyTag", "这个标签下还没有情报")
                  : t("news.empty", "还没有发布的资讯")
            }
            description={
              normalizedKeyword
                ? "换个关键词，或清空搜索查看全部情报。"
                : activeTag
                  ? "切回全部频道，或换一个标签查看。"
                  : "裁判组发布第一篇情报后，这里会立刻出现。"
            }
            action={
              normalizedKeyword || activeTag ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setKeyword("");
                    setActiveTag("");
                  }}
                >
                  {t("news.resetFilters", "清空筛选")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-6">
            {featured ? (
              <div className="grid items-stretch gap-4 lg:grid-cols-12">
                <PinnedNewsCard post={featured} className="lg:col-span-8" />
                <div className="lg:col-span-4">
                  <NewsRail
                    latest={latest}
                    tags={tagCounts}
                    activeTag={activeTag}
                    onTagChange={setActiveTag}
                  />
                </div>
              </div>
            ) : null}

            <section className="space-y-3" ref={listRef}>
              <SectionTitle
                index="// ARCHIVE"
                title={t("news.archive", "情报归档")}
                hint={
                  normalizedKeyword
                    ? `关键词「${keyword.trim()}」命中 ${rest.length} 条`
                    : pageTotal > LIST_LIMIT
                      ? `第 ${page} 页 · 本页 ${items.length} 条 · 共 ${pageTotal} 条`
                      : `共 ${rest.length} 条 · 置顶优先，其余按发布时间倒序`
                }
                action={
                  <span className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                    <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ember" />
                    {activeTag || t("common.all", "全部")}
                  </span>
                }
              />

              {rest.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 border border-dashed border-line/80 bg-black/20 px-6 py-12 text-center">
                  <p className="font-display text-base tracking-wide text-ink">
                    {t("news.onlyPinned", "这条情报就是当前唯一的置顶内容")}
                  </p>
                  <p className="text-xs text-muted">清空筛选可以查看全部已发布资讯。</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-1"
                    onClick={() => {
                      setKeyword("");
                      setActiveTag("");
                    }}
                  >
                    {t("news.resetFilters", "清空筛选")}
                  </Button>
                </div>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {rest.map((post) => (
                      <NewsCard key={post.id} post={post} />
                    ))}
                  </div>

                  {/* 波 P103：资讯分页条——total 用后端真总数，不再堆成一长串 */}
                  <Pagination
                    page={page}
                    total={pageTotal}
                    pageSize={LIST_LIMIT}
                    onChange={changePage}
                    totalLabel={`${pageTotal} 篇`}
                  />
                </>
              )}
            </section>

            <div className="flex items-center gap-3 pt-1 font-mono text-[12px] uppercase tracking-[0.28em] text-muted/70">
              <span className="h-px flex-1 bg-line/60" />
              <Pin className="h-3 w-3" />
              ARCHIVE END · 归档结束
              <span className="h-px flex-1 bg-line/60" />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3 text-[12px] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <ChevronRight className="h-3 w-3 text-ember" />
                想第一时间拿到赛程与版本情报？
              </span>
              <Link
                to="/calendar"
                className="inline-flex items-center gap-1 font-display text-[12px] uppercase tracking-[0.18em] text-ember transition-colors hover:text-flare"
              >
                查看作战日历
                <ChevronRight className="h-3 w-3" />
              </Link>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
