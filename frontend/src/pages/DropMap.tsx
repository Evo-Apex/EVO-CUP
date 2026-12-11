import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Clock3, ListOrdered, Lock, MapPin, Radio, RefreshCw, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { Seo } from "@/components/Seo";
import { EmptyState } from "@/components/hud";
import { DetailErrorState } from "@/components/ux/DetailErrorState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { DropMapStage } from "@/features/drop/DropMapStage";
import { DropModeCard } from "@/features/drop/DropModeSwitch";
import { DropTeamList } from "@/features/drop/DropTeamList";
import { buildRankMap, orderDropTeams, takenPoiSet } from "@/features/drop/modes";
import { useDropBoard } from "@/features/drop/useDropBoard";
import {
  tournamentKindLabel,
  tournamentKindTone,
  tournamentModeBadge,
  tournamentModeMeta,
} from "@/features/applications/meta";
import { ApiError, api, qk } from "@/lib/api";
import { statusLabel } from "@/lib/format";
import type { TournamentDetailResponse } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

function DropBoardSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <Skeleton className="h-[520px] w-full" />
        <Skeleton className="aspect-video w-full" />
      </div>
    </div>
  );
}

export default function DropMap() {
  const { id } = useParams<{ id: string }>();
  const token = useAuthStore((state) => state.token);
  const [draft, setDraft] = useState("");

  const detailQuery = useQuery({
    queryKey: qk.tournament(id ?? ""),
    queryFn: () => api.get<TournamentDetailResponse>(`/tournaments/${id}`),
    enabled: Boolean(id),
  });

  const { boardQuery, pickMutation, mode, pickedCount } = useDropBoard(id);

  const board = boardQuery.data;
  const tournament = detailQuery.data?.tournament;
  const modeMeta = tournamentModeMeta(tournament?.mode);

  const ranks = useMemo(() => buildRankMap(detailQuery.data?.registrations), [detailQuery.data?.registrations]);
  const teams = useMemo(() => (board ? orderDropTeams(board.teams, mode, ranks) : []), [board, mode, ranks]);
  const taken = useMemo(() => takenPoiSet(board?.teams ?? []), [board?.teams]);

  // 提交成功后清空草稿：此时 draft 指向的点位已经进了板子，
  // 留着它会让人误以为还没提交，再按一次「确认提交」只会撞 409。
  useEffect(() => {
    if (pickMutation.isSuccess) setDraft("");
  }, [pickMutation.isSuccess, pickMutation.data]);

  if (boardQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-24 w-full" />
        <DropBoardSkeleton />
      </div>
    );
  }

  if (boardQuery.isError || !board) {
    const notFound = boardQuery.error instanceof ApiError && boardQuery.error.status === 404;
    return (
      <>
        <Seo title="跳点板读取失败" canonicalPath="/tournaments" noIndex />
        <DetailErrorState
          eyebrow={notFound ? "DROP / 404" : "DROP / LOAD FAILED"}
          title={notFound ? "赛事不存在" : "跳点板读取失败"}
          description={
            notFound
              ? "链接里的赛事 id 不正确，或者这场赛事已经被删除。"
              : (boardQuery.error as Error | null)?.message || "网络或服务异常，重试一次试试。"
          }
          backTo="/tournaments"
          backLabel="返回赛事列表"
          onRetry={() => void boardQuery.refetch()}
          retrying={boardQuery.isFetching}
          icon={<ShieldAlert className="h-6 w-6" />}
        />
      </>
    );
  }

  const complete = board.phase === "complete";
  const notMyTurn = !board.canPick && board.myTeamId.length > 0 && !complete;
  const spectator = !token;

  return (
    <div className="space-y-5">
      <Seo
        title={`${tournament?.title ? `${tournament.title} · ` : ""}跳点板`}
        description={`${board.mapName} 跳点板：${board.teams.length} 支队伍按顺位选点，当前第 ${board.currentOrder} 顺位。`}
        canonicalPath={`/tournaments/${board.tournamentId}/drop`}
      />

      <header className="relative overflow-hidden border-b border-line/70 pb-5">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
        <div className="relative">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link
              to={`/tournaments/${board.tournamentId}`}
              className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.22em] text-muted transition-colors hover:text-ember"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回赛事
            </Link>
            <span className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted/80">
              drop board · 跳点板
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="mb-1.5 flex flex-wrap items-center gap-2">
                <Badge tone="ember">
                  <MapPin className="h-3 w-3" aria-hidden />
                  {board.mapName}
                </Badge>
                <Badge tone={complete ? "muted" : "ion"}>
                  {complete ? "选点完成" : `第 ${board.currentOrder} / ${board.teams.length} 顺位`}
                </Badge>
                {tournament ? <Badge tone="default">{statusLabel(tournament.status)}</Badge> : null}
                {tournament ? (
                  <>
                    <Badge tone={tournamentKindTone(tournament.kind)}>
                      {tournamentKindLabel(tournament.kind, tournament.kindLabel)}
                    </Badge>
                    <Badge tone={modeMeta.tone} title={modeMeta.rule}>
                      {tournamentModeBadge(tournament.mode, tournament.maxTeams, tournament.teamSize)}
                    </Badge>
                  </>
                ) : null}
                {board.myTeamId ? <Badge tone="success">我的队伍在列表内</Badge> : null}
              </div>
              <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-[0.04em] text-ink sm:text-4xl">
                跳点板
              </h1>
              <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted">
                {tournament?.title ? `${tournament.title} · ` : ""}
                按顺位依次锁定落点，点位不重复；只有当前顺位队伍的队长可以提交，其余人实时只读。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                <Lock className="h-3.5 w-3.5" aria-hidden />
                已锁 {pickedCount} / 共 {board.teams.length} 队
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void boardQuery.refetch()}
                disabled={boardQuery.isFetching}
              >
                <RefreshCw className={boardQuery.isFetching ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                刷新
              </Button>
            </div>
          </div>
        </div>
      </header>

      {/* 模式说明卡：只读，切换入口已经在公平性改造里删掉 */}
      <DropModeCard mode={mode} />

      {/* 状态横幅：轮到你 / 还没轮到你 / 已结束 / 游客 */}
      {board.canPick && !complete ? (
        <div className="flex flex-wrap items-center gap-2 border border-ember/45 bg-ember/[0.09] px-4 py-2.5">
          <Radio className="h-4 w-4 shrink-0 animate-hud-pulse text-ember" aria-hidden />
          <span className="text-[13px] text-ink">
            轮到你们了（第 {board.currentOrder} 顺位）：在地图上点一个点位，再按「确认提交」锁定。
          </span>
        </div>
      ) : notMyTurn ? (
        <div className="flex flex-wrap items-center gap-2 border border-line/80 bg-white/[0.03] px-4 py-2.5">
          <Clock3 className="h-4 w-4 shrink-0 text-ion" aria-hidden />
          <span className="text-[13px] text-muted">
            还没轮到你们：当前是第 {board.currentOrder} 顺位在选，选完自动轮转，页面会自己刷新。
          </span>
        </div>
      ) : complete ? (
        <div className="flex flex-wrap items-center gap-2 border border-line/80 bg-white/[0.03] px-4 py-2.5">
          <ListOrdered className="h-4 w-4 shrink-0 text-success" aria-hidden />
          <span className="text-[13px] text-muted">
            全部 {board.teams.length} 支队伍都已锁定跳点，本场跳点板只读。
          </span>
        </div>
      ) : spectator ? (
        <div className="flex flex-wrap items-center gap-2 border border-line/80 bg-white/[0.03] px-4 py-2.5">
          <Lock className="h-4 w-4 shrink-0 text-muted" aria-hidden />
          <span className="text-[13px] text-muted">
            当前是只读态：登录并成为当前顺位队伍的队长后才能提交点位。
          </span>
          <Link to="/login" className="font-mono text-[12px] uppercase tracking-[0.16em] text-ember hover:underline">
            去登录
          </Link>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:items-start">
        <section className="min-w-0 border border-line/80 bg-panel/50">
          <DropTeamList
            teams={teams}
            currentOrder={board.currentOrder}
            currentTeamId={board.currentTeamId}
            myTeamId={board.myTeamId}
            ranks={ranks}
            showRank={mode !== "random"}
            className="max-h-[520px] lg:max-h-[calc(100vh-14rem)]"
          />
        </section>

        <section className="min-w-0">
          <DropMapStage
            mapId={board.map}
            mapName={board.mapName}
            teams={board.teams}
            taken={taken}
            draft={draft}
            canPick={board.canPick}
            phase={board.phase}
            submitting={pickMutation.isPending}
            onDraft={setDraft}
            onSubmit={() => {
              const poi = draft.trim();
              if (poi) pickMutation.mutate(poi);
            }}
          />
        </section>
      </div>

      {board.teams.length === 0 ? (
        <EmptyState
          icon={<ListOrdered className="h-7 w-7" />}
          title="这场比赛还没有确认队伍"
          description="跳点板只统计 confirmed 队伍，报名确认后刷新即可看到顺位。"
        />
      ) : null}

      <footer className="border-t border-line/60 pt-3 font-mono text-[11px] uppercase leading-relaxed tracking-[0.14em] text-muted">
        点位判重不区分大小写 · POI 一旦提交不可撤销 · 选点模式由主办方在创建赛事时设定，参赛队伍只能查看
      </footer>
    </div>
  );
}
