import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  KeyRound,
  MapPin,
  Radio,
  Save,
  ShieldAlert,
  SkipForward,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select } from "@/components/ui/form";
import { LiveDot, SectionTitle, TeamLogo, TournamentStatusBadge } from "@/components/hud";
import { adminKeys } from "@/features/admin/keys";
import { api, qk } from "@/lib/api";
import { formatFullDateTime, formatLabel, statusLabel } from "@/lib/format";
import type {
  MatchView,
  RegistrationView,
  TournamentStatus,
  TournamentView,
} from "@/lib/types";

/** 可创建的对局地图池。 */
export const MAP_POOL = [
  "World's Edge",
  "Storm Point",
  "Olympus",
  "E-District",
  "Broken Moon",
] as const;

interface StatusAction {
  status: TournamentStatus;
  label: string;
  hint: string;
  tone: "primary" | "secondary" | "ion" | "danger";
  danger?: boolean;
}

const TRANSITIONS: Record<TournamentStatus, StatusAction[]> = {
  draft: [
    {
      status: "registering",
      label: "开放报名",
      hint: "公开展示赛事并接收战队报名",
      tone: "primary",
    },
  ],
  registering: [
    {
      status: "checkin",
      label: "进入签到",
      hint: "报名截止，确认队伍开始签到",
      tone: "ion",
    },
    {
      status: "cancelled",
      label: "取消赛事",
      hint: "赛事作废，无法恢复",
      tone: "danger",
      danger: true,
    },
  ],
  checkin: [
    {
      status: "ongoing",
      label: "开赛",
      hint: "锁定名单并开放录分",
      tone: "primary",
    },
    {
      status: "cancelled",
      label: "取消赛事",
      hint: "赛事作废，无法恢复",
      tone: "danger",
      danger: true,
    },
  ],
  ongoing: [
    {
      status: "finished",
      label: "结束赛事",
      hint: "冻结积分榜并公布冠军",
      tone: "secondary",
      danger: true,
    },
    {
      status: "cancelled",
      label: "取消赛事",
      hint: "赛事作废，无法恢复",
      tone: "danger",
      danger: true,
    },
  ],
  finished: [],
  cancelled: [],
};

/** TournamentView 未在契约里声明 roomCode，但管理端 PATCH 可写，部分实现会回读。 */
type TournamentWithRoomCode = TournamentView & { roomCode?: string | null };

