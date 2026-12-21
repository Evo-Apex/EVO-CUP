import { useEffect, useMemo, useState } from "react";
import type { ReactNode, SyntheticEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  Clock3,
  MapPin,
  Radio,
  Sparkles,
  Swords,
  Timer,
} from "lucide-react";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { Particles } from "@/components/fx/Particles";
import { TiltCard } from "@/components/fx/TiltCard";
import { LiveDot, SectionTitle, TeamLogo, EmptyState } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { TournamentCard } from "@/components/TournamentCard";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { useTournamentStream } from "@/features/tournament/useTournamentStream";
import {
  formatNewsDay,
  newsTags,
  type NewsListResponse,
} from "@/features/news/NewsCard";
import { api, qk } from "@/lib/api";
import { entrySlots } from "@/lib/entry_slots";
import {
  countdown,
  formatDateTime,
  formatLabel,
  statusLabel,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/store/preferences";
import type {
  CalendarEvent,
  CalendarEventType,
  CalendarView,
  NewsPost,
  StandingRow,
  StandingsView,
  TournamentView,
} from "@/lib/types";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const CAL_META: Record<CalendarEventType, { label: string; tone: BadgeProps["tone"] }> = {
  registration_close: { label: "报名截止", tone: "flare" },
  start: { label: "开赛", tone: "ion" },
  match: { label: "对局", tone: "default" },
};

function dateParts(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { day: "--", month: "待定", weekday: "", time: "--:--" };
  }
  return {
    day: String(date.getDate()).padStart(2, "0"),
    month: `${String(date.getMonth() + 1).padStart(2, "0")} 月`,
    weekday: WEEKDAYS[date.getDay()] ?? "",
    time: `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`,
  };
}

function hideImage(event: SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.style.display = "none";
}

/** 只让这一小块每秒重渲染，倒计时不影响整页。 */
function LiveCountdown({ iso, className }: { iso?: string | null; className?: string }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className={cn("tabular-nums", className)}>{countdown(iso)}</span>;
}

function statusWeight(tournament: TournamentView): number {
  if (tournament.status === "ongoing") return 0;
  if (tournament.status === "checkin") return 1;
  if (tournament.status === "registering") return 2;
  if (tournament.status === "draft") return 3;
  return 4;
}

/* --------------------------------------------------------------------------
 * 三套皮肤共用的一份数据快照
 * -------------------------------------------------------------------------- */
interface LiveProps {
  isLoading: boolean;
  ongoing?: TournamentView;
  open?: TournamentView;
  rows: StandingRow[];
  connected: boolean;
  playingCount: number;
  registeringCount: number;
  eventCount: number;
  nextEventAt: string | null;
}

function focusLink(live: LiveProps) {
  const { ongoing, open } = live;
  return {
    href: ongoing ? `/tournaments/${ongoing.id}` : open ? `/tournaments/${open.id}` : "/tournaments",
    label: ongoing ? "查看实时战报" : open ? "立即报名" : "浏览赛事",
  };
}

/* ==========================================================================
 * APEX / ALGS 编辑式长页
 *   01 HERO → 02 COMPETE → 03 SCHEDULE → 04 STANDINGS → 05 NEWS → 06 WHAT IS → 07 SYSTEM
 *   只消费 bg-void / panel / panel-2、text-ink / muted / ember、border-line 这套 token；
 *   排版靠表格、细线与留白，不再堆同名圆角卡片。动效只有 transition。
 * ========================================================================== */

interface EditorialProps {
  seo: ReactNode;
  live: LiveProps;
  schedule: TournamentView[];
  events: CalendarEvent[];
  isLoading: boolean;
  calendarLoading: boolean;
  news: NewsPost[];
}

const LOOP_NODES = ["建队", "报名", "进房", "计分", "夺冠"];

