import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, Clock, RefreshCw, Trophy } from "lucide-react";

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
import MatchFeed from "@/features/tournament/MatchFeed";
import RegistrationList from "@/features/tournament/RegistrationList";
import RegistrationPanel from "@/features/tournament/RegistrationPanel";
import SharePoster from "@/features/tournament/SharePoster";
import StandingsTable from "@/features/tournament/StandingsTable";
import { useSecondTick, useTournamentStream } from "@/features/tournament/useTournamentStream";
import { api, qk } from "@/lib/api";
import { countdown, formatFullDateTime, formatLabel, formatTime, hasStarted } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  MatchView,
  StandingsView,
  TournamentDetailResponse,
  TournamentView,
} from "@/lib/types";

/** ALGS 名次分表：第 1-20 名，与后端计分引擎一致。 */
const ALGS_PLACEMENT_POINTS = [12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];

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
      <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
        更新于 {formatTime(updatedAt)}
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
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
    <Card className="p-5">
      <SectionTitle
        index="RULES"
        title="规则说明"
        hint={`${formatLabel(tournament.format)} · 名次分 + 击杀分`}
      />

      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="font-display text-sm font-semibold uppercase tracking-[0.2em] text-flare">
            ALGS 名次分表
          </h3>
          <div className="mt-3 grid grid-cols-4 gap-1.5">
            {ALGS_PLACEMENT_POINTS.map((points, index) => (
              <div
                key={index}
                className="flex items-center justify-between border border-line/70 bg-white/[0.03] px-2 py-1.5 font-mono text-[11px]"
              >
                <span className="text-muted">#{index + 1}</span>
                <span className={points > 0 ? "tabular-nums text-ember" : "tabular-nums text-muted/60"}>
                  {points}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 font-mono text-[10px] leading-relaxed tracking-[0.12em] text-muted">
            第 16-20 名不计名次分，仅击杀分入账。
          </p>
        </div>

        <div className="space-y-3 text-xs leading-relaxed text-muted">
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
            每队 3 名主力 + 1 名替补，主力不满 3 人无法报名。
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

  const refetchAll = () => {
    void detailQuery.refetch();
    void standingsQuery.refetch();
    void matchesQuery.refetch();
  };

  if (!tournamentId) {
    return (
      <EmptyState
        icon={<AlertTriangle className="h-8 w-8" />}
        title="赛事地址无效"
        description="链接缺少赛事标识，请从赛事列表重新进入。"
        action={
          <Link to="/tournaments">
            <Button variant="secondary">返回赛事列表</Button>
          </Link>
        }
      />
    );
  }

  if (detailQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-72 w-full" />
        <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <Skeleton className="h-96 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <EmptyState
        icon={<AlertTriangle className="h-8 w-8" />}
        title="赛事加载失败"
        description={
          detailQuery.error
            ? (detailQuery.error as Error).message
            : "未能获取赛事信息，可能已被删除或链接已失效。"
        }
        action={<Button onClick={refetchAll}>重新加载</Button>}
      />
    );
  }

  const { tournament, registrations } = detailQuery.data;
  const registrationList = registrations ?? [];
  const standings = standingsQuery.data ?? null;
  const matches = matchesQuery.data?.items ?? [];

  const live = tournament.status === "ongoing" || tournament.status === "checkin";
  const frozen = standings?.frozen ?? false;
  const countdownText = hasStarted(tournament.startsAt)
    ? "已开赛"
    : countdown(tournament.startsAt);
  const refreshing =
    detailQuery.isFetching || standingsQuery.isFetching || matchesQuery.isFetching;
  const myTeamId = tournament.myRegistration?.team?.id ?? null;
  const myRow = myTeamId
    ? (standings?.rows.find((row) => row.teamId === myTeamId) ?? null)
    : null;

  return (
    <div className="space-y-6">
      <Link
        to="/tournaments"
        className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.25em] text-muted transition-colors hover:text-ember"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
        赛事列表
      </Link>

      {/* 页头 */}
      <section className="clip-notch relative overflow-hidden border border-line/80 bg-panel">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30" />
        {tournament.coverUrl && coverOk ? (
          <img
            src={tournament.coverUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover opacity-40"
            onError={() => setCoverOk(false)}
          />
        ) : (
          <div className="absolute inset-0 bg-[radial-gradient(46rem_26rem_at_18%_-10%,rgba(255,46,67,0.38),transparent_62%),radial-gradient(38rem_22rem_at_92%_0%,rgba(255,122,24,0.24),transparent_58%)]" />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-void via-void/85 to-void/35" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-ember/70 to-transparent" />

        <div className="relative flex min-h-[286px] flex-col gap-6 p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <TournamentStatusBadge status={tournament.status} />
              <Badge tone={tournament.format === "match_point" ? "flare" : "ion"}>
                {formatLabel(tournament.format)}
              </Badge>
              {live ? (
                <LiveDot label={tournament.status === "checkin" ? "签到中" : "LIVE"} />
              ) : null}
              {frozen ? <Badge tone="muted">积分榜冻结</Badge> : null}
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
              <SharePoster tournament={tournament} row={myRow} />
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-[0.4em] text-ember">
              tournament · {tournament.slug || tournament.id.slice(0, 8)}
            </div>
            <h1 className="mt-2 max-w-4xl font-display text-3xl font-bold uppercase leading-tight tracking-[0.03em] text-white sm:text-5xl">
              {tournament.title}
            </h1>
            {tournament.description ? (
              <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">
                {tournament.description}
              </p>
            ) : null}
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11px] tracking-[0.12em] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-flare" />
                {formatFullDateTime(tournament.startsAt)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                开赛倒计时
                <span className="font-display text-base font-bold tabular-nums text-ember">
                  {countdownText}
                </span>
              </span>
            </div>
          </div>

          <div
            className={cn(
              "grid grid-cols-2 gap-4 border-t border-line/70 pt-5",
              tournament.format === "match_point" ? "sm:grid-cols-4" : "sm:grid-cols-3",
            )}
          >
            <Stat
              label="已确认 / 名额"
              value={tournament.confirmedCount}
              suffix={`/ ${tournament.maxTeams}`}
              accent="ember"
            />
            <Stat label="候补队列" value={tournament.waitlistCount} accent="flare" />
            <Stat
              label="已打局数"
              value={tournament.roundsPlayed}
              suffix={`/ ${tournament.totalMatches}`}
            />
            {tournament.format === "match_point" ? (
              <Stat
                label="赛点门槛"
                value={tournament.matchPointThreshold}
                suffix="分"
                accent="ion"
              />
            ) : null}
          </div>
        </div>
      </section>

      {/* 冠军横幅 */}
      {tournament.champion ? (
        <Card className="clip-notch-sm flex flex-wrap items-center gap-3 border-ember/60 bg-ember/[0.07] p-4">
          <Trophy className="h-5 w-5 text-ember" />
          <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-ember">
            CHAMPION
          </span>
          <TeamLogo
            src={tournament.champion.logoUrl}
            name={tournament.champion.name}
            size="sm"
          />
          <span className="font-display text-lg font-semibold uppercase tracking-wide text-white">
            {tournament.champion.name}
          </span>
          <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
            {tournament.champion.tag}
          </span>
        </Card>
      ) : null}

      {/* 主列 + 右侧报名栏 */}
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_360px]">
        <div className="min-w-0">
          <Tabs defaultValue="standings">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <TabsList>
                <TabsTrigger value="standings">积分榜</TabsTrigger>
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

            <TabsContent value="standings" className="mt-4">
              <Card className="p-4 sm:p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line/70 pb-3">
                  <h2 className="font-display text-lg font-semibold uppercase tracking-[0.14em] text-white">
                    实时积分榜
                  </h2>
                  {live && connected ? (
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-emerald-300">
                      实时更新中
                    </span>
                  ) : null}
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

            <TabsContent value="matches" className="mt-4">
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

            <TabsContent value="teams" className="mt-4">
              <Card className="p-4 sm:p-5">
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

            <TabsContent value="rules" className="mt-4">
              <RulesPanel tournament={tournament} />
            </TabsContent>
          </Tabs>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-20">
          <RegistrationPanel tournament={tournament} />

          <Card className="mt-4 p-4">
            <div className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
              赛事信息
            </div>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">赛制</dt>
                <dd className="font-display text-sm tracking-wide text-ink">
                  {formatLabel(tournament.format)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">总局数</dt>
                <dd className="font-mono tabular-nums text-ink">{tournament.totalMatches}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">单局击杀上限</dt>
                <dd className="font-mono tabular-nums text-ink">
                  {tournament.killsCapPerMatch > 0 ? `${tournament.killsCapPerMatch} 分` : "不限"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">签到窗口</dt>
                <dd className="font-mono text-[11px] tabular-nums text-ink">
                  {formatTime(tournament.checkinOpensAt)} - {formatTime(tournament.checkinClosesAt)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">报名总数</dt>
                <dd className="font-mono tabular-nums text-ink">{tournament.registeredCount}</dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>
    </div>
  );
}
