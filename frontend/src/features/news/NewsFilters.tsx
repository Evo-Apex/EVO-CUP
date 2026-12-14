import { useTranslation } from "react-i18next";
import { Search, SlidersHorizontal, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { cn } from "@/lib/utils";

export interface NewsTagCount {
  tag: string;
  count: number;
}

export interface NewsFiltersProps {
  tags: NewsTagCount[];
  activeTag: string;
  onTagChange: (tag: string) => void;
  keyword: string;
  onKeywordChange: (value: string) => void;
  /** 当前筛选后的条数，用于右下角计数。 */
  resultCount: number;
  loading?: boolean;
  className?: string;
}

/**
 * 资讯筛选条：标签频道 + 关键词搜索。
 * 顶在 sticky header 下方，负边距拉满内容区宽度，与赛事列表的密度一致。
 */
export function NewsFilters({
  tags,
  activeTag,
  onTagChange,
  keyword,
  onKeywordChange,
  resultCount,
  loading = false,
  className,
}: NewsFiltersProps) {
  const { t } = useTranslation();
  const hasQuery = activeTag !== "" || keyword.trim() !== "";

  const reset = () => {
    onTagChange("");
    onKeywordChange("");
  };

  return (
    <div
      className={cn(
        "z-30 -mx-4 border-y border-line/70 bg-void/90 backdrop-blur-md sm:-mx-6 md:sticky md:top-16 lg:-mx-10",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6 lg:px-10">
        <div className="flex max-w-full flex-wrap items-center gap-0.5 border border-line/70 bg-black/40 p-0.5">
          <button
            type="button"
            onClick={() => onTagChange("")}
            aria-pressed={activeTag === ""}
            className={cn(
              "px-2.5 py-1 font-display text-[13px] font-semibold uppercase tracking-[0.14em] transition-colors",
              activeTag === ""
                ? "bg-ember text-[color:var(--on-accent)]"
                : "text-muted hover:bg-white/5 hover:text-ink",
            )}
          >
            {t("common.all", "全部")}
          </button>
          {tags.map((item) => (
            <button
              key={item.tag}
              type="button"
              onClick={() => onTagChange(activeTag === item.tag ? "" : item.tag)}
              aria-pressed={activeTag === item.tag}
              className={cn(
                "inline-flex items-center gap-1 px-2.5 py-1 font-display text-[13px] font-semibold tracking-[0.08em] transition-colors",
                activeTag === item.tag
                  ? "bg-ember text-[color:var(--on-accent)]"
                  : "text-muted hover:bg-white/5 hover:text-ink",
              )}
            >
              {item.tag}
              <span
                className={cn(
                  "font-mono text-[11px] tabular-nums",
                  activeTag === item.tag ? "opacity-80" : "text-muted/70",
                )}
              >
                {item.count}
              </span>
            </button>
          ))}
        </div>

        <div className="relative w-full sm:ml-auto sm:w-60">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={keyword}
            onChange={(event) => onKeywordChange(event.target.value)}
            placeholder={t("news.searchPlaceholder", "搜索标题 / 摘要 / 标签…")}
            aria-label={t("news.search", "搜索资讯")}
            className={cn("h-8 pl-8 pr-8 text-xs", keyword ? "border-ember/50" : undefined)}
          />
          {keyword ? (
            <button
              type="button"
              onClick={() => onKeywordChange("")}
              aria-label="清空关键词"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted transition-colors hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        {hasQuery ? (
          <Button variant="ghost" size="sm" onClick={reset} className="h-8 px-2 text-[13px]">
            <X className="h-3.5 w-3.5" />
            {t("news.clearFilters", "清空")}
          </Button>
        ) : null}

        <div className="hidden items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted lg:flex">
          <SlidersHorizontal className="h-3 w-3" />
          {loading ? "同步中" : "筛选结果"}
          <span className="w-6 text-right tabular-nums text-ink">{loading ? "—" : resultCount}</span>
          <span className="text-muted/70">篇</span>
        </div>
      </div>
    </div>
  );
}

export default NewsFilters;
