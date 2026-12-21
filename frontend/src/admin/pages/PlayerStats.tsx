import { Fragment, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Pencil, Search, Sparkles, X } from "lucide-react";

import { AdminStatsStrip } from "@/admin/components/AdminStats";
import {
  AdminTabs,
  EmptyBlock,
  Meta,
  Panel,
  PageHeader,
  SkeletonRows,
  TableWrap,
  TD,
  TH,
  THead,
  TR,
} from "../components/AdminKit";
import { TournamentPicker } from "@/admin/components/TournamentPicker";
import { useSelectedTournament, useTournamentOptions } from "@/admin/components/tournamentSelection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/form";
import { LegendIcon } from "@/components/LegendIcon";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  AdminLegendStatRow,
  AdminMatchResultRow,
  AdminPlayerStatRow,
  AdminPlayerStatsResponse,
  AdminTeamStatRow,
} from "@/lib/types";

const PAGE_SIZE = 20;

type ViewTab = "players" | "teams" | "matches";

/**
 * 用户成绩管理（波 P20 + P20.1 三视图）：队级 MatchResult 聚合 + 改分 + 批量。
 *
 * 三个视图共用页头的赛事选择器（tournamentSelection 全局选中，与赛事战队管理联动）：
 * - 玩家：队级成绩聚合到人，行点名字开选手卡片；勾选 → 批量改 ELO；行内改 ELO。
 * - 战队：每支队聚合（场次/击杀/积分/最佳名次/成员/ELO 均分），行开战队档案。
 * - 对局：队级成绩扁平列表（带局号/队名/赛事名），行内改分（名次+击杀，积分按赛事规则重算）。
 *
 * 改分口径：手填成绩只更新积分榜与玩家/战队聚合，不算 ELO（ELO 走 Overstat CSV，
 * 2026-12-16 维护者定的）；手动改 ELO 走 /admin/elo/adjustments 记时间线。
 */
export default function PlayerStats() {
  const [tab, setTab] = useState<ViewTab>("players");
  const [selected, setSelected] = useSelectedTournament();
  const { items } = useTournamentOptions();
  const current = items.find((item) => item.id === selected) ?? null;
  const card = usePlayerCardDialog();
  const queryClient = useQueryClient();

  // 改分 / 改 ELO 成功 → 三视图 + 数据栏全失效重取（联动刷新）。
  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: qk.admin("player-stats") });
    queryClient.invalidateQueries({ queryKey: qk.admin("match-results") });
    queryClient.invalidateQueries({ queryKey: qk.admin("team-stats") });
    queryClient.invalidateQueries({ queryKey: qk.admin("stats") });
  };

  // 三视图计数（AdminTabs 角标）：跟视图同口径的轻查询。
  const scope = selected || "all";
  const playersCountQ = useQuery({
    queryKey: qk.admin("player-stats", `${scope}|count`),
    queryFn: () =>
      api.get<AdminPlayerStatsResponse>(`/admin/player-stats?tournamentId=${encodeURIComponent(selected)}&limit=1`),
    staleTime: 30_000,
  });
  const teamsCountQ = useQuery({
    queryKey: qk.admin("team-stats", `count|${scope}`),
    queryFn: () => api.get<AdminTeamStatRow[]>(`/admin/team-stats?tournamentId=${encodeURIComponent(selected)}`),
    staleTime: 30_000,
  });
  const matchesCountQ = useQuery({
    queryKey: qk.admin("match-results", `count|${scope}`),
    queryFn: () => api.get<AdminMatchResultRow[]>(`/admin/match-results?tournamentId=${encodeURIComponent(selected)}`),
    staleTime: 30_000,
  });

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="运营 / 成绩"
        title="用户成绩管理"
        description="队级成绩聚合：玩家 / 战队 / 对局三视图。对局里改分（名次+击杀，积分按赛事规则重算），玩家里改 ELO（单个或批量勾选），赛事选择器与赛事战队管理共享选中。"
        actions={
          <>
            {selected ? (
              <Button variant="ghost" size="sm" onClick={() => setSelected("")}>
                <X className="h-3.5 w-3.5" /> 全部赛事
              </Button>
            ) : null}
            <div className="w-64">
              <TournamentPicker items={items} value={current?.id ?? ""} onChange={setSelected} />
            </div>
          </>
        }
        meta={
          <span>
            范围 {current ? `《${current.title}》` : "全部赛事"}
          </span>
        }
      />

      <AdminStatsStrip variant="stats" tournamentId={selected} />

      <AdminTabs
        tabs={[
          { key: "players", label: "玩家", count: playersCountQ.data?.total },
          { key: "teams", label: "战队", count: teamsCountQ.data?.length },
          { key: "matches", label: "对局", count: matchesCountQ.data?.length },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "players" ? (
        <PlayersView selected={selected} card={card} onInvalidate={invalidateAll} />
      ) : tab === "teams" ? (
        <TeamsView selected={selected} />
      ) : (
        <MatchesView selected={selected} onInvalidate={invalidateAll} />
      )}

      <PlayerCardDialog {...card.dialogProps} />
    </div>
  );
}

