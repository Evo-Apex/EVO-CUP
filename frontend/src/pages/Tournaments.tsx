import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CalendarDays,
  ChevronDown,
  FilePlus2,
  Filter,
  Radio,
  RefreshCw,
  Search,
  ShieldHalf,
  Timer,
  Trophy,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { TournamentCard } from "@/components/TournamentCard";
import { EmptyState, SectionTitle } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { TiltCard } from "@/components/fx/TiltCard";
import { ApplicationFormDialog } from "@/features/applications/ApplicationFormDialog";
import { TOURNAMENT_KINDS } from "@/features/applications/meta";
import { CalendarStrip } from "@/features/calendar/CalendarStrip";
import type { NewsListResponse } from "@/features/news/NewsCard";
import { api, qk } from "@/lib/api";
import { TOURNAMENT_STATUS_LABELS, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import type { TournamentKind, TournamentView } from "@/lib/types";

const FILTERS = [
  { key: "", label: "全部" },
  { key: "registering", label: "报名中" },
  { key: "checkin", label: "报名已截止" },
  { key: "ongoing", label: "进行中" },
  { key: "finished", label: "已结束" },
];

/** 来源切换：标签取统一字典，避免这里和卡片徽章各写一套中文。 */
const KIND_FILTERS: { key: TournamentKind | ""; label: string }[] = [
  { key: "", label: "全部来源" },
  ...TOURNAMENT_KINDS.map((item) => ({ key: item.value, label: item.label })),
];

/** `?kind=` 只认官方 / 社区，其它值（包括空）都当「全部」。 */
function readKindParam(raw: string | null): TournamentKind | "" {
  return raw === "official" || raw === "community" ? raw : "";
}

const BRIEF_ITEMS = [
  { icon: Trophy, label: "模式名额", value: "20 / 4 / 2 队" },
  { icon: Timer, label: "报名截止", value: "开赛前 3 小时" },
  { icon: ShieldHalf, label: "自动递补", value: "有队退赛候补顶上" },
  { icon: Radio, label: "积分同步", value: "SSE 免刷新跳分" },
];

const PLACEMENT_POINTS = [12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];

export default function Tournaments() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState(() => searchParams.get("status") ?? "");
  const [kind, setKind] = useState<TournamentKind | "">(() => readKindParam(searchParams.get("kind")));
  const [keyword, setKeyword] = useState("");
  // 波 P28：已结束赛事默认收起，点「已结束 N」条才展开（挂在主列表末尾）。
  // 显式点筛选条的「已结束」时不隐藏——那个筛选本身就是「只看已结束」。
  const [showFinished, setShowFinished] = useState(
    () => window.localStorage.getItem("anx.showFinished") === "1",
  );
  const toggleFinished = () => {
    setShowFinished((value) => {
      const next = !value;
      window.localStorage.setItem("anx.showFinished", next ? "1" : "0");
      return next;
    });
  };
  const token = useAuthStore((state) => state.token);
  const navigate = useNavigate();
  // 波 P9：申请办赛只对队长及以上露——tournaments.create（staff 线）或
  // 身份带出的 captain 键；普通玩家与未登录都看不见按钮。
  const permsQuery = useQuery({
    queryKey: qk.admin("page-perms"),
    queryFn: () => api.get<{ permissions: string[] }>("/me/permissions"),
    enabled: Boolean(token),
  });
  const canApply = (permsQuery.data?.permissions ?? []).some(
    (key) => key === "tournaments.create" || key === "captain.tournaments.create",
  );
  const [applyOpen, setApplyOpen] = useState(false);

  useEffect(() => {
    setStatus(searchParams.get("status") ?? "");
    setKind(readKindParam(searchParams.get("kind")));
  }, [searchParams]);

  const changeStatus = (key: string) => {
    setStatus(key);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key) next.set("status", key);
      else next.delete("status");
      return next;
    }, { replace: true });
  };

  // 来源筛选写进 URL：分享出去的 /tournaments?kind=official 打开就是官方赛事，
  // 同时把 kind 传给列表接口（后端按 kind 过滤，前端不再自己筛一遍分页数据）。
  const changeKind = (key: TournamentKind | "") => {
    setKind(key);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key) next.set("kind", key);
      else next.delete("kind");
      return next;
    }, { replace: true });
  };

  // 未登录先引导去登录，登录后才弹办赛申请表。
  const openApply = () => {
    if (!token) {
      toast.info("登录后才能提交办赛申请");
      navigate("/login");
      return;
    }
    setApplyOpen(true);
  };

  const listQuery = [
    status ? `status=${status}` : "",
    kind ? `kind=${kind}` : "",
  ]
    .filter(Boolean)
    .join("&");
  const filtersActive = status !== "" || kind !== "";

  const { data, isLoading, isFetching, refetch, error } = useQuery({
    // 键仍然以 ["tournaments", …] 开头：后台保存赛事后用这个前缀失效，
    // 一次能刷掉状态 / 来源的全部组合，不会留下看旧的缓存。
    queryKey: qk.tournaments(listQuery || undefined),
    queryFn: () =>
      api.get<{ items: TournamentView[] }>(`/tournaments${listQuery ? `?${listQuery}` : ""}`),
  });

  // 筛选态下再取一份全量，只是为了让页头统计不随筛选归零（与首页共用缓存）。
  const overviewQuery = useQuery({
    queryKey: qk.tournaments(),
    queryFn: () => api.get<{ items: TournamentView[] }>("/tournaments"),
    enabled: filtersActive,
  });

  // 波 P29：资讯区（页面最底部）取 4 条已发布资讯。
  const newsQuery = useQuery({
    queryKey: ["news", "tournaments-strip"],
    queryFn: () => api.get<NewsListResponse>("/news?limit=4"),
    staleTime: 120_000,
  });

  const items = data?.items ?? [];
  const overviewItems = filtersActive ? (overviewQuery.data?.items ?? []) : items;
  const overviewReady = !filtersActive || overviewQuery.isSuccess;

  const counts: Record<string, number> = {};
  const kindCounts: Record<string, number> = {};
  for (const item of overviewItems) {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
    kindCounts[item.kind] = (kindCounts[item.kind] ?? 0) + 1;
  }

  // 后端已经按 ?kind= 过滤，这里再兜一层。
  const scopedItems = kind ? items.filter((item) => item.kind === kind) : items;

  const normalizedKeyword = keyword.trim().toLowerCase();
  const filtered = normalizedKeyword
    ? scopedItems.filter((item) =>
        [item.title, item.description, item.slug].some((field) =>
          field.toLowerCase().includes(normalizedKeyword),
        ),
      )
    : scopedItems;

  // 波 P28：已结束赛事拆出来垫底。默认「不显示」——运营看列表时前中后状态
  // 混排太吵，翻历史去点筛选或展开这条；显式筛选 finished / 搜索命中的
  // 除外（搜索是为了找旧赛，已结束就该在场）。
  const finishedCount = filtered.filter((item) => item.status === "finished").length;
  const collapseFinished = status !== "finished" && finishedCount > 0 && !normalizedKeyword;
  const visibleItems = collapseFinished && !showFinished
    ? filtered.filter((item) => item.status !== "finished")
    : filtered;

  const confirmedSeats = overviewItems.reduce((sum, item) => sum + item.confirmedCount, 0);
  const liveCount = overviewItems.filter((item) => item.status === "ongoing").length;

  const stats = [
    { label: "赛事总数", value: overviewItems.length, suffix: "场", accent: "text-ink" },
    { label: "报名中", value: counts.registering ?? 0, suffix: "场", accent: "text-ember" },
    { label: "进行中", value: liveCount, suffix: "场", accent: "text-ion" },
    { label: "确认席位", value: confirmedSeats, suffix: "队", accent: "text-flare" },
  ];

  return (
    <div className="space-y-6">
      <Seo
        title="赛事矩阵 · 官方/社区赛事与报名"
        description="浏览 ApexNexus 官方与社区赛事：大逃杀 20 队、娱乐 4 队、竞技场 2 队 3v3，候补自动递补、开赛前 3 小时截止报名与 ALGS 实时计分。"
        canonicalPath="/tournaments"
      />
      {/* 全宽页头 */}
      <section className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/70 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/45 [[data-mode=light]_&]:via-void/76 [[data-mode=light]_&]:to-void/30" />
          <div className="hud-grid animate-drift absolute inset-0 opacity-30" />
          <div className="scanline absolute inset-0 opacity-70" />
        </div>
        <Aurora className="pointer-events-none absolute inset-0" intensity={0.6} />

        <div className="relative px-4 pb-8 pt-9 sm:px-6 sm:pb-10 sm:pt-12 lg:px-10">
          <div className="grid gap-8 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-8">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.35em] text-ember">
                <span className="h-px w-8 bg-ember" />
                TOURNAMENT BOARD / 赛事矩阵
              </div>
              <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.02em] text-ink sm:text-5xl lg:text-6xl">
                <GradientText>赛事矩阵</GradientText>
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted">
                官方与社区赛事同场收录：大逃杀 20 队、娱乐 4 队、竞技场 2 队 3v3。候补自动递补、开赛前 3 小时截止报名与 ALGS 计分。
              </p>

              <div className="mt-6 grid grid-cols-2 gap-px border border-line/50 bg-line/30 sm:grid-cols-4">
                {stats.map((stat) => (
                  <div key={stat.label} className="bg-void/60 px-3.5 py-3">
                    <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">{stat.label}</div>
                    <div className={cn("mt-1.5 flex items-baseline gap-1 font-display text-2xl font-bold leading-none tabular-nums", stat.accent)}>
                      {overviewReady ? <CountUp to={stat.value} duration={900} /> : <span>—</span>}
                      <span className="text-[12px] font-medium text-muted">{stat.suffix}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                {/* 波 P8 恢复：申请办赛不再吃皮肤闸；波 P9 收紧到人——
                    队长及以上（tournaments.create / captain 键）才露出。 */}
                {canApply ? (
                  <Button size="sm" onClick={openApply}>
                    <FilePlus2 className="h-3.5 w-3.5" />
                    申请办赛
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => (window.location.href = "/teams")}
                >
                  组建小队
                </Button>
                <Link to="/calendar">
                  <Button size="sm" variant="outline">
                    <CalendarDays className="h-3.5 w-3.5" />
                    作战日历
                  </Button>
                </Link>
                <Button size="sm" variant="secondary" onClick={() => void refetch()} disabled={isFetching}>
                  <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
                  刷新榜单
                </Button>
              </div>
            </div>

            <div className="lg:col-span-4">
              <div className="hud-frame clip-notch-sm border border-line/70 bg-void/70 p-4 backdrop-blur-sm">
                <div className="flex items-center justify-between border-b border-line/60 pb-2">
                  <span className="font-mono text-[12px] uppercase tracking-[0.28em] text-muted">OPS BRIEF</span>
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-ion">
                    <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-ion" />
                    ONLINE
                  </span>
                </div>
                <ul className="mt-2 divide-y divide-line/50">
                  {BRIEF_ITEMS.map((item) => {
                    const Icon = item.icon;
                    return (
                      <li key={item.label} className="flex items-center gap-2.5 py-2">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-ember" />
                        <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                          {item.label}
                        </span>
                        <span className="ml-auto font-display text-xs tracking-[0.06em] text-ink">
                          {item.value}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>


      {/* 紧凑筛选条 */}
      <div className="-mx-4 z-30 border-y border-line/70 bg-void/90 backdrop-blur-md sm:-mx-6 md:sticky md:top-16 lg:-mx-10">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-6 lg:px-10">
          {/* 来源切换：官方 / 社区写进 ?kind=，与状态筛选是「与」关系 */}
          <div className="flex flex-wrap gap-0.5 border border-line/70 bg-void/60 p-0.5">
            {KIND_FILTERS.map((filter) => (
              <button
                key={filter.key || "all"}
                type="button"
                onClick={() => changeKind(filter.key)}
                aria-pressed={kind === filter.key}
                className={cn(
                  "px-2.5 py-1 font-display text-[13px] font-semibold uppercase tracking-[0.14em] transition-colors",
                  kind === filter.key
                    ? "bg-ion text-[color:var(--on-accent)]"
                    : "text-muted hover:bg-white/5 hover:text-ink",
                )}
              >
                {filter.label}
                {filter.key && kindCounts[filter.key] ? (
                  <span className="ml-1 font-mono text-[11px] opacity-70">{kindCounts[filter.key]}</span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-0.5 border border-line/70 bg-void/60 p-0.5">
            {FILTERS.map((filter) => (
              <button
                key={filter.key}
                type="button"
                onClick={() => changeStatus(filter.key)}
                className={cn(
                  "px-2.5 py-1 font-display text-[13px] font-semibold uppercase tracking-[0.14em] transition-colors",
                  status === filter.key ? "bg-ember text-[color:var(--on-accent)]" : "text-muted hover:bg-white/5 hover:text-ink",
                )}
              >
                {filter.label}
                {filter.key && counts[filter.key] ? (
                  <span className="ml-1 font-mono text-[11px] opacity-70">{counts[filter.key]}</span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:ml-auto sm:w-52">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索赛事标题 / 赛制…"
              className="h-8 pl-8 text-xs"
              aria-label="搜索赛事"
            />
          </div>

          <div className="hidden items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted lg:flex">
            <Filter className="h-3 w-3" />
            {kind === "official" ? "官方赛事" : kind === "community" ? "社区赛事" : "全部来源"} ·{" "}
            {status ? TOURNAMENT_STATUS_LABELS[status] ?? statusLabel(status) : "全部状态"} ·{" "}
            <span className="tabular-nums text-ink">{filtered.length}</span> 场
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="border border-line/80 bg-panel/60">
              <Skeleton className="h-36 w-full" />
              <div className="space-y-2.5 p-3.5">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-1 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <EmptyState
          title="赛事雷达离线"
          description={(error as Error).message}
          icon={<Radio className="h-8 w-8" />}
          action={
            <Button variant="secondary" size="sm" onClick={() => void refetch()}>
              重试
            </Button>
          }
        />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title={
            keyword
              ? "没有匹配的赛事"
              : kind === "official"
                ? "官方赛事正在筹备"
                : kind === "community"
                  ? "暂无社区赛事"
                  : "暂无此状态的赛事"
          }
          description={
            keyword
              ? "换个关键词，或清空搜索后查看全部赛事。"
              : kind
                ? "这个来源下暂时没有比赛。切回「全部来源」，或去自由人大厅找队友。"
                : "换一个筛选条件，或去自由人大厅找队友。"
          }
          icon={<Trophy className="h-8 w-8" />}
          action={
            keyword ? (
              <Button variant="secondary" size="sm" onClick={() => setKeyword("")}>
                清空搜索
              </Button>
            ) : kind ? (
              <Button variant="secondary" size="sm" onClick={() => changeKind("")}>
                看全部来源
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {visibleItems.map((tournament) => (
              <TiltCard key={tournament.id} className="h-full" max={4}>
                <TournamentCard tournament={tournament} className="h-full" />
              </TiltCard>
            ))}
          </div>

          {/* 波 P28：已结束赛事折叠条——默认收起垫底，点开展开（状态记住）。 */}
          {collapseFinished ? (
            <div className="border border-line/70 bg-void/60">
              <button
                type="button"
                onClick={toggleFinished}
                aria-expanded={showFinished}
                className="flex w-full items-center justify-center gap-2 px-4 py-3 font-mono text-[12px] uppercase tracking-[0.22em] text-muted transition-colors hover:bg-white/[0.03] hover:text-ink"
              >
                <ChevronDown
                  className={cn("h-3.5 w-3.5 transition-transform", showFinished && "rotate-180")}
                />
                已结束赛事 {finishedCount} 场 · {showFinished ? "点击收起" : "点击展开"}
              </button>
              {showFinished ? (
                <div className="grid gap-4 border-t border-line/70 p-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {filtered
                    .filter((item) => item.status === "finished")
                    .map((tournament) => (
                      <TiltCard key={tournament.id} className="h-full" max={4}>
                        <TournamentCard tournament={tournament} className="h-full" />
                      </TiltCard>
                    ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {/* 波 P29：作战日历并进赛事页——顶部月历，点 chip 跳详情。 */}
      <CalendarStrip />

      {/* 赛制说明 */}
      <div className="cv-auto pt-2 [[data-skin=evo]_&]:bg-panel-2 [[data-skin=evo]_&]:py-6">
        <SectionTitle index="// RULESET" title="赛制说明" hint="不同赛制决定冠军如何产生" />
        <div className="grid gap-4 lg:grid-cols-12">
          <SpotlightCard className="h-full lg:col-span-5">
            <div className="hud-frame h-full p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ion">FORMAT 01</div>
                <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">固定局数</span>
              </div>
              <div className="mt-2 font-display text-xl font-bold tracking-wide text-ink">常规积分制</div>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                固定局数内累计排名分与击杀分，总分最高者夺冠。同分依次比较单局最高分、单局最高击杀、最近一局排名。
              </p>
              <ul className="mt-4 space-y-1.5 border-t border-line/60 pt-3 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
                <li className="flex justify-between"><span>排名分</span><span className="text-ink">第 1 名 12 分</span></li>
                <li className="flex justify-between"><span>击杀分</span><span className="text-ink">1 杀 = 1 分</span></li>
                <li className="flex justify-between"><span>冠军判定</span><span className="text-ink">总积分最高</span></li>
              </ul>
            </div>
          </SpotlightCard>

          <SpotlightCard className="h-full lg:col-span-4">
            <div className="hud-frame h-full p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-flare">FORMAT 02</div>
                <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">ALGS</span>
              </div>
              <div className="mt-2 font-display text-xl font-bold tracking-wide text-flare">ALGS 赛点制</div>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                达到赛点门槛后获得 MATCH POINT 资格，再吃下一局鸡即夺冠；冠军产生的瞬间积分榜冻结。
              </p>
              <div className="mt-4 flex items-center gap-2 border-t border-line/60 pt-3">
                <span className="h-1.5 w-1.5 animate-hud-pulse rounded-full bg-flare" />
                <span className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                  达标 → 吃鸡 → 冻结榜单
                </span>
              </div>
            </div>
          </SpotlightCard>

          <div className="hud-frame clip-notch-sm border border-line/80 bg-panel/70 p-4 lg:col-span-3">
            <div className="font-mono text-[12px] uppercase tracking-[0.26em] text-muted">名次分 / ALGS</div>
            <div className="mt-2 grid grid-cols-2 gap-1">
              {PLACEMENT_POINTS.slice(0, 10).map((points, index) => (
                <div
                  key={index}
                  className="flex items-center justify-between border border-line/60 bg-white/[0.02] px-1.5 py-0.5 font-mono text-[12px]"
                >
                  <span className="text-muted">#{index + 1}</span>
                  <span className={points > 0 ? "tabular-nums text-ember" : "tabular-nums text-muted/60"}>{points}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 font-mono text-[11px] leading-relaxed tracking-[0.1em] text-muted">
              #11-15 各 1 分，#16-20 仅击杀分入账。
            </p>
          </div>
        </div>
      </div>

      {/* 波 P29：资讯区垫底——原独立日历页撤掉后，资讯也搬进赛事页最下方。 */}
      <section className="cv-auto pt-2">
        <SectionTitle index="// NEWS" title="赛事资讯" hint="赛事公告与社区动态" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {newsQuery.isLoading ? (
            [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40 w-full" />)
          ) : (newsQuery.data?.items ?? []).length === 0 ? (
            <p className="col-span-full py-6 text-center text-xs text-muted">还没有资讯，静候编辑开笔。</p>
          ) : (
            (newsQuery.data?.items ?? []).map((post) => (
              <Link
                key={post.id}
                to={`/news/${encodeURIComponent(post.slug)}`}
                className="clip-notch-sm group block border border-line/70 bg-white/[0.02] p-4 transition-colors hover:border-ember/40"
              >
                <div className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                  {post.publishedAt ? new Date(post.publishedAt).toLocaleDateString("zh-CN") : ""}
                  {post.pinned ? <span className="text-ember">置顶</span> : null}
                </div>
                <h3 className="mt-2 line-clamp-2 font-display text-sm font-semibold tracking-wide text-ink group-hover:text-ember">
                  {post.title}
                </h3>
                {post.summary ? (
                  <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">{post.summary}</p>
                ) : null}
              </Link>
            ))
          )}
        </div>
      </section>

      <ApplicationFormDialog open={applyOpen} onOpenChange={setApplyOpen} />
    </div>
  );
}