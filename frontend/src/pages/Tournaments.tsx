import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarDays,
  FilePlus2,
  Filter,
  Radio,
  RefreshCw,
  Search,
  ShieldHalf,
  Timer,
  Trophy,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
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
import { MyApplicationsStrip } from "@/features/applications/MyApplicationsStrip";
import { TOURNAMENT_KINDS } from "@/features/applications/meta";
import { api, qk } from "@/lib/api";
import { TOURNAMENT_STATUS_LABELS, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";
import type { DivisionSummary, TournamentKind, TournamentView } from "@/lib/types";

const FILTERS = [
  { key: "", label: "全部" },
  { key: "registering", label: "报名中" },
  { key: "checkin", label: "签到中" },
  { key: "ongoing", label: "进行中" },
  { key: "finished", label: "已结束" },
];

/** 来源切换：标签取统一字典，避免这里和卡片徽章各写一套中文。 */
const KIND_FILTERS: { key: TournamentKind | ""; label: string }[] = [
  { key: "", label: "全部来源" },
  ...TOURNAMENT_KINDS.map((item) => ({ key: item.value, label: item.label })),
];

/** 组别是后端库里的取值：只接受 2-24 位小写字母 / 数字 / 中划线，其余当没筛。 */
function readDivisionParam(raw: string | null): string {
  const value = String(raw ?? "").trim().toLowerCase();
  // all 是后端的「不筛选」别名；落到 state 里会变成筛一个不存在的组别。
  if (value === "all") return "";
  return /^[a-z0-9][a-z0-9-]{1,23}$/.test(value) ? value : "";
}

/** `?kind=` 只认官方 / 社区，其它值（包括空）都当「全部」。 */
function readKindParam(raw: string | null): TournamentKind | "" {
  return raw === "official" || raw === "community" ? raw : "";
}

/**
 * 组别字典的本地兜底。
 *
 * 为什么要有：GET /tournaments/divisions 是公开接口，但反向代理 / 后端重启时
 * 仍可能 502；筛选条不能因此变成空下拉，否则玩家会以为组别筛选被砍了。
 * 只给内置三档，后台自定义组别等接口恢复后自然会出现。
 */
const DIVISION_FALLBACK: DivisionSummary[] = [
  { division: "elite", label: "精英组", count: 0 },
  { division: "challenger", label: "挑战者组", count: 0 },
  { division: "rookie", label: "新人组", count: 0 },
];

const HERO_COVERS = [
  "/assets/covers/community-cup.webp",
  "/assets/covers/legends-lineup.webp",
  "/assets/covers/rookie-ladder.webp",
];

const BRIEF_ITEMS = [
  { icon: Trophy, label: "模式名额", value: "20 / 4 / 2 队" },
  { icon: Timer, label: "签到窗口", value: "开赛前 30 分钟" },
  { icon: ShieldHalf, label: "自动递补", value: "T-5 未签到让位" },
  { icon: Radio, label: "积分同步", value: "SSE 免刷新跳分" },
];

const PLACEMENT_POINTS = [12, 9, 7, 5, 4, 3, 3, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];

export default function Tournaments() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState(() => searchParams.get("status") ?? "");
  const [kind, setKind] = useState<TournamentKind | "">(() => readKindParam(searchParams.get("kind")));
  // 组别是后端库里的动态值（含自定义组别），所以按普通字符串存，不做枚举收窄。
  const [division, setDivision] = useState(() => readDivisionParam(searchParams.get("division")));
  const [keyword, setKeyword] = useState("");
  const [applyOpen, setApplyOpen] = useState(false);
  const token = useAuthStore((state) => state.token);
  const navigate = useNavigate();

  useEffect(() => {
    setStatus(searchParams.get("status") ?? "");
    setKind(readKindParam(searchParams.get("kind")));
    setDivision(readDivisionParam(searchParams.get("division")));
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

  // 组别筛选写进 URL：分享 /tournaments?division=elite 打开就是精英组，
  // 同时把 division 传给列表接口（后端已支持按组别过滤）。
  const changeDivision = (key: string) => {
    setDivision(key);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key) next.set("division", key);
      else next.delete("division");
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

  // 组别字典：库里真实出现过的组别（含后台自定义组别）由后端汇总，这里不再写死三档。
  // 不给 staleTime：后台随时会新建自定义组别，缓存太久会出现「库里明明有、下拉里没有」。
  const divisionsQuery = useQuery({
    // qk 里还没有 divisions 键（api.ts 不在本次改动范围），先用固定字面量键。
    queryKey: ["tournament-divisions"],
    queryFn: () => api.get<{ items: DivisionSummary[] }>("/tournaments/divisions"),
    staleTime: 0,
  });
  const divisionOptions = divisionsQuery.data?.items?.length
    ? divisionsQuery.data.items
    : DIVISION_FALLBACK;
  // 没在字典里的旧链接（例如组别已改名）退回原始 key，至少能看出筛的是哪一组。
  const divisionLabel = divisionOptions.find((item) => item.division === division)?.label ?? division;

  const listQuery = [
    status ? `status=${status}` : "",
    kind ? `kind=${kind}` : "",
    division ? `division=${encodeURIComponent(division)}` : "",
  ]
    .filter(Boolean)
    .join("&");
  const filtersActive = status !== "" || kind !== "" || division !== "";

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

  const items = data?.items ?? [];
  const overviewItems = filtersActive ? (overviewQuery.data?.items ?? []) : items;
  const overviewReady = !filtersActive || overviewQuery.isSuccess;

  const counts: Record<string, number> = {};
  const kindCounts: Record<string, number> = {};
  for (const item of overviewItems) {
    counts[item.status] = (counts[item.status] ?? 0) + 1;
    kindCounts[item.kind] = (kindCounts[item.kind] ?? 0) + 1;
  }

  // 后端 ?kind= / ?division= 是并行改造的：这里再兜一层客户端过滤。
  // 参数被忽略时页签也不会列错内容；后端支持后这层等于无操作（幂等）。
  const kindScoped = kind ? items.filter((item) => item.kind === kind) : items;
  const scopedItems = division
    ? kindScoped.filter((item) => item.division === division)
    : kindScoped;

  const normalizedKeyword = keyword.trim().toLowerCase();
  const filtered = normalizedKeyword
    ? scopedItems.filter((item) =>
        [item.title, item.description, item.slug].some((field) =>
          field.toLowerCase().includes(normalizedKeyword),
        ),
      )
    : scopedItems;

  const confirmedSeats = overviewItems.reduce((sum, item) => sum + item.confirmedCount, 0);
  const liveCount = overviewItems.filter(
    (item) => item.status === "ongoing" || item.status === "checkin",
  ).length;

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
        description="浏览 ApexNexus 官方与社区赛事：大逃杀 20 队、娱乐 4 队、竞技场 2 队 3v3，候补自动递补、赛前签到与 ALGS 实时计分。"
        canonicalPath="/tournaments"
      />
      {/* 全宽页头 */}
      <section className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/70 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="grid h-full grid-cols-1 md:grid-cols-3">
            {HERO_COVERS.map((src, index) => (
              <div
                key={src}
                className={cn("relative overflow-hidden", index > 0 && "hidden md:block")}
              >
                <img
                  src={src}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover opacity-40 [[data-mode=light]_&]:opacity-28"
                  loading={index === 0 ? "eager" : "lazy"}
                  decoding="async"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-void via-void/75 to-void/45 [[data-mode=light]_&]:via-void/70" />
              </div>
            ))}
          </div>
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
                官方与社区赛事同场收录：大逃杀 20 队、娱乐 4 队、竞技场 2 队 3v3。候补自动递补、赛前签到与 ALGS 计分。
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
                <Button size="sm" onClick={openApply}>
                  <FilePlus2 className="h-3.5 w-3.5" />
                  申请办赛
                </Button>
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
                <Button size="sm" variant="secondary" onClick={() => { void refetch(); void divisionsQuery.refetch(); }} disabled={isFetching}>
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

      {/* 我的办赛申请状态条：登录后可见 */}
      <MyApplicationsStrip />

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

          {/* 组别筛选：下拉来自库里真实出现过的组别（含自定义），失败时回落内置三档 */}
          <Select
            value={division}
            onChange={(event) => changeDivision(event.target.value)}
            className="h-8 w-40 text-xs"
            aria-label="按组别筛选"
            title="按组别筛选"
          >
            <option value="">全组别</option>
            {/* 字典里没有当前组别（接口失败回落 / 组别刚被改名）时补一条，
                否则下拉会显示空白，玩家看不出自己筛了哪一组 */}
            {division && !divisionOptions.some((item) => item.division === division) ? (
              <option value={division}>{division}</option>
            ) : null}
            {divisionOptions.map((item) => (
              <option key={item.division} value={item.division}>
                {item.label}
                {item.count > 0 ? ` · ${item.count}` : ""}
              </option>
            ))}
          </Select>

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
            {division ? divisionLabel : "全组别"} ·{" "}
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
      ) : filtered.length === 0 ? (
        <EmptyState
          title={
            keyword
              ? "没有匹配的赛事"
              : division
                ? `${divisionLabel}暂无赛事`
                : kind === "official"
                  ? "官方赛事正在筹备"
                  : kind === "community"
                    ? "暂无社区赛事"
                    : "暂无此状态的赛事"
          }
          description={
            keyword
              ? "换个关键词，或清空搜索后查看全部赛事。"
              : division
                ? "这个组别下暂时没有比赛。切回「全组别」，或去自由人大厅找队友。"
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
            ) : division ? (
              <Button variant="secondary" size="sm" onClick={() => changeDivision("")}>
                看全部组别
              </Button>
            ) : kind ? (
              <Button variant="secondary" size="sm" onClick={() => changeKind("")}>
                看全部来源
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((tournament) => (
            <TiltCard key={tournament.id} className="h-full" max={4}>
              <TournamentCard tournament={tournament} className="h-full" />
            </TiltCard>
          ))}
        </div>
      )}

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

      <ApplicationFormDialog open={applyOpen} onOpenChange={setApplyOpen} />
    </div>
  );
}