/* ---------------- 玩家视图 ---------------- */

function PlayersView({
  selected,
  card,
  onInvalidate,
}: {
  selected: string;
  card: ReturnType<typeof usePlayerCardDialog>;
  onInvalidate: () => void;
}) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<"points" | "kills" | "elo" | "matches" | "best">("points");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [adjustRows, setAdjustRows] = useState<AdminPlayerStatRow[] | null>(null);

  const statsQuery = useQuery({
    queryKey: qk.admin("player-stats", `${selected || "all"}|${q}|${page}|${sortKey}`),
    queryFn: () =>
      api.get<AdminPlayerStatsResponse>(
        `/admin/player-stats?tournamentId=${encodeURIComponent(selected)}&q=${encodeURIComponent(q)}&page=${page}&limit=${PAGE_SIZE}&sort=${sortKey}`,
      ),
  });

  const rows = statsQuery.data?.items ?? [];
  const total = statsQuery.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const cur = Math.min(page, pageCount);

  // D：q / 页码 / 赛事 / 排序键变了清勾选——旧勾选带着走会误导批量改分。
  useEffect(() => {
    setChecked(new Set());
  }, [q, page, selected, sortKey]);

  const toggle = (id: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.userId));
  const toggleAll = () => {
    setChecked((prev) => {
      if (allChecked) return new Set();
      return new Set(rows.map((r) => r.userId));
    });
  };
  const selectedRows = rows.filter((r) => checked.has(r.userId));

  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-3 border-b border-line/70 p-3">
        <div className="relative min-w-[14rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setPage(1);
            }}
            placeholder="搜索玩家 / 昵称 / 队名 / 缩写"
            aria-label="搜索玩家"
            className="h-9 pl-8 text-[13px]"
          />
        </div>
        {selectedRows.length > 0 ? (
          <Button size="sm" variant="outline" onClick={() => setAdjustRows(selectedRows)}>
            <Pencil className="h-3.5 w-3.5" /> 批量改 ELO（{selectedRows.length}）
          </Button>
        ) : null}
        <label className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">排序</span>
          <select
            value={sortKey}
            onChange={(event) => setSortKey(event.target.value as typeof sortKey)}
            aria-label="排序"
            className="h-9 border border-line bg-panel px-2 text-[13px] text-ink"
          >
            <option value="points">积分</option>
            <option value="kills">击杀</option>
            <option value="elo">ELO</option>
            <option value="matches">场次</option>
            <option value="best">最佳名次</option>
          </select>
        </label>
        <Meta className="ml-auto">
          命中 <span className="text-ink">{total}</span>
          {q ? ` · q=${q}` : ""}
        </Meta>
      </div>

      {statsQuery.isError ? (
        <div className="p-2">
          <EmptyBlock title="成绩列表加载失败" hint="检查 /admin/player-stats 回包后重试。" />
        </div>
      ) : statsQuery.isLoading ? (
        <SkeletonRows rows={9} />
      ) : rows.length === 0 ? (
        <div className="p-3">
          <EmptyBlock
            title={q ? "没有匹配的玩家" : "还没有成绩数据"}
            hint={q ? "换个关键词，或清掉赛事筛选。" : "录了分（MatchResult）之后，这里按战队把成绩聚合到人。"}
          />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[1040px]">
          <THead>
            <TH className="w-10">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={toggleAll}
                aria-label="全选"
                className="h-3.5 w-3.5 accent-ember"
              />
            </TH>
            <TH className="w-[20%]">玩家</TH>
            <TH className="w-[16%]">战队</TH>
            <TH className="w-14 text-right">场次</TH>
            <TH className="w-14 text-right">击杀</TH>
            <TH className="w-14 text-right">积分</TH>
            <TH className="w-20 text-right">最佳名次</TH>
            <TH className="w-24 text-right">ELO</TH>
            <TH className="w-36 text-right">最近比赛</TH>
            <TH className="w-16 text-right">改分</TH>
          </THead>
          <tbody>
            {rows.map((row) => (
              <TR key={row.userId}>
                <TD>
                  <input
                    type="checkbox"
                    checked={checked.has(row.userId)}
                    onChange={() => toggle(row.userId)}
                    aria-label={`选择 ${row.username}`}
                    className="h-3.5 w-3.5 accent-ember"
                  />
                </TD>
                <TD>
                  <button
                    type="button"
                    onClick={() => card.openPlayer(row.userId)}
                    className="group flex min-w-0 items-center gap-2 text-left"
                    title="打开选手卡片"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink transition-colors group-hover:text-ember">
                        {row.username}
                      </span>
                      {row.nickname ? (
                        <span className="block truncate text-[12px] text-muted">{row.nickname}</span>
                      ) : null}
                    </span>
                  </button>
                </TD>
                <TD>
                  {row.teamName ? (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[13px] text-ink">{row.teamName}</span>
                      {row.teamTag ? (
                        <Badge tone="muted" className="shrink-0">
                          {row.teamTag}
                        </Badge>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-[12px] text-muted">自由人</span>
                  )}
                </TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">{row.matches}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">{row.kills}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ember">{row.points}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">
                  {row.bestPlacement > 0 ? `#${row.bestPlacement}` : "——"}
                </TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">
                  {Math.round(row.elo)}
                  <span className="ml-1 text-[11px] text-muted">({row.eloGames} 场)</span>
                </TD>
                <TD className="text-right whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                  {row.lastPlayedAt ? formatDateTime(row.lastPlayedAt) : "从未"}
                </TD>
                <TD className="text-right">
                  <Button variant="ghost" size="sm" onClick={() => setAdjustRows([row])} title="改 ELO">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                </TD>
              </TR>
            ))}
          </tbody>
        </TableWrap>
      )}

      {pageCount > 1 ? (
        <div className="flex items-center justify-end gap-2 border-t border-line/70 p-2">
          <Button variant="ghost" size="sm" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>
            上一页
          </Button>
          <Meta>
            第 <span className="text-ink">{cur}</span> / {pageCount} 页
          </Meta>
          <Button variant="ghost" size="sm" disabled={cur >= pageCount} onClick={() => setPage(cur + 1)}>
            下一页
          </Button>
        </div>
      ) : null}

      {adjustRows ? (
        <EloAdjustDialog
          rows={adjustRows}
          onOpenChange={(open) => {
            if (!open) setAdjustRows(null);
          }}
          onDone={() => {
            setChecked(new Set());
            onInvalidate();
          }}
        />
      ) : null}
    </Panel>
  );
}