/** 编辑式小节头：序号 + 大标题 + 一句话说明 + 右侧动作。 */
function SectionHead({
  eyebrow,
  title,
  hint,
  action,
}: {
  eyebrow: string;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
      <div className="min-w-0">
    <div className="font-mono text-[11px] uppercase tracking-[0.34em] text-[var(--accent-text)]">{eyebrow}</div>
    <h2 className="mt-2 font-display text-[clamp(2.1rem,5vw,3.6rem)] font-bold uppercase leading-[0.92] tracking-[0.01em] text-ink">{title}</h2>
        {hint ? <p className="mt-2.5 max-w-xl text-[13px] leading-relaxed text-muted">{hint}</p> : null}
      </div>
      {action ? <div className="pb-1">{action}</div> : null}
    </div>
  );
}

/** 定义行：左侧标签、右侧值，细线分隔，表格感。 */
function SpecRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-2">
      <dt className="shrink-0 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">{label}</dt>
      <dd className="text-right font-display text-[13px] font-semibold text-ink">{value}</dd>
    </div>
  );
}

function ArrowLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.24em] text-muted transition-colors hover:text-ember"
    >
      {children} <ChevronRight className="h-3 w-3" />
    </Link>
  );
}

/** 首页「赛事统计」的三个数字（后端 GET /api/site-stats）。 */
interface SiteStats {
  /** 注册的战队数。 */
  teams: number;
  /** 注册的选手数：只算选手账号，不算管理员、维护者、主办方。 */
  players: number;
  /** 已举办的比赛数：只算已结束的赛事。 */
  tournamentsHeld: number;
}

const SITE_STAT_ITEMS: { key: keyof SiteStats; unit: string; label: string }[] = [
  { key: "teams", unit: "支", label: "注册的战队" },
  { key: "players", unit: "人", label: "注册的选手" },
  { key: "tournamentsHeld", unit: "场", label: "已举办的比赛" },
];

/* ==========================================================================
 * EVO · 首屏：黑白蓝三平面 + 左侧超大标题 7 列 + 右侧数据面板 + 通栏条带
 * ========================================================================== */
