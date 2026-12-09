import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, RefreshCw, ScrollText, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AuditLog } from "@/lib/types";

const AUDIT_LIMIT = 50;

/** 审计动作的中文名；未登记的 action 原样展示，方便发现新写入点。 */
const ACTION_LABELS: Record<string, string> = {
  "news.create": "新建资讯",
  "news.update": "更新资讯",
  "news.delete": "删除资讯",
  "tournament.create": "创建赛事",
  "tournament.update": "更新赛事",
  "tournament.room_code": "修改房间码",
  "user.role": "修改角色",
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function actionTone(action: string): "ion" | "flare" | "ember" {
  if (action.startsWith("news")) return "ion";
  if (action.startsWith("user")) return "flare";
  return "ember";
}

export default function Audit() {
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const auditQuery = useQuery({
    queryKey: qk.adminAudit(AUDIT_LIMIT),
    queryFn: () => api.get<{ items: AuditLog[] }>(`/admin/audit?limit=${AUDIT_LIMIT}`),
  });

  const logs = auditQuery.data?.items ?? [];

  // 搜索在前端做：接口只按时间倒序返回最近 N 条，关键词过滤全部字段。
  const filtered = useMemo(() => {
    if (!keyword) return logs;
    const needle = keyword.toLowerCase();
    return logs.filter((log) =>
      [log.actorName, log.action, actionLabel(log.action), log.targetType, log.targetId, log.detail]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }, [logs, keyword]);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line/70 pb-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.32em] text-ember">
            ADMIN / AUDIT
          </div>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-[0.04em] text-ink">
            审计日志
          </h1>
          <p className="mt-1 text-xs text-muted">
            记录资讯、赛事、房间码与用户角色的管理操作；只读，不可在后台删除。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            共 <span className="text-ink">{filtered.length}</span> 条
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void auditQuery.refetch()}
            disabled={auditQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", auditQuery.isFetching && "animate-spin")} />
            刷新
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索操作人 / 动作 / 对象 / 详情"
            aria-label="搜索审计日志"
            className="h-9 pl-9 text-xs"
          />
        </div>
        {keyword ? (
          <button
            type="button"
            onClick={() => setSearch("")}
            className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted underline-offset-4 transition-colors hover:text-ember hover:underline"
          >
            清除筛选
          </button>
        ) : null}
      </div>

      {auditQuery.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">
                审计日志加载失败
              </div>
              <p className="mt-1 break-words font-mono text-[11px] leading-relaxed text-muted">
                {(auditQuery.error as Error)?.message ?? "未知错误"}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void auditQuery.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        {auditQuery.isLoading ? (
          <div className="space-y-1.5 p-3">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-9 w-full" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-14 text-center">
            <ScrollText className="mx-auto h-6 w-6 text-muted/70" />
            <p className="mt-2 font-display text-sm tracking-wide text-ink">
              {keyword ? "没有匹配的审计记录" : "还没有审计记录"}
            </p>
            <p className="mt-1 text-xs text-muted">
              {keyword
                ? `换个关键词试试，「${keyword}」没有命中任何记录。`
                : "管理员创建资讯、改赛事或调角色后，这里会出现对应流水。"}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-line/70 bg-panel-2/60 text-left font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                  <th className="px-3 py-2 font-medium">时间</th>
                  <th className="px-3 py-2 font-medium">操作人</th>
                  <th className="px-3 py-2 font-medium">动作</th>
                  <th className="px-3 py-2 font-medium">对象</th>
                  <th className="px-3 py-2 font-medium">详情</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((log) => (
                  <tr
                    key={log.id}
                    className="border-b border-line/40 transition-colors last:border-0 hover:bg-panel-2/60"
                  >
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[10px] tabular-nums text-muted">
                      {formatDateTime(log.createdAt)}
                    </td>
                    <td className="max-w-[10rem] px-3 py-2">
                      <span className="block truncate text-ink">{log.actorName || "系统"}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className="flex flex-col gap-1">
                        <Badge tone={actionTone(log.action)}>{actionLabel(log.action)}</Badge>
                        <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted">
                          {log.action}
                        </span>
                      </span>
                    </td>
                    <td className="max-w-[14rem] px-3 py-2">
                      <span className="block truncate font-mono text-[11px] text-muted">
                        {log.targetType || "——"}
                        {log.targetId ? (
                          <>
                            <span className="text-line"> / </span>
                            <span className="text-ink">{log.targetId}</span>
                          </>
                        ) : null}
                      </span>
                    </td>
                    <td className="max-w-[26rem] px-3 py-2 text-[11px] leading-relaxed text-muted">
                      <span className="block truncate" title={log.detail}>
                        {log.detail || "——"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        GET /api/admin/audit?limit={AUDIT_LIMIT} · 按时间倒序，最多 200 条
      </p>
    </div>
  );
}
