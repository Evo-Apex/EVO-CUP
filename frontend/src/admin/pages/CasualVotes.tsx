import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, RefreshCw, Trash2, Vote } from "lucide-react";

import { PageHeader } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

/** 后台反馈页一行（与 service.AdminCasualVoteView 对齐）。 */
interface CasualVoteRow {
  id: string;
  userId: string;
  username: string;
  playDate: string;
  slot: string;
  note: string;
  createdAt: string;
}

/**
 * 娱乐赛投票反馈页（波 P8）：玩家投的「哪天哪段打娱乐赛」全量票面。
 *
 * 主办顺着日期 × 时段看热度，开完赛把票删掉清场；闸是 casualVotes.manage
 * （权限矩阵「社区治理」组），导航入口与接口同一把锁。
 */
export function CasualVotesAdmin() {
  const queryClient = useQueryClient();
  const [confirmId, setConfirmId] = useState("");

  const query = useQuery({
    queryKey: ["admin", "casual-votes"],
    queryFn: () => api.get<{ items: CasualVoteRow[] }>("/admin/casual-votes"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del<unknown>(`/admin/casual-votes/${encodeURIComponent(id)}`),
    onSuccess: () => {
      setConfirmId("");
      queryClient.invalidateQueries({ queryKey: ["admin", "casual-votes"] });
    },
  });

  const items = query.data?.items ?? [];

  const heat = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of items) {
      const key = `${row.playDate} ${row.slot}`;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
  }, [items]);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / casual votes"
        title="娱乐赛投票"
        description="玩家投的开黑档期：按热度开娱乐赛，开完删票清场。"
        actions={
          <>
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              共 <span className="tabular-nums text-ink">{items.length}</span> 票
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      {heat.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {heat.map(([cell, count]) => (
            <span
              key={cell}
              className="inline-flex items-center gap-1.5 border border-ember/40 bg-ember/10 px-2 py-1 font-mono text-[12px] text-ember"
            >
              <Vote className="h-3 w-3" />
              {cell}
              <span className="tabular-nums text-flare">×{count}</span>
            </span>
          ))}
        </div>
      ) : null}

      {query.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">
                娱乐赛投票加载失败
              </div>
              <p className="mt-1 break-words font-mono text-[12px] leading-relaxed text-muted">
                {(query.error as Error)?.message ?? "未知错误"}
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
              <RefreshCw className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        </Card>
      ) : null}

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line/60">
              {["日期", "时段", "投票人", "备注", "提交时间", ""].map((head) => (
                <th
                  key={head}
                  className="px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted"
                >
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-10 text-center text-[13px] text-muted">
                  {query.isLoading ? "票面装载中…" : "还没有投票。玩家在前台「娱乐赛投票」页投。"}
                </td>
              </tr>
            ) : (
              items.map((row) => (
                <tr key={row.id} className="border-b border-line/40 align-top">
                  <td className="px-3 py-2 font-mono text-[12px] tabular-nums text-ink/85">{row.playDate}</td>
                  <td className="px-3 py-2 font-mono text-[12px] text-ember">{row.slot}</td>
                  <td className="px-3 py-2 text-[13px] text-ink">{row.username || row.userId.slice(0, 8)}</td>
                  <td className="max-w-[240px] px-3 py-2 text-[12px] leading-relaxed text-muted">
                    {row.note || "—"}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-muted">
                    {new Date(row.createdAt).toLocaleString("zh-CN", { hour12: false })}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {confirmId === row.id ? (
                      <span className="inline-flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={remove.isPending}
                          onClick={() => remove.mutate(row.id)}
                        >
                          <Trash2 className="h-3 w-3" />
                          确认删
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setConfirmId("")}>
                          取消
                        </Button>
                      </span>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setConfirmId(row.id)}>
                        <Trash2 className="h-3 w-3" />
                        删票
                      </Button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

export default CasualVotesAdmin;