/* ---------------- 战队视图 ---------------- */

function TeamsView({ selected }: { selected: string }) {
  const [q, setQ] = useState("");
  const navigate = useNavigate();
  const teamsQuery = useQuery({
    queryKey: qk.admin("team-stats", selected || "all"),
    queryFn: () =>
      api.get<AdminTeamStatRow[]>(`/admin/team-stats?tournamentId=${encodeURIComponent(selected)}`),
  });
  const rows = (teamsQuery.data ?? []).filter((row) => {
    if (!q.trim()) return true;
    const hay = `${row.teamName} ${row.teamTag}`.toLowerCase();
    return hay.includes(q.trim().toLowerCase());
  });

  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-3 border-b border-line/70 p-3">
        <div className="relative min-w-[14rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="搜索队名 / 缩写"
            aria-label="搜索战队"
            className="h-9 pl-8 text-[13px]"
          />
        </div>
        <Meta className="ml-auto">
          命中 <span className="text-ink">{rows.length}</span> 队
        </Meta>
      </div>

      {teamsQuery.isLoading ? (
        <SkeletonRows rows={5} />
      ) : rows.length === 0 ? (
        <div className="p-3">
          <EmptyBlock title="还没有战队" hint="战队建好后，这里按队聚合成绩。" />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[900px]">
          <THead>
            <TH className="w-[26%]">战队</TH>
            <TH className="w-20 text-right">成员</TH>
            <TH className="w-16 text-right">场次</TH>
            <TH className="w-16 text-right">击杀</TH>
            <TH className="w-16 text-right">积分</TH>
            <TH className="w-24 text-right">最佳名次</TH>
            <TH className="w-24 text-right">ELO 均分</TH>
            <TH className="w-40 text-right">最近比赛</TH>
            <TH className="w-20 text-right">操作</TH>
          </THead>
          <tbody>
            {rows.map((row) => (
              <TR key={row.teamId}>
                <TD>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-ink">{row.teamName}</span>
                    {row.teamTag ? (
                      <Badge tone="muted" className="shrink-0">
                        {row.teamTag}
                      </Badge>
                    ) : null}
                  </span>
                </TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">{row.members}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">{row.matches}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">{row.kills}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ember">{row.points}</TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">
                  {row.bestPlacement > 0 ? `#${row.bestPlacement}` : "——"}
                </TD>
                <TD className="text-right font-mono text-[12px] tabular-nums text-ink">
                  {Math.round(row.avgElo)}
                </TD>
                <TD className="text-right whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                  {row.lastPlayedAt ? formatDateTime(row.lastPlayedAt) : "从未"}
                </TD>
                <TD className="text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate(`/admin/teams?q=${encodeURIComponent(row.teamName)}`)}
                    title="战队档案"
                  >
                    档案
                  </Button>
                </TD>
              </TR>
            ))}
          </tbody>
        </TableWrap>
      )}
    </Panel>
  );
}

