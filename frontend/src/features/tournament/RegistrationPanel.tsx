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
import { MIN_PLAYERS_TO_REGISTER, registrableCount } from "@/features/mercenary/shared";
import { RegistrationFormDialog } from "@/features/tournament/RegistrationFormDialog";
import { useSecondTick } from "@/features/tournament/useTournamentStream";
import { api, qk } from "@/lib/api";
import { countdown, formatDateTime, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import type { TeamView, TournamentView } from "@/lib/types";

/** 房间码在开赛前 5 分钟解锁（和后端 roomCodeLead 一致）。 */
const ROOM_CODE_LEAD_MS = 5 * 60 * 1000;

/** 房间码解锁时间：开赛前 5 分钟。 */
function roomCodeUnlockAt(startsAt: string): string {
  const start = new Date(startsAt).getTime();
  return Number.isNaN(start) ? "" : new Date(start - ROOM_CODE_LEAD_MS).toISOString();
}

/** 队里有几个人：2026-12-15 起不分主力替补，满 3 人就能报名。 */
function memberCountOf(team: TeamView): number {
  return team.members.length;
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

  const withdrawMutation = useMutation({
    mutationFn: () => api.post<void>(`/tournaments/${tournament.id}/withdraw`),
    onSuccess: () => {
      toast.success("已退出报名");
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
          <CardDescription>由队长代表战队提交报名，队里满 3 人才能参赛。</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="border border-line/70 bg-black/25 px-4 py-6 text-center">
            <LogIn className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              登录后即可查看我的战队、提交报名。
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
    // 2026-12-15 起取消签到：已确认的队伍到开赛前 5 分钟就能拿房间码。
    const canFetchRoomCode = registration.status === "confirmed" && tournament.roomCodeUnlocked;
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
                ? "名额已确认，不用签到，开赛前 5 分钟在这里看房间码。"
                : registration.status === "disqualified"
                  ? "该报名已被取消资格，请联系裁判。"
                  : registration.status === "withdrawn"
                    ? "该报名已被移出或退赛，席位已释放；有说明见下，可重新提交报名。"
                    : "报名已进池子，工作人员会圈定参赛名单，名单与候补确定后公布。"}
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
            <InfoCell label="报名截止" value={formatDateTime(tournament.registrationClosesAt)} />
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
                        {entry.mercenary ? (
                          <Badge tone="flare" title="雇佣兵临时补位" className="ml-1.5 align-middle">
                            雇佣兵
                          </Badge>
                        ) : null}
                      </span>
                      <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                        {entry.eaId || "—"}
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
            ) : registration.status === "confirmed" ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">开赛前 5 分钟解锁</span>
                <span className="font-mono text-sm tabular-nums text-flare">
                  {countdown(roomCodeUnlockAt(tournament.startsAt))}
                </span>
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-muted">
                名额确认后，开赛前 5 分钟可以看房间码。
              </p>
            )}
          </div>

          {/* 审核维度（波 L）：开了审核闸的赛事，把审核进度与补充说明摆给队长看。 */}
          {registration.reviewStatus === "pending" ? (
            <p className="border border-ion/30 bg-ion/[0.06] px-3 py-2 text-xs leading-relaxed text-ion">
              本场报名已进审核队列：工作人员看完提交材料后会通知你结果。
            </p>
          ) : null}
          {registration.reviewStatus === "info_requested" || registration.reviewStatus === "rejected" ? (
            <div
              className={cn(
                "border px-3 py-2 text-xs leading-relaxed",
                registration.reviewStatus === "rejected"
                  ? "border-ember/30 bg-ember/[0.06] text-ember"
                  : "border-flare/30 bg-flare/[0.06] text-flare",
              )}
            >
              <p>
                {registration.reviewStatus === "rejected"
                  ? "本场报名未通过审核，补齐材料后可重新提交。"
                  : "报名材料需要补充：按工作人员说明补交后重新提交。"}
              </p>
              {registration.reviewNote ? (
                <p className="mt-1 text-muted">工作人员说明：{registration.reviewNote}</p>
              ) : null}
            </div>
          ) : null}
          {/* 波 P12：换人重交——审核已通过但队员有变，赛前队长可改阵容重交，
              重新进审核队列（席位保住，开赛打过之后名单冻结）。 */}
          {registration.reviewStatus === "approved" &&
          isCaptain &&
          (tournament.status === "registering" || tournament.status === "checkin") ? (
            <div className="border border-line/70 bg-panel-2/40 px-3 py-2 text-xs leading-relaxed text-muted">
              <p>报名已通过审核。队员有变（有人打不了）？换人后重新提交，会再走一轮审核；开赛后名单冻结。</p>
            </div>
          ) : null}
          {registration.status === "withdrawn" && registration.reviewNote ? (
            <div className="border border-line px-3 py-2 text-xs leading-relaxed text-muted">
              移出说明：{registration.reviewNote}
            </div>
          ) : null}
          {((registration.reviewStatus === "info_requested" || registration.reviewStatus === "rejected") ||
            (registration.reviewStatus === "approved" &&
              (tournament.status === "registering" || tournament.status === "checkin"))) &&
          isCaptain ? (
            <Button variant="secondary" className="w-full" onClick={() => setFormOpen(true)}>
              {registration.reviewStatus === "approved" ? "换人重交" : "重新提交报名"}
            </Button>
          ) : null}

          {!isCaptain ? (
            <p className="text-xs leading-relaxed text-muted">仅队长可退赛；队员可查看报名与房间码。</p>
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
            房间码仅对已确认的队伍可见，开赛前 5 分钟解锁；退出报名仅限报名阶段，由队长操作。
          </p>
        </CardContent>

        {/* 波 P4：重交对话框原先只挂在未报名分支，「已有报名」分支的重新提交按钮
            setFormOpen(true) 之后没有 dialog 监听——点了毫无反应。补挂在这支。 */}
        <RegistrationFormDialog
          open={formOpen}
          onOpenChange={setFormOpen}
          tournamentId={tournament.id}
          mercenaryEnabled={Boolean(tournament.mercenaryEnabled)}
          minAverageElo={tournament.minAverageElo ?? 0}
          team={myTeam ?? null}
          onRegistered={invalidateAll}
        />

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
            身份退出本赛事。退出后需重新报名，可能排到候补队尾。
          </p>
        </Dialog>
      </Card>
    );
  }

  /* ---------- 未报名 ---------- */
  const selectedTeam = captainTeams.find((team) => team.id === selectedTeamId) ?? null;
  const selectedMains = selectedTeam ? memberCountOf(selectedTeam) : 0;
  // 赛事允许雇佣兵时，本队雇佣兵也算人数，最多算 2 人（2026-12-15 维护者定的）。
  const mercenaryEnabled = Boolean(tournament.mercenaryEnabled);
  const selectedMercenaries = selectedTeam && mercenaryEnabled ? (selectedTeam.mercenaryCount ?? 0) : 0;
  const selectedPlayable = registrableCount(selectedMains, selectedMercenaries);
  const enoughPlayers = selectedPlayable >= MIN_PLAYERS_TO_REGISTER;
  // 和后端同一口径：停用的队、没过赛事组审核的队都不能报名（停用优先提示）。
  const teamBlock = !selectedTeam
    ? null
    : selectedTeam.status === "suspended"
      ? "战队已停用，暂不能报名。"
      : selectedTeam.verifyStatus !== "approved"
        ? "战队还没通过赛事组审核，通过后才能报名。"
        : null;
  const canRegister =
    tournament.status === "registering" &&
    Boolean(selectedTeam) &&
    enoughPlayers &&
    !teamBlock;

  return (
    <Card>
      <CardHeader>
        <CardTitle>报名通道</CardTitle>
        <CardDescription>
          {tournament.status === "registering"
            ? `选择战队提交报名，${formatDateTime(tournament.registrationClosesAt)} 截止（开赛前 3 小时）。`
            : `当前赛事状态为「${statusLabel(tournament.status)}」，报名已关闭。`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {teamsQuery.isLoading ? (
          <p className="text-xs text-muted">正在加载我的战队…</p>
        ) : teams.length === 0 ? (
          <div className="border border-line/70 bg-black/25 px-4 py-5 text-center">
            <UserPlus className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              还没有加入任何战队。先建队或接受转会邀请，队里满 3 人再来报名。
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
              当前账号是队员身份，仅队长可以代表战队提交报名。请联系队长操作，或在战队页确认队内角色。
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
                    {team.name} · {team.tag} · {memberCountOf(team)} 人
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
                    {selectedTeam.tag} · 队员 {selectedMains} 人
                    {selectedMercenaries > 0 ? ` · 雇佣兵 ${selectedMercenaries} 人` : ""}
                  </div>
                </div>
                <Badge tone={enoughPlayers ? "success" : "ember"}>
                  {enoughPlayers ? "人数够了" : "人数不够"}
                </Badge>
              </div>
            ) : null}

            {selectedTeam && !enoughPlayers ? (
              <p className="border border-ember/30 bg-ember/[0.06] px-3 py-2 text-xs leading-relaxed text-ember">
                {mercenaryEnabled
                  ? "队员加雇佣兵不足 3 人（雇佣兵最多算 2 人），无法提交报名。"
                  : (selectedTeam.mercenaryCount ?? 0) > 0
                    ? "本场不允许带雇佣兵，队里要有 3 名队员才能报名。"
                    : "队里不足 3 人，无法提交报名。先去招募大厅邀请队员。"}
              </p>
            ) : null}

            {teamBlock ? (
              <p className="border border-ember/30 bg-ember/[0.06] px-3 py-2 text-xs leading-relaxed text-ember">
                {teamBlock}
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
              下一步确认阵容和联系 QQ，资料自动带出
            </p>

            <RegistrationFormDialog
              open={formOpen}
              onOpenChange={setFormOpen}
              tournamentId={tournament.id}
              mercenaryEnabled={Boolean(tournament.mercenaryEnabled)}
              minAverageElo={tournament.minAverageElo ?? 0}
              team={selectedTeam}
              onRegistered={invalidateAll}
            />
          </>
        )}

        <p className="border-t border-line/60 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.1em] text-muted">
          仅队长可代队报名；名额上限 {tournament.maxTeams} 队，满员后自动进入候补。
          不用签到，房间码开赛前 5 分钟对已确认的队伍解锁。
        </p>
      </CardContent>
    </Card>
  );
}

export default RegistrationPanel;
