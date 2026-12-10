import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Key, Loader2, LogIn, ShieldCheck, Ticket, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Label, Select } from "@/components/ui/form";
import { RegStatusBadge, TeamLogo } from "@/components/hud";
import { RegistrationFormDialog } from "@/features/tournament/RegistrationFormDialog";
import { useSecondTick } from "@/features/tournament/useTournamentStream";
import { api, qk } from "@/lib/api";
import { countdown } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import type { RegistrationView, TeamView, TournamentView } from "@/lib/types";

function mainRosterCount(team: TeamView): number {
  return team.members.filter((member) => member.role !== "sub").length;
}

function InfoCell({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="border border-line/70 bg-white/[0.02] p-2.5">
      <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{label}</div>
      <div
        className={cn(
          "mt-1 font-display text-lg font-bold leading-none tabular-nums",
          accent ?? "text-white",
        )}
      >
        {value}
      </div>
    </div>
  );
}

export function RegistrationPanel({ tournament }: { tournament: TournamentView }) {
  const queryClient = useQueryClient();
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const registration = tournament.myRegistration ?? null;
  useSecondTick();

  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  /** 提交报名改为先开资料表单（QQ / 段位截图 / 徽章 / 阵容），由对话框负责 POST。 */
  const [formOpen, setFormOpen] = useState(false);

  const teamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const teams = teamsQuery.data?.items ?? [];
  const myTeam = registration?.team ? teams.find((item) => item.id === registration.team?.id) : null;
  const isCaptain = myTeam?.captainId === user?.id;
  const captainTeams = teams.filter((team) => team.captainId === user?.id);

  useEffect(() => {
    if (captainTeams.length === 1 && !selectedTeamId) {
      setSelectedTeamId(captainTeams[0].id);
    }
  }, [captainTeams, selectedTeamId]);

  /**
   * 路由里的赛事标识可能是 slug 也可能是 UUID，缓存 key 因此不唯一；
   * 这里按 key 前缀失效，确保无论详情页用哪个标识都能刷新（只会重取当前挂载的查询）。
   */
  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["tournament"] });
    void queryClient.invalidateQueries({ queryKey: ["standings"] });
    void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
  };

  const checkinMutation = useMutation({
    mutationFn: () => api.post<RegistrationView>(`/tournaments/${tournament.id}/checkin`),
    onSuccess: () => {
      toast.success("签到成功，房间码已解锁");
      invalidateAll();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const withdrawMutation = useMutation({
    mutationFn: () => api.post<void>(`/tournaments/${tournament.id}/withdraw`),
    onSuccess: () => {
      toast.success("已退出报名，名额已释放给候补队伍");
      setWithdrawOpen(false);
      setRoomCode(null);
      invalidateAll();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const roomCodeMutation = useMutation({
    mutationFn: () =>
      api.get<{ roomCode: string }>(`/tournaments/${tournament.id}/room-code`),
    onSuccess: (data) => {
      setRoomCode(data.roomCode);
      toast.success("房间码已获取");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const copyRoomCode = async () => {
    if (!roomCode) return;
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      toast.success("房间码已复制到剪贴板");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("复制失败，请手动选中房间码复制");
    }
  };

  /* ---------- 未登录 ---------- */
  if (!token) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>报名通道</CardTitle>
          <CardDescription>由队长代表战队提交报名，3 人主力齐整才能参赛。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="border border-line/70 bg-black/25 px-4 py-6 text-center">
            <LogIn className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              登录后即可查看我的战队、提交报名与签到。
            </p>
            <Link to="/login" className="mt-4 block">
              <Button className="w-full">登录 / 注册</Button>
            </Link>
          </div>
        </CardContent>
      </Card>
    );
  }

  /* ---------- 已有报名 ---------- */
  if (registration) {
    const team = registration.team;
    const canCheckin =
      isCaptain &&
      registration.status === "confirmed" &&
      tournament.status === "checkin" &&
      !registration.isCheckedIn;
    const canFetchRoomCode =
      registration.status === "confirmed" && registration.isCheckedIn && tournament.roomCodeUnlocked;
    const badges = registration.seasonBadges ?? [];
    const roster = registration.roster ?? [];
    const hasProfile =
      Boolean(registration.contactQq) ||
      Boolean(registration.lastRankScreenshotUrl) ||
      badges.length > 0 ||
      roster.length > 0;

    return (
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <CardTitle>我的报名</CardTitle>
            <RegStatusBadge status={registration.status} />
          </div>
          <CardDescription>
            {registration.status === "waitlist"
              ? "当前在候补队列，名额释放后会自动递补。"
              : registration.status === "confirmed"
                ? "名额已确认，请在签到窗口内完成签到。"
                : registration.status === "disqualified"
                  ? "该报名已被取消资格，请联系裁判。"
                  : "报名已提交，等待裁判确认。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3 border border-line/70 bg-white/[0.02] p-3">
            <TeamLogo src={team?.logoUrl} name={team?.name ?? "我的战队"} size="sm" />
            <div className="min-w-0">
              <div className="truncate font-display text-sm font-semibold tracking-wide text-ink">
                {team?.name ?? "未知战队"}
              </div>
              <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                {team?.tag ?? "—"} · 阵容 {registration.teamSize} 人
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <InfoCell
              label="候补位次"
              value={registration.waitlistPos > 0 ? `#${registration.waitlistPos}` : "—"}
              accent="text-flare"
            />
            <InfoCell
              label="签到状态"
              value={registration.isCheckedIn ? "已签到" : "未签到"}
              accent={registration.isCheckedIn ? "text-emerald-300" : "text-muted"}
            />
          </div>

          {hasProfile ? (
            <div className="space-y-2.5 border border-line/70 bg-panel-2/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                  报名资料
                </span>
                <Badge tone="muted">仅本人与裁判可见</Badge>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                    联系 QQ
                  </div>
                  <div className="mt-0.5 truncate font-mono tabular-nums text-ink">
                    {registration.contactQq || "—"}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                    上赛季段位截图
                  </div>
                  {registration.lastRankScreenshotUrl ? (
                    <a
                      href={registration.lastRankScreenshotUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-0.5 block truncate text-ember underline-offset-2 hover:underline"
                    >
                      查看截图
                    </a>
                  ) : (
                    <div className="mt-0.5 text-muted">—</div>
                  )}
                </div>
              </div>

              {badges.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {badges.map((badge) => (
                    <Badge key={badge} tone="ember">
                      {badge}
                    </Badge>
                  ))}
                </div>
              ) : null}

              {roster.length > 0 ? (
                <ul className="space-y-1">
                  {roster.map((entry, index) => (
                    <li
                      key={`${entry.nickname}-${index}`}
                      className="flex items-center justify-between gap-2 border border-line/60 bg-void/40 px-2.5 py-1.5"
                    >
                      <span className="min-w-0 truncate text-xs text-ink">
                        {entry.nickname || "—"}
                      </span>
                      <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                        {entry.eaId || "—"} · {entry.rankTier || "未定级"}
                      </span>
                      {entry.rankScreenshotUrl ? (
                        <a
                          href={entry.rankScreenshotUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 font-mono text-[12px] uppercase tracking-[0.14em] text-ember underline-offset-2 hover:underline"
                        >
                          截图
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2 border border-line/70 bg-black/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                房间码
              </span>
              {tournament.roomCodeUnlocked ? (
                <Badge tone="ion">已解锁</Badge>
              ) : (
                <Badge tone="muted">未解锁</Badge>
              )}
            </div>

            {canFetchRoomCode ? (
              roomCode ? (
                <div className="border border-ion/40 bg-ion/[0.08] p-3">
                  <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ion">
                    房间码
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="font-mono text-2xl leading-none tracking-[0.24em] text-white tabular-nums">
                      {roomCode}
                    </span>
                    <Button size="sm" variant="ion" onClick={() => void copyRoomCode()}>
                      {copied ? <ShieldCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? "已复制" : "复制"}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  variant="ion"
                  className="w-full"
                  disabled={roomCodeMutation.isPending}
                  onClick={() => roomCodeMutation.mutate()}
                >
                  {roomCodeMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Key className="h-4 w-4" />
                  )}
                  获取房间码
                </Button>
              )
            ) : registration.status === "confirmed" && registration.isCheckedIn ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">签到结束后统一解锁</span>
                <span className="font-mono text-sm tabular-nums text-flare">
                  {countdown(tournament.checkinClosesAt)}
                </span>
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-muted">
                完成签到后即可查看房间码。
              </p>
            )}
          </div>

          {canCheckin ? (
            <Button
              className="w-full"
              disabled={checkinMutation.isPending}
              onClick={() => checkinMutation.mutate()}
            >
              {checkinMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ShieldCheck className="h-4 w-4" />
              )}
              确认签到
            </Button>
          ) : null}

          {!isCaptain ? (
            <p className="text-xs leading-relaxed text-muted">仅队长可执行签到与退赛；你可以查看报名与房间码。</p>
          ) : null}

          {registration.status === "confirmed" && tournament.status === "checkin" && registration.isCheckedIn ? (
            <p className="flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" /> 签到已完成
            </p>
          ) : null}

          {tournament.status === "checkin" && registration.status === "confirmed" ? (
            <div className="flex items-center justify-between border border-line/60 bg-white/[0.02] px-3 py-2 text-xs text-muted">
              <span>签到窗口剩余</span>
              <span className="font-mono tabular-nums text-flare">
                {countdown(tournament.checkinClosesAt)}
              </span>
            </div>
          ) : null}

          {tournament.status === "registering" && isCaptain ? (
            <Button
              variant="outline"
              className="w-full"
              onClick={() => setWithdrawOpen(true)}
              disabled={withdrawMutation.isPending}
            >
              退出报名
            </Button>
          ) : null}

          <p className="font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
            房间码仅对已确认且已签到队伍可见；退出报名仅限报名阶段，由队长操作。
          </p>
        </CardContent>

        <Dialog
          open={withdrawOpen}
          onOpenChange={setWithdrawOpen}
          title="退出报名"
          description="退出后名额立即释放给候补队伍，无法撤回。"
          footer={
            <>
              <Button variant="secondary" onClick={() => setWithdrawOpen(false)}>
                取消
              </Button>
              <Button
                variant="danger"
                disabled={withdrawMutation.isPending}
                onClick={() => withdrawMutation.mutate()}
              >
                {withdrawMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                确认退出
              </Button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-muted">
            确认以
            <span className="mx-1 font-display text-ink">{team?.name ?? "当前战队"}</span>
            身份退出本赛事？退出后需重新报名并可能排到候补队尾。
          </p>
        </Dialog>
      </Card>
    );
  }

  /* ---------- 未报名 ---------- */
  const selectedTeam = captainTeams.find((team) => team.id === selectedTeamId) ?? null;
  const selectedMains = selectedTeam ? mainRosterCount(selectedTeam) : 0;
  const canRegister =
    tournament.status === "registering" &&
    Boolean(selectedTeam) &&
    selectedMains >= 3;

  return (
    <Card>
      <CardHeader>
        <CardTitle>报名通道</CardTitle>
        <CardDescription>
          {tournament.status === "registering"
            ? "选择战队提交报名，确认后名额进入已确认队列。"
            : `当前赛事状态为「${tournament.status === "checkin" ? "签到中" : tournament.status === "ongoing" ? "进行中" : tournament.status === "finished" ? "已结束" : "筹备中"}」，报名已关闭。`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {teamsQuery.isLoading ? (
          <p className="text-xs text-muted">正在加载我的战队…</p>
        ) : teams.length === 0 ? (
          <div className="border border-line/70 bg-black/25 px-4 py-5 text-center">
            <UserPlus className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              你还没有加入任何战队。先组建或加入一支 3 人主力的战队再来报名。
            </p>
            <Link to="/teams" className="mt-3 block">
              <Button variant="secondary" size="sm" className="w-full">
                前往战队中心
              </Button>
            </Link>
          </div>
        ) : captainTeams.length === 0 ? (
          <div className="border border-line/70 bg-black/25 px-4 py-5 text-center">
            <ShieldCheck className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              你当前是队员身份，仅队长可以代表战队提交报名。请让队长操作，或前往战队页确认队内角色。
            </p>
            <Link to="/teams" className="mt-3 block">
              <Button variant="secondary" size="sm" className="w-full">
                查看我的战队
              </Button>
            </Link>
          </div>
        ) : (
          <>
            <div>
              <Label htmlFor="registration-team">选择战队</Label>
              <Select
                id="registration-team"
                value={selectedTeamId}
                onChange={(event) => setSelectedTeamId(event.target.value)}
                disabled={tournament.status !== "registering"}
              >
                <option value="">— 请选择战队 —</option>
                {captainTeams.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name} · {team.tag} · 主力 {mainRosterCount(team)}/3
                  </option>
                ))}
              </Select>
            </div>

            {selectedTeam ? (
              <div className="flex items-center gap-3 border border-line/70 bg-white/[0.02] p-3">
                <TeamLogo src={selectedTeam.logoUrl} name={selectedTeam.name} size="sm" />
                <div className="min-w-0">
                  <div className="truncate font-display text-sm font-semibold tracking-wide text-ink">
                    {selectedTeam.name}
                  </div>
                  <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                    {selectedTeam.tag} · 主力 {selectedMains}/3 · 全队 {selectedTeam.memberCount} 人
                  </div>
                </div>
                <Badge tone={selectedMains >= 3 ? "success" : "ember"}>
                  {selectedMains >= 3 ? "阵容齐整" : "主力不足"}
                </Badge>
              </div>
            ) : null}

            {selectedTeam && selectedMains < 3 ? (
              <p className="border border-ember/30 bg-ember/[0.06] px-3 py-2 text-xs leading-relaxed text-ember">
                该战队主力不足 3 人，无法提交报名。请先在战队页补齐阵容。
              </p>
            ) : null}

            <Button
              className="w-full"
              disabled={!canRegister}
              onClick={() => setFormOpen(true)}
            >
              <Ticket className="h-4 w-4" />
              {tournament.status === "registering" ? "提交报名" : "报名已关闭"}
            </Button>

            <p className="text-center font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              下一步填写 QQ / 段位截图 / 赛季徽章与阵容
            </p>

            <RegistrationFormDialog
              open={formOpen}
              onOpenChange={setFormOpen}
              tournamentId={tournament.id}
              team={selectedTeam}
              onRegistered={invalidateAll}
            />
          </>
        )}

        <p className="border-t border-line/60 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          仅队长可代队报名；名额上限 {tournament.maxTeams} 队，满员后自动进入候补。
          房间码仅对已确认且已签到队伍可见。
        </p>
      </CardContent>
    </Card>
  );
}

export default RegistrationPanel;
