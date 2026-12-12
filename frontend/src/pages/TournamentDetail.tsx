import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Handshake,
  KeyRound,
  MapPin,
  MessagesSquare,
  RefreshCw,
  ShieldCheck,
  Swords,
  TrendingUp,
  Trophy,
  Users,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  EmptyState,
  LiveDot,
  SectionTitle,
  Stat,
  TeamLogo,
  TournamentStatusBadge,
} from "@/components/hud";
import { Aurora } from "@/components/fx/Aurora";
import { Seo } from "@/components/Seo";
import { ShareMenu } from "@/components/share/ShareMenu";
import { DetailErrorState } from "@/components/ux/DetailErrorState";
import {
  tournamentKindLabel,
  tournamentKindTone,
  tournamentModeBadge,
  tournamentModeMeta,
  tournamentModeSummary,
} from "@/features/applications/meta";
import { dropModeMeta, normalizeDropMode } from "@/features/drop/modes";
import SpectatorPanel from "@/features/spectator/SpectatorPanel";
import MatchFeed from "@/features/tournament/MatchFeed";
import RegistrationList from "@/features/tournament/RegistrationList";
import RegistrationPanel from "@/features/tournament/RegistrationPanel";
import SharePoster from "@/features/tournament/SharePoster";
import StandingsTable from "@/features/tournament/StandingsTable";
import { useSecondTick, useTournamentStream } from "@/features/tournament/useTournamentStream";
import { ApiError, api, qk } from "@/lib/api";
import { APEX_MAPS } from "@/lib/maps";
import { countdown, formatDateTime, formatFullDateTime, formatLabel, formatTime, hasStarted, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  DropBoard,
  EloStandingView,
  MatchView,
  StandingsView,
  TournamentDetailResponse,
  TournamentView,
} from "@/lib/types";

/** scoringMode 还没进 lib/types：本地扩一层，不改公共类型文件（lead 在接线）。 */
type DetailTournament = TournamentView & {
  scoringMode?: string;
  scoringModeLabel?: string;
};

/** ALGS 名次分表：第 1-20 名，与后端计分引擎一致。 */
const ALGS_PLACEMENT_POINTS = [12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];

/**
 * ELO 榜名次色：与积分榜同一套前三档配色，两页之间来回看不会觉得是两套视觉。
 */
const ELO_RANK_ACCENT: Record<number, string> = {
  0: "text-[#ffd166]",
  1: "text-ion",
  2: "text-flare",
};

function eloRankAccent(index: number): string {
  return ELO_RANK_ACCENT[index] ?? "text-muted";
}

/**
 * 赛事雇佣兵名单的一行：GET /tournaments/:id/mercenaries 的回包。
 *
 * 字段全部可选（与 service.MercenaryLoanView 同口径）：一条租借缺 EA ID
 * 或用户名不该让整块渲染失败。releasedAt 为空 = 仍在借。
 */
interface TournamentMercenaryRow {
  id: string;
  teamName?: string;
  teamTag?: string;
  username?: string;
  nickname?: string;
  eaId?: string;
  status?: string;
  createdAt?: string;
  releasedAt?: string | null;
}


/**
 * ELO 榜。
 *
 * 只给 ELO 计分模式的赛事展示：ALGS 赛事没有「平均 Elo」这个概念，
 * 挂一张空表只会让参赛队以为自己的评分丢了。
 * 排序在前端再做一次（后端按 avgRating 排过）：接口换实现时榜单不会忽然乱序。
 */
