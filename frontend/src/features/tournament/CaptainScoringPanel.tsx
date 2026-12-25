import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Flag, Play, SquarePen } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { TeamLogo } from "@/components/hud";
import { api } from "@/lib/api";
import { statusLabel } from "@/lib/format";
import type { MatchView, RegistrationView, TournamentView } from "@/lib/types";

/**
 * 队长记分面板（波 P11）。
 *
 * 状态机：创建即「报名中」（队长战队自动进报名）→ 满员自动截止 →
 * 到点开赛 → 队长开下一局 / 录分 → 队长确认结束。
 * 归属闸在服务层按 tournaments.created_by 判，这里只做显示与表单。
 * 路由：POST /organizer/tournaments/:id/matches、
 *       POST /organizer/matches/:id/results、POST /organizer/tournaments/:id/finish。
 */
export function CaptainScoringPanel({
  tournament,
  registrations,
  matches,
  onChanged,
}: {
  tournament: TournamentView;
  registrations: RegistrationView[];
  matches: MatchView[];
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Record<string, { placement: number; kills: number }>>({});

  const confirmed = useMemo(
    () => registrations.filter((item) => item.status === "confirmed" && item.team),
    [registrations],
  );
  const openMatch = matches.find((item) => item.status !== "completed") ?? null;
  const canScore =
    tournament.status === "ongoing" && tournament.roundsPlayed < tournament.totalMatches;
  const notFinished =
    tournament.status !== "finished" && tournament.status !== "cancelled";

  const refresh = () => onChanged();

  const createMatch = useMutation({
    mutationFn: () =>
      api.post<MatchView>(`/organizer/tournaments/${encodeURIComponent(tournament.id)}/matches`, {
        mapName: "", // 波 P15：逐局地图排期 / 地图池第一张，后端 resolveMatchMap 落
      }),
    onSuccess: () => {
      toast.success("已开下一局，录完成绩后积分榜自动更新");
      setRows({});
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const submitResults = useMutation({
    mutationFn: (matchID: string) =>
      api.post(`/organizer/matches/${encodeURIComponent(matchID)}/results`, {
        results: confirmed.map((item, index) => {
          const row = rows[item.team!.id];
          return {
            teamId: item.team!.id,
            // 波 P96：setRow 的 placement 兜底是 0，`??` 接不住 0——
            // 只填击杀没填名次时会提交 placement 0 被后端 400。用 `||`。
            placement: row?.placement || index + 1,
            kills: row?.kills ?? 0,
          };
        }),
      }),
    onSuccess: () => {
      toast.success("本局成绩已录入");
      setRows({});
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const finish = useMutation({
    mutationFn: () =>
      api.post(`/organizer/tournaments/${encodeURIComponent(tournament.id)}/finish`, {}),
    onSuccess: () => {
      toast.success("比赛已结束，冠军已写入");
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const setRow = (teamID: string, patch: Partial<{ placement: number; kills: number }>) =>
    setRows((prev) => ({
      ...prev,
      [teamID]: {
        placement: patch.placement ?? prev[teamID]?.placement ?? 0,
        kills: patch.kills ?? prev[teamID]?.kills ?? 0,
      },
    }));

  return (
    <Card className="border-ember/40 p-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-line/70 pb-2.5">
        <h2 className="flex items-center gap-2 font-display text-base font-semibold uppercase tracking-[0.14em] text-ink">
          <SquarePen className="h-4 w-4 text-ember" />
          队长记分台
        </h2>
        <Badge tone="ion">创建者专用</Badge>
        <span className="ml-auto font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
          {statusLabel(tournament.status)} · 第 {tournament.roundsPlayed} / {tournament.totalMatches} 局
        </span>
      </div>

      {/* 阶段提示：没到比赛阶段就先讲清楚流程。 */}
      {tournament.status !== "ongoing" ? (
        <p className="mt-3 border border-line/70 bg-panel-2/40 px-3 py-2 text-[13px] leading-relaxed text-muted">
          {tournament.status === "registering" || tournament.status === "checkin"
            ? `当前${statusLabel(tournament.status)}：${
                tournament.status === "registering"
                  ? "队长邀请战队进报名，满员自动截止"
                  : "报名已截止，到点自动开赛"
              }。开赛后来这里开下一局、录成绩，打完后点「确认结束」。`
            : "比赛结束后积分已定格，冠军已写入。"}
        </p>
      ) : null}

      {/* 记分区：进行中才显示开局 / 录分。 */}
      {canScore || (tournament.status === "ongoing" && openMatch) ? (
        <div className="mt-3 space-y-3">
          {openMatch ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                  本局：M{openMatch.matchNumber}
                  {openMatch.mapName ? ` · ${openMatch.mapName}` : ""}
                </span>
                <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-ember">
                  待录 {confirmed.length} 队
                </span>
              </div>
              <div className="space-y-1.5">
                {confirmed.map((item, index) => {
                  const row = rows[item.team!.id];
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center gap-2 border border-line/70 bg-panel-2/30 px-2.5 py-1.5"
                    >
                      <TeamLogo
                        src={item.team!.logoUrl}
                        name={item.team!.name}
                        className="h-6 w-6"
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                        {item.team!.name}
                        {item.team!.tag ? (
                          <span className="ml-1.5 font-mono text-[11px] text-muted">
                            [{item.team!.tag}]
                          </span>
                        ) : null}
                      </span>
                      <label className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                        名次
                        <Input
                          type="number"
                          min={1}
                          max={Math.max(confirmed.length, 1)}
                          value={row?.placement || index + 1}
                          onChange={(event) =>
                            setRow(item.team!.id, {
                              placement: Number(event.target.value) || index + 1,
                            })
                          }
                          className="h-8 w-16 font-mono tabular-nums"
                          aria-label={`${item.team!.name} 名次`}
                        />
                      </label>
                      <label className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                        击杀
                        <Input
                          type="number"
                          min={0}
                          max={99}
                          value={row?.kills ?? 0}
                          onChange={(event) =>
                            setRow(item.team!.id, { kills: Number(event.target.value) || 0 })
                          }
                          className="h-8 w-16 font-mono tabular-nums"
                          aria-label={`${item.team!.name} 击杀`}
                        />
                      </label>
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={submitResults.isPending || confirmed.length === 0}
                  onClick={() => submitResults.mutate(openMatch.id)}
                >
                  {submitResults.isPending ? (
                    <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current border-t-transparent" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  提交本局成绩
                </Button>
                {tournament.roundsPlayed < tournament.totalMatches ? (
                  <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                    提交后自动累计积分 · 打满 {tournament.totalMatches} 局或手动结束均可收尾
                  </span>
                ) : null}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={createMatch.isPending}
                onClick={() => createMatch.mutate()}
              >
                {createMatch.isPending ? (
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current border-t-transparent" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                开下一局（M{tournament.roundsPlayed + 1}）
              </Button>
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                开局后在这台面板录每队名次与击杀
              </span>
            </div>
          )}
        </div>
      ) : null}

      {/* 手动收尾：进行中（含打满局数前）都能点，冠军按当前积分榜第一名写入。 */}
      {notFinished && tournament.status === "ongoing" ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            结束比赛：冠军按当前积分榜第一名写入并通知各队队长
          </span>
          <Button
            size="sm"
            variant="danger"
            disabled={finish.isPending}
            onClick={() => {
              if (
                !window.confirm(
                  "确认结束这场比赛？冠军按当前积分榜第一名写入，之后不再记分。",
                )
              )
                return;
              finish.mutate();
            }}
          >
            {finish.isPending ? (
              <span className="h-3.5 w-3.5 animate-spin rounded-full border border-current border-t-transparent" />
            ) : (
              <Flag className="h-3.5 w-3.5" />
            )}
            确认结束
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

export default CaptainScoringPanel;