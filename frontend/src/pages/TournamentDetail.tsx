import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  Eye,
  ChevronLeft,
  Clock,
  Handshake,
  Heart,
  KeyRound,

  RefreshCw,
  ShieldCheck,
  Swords,
  Trophy,
  Users,
} from "lucide-react";

import { brandById } from "@/lib/brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { DetailErrorState } from "@/components/ux/DetailErrorState";
import {
  tournamentKindLabel,
  tournamentKindTone,
  tournamentModeBadge,
  tournamentModeMeta,
  tournamentModeSummary,
} from "@/features/applications/meta";
import { LandingBoard } from "@/features/landing/LandingBoard";
import { landingModeLabel } from "@/features/landing/meta";
import SpectatorPanel from "@/features/spectator/SpectatorPanel";
import CaptainScoringPanel from "@/features/tournament/CaptainScoringPanel";
import MatchFeed from "@/features/tournament/MatchFeed";
import MatchSchedule from "@/features/tournament/MatchSchedule";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import RegistrationList from "@/features/tournament/RegistrationList";
import RegistrationPanel from "@/features/tournament/RegistrationPanel";
import { CaptainQqGroup } from "@/features/tournament/CaptainQqGroup";
import { RewardsCard } from "@/features/tournament/RewardsCard";
import StandingsTable from "@/features/tournament/StandingsTable";
import { useSecondTick, useTournamentStream } from "@/features/tournament/useTournamentStream";
import { ApiError, api, qk } from "@/lib/api";
import { entrySlots } from "@/lib/entry_slots";
import { mapLabel, tournamentMapLabel } from "@/lib/maps";
import { countdown, formatDateTime, formatFullDateTime, formatLabel, formatTime, hasStarted, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import { toast } from "sonner";
import type {
  MatchView,
  RegistrationView,
  StandingsView,
  TournamentDetailResponse,
  TournamentView,
} from "@/lib/types";

/** ALGS 名次分表：第 1-20 名，与后端计分引擎一致。 */
const ALGS_PLACEMENT_POINTS = [12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];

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
  const live = status === "ongoing";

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
            上限 {tournament.maxTeams} 队，共 {tournament.totalMatches} 局；开赛前 3 小时截止报名，不用签到；有队伍退赛时由候补按序递补。
          </p>
          <p>
            <span className="font-display text-sm text-ink">阵容要求：</span>
            队里至少 3 人才能报名，报名时从队员里选 3～4 人上场。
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
  /*
   * 页签受控只为刷新时保持当前视图。
   * 「ELO 榜」页签已经删掉：ELO 归选手个人（个人档案 / 选手卡片 / 选手数据榜），
   * 赛事不再按平均 Elo 出榜，所以页签也不再需要「接口失败要摘掉某个页签」那套逻辑。
   */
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
   * 波 P12：这两个 hook 必须落在下面的 isLoading / isError 早退**之前**——
   * 早退分支会少调它们，数据一到 hook 数量对不上就是 React #310（整页黑屏）。
   */
  const queryClient = useQueryClient();
  const me = useAuthStore((state) => state.user);

  /**
   * 波 P95：创建者记分台的报名名单。
   * 公开 detail 内嵌的 registrations 被 published 闸藏掉（items:null、count 照给），
   * 记分台会拿空列表显示「待录 0 队」；organizer 端点回完整 admin 视图（带 team）。
   * enabled 内联算创建者条件——hook 必须落在 isLoading 早退之前，不能依赖 isCaptainHost。
   */
  const orgRegistrationsQuery = useQuery({
    queryKey: ["tournament", tournamentId, "registrations", "organizer"] as const,
    queryFn: () =>
      api.get<{ items: RegistrationView[] }>(
        `/organizer/registrations?tournamentId=${encodeURIComponent(tournamentId)}`,
      ),
    enabled:
      tournamentId.length > 0 &&
      !!me &&
      !!detailQuery.data?.tournament &&
      detailQuery.data.tournament.createdBy === me.id &&
      (detailQuery.data.tournament.mode === "casual" || detailQuery.data.tournament.mode === "arena"),
  });

  // 波 P91：赛程卡 / 战绩流水的传奇 chip 点开选手卡片。
  const playerCard = usePlayerCardDialog();

  // 波 P39 收藏：乐观更新详情缓存，失败回滚 + toast；settled 再失效一次
  // 拿后端权威计数（favoriteCount 是后端算的，本地只推 ±1 的即时反馈）。
  const favoriteMutation = useMutation({
    mutationFn: (favorited: boolean) =>
      api.put<{ favorited: boolean }>(`/tournaments/${tournamentId}/favorite`, { favorited }),
    onMutate: async (favorited) => {
      await queryClient.cancelQueries({ queryKey: qk.tournament(tournamentId) });
      const prev = queryClient.getQueryData(qk.tournament(tournamentId));
      // 缓存形态是 TournamentDetailResponse 包装 {tournament, registrations}
      // ——收藏态在 tournament 层里，别写错层（P39 E2E 抓过）。
      queryClient.setQueryData(qk.tournament(tournamentId), (old: unknown) => {
        if (!old || typeof old !== "object") return old;
        const resp = old as {
          tournament?: { favoriteCount?: number; favorited?: boolean };
        };
        if (!resp.tournament) return old;
        const cur = resp.tournament;
        return {
          ...resp,
          tournament: {
            ...cur,
            favorited,
            favoriteCount: Math.max(0, (cur.favoriteCount ?? 0) + (favorited ? 1 : -1)),
          },
        };
      });
      return { prev };
    },
    onError: (_err, _fav, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(qk.tournament(tournamentId), ctx.prev);
      toast.error("收藏操作失败，重试一次");
    },
    onSuccess: (_d, favorited) => {
      toast.success(favorited ? "已加入收藏" : "已取消收藏", {
        description: tournament.title,
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournamentId) });
    },
  });

  const refetchAll = () => {
    void detailQuery.refetch();
    void standingsQuery.refetch();
    void matchesQuery.refetch();
    void mercenaryQuery.refetch();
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

  const { tournament, registrations } = detailQuery.data;
  // 波 P39：收藏态（视图装配按 viewerID 填）。
  const fav = tournament.favorited === true;
  // 赛事品牌：挂了专门品牌（evo-cup）的赛事，SEO 与主办方名用专门档案。
  const brand = brandById(tournament.brand);
  const registrationList = registrations ?? [];
  // 波 P95：创建者看 organizer 全量名单，其他人（或查询没跑）退回公开名单。
  const scoringRegistrations = orgRegistrationsQuery.data?.items ?? registrationList;
  const standings = standingsQuery.data ?? null;
  const matches = matchesQuery.data?.items ?? [];
  const mercenaryRows = mercenaryQuery.data?.items ?? [];

  // 来源 / 模式：后端给了中文名就用后端的，没给才用前端字典兜底。
  const kindLabel = tournamentKindLabel(tournament.kind, tournament.kindLabel);
  const modeMeta = tournamentModeMeta(tournament.mode);
  const modeSummary = tournamentModeSummary(tournament.mode, tournament.maxTeams, tournament.teamSize);

  const live = tournament.status === "ongoing";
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
    mercenaryQuery.isFetching;
  const myTeamId = tournament.myRegistration?.team?.id ?? null;
  const myRow = myTeamId
    ? (standings?.rows.find((row) => row.teamId === myTeamId) ?? null)
    : null;

  // 波 P11：队长记分台——创建者 × 娱乐 / 竞技场模式才出现。
  // （queryClient / me 两个 hook 在组件顶部，早退之前。）
  const isCaptainHost =
    !!me &&
    tournament.createdBy === me.id &&
    (tournament.mode === "casual" || tournament.mode === "arena");
  const refreshCaptainViews = () => {
    void queryClient.invalidateQueries({ queryKey: qk.tournament(tournamentId) });
    void queryClient.invalidateQueries({ queryKey: qk.matches(tournamentId) });
    void queryClient.invalidateQueries({ queryKey: qk.standings(tournamentId) });
    void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
  };

  return (
    <div className="space-y-5">
      <Seo
        title={tournament.title}
        description={
          tournament.description ||
          `${tournament.title} · ${kindLabel} · ${modeSummary} · ${formatLabel(tournament.format)} · 共 ${tournament.totalMatches} 局，${brand.name} 实时积分榜。`
        }
        canonicalPath={`/tournaments/${tournament.slug || tournament.id}`}
        type="article"
        brand={brand.id}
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
          organizer: { "@type": "Organization", name: brand.name },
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
              {live ? <LiveDot label="LIVE" /> : null}
              {(tournament.viewers ?? 0) > 0 ? (
                <Badge tone="muted" title="正在观战本赛事的观众（SSE 实时挂流）">
                  <Eye className="h-3 w-3" />
                  {tournament.viewers} 人观战
                </Badge>
              ) : null}
              {frozen ? <Badge tone="muted">积分榜冻结</Badge> : null}
              {tournament.roomCodeUnlocked ? <Badge tone="ion">房间码已解锁</Badge> : null}
            </div>
            <div className="flex items-start gap-2">
              <Button
                variant="ghost"
                size="icon"
                aria-label="刷新赛事数据"
                onClick={refetchAll}
                className="mt-0"
              >
                <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
              </Button>
              {/* 波 P39 收藏：登录才显示；心形填充 = 已收藏。 */}
              {me ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={fav ? "取消收藏" : "收藏赛事"}
                  title={
                    fav
                      ? `取消收藏（${tournament.favoriteCount ?? 0} 人收藏）`
                      : `收藏赛事（${tournament.favoriteCount ?? 0} 人收藏）`
                  }
                  disabled={favoriteMutation.isPending}
                  onClick={() => favoriteMutation.mutate(!fav)}
                  className="mt-0"
                >
                  <Heart
                    className={cn("h-4 w-4", fav ? "fill-ember text-ember" : undefined)}
                  />
                </Button>
              ) : null}
              {/* 2026-12-15 去掉了分享链接、分享海报两个按钮（维护者定的） */}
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
                {/* 模式 · 队伍数一行说清：报名前先知道这是 20 队大逃杀还是 3v3 竞技场 */}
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
                    <span className="text-muted">报名截止</span>
                    <span className="tabular-nums text-ink">{formatDateTime(tournament.registrationClosesAt)}</span>
                  </li>
                  <li className="flex justify-between gap-2">
                    <span className="text-muted">正赛开赛</span>
                    <span className="tabular-nums text-flare">{formatDateTime(tournament.startsAt)}</span>
                  </li>
                  <li className="flex justify-between gap-2">
                    <span className="text-muted">房间码</span>
                    <span className={tournament.roomCodeUnlocked ? "text-ion" : "text-muted"}>
                      {tournament.roomCodeUnlocked ? "已解锁" : "开赛前 5 分钟解锁"}
                    </span>
                  </li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-px border border-line/50 bg-line/30 sm:grid-cols-4">
            <div className="bg-void/60 px-4 py-3">
              {entrySlots(tournament).revealed ? (
                <Stat
                  className="border-l-0 pl-0"
                  label="已确认 / 名额"
                  value={entrySlots(tournament).used}
                  suffix={`/ ${entrySlots(tournament).total} ${entrySlots(tournament).unit}`}
                  accent="ember"
                />
              ) : (
                // 波 P26：未到公开时机——只露总名额，已确认数开赛前 N 小时才亮。
                <Stat
                  className="border-l-0 pl-0"
                  label="总名额"
                  value={entrySlots(tournament).total}
                  suffix={entrySlots(tournament).unit}
                  accent="ember"
                />
              )}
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
        <div className="min-w-0 space-y-6 lg:col-span-8">
          {/* 波 P11：创建者的娱乐 / 竞技场赛事出队长记分台。 */}
          {isCaptainHost ? (
            <CaptainScoringPanel
              tournament={tournament}
              registrations={scoringRegistrations}
              matches={matches}
              onChanged={refreshCaptainViews}
            />
          ) : null}
          {/* 落点是大逃杀概念：娱乐 / 竞技场不出落点板（波 P10 爸爸口径）。 */}
          {tournament.mode === "battle_royale" ? (
            <LandingBoard tournamentId={tournament.id} />
          ) : null}
          <Tabs value={tab} onValueChange={setTab} defaultValue="standings">
            {/* 波 P98：tab 条吸在 navbar 下（65px = 1px tel-line + h-16 + border），
                滚动时切 tab 不用回顶；负 margin 让背景满 bleed，z-30 压 navbar z-40 之下。 */}
            <div className="sticky top-[65px] z-30 -mx-4 flex flex-wrap items-center justify-between gap-2 border-b border-line/50 bg-void/90 px-4 py-2 backdrop-blur-lg sm:-mx-6 sm:px-6 lg:-mx-10 lg:px-10">
              <TabsList>
                <TabsTrigger value="standings">积分榜</TabsTrigger>
                {/* ELO 已经归选手个人（档案 / 选手卡片 / 选手数据榜），赛事不再出 ELO 榜 */}
                <TabsTrigger value="schedule">赛程</TabsTrigger>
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
                <MatchFeed matches={matches} onPlayerClick={playerCard.openPlayer} />
              )}
            </TabsContent>

            <TabsContent value="schedule" className="mt-3">
              {matchesQuery.isLoading ? (
                <Skeleton className="h-44 w-full" />
              ) : matchesQuery.isError ? (
                <EmptyState
                  title="赛程加载失败"
                  description={(matchesQuery.error as Error).message}
                  action={
                    <Button variant="secondary" size="sm" onClick={() => void matchesQuery.refetch()}>
                      重新加载
                    </Button>
                  }
                />
              ) : (
                <MatchSchedule matches={matches} onPlayerClick={playerCard.openPlayer} />
              )}
            </TabsContent>

            <TabsContent value="teams" className="mt-3">
              <Card className="p-3.5 sm:p-4">
                <SectionTitle
                  index="ROSTER"
                  title="报名队伍"
                  hint={
                    tournament.rosterPublished
                      ? `${tournament.confirmedCount} 队正选 · ${tournament.waitlistCount} 队候补${
                          entrySlots(tournament).revealed && (tournament.registrationAvgElo ?? 0) > 0
                            ? ` · 平均 ELO ${tournament.registrationAvgElo}`
                            : ""
                        }`
                      : `${tournament.poolCount ?? 0} 队已报名 · ${
                          entrySlots(tournament).revealed
                            ? `平均 ELO ${tournament.registrationAvgElo ?? 0}`
                            : "名额数据开赛前公开"
                        }`
                  }
                />
                <RegistrationList
                  registrations={registrationList}
                  poolCount={tournament.poolCount}
                  avgElo={tournament.registrationAvgElo}
                  published={tournament.rosterPublished}
                  revealed={entrySlots(tournament).revealed}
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

          {/* 主列下半区：对局时间线（2026-12-15 去掉了旁边的同分顺位和下面的名次分速查） */}
          <div className="cv-auto mt-4">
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
          </div>
        </div>

        <aside className="min-w-0 space-y-4 lg:col-span-4 lg:sticky lg:top-20">
          <CaptainQqGroup tournamentId={tournament.id} />
          <RegistrationPanel tournament={tournament} />
          <RewardsCard tournament={tournament} />

          {/* 观战与参赛分流：已报名参赛的队伍成员不再展示观战入口 */}
          {tournament.myRegistration ? null : <SpectatorPanel tournament={tournament} />}

          <Card className="p-4">
            <div className="flex items-center justify-between border-b border-line/60 pb-2">
              <div className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                赛事信息
              </div>
              <Badge tone="muted">{statusLabel(tournament.status)}</Badge>
            </div>
            {/* 2026-12-15 去掉了来源、比赛模式、每队人数、单局击杀上限、报名截止（维护者定的） */}
            <dl className="mt-2 divide-y divide-line/40 text-xs">
              {tournament.mode === "battle_royale" ? (
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="text-muted">落点</dt>
                  <dd className="text-right font-display text-sm tracking-wide text-ink">
                    {landingModeLabel(tournament.landingMode)}
                  </dd>
                </div>
              ) : null}
              {(tournament.map || tournament.landingMaps.length > 0) ? (
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <dt className="text-muted">地图</dt>
                  <dd className="text-right font-display text-sm tracking-wide text-ink">
                    {tournament.map
                      ? tournamentMapLabel(tournament.map)
                      : tournament.landingMaps.map(mapLabel).join("、")}
                  </dd>
                </div>
              ) : null}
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
                <dt className="text-muted">参赛门槛</dt>
                <dd className="tabular-nums text-ink">
                  {tournament.minAverageElo ? `平均 ELO ${tournament.minAverageElo} 以上` : "无限制"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">计入 ELO</dt>
                <dd className="tabular-nums text-ink">
                  {tournament.eloEnabled ? ((tournament.eloWeight ?? 1) > 1 ? `是，系数 ${tournament.eloWeight}` : "是") : "否"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-1.5">
                <dt className="text-muted">允许雇佣兵</dt>
                <dd className={tournament.mercenaryEnabled ? "text-ion" : "text-ink"}>
                  {tournament.mercenaryEnabled ? "是" : "否"}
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
                  {tournament.roomCodeUnlocked ? "已解锁" : "开赛前 5 分钟解锁"}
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
              <li>· 由队长代表战队报名，队里满 3 人才能提交，报名时选 3～4 人上场。</li>
              {tournament.minAverageElo ? (
                <li>· 上场名单的平均 ELO 要在 {tournament.minAverageElo} 以上才能报名，雇佣兵也算在内。</li>
              ) : null}
              {tournament.mercenaryEnabled ? (
                <li>· 本场允许带本队雇佣兵，最多 2 名，算进人数。</li>
              ) : null}
              <li>· 开赛前 3 小时截止报名，不用签到。</li>
              <li>· 房间码只对已确认的队伍可见，开赛前 5 分钟解锁。</li>
              <li>· 积分榜由裁判录入后通过 SSE 实时刷新。</li>
              <li>· 跳点模式由主办方设定，参赛队伍只能查看，不能自行切换。</li>
            </ul>
          </Card>
        </aside>
      </div>

      {/* 波 P91：选手卡片弹窗（传奇 chip 入口）。 */}
      <PlayerCardDialog {...playerCard.dialogProps} />
    </div>
  );
}