function RegistrationTable({
  rows,
  loading,
  empty,
  waitlist,
}: {
  rows: RegistrationView[];
  loading: boolean;
  empty: string;
  waitlist?: boolean;
}) {
  if (loading) {
    return (
      <div className="space-y-2">
        {[0, 1, 2].map((index) => (
          <div key={index} className="h-9 animate-pulse bg-white/5" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <p className="border border-dashed border-line/80 bg-black/20 px-3 py-6 text-center text-xs text-muted">
        {empty}
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="border-b border-line/70 text-left font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
            <th className="py-2 pr-2 font-medium">{waitlist ? "顺位" : "排名"}</th>
            <th className="py-2 pr-2 font-medium">队伍</th>
            <th className="py-2 pr-2 font-medium">规模</th>
            <th className="py-2 pr-2 font-medium">签到</th>
            <th className="py-2 text-right font-medium">总分</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((reg) => (
            <tr key={reg.id} className="border-b border-line/40 transition-colors last:border-0 hover:bg-white/[0.03]">
              <td className="py-1.5 pr-2 font-mono text-[11px] tabular-nums text-muted">
                {waitlist ? `W${reg.waitlistPos || "-"}` : reg.rank > 0 ? reg.rank : "-"}
              </td>
              <td className="py-1.5 pr-2">
                <div className="flex items-center gap-2">
                  <TeamLogo src={reg.team?.logoUrl} name={reg.team?.name ?? "未知战队"} size="xs" />
                  <div className="min-w-0 leading-tight">
                    <div className="truncate text-[12px] text-ink">{reg.team?.name ?? "未知战队"}</div>
                    <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                      {reg.team?.tag ?? "——"}
                    </div>
                  </div>
                </div>
              </td>
              <td className="py-1.5 pr-2 font-mono text-[11px] tabular-nums text-muted">
                {reg.teamSize} 人
              </td>
              <td className="py-1.5 pr-2">
                {reg.isCheckedIn ? (
                  <Badge tone="success">已签到</Badge>
                ) : (
                  <Badge tone="muted">未签到</Badge>
                )}
              </td>
              <td className="py-1.5 text-right font-mono text-[11px] tabular-nums text-ink">
                {reg.totalPoints}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ScheduleControl({ tournament }: { tournament: TournamentView }) {
  const queryClient = useQueryClient();
  const [pendingAction, setPendingAction] = useState<StatusAction | null>(null);
  const [roomDraft, setRoomDraft] = useState("");
  const [totalMatchesDraft, setTotalMatchesDraft] = useState(String(tournament.totalMatches));
  const [thresholdDraft, setThresholdDraft] = useState(String(tournament.matchPointThreshold));
  const [mapDraft, setMapDraft] = useState<string>(MAP_POOL[0]);

  const registrationsQuery = useQuery({
    queryKey: adminKeys.registrations(tournament.id),
    queryFn: () => api.get<{ items: RegistrationView[] }>(`/tournaments/${tournament.id}/registrations`),
  });

  const roomCodeQuery = useQuery({
    queryKey: adminKeys.roomCode(tournament.id),
    queryFn: () => api.get<{ roomCode: string }>(`/tournaments/${tournament.id}/room-code`),
    retry: false,
  });

  const storedRoomCode = (tournament as TournamentWithRoomCode).roomCode ?? "";
  const initialRoomCode = roomCodeQuery.data?.roomCode ?? storedRoomCode;

  useEffect(() => {
    setRoomDraft(initialRoomCode);
  }, [initialRoomCode]);

  useEffect(() => {
    setTotalMatchesDraft(String(tournament.totalMatches));
    setThresholdDraft(String(tournament.matchPointThreshold));
  }, [tournament.totalMatches, tournament.matchPointThreshold]);

  const statusMutation = useMutation({
    mutationFn: (status: TournamentStatus) =>
      api.patch<TournamentView>(`/admin/tournaments/${tournament.id}`, { status }),
    onSuccess: (_data, status) => {
      toast.success(`赛事状态已推进为「${statusLabel(status)}」`);
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
      void queryClient.invalidateQueries({ queryKey: qk.standings(tournament.id) });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const roomMutation = useMutation({
    mutationFn: (roomCode: string) =>
      api.patch<TournamentView>(`/admin/tournaments/${tournament.id}`, { roomCode }),
    onSuccess: () => {
      toast.success("房间码已下发，签到队员可查看");
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const paramsMutation = useMutation({
    mutationFn: (payload: { totalMatches: number; matchPointThreshold: number }) =>
      api.patch<TournamentView>(`/admin/tournaments/${tournament.id}`, payload),
    onSuccess: () => {
      toast.success("赛制参数已保存");
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const matchMutation = useMutation({
    mutationFn: (mapName: string) =>
      api.post<MatchView>(`/admin/tournaments/${tournament.id}/matches`, { mapName }),
    onSuccess: (match) => {
      toast.success(`第 ${match.matchNumber} 局已创建 · ${match.mapName}`);
      void queryClient.invalidateQueries({ queryKey: qk.matches(tournament.id) });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const registrations = registrationsQuery.data?.items ?? [];

  const confirmedTeams = useMemo(
    () => registrations.filter((reg) => reg.status === "confirmed"),
    [registrations],
  );
  const waitlistTeams = useMemo(
    () =>
      registrations
        .filter((reg) => reg.status === "waitlist")
        .sort((a, b) => a.waitlistPos - b.waitlistPos),
    [registrations],
  );

  const actions = TRANSITIONS[tournament.status] ?? [];
  const locked = actions.length === 0;

  const runAction = (action: StatusAction) => {
    if (action.danger) {
      setPendingAction(action);
      return;
    }
    statusMutation.mutate(action.status);
  };

  const confirmPending = () => {
    if (!pendingAction) return;
    statusMutation.mutate(pendingAction.status, {
      onSettled: () => setPendingAction(null),
    });
  };

  const saveRoomCode = () => {
    const trimmed = roomDraft.trim();
    if (!trimmed) {
      toast.error("房间码不能为空");
      return;
    }
    roomMutation.mutate(trimmed);
  };

  const saveParams = () => {
    const totalMatches = Number(totalMatchesDraft);
    const threshold = Number(thresholdDraft);
    if (!Number.isInteger(totalMatches) || totalMatches < 1 || totalMatches > 20) {
      toast.error("总局数必须是 1 - 20 的整数");
      return;
    }
    if (!Number.isInteger(threshold) || threshold < 10 || threshold > 200) {
      toast.error("赛点门槛必须是 10 - 200 的整数");
      return;
    }
    paramsMutation.mutate({ totalMatches, matchPointThreshold: threshold });
  };

  return (
    <div className="space-y-6">
      <SectionTitle
        index="01 / SCHEDULE"
        title="赛程控制"
        hint={`${formatFullDateTime(tournament.startsAt)} 开赛 · ${formatLabel(tournament.format)}`}
        action={
          <div className="flex items-center gap-2">
            {tournament.status === "ongoing" ? <LiveDot label="MATCH LIVE" /> : null}
            <TournamentStatusBadge status={tournament.status} />
          </div>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-ember" /> 状态机
            </CardTitle>
            <CardDescription>
              状态推进不可回退，结束与取消需要二次确认。当前进度锁定后仅管理员可改。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="border border-line/80 bg-black/30 px-3 py-2">
                <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">当前状态</div>
                <div className="mt-1 font-display text-lg font-bold uppercase tracking-[0.1em] text-white">
                  {statusLabel(tournament.status)}
                </div>
              </div>
              <div className="border border-line/80 bg-black/30 px-3 py-2">
                <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-muted">已打局数</div>
                <div className="mt-1 font-display text-lg font-bold tabular-nums text-ion">
                  {tournament.roundsPlayed} / {tournament.totalMatches}
                </div>
              </div>
            </div>

            {locked ? (
              <p className="border border-dashed border-line/80 bg-black/20 px-3 py-3 text-xs text-muted">
                赛事已进入终态（{statusLabel(tournament.status)}），没有可推进的下一步。
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {actions.map((action) => (
                  <Button
                    key={action.status}
                    variant={action.tone === "danger" ? "danger" : action.tone}
                    size="sm"
                    disabled={statusMutation.isPending}
                    onClick={() => runAction(action)}
                    title={action.hint}
                  >
                    {action.tone === "danger" ? (
                      <ShieldAlert className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowRight className="h-3.5 w-3.5" />
                    )}
                    {action.label}
                  </Button>
                ))}
              </div>
            )}

            <div className="space-y-1 text-[11px] leading-relaxed text-muted">
              <p>报名中 → 签到中 → 进行中 → 已结束（或任意阶段取消）。</p>
              <p>开赛会锁定参战名单，之后新增的确认队伍不会进入本场对局。</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-flare" /> 房间码与赛制
            </CardTitle>
            <CardDescription>房间码只对已签到队员解锁显示，改动会立即生效。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field>
              <Label htmlFor="room-code">房间码</Label>
              <div className="flex gap-2">
                <Input
                  id="room-code"
                  value={roomDraft}
                  onChange={(event) => setRoomDraft(event.target.value.toUpperCase())}
                  placeholder="例如 APEX-7421"
                  className="font-mono tracking-[0.2em]"
                  maxLength={40}
                />
                <Button
                  variant="secondary"
                  size="md"
                  onClick={saveRoomCode}
                  disabled={roomMutation.isPending}
                >
                  <Save className="h-3.5 w-3.5" />
                  {roomMutation.isPending ? "下发中" : "下发"}
                </Button>
              </div>
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <Label htmlFor="total-matches">总局数</Label>
                <Input
                  id="total-matches"
                  type="number"
                  min={1}
                  max={20}
                  value={totalMatchesDraft}
                  onChange={(event) => setTotalMatchesDraft(event.target.value)}
                  className="font-mono tabular-nums"
                />
              </Field>
              <Field>
                <Label htmlFor="threshold">赛点门槛</Label>
                <Input
                  id="threshold"
                  type="number"
                  min={10}
                  max={200}
                  value={thresholdDraft}
                  onChange={(event) => setThresholdDraft(event.target.value)}
                  className="font-mono tabular-nums"
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                上限 {tournament.maxTeams} 队 · 单局击杀上限 {tournament.killsCapPerMatch || "不限"}
              </p>
              <Button variant="secondary" size="sm" onClick={saveParams} disabled={paramsMutation.isPending}>
                <Save className="h-3.5 w-3.5" />
                {paramsMutation.isPending ? "保存中" : "保存参数"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-ion" /> 创建下一局
          </CardTitle>
          <CardDescription>
            每创建一个对局，录分面板就会多出一行可选局。已录分的局不会重复创建。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field className="flex-1">
              <Label htmlFor="map-name">地图</Label>
              <Select
                id="map-name"
                value={mapDraft}
                onChange={(event) => setMapDraft(event.target.value)}
              >
                {MAP_POOL.map((map) => (
                  <option key={map} value={map}>
                    {map}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              variant="primary"
              onClick={() => matchMutation.mutate(mapDraft)}
              disabled={matchMutation.isPending || tournament.status === "finished" || tournament.status === "cancelled"}
            >
              <SkipForward className="h-4 w-4" />
              {matchMutation.isPending ? "创建中" : `创建第 ${tournament.roundsPlayed + 1} 局`}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-ember" /> 确认队伍
              <Badge tone="ember">{confirmedTeams.length} / {tournament.maxTeams}</Badge>
            </CardTitle>
            <CardDescription>签到状态实时同步，录分面板只使用这里已确认的队伍。</CardDescription>
          </CardHeader>
          <CardContent>
            <RegistrationTable
              rows={confirmedTeams}
              loading={registrationsQuery.isLoading}
              empty="还没有确认的队伍，先在报名阶段通过队长报名。"
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-flare" /> 候补队列
              <Badge tone="flare">{waitlistTeams.length} 支</Badge>
            </CardTitle>
            <CardDescription>有队伍退赛时按顺位自动递补。</CardDescription>
          </CardHeader>
          <CardContent>
            <RegistrationTable
              rows={waitlistTeams}
              loading={registrationsQuery.isLoading}
              empty="候补队列为空。"
              waitlist
            />
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
        title="确认危险操作"
        description="该操作会立即广播到所有前端，且无法回退。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingAction(null)}>
              再想想
            </Button>
            <Button variant="danger" onClick={confirmPending} disabled={statusMutation.isPending}>
              <ShieldAlert className="h-4 w-4" />
              {statusMutation.isPending ? "执行中" : "确认执行"}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-ink">
          <p>
            即将把赛事状态推进为
            <span className="mx-1 font-display text-base font-bold uppercase tracking-[0.12em] text-ember">
              {pendingAction ? statusLabel(pendingAction.status) : ""}
            </span>
            。
          </p>
          <p className="text-xs leading-relaxed text-muted">
            {pendingAction?.hint ?? "操作确认后立即执行。"}；积分榜与赛事详情会通过 SSE 推送刷新。
          </p>
        </div>
      </Dialog>
    </div>
  );
}