function EvoHero({ live }: { live: LiveProps }) {
  // EVO 三平面英雄区所有皮肤共用，但大字品牌跟皮肤走：evo 分站念 EVO CUP。
  const skin = usePreferencesStore((state) => state.skin);
  const { t } = useTranslation();
  const { ongoing, open, rows, connected, playingCount, registeringCount, eventCount, nextEventAt } = live;
  /* 「赛事统计」三个大数字；没取到时显示「—」，不拿假数字占位。 */
  const { data: siteStats } = useQuery({
    queryKey: ["home", "site-stats"],
    queryFn: () => api.get<SiteStats>("/site-stats"),
    staleTime: 60_000,
  });
  const top = rows.slice(0, 3);
  const detail = focusLink(live);

  return (
    <section className="relative -mx-4 -mt-8 sm:-mx-6 sm:-mt-10 lg:-mx-10">
      <div className="mx-auto w-full max-w-[1680px] px-4 pt-8 sm:px-6 lg:px-10 lg:pt-10">
        <div className="grid grid-cols-12 border border-line/70">
          {/* 平面一 · 左侧 7 列：超大标题 */}
          <div className="evo-plane-ink evo-slant-right relative col-span-12 overflow-hidden px-5 py-10 sm:px-8 lg:col-span-7 lg:border-r lg:border-line/70 lg:px-10 lg:py-12 [--evo-bevel:22px]">
            <div className="hud-grid absolute inset-0 opacity-20 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
            <div className="relative">
              <div className="flex flex-wrap items-center gap-3 font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
                <span className="inline-block h-2.5 w-8 skew-x-[-24deg] bg-ember" />
                01 / EVO CORE
              </div>

              <h1 className="mt-6 font-display text-[clamp(2.5rem,8vw,6.8rem)] font-bold uppercase leading-[1.02] tracking-[0.01em]">
                {skin === "evo" ? "EVO CUP" : "ApexNexus"}
                <br />
                <span className="text-ember">玩家社区</span>
              </h1>

              <div className="mt-8 flex flex-wrap items-center gap-2">
                <Link to="/tournaments">
                  <Button size="lg">
                    {t("home.ctaTournaments")}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <Link to="/teams">
                  <Button size="lg" variant="outline">
                    {t("home.ctaTeams")}
                  </Button>
                </Link>
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-3 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                <span>
                  {skin === "evo" ? "EVO CUP · PLAYER COMMUNITY" : "ApexNexus · PLAYER COMMUNITY"}
                </span>
                <span className="hidden h-3 w-px bg-line sm:block" />
                <span>SSE 实时跳分</span>
                <span className="hidden h-3 w-px bg-line sm:block" />
                <Link to="/tournaments" className="inline-flex items-center gap-1 text-ember hover:opacity-80">
                  {t("home.openCalendar")} <ChevronRight className="h-3 w-3" />
                </Link>
              </div>
            </div>
          </div>

          {/* 平面二 · 右侧 5 列：0 圆角数据面板（统计 + 榜单） */}
          <div className="col-span-12 flex flex-col lg:col-span-5">
            <div className="evo-plane-paper px-5 py-6 lg:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[12px] uppercase tracking-[0.28em] opacity-70">
                <span>02 / 赛事统计</span>
                <span>{ongoing ? `ROUND ${ongoing.roundsPlayed}/${ongoing.totalMatches}` : "STANDBY"}</span>
              </div>

              <div className="mt-5 grid grid-cols-3 gap-3 sm:gap-4">
                {SITE_STAT_ITEMS.map((item) => (
                  <div key={item.key}>
                    {siteStats ? (
                      <CountUp
                        to={siteStats[item.key]}
                        suffix={item.unit}
                        className="font-display text-4xl font-bold leading-none sm:text-5xl"
                      />
                    ) : (
                      <span className="font-display text-4xl font-bold leading-none opacity-40 sm:text-5xl">—</span>
                    )}
                    <div className="mt-2 whitespace-nowrap font-mono text-[12px] uppercase tracking-[0.04em] opacity-70 sm:tracking-[0.18em]">
                      {item.label}
                    </div>
                  </div>
                ))}
              </div>

              <div className="evo-hairline mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-3 font-mono text-[12px] uppercase tracking-[0.14em] opacity-80">
                <span>进行中 {playingCount}</span>
                <span>报名中 {registeringCount}</span>
                <span>排期 {eventCount}</span>
                <span className="inline-flex items-center gap-1">
                  <Clock3 className="h-3 w-3" />
                  <LiveCountdown iso={nextEventAt} />
                </span>
              </div>
            </div>

            <div className="evo-plane-ink flex-1 border-t border-line/70 px-5 py-5 lg:px-6">
              <div className="flex items-center justify-between font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
                <span>03 / TOP 3 实时积分</span>
                <span className={connected ? "text-ember" : "text-flare"}>
                  {connected ? "SSE" : "POLL 30S"}
                </span>
              </div>

              <ol className="mt-3 divide-y divide-line/60 border-t border-line/70">
                {top.map((row) => (
                  <li key={row.teamId} className="flex items-center gap-3 py-2.5">
                    <span className="w-5 font-display text-base font-bold tabular-nums text-muted">
                      {row.rank}
                    </span>
                    <TeamLogo src={row.logoUrl} name={row.name} size="xs" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-display text-sm font-semibold text-ink">{row.name}</div>
                      <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                        {row.tag} · {row.totalKills} KILLS
                      </div>
                    </div>
                    <span className="font-display text-lg font-bold tabular-nums text-ember">
                      {row.totalPoints}
                    </span>
                  </li>
                ))}
                {top.length === 0 ? (
                  <li className="py-6 text-center text-[12px] text-muted">
                    {ongoing ? "等待裁判录入第一局战绩…" : "当前没有进行中的赛事"}
                  </li>
                ) : null}
              </ol>

              <Link
                to={detail.href}
                className="mt-4 inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.18em] text-ember hover:opacity-80"
              >
                {detail.label} <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* 平面三 · 蓝色横条 */}
      <div className="evo-plane-blue evo-slant-right mt-8 [--evo-bevel:14px]">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.22em] sm:px-6">
          <span>20 TEAMS · 60 SEATS · ALGS SCORING</span>
          <span className="inline-flex flex-wrap items-center gap-3">
            <span>LIVE {playingCount}</span>
            <span>REG {registeringCount}</span>
            <span className="inline-flex items-center gap-1">
              <Timer className="h-3 w-3" />
              <LiveCountdown iso={nextEventAt} />
            </span>
          </span>
        </div>
      </div>
    </section>
  );
}

