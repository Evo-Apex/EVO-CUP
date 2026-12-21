import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";

import { AdminStatsStrip } from "@/admin/components/AdminStats";
import {
  EmptyBlock,
  Meta,
  Panel,
  PageHeader,
  SkeletonRows,
  TableWrap,
  TH,
  THead,
  TR,
  TD,
} from "../components/AdminKit";
import { TournamentPicker } from "@/admin/components/TournamentPicker";
import { useSelectedTournament, useTournamentOptions } from "@/admin/components/tournamentSelection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AdminPlayerStatsResponse } from "@/lib/types";

const PAGE_SIZE = 20;

/**
 * 用户成绩管理（波 P20）：队级 MatchResult 聚合到人——一个玩家的成绩 = 他所在战队
 * 在范围内（全部赛事或选中赛事）的全部对局聚合。没队 / 队没打 → 场次 0 仍列出。
 *
 * 联动：赛事选择器走 tournamentSelection 的全局选中（在赛事战队管理选了一场，
 * 切到这页还是那场），「全部赛事」清空选中回到全量口径。行点名字开选手卡片
 * （PlayerCardDialog：ELO 趋势 + 资料 + 常用传奇）。
 */
export default function PlayerStats() {
  const [selected, setSelected] = useSelectedTournament();
  const { items } = useTournamentOptions();
  const current = items.find((item) => item.id === selected) ?? null;
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const card = usePlayerCardDialog();

  const statsQuery = useQuery({
    queryKey: qk.admin("player-stats", `${selected || "all"}|${q}|${page}`),
    queryFn: () =>
      api.get<AdminPlayerStatsResponse>(
        `/admin/player-stats?tournamentId=${encodeURIComponent(selected)}&q=${encodeURIComponent(q)}&page=${page}&limit=${PAGE_SIZE}`,
      ),
  });

  const rows = statsQuery.data?.items ?? [];
  const total = statsQuery.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const cur = Math.min(page, pageCount);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="运营 / 成绩"
        title="用户成绩管理"
        description="队级成绩聚合到人：场次 / 击杀 / 积分 / 最佳名次 / ELO 一页看完。点玩家名字开选手卡片看 ELO 趋势与常用传奇。赛事选择器与赛事战队管理共享同一个选中。"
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
          <>
            <span>
              范围 {current ? `《${current.title}》` : "全部赛事"} · 共{" "}
              <span className="text-ink">{total}</span> 人
            </span>
          </>
        }
      />

      <AdminStatsStrip variant="stats" tournamentId={selected} />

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
              hint={
                q
                  ? "换个关键词，或清掉赛事筛选。"
                  : "录了分（MatchResult）之后，这里按战队把成绩聚合到人。"
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[980px]">
            <THead>
              <TH className="w-[22%]">玩家</TH>
              <TH className="w-[18%]">战队</TH>
              <TH className="w-16 text-right">场次</TH>
              <TH className="w-16 text-right">击杀</TH>
              <TH className="w-16 text-right">积分</TH>
              <TH className="w-20 text-right">最佳名次</TH>
              <TH className="w-24 text-right">ELO</TH>
              <TH className="w-40 text-right">最近比赛</TH>
            </THead>
            <tbody>
              {rows.map((row) => (
                <TR key={row.userId}>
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
                  <TD className="text-right font-mono text-[12px] tabular-nums text-ink">
                    {row.matches}
                  </TD>
                  <TD className="text-right font-mono text-[12px] tabular-nums text-ink">
                    {row.kills}
                  </TD>
                  <TD className="text-right font-mono text-[12px] tabular-nums text-ember">
                    {row.points}
                  </TD>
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
            <Button
              variant="ghost"
              size="sm"
              disabled={cur >= pageCount}
              onClick={() => setPage(cur + 1)}
            >
              下一页
            </Button>
          </div>
        ) : null}
      </Panel>

      <PlayerCardDialog {...card.dialogProps} />
    </div>
  );
}