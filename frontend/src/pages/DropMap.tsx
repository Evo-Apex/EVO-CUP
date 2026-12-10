import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertTriangle, ChevronLeft, Crosshair, Map as MapIcon, ShieldCheck, Users } from "lucide-react";

import { Seo } from "@/components/Seo";
import { EmptyState, PageHeader, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { DropMapCanvas } from "@/features/drop/DropMapCanvas";
import { DropOrderList } from "@/features/drop/DropOrderList";
import { DropToolbar } from "@/features/drop/DropToolbar";
import { PickConfirmDialog } from "@/features/drop/PickConfirmDialog";
import {
  buildOccupancy,
  describeBoardError,
  describeReadOnly,
  findPoi,
  phaseLabel,
  resolveMap,
} from "@/features/drop/model";
import { useDropBoard } from "@/features/drop/useDropBoard";
import type { MapPoi } from "@/lib/maps";
import type { DropTeam } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

function MetaCell({
  label,
  value,
  hint,
  accent,
  icon,
}: {
  label: string;
  value: string;
  hint?: string;
  accent?: "ember" | "ion";
  icon?: ReactNode;
}) {
  return (
    <div className="border border-line/70 bg-panel/60 px-3 py-2">
      <div className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
        {icon}
        {label}
      </div>
      <div
        className={cn(
          "mt-1 truncate font-display text-sm font-semibold tracking-wide",
          accent === "ember" ? "text-ember" : accent === "ion" ? "text-ion" : "text-ink",
        )}
      >
        {value}
      </div>
      {hint ? (
        <div className="mt-0.5 truncate font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
          {hint}
        </div>
      ) : null}
    </div>
  );
}

export default function DropMap() {
  const { id } = useParams<{ id: string }>();
  const tournamentId = id ?? "";
  const token = useAuthStore((state) => state.token);

  const { boardQuery, tournamentQuery, pickMutation, refresh, isRefreshing } =
    useDropBoard(tournamentId);
  const [pendingPoi, setPendingPoi] = useState<MapPoi | null>(null);

  /* ---------- 赛事标识缺失 ---------- */
  if (!tournamentId) {
    return (
      <div className="space-y-4">
        <Seo title="跳点作战板" />
        <EmptyState
          icon={<AlertTriangle className="h-8 w-8" />}
          title="赛事地址无效"
          description="链接缺少赛事标识，请从赛事详情页进入跳点作战板。"
          action={
            <Link to="/tournaments">
              <Button variant="secondary">返回赛事列表</Button>
            </Link>
          }
        />
      </div>
    );
  }

  /* ---------- 加载中 ---------- */
  if (boardQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Seo title="跳点作战板" />
        <Skeleton className="h-16 w-full" />
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-8">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="aspect-video w-full" />
          </div>
          <Skeleton className="h-80 w-full lg:col-span-4" />
        </div>
      </div>
    );
  }

  /* ---------- 错误 ---------- */
  if (boardQuery.isError || !boardQuery.data) {
    const copy = describeBoardError(boardQuery.error);
    return (
      <div className="space-y-4">
        <Seo title="跳点作战板" noIndex />
        <EmptyState
          icon={<AlertTriangle className="h-8 w-8" />}
          title={copy.title}
          description={copy.description}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button onClick={refresh} disabled={isRefreshing}>
                重新加载
              </Button>
              <Link to={`/tournaments/${tournamentId}`}>
                <Button variant="secondary">返回赛事详情</Button>
              </Link>
            </div>
          }
        />
      </div>
    );
  }

  const board = boardQuery.data;
  const tournament = tournamentQuery.data?.tournament ?? null;
  const { map, known } = resolveMap(board.map);

  const teams: DropTeam[] = board.teams ?? [];
  const myTeamId = board.myTeamId ?? tournament?.myRegistration?.team?.id ?? null;
  const myTeam = teams.find((team) => team.teamId === myTeamId) ?? null;
  const currentTeam = teams.find((team) => team.teamId === board.currentTeamId) ?? null;

  const occupancy = buildOccupancy(map, teams);
  const totalPois = map.pois.length;
  const remaining = Math.max(0, totalPois - occupancy.size);
  const pickedTeams = teams.filter((team) => Boolean(team.poi)).length;

  const canPickNow =
    Boolean(token) &&
    Boolean(myTeamId) &&
    board.phase !== "complete" &&
    Boolean(board.canPick) &&
    (!board.currentTeamId || board.currentTeamId === myTeamId);

  const readOnlyReason = describeReadOnly({
    board,
    myTeamId,
    loggedIn: Boolean(token),
    canPickNow,
  });

  const myPoi = myTeam ? findPoi(map, myTeam.poi) : null;
  const selectedPoiId = pendingPoi?.id ?? myPoi?.id ?? null;
  const mapName = board.mapName || map.name;
  const tournamentTitle = tournament?.title ?? "赛事";
  const currentTeamLabel = currentTeam ? `${currentTeam.name}（${currentTeam.tag}）` : null;

  return (
    <div className="space-y-4">
      <Seo
        title={`${tournamentTitle} · 跳点作战板`}
        description={`${tournamentTitle} 的跳点作战板：${mapName} 地图点位、20 队选点顺位与实时占点情况。`}
        canonicalPath={`/tournaments/${tournament?.slug || tournamentId}/drop`}
        type="article"
        noIndex
      />

      <PageHeader
        eyebrow="DROP BOARD"
        title="跳点作战板"
        description={`${tournamentTitle} · ${mapName} · ${phaseLabel(board.phase)}`}
        actions={
          <>
            <Badge tone={canPickNow ? "ember" : "muted"}>
              {canPickNow ? "轮到本队 · 可选点" : `当前顺位 #${board.currentOrder || "—"}`}
            </Badge>
            <Link to={`/tournaments/${tournament?.slug || tournamentId}`}>
              <Button variant="secondary" size="sm">
                <ChevronLeft className="h-4 w-4" />
                赛事详情
              </Button>
            </Link>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MetaCell
          label="赛事"
          value={tournamentTitle}
          hint={tournament ? phaseLabel(board.phase) : "赛事信息加载中"}
          icon={<ShieldCheck className="h-3 w-3" />}
        />
        <MetaCell
          label="地图"
          value={mapName}
          hint={known ? "裁判锁定" : "未收录地图，仅显示点位"}
          icon={<MapIcon className="h-3 w-3" />}
          accent="ion"
        />
        <MetaCell
          label="当前顺位"
          value={board.currentOrder ? `#${board.currentOrder} / ${teams.length || 20}` : "未开始"}
          hint={currentTeamLabel ?? "等待顺位"}
          icon={<Crosshair className="h-3 w-3" />}
          accent="ember"
        />
        <MetaCell
          label="我的队伍"
          value={myTeam ? myTeam.name : myTeamId ? "队伍信息缺失" : "观战视角"}
          hint={myTeam ? `${myTeam.tag} · ${myPoi ? myPoi.name : "未选点"}` : "未参赛或未登录"}
          icon={<Users className="h-3 w-3" />}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <div className="min-w-0 space-y-3 lg:col-span-8">
          <DropToolbar
            mapId={board.map}
            mapKnown={known}
            phase={board.phase}
            currentOrder={board.currentOrder}
            currentTeamLabel={currentTeamLabel}
            remaining={remaining}
            total={totalPois}
            pickedTeams={pickedTeams}
            teamCount={teams.length}
            canPickNow={canPickNow}
            refreshing={isRefreshing}
            onRefresh={refresh}
          />

          {known ? (
            <DropMapCanvas
              map={map}
              mapLabel={mapName}
              teams={teams}
              selectedPoiId={selectedPoiId}
              interactive={canPickNow}
              onSelect={(poi) => {
                if (!canPickNow) return;
                setPendingPoi(poi);
              }}
            />
          ) : (
            <div className="hud-frame flex aspect-video w-full flex-col items-center justify-center gap-2 border border-line/80 bg-panel-2 px-5 text-center">
              <MapIcon className="h-7 w-7 text-muted/70" />
              <p className="font-display text-xl font-bold tracking-wide text-ink">{mapName}</p>
              <p className="max-w-sm text-xs leading-relaxed text-muted">
                本场地图暂未收录本地点位数据，无法绘制跳点圆点；顺位与已选点位仍在右侧列表实时更新。
              </p>
              <Badge tone="flare">地图待补</Badge>
            </div>
          )}

          {canPickNow ? (
            <p className="flex items-start gap-2 border border-ember/40 bg-ember/[0.07] px-3 py-2 text-xs leading-relaxed text-ember">
              <Crosshair className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              轮到本队选点：点击地图上的可选点位，二次确认后提交。提交即锁定，队员端无法撤回。
            </p>
          ) : readOnlyReason ? (
            <p className="border border-line/80 bg-panel/60 px-3 py-2 text-xs leading-relaxed text-muted">
              {readOnlyReason}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            <span>
              剩余可选点 {remaining} / {totalPois} · 已选队伍 {pickedTeams} / {teams.length || 20}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ion" />
              顺位名单自动刷新（20s）
            </span>
          </div>
        </div>

        <aside className="min-w-0 lg:col-span-4">
          <DropOrderList
            teams={teams}
            map={map}
            currentTeamId={board.currentTeamId ?? null}
            myTeamId={myTeamId}
            currentOrder={board.currentOrder}
            className="lg:sticky lg:top-20"
          />

          <div className="mt-3 flex items-center gap-2 border border-line/70 bg-panel/50 px-3 py-2">
            <TeamLogo src={myTeam?.logoUrl} name={myTeam?.name ?? "未参赛"} size="xs" />
            <div className="min-w-0">
              <div className="truncate font-display text-[11px] tracking-wide text-ink">
                {myTeam ? myTeam.name : "观战视角"}
              </div>
              <div className="truncate font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
                {myTeam
                  ? `本队跳点 · ${myPoi ? myPoi.name : "待选"}`
                  : "队长在本队顺位时可提交跳点"}
              </div>
            </div>
          </div>
        </aside>
      </div>

      <PickConfirmDialog
        poi={pendingPoi}
        map={map}
        team={myTeam ?? null}
        open={Boolean(pendingPoi)}
        onOpenChange={(open) => {
          if (!open) setPendingPoi(null);
        }}
        pending={pickMutation.isPending}
        onConfirm={() => {
          if (!pendingPoi) return;
          pickMutation.mutate(pendingPoi.id, {
            onSuccess: () => setPendingPoi(null),
          });
        }}
      />
    </div>
  );
}
