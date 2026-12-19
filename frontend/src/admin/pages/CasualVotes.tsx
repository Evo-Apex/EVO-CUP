import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BarChart3, Flame, RefreshCw, Save, Trash2, Vote } from "lucide-react";

import { PageHeader, SectionTitle } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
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

/** 热度一格（与 /casual-votes/summary 对齐）。 */
interface CasualVoteCell {
  playDate: string;
  slot: string;
  count: number;
}

/**
 * 娱乐赛投票反馈页（波 P8 · 波 P9 改版）：玩家投的开黑档期全量票面。
 *
 * 波 P9 三件事：顶部统计卡 + 档期柱状图（按天聚合）+ 时段横条（按档聚合）；
 * 票面表加勾选框；删票从行内挪到页面底部——「删所选 / 清空全部」两段确认，
 * 主办开完赛清场不用在几十行里逐行找垃圾桶。
 */
export function CasualVotesAdmin() {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<"" | "selected" | "all">("");

  const query = useQuery({
    queryKey: ["admin", "casual-votes"],
    queryFn: () => api.get<{ items: CasualVoteRow[] }>("/admin/casual-votes"),
  });
  const summaryQuery = useQuery({
    queryKey: ["casual-votes", "summary"],
    queryFn: () => api.get<{ items: CasualVoteCell[]; threshold?: number }>("/casual-votes/summary"),
  });

  // 办赛线（波 P10）：设置键 casual_vote.threshold，缺键 60。
  // 到线的档期 = 符合办赛时间段：前台公开页标火苗，这里列清单。
  const threshold = summaryQuery.data?.threshold ?? 60;
  const [thresholdDraft, setThresholdDraft] = useState(() => String(threshold));
  useEffect(() => {
    setThresholdDraft(String(summaryQuery.data?.threshold ?? 60));
  }, [summaryQuery.data?.threshold]);
  const saveThreshold = useMutation({
    mutationFn: (value: number) =>
      api.patch<unknown>("/admin/settings", { casualVoteThreshold: value }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["casual-votes"] });
    },
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin", "casual-votes"] });
    queryClient.invalidateQueries({ queryKey: ["casual-votes"] });
  };

  const bulkRemove = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<{ deleted: number }>(`/admin/casual-votes/bulk-delete`, { ids }),
    onSuccess: () => {
      setSelected(new Set());
      setConfirm("");
      invalidate();
    },
  });

  const items = query.data?.items ?? [];
  const cells = summaryQuery.data?.items ?? [];
  // 到线档期清单（波 P10）：票数 ≥ 办赛线 = 符合办赛时间段。
  const qualifyingSlots = useMemo(
    () => cells.filter((cell) => cell.count >= threshold),
    [cells, threshold],
  );

  const stats = useMemo(() => {
    const voters = new Set(items.map((row) => row.userId)).size;
    const dates = new Set(items.map((row) => row.playDate)).size;
    let top: { slot: string; count: number } = { slot: "—", count: 0 };
    const slotTotals = new Map<string, number>();
    for (const row of items) {
      slotTotals.set(row.slot, (slotTotals.get(row.slot) ?? 0) + 1);
    }
    for (const [slot, count] of slotTotals) {
      if (count > top.count) top = { slot, count };
    }
    return { voters, dates, top };
  }, [items]);

  /** 按天聚合的柱状图数据：最近 14 天里有票的天，柱高 ∝ 票数。 */
  const dayBars = useMemo(() => {
    const totals = new Map<string, number>();
    for (const cell of cells) {
      totals.set(cell.playDate, (totals.get(cell.playDate) ?? 0) + cell.count);
    }
    return [...totals.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 14);
  }, [cells]);
  const dayMax = dayBars.reduce((max, [, count]) => Math.max(max, count), 1);

  /** 按档聚合的横条数据：六个时段各自的总票数。 */
  const slotBars = useMemo(() => {
    const totals = new Map<string, number>();
    for (const cell of cells) {
      totals.set(cell.slot, (totals.get(cell.slot) ?? 0) + cell.count);
    }
    return [...totals.entries()].sort((a, b) => b[1] - a[1]);
  }, [cells]);
  const slotMax = slotBars.reduce((max, [, count]) => Math.max(max, count), 1);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allChecked = items.length > 0 && items.every((row) => selected.has(row.id));
  const toggleAll = () =>
    setSelected(allChecked ? new Set() : new Set(items.map((row) => row.id)));

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / casual votes"
        title="娱乐赛投票"
        description="玩家投的开黑档期：按热度开娱乐赛，开完在底部清场。"
        actions={
          <>
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              共 <span className="tabular-nums text-ink">{items.length}</span> 票
            </span>
            <Button variant="outline" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
              <RefreshCw className={cn("h-3.5 w-3.5", query.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      {/* 统计卡 */}
      <div className="grid grid-cols-2 gap-px border border-line/50 bg-line/30 sm:grid-cols-4">
        <div className="bg-void/60 px-3.5 py-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">总票数</div>
          <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular-nums text-ember">{items.length}</div>
        </div>
        <div className="bg-void/60 px-3.5 py-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">投票人数</div>
          <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular-nums text-flare">{stats.voters}</div>
        </div>
        <div className="bg-void/60 px-3.5 py-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">覆盖天数</div>
          <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular-nums text-ink">{stats.dates}</div>
        </div>
        <div className="bg-void/60 px-3.5 py-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">最热档期</div>
          <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular-nums text-ion">{stats.top.slot}</div>
        </div>
      </div>

      {/* 办赛线参数（波 P10） */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <SectionTitle title="办赛线参数" hint="VOTE THRESHOLD / 符合办赛时间段" />
          <div className="flex items-center gap-2">
            <span className="font-mono text-[12px] text-muted">到线票数</span>
            <Input
              type="number"
              min={1}
              max={500}
              className="h-8 w-24 font-mono text-[13px]"
              value={thresholdDraft}
              onChange={(event) => setThresholdDraft(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={
                saveThreshold.isPending ||
                thresholdDraft === "" ||
                Number(thresholdDraft) === threshold ||
                Number(thresholdDraft) < 1 ||
                Number(thresholdDraft) > 500
              }
              onClick={() => saveThreshold.mutate(Number(thresholdDraft))}
            >
              <Save className="h-3 w-3" />
              保存
            </Button>
          </div>
          <span className="font-mono text-[12px] text-muted">
            某一档票数 ≥ 办赛线 = 符合办赛时间段，前台标火苗提示主办开赛。
          </span>
        </div>
        {saveThreshold.isError ? (
          <p className="mt-2 font-mono text-[12px] text-flare">
            {(saveThreshold.error as Error)?.message ?? "保存失败"}
          </p>
        ) : null}
        <div className="mt-3 border-t border-line/40 pt-3">
          <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            <Flame className="h-3 w-3 text-flare" />
            符合办赛时间段（≥ {threshold} 票）· {qualifyingSlots.length} 档
          </div>
          {qualifyingSlots.length === 0 ? (
            <p className="mt-2 text-[12px] text-muted">还没有档期到线。</p>
          ) : (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {qualifyingSlots.map((cell) => (
                <span
                  key={`${cell.playDate}|${cell.slot}`}
                  className="inline-flex items-center gap-1 border border-flare/50 bg-flare/10 px-2 py-1 font-mono text-[11px] tabular-nums text-flare"
                >
                  {cell.playDate} {cell.slot} · {cell.count} 票
                </span>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* 图表 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <SectionTitle title="档期柱状图" hint="按天聚合 / VOTES BY DAY" />
          {dayBars.length === 0 ? (
            <p className="mt-4 py-6 text-center text-[13px] text-muted">还没有票。</p>
          ) : (
            <div className="mt-4 flex h-32 items-end gap-1.5">
              {dayBars.map(([date, count]) => (
                <div key={date} className="group flex flex-1 flex-col items-center gap-1" title={`${date} · ${count} 票`}>
                  <span className="font-mono text-[10px] tabular-nums text-ember">{count}</span>
                  <div
                    className="w-full bg-ember/60 transition-colors group-hover:bg-ember"
                    style={{ height: `${Math.max(8, (count / dayMax) * 96)}px` }}
                  />
                  <span className="font-mono text-[9px] tracking-[0.06em] text-muted">{date.slice(5)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card className="p-4">
          <SectionTitle title="时段分布" hint="按档聚合 / VOTES BY SLOT" />
          <div className="mt-4 space-y-2">
            {slotBars.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-muted">还没有票。</p>
            ) : (
              slotBars.map(([slot, count]) => (
                <div key={slot} className="flex items-center gap-2">
                  <span className="w-20 shrink-0 font-mono text-[11px] text-muted">{slot}</span>
                  <div className="h-3 flex-1 bg-line/30">
                    <div className="h-full bg-flare/70" style={{ width: `${(count / slotMax) * 100}%` }} />
                  </div>
                  <span className="w-6 shrink-0 text-right font-mono text-[11px] tabular-nums text-flare">{count}</span>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {query.isError ? (
        <Card className="p-4">
          <div className="flex items-start gap-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-semibold tracking-wide text-ink">娱乐赛投票加载失败</div>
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

      {/* 票面表 */}
      <Card className="overflow-x-auto">
        <div className="flex items-center gap-2 border-b border-line/60 px-3 py-2">
          <input
            type="checkbox"
            checked={allChecked}
            onChange={toggleAll}
            className="h-3.5 w-3.5 accent-[color:var(--ember,#f0b4c8)]"
            aria-label="全选"
          />
          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            票面 / VOTES · 已选 {selected.size}
          </span>
          <span className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] text-muted">
            <BarChart3 className="h-3 w-3" />
            删票在页面底部
          </span>
        </div>
        <table className="w-full min-w-[720px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line/60">
              {["", "日期", "时段", "投票人", "备注", "提交时间"].map((head, index) => (
                <th key={index} className="px-3 py-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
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
                <tr key={row.id} className={cn("border-b border-line/40 align-top", selected.has(row.id) && "bg-ember/5")}>
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      checked={selected.has(row.id)}
                      onChange={() => toggle(row.id)}
                      className="h-3.5 w-3.5 accent-[color:var(--ember,#f0b4c8)]"
                      aria-label={`选 ${row.username} ${row.playDate} ${row.slot}`}
                    />
                  </td>
                  <td className="px-3 py-2 font-mono text-[12px] tabular-nums text-ink/85">{row.playDate}</td>
                  <td className="px-3 py-2 font-mono text-[12px] text-ember">{row.slot}</td>
                  <td className="px-3 py-2 text-[13px] text-ink">{row.username || row.userId.slice(0, 8)}</td>
                  <td className="max-w-[240px] px-3 py-2 text-[12px] leading-relaxed text-muted">{row.note || "—"}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-muted">
                    {new Date(row.createdAt).toLocaleString("zh-CN", { hour12: false })}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </Card>

      {/* 底部删票区 */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-3">
          <SectionTitle title="删票清场" hint="CAST CLEAR / 底部操作区" />
          <span className="font-mono text-[12px] text-muted">
            已选 <span className="tabular-nums text-ink">{selected.size}</span> / {items.length} 票
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {confirm === "selected" ? (
              <>
                <Button size="sm" variant="secondary" disabled={bulkRemove.isPending} onClick={() => bulkRemove.mutate([...selected])}>
                  <Trash2 className="h-3 w-3" />
                  确认删 {selected.size} 票
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirm("")}>取消</Button>
              </>
            ) : (
              <Button size="sm" variant="outline" disabled={selected.size === 0} onClick={() => setConfirm("selected")}>
                <Trash2 className="h-3 w-3" />
                删所选（{selected.size}）
              </Button>
            )}
            {confirm === "all" ? (
              <>
                <Button size="sm" variant="secondary" disabled={bulkRemove.isPending} onClick={() => bulkRemove.mutate(items.map((row) => row.id))}>
                  <Trash2 className="h-3 w-3" />
                  确认清空全部
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirm("")}>取消</Button>
              </>
            ) : (
              <Button size="sm" variant="outline" disabled={items.length === 0} onClick={() => setConfirm("all")}>
                <Vote className="h-3 w-3" />
                清空全部
              </Button>
            )}
          </div>
        </div>
        {bulkRemove.isError ? (
          <p className="mt-2 font-mono text-[12px] text-flare">
            {(bulkRemove.error as Error)?.message ?? "删除失败"}
          </p>
        ) : null}
      </Card>
    </div>
  );
}

export default CasualVotesAdmin;