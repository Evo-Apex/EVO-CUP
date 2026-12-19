import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Pin } from "lucide-react";

import { SectionTitle } from "@/components/hud";
import { api, qk } from "@/lib/api";
import {
  formatNewsDay,
  formatNewsTime,
  newsTags,
  type NewsListResponse,
} from "@/features/news/NewsCard";

/**
 * 战情资讯条（波 P8）：资讯页合并进作战日历后的底部区块。
 *
 * 只摆「最新 8 条」的紧凑行列表——完整筛选、置顶大卡、标签雷达留在 /news 页，
 * 这里是日历看完档期后的顺路一瞥，不抢作战日历的版面。
 */
export function NewsSection() {
  const listQuery = useQuery({
    queryKey: qk.news("section"),
    queryFn: () => api.get<NewsListResponse>(`/news?limit=8`),
    staleTime: 60_000,
  });

  const items = listQuery.data?.items ?? [];

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line/60 pb-3">
        <SectionTitle
          title="最新战报与公告"
          hint="NEWS FEED / 战情资讯"
          action={
            <Link
              to="/news"
              className="inline-flex items-center gap-1 font-display text-[12px] uppercase tracking-[0.18em] text-ember transition-colors hover:text-flare"
            >
              全部资讯
              <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />
      </div>

      {items.length === 0 ? (
        <div className="mt-6 border border-line/50 bg-void/50 px-4 py-10 text-center text-[13px] text-muted">
          {listQuery.isFetching ? "资讯装载中…" : "还没有发布记录，去后台写一条吧。"}
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-line/40 border border-line/50 bg-void/50">
          {items.map((post) => {
            const tags = newsTags(post);
            const pinned = Boolean(post.pinned);
            return (
              <li key={post.id}>
                <Link to={`/news/${post.slug}`} className="group block px-4 py-3 transition-colors hover:bg-line/20">
                  <div className="flex items-center gap-2.5">
                    {pinned ? <Pin className="h-3 w-3 shrink-0 text-flare" /> : null}
                    <span className="font-mono text-[11px] tracking-[0.14em] text-ember/80">
                      {formatNewsDay(post.publishedAt ?? post.createdAt)}
                    </span>
                    <span className="font-mono text-[11px] tracking-[0.12em] text-muted/70">
                      {formatNewsTime(post.publishedAt ?? post.createdAt)}
                    </span>
                    <span className="h-px flex-1 bg-line/60" />
                    {tags.slice(0, 2).map((tag) => (
                      <span
                        key={tag}
                        className="border border-line/60 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted/80"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink transition-colors group-hover:text-ember">
                    {post.title}
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default NewsSection;