/* ---------------- 对局视图 ---------------- */

function MatchesView({ selected, onInvalidate }: { selected: string; onInvalidate: () => void }) {
  const [q, setQ] = useState("");
  const [editRow, setEditRow] = useState<AdminMatchResultRow | null>(null);
  const [showLegendStats, setShowLegendStats] = useState(false);
  const matchQuery = useQuery({
    queryKey: qk.admin("match-results", `${selected || "all"}|${q}`),
    queryFn: () =>
      api.get<AdminMatchResultRow[]>(
        `/admin/match-results?tournamentId=${encodeURIComponent(selected)}&q=${encodeURIComponent(q)}`,
      ),
  });
  const rows = matchQuery.data ?? [];

  // C：按局分组——同局的队行聚在一块，局头一行（局号/地图/赛事），读起来不交错。
  const groups = useMemo(() => {
    const map = new Map<string, AdminMatchResultRow[]>();
    for (const row of rows) {
      const list = map.get(row.matchId) ?? [];
      list.push(row);
      map.set(row.matchId, list);
    }
    return [...map.values()];
  }, [rows]);

  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-3 border-b border-line/70 p-3">
        <div className="relative min-w-[14rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="搜索队名 / 赛事名 / 地图"
            aria-label="搜索对局"
            className="h-9 pl-8 text-[13px]"
          />
        </div>
        <Button size="sm" variant="outline" onClick={() => setShowLegendStats(true)}>
          <Sparkles className="h-3.5 w-3.5" /> 传奇统计
        </Button>
        <Meta className="ml-auto">
          命中 <span className="text-ink">{rows.length}</span> 条
        </Meta>
      </div>

      {matchQuery.isLoading ? (
        <SkeletonRows rows={5} />
      ) : rows.length === 0 ? (
        <div className="p-3">
          <EmptyBlock
            title="还没有对局成绩"
            hint="赛事进比赛阶段后在赛果里录分，或在这直接改分。"
          />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[980px]">
          <THead>
            <TH className="w-20">局号</TH>
            <TH className="w-28">地图</TH>
            <TH className="w-[20%]">赛事</TH>
            <TH className="w-[18%]">战队</TH>
            <TH className="w-16 text-right">名次</TH>
            <TH className="w-16 text-right">击杀</TH>
            <TH className="w-16 text-right">积分</TH>
            <TH className="w-36 text-right">录入时间</TH>
            <TH className="w-16 text-right">改分</TH>
          </THead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group[0].matchId}>
                <TR className="border-t border-line/60 bg-panel/50">
                  <TD colSpan={9} className="py-1.5">
                    <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                      第 {group[0].matchNumber} 局 · {group[0].mapName || "——"} · {group[0].tournamentTitle}
                    </span>
                  </TD>
                </TR>
                {group.map((row) => (
                  <TR key={row.id}>
                    <TD />
                    <TD />
                    <TD />
                    <TD>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[13px] text-ink">{row.teamName}</span>
                        {row.teamTag ? (
                          <Badge tone="muted" className="shrink-0">
                            {row.teamTag}
                          </Badge>
                        ) : null}
                      </span>
                    </TD>
                    <TD className="text-right font-mono text-[12px] tabular-nums text-ink">#{row.placement}</TD>
                    <TD className="text-right font-mono text-[12px] tabular-nums text-ink">{row.kills}</TD>
                    <TD className="text-right font-mono text-[12px] tabular-nums text-ember">{row.points}</TD>
                    <TD className="text-right whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => setEditRow(row)} title="改分">
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    </TD>
                  </TR>
                ))}
              </Fragment>
            ))}
          </tbody>
        </TableWrap>
      )}

      {editRow ? (
        <MatchResultEditDialog
          key={editRow.id}
          row={editRow}
          takenPlacements={rows
            .filter((r) => r.matchId === editRow.matchId && r.id !== editRow.id)
            .map((r) => r.placement)
            .sort((a, b) => a - b)}
          onOpenChange={(open) => {
            if (!open) setEditRow(null);
          }}
          onDone={onInvalidate}
        />
      ) : null}

      {showLegendStats ? (
        <LegendStatsDialog tournamentID={selected} onOpenChange={setShowLegendStats} />
      ) : null}
    </Panel>
  );
}

