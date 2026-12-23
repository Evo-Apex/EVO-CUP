import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { mapImage } from "@/lib/maps";
import type { LandingTeamView, LandingView } from "@/lib/types";
import { cn } from "@/lib/utils";

import { countdownText, landingModeLabel } from "./meta";
import { spotRegions } from "./regions";

const landingKey = (id: string) => ["landing", id] as const;

/** 多久重新取一次：正在选时 2 秒，等开始时 10 秒，其余不用一直取。 */
function refreshEvery(view?: LandingView): number | false {
  if (!view) return false;
  if (view.phase === "picking") return 2_000;
  if (view.phase === "scheduled") return 10_000;
  return view.phase === "open" ? 60_000 : false;
}

/**
 * 赛事页的「落点」（2026-12-16 维护者定的，代替原来单独的跳点板页面）。
 * 随机跳点公布结果；选点就在这里轮流选，规则照 ALGS：超时跳过，回来能补选，最后没来的随机分。
 */
export function LandingBoard({ tournamentId }: { tournamentId: string }) {
  const queryClient = useQueryClient();
  const { hash } = useLocation();
  const box = useRef<HTMLElement>(null);
  const query = useQuery({
    queryKey: landingKey(tournamentId),
    queryFn: () => api.get<LandingView>(`/tournaments/${tournamentId}/landing`),
    refetchInterval: (state) => refreshEvery(state.state.data),
    refetchIntervalInBackground: true,
  });
  const view = query.data;
  // 倒计时按服务器时间走：各人电脑的时间不一定准
  const offset = useMemo(() => (view ? Date.parse(view.now) - Date.now() : 0), [view]);
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (view?.phase !== "picking" && view?.phase !== "scheduled") return undefined;
    const timer = window.setInterval(() => setTick(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [view?.phase]);

  const [mapId, setMapId] = useState("");
  const [spot, setSpot] = useState("");
  const [resetting, setResetting] = useState(false);
  const current = view?.teams.find((team) => team.teamId === view.current);
  const picking = view?.phase === "picking";

  // 默认看第一张图；轮到能选的人时，跳到那支队还没选的图
  const firstMap = view?.maps[0]?.id ?? "";
  const openMap = picking && view?.canPick && current ? view.maps.find((map) => !current.picks[map.id])?.id : undefined;
  const turn = `${view?.current ?? ""}:${view?.turnEnds ?? ""}`;
  useEffect(() => {
    setSpot("");
    if (openMap) setMapId(openMap);
    // 只在换了一支队时跳，不打断正在看别的图的人
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn]);

  // 通知里的链接是 #landing，内容取回来以后才有高度，所以等有数据再滚过去
  const ready = Boolean(view);
  useEffect(() => {
    if (ready && hash === "#landing") box.current?.scrollIntoView({ block: "start" });
  }, [ready, hash]);

  const save = (data: LandingView) => queryClient.setQueryData(landingKey(tournamentId), data);
  const onError = (error: Error) => {
    toast.error(error.message);
    void query.refetch();
  };
  const pick = useMutation({
    mutationFn: () => api.post<LandingView>(`/tournaments/${tournamentId}/landing/pick`, { map: active?.id, spot }),
    onSuccess: save,
    onError,
  });
  const comeBack = useMutation({
    mutationFn: () => api.post<LandingView>(`/tournaments/${tournamentId}/landing/return`),
    onSuccess: save,
    onError,
  });
  const reset = useMutation({
    mutationFn: () => api.post<LandingView>(`/tournaments/${tournamentId}/landing/reset`),
    onSuccess: (data) => {
      save(data);
      setResetting(false);
      toast.success("已经重新抽签");
    },
    onError,
  });

  if (!view || view.mode === "ship") return null;
  const active = view.maps.find((map) => map.id === (mapId || firstMap)) ?? view.maps[0];
  if (!active) return null; // 波 P32：还没配落点图的赛事（随机跳点常见）不出空板。
  const now = tick + offset;
  const left = view.turnEnds ? Date.parse(view.turnEnds) - now : 0;
  const mine = view.teams.find((team) => team.teamId === view.myTeamId);
  const bySpot = new Map(view.teams.filter((team) => team.picks[active.id]).map((team) => [team.picks[active.id], team]));
  const alreadyPicked = Boolean(current?.picks[active.id]);
  const canChoose = picking && view.canPick && !alreadyPicked;
  const spotName = active.spots.find((item) => item.id === spot)?.name;
  const isMine = view.current !== "" && view.current === view.myTeamId;

  return (
    <section ref={box} id="landing" className="scroll-mt-24">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-[0.04em] text-ink">{landingModeLabel(view.mode)}</h2>
          <p className="mt-1 text-[13px] text-muted">{phaseText(view, now)}</p>
        </div>
        {view.canManage && view.mode !== "random" && view.teams.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => setResetting(true)}>
            <RotateCcw className="h-3.5 w-3.5" />
            重新抽签
          </Button>
        ) : null}
      </div>

      {view.mode === "random" ? (
        <div className="mb-3 border border-line bg-panel px-4 py-3 text-[13px] leading-relaxed text-muted">
          随机跳点：每场的落点由游戏内随机，网站不抽签、不分点——各队从运输船跳下后落点自然随机。
        </div>
      ) : null}

      {view.canReturn ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border border-warning/50 bg-warning/10 px-4 py-3">
          <span className="text-[14px] text-ink">你们队轮到没选，已经顺延。点“我回来了”，等现在这支队选完就能补选；轮空满三次轮到就系统代选。</span>
          <Button onClick={() => comeBack.mutate()} disabled={comeBack.isPending}>
            我回来了
          </Button>
        </div>
      ) : null}

      {picking && current ? (
        <div
          className={cn(
            "mb-3 flex flex-wrap items-center gap-x-4 gap-y-3 border px-4 py-3",
            isMine ? "border-ember bg-[color-mix(in_oklab,var(--accent)_18%,var(--panel))]" : "border-line/70 bg-panel",
            // 能选的时候固定在顶部：从下面的名单选完，不用再滚回来按确认
            canChoose && "sticky top-16 z-20",
          )}
          aria-live="polite"
        >
          <TeamLogo src={current.logoUrl} name={current.name} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-lg font-bold text-ink">
              {isMine ? "轮到你们队了" : `${current.name} 正在选`}
              {view.makeup ? <span className="ml-2 text-[13px] font-normal text-muted">补选</span> : null}
              {view.canManage && !isMine && canChoose
                ? <span className="ml-2 text-[13px] font-normal text-ember">主办代选</span>
                : null}
            </div>
            <div className="text-[12px] text-muted">
              {canChoose
                ? (isMine
                  ? "点地图上的区域，再按确认"
                  : `点地图上的区域，再按确认——这一票记在「${current.name}」名下`)
                : view.canPick
                  ? "这张图已经选过了，请换一张图"
                  : nextText(view)}
            </div>
          </div>
          <div
            className={cn(
              "font-display text-4xl font-bold leading-none tabular-nums",
              left <= 10_000 ? "text-red-400 [[data-mode=light]_&]:text-red-700" : "text-ink",
            )}
            aria-label="剩余时间"
          >
            {countdownText(left)}
          </div>
          {canChoose ? (
            <Button disabled={!spot || pick.isPending} onClick={() => pick.mutate()}>
              {pick.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {spotName ? `${isMine ? "确认选" : `替 ${current.name} 选`}「${spotName}」` : "先点一个落点"}
            </Button>
          ) : null}
        </div>
      ) : null}

      {view.maps.length > 1 ? (
        <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="地图">
          {view.maps.map((map, index) => (
            <button
              key={map.id}
              type="button"
              role="tab"
              aria-selected={map.id === active.id}
              onClick={() => {
                setMapId(map.id);
                setSpot("");
              }}
              className={cn(
                "flex min-h-11 items-center gap-2 border px-3 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
                map.id === active.id ? "border-ember bg-ember/10 text-ink" : "border-line/70 text-muted hover:text-ink",
              )}
            >
              <span className="font-bold tabular-nums">{index + 1}</span>
              <span className="font-semibold">{map.name}</span>
              {mine?.picks[map.id] ? (
                <span className="text-[12px] text-ember">
                  我们：{map.spots.find((item) => item.id === mine.picks[map.id])?.name}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0">
          <MapStage
            map={active}
            owners={bySpot}
            myTeamId={view.myTeamId}
            canChoose={canChoose}
            spot={spot}
            onSpot={setSpot}
            pending={pick.isPending}
            onConfirm={() => pick.mutate()}
          />
        </div>

        <div className="min-w-0 space-y-3">
          {canChoose || view.teams.length === 0 ? (
            <Card className="p-0">
              <h3 className="border-b border-line/60 px-3 py-2 text-[13px] font-semibold text-ink">
                {canChoose ? `${active.name}还能选的` : `${active.name}的落点`}
              </h3>
              {canChoose ? (
                <ul className="grid max-h-[26rem] grid-cols-2 gap-1 overflow-y-auto p-2">
                  {active.spots
                    .filter((item) => !bySpot.has(item.id))
                    .map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          aria-pressed={spot === item.id}
                          onClick={() => setSpot(item.id)}
                          className={cn(
                            "min-h-10 w-full border px-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
                            spot === item.id
                              ? "border-ember bg-ember/15 text-ink"
                              : "border-line/60 text-ink hover:border-ember/60",
                          )}
                        >
                          {item.name}
                        </button>
                      </li>
                    ))}
                </ul>
              ) : (
                <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 p-3 text-[13px] text-muted">
                  {active.spots.map((item) => (
                    <li key={item.id}>{item.name}</li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}
          {view.teams.length > 0 ? (
            <Card className="p-0">
              <h3 className="border-b border-line/60 px-3 py-2 text-[13px] font-semibold text-ink">
                {active.name} · 各队落点
              </h3>
              <TeamList view={view} mapId={active.id} className={canChoose ? "max-h-72" : "max-h-[40rem]"} />
            </Card>
          ) : null}
        </div>
      </div>

      <Dialog
        open={resetting}
        onOpenChange={setResetting}
        title="重新抽签"
        description="现在的落点会全部清空，选点的话从头开始选。"
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setResetting(false)}>
              取消
            </Button>
            <Button type="button" variant="danger" disabled={reset.isPending} onClick={() => reset.mutate()}>
              清空并重新抽签
            </Button>
          </>
        }
      >
        <span />
      </Dialog>
    </section>
  );
}

/**
 * 地图：每个落点周围一块区域，点区域就选中，旁边出确认按钮。
 *
 * 底图在亮色、深色模式下都是深色的，所以这里的颜色直接写死，不用会跟着主题变的
 * text-white / border-white（这个站的 white 在亮色模式下是深色）。键盘操作走右边的名单。
 */
function MapStage({
  map,
  owners,
  myTeamId,
  canChoose,
  spot,
  onSpot,
  pending,
  onConfirm,
}: {
  map: LandingView["maps"][number];
  owners: Map<string, LandingTeamView>;
  myTeamId: string;
  canChoose: boolean;
  spot: string;
  onSpot: (id: string) => void;
  pending: boolean;
  onConfirm: () => void;
}) {
  const regions = useMemo(() => spotRegions(map.spots), [map]);
  const chosen = canChoose ? map.spots.find((item) => item.id === spot) : undefined;

  return (
    <div className="relative aspect-square w-full overflow-hidden border border-line/70 bg-[#0b1018]">
      <img src={mapImage(map.id)} alt={`${map.name}地图`} className="absolute inset-0 h-full w-full object-cover" />

      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden>
        {map.spots.map((item) => {
          const owner = owners.get(item.id);
          const free = canChoose && !owner;
          return (
            <polygon
              key={item.id}
              points={regions.get(item.id)}
              vectorEffect="non-scaling-stroke"
              onClick={free ? () => onSpot(item.id) : undefined}
              className={cn(
                "transition-[fill,stroke] duration-150 [stroke-width:1.5]",
                owner
                  ? owner.teamId === myTeamId
                    ? "fill-[#2f7bff]/40 stroke-[#8fb9ff]"
                    : "fill-[#05080d]/55 stroke-transparent"
                  : item.id === chosen?.id
                    ? "cursor-pointer fill-[#2f7bff]/55 stroke-[#ffffff]"
                    : free
                      ? "cursor-pointer fill-[#ffffff]/[0.07] stroke-[#ffffff]/45 hover:fill-[#2f7bff]/35 hover:stroke-[#ffffff]"
                      : "fill-transparent stroke-transparent",
              )}
            >
              <title>{owner ? `${item.name} · ${owner.name}` : item.name}</title>
            </polygon>
          );
        })}
      </svg>

      {map.spots.map((item) => {
        const owner = owners.get(item.id);
        const on = item.id === chosen?.id;
        const my = owner !== undefined && owner.teamId === myTeamId;
        return (
          <div
            key={item.id}
            style={{ left: `${item.x}%`, top: `${item.y}%` }}
            className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
          >
            {owner ? (
              <TeamLogo
                src={owner.logoUrl}
                name={owner.name}
                size="xs"
                className={cn("border-[#ffffff]/60", my && "h-8 w-8 border-2 border-[#8fb9ff]")}
              />
            ) : (
              <span
                className={cn(
                  "h-2.5 w-2.5 border-2 border-[#ffffff] bg-[#0b1018] sm:hidden",
                  on && "bg-[#2f7bff]",
                )}
              />
            )}
            <span
              className={cn(
                "whitespace-nowrap px-1.5 py-0.5 text-[13px] font-bold leading-tight text-[#ffffff] xl:text-sm",
                on || my ? "bg-[#1d5fe0]" : owner ? "hidden bg-[#05080d]/80 text-[#b9c4d3] sm:block" : "hidden bg-[#05080d]/80 sm:block",
              )}
            >
              {item.name}
            </span>
          </div>
        );
      })}

      {chosen ? (
        <div
          // 靠边的点往里收，靠下的点放到上面，不让按钮出界
          style={{ left: `${Math.min(80, Math.max(20, chosen.x))}%`, top: `${chosen.y}%` }}
          className={cn("absolute z-10 -translate-x-1/2", chosen.y > 82 ? "-translate-y-[calc(100%+1.5rem)]" : "translate-y-6")}
        >
          <Button className="shadow-[0_4px_16px_rgba(0,0,0,0.6)]" disabled={pending} onClick={onConfirm}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            确认选这里
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** 各队在这张图上的落点，按选点顺序；轮到的、离开的、网站分的都标出来。 */
function TeamList({ view, mapId, className }: { view: LandingView; mapId: string; className?: string }) {
  const spots = new Map(view.maps.find((map) => map.id === mapId)?.spots.map((item) => [item.id, item.name]));
  return (
    <ol className={cn("divide-y divide-line/50 overflow-y-auto", className)}>
      {view.teams.map((team: LandingTeamView, index) => {
        const name = spots.get(team.picks[mapId] ?? "");
        return (
          <li
            key={team.teamId}
            className={cn(
              "flex items-center gap-2 px-3 py-2 text-[13px]",
              team.teamId === view.current && "bg-white/[0.06]",
              team.teamId === view.myTeamId && "bg-ember/10",
            )}
          >
            <span className="w-5 shrink-0 tabular-nums text-muted">{index + 1}</span>
            <TeamLogo src={team.logoUrl} name={team.name} size="xs" />
            <span className="min-w-0 flex-1 truncate text-ink" title={team.name}>
              {team.name}
              {team.miss ? (
                <span
                  className="ml-1.5 text-[12px] font-normal text-warning"
                  title={`轮到没选 ${team.miss} 次，满 3 次轮到就系统代选`}
                >
                  轮空 {team.miss}/3
                </span>
              ) : null}
            </span>
            {name ? (
              <span className="shrink-0 font-semibold text-ink">
                {name}
                {view.mode === "draft" && team.random.includes(mapId) ? (
                  <span className="ml-1 text-[12px] font-normal text-muted">随机分的</span>
                ) : null}
              </span>
            ) : team.teamId === view.current ? (
              <Badge tone="ember">正在选</Badge>
            ) : team.away ? (
              <Badge tone="warning">离开</Badge>
            ) : (
              <span className="shrink-0 text-muted">—</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function phaseText(view: LandingView, now: number): string {
  const draft = view.mode === "draft";
  if (view.mode === "random") {
    return view.phase === "open"
      ? `${formatDateTime(view.drawAt)} 报名截止，落点由游戏内随机`
      : "落点由游戏内随机，网站不分点";
  }
  if (view.phase === "open") {
    return draft
      ? `${formatDateTime(view.drawAt)} 报名截止后抽顺序，${formatDateTime(view.startAt)} 开始选`
      : `${formatDateTime(view.drawAt)} 报名截止后抽签，结果公布在这里`;
  }
  if (view.phase === "scheduled") {
    return `顺序已经抽好，${formatDateTime(view.startAt)} 开始选，还有 ${countdownText(Date.parse(view.startAt) - now)}`;
  }
  if (view.phase === "picking") {
    const total = view.teams.length * view.maps.length;
    const done = view.teams.reduce((sum, team) => sum + Object.keys(team.picks).length, 0);
    return `每队 ${view.seconds} 秒，已经选了 ${done} / ${total}`;
  }
  return draft ? "已经选完" : "已经抽好，比赛时按这个跳";
}

/** 我的队还要等几支，没参赛的人看下一支是谁。 */
function nextText(view: LandingView): string {
  const wait = view.upcoming.indexOf(view.myTeamId);
  if (view.myTeamId && wait >= 0) return wait === 0 ? "下一个就是你们队" : `你们队前面还有 ${wait} 支`;
  const next = view.teams.find((team) => team.teamId === view.upcoming[0]);
  return next ? `下一个：${next.name}` : "这是最后一支";
}
