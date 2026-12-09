import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ClipboardList,
  Crosshair,
  Crown,
  ListOrdered,
  RotateCcw,
  Send,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Label, Select } from "@/components/ui/form";
import { LiveDot, SectionTitle, TeamLogo } from "@/components/hud";
import { adminKeys } from "@/features/admin/keys";
import { killsCapLabel, killsScore, placementPoints, rowScore } from "@/features/admin/scoring";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type {
  MatchView,
  RegistrationView,
  StandingRow,
  StandingsView,
  TeamBrief,
  TournamentView,
} from "@/lib/types";

interface RowDraft {
  placement: number;
  teamId: string;
  kills: string;
}

const MATCH_STATUS_LABELS: Record<MatchView["status"], string> = {
  scheduled: "待开始",
  live: "进行中",
  completed: "已录分",
};

function isRecordable(match: MatchView): boolean {
  if (match.status === "live") return true;
  return !match.results || match.results.length === 0;
}

function buildRows(teams: TeamBrief[]): RowDraft[] {
  return teams.map((team, index) => ({ placement: index + 1, teamId: team.id, kills: "0" }));
}

function parseKills(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return 0;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function ScoreEntryPanel({ tournament }: { tournament: TournamentView }) {
  const queryClient = useQueryClient();

  const matchesQuery = useQuery({
    queryKey: qk.matches(tournament.id),
    queryFn: () => api.get<{ items: MatchView[] }>(`/tournaments/${tournament.id}/matches`),
  });

  const registrationsQuery = useQuery({
    queryKey: adminKeys.registrations(tournament.id),
    queryFn: () =>
      api.get<{ items: RegistrationView[] }>(`/tournaments/${tournament.id}/registrations`),
  });

  const standingsQuery = useQuery({
    queryKey: qk.standings(tournament.id),
    queryFn: () => api.get<StandingsView>(`/tournaments/${tournament.id}/standings`),
  });

  const teams = useMemo<TeamBrief[]>(() => {
    const list: TeamBrief[] = [];
    for (const reg of registrationsQuery.data?.items ?? []) {
      if (reg.status === "confirmed" && reg.team) list.push(reg.team);
    }
    return list;
  }, [registrationsQuery.data]);

  const teamSignature = useMemo(() => teams.map((team) => team.id).join("|"), [teams]);

  const [rows, setRows] = useState<RowDraft[]>([]);
  const [seededSignature, setSeededSignature] = useState<string>("__init__");
  const [pickedMatchId, setPickedMatchId] = useState<string>("");
  const [lastStandings, setLastStandings] = useState<StandingsView | null>(null);
  const [pushedAt, setPushedAt] = useState<string>("");

  useEffect(() => {
    if (seededSignature === teamSignature) return;
    setSeededSignature(teamSignature);
    setRows(buildRows(teams));
  }, [seededSignature, teamSignature, teams]);

  const matches = matchesQuery.data?.items ?? [];
  const recordableMatches = useMemo(() => matches.filter(isRecordable), [matches]);

  const matchId = useMemo(() => {
    if (pickedMatchId && recordableMatches.some((match) => match.id === pickedMatchId)) {
      return pickedMatchId;
    }
    return recordableMatches[0]?.id ?? "";
  }, [pickedMatchId, recordableMatches]);

  const currentMatch = matches.find((match) => match.id === matchId) ?? null;
  const matchNumber = currentMatch?.matchNumber ?? 0;

  const standingsRows: StandingRow[] = (standingsQuery.data ?? lastStandings)?.rows ?? [];
  const summary = lastStandings ?? standingsQuery.data ?? null;
  const killsCap = tournament.killsCapPerMatch;

  const preview = useMemo(
    () =>
      rows.map((row) => {
        const kills = parseKills(row.kills);
        const safeKills = Number.isFinite(kills) && kills > 0 ? kills : 0;
        return {
          ...row,
          killsNumber: safeKills,
          total: rowScore(row.placement, safeKills, killsCap),
          capped: killsCap > 0 && safeKills > killsCap,
        };
      }),
    [rows, killsCap],
  );

  const previewTotal = preview.reduce((sum, row) => sum + row.total, 0);
  const previewKills = preview.reduce((sum, row) => sum + row.killsNumber, 0);
  const duplicateTeamId = useMemo(() => {
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row.teamId) continue;
      if (seen.has(row.teamId)) return row.teamId;
      seen.add(row.teamId);
    }
    return "";
  }, [rows]);

  const updateRow = useCallback((index: number, patch: Partial<RowDraft>) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }, []);

  const fillByStandings = () => {
    if (standingsRows.length === 0) {
      toast.error("积分榜还没有数据，无法按排名填充");
      return;
    }
    const teamById = new Map(teams.map((team) => [team.id, team]));
    const orderedIds: string[] = [];
    for (const standing of standingsRows) {
      if (teamById.has(standing.teamId) && !orderedIds.includes(standing.teamId)) {
        orderedIds.push(standing.teamId);
      }
    }
    for (const team of teams) {
      if (!orderedIds.includes(team.id)) orderedIds.push(team.id);
    }
    setRows((prev) =>
      prev.map((row, index) => ({
        ...row,
        teamId: orderedIds[index] ?? "",
      })),
    );
    toast.success("已按当前积分榜顺位填充队伍");
  };

  const resetRows = () => {
    setRows(buildRows(teams));
    toast.message("已重置为名单顺序");
  };

  const submitMutation = useMutation({
    mutationFn: (payload: {
      matchId: string;
      results: { teamId: string; placement: number; kills: number }[];
    }) =>
      api.post<StandingsView>(`/admin/matches/${payload.matchId}/results`, {
        results: payload.results,
      }),
    onSuccess: (standings, payload) => {
      setLastStandings(standings);
      setPushedAt(new Date().toISOString());
      if (standings.champion) {
        toast.success(`冠军诞生：${standings.champion.name}，积分榜已冻结`);
      } else {
        toast.success(`第 ${matchNumber} 局结果已提交，已推送 ${payload.results.length} 支队伍`);
      }
      void queryClient.invalidateQueries({ queryKey: qk.standings(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.matches(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const validate = (): string | null => {
    if (!currentMatch) return "请先选择要录分的对局";
    if (rows.length === 0) return "赛事还没有已确认的队伍，无法录分";
    if (rows.length > 20) return "单局最多 20 支队伍";
    const picked = new Set<string>();
    for (const row of rows) {
      if (!row.teamId) return `第 ${row.placement} 名还没有选择队伍`;
      if (picked.has(row.teamId)) return `第 ${row.placement} 名重复选择了同一支队伍`;
      picked.add(row.teamId);
      const kills = parseKills(row.kills);
      if (!Number.isInteger(kills)) return `第 ${row.placement} 名击杀数需要填写整数`;
      if (kills < 0) return `第 ${row.placement} 名击杀数不能为负`;
      if (kills > 99) return `第 ${row.placement} 名击杀数不要超过 99`;
    }
    return null;
  };

  const handleSubmit = () => {
    const error = validate();
    if (error) {
      toast.error(error);
      return;
    }
    if (!currentMatch) return;
    submitMutation.mutate({
      matchId: currentMatch.id,
      results: rows.map((row) => ({
        teamId: row.teamId,
        placement: row.placement,
        kills: parseKills(row.kills),
      })),
    });
  };

  const noEligibleMatch = recordableMatches.length === 0;

  return (
    <div className="space-y-6">
      <SectionTitle
        index="02 / SCORE INPUT"
        title="本局录分"
        hint="名次与击杀录入后按 ALGS 名次分表实时折算，提交即广播。"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="ion">{tournament.format === "match_point" ? "赛点制" : "积分制"}</Badge>
            <Badge tone="default">{killsCapLabel(killsCap)}</Badge>
            {tournament.status === "ongoing" ? <LiveDot label="LIVE" /> : null}
          </div>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ClipboardList className="h-4 w-4 text-ember" /> 选择对局
          </CardTitle>
          <CardDescription>
            只有「进行中」或「尚未录分」的对局可以提交结果；已录分的对局会进入只读回看。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {matchesQuery.isLoading ? (
            <div className="h-10 animate-pulse bg-white/5" />
          ) : noEligibleMatch ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-line/80 bg-black/20 px-3 py-3">
              <p className="text-xs text-muted">
                当前没有可录分的对局，先在「赛程控制」里创建下一局。
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => queryClient.invalidateQueries({ queryKey: qk.matches(tournament.id) })}
              >
                刷新对局
              </Button>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <Label htmlFor="match-select">本局对局</Label>
                <Select
                  id="match-select"
                  value={matchId}
                  onChange={(event) => setPickedMatchId(event.target.value)}
                >
                  {recordableMatches.map((match) => (
                    <option key={match.id} value={match.id}>
                      第 {match.matchNumber} 局 · {match.mapName} · {MATCH_STATUS_LABELS[match.status]}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <div className="border border-line/80 bg-black/30 px-3 py-2">
                  <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">待录分局</div>
                  <div className="mt-1 font-display text-lg font-bold tabular-nums text-ion">
                    {recordableMatches.length}
                  </div>
                </div>
                <div className="border border-line/80 bg-black/30 px-3 py-2">
                  <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">参赛队伍</div>
                  <div className="mt-1 font-display text-lg font-bold tabular-nums text-ember">
                    {teams.length}
                  </div>
                </div>
              </div>
            </div>
          )}

          {currentMatch && currentMatch.results && currentMatch.results.length > 0 ? (
            <div className="border border-line/70 bg-black/25 px-3 py-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-flare">
                本局已有结果（重新提交会覆盖）
              </div>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
                {currentMatch.results.slice(0, 6).map((result) => (
                  <span key={result.teamId}>
                    P{result.placement} {result.teamTag} · {result.points} 分
                  </span>
                ))}
                {currentMatch.results.length > 6 ? <span>…</span> : null}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Crosshair className="h-4 w-4 text-ion" /> 名次与击杀
            <Badge tone="ember">{rows.length} 行</Badge>
          </CardTitle>
          <CardDescription>
            名次按行序 1 → N 自动连续，队伍不可重复。击杀按 1 杀 1 分计入，名次分表固定为 ALGS 标准表。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {registrationsQuery.isLoading ? (
            <div className="space-y-2">
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="h-10 animate-pulse bg-white/5" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <p className="border border-dashed border-line/80 bg-black/20 px-3 py-6 text-center text-xs text-muted">
              赛事还没有确认队伍，无法生成名次行。
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                      <th className="w-16 py-2 pr-2 font-medium">名次</th>
                      <th className="py-2 pr-2 font-medium">队伍</th>
                      <th className="w-24 py-2 pr-2 font-medium">击杀</th>
                      <th className="w-28 py-2 pr-2 font-medium">名次分</th>
                      <th className="w-24 py-2 text-right font-medium">本局得分</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((row, index) => (
                      <tr
                        key={row.placement}
                        className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]"
                      >
                        <td className="py-1.5 pr-2">
                          <span className="clip-notch-sm inline-flex h-7 w-10 items-center justify-center border border-line bg-black/40 font-mono text-[11px] tabular-nums text-ember">
                            P{row.placement}
                          </span>
                        </td>
                        <td className="py-1.5 pr-2">
                          <Select
                            value={row.teamId}
                            aria-label={`第 ${row.placement} 名队伍`}
                            className="h-9 text-[12px]"
                            onChange={(event) => updateRow(index, { teamId: event.target.value })}
                          >
                            <option value="">— 未选择 —</option>
                            {teams.map((team) => {
                              const takenByOther = rows.some(
                                (other, otherIndex) => otherIndex !== index && other.teamId === team.id,
                              );
                              const isDuplicate = duplicateTeamId === team.id && row.teamId === team.id;
                              return (
                                <option key={team.id} value={team.id} disabled={takenByOther && !isDuplicate}>
                                  {team.tag} · {team.name}
                                  {takenByOther && !isDuplicate ? "（已占用）" : ""}
                                </option>
                              );
                            })}
                          </Select>
                        </td>
                        <td className="py-1.5 pr-2">
                          <Input
                            type="number"
                            min={0}
                            max={99}
                            inputMode="numeric"
                            aria-label={`第 ${row.placement} 名击杀数`}
                            value={row.kills}
                            className="h-9 font-mono text-[12px] tabular-nums"
                            onChange={(event) => updateRow(index, { kills: event.target.value })}
                          />
                        </td>
                        <td className="py-1.5 pr-2 font-mono text-[11px] tabular-nums text-muted">
                          {placementPoints(row.placement)} 分
                        </td>
                        <td className="py-1.5 text-right">
                          <span className="inline-flex items-center gap-1 font-display text-base font-bold tabular-nums text-ion">
                            {row.total}
                            {row.capped ? (
                              <TriangleAlert
                                className="h-3 w-3 text-flare"
                                aria-label={`击杀超过上限，按 ${killsScore(row.killsNumber, killsCap)} 分计`}
                              />
                            ) : null}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-3">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[11px] tabular-nums text-muted">
                  <span>
                    本局总击杀 <span className="text-ink">{previewKills}</span>
                  </span>
                  <span>
                    本局总分 <span className="text-ember">{previewTotal}</span>
                  </span>
                  {duplicateTeamId ? (
                    <span className="text-flare">存在重复队伍，请修正后再提交</span>
                  ) : (
                    <span className="text-emerald-300">队伍无重复 · 名次连续 1 - {rows.length}</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={resetRows}>
                    <RotateCcw className="h-3.5 w-3.5" /> 重置
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={fillByStandings}
                    disabled={standingsRows.length === 0}
                  >
                    <ListOrdered className="h-3.5 w-3.5" /> 按当前排名填充
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={handleSubmit}
                    disabled={submitMutation.isPending || noEligibleMatch}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {submitMutation.isPending
                      ? "提交中"
                      : `提交第 ${matchNumber || "-"} 局结果`}
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-flare" /> 最新积分榜
            <Badge tone={summary?.frozen ? "flare" : "ion"}>
              {summary?.frozen ? "已冻结" : "实时"}
            </Badge>
          </CardTitle>
          <CardDescription>
            共 {summary?.roundsPlayed ?? 0} 局已计入，赛点门槛 {summary?.matchPointThreshold ?? tournament.matchPointThreshold} 分。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {pushedAt ? (
            <div className="flex items-center gap-2 border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-300">
              <ListOrdered className="h-3.5 w-3.5" />
              积分榜已于 {formatDateTime(pushedAt)} 更新，SSE 已推送到所有前端。
            </div>
          ) : null}

          {standingsRows.length === 0 ? (
            <p className="border border-dashed border-line/80 bg-black/20 px-3 py-6 text-center text-xs text-muted">
              积分榜还没有数据，提交第一局结果后即可查看。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                    <th className="w-12 py-2 pr-2 font-medium">名次</th>
                    <th className="py-2 pr-2 font-medium">队伍</th>
                    <th className="w-16 py-2 pr-2 text-right font-medium">击杀</th>
                    <th className="w-20 py-2 text-right font-medium">总分</th>
                  </tr>
                </thead>
                <tbody>
                  {standingsRows.slice(0, 10).map((row) => (
                    <tr
                      key={row.teamId}
                      className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]"
                    >
                      <td className="py-1.5 pr-2 font-mono text-[11px] tabular-nums text-muted">
                        {String(row.rank).padStart(2, "0")}
                      </td>
                      <td className="py-1.5 pr-2">
                        <div className="flex items-center gap-2">
                          <TeamLogo src={row.logoUrl} name={row.name} size="xs" />
                          <span className="truncate text-[12px] text-ink">{row.name}</span>
                          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                            {row.tag}
                          </span>
                          {row.champion ? (
                            <Crown className="h-3.5 w-3.5 text-flare" aria-label="冠军" />
                          ) : row.matchPointEligible ? (
                            <Badge tone="flare">赛点</Badge>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-1.5 pr-2 text-right font-mono text-[11px] tabular-nums text-muted">
                        {row.totalKills}
                      </td>
                      <td className="py-1.5 text-right font-display text-sm font-bold tabular-nums text-ember">
                        {row.totalPoints}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {standingsRows.length > 10 ? (
                <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                  仅显示前 10 名 · 共 {standingsRows.length} 支队伍
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