/* ==========================================================================
 * 02 · LIVE OPS —— 三种排版
 * ========================================================================== */
function liveOpsAction() {
  return (
    <Link
      to="/tournaments"
      className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
    >
      全部赛事 <ChevronRight className="h-3 w-3" />
    </Link>
  );
}

function EvoLiveOps({ live }: { live: LiveProps }) {
  const { t } = useTranslation();
  const { isLoading, ongoing, rows, connected } = live;

  return (
    <section className="">
      <SectionTitle
        index="02 / LIVE OPS"
        title={t("home.liveOps")}
        hint="进行中的赛事与实时积分榜。"
        action={liveOpsAction()}
      />

      <div className="grid border border-line/70 lg:grid-cols-12">
        <div className="evo-plane-ink relative col-span-12 min-h-[380px] overflow-hidden lg:col-span-8 lg:border-r lg:border-line/70">
          {isLoading ? (
            <Skeleton className="h-[380px] w-full" />
          ) : ongoing ? (
            <Link to={`/tournaments/${ongoing.id}`} className="group relative block h-full min-h-[380px]">
              {/* 只显示办赛方自己上传的封面；没有就是纯色底，不拿素材图兜底。 */}
              {ongoing.coverUrl ? (
                <>
                  <img
                    src={ongoing.coverUrl}
                    alt=""
                    className="absolute inset-0 h-full w-full object-cover opacity-70 grayscale-[0.35] transition-transform duration-[900ms] group-hover:scale-[1.03]"
                    loading="lazy"
                    decoding="async"
                    onError={hideImage}
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-void via-void/45 to-transparent" />
                </>
              ) : null}

              <div className="absolute inset-x-0 top-0 flex flex-wrap items-center justify-between gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{ongoing.status === "checkin" ? "即将开赛" : "比赛进行中"}</Badge>
                  <Badge tone={ongoing.format === "match_point" ? "flare" : "ion"}>
                    {formatLabel(ongoing.format)}
                  </Badge>
                </div>
                <span className="font-mono text-[12px] uppercase tracking-[0.22em] text-ember">LIVE</span>
              </div>

              <div className="absolute inset-x-0 bottom-0 p-4 sm:p-5">
                <h3 className="font-display text-2xl font-bold uppercase leading-none text-ink sm:text-3xl">
                  {ongoing.title}
                </h3>
                <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted">{ongoing.description}</p>
                <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                  <span>局数 {ongoing.roundsPlayed}/{ongoing.totalMatches}</span>
                  {(() => {
                    // 波 P25/P26：占用按形态带单位；未到公开时机只露总名额。
                    const s = entrySlots(ongoing);
                    return s.revealed ? (
                      <span>
                        {s.isTeams ? "队伍" : "人数"} {s.used}/{s.publicCap}
                        {s.isTeams ? " 队" : " 人"}
                      </span>
                    ) : (
                      <span>
                        总名额 {s.total}
                        {s.isTeams ? " 队" : " 人"}
                      </span>
                    );
                  })()}
                  <span>赛制 {formatLabel(ongoing.format)}</span>
                  <span>开赛 {formatDateTime(ongoing.startsAt)}</span>
                </div>
                <span className="mt-4 inline-flex items-center gap-2 font-display text-sm uppercase tracking-[0.18em] text-ember">
                  进入赛事实时页 <ArrowRight className="h-4 w-4" />
                </span>
              </div>
            </Link>
          ) : (
            <div className="p-5">
              <EmptyState
                title="当前没有进行中的赛事"
                description="下一场开赛时，这里会显示实时大图卡与跳分积分榜。"
                icon={<Radio className="h-8 w-8" />}
                action={
                  <Link to="/tournaments">
                    <Button variant="secondary" size="sm">
                      浏览赛事
                    </Button>
                  </Link>
                }
              />
            </div>
          )}
        </div>

        <div className="evo-plane-paper col-span-12 px-5 py-5 lg:col-span-4">
          <div className="flex items-center justify-between font-mono text-[12px] uppercase tracking-[0.22em] opacity-70">
            <span>实时积分榜</span>
            <span>{connected ? "SSE LIVE" : "30S POLL"}</span>
          </div>

          <div className="evo-hairline mt-3 divide-y divide-[color:var(--evo-hairline)] border-t">
            {rows.slice(0, 8).map((row) => (
              <div key={row.teamId} className="flex items-center gap-3 py-2.5">
                <span className="w-6 font-display text-lg font-bold tabular-nums opacity-70">{row.rank}</span>
                <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-sm font-semibold">{row.name}</div>
                  <div className="font-mono text-[12px] uppercase tracking-[0.16em] opacity-70">
                    {row.tag} · {row.totalKills} 击杀
                  </div>
                </div>
                {row.matchPointEligible ? (
                  <span className="border border-current px-1.5 font-mono text-[12px] uppercase tracking-[0.14em]">
                    MP
                  </span>
                ) : null}
                <div className="font-display text-xl font-bold tabular-nums">{row.totalPoints}</div>
              </div>
            ))}
            {rows.length === 0 ? (
              <div className="py-10 text-center text-xs opacity-70">
                {ongoing ? "等待裁判录入本局战绩…" : "暂无进行中的赛事"}
              </div>
            ) : null}
          </div>

          <div className="evo-hairline mt-3 border-t pt-3 font-mono text-[12px] uppercase tracking-[0.14em] opacity-80">
            {ongoing
              ? ongoing.format === "match_point"
                ? `赛点门槛 ${ongoing.matchPointThreshold} 分 · 达标后吃鸡夺冠`
                : `共 ${ongoing.totalMatches} 局 · 总分最高者夺冠`
              : "20 队 · ALGS 计分引擎"}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ==========================================================================
 * 页面
 * ========================================================================== */
export default function Home() {
  const { t } = useTranslation();

  const { data: listData, isLoading } = useQuery({
    queryKey: qk.tournaments(),
    queryFn: () => api.get<{ items: TournamentView[] }>("/tournaments"),
  });

  const tournaments = listData?.items ?? [];
  const ongoing =
    tournaments.find((item) => item.status === "ongoing") ??
    tournaments.find((item) => item.status === "checkin");
  const open = tournaments.find((item) => item.status === "registering");

  const { data: standings } = useQuery({
    queryKey: qk.standings(ongoing?.id ?? "none"),
    queryFn: () =>
      api.get<StandingsView>(`/tournaments/${encodeURIComponent(ongoing?.id ?? "")}/standings`),
    enabled: Boolean(ongoing),
    refetchInterval: 30000,
  });

  const stream = useTournamentStream(ongoing?.id);

  const { data: calendar, isLoading: calendarLoading } = useQuery({
    queryKey: qk.calendar(),
    queryFn: () => api.get<CalendarView>("/calendar"),
    staleTime: 120_000,
  });

  /* 首页只取 4 条资讯做两列大图卡；失败也不影响首屏，回落到内置文案卡。 */
  const { data: homeNews } = useQuery({
    queryKey: ["home", "news"],
    queryFn: () => api.get<NewsListResponse>("/news?limit=4"),
    staleTime: 120_000,
  });
  const news = homeNews?.items ?? [];

  const events = useMemo<CalendarEvent[]>(() => {
    const items = [...(calendar?.items ?? [])];
    items.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    const cutoff = Date.now() - 60 * 60 * 1000;
    const upcoming = items.filter(
      (item) => new Date(item.endsAt ?? item.startsAt).getTime() >= cutoff,
    );
    return (upcoming.length > 0 ? upcoming : items).slice(0, 5);
  }, [calendar?.items]);

  const sortedTournaments = useMemo(
    () =>
      [...tournaments].sort((a, b) => {
        const weight = statusWeight(a) - statusWeight(b);
        if (weight !== 0) return weight;
        return new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
      }),
    [tournaments],
  );

  const matrix = useMemo(() => sortedTournaments.slice(0, 3), [sortedTournaments]);
  const schedule = useMemo(() => sortedTournaments.slice(0, 5), [sortedTournaments]);

  const topRows = standings?.rows ?? [];
  const nextEvent = events.find((event) => new Date(event.startsAt).getTime() > Date.now() + 60_000);
  const nextEventAt = nextEvent?.startsAt ?? (open && new Date(open.startsAt).getTime() > Date.now() ? open.startsAt : null);
  const playingCount = tournaments.filter((item) => item.status === "ongoing").length;
  const registeringCount = tournaments.filter((item) => item.status === "registering").length;

  const live: LiveProps = {
    isLoading,
    ongoing,
    open,
    rows: topRows,
    connected: stream.connected,
    playingCount,
    registeringCount,
    eventCount: calendar?.items.length ?? 0,
    nextEventAt,
  };

  /*
    首页 meta：EVO 分站的品牌是 EVO CUP，页签与分享卡不能继续写「20 队 / 指挥中枢」。
    <Seo /> 会自动补「 · ApexNexus」后缀，这里只传品牌名前半段。
  */
  const skin = usePreferencesStore((state) => state.skin);
  const seo = (
    <Seo
      title={skin === "evo" ? "EVO CUP 玩家社区" : "ApexNexus · 20 队社区赛指挥中枢"}
      description={
        skin === "evo"
          ? "Apex 英雄玩家的社区赛事平台：赛事矩阵、作战日历、战队名录与积分榜。"
          : "三人小队集结、20 队名额锁定、自动签到递补、ALGS 实时计分与赛点夺冠判定。"
      }
      canonicalPath="/"
      jsonLd={{
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: skin === "evo" ? "EVO CUP" : "ApexNexus",
        description:
          skin === "evo"
            ? "EVO CUP 玩家社区：Apex 英雄社区赛事、战队与积分"
            : "Apex 英雄社区赛报名、战队管理与 ALGS 实时积分平台",
        inLanguage: "zh-CN",
      }}
    />
  );

  /* EVO 平面条带版式的网格常量 */
  const matrixGrid = "grid gap-5 md:grid-cols-2 xl:grid-cols-3";
  const calendarGrid = "grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6";
  const calendarEmpty = "col-span-2 sm:col-span-2 xl:col-span-5";

  return (
    <div className="space-y-14 pb-6 lg:space-y-20">
      {seo}

      {/* 01 · HERO —— EVO 三平面 */}
      <EvoHero live={live} />

      {/* 02 · LIVE OPS */}
      <EvoLiveOps live={live} />

      {/* 03 · TOURNAMENT MATRIX */}
      <section className="border-y border-line/60 bg-panel/40 py-8">
        <SectionTitle
          index="03 / TOURNAMENT MATRIX"
          title="赛事矩阵"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              查看全部 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        {isLoading ? (
          <div className={matrixGrid}>
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="border border-line/80 bg-panel/60">
                <Skeleton className="h-40 w-full" />
                <div className="space-y-3 p-5">
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-2/3" />
                  <Skeleton className="h-1.5 w-full" />
                </div>
              </div>
            ))}
          </div>
        ) : matrix.length > 0 ? (
          <div className={matrixGrid}>
            {matrix.map((tournament) => (
              <TournamentCard key={tournament.id} tournament={tournament} />
            ))}
          </div>
        ) : (
          <EmptyState
            title="赛事矩阵暂时空仓"
            description="管理员正在筹备下一场社区赛。"
            icon={<Swords className="h-8 w-8" />}
          />
        )}

        {/* 2026-12-15 去掉了名额原子锁、候补自动递补、赛点实时判定三块说明（维护者定的） */}
      </section>

      {/* 04 · CALENDAR */}
      <section>
        <SectionTitle
          index="04 / BATTLE CALENDAR"
          title="赛程日历"
          hint="最近 5 个关键节点。"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              打开作战日历 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        <div className={calendarGrid}>
          {calendarLoading
            ? Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-[132px] w-full" />)
            : events.map((event) => {
                const meta = CAL_META[event.type];
                const parts = dateParts(event.startsAt);
                return (
                  <Link
                    key={event.id}
                    to={`/tournaments/${event.tournamentId}`}
                    className="clip-notch-sm group relative flex min-h-[132px] flex-col justify-between border border-line/80 bg-panel/60 p-4 transition-colors hover:border-ember/45 hover:bg-panel"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="block font-display text-2xl font-bold leading-none text-ink tabular-nums">
                          {parts.day}
                        </span>
                        <span className="mt-1 block font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                          {parts.month} · {parts.weekday}
                        </span>
                      </div>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </div>
                    <div>
                      <div className="line-clamp-2 font-display text-sm font-semibold leading-snug text-ink">
                        {event.title}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                        <Clock3 className="h-2.5 w-2.5" />
                        {event.allDay ? "全天" : parts.time} · {event.tournamentTitle}
                      </div>
                    </div>
                  </Link>
                );
              })}

          {!calendarLoading && events.length === 0 ? (
            <div
              className={cn(
                "flex min-h-[132px] items-center justify-center border border-dashed border-line/70 bg-panel/30 px-4 text-center text-[12px] text-muted",
                calendarEmpty,
              )}
            >
              当前窗口内没有排期，打开作战日历切换月份查看。
            </div>
          ) : null}

          <Link
            to="/calendar"
            className="clip-notch-sm group relative flex min-h-[132px] flex-col justify-between border border-ember/30 bg-gradient-to-br from-ember/15 via-transparent to-transparent p-4 transition-colors hover:border-ember/60"
          >
            <CalendarDays className="h-5 w-5 text-ember" />
            <div>
              <div className="font-display text-base font-bold text-ink">打开作战日历</div>
              <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                报名截止 / 开赛 / 对局
              </div>
            </div>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.2em] text-ember">
              进入 <ArrowRight className="h-3 w-3" />
            </span>
          </Link>
        </div>
      </section>

      {/* 2026-12-15 去掉了「05 / MATCH FLOW 从报名到冠军」一节（维护者定的） */}

      {/* CTA */}
      <section
        className="relative overflow-hidden border border-transparent bg-panel-2 bg-none"
      >
        <Aurora className="absolute inset-0" intensity={0.45} />
        <div className="scanline absolute inset-0" />
        <div className="relative flex flex-col items-start justify-between gap-6 p-8 sm:p-10 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
              <Sparkles className="h-3 w-3" /> READY TO DROP
            </div>
            <h2 className="mt-2 font-display text-3xl font-bold uppercase tracking-[0.03em] text-ink sm:text-4xl">
              组建你的战队，参加属于你的ALGS！
            </h2>
            <p className="mt-2 text-xs text-muted">
              建队、报名、进房，三步都在浏览器内完成。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-4 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-3 w-3 text-ion" /> 社区赛 · 全平台
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Timer className="h-3 w-3 text-flare" /> 开赛前 3 小时截止报名
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link to="/register">
              <Button size="lg">
                立即注册
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
