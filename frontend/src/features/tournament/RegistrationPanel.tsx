import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Key, Loader2, LogIn, ShieldCheck, Ticket, User, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Label, Select } from "@/components/ui/form";
import { RegStatusBadge, TeamLogo } from "@/components/hud";
import { MIN_PLAYERS_TO_REGISTER, registrableCount } from "@/features/mercenary/shared";
import { RegistrationFormDialog } from "@/features/tournament/RegistrationFormDialog";
import { registrationNotice, registrationOpen } from "./registrationNotice";
import { useSecondTick } from "@/features/tournament/useTournamentStream";
import { api, qk } from "@/lib/api";
import { entryModeOf, entrySlots } from "@/lib/entry_slots";
import { countdown, formatDateTime, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import type { RegistrationView, TeamView, TournamentView } from "@/lib/types";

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
  // 波 P24：单人报名的「队」就是本人专属单人队，本人天然是队长（退赛 / 看房间码同权）。
  const isCaptain = Boolean(registration?.solo || (myTeam && user && myTeam.captainId === user.id));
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
    void queryClient.invalidateQueries({ queryKey: ["me", "registrations"] });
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

  /** 波 P24 单人报名：{solo:true} 提交，后端查找 / 创建本人专属单人队。 */
  const [soloOpen, setSoloOpen] = useState(false);
  /** 波 P25：混合形态队长岔路——战队参赛（占 3 人）还是单人参赛（占 1 人）。 */
  const [forkOpen, setForkOpen] = useState(false);
  const soloMutation = useMutation({
    mutationFn: () =>
      api.post<RegistrationView>(`/tournaments/${tournament.id}/register`, { solo: true }),
    onSuccess: () => {
      toast.success("报名已提交");
      setSoloOpen(false);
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

  const notice = registration && registrationNotice(registration, tournament);
  const soloDialog = (
    <Dialog
      open={soloOpen && (!registration || (isCaptain && registration.solo === true && Boolean(notice?.action)))}
      onOpenChange={setSoloOpen}
      title={notice?.action ?? "单人报名"}
      description={notice?.detail ?? "没有队也能报，以个人身份进报名池。"}
      footer={
        <>
          <Button variant="ghost" onClick={() => setSoloOpen(false)}>
            取消
          </Button>
          <Button disabled={soloMutation.isPending} onClick={() => soloMutation.mutate()}>
            {soloMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            确认报名
          </Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-muted">
        以
        <span className="mx-1 font-display text-ink">
          {user?.nickname || user?.username || "你"}
        </span>
        的身份提交报名？
      </p>
    </Dialog>
  );

  const exemption = tournament.greenExemptionEnabled ? "green" : tournament.metalExemptionEnabled ? "metal" : undefined;

  /* ---------- 已有报名 ---------- */
  if (registration) {
    const team = registration.team;
    const inactive = registration.status === "withdrawn" || registration.status === "disqualified";
    const medal = exemption && !registration.solo && registration.slot !== "substitute";
    const manualReview = medal && (registration.manualReviewRequired ||
      registration.reviewStatus === "rejected" || registration.reviewStatus === "info_requested");
    const medalPending = Boolean(medal && registration.status === "pending" && registration.reviewStatus === "pending");
    const medalReviewDetail = manualReview
      ? "退回修改后需人工复核，即使全员有免审资格也不例外。"
      : "赛管只需复核未获免审的选手。";
    const canWithdraw = !inactive && isCaptain && tournament.status === "registering";
    const canChangeRoster = !notice && !registration.solo && registrationOpen(tournament) &&
      (registration.status === "pending" || registration.status === "confirmed") &&
      (registration.reviewStatus === "approved" || !registration.reviewStatus || medalPending);
    const submitLabel = notice?.action ?? (canChangeRoster ? "换人重交" : null);
    const canSubmit = isCaptain && Boolean(submitLabel);
    const awaitingSelection = registration.status === "pending" && registration.reviewStatus === "approved";
    const substitute = registration.status === "confirmed" && registration.slot === "substitute";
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
            {notice ? (
              <Badge tone={notice.tone}>{notice.label}</Badge>
            ) : awaitingSelection ? (
              <Badge tone="ion">{registration.greenAutoApproved ? "绿玩免审 · 待选" : registration.metalAutoApproved ? "金属杯免审 · 待选" : "审核通过 · 待选"}</Badge>
            ) : medalPending ? (
              <Badge tone="warning">审核中</Badge>
            ) : substitute ? (
              <Badge tone="muted">替补席</Badge>
            ) : (
              <RegStatusBadge status={registration.status} />
            )}
          </div>
          <CardDescription>
            {notice ? notice.detail
              : awaitingSelection && (registration.metalAutoApproved || registration.greenAutoApproved) ? "本场阵容已自动通过审核，正选名单由赛管另行确定。"
              : medalPending ? medalReviewDetail
              : awaitingSelection ? "报名材料已通过审核，尚未入选正选或候补，请等待赛事组确定名单。"
              : substitute ? "当前为替补席，请等待赛事组安排。"
              : registration.status === "disqualified" ? "已被取消资格，请联系裁判。"
              : registration.status === "withdrawn" ? "已退出，席位已释放。"
              : registration.status === "waitlist" ? "候补中，顺位递补。"
              : registration.status === "confirmed" ? "已确认，开赛前 5 分钟在这里看房间码。"
              : "已进报名池，名单确定后公布。"}
            {notice?.reason && <span className="mt-1 block whitespace-pre-wrap break-words text-ink">{notice.reason}</span>}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3 border border-line/70 bg-white/[0.02] p-3">
            <TeamLogo src={team?.logoUrl} name={team?.name ?? "我的战队"} size="sm" />
            <div className="min-w-0">
              <div className="truncate font-display text-sm font-semibold tracking-wide text-ink">
                {team?.name ?? "未知战队"}
                {registration.solo ? (
                  <Badge tone="ion" className="ml-1.5 align-middle">
                    单人
                  </Badge>
                ) : null}
              </div>
              <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                {registration.solo
                  ? "单人报名"
                  : `${team?.tag ?? "—"} · 阵容 ${registration.teamSize} 人`}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <InfoCell
              label="候补位次"
              value={registration.status === "waitlist" && registration.waitlistPos > 0 ? `#${registration.waitlistPos}` : "—"}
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

          <div hidden={inactive} className="space-y-2 border border-line/70 bg-black/25 p-3">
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
              <p className="text-xs leading-relaxed text-muted">仅确认参赛后可在开赛前 5 分钟获取房间码。</p>
            )}
          </div>

          {!inactive && !medalPending && registration.reviewStatus === "pending" ? (
            <p className="border border-ion/30 bg-ion/[0.06] px-3 py-2 text-xs leading-relaxed text-ion">
              材料审核中，结果会通知你。
            </p>
          ) : null}
          {canSubmit && canChangeRoster && registration.reviewStatus === "approved" ? (
            <p className="border border-line/70 bg-panel-2/40 px-3 py-2 text-xs leading-relaxed text-muted">
              {manualReview ? "换人重交后仍需人工复核。"
                : medal ? "换人重交后，系统会按新阵容重新判断免审资格。"
                : "队员有变？换人后重新提交，会再走一轮审核。"}
            </p>
          ) : null}
          {canSubmit && (
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => registration.solo ? setSoloOpen(true) : setFormOpen(true)}
            >
              {submitLabel}
            </Button>
          )}

          {!inactive && !isCaptain && tournament.status === "registering" ? (
            <p className="text-xs leading-relaxed text-muted">仅队长可退赛。</p>
          ) : null}

          {canWithdraw ? (
            <Button
              variant="outline"
              className="w-full"
              onClick={() => setWithdrawOpen(true)}
              disabled={withdrawMutation.isPending}
            >
              退出报名
            </Button>
          ) : null}
        </CardContent>

        {registration.solo && soloDialog}
        <RegistrationFormDialog
          open={formOpen && canSubmit && !registration.solo}
          onOpenChange={setFormOpen}
          tournamentId={tournament.id}
          medalReview={medal ? (manualReview ? "manual" : exemption) : undefined}
          previousRoster={medal && !inactive ? roster : undefined}
          requireChange={Boolean(medal && canChangeRoster)}
          mercenaryEnabled={Boolean(tournament.mercenaryEnabled)}
          minAverageElo={tournament.minAverageElo ?? 0}
          team={myTeam ?? null}
          onRegistered={invalidateAll}
        />

        <Dialog
          open={withdrawOpen && canWithdraw}
          onOpenChange={setWithdrawOpen}
          title="退出报名"
          description="退出后保留报名记录，报名仍开放时可以重新报名。"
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
            身份退出本赛事？
          </p>
        </Dialog>
      </Card>
    );
  }

  /* ---------- 未报名 ---------- */
  const selectedTeam = captainTeams.find((team) => team.id === selectedTeamId) ?? null;
  const selectedMains = selectedTeam ? memberCountOf(selectedTeam) : 0;
  // 波 P25：形态 —— solo 形态只亮单人通道（队长也不出队伍选择）；
  // mixed 形态队长提交时先过岔路弹窗（战队占 3 人 / 单人占 1 人）。
  const mode = entryModeOf(tournament);
  const soloOnly = mode === "solo";
  const mixed = mode === "mixed";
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
  const medalClosed = exemption && !registrationOpen(tournament);
  const openForTeams = tournament.status === "registering" && !medalClosed;
  const canRegister =
    openForTeams &&
    Boolean(selectedTeam) &&
    enoughPlayers &&
    !teamBlock;

  /** 波 P24/P25：单人报名入口——soloEnabled 的赛事就在报名卡里亮出来，名额徽标按形态总人数。 */
  const soloBlock =
    tournament.soloEnabled && tournament.status === "registering" ? (
      <div className="space-y-2 border-t border-line/60 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
            单人报名
          </span>
          <Badge tone="ion">{entrySlots(tournament).total} 名额</Badge>
        </div>
        <p className="text-xs text-muted">
          {mixed ? "没有队也能报，以个人身份进报名池 · 占 1 人。" : "没有队也能报，以个人身份进报名池。"}
        </p>
        <Button variant="secondary" className="w-full" onClick={() => setSoloOpen(true)}>
          <User className="h-4 w-4" />
          单人报名
        </Button>
      </div>
    ) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>报名通道</CardTitle>
        <CardDescription>
          {openForTeams
            ? `${formatDateTime(tournament.registrationClosesAt)} 截止。`
            : `当前状态「${statusLabel(tournament.status)}」，报名已关闭。`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {teamsQuery.isLoading ? (
          <p className="text-xs text-muted">正在加载我的战队…</p>
        ) : teams.length === 0 || soloOnly ? (
          <div className="border border-line/70 bg-black/25 px-4 py-5 text-center">
            <UserPlus className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              {soloOnly
                ? "本场是单人形态：只接受个人身份报名，名额按人数算。"
                : "还没有战队。去战队中心建队或加入。"}
            </p>
            {!soloOnly ? (
              <Link to="/teams" className="mt-3 block">
                <Button variant="secondary" size="sm" className="w-full">
                  前往战队中心
                </Button>
              </Link>
            ) : null}
            {soloBlock}
          </div>
        ) : captainTeams.length === 0 ? (
          <div className="border border-line/70 bg-black/25 px-4 py-5 text-center">
            <ShieldCheck className="mx-auto h-6 w-6 text-muted" />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              队员身份由队长提交报名。
            </p>
            <Link to="/teams" className="mt-3 block">
              <Button variant="secondary" size="sm" className="w-full">
                查看我的战队
              </Button>
            </Link>
            {soloBlock}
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
              onClick={() => {
                // 波 P25：混合形态队长先过岔路——战队参赛占 3 人，单人参赛占 1 人。
                if (mixed && selectedTeam) {
                  setForkOpen(true);
                  return;
                }
                setFormOpen(true);
              }}
            >
              <Ticket className="h-4 w-4" />
              {openForTeams ? "提交报名" : "报名已关闭"}
            </Button>

            <p className="text-center font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              下一步确认上场阵容
            </p>

            {soloBlock}

            <RegistrationFormDialog
              open={formOpen && !medalClosed}
              onOpenChange={setFormOpen}
              tournamentId={tournament.id}
              medalReview={exemption}
              mercenaryEnabled={Boolean(tournament.mercenaryEnabled)}
              minAverageElo={tournament.minAverageElo ?? 0}
              team={selectedTeam}
              onRegistered={invalidateAll}
            />
          </>
        )}

        {soloDialog}

        {/* 波 P25：混合形态队长岔路——带战队参赛占 3 人，单人参赛占 1 人（队伍席位解放）。 */}
        <Dialog
          open={forkOpen}
          onOpenChange={setForkOpen}
          title="以什么身份参赛？"
          description="混合报名 · 战队占 3 人 / 单人占 1 人"
          footer={
            <>
              <Button variant="ghost" onClick={() => setForkOpen(false)}>
                取消
              </Button>
              <Button
                variant="secondary"
                disabled={soloMutation.isPending}
                onClick={() => {
                  setForkOpen(false);
                  setSoloOpen(true);
                }}
              >
                单人参赛 · 占 1 人
              </Button>
              <Button
                disabled={soloMutation.isPending}
                onClick={() => {
                  setForkOpen(false);
                  setFormOpen(true);
                }}
              >
                以战队参赛 · 占 3 人
              </Button>
            </>
          }
        >
          <p className="text-sm leading-relaxed text-muted">
            你是
            <span className="mx-1 font-display text-ink">{selectedTeam?.name ?? "战队"}</span>
            的队长。混合报名下两条路：
          </p>
          <ul className="mt-2 space-y-1 text-xs leading-relaxed text-muted">
            <li>· 以战队参赛：整队进报名池，占总人数里的 3 个名额。</li>
            <li>· 以单人参赛：只占 1 个名额，队伍席位解放，队里其他人还能带队报。</li>
          </ul>
        </Dialog>
      </CardContent>
    </Card>
  );
}

export default RegistrationPanel;
