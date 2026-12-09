import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  Clock3,
  Gauge,
  KeyRound,
  ListOrdered,
  Lock,
  MapPin,
  Radio,
  ShieldCheck,
  Sparkles,
  Swords,
  Timer,
  Trophy,
  Users2,
  Zap,
} from "lucide-react";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { Particles } from "@/components/fx/Particles";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { TiltCard } from "@/components/fx/TiltCard";
import { LiveDot, SectionTitle, TeamLogo, EmptyState } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { TournamentCard } from "@/components/TournamentCard";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { useTournamentStream } from "@/features/tournament/useTournamentStream";
import { api, qk } from "@/lib/api";
import {
  POSITION_ICONS,
  POSITION_LABELS,
  countdown,
  formatDateTime,
  formatLabel,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  CalendarEvent,
  CalendarEventType,
  CalendarView,
  StandingsView,
  TournamentView,
} from "@/lib/types";

const MODULES = [
  {
    icon: Users2,
    title: "三人小队与邀请码",
    desc: "队长一键建队生成 6 位邀请码，3 名主力 + 1 名替补的槽位管理，自由人大厅按定位与段位筛选。",
    tag: "SQUAD",
    meta: "邀请码 · 6 位 · 实时席位",
  },
  {
    icon: ShieldCheck,
    title: "20 队原子名额",
    desc: "Redis Lua 脚本原子扣减，高并发抢位不超卖。第 21 队自动落入候补队列，并显示实时排位。",
    tag: "ATOMIC",
    meta: "Lua 原子扣减 · 0 超卖",
  },
  {
    icon: Timer,
    title: "自动签到与递补",
    desc: "开赛前 30 分钟自动开签到，前 5 分钟未签到正选自动失去资格，候补按顺序转正。",
    tag: "CHECK-IN",
    meta: "T-30 开启 · T-5 递补",
  },
  {
    icon: KeyRound,
    title: "房间码保险箱",
    desc: "自定义房间密码只对已确认且已签到的队伍成员可见，从源头堵死外泄路径。",
    tag: "VAULT",
    meta: "CONFIRMED + CHECKED_IN",
  },
  {
    icon: Trophy,
    title: "ALGS 计分引擎",
    desc: "官方名次分表 + 击杀分 + 同分顺位 + 赛点制，后台可自定义分表与单局击杀上限。",
    tag: "SCORING",
    meta: "名次分 · 击杀分 · 赛点",
  },
  {
    icon: Radio,
    title: "SSE 实时跳分",
    desc: "裁判录入战绩后，所有前端积分榜通过 SSE 免刷新更新，赛点达标瞬间亮灯。",
    tag: "STREAM",
    meta: "Server-Sent Events · <1s",
  },
];

const STEPS = [
  { index: "01", title: "BUILD", desc: "创建三人小队，拉满主力位，拿到专属邀请码。", meta: "建队 · 邀请码" },
  { index: "02", title: "LOCK", desc: "队长提交报名，原子抢占 20 队名额；超出进入候补。", meta: "报名 · 原子名额" },
  { index: "03", title: "CHECK-IN", desc: "T-30 签到通道开启，队长确认参赛；T-5 未签到自动让位。", meta: "签到 · 自动递补" },
  { index: "04", title: "DROP", desc: "拿到房间码进房开打，裁判录分，积分榜实时跳动。", meta: "进房 · 实时积分" },
];

