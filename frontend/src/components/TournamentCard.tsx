import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Coins, Flame, Heart, Timer, Trophy, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/misc";
import { TournamentStatusBadge } from "@/components/hud";
import {
  tournamentKindLabel,
  tournamentKindTone,
  tournamentModeBadge,
  tournamentModeMeta,
  tournamentModeSummary,
} from "@/features/applications/meta";
import { useSecondTick } from "@/features/tournament/useTournamentStream";
import { CaptainQqGroup } from "@/features/tournament/CaptainQqGroup";
import { defaultEPLabel, supportsEP } from "@/features/tournament/rewards";
import { api, qk } from "@/lib/api";
import type { FavoriteTournamentView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";
import { toast } from "sonner";
import { entrySlots } from "@/lib/entry_slots";
import { countdown, formatDateTime, formatLabel, hasStarted } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TournamentView } from "@/lib/types";

export function TournamentCard({ tournament, className }: { tournament: TournamentView; className?: string }) {
  const [coverBroken, setCoverBroken] = useState(false);
  const queryClient = useQueryClient();

  // 卡片自带倒计时，列表页不需要再向子组件传时间。
  useSecondTick();

  // 波 P41：卡片收藏——列表是公开口径（只有 favoriteCount，没有
  // favorited），收藏态从 ["me","favorites"] 缓存水合（react-query
  // 按键去重，整页卡片共享一次请求）。点击乐观翻转 + toast 确认。
  const user = useAuthStore((state) => state.user);
  const favQuery = useQuery({
    queryKey: ["me", "favorites"],
    queryFn: () =>
      api.get<{ items: FavoriteTournamentView[] }>("/me/favorites"),
    enabled: Boolean(user),
    staleTime: 30_000,
    retry: false,
  });
  const favIds = useMemo(
    () => new Set((favQuery.data?.items ?? []).map((r) => r.tournamentId)),
    [favQuery.data],
  );
  const fav = favIds.has(tournament.id);
  const favMutation = useMutation({
    mutationFn: (favorited: boolean) =>
      api.put<void>(`/tournaments/${tournament.id}/favorite`, { favorited }),
    onMutate: async (favorited) => {
      await queryClient.cancelQueries({ queryKey: ["me", "favorites"] });
      const prev = queryClient.getQueryData<{ items: FavoriteTournamentView[] }>([
        "me",
        "favorites",
      ]);
      queryClient.setQueryData<{ items: FavoriteTournamentView[] }>(
        ["me", "favorites"],
        (old: { items: FavoriteTournamentView[] } | undefined) => {
          if (!old) return old;
          const rest = old.items.filter(
            (r: FavoriteTournamentView) => r.tournamentId !== tournament.id,
          );
          if (!favorited) return { items: rest };
          return {
            items: [
              {
                tournamentId: tournament.id,
                slug: "",
                title: tournament.title,
                status: tournament.status,
                kind: tournament.kind,
                coverUrl: tournament.coverUrl ?? "",
                startsAt: tournament.startsAt,
                favoriteCount: (tournament.favoriteCount ?? 0) + 1,
                favoritedAt: new Date().toISOString(),
              },
              ...rest,
            ],
          };
        },
      );
      return { prev };
    },
    onError: (_err, _f, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(["me", "favorites"], ctx.prev);
      }
      toast.error("收藏操作失败，重试一次");
    },
    onSuccess: (_d, favorited) => {
      toast.success(favorited ? "已加入收藏" : "已取消收藏", {
        description: tournament.title,
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["me", "favorites"] });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament.id) });
    },
  });

  /** 悬停/聚焦即预取详情，点进去时首屏数据已经在缓存里。 */
  const prefetchDetail = useCallback(() => {
    void queryClient.prefetchQuery({
      queryKey: qk.tournament(tournament.id),
      queryFn: () => api.get(`/tournaments/${tournament.id}`),
      staleTime: 30_000,
    });
  }, [queryClient, tournament.id]);

  // 波 P24/P25：分母按报名形态 —— teams 用队数、solo/mixed 用人数（混合按总人数池），
  // 公开名额>0 时公开侧分母用公开名额；分子用后端算好的 usedSlots（按形态单位）。
  const slots = entrySlots(tournament);
  const capacity = Math.max(1, slots.publicCap);
  const slotPct = Math.min(100, (slots.used / capacity) * 100);
  const remainingSeats = slots.remaining;
  const full = slots.full;
  const started = hasStarted(tournament.startsAt);
  const phaseText =
    tournament.status === "finished" ? "已结束" : started ? "已开赛" : countdown(tournament.startsAt);
  // 只显示办赛方自己上传的封面；没有或加载失败就不要封面带，不拿素材图兜底。
  const cover = coverBroken ? "" : (tournament.coverUrl ?? "").trim();
  const modeMeta = tournamentModeMeta(tournament.mode);
  const modeSummary = tournamentModeSummary(
    tournament.mode,
    tournament.maxTeams,
    tournament.teamSize,
  );
  const thirdCellLabel = tournament.format === "match_point" ? "赛点门槛" : "击杀上限";
  const thirdCellValue =
    tournament.format === "match_point"
      ? `${tournament.matchPointThreshold} 分`
      : tournament.killsCapPerMatch > 0
        ? `${tournament.killsCapPerMatch} 分`
        : "不限";
  // 波 P29b：名额行右侧、队伍数左边挂平均 ELO——报名均分是聚合情报，
  // 不随名额 reveal 闸藏（闸藏的是占用/剩余/候补这些名额压力数据）。
  const avgEloLabel =
    (tournament.registrationAvgElo ?? 0) > 0 ? (
      <span className="tabular-nums text-flare">ELO {tournament.registrationAvgElo}</span>
    ) : null;

  return (
    <div className={cn("group block h-full", className)}>
      <article className="hud-frame clip-notch-sm relative flex h-full flex-col overflow-hidden border border-line/80 bg-panel/70 transition-all duration-300 group-hover:-translate-y-1 group-hover:border-ember/50 group-hover:shadow-[0_26px_70px_-34px_var(--accent)]">
        <Link to={`/tournaments/${tournament.id}`} aria-label={`进入赛场 · ${tournament.title}`}
          className="absolute inset-0 z-[5] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ember"
          onMouseEnter={prefetchDetail} onFocus={prefetchDetail} />
        {/* 顶部边缘光 */}
        <span className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px bg-gradient-to-r from-transparent via-transparent to-transparent transition-all duration-300 group-hover:via-ember/90" />

        {/* 波 P41 收藏钮：z-20 压过 z-[5] 的拉伸链接；登录才显示。 */}
        {user ? (
          <button
            type="button"
            aria-label={fav ? "取消收藏" : "收藏赛事"}
            title={
              fav
                ? `取消收藏（${tournament.favoriteCount ?? 0} 人收藏）`
                : `收藏赛事（${tournament.favoriteCount ?? 0} 人收藏）`
            }
            disabled={favMutation.isPending}
            onClick={() => favMutation.mutate(!fav)}
            className="absolute right-2.5 top-2.5 z-20 flex items-center gap-1 border border-line/80 bg-void/70 px-1.5 py-1 font-mono text-[11px] tabular-nums text-muted backdrop-blur-sm transition-colors hover:border-ember/50 hover:text-ember disabled:opacity-40"
          >
            <Heart
              className={cn("h-3.5 w-3.5", fav ? "fill-ember text-ember" : undefined)}
            />
            {tournament.favoriteCount ?? 0}
          </button>
        ) : null}

        {/* 封面带：只在办赛方上传了封面时出现；没有封面就整块不渲染，卡片首元素是标题。 */}
        {cover ? (
        <div className="relative h-36 shrink-0 overflow-hidden">
          <img
            src={cover}
            alt=""
            className="h-full w-full object-cover opacity-75 saturate-[0.92] transition-transform duration-700 group-hover:scale-[1.07]"
            loading="lazy"
            decoding="async"
            onError={() => setCoverBroken(true)}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/55 to-transparent" />
          <div className="scanline absolute inset-0" />

          {/* 徽章：状态优先，其次是来源与模式。标题才是卡片主角，所以这里最多三枚；
              赛制徽章让位给下方信息格里的「赛制」单元格，避免封面被四枚徽章挤满。 */}
          <div className="absolute inset-x-2.5 top-2.5 z-10 flex flex-wrap items-center gap-1.5">
            <TournamentStatusBadge status={tournament.status} />
            <Badge tone={tournamentKindTone(tournament.kind)}>
              {tournamentKindLabel(tournament.kind, tournament.kindLabel)}
            </Badge>
            <Badge tone={modeMeta.tone} title={modeMeta.rule}>
              {tournamentModeBadge(tournament.mode, tournament.maxTeams, tournament.teamSize)}
            </Badge>
          </div>

          <div className="absolute inset-x-2.5 bottom-2 z-10 flex items-end justify-between gap-2">
            <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
              {formatDateTime(tournament.startsAt)}
            </span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-muted transition-all duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-ember" />
          </div>
        </div>
        ) : null}

        <div className="flex flex-1 flex-col gap-2.5 p-3.5">
          <div>
            <h3 className="line-clamp-1 font-display text-lg font-bold leading-tight text-ink transition-colors group-hover:text-ember">
              {tournament.title}
            </h3>
            <p className="mt-1 line-clamp-2 min-h-[2.1rem] text-[13px] leading-relaxed text-muted">
              {tournament.description ||
                `${formatLabel(tournament.format)} · ${modeSummary} · ${tournament.totalMatches} 局赛程`}
            </p>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2 font-mono text-[12px] uppercase tracking-[0.14em]">
              <span className="inline-flex items-center gap-1.5 text-muted">
                <Users className="h-3 w-3 text-ember" />
                名额
              </span>
              {slots.revealed ? (
                <span className="inline-flex items-center gap-1.5 tabular-nums text-ink">
                  {avgEloLabel}
                  {avgEloLabel ? <span className="text-line">·</span> : null}
                  <span>
                    {slots.used}
                    <span className="text-muted"> / {slots.total} {slots.unit}</span>
                  </span>
                </span>
              ) : (
                // 波 P26：未到公开时机——只露总名额，分子/剩余/候补开赛前 N 小时才亮。
                // 波 P29b：平均 ELO 不受闸管，队伍数左边照露。
                <span className="inline-flex items-center gap-1.5 tabular-nums text-ink">
                  {avgEloLabel}
                  {avgEloLabel ? <span className="text-line">·</span> : null}
                  <span>
                    共 {slots.total} <span className="text-muted">{slots.unit}</span>
                  </span>
                </span>
              )}
            </div>
            {slots.revealed ? (
              <>
                <Progress value={slotPct} className="h-1" />
                <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[12px] tracking-[0.1em]">
                  <span className={full ? "text-flare" : "text-muted"}>
                    {full
                      ? "名额已满 · 进候补队列"
                      : `剩余 ${remainingSeats} ${slots.isTeams ? "队" : "人"}`}
                  </span>
                  <span className={tournament.waitlistCount > 0 ? "text-flare" : "text-muted/70"}>
                    候补 {tournament.waitlistCount}
                  </span>
                </div>
              </>
            ) : (
              <div className="mt-1 font-mono text-[12px] tracking-[0.1em] text-muted/70">
                报名开启 · 名额数据开赛前公开
              </div>
            )}
          </div>

          <dl className="grid grid-cols-3 gap-px border border-line/60 bg-line/40">
            <div className="bg-void/75 px-1 py-1.5 text-center">
              <dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">局数</dt>
              <dd className="mt-0.5 font-display text-sm font-bold leading-none tabular-nums text-ink">
                {tournament.roundsPlayed}
                <span className="text-[12px] font-medium text-muted">/{tournament.totalMatches}</span>
              </dd>
            </div>
            <div className="bg-void/75 px-1 py-1.5 text-center">
              <dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">赛制</dt>
              <dd className="mt-0.5 font-display text-sm font-bold leading-none text-ink">
                {tournament.format === "match_point" ? "赛点" : "积分"}
              </dd>
            </div>
            <div className="bg-void/75 px-1 py-1.5 text-center">
              <dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">{thirdCellLabel}</dt>
              <dd className="mt-0.5 font-display text-sm font-bold leading-none tabular-nums text-ink">
                {thirdCellValue}
              </dd>
            </div>
          </dl>

          {tournament.rewardType === "evo_points" && tournament.status !== "cancelled" && (
            <div className="flex items-center gap-1.5 text-xs font-semibold tabular-nums text-flare">
              <Coins className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{supportsEP(tournament.mode) ? defaultEPLabel(tournament.format) : "EP 奖励待核实"}</span>
            </div>
          )}
          <CaptainQqGroup tournamentId={tournament.id} />
          {tournament.champion ? (
            <div className="flex items-center gap-1.5 border border-ember/30 bg-ember/[0.07] px-2 py-1.5">
              <Trophy className="h-3 w-3 shrink-0 text-ember" />
              <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-ember/80">CHAMPION</span>
              <span className="truncate font-display text-xs font-semibold tracking-wide text-ink">
                {tournament.champion.name}
              </span>
            </div>
          ) : null}

          <div className="mt-auto flex items-center justify-between gap-2 border-t border-line/60 pt-2.5">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.14em]">
              {started ? (
                <>
                  <Flame className="h-3 w-3 text-ember" />
                  <span className="text-ember/90">{phaseText}</span>
                </>
              ) : (
                <>
                  <Timer className="h-3 w-3 text-flare" />
                  <span className="tabular-nums text-ink">{phaseText}</span>
                </>
              )}
            </span>
            <span className="shrink-0 font-display text-[12px] uppercase tracking-[0.2em] text-muted transition-colors group-hover:text-ember">
              进入赛场 →
            </span>
          </div>
        </div>
      </article>
    </div>
  );
}

export default TournamentCard;