function EloTable({ rows }: { rows: EloStandingView[] }) {
  if (rows.length === 0) {
    return (
      <EmptyState
        title="暂无 ELO 榜"
        description="裁判结算首局后，这里按队伍主力平均 Elo 排序；替补不计入平均分。"
      />
    );
  }

  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[620px] border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-line/80">
            <th className="w-11 px-1.5 py-1.5 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
              名次
            </th>
            <th className="px-1.5 py-1.5 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
              队伍
            </th>
            <th className="w-28 px-1.5 py-1.5 text-right font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
              平均 Elo
            </th>
            <th className="px-1.5 py-1.5 text-left font-mono text-[12px] font-medium uppercase tracking-[0.16em] text-muted">
              主力评分
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={row.teamId}
              className="border-b border-line/40 transition-colors last:border-b-0 hover:bg-white/[0.03]"
            >
              <td className="px-1.5 py-2">
                <span
                  className={cn(
                    "font-display text-base font-bold tabular-nums leading-none",
                    eloRankAccent(index),
                  )}
                >
                  {index + 1}
                </span>
              </td>
              <td className="px-1.5 py-2">
                <Link
                  to={`/teams/${row.teamId}`}
                  className="block max-w-[16rem] truncate font-display text-[13px] font-semibold tracking-wide text-ink transition-colors hover:text-ember"
                >
                  {row.teamName || "未知战队"}
                </Link>
                <span className="mt-0.5 block font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                  {row.teamTag || "—"}
                </span>
              </td>
              <td className="px-1.5 py-2 text-right">
                <span className="font-display text-base font-bold tabular-nums text-ember">
                  {Number.isFinite(row.avgRating) ? row.avgRating.toFixed(1) : "——"}
                </span>
              </td>
              <td className="px-1.5 py-2">
                {row.players && row.players.length > 0 ? (
                  <span className="flex flex-wrap gap-1.5">
                    {row.players.map((player) => (
                      <span
                        key={player.userId}
                        className="inline-flex items-baseline gap-1 border border-line/60 bg-void/50 px-1.5 py-0.5 text-[11px] text-muted"
                        title={`${player.username} · ${Math.round(player.rating)}`}
                      >
                        <span className="max-w-[7rem] truncate">
                          {(player.nickname ?? "").trim() || player.username || "未命名"}
                        </span>
                        <span className="font-mono tabular-nums text-ink">
                          {Number.isFinite(player.rating) ? Math.round(player.rating) : "——"}
                        </span>
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="font-mono text-[11px] text-muted/60">——</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StreamHint({
  status,
  connected,
  lastEventAt,
  updatedAt,
}: {
  status: string;
  connected: boolean;
  lastEventAt: string | null;
  updatedAt?: string | null;
}) {
  const live = status === "ongoing" || status === "checkin";

  if (!live) {
    return (
      <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
        更新于 {formatTime(updatedAt)}
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          connected ? "animate-hud-pulse bg-emerald-400" : "bg-flare",
        )}
      />
      {connected ? "SSE 已连接 · 实时更新" : "实时通道连接中…"}
      {lastEventAt ? (
        <span className="text-muted/70">· 最近事件 {formatTime(lastEventAt)}</span>
      ) : null}
    </span>
  );
}

function RulesPanel({ tournament }: { tournament: TournamentView }) {
  return (
    <Card className="p-4 sm:p-5">
      <SectionTitle
        index="RULES"
        title="规则说明"
        hint={`${formatLabel(tournament.format)} · 名次分 + 击杀分`}
      />

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <h3 className="font-display text-sm font-semibold uppercase tracking-[0.2em] text-flare">
            ALGS 名次分表
          </h3>
          <div className="mt-2.5 grid grid-cols-4 gap-1">
            {ALGS_PLACEMENT_POINTS.map((points, index) => (
              <div
                key={index}
                className="flex items-center justify-between border border-line/70 bg-white/[0.03] px-1.5 py-1 font-mono text-[12px]"
              >
                <span className="text-muted">#{index + 1}</span>
                <span className={points > 0 ? "tabular-nums text-ember" : "tabular-nums text-muted/60"}>
                  {points}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 font-mono text-[12px] leading-relaxed tracking-[0.12em] text-muted">
            第 16-20 名不计名次分，仅击杀分入账。
          </p>
        </div>

        <div className="space-y-2.5 border-t border-line/60 pt-4 text-xs leading-relaxed text-muted lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
          <p>
            <span className="font-display text-sm text-ink">击杀分：</span>
            1 击杀 = 1 分；
            {tournament.killsCapPerMatch > 0
              ? `本赛事单局击杀上限 ${tournament.killsCapPerMatch} 分，超出部分不计。`
              : "本赛事不设单局击杀上限。"}
          </p>
          <p>
            <span className="font-display text-sm text-ink">同分顺位：</span>
            总分 → 单局最高分 → 单局最高击杀 → 最近一局排名 → 队名。
          </p>
          <p>
            <span className="font-display text-sm text-ink">赛点规则：</span>
            {tournament.format === "match_point"
              ? `某队总分达到 ${tournament.matchPointThreshold} 分即进入赛点，随后只要在一局开始时已达标且本局吃鸡即夺冠，积分榜立即冻结。`
              : "常规积分制：按全部对局累计总分排名，不设赛点门槛，最终总积分最高者为冠军。"}
          </p>
          <p>
            <span className="font-display text-sm text-ink">名额与递补：</span>
            上限 {tournament.maxTeams} 队，共 {tournament.totalMatches} 局；确认队伍未按时签到时由候补按序递补。
          </p>
          <p>
            <span className="font-display text-sm text-ink">阵容要求：</span>
            每队 {Math.max(1, tournament.teamSize || 3)} 名主力 + 1 名替补，主力不满{" "}
            {Math.max(1, tournament.teamSize || 3)} 人无法报名。
          </p>
        </div>
      </div>
    </Card>
  );
}

export default function TournamentDetail() {
  const { id } = useParams<{ id: string }>();
  const tournamentId = id ?? "";

  useSecondTick();
  const [coverOk, setCoverOk] = useState(true);
  // 页签受控：ELO 榜接口失败时要把「ELO 榜」摘掉，受控才能顺手切回积分榜
  const [tab, setTab] = useState("standings");

  const { connected, lastEventAt } = useTournamentStream(tournamentId);

  const detailQuery = useQuery({
    queryKey: qk.tournament(tournamentId),
    queryFn: () => api.get<TournamentDetailResponse>(`/tournaments/${tournamentId}`),
    enabled: tournamentId.length > 0,
  });

  const standingsQuery = useQuery({
    queryKey: qk.standings(tournamentId),
    queryFn: () => api.get<StandingsView>(`/tournaments/${tournamentId}/standings`),
    enabled: tournamentId.length > 0,
  });

  const matchesQuery = useQuery({
    queryKey: qk.matches(tournamentId),
    queryFn: () => api.get<{ items: MatchView[] }>(`/tournaments/${tournamentId}/matches`),
    enabled: tournamentId.length > 0,
  });

  /*
   * 雇佣兵名单：公开只读（赛事页任何访客都能看谁在临时补位）。
   * 查询键挂在 tournament 前缀下，SSE 推赛事事件时这份名单会跟着失效重拉。
   */
  const mercenaryQuery = useQuery({
    queryKey: [...qk.tournament(tournamentId), "mercenaries"],
    queryFn: () =>
      api.get<{ items: TournamentMercenaryRow[] }>(`/tournaments/${tournamentId}/mercenaries`),
    enabled: tournamentId.length > 0,
  });


  /*
   * 计分模式决定「ELO 榜」显不显示：
   * 详情接口还没把 scoringMode 写进 lib/types，这里按本地扩展类型读一次；
   * 缺字段的老赛事一律按 ALGS（与后端默认值一致）。
   */
  const scoringMode: "algs" | "elo" =
    (detailQuery.data?.tournament as DetailTournament | undefined)?.scoringMode === "elo"
      ? "elo"
      : "algs";

  /*
   * ELO 榜：只有 ELO 赛事才请求 —— 非 ELO 赛事后端会回 400，
   * 提前按 enabled 挡住，比拿到 400 再隐藏少一次报错。
   * 查询键挂在 tournament 前缀下：SSE 推赛事事件时这份榜单跟着失效重拉。
   */
  const eloQuery = useQuery({
    queryKey: [...qk.tournament(tournamentId), "elo-standings"],
    queryFn: () => api.get<{ items: EloStandingView[] }>(`/tournaments/${tournamentId}/elo-standings`),
    enabled: tournamentId.length > 0 && scoringMode === "elo",
    // 400 就是「这场不是 ELO」，重试三次只会把控制台刷满
    retry: false,
  });

  // 接口 400 / 404 时整块降级隐藏（只留积分榜），不留一张空表吓人
  const eloVisible = scoringMode === "elo" && !eloQuery.isError;

  /** 后端已按 avgRating 排过；这里再排一次，接口换实现时榜单不会忽然乱序。 */
  const eloRows = useMemo(() => {
    const rows = [...(eloQuery.data?.items ?? [])];
    return rows.sort((a, b) => (b.avgRating ?? 0) - (a.avgRating ?? 0));
  }, [eloQuery.data]);

  // 停在 ELO 页签时接口失败会把页签摘掉：切回积分榜，别让主区变成空白
  useEffect(() => {
    if (!eloVisible && tab === "elo") setTab("standings");
  }, [eloVisible, tab]);

  const refetchAll = () => {
    void detailQuery.refetch();
    void standingsQuery.refetch();
    void matchesQuery.refetch();
    void mercenaryQuery.refetch();
    // 非 ELO 赛事不触发这次请求：上面已按 enabled 挡住，
    // 手点刷新也不该让一个「注定 400」的请求打到后端
    if (scoringMode === "elo") void eloQuery.refetch();
  };

  if (!tournamentId) {
    return (
      <>
        <Seo title="赛事地址无效" description="链接缺少赛事标识，请从赛事列表重新进入。" canonicalPath="/tournaments" noIndex />
        <DetailErrorState
          eyebrow="TOURNAMENT / INVALID LINK"
          title="赛事地址无效"
          description="链接缺少赛事标识，请从赛事列表重新进入。"
          backTo="/tournaments"
          backLabel="返回赛事列表"
        />
      </>
    );
  }

  if (detailQuery.isLoading) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-80 w-full" />
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="h-96 w-full lg:col-span-8" />
          <Skeleton className="h-64 w-full lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    const notFound = detailQuery.error instanceof ApiError && detailQuery.error.status === 404;
    const errorTitle = notFound ? "赛事不存在" : "赛事加载失败";
    return (
      <>
        <Seo
          title={errorTitle}
          description="这场比赛可能已经被撤下，或链接地址有误。"
          canonicalPath="/tournaments"
          noIndex
        />
        <DetailErrorState
          eyebrow={notFound ? "TOURNAMENT / 404" : "TOURNAMENT / LOAD FAILED"}
          title={errorTitle}
          description={
            notFound
              ? "这场比赛可能已经被撤下，或链接地址有误。"
              : (detailQuery.error as Error | null)?.message ||
                "未能获取赛事信息，可能已被删除或链接已失效。"
          }
          backTo="/tournaments"
          backLabel="返回赛事列表"
          onRetry={refetchAll}
          retrying={detailQuery.isFetching}
        />
      </>
    );
  }

  const { tournament: baseTournament, registrations } = detailQuery.data;
  // scoringMode 还没进 lib/types：本地扩展类型上读，具体字段仍是后端回的原对象
  const tournament = baseTournament as DetailTournament;
  const registrationList = registrations ?? [];
  const standings = standingsQuery.data ?? null;
  const matches = matchesQuery.data?.items ?? [];
  const mercenaryRows = mercenaryQuery.data?.items ?? [];

  // 跳点信息直接取赛事详情里的 dropMap/dropMode：不再单独请求 drop-board，
  // 因为那个接口首次访问会生成并落库顺位，详情页每次浏览都请求等于一次写放大。
  const dropMapName = APEX_MAPS.find((map) => map.id === tournament.dropMap)?.name ?? tournament.dropMap;
  const dropModeText = dropModeMeta(normalizeDropMode(tournament.dropMode)).label;

  // 来源 / 模式：后端给了中文名就用后端的，没给才用前端字典兜底。
  const kindLabel = tournamentKindLabel(tournament.kind, tournament.kindLabel);
  const modeMeta = tournamentModeMeta(tournament.mode);
  const modeSummary = tournamentModeSummary(tournament.mode, tournament.maxTeams, tournament.teamSize);
  // 计分模式的中文名同样以后端为上（ALGS 积分 / ELO 名次分）
  const scoringModeLabel =
    (tournament.scoringModeLabel ?? "").trim() ||
    (scoringMode === "elo" ? "ELO 名次分" : "ALGS 积分");

  const live = tournament.status === "ongoing" || tournament.status === "checkin";
  const frozen = standings?.frozen ?? false;
  const countdownText =
    tournament.status === "finished"
      ? "已结束"
      : hasStarted(tournament.startsAt)
        ? "已开赛"
        : countdown(tournament.startsAt);
  const refreshing =
    detailQuery.isFetching ||
    standingsQuery.isFetching ||
    matchesQuery.isFetching ||
    mercenaryQuery.isFetching ||
    eloQuery.isFetching;
  const myTeamId = tournament.myRegistration?.team?.id ?? null;
  const myRow = myTeamId
    ? (standings?.rows.find((row) => row.teamId === myTeamId) ?? null)
    : null;

  return (
    <div className="space-y-5">
      <Seo
        title={tournament.title}
        description={
          tournament.description ||
          `${tournament.title} · ${kindLabel} · ${modeSummary} · ${formatLabel(tournament.format)} · 共 ${tournament.totalMatches} 局，ApexNexus 实时积分榜。`
        }
        canonicalPath={`/tournaments/${tournament.slug || tournament.id}`}
        type="article"
        jsonLd={{
          "@context": "https://schema.org",
          "@type": "SportsEvent",
          name: tournament.title,
          description: tournament.description || tournament.title,
          startDate: tournament.startsAt,
          eventStatus:
            tournament.status === "finished"
              ? "https://schema.org/EventScheduled"
              : "https://schema.org/EventScheduled",
          organizer: { "@type": "Organization", name: "ApexNexus" },
          ...(tournament.champion ? { competitor: tournament.champion.name } : {}),
        }}
      />
      <Link
        to="/tournaments"
        className="inline-flex items-center gap-2 border border-line/70 bg-panel/50 px-3.5 py-2 font-display text-[13px] font-semibold tracking-[0.06em] text-muted transition-colors hover:border-ember/50 hover:text-ember"
      >
        <ChevronLeft className="h-4 w-4" />
        返回赛事列表
      </Link>

      {/* 全宽英雄区 */}
      <section className="relative -mx-4 overflow-hidden border-b border-line/70 sm:-mx-6 lg:-mx-10">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          {tournament.coverUrl && coverOk ? (
            <img
              src={tournament.coverUrl}
              alt=""
              className="h-full w-full object-cover opacity-40 [[data-mode=light]_&]:opacity-25"
              loading="eager"
              decoding="async"
              onError={() => setCoverOk(false)}
            />
          ) : (
            <div className="absolute inset-0 bg-[radial-gradient(46rem_26rem_at_18%_-10%,color-mix(in_srgb,var(--accent)_38%,transparent),transparent_62%),radial-gradient(38rem_22rem_at_92%_0%,color-mix(in_srgb,var(--accent-2)_24%,transparent),transparent_58%)]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/40 [[data-mode=light]_&]:via-void/76 [[data-mode=light]_&]:to-void/25" />
          <div className="absolute inset-0 bg-gradient-to-t from-void via-void/55 to-void/25 [[data-mode=light]_&]:via-void/45 [[data-mode=light]_&]:to-void/15" />
          <div className="hud-grid animate-drift absolute inset-0 opacity-25" />
          <div className="scanline absolute inset-0 opacity-60" />
        </div>
        <Aurora className="pointer-events-none absolute inset-0" intensity={0.52} />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-ember/70 to-transparent" />

        <div className="relative px-4 py-6 sm:px-6 sm:py-8 lg:px-10">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <TournamentStatusBadge status={tournament.status} />
              {/* 来源最靠前：同一列表里官方赛和社区赛的规则可信度不同，先亮身份 */}
              <Badge tone={tournamentKindTone(tournament.kind)}>{kindLabel}</Badge>
              <Badge tone={modeMeta.tone} title={modeMeta.rule}>
                {tournamentModeBadge(tournament.mode, tournament.maxTeams, tournament.teamSize)}
              </Badge>
              <Badge tone={tournament.format === "match_point" ? "flare" : "ion"}>
                {formatLabel(tournament.format)}
              </Badge>
              {/* ELO 赛事单独亮一下计分口径：同一场次的「积分榜」含义与 ALGS 不同 */}
              {scoringMode === "elo" ? (
                <Badge tone="flare" title="按队伍主力平均 Elo 排序，非名次分">
                  {scoringModeLabel}
                </Badge>
              ) : null}
              {live ? <LiveDot label={tournament.status === "checkin" ? "签到中" : "LIVE"} /> : null}
              {frozen ? <Badge tone="muted">积分榜冻结</Badge> : null}
              {tournament.roomCodeUnlocked ? <Badge tone="ion">房间码已解锁</Badge> : null}
            </div>
            <div className="flex items-start gap-2">
              {/* 赛事频道：标题、状态、开赛时间都带过去了，频道页不用再猜是哪场 */}
              <Link to={`/chat?room=tournament&roomId=${encodeURIComponent(tournament.id)}`}>
                <Button variant="secondary" size="sm">
                  <MessagesSquare className="h-3.5 w-3.5 text-ember" />
                  赛事频道
                </Button>
              </Link>
              <Button
                variant="ghost"
                size="icon"
                aria-label="刷新赛事数据"
                onClick={refetchAll}
                className="mt-0"
              >
                <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
              </Button>
              <ShareMenu
                title={tournament.title}
                text={`${tournament.title} · ${formatLabel(tournament.format)} · ApexNexus 实时积分榜`}
                url={typeof window !== "undefined" ? window.location.href : undefined}
                compact
                className="pt-0.5"
              />
              <SharePoster tournament={tournament} row={myRow} />
            </div>
          </div>

          <div className="mt-5 grid gap-6 lg:grid-cols-12 lg:items-end">
            <div className="min-w-0 lg:col-span-8">
              <div className="font-mono text-[12px] uppercase tracking-[0.4em] text-ember">
                tournament · {tournament.slug || tournament.id.slice(0, 8)}
              </div>
              <h1 className="mt-2 max-w-4xl font-display text-3xl font-bold uppercase leading-[0.98] tracking-[0.02em] text-ink sm:text-5xl lg:text-6xl">
                {tournament.title}
              </h1>
              {tournament.description ? (
                <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">
                  {tournament.description}
                </p>
              ) : null}
              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[12px] tracking-[0.12em] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-flare" />
                  {formatFullDateTime(tournament.startsAt)}
                </span>
                {/* 模式 · 队伍数 · 每队人数一行说清：报名前先知道这是 20 队大逃杀还是 3v3 竞技场 */}
                <span className="inline-flex items-center gap-1.5">
                  <Swords className="h-3.5 w-3.5 text-ember" />
                  {modeSummary}
                </span>
                <span className="inline-flex items-center gap-2">
                  开赛倒计时
                  <span className="clip-notch-sm border border-ember/40 bg-void/70 px-2 py-0.5 font-display text-lg font-bold leading-none tabular-nums text-ember">
                    {countdownText}
                  </span>
                </span>
              </div>
            </div>

            <div className="lg:col-span-4">
              <div className="hud-frame clip-notch-sm border border-line/70 bg-void/70 p-3.5 backdrop-blur-sm">
                <div className="flex items-center justify-between border-b border-line/60 pb-2">
                  <span className="font-mono text-[12px] uppercase tracking-[0.26em] text-muted">
                    赛程节点
                  </span>
                  <CalendarClock className="h-3.5 w-3.5 text-ion" />
                </div>
                <ul className="mt-2 space-y-1.5 font-mono text-[12px] tracking-[0.1em]">
                  <li className="flex justify-between gap-2">
                    <span className="text-muted">签到开启</span>
                    <span className="tabular-nums text-ink">{formatTime(tournament.checkinOpensAt)}</span>
                  </li>
                  <li className="flex justify-between gap-2">
                    <span className="text-muted">签到关闭</span>
                    <span className="tabular-nums text-ink">{formatTime(tournament.checkinClosesAt)}</span>
                  </li>
                  <li className="flex justify-between gap-2">
                    <span className="text-muted">正赛开赛</span>
                    <span className="tabular-nums text-flare">{formatDateTime(tournament.startsAt)}</span>
                  </li>
                  <li className="flex justify-between gap-2">
                    <span className="text-muted">房间码</span>
                    <span className={tournament.roomCodeUnlocked ? "text-ion" : "text-muted"}>
                      {tournament.roomCodeUnlocked ? "已解锁" : "签到后解锁"}
                    </span>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-px border border-line/50 bg-line/30 sm:grid-cols-4">
            <div className="bg-void/60 px-4 py-3">
              <Stat
                className="border-l-0 pl-0"
                label="已确认 / 名额"
                value={tournament.confirmedCount}
                suffix={`/ ${tournament.maxTeams}`}
                accent="ember"
              />
            </div>
            <div className="bg-void/60 px-4 py-3">
              <Stat className="border-l-0 pl-0" label="候补队列" value={tournament.waitlistCount} accent="flare" />
            </div>
            <div className="bg-void/60 px-4 py-3">
              <Stat
                className="border-l-0 pl-0"
                label="已打局数"
                value={tournament.roundsPlayed}
                suffix={`/ ${tournament.totalMatches}`}
              />
            </div>
            <div className="bg-void/60 px-4 py-3">
              {tournament.format === "match_point" ? (
                <Stat
                  className="border-l-0 pl-0"
                  label="赛点门槛"
                  value={tournament.matchPointThreshold}
                  suffix="分"
                  accent="ion"
                />
              ) : (
                <Stat
                  className="border-l-0 pl-0"
                  label="报名总数"
                  value={tournament.registeredCount}
                  suffix="队"
                  accent="ion"
                />
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 冠军横幅 */}
      {tournament.champion ? (
        <Card className="clip-notch-sm flex flex-wrap items-center gap-3 border-ember/60 bg-ember/[0.07] p-3.5">
          <Trophy className="h-5 w-5 text-ember" />
          <span className="font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
            CHAMPION
          </span>
          <TeamLogo
            src={tournament.champion.logoUrl}
            name={tournament.champion.name}
            size="sm"
          />
          <span className="font-display text-lg font-semibold uppercase tracking-wide text-ink">
            {tournament.champion.name}
          </span>
          <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
            {tournament.champion.tag}
          </span>
        </Card>
      ) : null}

      {/* 12 栏主体：主列 8 + 侧栏 4 */}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-8">
          <Tabs value={tab} onValueChange={setTab} defaultValue="standings">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="standings">积分榜</TabsTrigger>
                {/* ELO 榜只在 ELO 赛事出现；接口 400 降级时这个页签整块消失 */}
                {eloVisible ? <TabsTrigger value="elo">ELO 榜</TabsTrigger> : null}
                <TabsTrigger value="matches">对局战绩</TabsTrigger>
                <TabsTrigger value="teams">报名队伍</TabsTrigger>
                <TabsTrigger value="rules">规则说明</TabsTrigger>
              </TabsList>
              <StreamHint
                status={tournament.status}
                connected={connected}
                lastEventAt={lastEventAt}
                updatedAt={standings?.updatedAt ?? null}
              />
            </div>

            <TabsContent value="standings" className="mt-3">
              <Card className="p-3.5 sm:p-4">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-line/70 pb-2">
                  <h2 className="flex items-center gap-2 font-display text-base font-semibold uppercase tracking-[0.14em] text-ink">
                    <Trophy className="h-3.5 w-3.5 text-ember" />
                    实时积分榜
                  </h2>
                  <div className="flex items-center gap-2">
                    {live && connected ? (
                      <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-emerald-300 [[data-mode=light]_&]:text-emerald-700">
                        实时更新中
                      </span>
                    ) : null}
                    {standings ? (
                      <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                        {standings.rows.length} 支队伍
                      </span>
                    ) : null}
                  </div>
                </div>
                {standingsQuery.isLoading ? (
                  <Skeleton className="h-72 w-full" />
                ) : standingsQuery.isError ? (
                  <EmptyState
                    title="积分榜加载失败"
                    description={(standingsQuery.error as Error).message}
                    action={
                      <Button variant="secondary" size="sm" onClick={() => void standingsQuery.refetch()}>
                        重新加载
                      </Button>
                    }
                  />
                ) : (
                  <StandingsTable standings={standings} />
                )}
              </Card>
            </TabsContent>

            {eloVisible ? (
              <TabsContent value="elo" className="mt-3">
                <Card className="p-3.5 sm:p-4">
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-line/70 pb-2">
                    <h2 className="flex items-center gap-2 font-display text-base font-semibold uppercase tracking-[0.14em] text-ink">
                      <TrendingUp className="h-3.5 w-3.5 text-ember" />
                      ELO 榜
                    </h2>
                    <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                      {eloQuery.isFetching ? "结算刷新中" : `${eloRows.length} 支队伍`}
                    </span>
                  </div>
                  {eloQuery.isLoading ? (
                    <Skeleton className="h-60 w-full" />
                  ) : (
                    <EloTable rows={eloRows} />
                  )}
                  <p className="mt-3 border-t border-line/60 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.12em] text-muted">
                    平均 Elo 取本队主力（不含替补）；逐局按预期胜率与名次结算，赛点封盘后本榜同样冻结。
                  </p>
                </Card>
              </TabsContent>
            ) : null}

            <TabsContent value="matches" className="mt-3">
              {matchesQuery.isLoading ? (
                <Skeleton className="h-44 w-full" />
              ) : matchesQuery.isError ? (
                <EmptyState
                  title="对局战绩加载失败"
                  description={(matchesQuery.error as Error).message}
                  action={
                    <Button variant="secondary" size="sm" onClick={() => void matchesQuery.refetch()}>
                      重新加载
                    </Button>
                  }
                />
              ) : (
                <MatchFeed matches={matches} />
              )}
            </TabsContent>

            <TabsContent value="teams" className="mt-3">
              <Card className="p-3.5 sm:p-4">
                <SectionTitle
                  index="ROSTER"
                  title="报名队伍"
                  hint={`${tournament.confirmedCount} / ${tournament.maxTeams} 已确认 · ${tournament.waitlistCount} 队候补`}
                />
                <RegistrationList
                  registrations={registrationList}
                  maxTeams={tournament.maxTeams}
                />
              </Card>
            </TabsContent>

            <TabsContent value="rules" className="mt-3">
              <RulesPanel tournament={tournament} />
            </TabsContent>
          </Tabs>

          {/* 雇佣兵：本场租借名单；一条都没有时整块不渲染，不给没有补位的赛事留一块空表 */}
          {mercenaryRows.length > 0 ? (
            <Card className="mt-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-2">
                <div className="flex items-center gap-2">
                  <Handshake className="h-3.5 w-3.5 text-ember" />
                  <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
                    雇佣兵
                  </span>
                </div>
                <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                  MERCENARY · {mercenaryRows.length} 人
                </span>
              </div>
              <div className="divide-y divide-line/40">
                {mercenaryRows.map((row) => {
                  const active = row.status === "active" || !row.releasedAt;
                  const name = (row.nickname ?? "").trim() || row.username || "雇佣兵";
                  return (
                    <div
                      key={row.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-display text-[13px] font-semibold text-ink">
                          {row.teamName || "未知战队"}
                        </span>
                        {row.teamTag ? (
                          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                            {row.teamTag}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-line">|</span>
                      <span className="min-w-0 truncate text-muted">{name}</span>
                      <span className="truncate font-mono text-[11px] text-muted" title={row.eaId}>
                        EA {row.eaId || "——"}
                      </span>
                      <Badge tone={active ? "ember" : "muted"} className="ml-auto">
                        {active ? "在借" : "已归还"}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            </Card>
          ) : null}

          {/* 填充主列下半区：对局时间线 + 顺位速查，避免右侧栏拉高后左侧留白 */}
          <div className="cv-auto mt-4 grid gap-4 sm:grid-cols-2">
            <Card className="p-4">
              <div className="flex items-center justify-between border-b border-line/60 pb-2">
                <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
                  对局时间线
                </span>
                <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                  {matches.length} / {tournament.totalMatches} 局
                </span>
              </div>
              <div className="mt-1 divide-y divide-line/40">
                {matches.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted">裁判尚未创建对局</p>
                ) : (
                  matches
                    .slice(-5)
                    .reverse()
                    .map((match) => (
                      <div key={match.id} className="flex items-center gap-2 py-2 text-xs">
                        <span className="font-mono text-[12px] text-ember">M{match.matchNumber}</span>
                        <span className="min-w-0 flex-1 truncate text-ink">
                          {match.mapName || "地图待定"}
                        </span>
                        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                          {match.status === "completed"
                            ? "已结算"
                            : match.status === "live"
                              ? "进行中"
                              : "未开始"}
                        </span>
                        <span className="font-mono text-[12px] tabular-nums text-ion">
                          {match.results?.length ?? 0} 队
                        </span>
                      </div>
                    ))
                )}
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between border-b border-line/60 pb-2">
                <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
                  同分顺位
                </span>
                <Badge tone="muted">TIE-BREAK</Badge>
              </div>
              <ol className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-muted">
                <li>
                  <span className="mr-1 font-mono text-ember">01</span>总分高者优先
                </li>
                <li>
                  <span className="mr-1 font-mono text-ember">02</span>单局最高分高者优先
                </li>
                <li>
                  <span className="mr-1 font-mono text-ember">03</span>单局最高击杀多者优先
                </li>
                <li>
                  <span className="mr-1 font-mono text-ember">04</span>最近一局排名更靠前者优先
                </li>
              </ol>
              <div className="mt-3 border-t border-line/60 pt-2 text-[12px] text-muted">
                赛点门槛{" "}
                <span className="font-mono text-flare">
                  {tournament.format === "match_point" ? `${tournament.matchPointThreshold} 分` : "未启用"}
                </span>
                · 击杀上限{" "}
                <span className="font-mono text-ink">
                  {tournament.killsCapPerMatch > 0 ? tournament.killsCapPerMatch : "不限"}
                </span>
              </div>
            </Card>
          </div>

          <Card className="mt-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-2">
              <span className="font-display text-sm font-semibold uppercase tracking-[0.16em] text-ink">
                名次分速查
              </span>
              <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                PLACEMENT POINTS · 击杀 1 分
              </span>
            </div>
            <div className="mt-2.5 grid grid-cols-10 gap-1">
              {[12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0].map((points, index) => (
                <div
                  key={index}
                  className="border border-line/60 bg-void/55 px-1 py-1.5 text-center"
                >
                  <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
                    #{index + 1}
                  </div>
                  <div
                    className={cn(
                      "font-display text-sm font-bold tabular-nums",
                      points >= 7 ? "text-ember" : points > 0 ? "text-ink" : "text-muted",
                    )}
                  >
                    {points}
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
              第 16-20 名 0 分 · 单局击杀 {tournament.killsCapPerMatch > 0 ? `上限 ${tournament.killsCapPerMatch}` : "不封顶"}
            </p>
          </Card>
        </div>

        <aside className="min-w-0 space-y-4 lg:col-span-4 lg:sticky lg:top-20">
          <RegistrationPanel tournament={tournament} />

          {/* 跳点板入口：查询失败只降级成静态说明，不阻塞详情页其它区块 */}
          <Card className="p-4">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                跳点板
              </div>
              <MapPin className="h-3.5 w-3.5 text-ember" />
            </div>

            <dl className="mt-2 divide-y divide-line/40 text-xs">
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">比赛模式</dt>
                <dd className="text-[12px] text-ink">{modeSummary}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">地图</dt>
                <dd className="font-display text-sm tracking-wide text-ink">{dropMapName || "待定"}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">选点模式</dt>
                {/* 只读：跳点模式只由主办方在后台设定，参赛队伍不能改 */}
                <dd className="inline-flex items-center gap-1.5 text-[12px] text-ink">
                  {dropModeText}
                  <Badge tone="muted">只读</Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">已确认队伍</dt>
                <dd className="font-mono text-[12px] tabular-nums text-ink">
                  {tournament.confirmedCount} / {tournament.maxTeams}
                </dd>
              </div>
            </dl>

            <Link
              to={`/tournaments/${tournament.slug || tournament.id}/drop`}
              className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "mt-3 w-full")}
            >
              进入跳点板
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
            <p className="mt-2 font-mono text-[11px] leading-relaxed tracking-[0.12em] text-muted">
              左队伍、右地图，只有当前顺位队长能提交；选点模式由主办方在创建赛事时设定，队伍只能查看。
            </p>
          </Card>

          {/* 观战与参赛分流：已报名参赛的队伍成员不再展示观战入口 */}
          {tournament.myRegistration ? null : <SpectatorPanel tournament={tournament} />}

          <Card className="p-4">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                赛事信息
              </div>
              <Badge tone="muted">{statusLabel(tournament.status)}</Badge>
            </div>
            <dl className="mt-2 divide-y divide-line/40 text-xs">
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">来源</dt>
                <dd>
                  <Badge tone={tournamentKindTone(tournament.kind)}>{kindLabel}</Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">比赛模式</dt>
                <dd className="text-[12px] text-ink">{modeMeta.label}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">每队人数</dt>
                <dd className="font-mono tabular-nums text-ink">
                  {Math.max(1, tournament.teamSize || 3)} 人
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">赛制</dt>
                <dd className="font-display text-sm tracking-wide text-ink">
                  {formatLabel(tournament.format)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">总局数</dt>
                <dd className="font-mono tabular-nums text-ink">{tournament.totalMatches}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">单局击杀上限</dt>
                <dd className="font-mono tabular-nums text-ink">
                  {tournament.killsCapPerMatch > 0 ? `${tournament.killsCapPerMatch} 分` : "不限"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">签到窗口</dt>
                <dd className="font-mono text-[12px] tabular-nums text-ink">
                  {formatTime(tournament.checkinOpensAt)} - {formatTime(tournament.checkinClosesAt)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">报名总数</dt>
                <dd className="font-mono tabular-nums text-ink">{tournament.registeredCount}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="inline-flex items-center gap-1.5 text-muted">
                  <KeyRound className="h-3 w-3" />
                  房间码
                </dt>
                <dd className={tournament.roomCodeUnlocked ? "text-ion" : "text-muted"}>
                  {tournament.roomCodeUnlocked ? "已解锁" : "签到后解锁"}
                </dd>
              </div>
            </dl>
          </Card>

          {myRow ? (
            <Card className="p-4">
              <div className="flex items-center justify-between border-b border-line/60 pb-2">
                <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                  我的战绩
                </div>
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
              </div>
              <div className="mt-2.5 flex items-end justify-between gap-3">
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">排名</div>
                  <div className="font-display text-3xl font-bold leading-none tabular-nums text-ink">
                    #{myRow.rank}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">总积分</div>
                  <div className="font-display text-2xl font-bold leading-none tabular-nums text-ember">
                    {myRow.totalPoints}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">击杀</div>
                  <div className="font-display text-2xl font-bold leading-none tabular-nums text-flare">
                    {myRow.totalKills}
                  </div>
                </div>
              </div>
              {myRow.matchPointEligible && !myRow.champion ? (
                <div className="mt-2.5 flex items-center gap-1.5 border border-ember/40 bg-ember/[0.08] px-2 py-1 font-mono text-[11px] uppercase tracking-[0.18em] text-ember">
                  <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ember" />
                  MATCH POINT · 再吃一鸡即夺冠
                </div>
              ) : null}
            </Card>
          ) : null}

          <Card className="p-4">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">参赛须知</div>
              <Users className="h-3.5 w-3.5 text-ion" />
            </div>
            <ul className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-muted">
              <li>· 由队长代表战队报名，{Math.max(1, tournament.teamSize || 3)} 名主力齐整才能提交。</li>
              <li>· 签到窗口内未签到，名额自动释放给候补队。</li>
              <li>· 房间码只对已确认且已签到的队伍可见。</li>
              <li>· 积分榜由裁判录入后通过 SSE 实时刷新。</li>
              <li>· 跳点模式由主办方设定，参赛队伍只能查看，不能自行切换。</li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}