/* ---------------- 弹窗 ---------------- */

function EloAdjustDialog({
  rows,
  onOpenChange,
  onDone,
}: {
  rows: AdminPlayerStatRow[];
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const batch = rows.length > 1;
  const mut = useMutation({
    mutationFn: async () => {
      const inputs = rows.map((row) => ({
        userId: row.userId,
        delta: Number(delta),
        reason: reason.trim(),
      }));
      for (const input of inputs) {
        await api.post("/admin/elo/adjustments", input);
      }
    },
    onSuccess: () => {
      onOpenChange(false);
      onDone();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={batch ? `批量改 ELO（${rows.length} 人）` : `改 ELO · ${rows[0]?.username ?? ""}`}
      description={
        batch
          ? "对勾选的玩家各记一条改分时间线（同一个 delta 与原因）。之后重算也不会丢。"
          : "记成时间线上的一件事，之后重算也不会丢。±1-500。"
      }
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={
              mut.isPending ||
              !delta.trim() ||
              Number(delta) === 0 ||
              Math.abs(Number(delta)) > 500 ||
              reason.trim().length < 2
            }
            onClick={() => mut.mutate()}
          >
            {batch ? `全部改分（${rows.length}）` : "改分"}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 p-5">
        {batch ? (
          <div className="max-h-32 overflow-y-auto border border-line/70 p-2">
            {rows.map((row) => (
              <div key={row.userId} className="truncate text-[12px] text-muted">
                {row.username}
                {row.nickname ? ` · ${row.nickname}` : ""}
              </div>
            ))}
          </div>
        ) : null}
        <label className="block">
          <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            加减分（正加负减）
          </span>
          <Input
            type="number"
            value={delta}
            onChange={(event) => setDelta(event.target.value)}
            placeholder="例如 25 或 -25"
            className="h-9 text-[13px]"
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            原因（2-200 字）
          </span>
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：Overstat 补录 / 判负回调"
            className="h-9 text-[13px]"
          />
        </label>
        {mut.isError ? (
          <p className="text-[12px] text-danger">
            {mut.error instanceof Error ? mut.error.message : "改分失败"}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function MatchResultEditDialog({
  row,
  takenPlacements,
  onOpenChange,
  onDone,
}: {
  row: AdminMatchResultRow;
  takenPlacements: number[];
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [placement, setPlacement] = useState(String(row.placement));
  const [kills, setKills] = useState(String(row.kills));
  const mut = useMutation({
    mutationFn: () =>
      api.put(`/admin/match-results/${row.id}`, {
        placement: Number(placement),
        kills: Number(kills),
      }),
    onSuccess: () => {
      onOpenChange(false);
      onDone();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={`改分 · ${row.teamName} #${row.matchNumber}`}
      description={`${row.tournamentTitle} · ${row.mapName || "——"} · 当前积分 ${row.points}。名次 1-20（同局唯一）、击杀 0-99，积分按赛事计分规则重算，积分榜与玩家/战队聚合自动刷新。手填成绩不算 ELO。`}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={mut.isPending || !placement.trim() || !kills.trim()}
            onClick={() => mut.mutate()}
          >
            保存
          </Button>
        </div>
      }
    >
      <div className="space-y-3 p-5">
        {takenPlacements.length > 0 ? (
          <p className="text-[12px] text-muted">
            同局已占名次：
            <span className="font-mono tabular-nums text-ink">
              {takenPlacements.map((p) => `#${p}`).join("、")}
            </span>{" "}
            —— 同局唯一，选重会被后端拒。
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              名次（1-20）
            </span>
            <Input
              type="number"
              min={1}
              max={20}
              value={placement}
              onChange={(event) => setPlacement(event.target.value)}
              className={cn(
                "h-9 text-[13px]",
                takenPlacements.includes(Number(placement)) && placement !== String(row.placement)
                  ? "border-danger"
                  : "",
              )}
            />
          </label>
          <label className="block">
            <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              击杀（0-99）
            </span>
            <Input
              type="number"
              min={0}
              max={99}
              value={kills}
              onChange={(event) => setKills(event.target.value)}
              className="h-9 text-[13px]"
            />
          </label>
        </div>
        {mut.isError ? (
          <p className="text-[12px] text-danger">
            {mut.error instanceof Error ? mut.error.message : "改分失败"}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/* ---------------- 常用传奇统计弹窗（波 P21） ---------------- */

function LegendStatsDialog({
  tournamentID,
  onOpenChange,
}: {
  tournamentID: string;
  onOpenChange: (open: boolean) => void;
}) {
  const statsQuery = useQuery({
    queryKey: qk.admin("legend-stats", tournamentID || "all"),
    queryFn: () => api.get<AdminLegendStatRow[]>(`/admin/legend-stats?tournamentId=${encodeURIComponent(tournamentID)}`),
  });
  const rows = statsQuery.data ?? [];
  const maxPicks = Math.max(1, ...rows.map((r) => r.picks));

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="常用传奇统计"
      description="范围内传奇被选次数、场均名次、夺冠率（名次 1 的占比）与总击杀。裁判录分时每队每人选填的传奇，看哪个被选最多、用了赢没赢。"
      className="max-w-2xl"
    >
      <div className="max-h-[70vh] overflow-y-auto p-5">
        {statsQuery.isLoading ? (
          <SkeletonRows rows={6} />
        ) : rows.length === 0 ? (
          <EmptyBlock
            title="还没有传奇数据"
            hint="录分时每队每人选填传奇之后，这里统计使用率与胜率。"
          />
        ) : (
          <div className="space-y-2">
            {rows.map((row) => (
              <div key={row.key} className="flex items-center gap-3 border border-line/60 p-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center border border-line bg-black/40">
                  <LegendIcon icon={row.icon} className="h-6 w-6 text-ink" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-ink">{row.name}</span>
                    <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted">{row.picks} 次</span>
                  </div>
                  <div className="mt-1.5 h-1.5 bg-line/40">
                    <div className="h-full bg-ember" style={{ width: `${(row.picks / maxPicks) * 100}%` }} />
                  </div>
                  <div className="mt-1.5 flex gap-4 font-mono text-[11px] tabular-nums text-muted">
                    <span>场均 #{row.avgPlacement.toFixed(1)}</span>
                    <span>夺冠率 {(row.winRate * 100).toFixed(0)}%</span>
                    <span>击杀 {row.kills}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}