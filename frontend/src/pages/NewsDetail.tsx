import { useEffect, useMemo, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Pin,
  RefreshCw,
  UserRound,
} from "lucide-react";

import { Seo } from "@/components/Seo";
import { ShareMenu } from "@/components/share/ShareMenu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, SectionTitle } from "@/components/hud";
import { NewsBody } from "@/features/news/NewsBody";
import {
  NewsCard,
  NewsCardSkeleton,
  NewsCover,
  formatNewsDateTime,
  newsCover,
  newsFallbackCover,
  newsSummary,
  newsTags,
  readingMinutes,
  type NewsListResponse,
} from "@/features/news/NewsCard";
import { ApiError, api, qk } from "@/lib/api";
import type { NewsPost } from "@/lib/types";

export default function NewsDetail() {
  const { slug = "" } = useParams<{ slug: string }>();
  const { t } = useTranslation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [slug]);

  const detailQuery = useQuery({
    queryKey: qk.newsDetail(slug),
    queryFn: () => api.get<NewsPost>(`/news/${encodeURIComponent(slug)}`),
    enabled: slug.length > 0,
    retry: (failureCount, error) => {
      // 404 / 410 这类业务错误重试没有意义，直接交给错误态。
      if (error instanceof ApiError && error.status < 500) return false;
      return failureCount < 2;
    },
  });

  const post = detailQuery.data ?? null;
  const tags = post ? newsTags(post) : [];
  const primaryTag = tags[0] ?? "";

  // 相关资讯：先按主标签取列表，不足 3 条时再补一份最新列表。
  const relatedQuery = useQuery({
    queryKey: ["news", "related", primaryTag || "all"],
    queryFn: () =>
      api.get<NewsListResponse>(
        `/news?limit=12${primaryTag ? `&tag=${encodeURIComponent(primaryTag)}` : ""}`,
      ),
    enabled: Boolean(post) && primaryTag !== "",
  });

  const tagPool = (relatedQuery.data?.items ?? []).filter((item) => item.slug !== post?.slug);
  const needLatest = primaryTag === "" || (relatedQuery.isFetched && tagPool.length < 3);

  const latestQuery = useQuery({
    queryKey: ["news", "related", "all"],
    queryFn: () => api.get<NewsListResponse>("/news?limit=12"),
    enabled: Boolean(post) && needLatest,
  });

  const related = useMemo(() => {
    const seen = new Set<string>();
    const out: NewsPost[] = [];
    const take = (list: NewsPost[]) => {
      for (const item of list) {
        if (out.length >= 3) return;
        if (!post || item.slug === post.slug || seen.has(item.slug)) continue;
        seen.add(item.slug);
        out.push(item);
      }
    };
    if (post) {
      take(relatedQuery.data?.items ?? []);
      take(latestQuery.data?.items ?? []);
    }
    return out;
  }, [post, relatedQuery.data, latestQuery.data]);

  const jsonLd = useMemo(() => {
    if (!post) return null;
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    return {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: post.title,
      description: newsSummary(post),
      image: [post.coverUrl || newsCover(post)],
      datePublished: post.publishedAt ?? post.createdAt,
      dateModified: post.updatedAt,
      articleSection: primaryTag || undefined,
      keywords: tags.join(", ") || undefined,
      author: {
        "@type": "Person",
        name: post.authorName || "ApexNexus 编辑部",
      },
      publisher: {
        "@type": "Organization",
        name: "ApexNexus",
        logo: {
          "@type": "ImageObject",
          url: `${origin}/assets/brand/app-icon-512.png`,
        },
      },
      mainEntityOfPage: {
        "@type": "WebPage",
        "@id": `${origin}/news/${post.slug}`,
      },
    };
  }, [post, primaryTag, tags]);

  const seo = (
    <Seo
      title={post ? post.title : t("news.title", "作战资讯")}
      description={
        post
          ? newsSummary(post)
          : t("news.subtitle", "赛事预告、版本动态与社区规则，由官方裁判组发布。")
      }
      image={post ? post.coverUrl || newsCover(post) : undefined}
      type="article"
      canonicalPath={post ? `/news/${post.slug}` : "/news"}
      jsonLd={post ? jsonLd : null}
    />
  );

  if (!slug) {
    return (
      <>
        {seo}
        <EmptyState
          icon={<AlertTriangle className="h-8 w-8" />}
          title={t("news.invalidSlug", "资讯地址无效")}
          description="链接里缺少资讯标识，请从资讯列表重新进入。"
          action={
            <Link to="/news">
              <Button variant="secondary">返回资讯列表</Button>
            </Link>
          }
        />
      </>
    );
  }

  if (detailQuery.isLoading) {
    return (
      <>
        {seo}
        <div className="space-y-5">
          <div className="h-3 w-28 animate-pulse bg-white/5" />
          <div className="space-y-3">
            <div className="h-9 w-4/5 animate-pulse bg-white/5" />
            <div className="h-9 w-2/3 animate-pulse bg-white/5" />
            <div className="h-3 w-full max-w-2xl animate-pulse bg-white/5" />
          </div>
          <div className="grid items-start gap-5 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-8">
              <div className="aspect-video w-full animate-pulse border border-line/60 bg-panel/50" />
              <div className="h-64 w-full animate-pulse border border-line/60 bg-panel/50" />
            </div>
            <div className="space-y-3 lg:col-span-4">
              <div className="h-56 animate-pulse border border-line/60 bg-panel/50" />
              <div className="h-24 animate-pulse border border-line/60 bg-panel/50" />
            </div>
          </div>
        </div>
      </>
    );
  }

  if (detailQuery.isError || !post) {
    const notFound = detailQuery.error instanceof ApiError && detailQuery.error.status === 404;
    return (
      <>
        {seo}
        <EmptyState
          icon={<AlertTriangle className="h-8 w-8" />}
          title={notFound ? t("news.notFound", "这篇情报不存在") : t("news.detailError", "情报读取失败")}
          description={
            notFound
              ? "它可能还没发布，或者已经被裁判组下架。去资讯列表看看别的情报吧。"
              : (detailQuery.error as Error)?.message || "网络或服务异常，稍后重试一次。"
          }
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Link to="/news">
                <Button variant="secondary">
                  <ChevronLeft className="h-4 w-4" />
                  返回资讯列表
                </Button>
              </Link>
              {notFound ? null : (
                <Button onClick={() => void detailQuery.refetch()}>
                  <RefreshCw className="h-4 w-4" />
                  {t("common.retry", "重试")}
                </Button>
              )}
            </div>
          }
        />
      </>
    );
  }

  const shareUrl =
    typeof window === "undefined" ? undefined : `${window.location.origin}/news/${post.slug}`;
  const words = post.body.replace(/\s+/g, "").length;

  const content: ReactNode = (
    <div className="space-y-6">
      {/* 操作条 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/news"
          className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.25em] text-muted transition-colors hover:text-ember"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          资讯列表
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {post.pinned ? (
            <Badge tone="ember" className="gap-1">
              <Pin className="h-2.5 w-2.5" />
              {t("news.pinned", "置顶")}
            </Badge>
          ) : null}
          <span className="font-mono text-[10px] tracking-[0.16em] text-muted">
            {readingMinutes(post.body)} 分钟阅读 · {words} 字
          </span>
          <ShareMenu title={post.title} text={newsSummary(post)} url={shareUrl} />
        </div>
      </div>

      {/* 标题区 */}
      <header className="relative border-b border-line/70 pb-5">
        <div className="pointer-events-none absolute inset-0 hud-grid opacity-20 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.35em] text-ember">
            <span className="h-px w-8 bg-ember/80" />
            OPS BRIEFING / {primaryTag || "GENERAL"}
          </div>

          <h1 className="mt-3 max-w-4xl font-display text-3xl font-bold leading-[1.12] tracking-[0.01em] text-white sm:text-4xl lg:text-[44px]">
            {post.title}
          </h1>

          {newsSummary(post) ? (
            <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">{newsSummary(post)}</p>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11px] tracking-[0.1em] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <UserRound className="h-3.5 w-3.5 text-ember" />
              {post.authorName || "编辑部"}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-flare" />
              {t("news.publishedAt", "发布于")} {formatNewsDateTime(post.publishedAt ?? post.createdAt)}
            </span>
            {tags.length > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-ion" />
                {tags.length} 个标签
              </span>
            ) : null}
          </div>
        </div>
      </header>

      {/* 12 栏：正文 8 + 侧栏 4 */}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <NewsCover
            src={newsCover(post)}
            fallback={newsFallbackCover(post)}
            alt={post.title}
            className="hud-frame clip-notch-sm aspect-video w-full border border-line/80"
            imgClassName="opacity-95"
          >
            <div className="absolute inset-0 bg-gradient-to-t from-void/75 via-void/5 to-transparent" />
            <div className="scanline absolute inset-0 opacity-40" />
            <div className="absolute inset-x-3 bottom-3 z-10 flex items-center justify-between gap-2 font-mono text-[9px] uppercase tracking-[0.24em] text-white/70">
              <span>COVER · {post.slug}</span>
              <span>{formatNewsDateTime(post.publishedAt ?? post.createdAt)}</span>
            </div>
          </NewsCover>

          <Card className="p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-line/60 pb-2">
              <span className="font-display text-xs font-semibold uppercase tracking-[0.24em] text-muted">
                BODY / 正文
              </span>
              <span className="font-mono text-[10px] tracking-[0.14em] text-muted/80">
                {words} 字 · {readingMinutes(post.body)} 分钟
              </span>
            </div>
            <NewsBody body={post.body} />
          </Card>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/60 pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.length === 0 ? (
                <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/70">
                  未打标签
                </span>
              ) : (
                tags.map((tag) => (
                  <Link
                    key={tag}
                    to="/news"
                    className="border border-line/70 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] tracking-[0.1em] text-muted transition-colors hover:border-ember/50 hover:text-ember"
                  >
                    #{tag}
                  </Link>
                ))
              )}
            </div>
            <Link
              to="/news"
              className="inline-flex items-center gap-1 font-display text-[11px] uppercase tracking-[0.18em] text-ember transition-colors hover:text-flare"
            >
              更多情报
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <aside className="min-w-0 space-y-3 lg:col-span-4 lg:sticky lg:top-20">
          <Card className="p-4">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
                文章档案
              </div>
              <Badge tone={post.status === "published" ? "success" : "muted"}>
                {post.status === "published" ? "已发布" : "草稿"}
              </Badge>
            </div>
            <dl className="mt-2 divide-y divide-line/40 text-xs">
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">作者</dt>
                <dd className="truncate font-display text-sm tracking-wide text-ink">
                  {post.authorName || "编辑部"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">发布时间</dt>
                <dd className="font-mono text-[11px] tabular-nums text-ink">
                  {formatNewsDateTime(post.publishedAt ?? post.createdAt)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">最后更新</dt>
                <dd className="font-mono text-[11px] tabular-nums text-ink">
                  {formatNewsDateTime(post.updatedAt)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">主频道</dt>
                <dd className="font-display text-sm tracking-wide text-ink">
                  {primaryTag || "综合"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">篇幅</dt>
                <dd className="font-mono text-[11px] tabular-nums text-ink">
                  {words} 字 / {readingMinutes(post.body)} 分钟
                </dd>
              </div>
            </dl>
          </Card>

          <Card className="p-4">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
                分享情报
              </div>
              <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-ion">SHARE</span>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-muted">
              把这篇情报丢进队伍群，开赛前让三个人都看到。
            </p>
            <div className="mt-3 flex items-center gap-2">
              <ShareMenu
                title={post.title}
                text={newsSummary(post)}
                url={shareUrl}
                className="flex-1 [&>button]:w-full"
              />
              <Link to="/news" className="flex-1">
                <Button variant="secondary" size="sm" className="w-full">
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回列表
                </Button>
              </Link>
            </div>
          </Card>
        </aside>
      </div>

      {/* 相关资讯 */}
      <section className="space-y-3 border-t border-line/70 pt-5">
        <SectionTitle
          index="// RELATED"
          title={t("news.related", "相关资讯")}
          hint={primaryTag ? `同标签「${primaryTag}」的其它情报` : "更多作战情报"}
          action={
            <Link
              to="/news"
              className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              {t("common.viewAll", "查看全部")}
              <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        {related.length === 0 ? (
          relatedQuery.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, index) => (
                <NewsCardSkeleton key={index} compact />
              ))}
            </div>
          ) : (
            <p className="border border-dashed border-line/80 bg-black/20 px-4 py-6 text-center text-xs text-muted">
              暂时没有同频道的其它情报，去资讯列表翻翻归档。
            </p>
          )
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((item) => (
              <NewsCard key={item.id} post={item} compact />
            ))}
          </div>
        )}
      </section>
    </div>
  );

  return (
    <>
      {seo}
      {content}
    </>
  );
}