const POSITIONS = [
  { key: "assault", en: "ASSAULT", desc: "第一进场，撕开正面火力窗口，把队伍推进点位。" },
  { key: "skirmisher", en: "SKIRMISHER", desc: "侧翼机动，拉扯与切入，专治僵持不下的正面。" },
  { key: "recon", en: "RECON", desc: "扫描与信息位，提前看到下一圈该往哪走。" },
  { key: "controller", en: "CONTROLLER", desc: "圈边分割与区域控制，把战场切成两半。" },
  { key: "support", en: "SUPPORT", desc: "补给、复位与兜底，让全队多一条命。" },
] as const;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const CAL_META: Record<CalendarEventType, { label: string; tone: BadgeProps["tone"] }> = {
  checkin_open: { label: "签到开启", tone: "flare" },
  checkin_close: { label: "签到截止", tone: "ember" },
  start: { label: "开赛", tone: "ion" },
  match: { label: "对局", tone: "default" },
  my_checkin: { label: "我的签到", tone: "success" },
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

  const events = useMemo<CalendarEvent[]>(() => {
    const items = [...(calendar?.items ?? [])];
    items.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    const cutoff = Date.now() - 60 * 60 * 1000;
    const upcoming = items.filter(
      (item) => new Date(item.endsAt ?? item.startsAt).getTime() >= cutoff,
    );
    return (upcoming.length > 0 ? upcoming : items).slice(0, 5);
  }, [calendar?.items]);

  const matrix = useMemo(
    () =>
      [...tournaments]
        .sort((a, b) => {
          const weight = statusWeight(a) - statusWeight(b);
          if (weight !== 0) return weight;
          return new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
        })
        .slice(0, 3),
    [tournaments],
  );

  const topRows = standings?.rows ?? [];
  const nextEventAt = events[0]?.startsAt ?? open?.startsAt ?? null;
  const playingCount = tournaments.filter(
    (item) => item.status === "ongoing" || item.status === "checkin",
  ).length;
  const registeringCount = tournaments.filter((item) => item.status === "registering").length;

  return (
    <div className="space-y-14 pb-6 lg:space-y-20">
      <Seo
        title="ApexNexus · 20 队社区赛指挥中枢"
        description="三人小队集结、20 队原子名额、自动签到递补、ALGS 实时计分与赛点夺冠判定——ApexNexus 把社区赛最脏最累的活交给系统。"
        canonicalPath="/"
        jsonLd={{
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "ApexNexus",
          description: "Apex 英雄社区赛报名、战队管理与 ALGS 实时积分平台",
          inLanguage: "zh-CN",
        }}
      />
      {/* 01 · HERO */}
      <section className="hero-dark relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <div className="absolute inset-0">
          <div className="ribbon-field" />
          <img
            src="/assets/hero-arena.jpg"
            alt="三名传奇俯瞰峡谷竞技场"
            className="h-full w-full object-cover opacity-60"
            loading="eager"
            fetchPriority="high"
            decoding="async"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/25" />
          <div className="absolute inset-0 bg-gradient-to-t from-void via-void/10 to-void/70" />
          <div className="hud-grid animate-drift absolute inset-0 opacity-25" />
          <Aurora className="absolute inset-0" intensity={0.9} />
          <Particles className="absolute inset-0" quantity={54} />
          <div className="fx-grain absolute inset-0" />
          <div className="scanline absolute inset-0" />
          <div className="fx-sweep fx-sweep-slow absolute inset-0" />
        </div>

        <div className="relative mx-auto w-full max-w-[1680px] px-4 pb-12 pt-14 sm:px-6 sm:pb-14 sm:pt-20 lg:px-10 lg:pt-24">
          <div className="grid grid-cols-12 items-center gap-8 xl:gap-10">
            <div className="col-span-12 lg:col-span-7">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="ember">{t("home.eyebrow")}</Badge>
                <Badge tone="ion">SSE 实时跳分</Badge>
                <span className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">
                  SEASON LIVE / 20 队制
                </span>
              </div>

              <h1 className="mt-5 font-display text-[2.6rem] font-bold uppercase leading-[0.94] tracking-[0.01em] text-ink sm:text-6xl xl:text-7xl">
                {t("home.title1")}
                <br />
                <GradientText className="[filter:drop-shadow(0_0_24px_var(--glow-1))]">{t("home.title2")}</GradientText>
              </h1>

              <p className="mt-5 max-w-2xl text-sm leading-relaxed text-muted sm:text-[15px]">
                {t("home.description")}
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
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
                <Link
                  to="/calendar"
                  className="inline-flex items-center gap-1.5 px-2 font-mono text-[10px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
                >
                  {t("home.openCalendar")} <ChevronRight className="h-3 w-3" />
                </Link>
              </div>

              <div className="mt-9 grid max-w-2xl grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-4">
                <div className="bg-void/85 px-4 py-3.5 backdrop-blur-sm">
                  <CountUp to={20} suffix="队" className="font-display text-3xl font-bold leading-none text-ink" />
                  <div className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                    单场队伍上限
                  </div>
                </div>
                <div className="bg-void/85 px-4 py-3.5 backdrop-blur-sm">
                  <CountUp to={60} suffix="人" className="font-display text-3xl font-bold leading-none text-flare" />
                  <div className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                    选手席位
                  </div>
                </div>
                <div className="bg-void/85 px-4 py-3.5 backdrop-blur-sm">
                  <span className="font-display text-3xl font-bold leading-none text-ion">
                    &lt;
                    <CountUp to={1} suffix="s" className="font-display text-3xl font-bold leading-none text-ion" />
                  </span>
                  <div className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                    SSE 跳分延迟
                  </div>
                </div>
                <div className="bg-void/85 px-4 py-3.5 backdrop-blur-sm">
                  <CountUp to={0} suffix="次" className="font-display text-3xl font-bold leading-none text-ink" />
                  <div className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                    房间码外泄
                  </div>
                </div>
              </div>
            </div>

            <div className="col-span-12 lg:col-span-5">
              <div className="fx-float">
                <TiltCard max={6}>
                <div className="hud-frame clip-notch relative overflow-hidden border border-line/80 bg-panel/85 p-5 shadow-[0_50px_140px_-70px_var(--accent)] backdrop-blur-xl">
                  <div className="flex items-center justify-between gap-3">
                    <LiveDot
                      label={
                        ongoing ? (ongoing.status === "checkin" ? "CHECK-IN" : "LIVE OPS") : "STANDBY"
                      }
                    />
                    <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                      {ongoing ? `ROUND ${ongoing.roundsPlayed}/${ongoing.totalMatches}` : "AWAITING DROP"}
                    </span>
                  </div>

                  <div className="relative mt-4 h-32 overflow-hidden border border-line/60">
                    <img
                      src={ongoing?.coverUrl || open?.coverUrl || "/assets/covers/community-cup.jpg"}
                      alt=""
                      className="h-full w-full object-cover opacity-80"
                      loading="lazy"
                      decoding="async"
                      onError={(event) => {
                        event.currentTarget.style.display = "none";
                      }}
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/30 to-transparent" />
                    <div className="scanline absolute inset-0" />
                    <div className="absolute inset-x-0 bottom-0 p-3">
                      <div className="line-clamp-1 font-display text-lg font-bold text-ink">
                        {ongoing?.title ?? open?.title ?? "等待下一场赛事"}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                        {ongoing
                          ? formatDateTime(ongoing.startsAt)
                          : open
                            ? `报名中 · ${open.confirmedCount}/${open.maxTeams} 队`
                            : "赛程加载中"}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.22em] text-muted">
                    <span>TOP 3 / 实时积分</span>
                    <span className={stream.connected ? "text-ion" : "text-flare"}>
                      {stream.connected ? "SSE" : "POLL 30S"}
                    </span>
                  </div>

                  <div className="mt-2 divide-y divide-line/60 border border-line/60 bg-void/50">
                    {topRows.slice(0, 3).map((row) => (
                      <div key={row.teamId} className="flex items-center gap-3 px-3 py-2.5">
                        <span
                          className={cn(
                            "w-5 font-display text-base font-bold tabular-nums",
                            row.rank === 1
                              ? "text-flare"
                              : row.rank === 2
                                ? "text-ink"
                                : "text-muted",
                          )}
                        >
                          {row.rank}
                        </span>
                        <TeamLogo src={row.logoUrl} name={row.name} size="xs" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-display text-sm font-semibold text-ink">
                            {row.name}
                          </div>
                          <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted">
                            {row.tag} · {row.totalKills} KILLS
                          </div>
                        </div>
                        <div className="font-display text-lg font-bold tabular-nums text-ember">
                          {row.totalPoints}
                        </div>
                      </div>
                    ))}
                    {topRows.length === 0 ? (
                      <div className="px-3 py-7 text-center text-[11px] text-muted">
                        {ongoing ? "等待裁判录入第一局战绩…" : "当前没有进行中的赛事，先看看报名中的场次。"}
                      </div>
                    ) : null}
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-line/60 pt-3">
                    {ongoing ? (
                      <Link
                        to={`/tournaments/${ongoing.id}`}
                        className="inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.18em] text-ember hover:text-ember-soft"
                      >
                        查看实时战报 <ArrowUpRight className="h-3.5 w-3.5" />
                      </Link>
                    ) : open ? (
                      <Link
                        to={`/tournaments/${open.id}`}
                        className="inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.18em] text-ember hover:text-ember-soft"
                      >
                        立即报名 <ArrowUpRight className="h-3.5 w-3.5" />
                      </Link>
                    ) : (
                      <Link
                        to="/tournaments"
                        className="inline-flex items-center gap-1.5 font-display text-xs uppercase tracking-[0.18em] text-ember hover:text-ember-soft"
                      >
                        浏览赛事 <ArrowUpRight className="h-3.5 w-3.5" />
                      </Link>
                    )}
                    <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                      {ongoing ? `${ongoing.confirmedCount}/${ongoing.maxTeams} 队` : "20 队上限"}
                    </span>
                  </div>
                </div>
              </TiltCard>
              </div>
            </div>
          </div>

          {/* 遥测条 */}
          <div className="mt-9 grid grid-cols-2 gap-px border border-line/50 bg-line/30 sm:grid-cols-4">
            <div className="flex items-center gap-3 bg-void/55 px-4 py-3 backdrop-blur-sm">
              <Radio className="h-4 w-4 shrink-0 text-ember" />
              <div className="min-w-0">
                <div className="font-display text-lg font-bold leading-none text-ink tabular-nums">
                  {playingCount}
                </div>
                <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                  进行中赛事
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 bg-void/55 px-4 py-3 backdrop-blur-sm">
              <Trophy className="h-4 w-4 shrink-0 text-flare" />
              <div className="min-w-0">
                <div className="font-display text-lg font-bold leading-none text-ink tabular-nums">
                  {registeringCount}
                </div>
                <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                  开放报名
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 bg-void/55 px-4 py-3 backdrop-blur-sm">
              <CalendarDays className="h-4 w-4 shrink-0 text-ion" />
              <div className="min-w-0">
                <div className="font-display text-lg font-bold leading-none text-ink tabular-nums">
                  {calendar?.items.length ?? 0}
                </div>
                <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                  已排期事件
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 bg-void/55 px-4 py-3 backdrop-blur-sm">
              <Clock3 className="h-4 w-4 shrink-0 text-muted" />
              <div className="min-w-0">
                <LiveCountdown
                  iso={nextEventAt}
                  className="block font-display text-lg font-bold leading-none text-ink"
                />
                <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                  距下一场开赛
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 02 · LIVE OPS */}
      <section className="cv-auto">
        <SectionTitle
          index="02 / LIVE OPS"
          title={t("home.liveOps")}
          hint="进行中的赛事、实时积分榜与最近一局跳分，都在同一屏里。"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              全部赛事 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        <div className="grid grid-cols-12 gap-5">
          <div className="col-span-12 lg:col-span-8">
            {isLoading ? (
              <Skeleton className="h-[460px] w-full" />
            ) : ongoing ? (
              <Link
                to={`/tournaments/${ongoing.id}`}
                className="group relative block h-full min-h-[460px] overflow-hidden border border-line/80 bg-panel"
              >
                <img
                  src={ongoing.coverUrl || "/assets/covers/community-cup.jpg"}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover opacity-70 transition-transform duration-[900ms] group-hover:scale-[1.04]"
                  loading="lazy"
                  decoding="async"
                  onError={(event) => {
                    event.currentTarget.style.display = "none";
                  }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-void via-void/55 to-void/10" />
                <div className="fx-grain absolute inset-0" />
                <div className="scanline absolute inset-0" />

                <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="ember">
                      {ongoing.status === "checkin" ? "签到进行中" : "比赛进行中"}
                    </Badge>
                    <Badge tone={ongoing.format === "match_point" ? "flare" : "ion"}>
                      {formatLabel(ongoing.format)}
                    </Badge>
                  </div>
                  <LiveDot label="LIVE" />
                </div>

                <div className="absolute inset-x-0 bottom-0 p-5 sm:p-6">
                  <div className="max-w-2xl">
                    <h3 className="font-display text-3xl font-bold leading-tight text-ink sm:text-4xl">
                      {ongoing.title}
                    </h3>
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted">
                      {ongoing.description}
                    </p>
                  </div>

                  <div className="mt-5 grid grid-cols-2 gap-px border border-line/60 bg-line/30 sm:grid-cols-4">
                    <div className="bg-void/70 px-3 py-2.5">
                      <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
                        已打局数
                      </div>
                      <div className="mt-1 font-display text-lg font-bold text-ink tabular-nums">
                        {ongoing.roundsPlayed}/{ongoing.totalMatches}
                      </div>
                    </div>
                    <div className="bg-void/70 px-3 py-2.5">
                      <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
                        确认队伍
                      </div>
                      <div className="mt-1 font-display text-lg font-bold text-ink tabular-nums">
                        {ongoing.confirmedCount}/{ongoing.maxTeams}
                      </div>
                    </div>
                    <div className="bg-void/70 px-3 py-2.5">
                      <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
                        赛制
                      </div>
                      <div className="mt-1 truncate font-display text-lg font-bold text-flare">
                        {formatLabel(ongoing.format)}
                      </div>
                    </div>
                    <div className="bg-void/70 px-3 py-2.5">
                      <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
                        开赛时间
                      </div>
                      <div className="mt-1 truncate font-display text-lg font-bold text-ink">
                        {formatDateTime(ongoing.startsAt)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-ember">
                      进入赛事实时页 <ArrowRight className="h-4 w-4" />
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                      SSE STREAM · {stream.connected ? "CONNECTED" : "AUTO REFRESH 30S"}
                    </span>
                  </div>
                </div>
              </Link>
            ) : (
              <EmptyState
                title="当前没有进行中的赛事"
                description="下一场开赛时，这里会显示实时大图卡与跳分积分榜。先去赛事矩阵看看报名中的场次。"
                icon={<Radio className="h-8 w-8" />}
                action={
                  <Link to="/tournaments">
                    <Button variant="secondary" size="sm">
                      浏览赛事
                    </Button>
                  </Link>
                }
              />
            )}
          </div>

          <div className="col-span-12 lg:col-span-4">
            <div className="flex h-full flex-col border border-line/80 bg-panel/70">
              <div className="flex items-center justify-between border-b border-line/70 px-5 py-3">
                <span className="font-display text-sm uppercase tracking-[0.2em] text-ink">
                  实时积分榜
                </span>
                <span
                  className={cn(
                    "font-mono text-[10px] uppercase tracking-[0.2em]",
                    stream.connected ? "text-ion" : "text-muted",
                  )}
                >
                  {stream.connected ? "SSE LIVE" : "30S POLL"}
                </span>
              </div>

              <div className="flex-1 divide-y divide-line/60">
                {topRows.slice(0, 8).map((row) => (
                  <div key={row.teamId} className="flex items-center gap-3 px-5 py-2.5">
                    <span className="w-6 font-display text-lg font-bold text-muted tabular-nums">
                      {row.rank}
                    </span>
                    <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-display text-sm font-semibold text-ink">
                        {row.name}
                      </div>
                      <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                        {row.tag} · {row.totalKills} 击杀
                      </div>
                    </div>
                    {row.matchPointEligible ? <Badge tone="flare">MP</Badge> : null}
                    <div className="font-display text-xl font-bold text-ember tabular-nums">
                      {row.totalPoints}
                    </div>
                  </div>
                ))}
                {topRows.length === 0 ? (
                  <div className="flex h-full min-h-40 items-center justify-center px-6 text-center text-xs text-muted">
                    {ongoing ? "等待裁判录入本局战绩…" : "暂无进行中的赛事"}
                  </div>
                ) : null}
              </div>

              <div className="border-t border-line/70 px-5 py-3 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                {ongoing
                  ? ongoing.format === "match_point"
                    ? `赛点门槛 ${ongoing.matchPointThreshold} 分 · 达标后吃鸡夺冠`
                    : `共 ${ongoing.totalMatches} 局 · 总分最高者夺冠`
                  : "20 队 · ALGS 计分引擎"}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 03 · TOURNAMENT MATRIX */}
      <section className="cv-auto">
        <SectionTitle
          index="03 / TOURNAMENT MATRIX"
          title="赛事矩阵"
          hint="进行中、报名中、即将开赛——按状态自动排位。"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              查看全部 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        {isLoading ? (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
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
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {matrix.map((tournament) => (
              <TournamentCard key={tournament.id} tournament={tournament} />
            ))}
          </div>
        ) : (
          <EmptyState
            title="赛事矩阵暂时空仓"
            description="管理员正在筹备下一场社区赛，先去自由人大厅把队伍凑齐。"
            icon={<Swords className="h-8 w-8" />}
            action={
              <Link to="/lft">
                <Button variant="secondary" size="sm">
                  去自由人大厅
                </Button>
              </Link>
            }
          />
        )}

        <div className="mt-5 grid gap-4 md:grid-cols-3">
          <div className="flex items-start gap-3 border border-line/70 bg-panel/40 px-4 py-3">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div>
              <div className="font-display text-sm text-ink">名额原子锁</div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                20 个正选槽位由 Lua 脚本一次扣减，高并发下也不会超卖。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 border border-line/70 bg-panel/40 px-4 py-3">
            <ListOrdered className="mt-0.5 h-4 w-4 shrink-0 text-flare" />
            <div>
              <div className="font-display text-sm text-ink">候补自动递补</div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                候补队列实时排序，有人放弃名额时按顺位自动转正。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 border border-line/70 bg-panel/40 px-4 py-3">
            <Gauge className="mt-0.5 h-4 w-4 shrink-0 text-ion" />
            <div>
              <div className="font-display text-sm text-ink">赛点实时判定</div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                赛点制达标即亮 MP 标记，吃鸡瞬间冻结积分榜并产出冠军。
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 04 · CALENDAR */}
      <section className="cv-auto">
        <SectionTitle
          index="04 / BATTLE CALENDAR"
          title="赛程日历"
          hint="签到、开赛、对局——最近 5 个关键节点，一眼看完。"
          action={
            <Link
              to="/calendar"
              className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              打开作战日历 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {calendarLoading
            ? Array.from({ length: 5 }).map((_, index) => (
                <Skeleton key={index} className="h-[132px] w-full" />
              ))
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
                        <span className="mt-1 block font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
                          {parts.month} · {parts.weekday}
                        </span>
                      </div>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </div>
                    <div>
                      <div className="line-clamp-2 font-display text-sm font-semibold leading-snug text-ink">
                        {event.title}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.14em] text-muted">
                        <Clock3 className="h-2.5 w-2.5" />
                        {event.allDay ? "全天" : parts.time} · {event.tournamentTitle}
                      </div>
                    </div>
                  </Link>
                );
              })}

          {!calendarLoading && events.length === 0 ? (
            <div className="col-span-2 flex min-h-[132px] items-center justify-center border border-dashed border-line/70 bg-panel/30 px-4 text-center text-[11px] text-muted sm:col-span-2 xl:col-span-5">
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
              <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.18em] text-muted">
                签到 / 开赛 / 对局
              </div>
            </div>
            <span className="inline-flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.2em] text-ember">
              进入 <ArrowRight className="h-3 w-3" />
            </span>
          </Link>
        </div>
      </section>

      {/* 05 · LEGENDS */}
      <section className="cv-auto relative -mx-4 overflow-hidden border-y border-line/60 sm:-mx-6 lg:-mx-10">
        <img
          src="/assets/covers/legends-lineup.jpg"
          alt="五名传奇列队"
          className="absolute inset-0 h-full w-full object-cover object-center opacity-45 [[data-mode=light]_&]:opacity-30"
          loading="lazy"
          decoding="async"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/30 [[data-mode=light]_&]:via-void/78" />
        <div className="absolute inset-0 bg-gradient-to-t from-void via-transparent to-void/60 [[data-mode=light]_&]:to-void/45" />
        <div className="scanline absolute inset-0" />

        <div className="relative mx-auto w-full max-w-[1680px] px-4 py-14 sm:px-6 lg:px-10 lg:py-16">
          <div className="grid grid-cols-12 gap-8">
            <div className="col-span-12 lg:col-span-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-ion">
                05 / LEGEND LINEUP
              </div>
              <h2 className="mt-2 font-display text-3xl font-bold uppercase leading-[1.02] text-ink sm:text-4xl">
                五大定位
                <br />
                <GradientText>一支完整小队</GradientText>
              </h2>
              <p className="mt-4 max-w-sm text-xs leading-relaxed text-muted">
                三个人上场，五个位置都得有人会。突击开团、游击切后、侦察喂信息、控制切圈、支援兜底——
                定位不是标签，是进圈前就分好的活。
              </p>
              <Link
                to="/lft"
                className="mt-6 inline-flex items-center gap-2 font-display text-xs uppercase tracking-[0.2em] text-ember transition-colors hover:text-ember-soft"
              >
                去自由人市场补位 <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="col-span-12 lg:col-span-8">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                {POSITIONS.map((position) => (
                  <div
                    key={position.key}
                    className="hud-frame clip-notch-sm border border-line/70 bg-void/75 p-4 backdrop-blur-sm transition-colors hover:border-ember/40"
                  >
                    <div className="font-display text-2xl leading-none text-ember">
                      {POSITION_ICONS[position.key]}
                    </div>
                    <div className="mt-2.5 font-display text-base font-bold text-ink">
                      {POSITION_LABELS[position.key]}
                    </div>
                    <div className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted">
                      {position.en}
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-muted">{position.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 06 · MODULES */}
      <section className="cv-auto [[data-skin=evo]_&]:bg-panel-2 [[data-skin=evo]_&]:py-8">
        <SectionTitle
          index="06 / SYSTEM MODULES"
          title="作战模块"
          hint="六个已经在跑的系统，撑起一场 20 队社区赛。"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              去赛事里验证 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {MODULES.map((module) => {
            const Icon = module.icon;
            return (
              <SpotlightCard key={module.title} className="hud-frame clip-notch-sm p-5">
                <div className="flex items-start justify-between gap-3">
                  <span className="flex h-10 w-10 items-center justify-center border border-line/80 bg-void/60 text-ember">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="font-mono text-[9px] uppercase tracking-[0.24em] text-muted">
                    {module.tag}
                  </span>
                </div>
                <h3 className="mt-4 font-display text-lg font-semibold text-ink">{module.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-muted">{module.desc}</p>
                <div className="mt-4 flex items-center gap-2 border-t border-line/60 pt-3 font-mono text-[9px] uppercase tracking-[0.16em] text-ember/80">
                  <span className="h-1 w-1 rounded-full bg-ember" />
                  {module.meta}
                </div>
              </SpotlightCard>
            );
          })}
        </div>
      </section>

      {/* 07 · FLOW */}
      <section className="cv-auto relative overflow-hidden border border-line/70 bg-panel/40 [[data-skin=evo]_&]:border-transparent [[data-skin=evo]_&]:bg-panel [[data-skin=ember]_&]:bg-panel/70 [border-radius:var(--radius-lg)]">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30" />
        <div className="relative grid grid-cols-12 gap-8 p-6 sm:p-10">
          <div className="col-span-12 lg:col-span-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-ion">
              07 / MATCH FLOW
            </div>
            <h2 className="mt-1 font-display text-3xl font-bold uppercase tracking-[0.04em] text-ink">
              从报名到冠军
            </h2>
            <p className="mt-3 text-xs leading-relaxed text-muted">
              四步走完整套流程，裁判只需要在最后一步录战绩。
            </p>

            {open ? (
              <div className="mt-5">
                <Link to={`/tournaments/${open.id}`}>
                  <Button>
                    报名 {open.title}
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <div className="mt-2.5 flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                  <span>
                    距开赛 <LiveCountdown iso={open.startsAt} className="text-flare" />
                  </span>
                  <span className="text-line">/</span>
                  <span>
                    {open.confirmedCount}/{open.maxTeams} 队
                  </span>
                </div>
              </div>
            ) : null}
          </div>

          <div className="col-span-12 lg:col-span-9">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {STEPS.map((step) => (
                <div key={step.index} className="relative border-t border-line pt-4">
                  <span className="absolute -top-px left-0 h-px w-12 bg-ember" />
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] tracking-[0.3em] text-ember">
                      {step.index}
                    </span>
                    <Zap className="h-3.5 w-3.5 text-line" />
                  </div>
                  <div className="mt-2 font-display text-xl font-bold tracking-[0.12em] text-ink">
                    {step.title}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-muted">{step.desc}</p>
                  <div className="mt-3 font-mono text-[9px] uppercase tracking-[0.18em] text-muted/70">
                    {step.meta}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="relative overflow-hidden border border-ember/25 bg-gradient-to-r from-ember/10 via-panel/40 to-transparent [[data-skin=evo]_&]:border-transparent [[data-skin=evo]_&]:bg-panel-2 [[data-skin=evo]_&]:bg-none [border-radius:var(--radius-lg)]">
        <Aurora className="absolute inset-0" intensity={0.45} />
        <div className="scanline absolute inset-0" />
        <div className="relative flex flex-col items-start justify-between gap-6 p-8 sm:p-10 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.3em] text-ember">
              <Sparkles className="h-3 w-3" /> READY TO DROP
            </div>
            <h2 className="mt-2 font-display text-3xl font-bold uppercase tracking-[0.03em] text-ink sm:text-4xl">
              今晚，你的三人小队该上场了
            </h2>
            <p className="mt-2 text-xs text-muted">
              建队、报名、签到、进房——四步，全部在浏览器里完成。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-4 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="h-3 w-3 text-ion" /> 社区赛 · 全平台
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Timer className="h-3 w-3 text-flare" /> 开赛前 30 分钟签到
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
            <Link to="/lft">
              <Button size="lg" variant="secondary">
                找队友
              </Button>
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
