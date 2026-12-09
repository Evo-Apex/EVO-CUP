import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArchiveRestore,
  FileText,
  Loader2,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import NewsEditor from "@/admin/components/NewsEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/form";
import { EmptyState } from "@/components/hud";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { NewsPost } from "@/lib/types";
import { cn } from "@/lib/utils";

type StatusFilter = "all" | "draft" | "published";

interface NewsListPayload {
  items?: NewsPost[];
  total?: number;
}

/**
 * 后台资讯列表。后端返回 { items, total }，这里同时兼容直接返回数组的形态，
 * 两种结构都不会把页面打空。
 */
async function fetchAdminNews(): Promise<NewsPost[]> {
  const payload = await api.get<NewsListPayload | NewsPost[]>("/admin/news?limit=100");
  if (Array.isArray(payload)) return payload;
  return payload?.items ?? [];
}

function StatusBadge({ status }: { status: NewsPost["status"] }) {
  return status === "published" ? (
    <Badge tone="success">已发布</Badge>
  ) : (
    <Badge tone="default">草稿</Badge>
  );
}

export default function News() {
  const queryClient = useQueryClient();

  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<NewsPost | null>(null);
  const [deleting, setDeleting] = useState<NewsPost | null>(null);
  const [pendingRow, setPendingRow] = useState("");

  const newsQuery = useQuery({
    queryKey: qk.admin("news"),
    queryFn: fetchAdminNews,
  });

  const posts = useMemo(() => newsQuery.data ?? [], [newsQuery.data]);

  const refreshLists = () => {
    void queryClient.invalidateQueries({ queryKey: qk.admin("news") });
    void queryClient.invalidateQueries({ queryKey: qk.news() });
  };

  const counts = useMemo(() => {
    let published = 0;
    let draft = 0;
    let pinned = 0;
    for (const post of posts) {
      if (post.status === "published") published += 1;
      else draft += 1;
      if (post.pinned) pinned += 1;
    }
    return { published, draft, pinned };
  }, [posts]);

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return posts.filter((post) => {
      if (statusFilter !== "all" && post.status !== statusFilter) return false;
      if (pinnedOnly && !post.pinned) return false;
      if (!needle) return true;
      return (
        post.title.toLowerCase().includes(needle) ||
        post.summary.toLowerCase().includes(needle) ||
        post.slug.toLowerCase().includes(needle) ||
        post.authorName.toLowerCase().includes(needle) ||
        post.tags.some((tag) => tag.toLowerCase().includes(needle))
      );
    });
  }, [posts, keyword, statusFilter, pinnedOnly]);

  const statusMutation = useMutation({
    mutationFn: (vars: { id: string; status: NewsPost["status"] }) =>
      api.patch<NewsPost>(`/admin/news/${vars.id}`, { status: vars.status }),
    onSuccess: (saved) => {
      toast.success(saved.status === "published" ? `《${saved.title}》已发布` : `《${saved.title}》已转为草稿`);
      refreshLists();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.del<void>(`/admin/news/${id}`),
    onSuccess: () => {
      toast.success("资讯已删除");
      setDeleting(null);
      refreshLists();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const openCreate = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const openEdit = (post: NewsPost) => {
    setEditing(post);
    setEditorOpen(true);
  };

  const toggleStatus = (post: NewsPost) => {
    const next: NewsPost["status"] = post.status === "published" ? "draft" : "published";
    setPendingRow(post.id);
    statusMutation.mutate(
      { id: post.id, status: next },
      { onSettled: () => setPendingRow("") },
    );
  };

  const resetFilters = () => {
    setKeyword("");
    setStatusFilter("all");
    setPinnedOnly(false);
  };

  const filtersActive = keyword.trim() !== "" || statusFilter !== "all" || pinnedOnly;
  const loading = newsQuery.isLoading;
  const error = newsQuery.isError ? (newsQuery.error as Error) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">NEWSROOM</div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">资讯管理</h1>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted">
            草稿对前台不可见；置顶优先展示。发布 / 转草稿即时生效。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="ember" className="gap-1.5">
            <FileText className="h-3 w-3" /> {posts.length} 篇
          </Badge>
          <Button variant="ghost" size="sm" onClick={refreshLists} disabled={newsQuery.isFetching}>
            <RefreshCw className={cn("h-3.5 w-3.5", newsQuery.isFetching && "animate-spin")} /> 刷新
          </Button>
          <Button size="sm" onClick={openCreate}>
            <Plus className="h-3.5 w-3.5" /> 新建资讯
          </Button>
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-line/70 bg-panel-2/40 px-3 py-3">
          <div className="min-w-0 flex-1 sm:max-w-xs">
            <Label htmlFor="news-search" className="mb-1 text-[10px]">
              搜索
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="news-search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="标题 / 摘要 / 标签 / 作者"
                className="h-9 pl-8 text-[12px]"
              />
            </div>
          </div>

          <div className="w-32">
            <Label htmlFor="news-status-filter" className="mb-1 text-[10px]">
              状态
            </Label>
            <Select
              id="news-status-filter"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
              className="h-9 text-[12px]"
            >
              <option value="all">全部</option>
              <option value="published">已发布</option>
              <option value="draft">草稿</option>
            </Select>
          </div>

          <Button
            type="button"
            variant={pinnedOnly ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={pinnedOnly}
            onClick={() => setPinnedOnly((prev) => !prev)}
            className="mb-0.5"
          >
            <Pin className={cn("h-3.5 w-3.5", pinnedOnly ? "text-ember" : "text-muted")} /> 只看置顶
          </Button>

          {filtersActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters} className="mb-0.5">
              清除筛选
            </Button>
          ) : null}

          <div className="mb-0.5 ml-auto flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
            <span>
              命中 <span className="text-ink">{filtered.length}</span> / {posts.length}
            </span>
            <span className="text-emerald-600 [[data-mode=dark]_&]:text-emerald-300">
              发布 {counts.published}
            </span>
            <span>草稿 {counts.draft}</span>
            <span>置顶 {counts.pinned}</span>
          </div>
        </div>

        {error ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 bg-ember/10 px-4 py-3 text-xs text-ember">
            <span className="inline-flex items-center gap-2">
              <TriangleAlert className="h-3.5 w-3.5" /> 资讯列表加载失败：{error.message}
            </span>
            <Button variant="outline" size="sm" onClick={() => void newsQuery.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" /> 重试
            </Button>
          </div>
        ) : null}

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                <th className="min-w-[260px] px-3 py-2 font-medium">标题</th>
                <th className="w-24 px-3 py-2 font-medium">状态</th>
                <th className="w-40 px-3 py-2 font-medium">发布时间</th>
                <th className="w-32 px-3 py-2 font-medium">作者</th>
                <th className="w-32 px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading
                ? [0, 1, 2, 3, 4].map((row) => (
                    <tr key={row} className="border-b border-line/40">
                      <td className="px-3 py-2.5" colSpan={5}>
                        <div className="h-8 animate-pulse bg-white/5" />
                      </td>
                    </tr>
                  ))
                : filtered.map((post) => {
                    const busy = pendingRow === post.id;
                    const published = post.status === "published";
                    return (
                      <tr
                        key={post.id}
                        className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]"
                      >
                        <td className="px-3 py-2.5">
                          <div className="flex items-start gap-2">
                            {post.pinned ? (
                              <Badge tone="ember" className="mt-0.5 shrink-0 gap-1">
                                <Pin className="h-2.5 w-2.5" /> 置顶
                              </Badge>
                            ) : null}
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="max-w-[420px] truncate font-display text-[13px] font-semibold text-ink">
                                  {post.title}
                                </span>
                                <span className="shrink-0 font-mono text-[10px] lowercase tracking-[0.08em] text-muted">
                                  /{post.slug}
                                </span>
                              </div>
                              {post.summary ? (
                                <p className="mt-0.5 max-w-[520px] truncate text-[11px] leading-relaxed text-muted">
                                  {post.summary}
                                </p>
                              ) : null}
                              {post.tags.length > 0 ? (
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {post.tags.slice(0, 5).map((tag) => (
                                    <span
                                      key={tag}
                                      className="border border-line/70 bg-void/40 px-1.5 py-px font-mono text-[9px] uppercase tracking-[0.12em] text-muted"
                                    >
                                      {tag}
                                    </span>
                                  ))}
                                  {post.tags.length > 5 ? (
                                    <span className="font-mono text-[9px] text-muted">+{post.tags.length - 5}</span>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <StatusBadge status={post.status} />
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-muted">
                          {post.publishedAt ? (
                            formatDateTime(post.publishedAt)
                          ) : (
                            <span className="text-muted/70">未发布</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-muted">
                          <span className="block max-w-[110px] truncate">{post.authorName || "—"}</span>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title="编辑"
                              aria-label={`编辑《${post.title}》`}
                              onClick={() => openEdit(post)}
                              disabled={busy}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title={published ? "转为草稿" : "立即发布"}
                              aria-label={published ? `把《${post.title}》转为草稿` : `发布《${post.title}》`}
                              onClick={() => toggleStatus(post)}
                              disabled={busy}
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : published ? (
                                <ArchiveRestore className="h-3.5 w-3.5" />
                              ) : (
                                <Send className="h-3.5 w-3.5 text-ember" />
                              )}
                            </Button>
                            <Button
                              variant="danger"
                              size="icon"
                              className="h-8 w-8"
                              title="删除"
                              aria-label={`删除《${post.title}》`}
                              onClick={() => setDeleting(post)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
        </div>

        {!loading && !error && posts.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<FileText className="h-7 w-7" />}
              title="还没有任何资讯"
              description="新建第一篇公告，发布后前台资讯页与首页同时可见。"
              action={
                <Button size="sm" onClick={openCreate}>
                  <Plus className="h-3.5 w-3.5" /> 新建资讯
                </Button>
              }
            />
          </div>
        ) : null}

        {!loading && !error && posts.length > 0 && filtered.length === 0 ? (
          <div className="p-4">
            <EmptyState
              icon={<Search className="h-6 w-6" />}
              title="没有匹配的资讯"
              description="换个关键词，或清掉状态 / 置顶筛选再看。"
              action={
                <Button size="sm" variant="outline" onClick={resetFilters}>
                  清除筛选
                </Button>
              }
            />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          <span>
            显示 {filtered.length} 条 · 共 {posts.length} 条（接口上限 100）
          </span>
          <span className="tabular-nums">
            已发布 {counts.published} · 草稿 {counts.draft} · 置顶 {counts.pinned}
          </span>
        </div>
      </Card>

      <NewsEditor open={editorOpen} post={editing} onOpenChange={setEditorOpen} />

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="删除资讯"
        description="删除后不可恢复，前台链接会立即失效。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={deleteMutation.isPending}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (deleting) deleteMutation.mutate(deleting.id);
              }}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              {deleteMutation.isPending ? "删除中" : "确认删除"}
            </Button>
          </>
        }
      >
        {deleting ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-[12px] leading-relaxed text-red-400 [[data-mode=light]_&]:text-red-700">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>即将永久删除《{deleting.title}》，该操作不可撤销。</span>
            </div>
            <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1.5 border border-line/70 bg-panel-2/40 px-3 py-2.5 font-mono text-[11px] text-muted">
              <dt className="uppercase tracking-[0.16em]">slug</dt>
              <dd className="truncate text-ink">{deleting.slug}</dd>
              <dt className="uppercase tracking-[0.16em]">状态</dt>
              <dd className="text-ink">{deleting.status === "published" ? "已发布" : "草稿"}</dd>
              <dt className="uppercase tracking-[0.16em]">作者</dt>
              <dd className="text-ink">{deleting.authorName || "—"}</dd>
              <dt className="uppercase tracking-[0.16em]">更新</dt>
              <dd className="text-ink">{formatDateTime(deleting.updatedAt)}</dd>
            </dl>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
