import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Ban,
  ClipboardList,
  Crosshair,
  Crown,
  Download,
  Swords,
  ListOrdered,
  Loader2,
  RotateCcw,
  Send,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select } from "@/components/ui/form";
import { LiveDot, SectionTitle, TeamLogo } from "@/components/hud";
import { LegendIcon } from "@/components/LegendIcon";
import { adminKeys } from "@/features/admin/keys";
import { killsCapLabel, killsScore, placementPoints, rowScore } from "@/features/admin/scoring";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAuthStore } from "@/store/auth";
import type {
  MatchLegendsView,
  MatchLineupMember,
  MatchResultView,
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

/** 录分时每队每人选的传奇：teamId → userId → 传奇编号（空串 = 不记）。 */
type LegendDraft = Record<string, Record<string, string>>;

/** 一局里一支队只有 3 个人上场，和后端 maxLegendPicksPerTeam 一致。 */
const MAX_LEGENDS_PER_TEAM = 3;

const LINEUP_ROLE_LABELS: Record<MatchLineupMember["role"], string> = {
  captain: "队长",
  member: "队员",
  sub: "队员",
  mercenary: "雇佣兵",
};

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

/**
 * 带 Bearer 拉文件再触发浏览器下载。
 * 为什么不能写裸 <a href="/api/admin/...">：导出接口必须带 Authorization 头，
 * 而浏览器自己发起的链接导航不会附带页面里的 token，只会稳定拿到 401。
 * 所以统一走 fetch → blob → objectURL → a.download，token 取自 auth store。
 */
async function downloadCsvWithAuth(path: string, filename: string): Promise<void> {
  const token = useAuthStore.getState().token;
  const headers = new Headers({ Accept: "text/csv, text/plain, */*" });
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`/api${path}`, { headers });
  if (!response.ok) {
    // 失败时后端照样回 JSON 信封，把 message 透出来，裁判才知道是权限还是对局不存在
    const raw = await response.text();
    let message = `导出失败（HTTP ${response.status}）`;
    try {
      const payload = JSON.parse(raw) as { error?: { message?: string } };
      if (payload?.error?.message) message = payload.error.message;
    } catch {
      /* 非 JSON（网关错误页）就沿用上面的默认文案 */
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // 延后释放：同步 revoke 在部分浏览器上会把刚开始的下载一起掐掉
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
  // 导入：隐藏 file input 只负责选文件，读到的文本先放 draft，弹确认层再提交
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [importDraft, setImportDraft] = useState<{ name: string; csv: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  // 置零：记住要判负的队伍，确认层里展示，避免误点
  const [zeroTarget, setZeroTarget] = useState<MatchResultView | null>(null);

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

  // 每人用的传奇（选填）：名单、各队可选的人、本局已记的传奇都从这里来。
  const legendsQuery = useQuery({
    queryKey: [...qk.matches(tournament.id), matchId, "legends"] as const,
    queryFn: () => api.get<MatchLegendsView>(`/admin/matches/${encodeURIComponent(matchId)}/legends`),
    enabled: Boolean(matchId),
  });
  const legendOptions = legendsQuery.data?.legends ?? [];
  const lineupByTeam = useMemo(() => {
    const map = new Map<string, MatchLineupMember[]>();
    for (const team of legendsQuery.data?.teams ?? []) map.set(team.teamId, team.members);
    return map;
  }, [legendsQuery.data]);

  const [legendDraft, setLegendDraft] = useState<LegendDraft>({});
  const [legendSeededFor, setLegendSeededFor] = useState("");
  const [openLegendTeam, setOpenLegendTeam] = useState("");

  // 换了对局、或名单第一次拉到时，用本局已记的传奇铺底稿。
  useEffect(() => {
    const data = legendsQuery.data;
    if (!data || legendSeededFor === matchId) return;
    const draft: LegendDraft = {};
    for (const pick of data.picks) {
      draft[pick.teamId] = { ...(draft[pick.teamId] ?? {}), [pick.userId]: pick.legend };
    }
    setLegendDraft(draft);
    setLegendSeededFor(matchId);
    setOpenLegendTeam("");
  }, [legendsQuery.data, legendSeededFor, matchId]);

  /** 只算还在名单里的人：队员中途离队后，旧底稿里的人不再提交。 */
  const picksOf = useCallback(
    (teamId: string) => {
      const members = lineupByTeam.get(teamId) ?? [];
      const draft = legendDraft[teamId] ?? {};
      return members
        .filter((member) => Boolean(draft[member.userId]))
        .map((member) => ({ userId: member.userId, legend: draft[member.userId] }));
    },
    [legendDraft, lineupByTeam],
  );

  const setLegend = (teamId: string, userId: string, legend: string) => {
    setLegendDraft((prev) => ({ ...prev, [teamId]: { ...(prev[teamId] ?? {}), [userId]: legend } }));
  };

  // 已录成绩按名次排好，供「本局已有结果」列表展示与逐队置零
  const matchResults = useMemo(() => {
    const list = currentMatch?.results ?? [];
    return [...list].sort((a, b) => a.placement - b.placement);
  }, [currentMatch]);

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
      results: {
        teamId: string;
        placement: number;
        kills: number;
        legends: { userId: string; legend: string }[];
      }[];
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
      // 选手卡片的「比赛常用传奇」跟着变
      void queryClient.invalidateQueries({ queryKey: ["player"] });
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
      if (picksOf(row.teamId).length > MAX_LEGENDS_PER_TEAM) {
        return `第 ${row.placement} 名的传奇最多记 ${MAX_LEGENDS_PER_TEAM} 人（一局只有 3 人上场）`;
      }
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
        legends: picksOf(row.teamId),
      })),
    });
  };

  const noEligibleMatch = recordableMatches.length === 0;

  /**
   * 导入 / 置零都会让整张积分榜重算：
   * 四把键一起失效，录分面板、赛事详情页与前台列表才不会各说各话。
   */
  const refreshAfterScoreChange = (standings: StandingsView) => {
    setLastStandings(standings);
    setPushedAt(new Date().toISOString());
    void queryClient.invalidateQueries({ queryKey: qk.standings(tournament.id) });
    void queryClient.invalidateQueries({ queryKey: qk.matches(tournament.id) });
    void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
    void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
  };

  /** 导出：GET 当前局 results.csv；本局还没录分时后端回的就是只带表头的空模板。 */
  const exportMutation = useMutation({
    mutationFn: () => {
      if (!currentMatch) throw new Error("请先选择要导出的对局");
      const path = `/admin/tournaments/${encodeURIComponent(tournament.id)}/matches/${encodeURIComponent(
        currentMatch.id,
      )}/results.csv`;
      // 文件名带 slug 与局号：一次导出多局也不会互相覆盖
      const filename = `${tournament.slug || "tournament"}-r${currentMatch.matchNumber}-results.csv`;
      return downloadCsvWithAuth(path, filename);
    },
    onSuccess: () => {
      toast.success("已下载本局成绩 CSV；空局导出拿到的是导入模板");
    },
    onError: (error) => {
      toast.error((error as Error).message || "导出失败");
    },
  });

  /** 导入：整局替换，前端先弹确认层，避免点错文件直接洗掉成绩。 */
  const importMutation = useMutation({
    mutationFn: (vars: { matchId: string; csv: string }) =>
      api.post<StandingsView>(
        `/admin/tournaments/${encodeURIComponent(tournament.id)}/matches/${encodeURIComponent(
          vars.matchId,
        )}/results/import`,
        { csv: vars.csv },
      ),
    onSuccess: (standings) => {
      refreshAfterScoreChange(standings);
      toast.success(`第 ${matchNumber || "-"} 局成绩已整局替换`);
      setImportOpen(false);
      setImportDraft(null);
      setImportError(null);
    },
    onError: (error) => {
      // 后端对非法行返回 400 且 message 带行号：原样留在确认层，裁判照着行号改文件
      const message = (error as Error).message || "导入失败";
      setImportError(message);
      toast.error(message);
    },
  });

  /** 置零：把某一队在某一局的成绩判负清零，服务端重算后回最新积分榜。 */
  const zeroMutation = useMutation({
    mutationFn: (vars: { matchId: string; teamId: string }) =>
      api.post<StandingsView>(
        `/admin/matches/${encodeURIComponent(vars.matchId)}/results/${encodeURIComponent(vars.teamId)}/zero`,
      ),
    onSuccess: (standings) => {
      const tag = zeroTarget?.teamTag ?? "该队";
      refreshAfterScoreChange(standings);
      toast.success(`已把 ${tag} 本局判负置零`);
      setZeroTarget(null);
    },
    onError: (error) => {
      toast.error((error as Error).message || "置零失败");
    },
  });

  /** 每次点按钮都先清空 input.value，同一份文件连选两次也能触发 change。 */
  const openCsvPicker = () => {
    setImportError(null);
    const input = csvInputRef.current;
    if (!input) return;
    input.value = "";
    input.click();
  };

  const handleCsvPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const csv = await file.text();
      if (!csv.trim()) {
        toast.error("CSV 是空的，先确认文件内容");
        return;
      }
      setImportError(null);
      setImportDraft({ name: file.name, csv });
      setImportOpen(true);
    } catch {
      toast.error("读取文件失败，换一个 UTF-8 编码的 CSV 再试");
    }
  };

  const importRowCount = useMemo(
    () => (importDraft ? importDraft.csv.split(/\r?\n/).filter((line) => line.trim() !== "").length : 0),
    [importDraft],
  );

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
            <span className="mx-0.5 h-5 w-px bg-line" aria-hidden />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-3 text-[12px]"
              onClick={openCsvPicker}
              disabled={noEligibleMatch || importMutation.isPending}
              title="导入 CSV 会把本局成绩整局替换，弹窗里还能再确认一次"
            >
              <Upload className="h-3.5 w-3.5" /> 导入 CSV
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 px-3 text-[12px]"
              onClick={() => exportMutation.mutate()}
              disabled={noEligibleMatch || exportMutation.isPending}
              title="导出当前局成绩；本局还没录分时导出的是空模板"
            >
              {exportMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {exportMutation.isPending ? "导出中" : "导出 CSV"}
            </Button>
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleCsvPicked}
            />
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
                  <div className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">待录分局</div>
                  <div className="mt-1 font-display text-lg font-bold tabular-nums text-ion">
                    {recordableMatches.length}
                  </div>
                </div>
                <div className="border border-line/80 bg-black/30 px-3 py-2">
                  <div className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">参赛队伍</div>
                  <div className="mt-1 font-display text-lg font-bold tabular-nums text-ember">
                    {teams.length}
                  </div>
                </div>
              </div>
            </div>
          )}

          {matchResults.length > 0 ? (
            <div className="border border-line/70 bg-black/25">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 px-3 py-2">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-flare">
                  本局已录成绩（重新提交会整局覆盖）
                </div>
                <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                  {matchResults.length} 队 · 可逐队置零判负
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-line/70 text-left font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                      <th className="w-14 px-3 py-2 font-medium">名次</th>
                      <th className="px-3 py-2 font-medium">队伍</th>
                      <th className="w-16 px-3 py-2 text-right font-medium">击杀</th>
                      <th className="w-20 px-3 py-2 text-right font-medium">得分</th>
                      <th className="w-20 px-3 py-2 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matchResults.map((result) => (
                      <tr
                        key={result.teamId}
                        className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]"
                      >
                        <td className="px-3 py-1.5 font-mono text-[12px] tabular-nums text-ember">
                          P{result.placement}
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center gap-2">
                            <TeamLogo src={result.logoUrl} name={result.teamName} size="xs" />
                            <span className="truncate text-[13px] text-ink">{result.teamName}</span>
                            <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                              {result.teamTag}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono text-[12px] tabular-nums text-muted">
                          {result.kills}
                        </td>
                        <td className="px-3 py-1.5 text-right font-display text-sm font-bold tabular-nums text-ion">
                          {result.points}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-[12px] text-flare hover:bg-flare/10"
                            title={`把 ${result.teamTag} 本局判负置零`}
                            aria-label={`置零 ${result.teamTag} 本局成绩`}
                            disabled={zeroMutation.isPending}
                            onClick={() => setZeroTarget(result)}
                          >
                            <Ban className="h-3.5 w-3.5" /> 置零
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
            点每行的「传奇」记下队员这局用的传奇：只有记了传奇的人才会结算这局的个人积分，选手卡片也会统计常用传奇。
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
                    <tr className="border-b border-line/70 text-left font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                      <th className="w-16 py-2 pr-2 font-medium">名次</th>
                      <th className="py-2 pr-2 font-medium">队伍</th>
                      <th className="w-24 py-2 pr-2 font-medium">击杀</th>
                      <th className="w-28 py-2 pr-2 font-medium">名次分</th>
                      <th className="w-24 py-2 pr-2 text-right font-medium">本局得分</th>
                      <th className="w-28 py-2 text-right font-medium">传奇</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((row, index) => {
                      const lineup = row.teamId ? (lineupByTeam.get(row.teamId) ?? []) : [];
                      const pickedCount = row.teamId ? picksOf(row.teamId).length : 0;
                      const legendOpen = Boolean(row.teamId) && openLegendTeam === row.teamId;
                      return (
                      <Fragment key={row.placement}>
                      <tr
                        className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]"
                      >
                        <td className="py-1.5 pr-2">
                          <span className="clip-notch-sm inline-flex h-7 w-10 items-center justify-center border border-line bg-black/40 font-mono text-[12px] tabular-nums text-ember">
                            P{row.placement}
                          </span>
                        </td>
                        <td className="py-1.5 pr-2">
                          <Select
                            value={row.teamId}
                            aria-label={`第 ${row.placement} 名队伍`}
                            className="h-9 text-[13px]"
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
                            className="h-9 font-mono text-[13px] tabular-nums"
                            onChange={(event) => updateRow(index, { kills: event.target.value })}
                          />
                        </td>
                        <td className="py-1.5 pr-2 font-mono text-[12px] tabular-nums text-muted">
                          {placementPoints(row.placement)} 分
                        </td>
                        <td className="py-1.5 pr-2 text-right">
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
                        <td className="py-1.5 text-right">
                          <Button
                            type="button"
                            variant={pickedCount > 0 ? "secondary" : "ghost"}
                            size="sm"
                            className="h-8 px-2.5 text-[12px]"
                            disabled={!row.teamId || legendsQuery.isLoading}
                            aria-expanded={legendOpen}
                            aria-label={`第 ${row.placement} 名队员用的传奇`}
                            onClick={() => setOpenLegendTeam(legendOpen ? "" : row.teamId)}
                          >
                            <Swords className="h-3.5 w-3.5" />
                            {pickedCount}/{MAX_LEGENDS_PER_TEAM}
                          </Button>
                        </td>
                      </tr>
                      {legendOpen ? (
                        <tr className="border-b border-line/40 bg-black/25">
                          <td colSpan={6} className="px-2 py-3">
                            {lineup.length === 0 ? (
                              <p className="text-xs text-muted">这支队现在没有队员，记不了传奇。</p>
                            ) : (
                              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                                {lineup.map((member) => {
                                  const value = legendDraft[row.teamId]?.[member.userId] ?? "";
                                  const icon = legendOptions.find((legend) => legend.key === value)?.icon;
                                  return (
                                    <div key={member.userId} className="flex items-center gap-2">
                                      <span className="flex h-9 w-9 shrink-0 items-center justify-center border border-line bg-black/40 text-ink">
                                        {icon ? (
                                          <LegendIcon icon={icon} className="h-6 w-6" />
                                        ) : (
                                          <span className="font-mono text-[11px] text-muted/60">—</span>
                                        )}
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 truncate text-[12px] text-ink">
                                          <span className="truncate">{member.name}</span>
                                          <span className="shrink-0 font-mono text-[11px] text-muted">
                                            {LINEUP_ROLE_LABELS[member.role]}
                                          </span>
                                        </div>
                                        <Select
                                          value={value}
                                          aria-label={`${member.name} 这局用的传奇`}
                                          className="mt-1 h-8 text-[12px]"
                                          onChange={(event) => setLegend(row.teamId, member.userId, event.target.value)}
                                        >
                                          <option value="">— 没上场 / 不记 —</option>
                                          {legendOptions.map((legend) => (
                                            <option key={legend.key} value={legend.key}>
                                              {legend.name}
                                            </option>
                                          ))}
                                        </Select>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                            {pickedCount > MAX_LEGENDS_PER_TEAM ? (
                              <p className="mt-2 text-[12px] text-flare">
                                一局只有 3 人上场，最多记 {MAX_LEGENDS_PER_TEAM} 人。
                              </p>
                            ) : null}
                          </td>
                        </tr>
                      ) : null}
                      </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-3">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-[12px] tabular-nums text-muted">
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
            <div className="flex items-center gap-2 border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-300">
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
                  <tr className="border-b border-line/70 text-left font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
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
                      <td className="py-1.5 pr-2 font-mono text-[12px] tabular-nums text-muted">
                        {String(row.rank).padStart(2, "0")}
                      </td>
                      <td className="py-1.5 pr-2">
                        <div className="flex items-center gap-2">
                          <TeamLogo src={row.logoUrl} name={row.name} size="xs" />
                          <span className="truncate text-[13px] text-ink">{row.name}</span>
                          <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                            {row.tag}
                          </span>
                          {row.champion ? (
                            <Crown className="h-3.5 w-3.5 text-flare" aria-label="冠军" />
                          ) : row.matchPointEligible ? (
                            <Badge tone="flare">赛点</Badge>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-1.5 pr-2 text-right font-mono text-[12px] tabular-nums text-muted">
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
                <p className="mt-2 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                  仅显示前 10 名 · 共 {standingsRows.length} 支队伍
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 导入确认：整局替换是破坏性操作，单独一层确认，顺便把文件名与行数亮出来 */}
      <Dialog
        open={importOpen}
        onOpenChange={(next) => {
          setImportOpen(next);
          if (!next) {
            setImportDraft(null);
            setImportError(null);
          }
        }}
        title="导入 CSV 覆盖本局成绩"
        description={
          currentMatch
            ? `第 ${currentMatch.matchNumber} 局 · ${currentMatch.mapName}：导入后本局已录成绩会被整份文件替换。`
            : undefined
        }
        className="max-w-lg"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setImportOpen(false);
                setImportDraft(null);
                setImportError(null);
              }}
              disabled={importMutation.isPending}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={importMutation.isPending || !importDraft || !currentMatch}
              onClick={() => {
                if (!currentMatch || !importDraft) return;
                importMutation.mutate({ matchId: currentMatch.id, csv: importDraft.csv });
              }}
            >
              {importMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              {importMutation.isPending ? "导入中" : "确认整局替换"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="border border-line bg-void/40 px-3 py-2.5">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {importDraft?.name ?? "——"}
            </div>
            <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              {importRowCount} 行（含表头）· POST /admin/tournaments/:id/matches/:matchId/results/import
            </div>
          </div>

          <p className="text-[13px] leading-relaxed text-muted">
            导入会整局替换当前对局成绩：文件里没出现的队伍本局按无成绩处理。
            表头与导出的 CSV 保持一致最稳——先导出、改数字、再导入。
          </p>

          {importError ? (
            <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{importError}</span>
            </div>
          ) : null}
        </div>
      </Dialog>

      {/* 置零确认：判负直接改积分榜，确认层写清队伍与局号，避免误触 */}
      <Dialog
        open={zeroTarget !== null}
        onOpenChange={(next) => {
          if (!next) setZeroTarget(null);
        }}
        title="置零（判负）"
        description={
          zeroTarget && currentMatch
            ? `第 ${currentMatch.matchNumber} 局 · ${zeroTarget.teamTag} ${zeroTarget.teamName}`
            : undefined
        }
        className="max-w-lg"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setZeroTarget(null)}
              disabled={zeroMutation.isPending}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={zeroMutation.isPending || !zeroTarget || !currentMatch}
              onClick={() => {
                if (!zeroTarget || !currentMatch) return;
                zeroMutation.mutate({ matchId: currentMatch.id, teamId: zeroTarget.teamId });
              }}
            >
              {zeroMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Ban className="h-4 w-4" />
              )}
              {zeroMutation.isPending ? "置零中" : "确认判负置零"}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-muted">
          置零会把该队本局的名次分与击杀分一起清零（判负），积分榜立即重算并广播。
          只影响这一局，其它对局的成绩不受影响。
        </p>
      </Dialog>
    </div>
  );
}
