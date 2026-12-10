import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, ScrollText, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AuditLog } from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";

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
      <PageHeader
        eyebrow="admin / audit"
        title="审计日志"
        description="记录资讯、赛事、房间码与用户角色的管理操作；只读，不可在后台删除。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{filtered.length}</span> 条
            </Meta>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void auditQuery.refetch()}
              disabled={auditQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", auditQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      <Panel>
        <Toolbar>
          <ToolbarField label="搜索" htmlFor="audit-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="audit-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索操作人 / 动作 / 对象 / 详情"
                aria-label="搜索审计日志"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>
          {keyword ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setSearch("")}>
              清除筛选
            </Button>
          ) : null}
          <Meta className="ml-auto">
            窗口 {filtered.length} / {logs.length} 条
          </Meta>
        </Toolbar>

        {auditQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="审计日志加载失败"
              message={(auditQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void auditQuery.refetch()}
            />
          </div>
        ) : null}

        {auditQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : filtered.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={ScrollText}
              title={keyword ? "没有匹配的审计记录" : "还没有审计记录"}
              hint={
                keyword
                  ? `换个关键词试试，「${keyword}」没有命中任何记录。`
                  : "管理员创建资讯、改赛事或调角色后，这里会出现对应流水。"
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[900px]">
            <THead>
              <TH className="w-32">时间</TH>
              <TH className="w-[14%]">操作人</TH>
              <TH className="w-40">动作</TH>
              <TH className="w-[22%]">对象</TH>
              <TH className="w-[26%]">详情</TH>
            </THead>
            <tbody>
              {filtered.map((log) => (
                <TR key={log.id}>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {formatDateTime(log.createdAt)}
                  </TD>
                  <TD className="max-w-[9rem]">
                    <span className="block truncate text-ink">{log.actorName || "系统"}</span>
                  </TD>
                  <TD className="max-w-[11rem]">
                    <span className="flex flex-col items-start gap-0.5">
                      <Badge tone={actionTone(log.action)}>{actionLabel(log.action)}</Badge>
                      <span
                        className="max-w-full truncate font-mono text-[11px] uppercase tracking-[0.08em] text-muted"
                        title={log.action}
                      >
                        {log.action}
                      </span>
                    </span>
                  </TD>
                  <TD className="max-w-[13rem]">
                    <span className="block truncate font-mono text-[12px] text-muted">
                      {log.targetType || "——"}
                      {log.targetId ? (
                        <>
                          <span className="text-line"> / </span>
                          <span className="text-ink">{log.targetId}</span>
                        </>
                      ) : null}
                    </span>
                  </TD>
                  <TD className="text-[12px] leading-relaxed text-muted">
                    <span className="block max-w-[18rem] truncate" title={log.detail}>
                      {log.detail || "——"}
                    </span>
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>GET /api/admin/audit?limit={AUDIT_LIMIT} · 按时间倒序</Meta>
          <Meta className="tabular-nums">只读 · 不可删除</Meta>
        </div>
      </Panel>
    </div>
  );
}
