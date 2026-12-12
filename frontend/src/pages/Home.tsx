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
import {
  formatNewsDay,
  newsCover,
  newsTags,
  type NewsListResponse,
} from "@/features/news/NewsCard";
import { api, qk } from "@/lib/api";
import {
  POSITION_ICONS,
  POSITION_LABELS,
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
    title: "20 队名额锁定",
    desc: "Redis Lua 脚本原子扣减，并发下不超卖。第 21 队自动落入候补队列，并显示实时排位。",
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
  { index: "02", title: "LOCK", desc: "队长提交报名，锁定 20 队名额；超出进入候补。", meta: "报名 · 名额锁定" },
  { index: "03", title: "CHECK-IN", desc: "T-30 签到通道开启，队长确认参赛；T-5 未签到自动让位。", meta: "签到 · 自动递补" },
  { index: "04", title: "DROP", desc: "拿到房间码进房开打，裁判录分，积分榜实时跳动。", meta: "进房 · 实时积分" },
];

const LEGEND_ICONS: Record<string, string> = {
  assault: "/assets/legends/bangaloreIcon.webp",
  skirmisher: "/assets/legends/wraithIcon.webp",
  recon: "/assets/legends/bloodhoundIcon.webp",
  controller: "/assets/legends/causticIcon.webp",
  support: "/assets/legends/lifelineIcon.webp",
};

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

function hideImage(event: SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.style.display = "none";
}

/** 图片 404 / 失效时换一张同批素材，别让整块版面塌成黑框（只回退一次）。 */
function withFallback(event: SyntheticEvent<HTMLImageElement>, fallback: string) {
  const image = event.currentTarget;
  if (image.dataset.fallback === "1") {
    image.style.display = "none";
    return;
  }
  image.dataset.fallback = "1";
  image.src = fallback;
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

const LOOP_NODES = ["建队", "报名", "签到", "进房", "计分", "夺冠"];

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
        <div className="algs-eyebrow">{eyebrow}</div>
        <h2 className="algs-block-title mt-2">{title}</h2>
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

/* --------------------------------------------------------------------------
 * 01 · HERO —— 左：eyebrow + 巨大字标 + 主张 + 双 CTA；右：featured 赛事卡
 * -------------------------------------------------------------------------- */
function ApexEditorialHero({ live }: { live: LiveProps }) {
  const { t } = useTranslation();
  const { ongoing, open, connected, playingCount, nextEventAt } = live;
  const featured = ongoing ?? open;
  const featuredHref = featured ? `/tournaments/${featured.id}` : "/tournaments";
  const stage = featured ? (ongoing ? "LIVE" : "OPEN") : "STANDBY";

  return (
    <section className="algs-hero algs-bleed -mt-8 overflow-hidden sm:-mt-10">
      <img
        src="/assets/algs/stage.webp"
        alt="ALGS 电竞舞台"
        className="skin-bg-media algs-hero-stage"
        loading="eager"
        fetchPriority="high"
        decoding="async"
        onError={hideImage}
      />
      <div className="algs-hero-fade" aria-hidden="true" />
      <div className="algs-hero-slant" aria-hidden="true" />
      <div className="algs-hero-slant-2" aria-hidden="true" />
      <img
        src="/assets/algs/left-legend.webp"
        alt=""
        aria-hidden="true"
        className="skin-bg-media algs-legend algs-legend-left hidden lg:block"
        loading="lazy"
        decoding="async"
        onError={hideImage}
      />
      <img
        src="/assets/algs/right-legend.webp"
        alt=""
        aria-hidden="true"
        className="skin-bg-media algs-legend algs-legend-right hidden lg:block"
        loading="lazy"
        decoding="async"
        onError={hideImage}
      />

      <div className="relative z-10 mx-auto w-full max-w-[1680px] px-4 pb-10 pt-12 sm:px-6 lg:px-10 lg:pb-14 lg:pt-16">
        <div className="grid grid-cols-12 items-end gap-y-8 gap-x-2 lg:gap-10">
          <div className="col-span-12 min-w-0 lg:col-span-7">
            <div className="algs-kicker">01 / {t("home.eyebrow")}</div>
            <h1 className="algs-wordmark mt-1">
              APEX<span>NEXUS</span>
            </h1>
            <div className="algs-subline">ALGS COMMUNITY SERIES · 20 SQUADS · 60 SEATS</div>

            <p className="mt-6 font-display text-[clamp(1.35rem,2.4vw,2rem)] font-semibold uppercase leading-[1.05] tracking-[0.02em] text-white">
              {t("home.title1")} · {t("home.title2")}
            </p>
            <p className="mt-3 max-w-xl text-[13px] leading-relaxed text-[#c3c9d4] sm:text-sm">
              {t("home.description")}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link to="/tournaments" className="algs-cta-primary">
                {t("home.ctaTournaments")}
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link to="/teams" className="algs-cta-ghost">
                {t("home.ctaTeams")}
              </Link>
              <Link
                to="/calendar"
                className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.24em] text-[#9aa3b2] transition-colors hover:text-white"
              >
                {t("home.openCalendar")} <ChevronRight className="h-3 w-3" />
              </Link>
            </div>
          </div>

          <div className="col-span-12 min-w-0 lg:col-span-5">
            <Link to={featuredHref} className="algs-feature group block">
              <div className="relative h-40 overflow-hidden border-b border-white/10 sm:h-44">
                <img
                  src={featured?.coverUrl || "/assets/algs/stage.webp"}
                  alt=""
                  className="h-full w-full object-cover opacity-85 transition-transform duration-500 group-hover:scale-[1.04]"
                  loading="lazy"
                  decoding="async"
                  onError={(event) => withFallback(event, "/assets/algs/stage.webp")}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />
                <div className="absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/85 via-black/40 to-transparent" />
                <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 px-3 py-2.5">
                  <span className="font-mono text-[11px] uppercase tracking-[0.3em] text-white/70">
                    FEATURED MATCH
                  </span>
                  <span className="inline-flex items-center gap-1.5 bg-ember px-2 py-0.5 font-mono text-[11px] uppercase tracking-[0.22em] text-white">
                    <span className="h-1 w-1 bg-white" aria-hidden="true" />
                    {stage}
                  </span>
                </div>
                <div className="absolute inset-x-0 bottom-0 px-3 pb-2.5">
                  <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-white/60">
                    {featured
                      ? featured.format === "match_point"
                        ? `ALGS MATCH POINT · 阈值 ${featured.matchPointThreshold}`
                        : "POINTS FORMAT"
                      : "NEXT UP"}
                  </div>
                </div>
              </div>

              <div className="px-4 py-4">
                <div className="font-display text-2xl font-bold uppercase leading-tight text-white">
                  {featured?.title ?? "等待下一场赛事"}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] uppercase tracking-[0.16em] text-white/60">
                  <span>{featured ? `${featured.confirmedCount}/${featured.maxTeams} SQUADS` : "20 SQUADS"}</span>
                  <span className="text-white/25">/</span>
                  <span className="tabular-nums">
                    {ongoing ? (
                      `${ongoing.roundsPlayed}/${ongoing.totalMatches} ROUNDS`
                    ) : (
                      <LiveCountdown iso={featured?.startsAt ?? nextEventAt} />
                    )}
                  </span>
                  <span className="text-white/25">/</span>
                  <span>{featured ? formatDateTime(featured.startsAt) : "TBA"}</span>
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
                  <span className="inline-flex items-center gap-1.5 font-display text-[12px] uppercase tracking-[0.2em] text-white">
                    {ongoing ? "查看实时战报" : open ? "立即报名" : "浏览赛事"}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </span>
                  <span className={cn("font-mono text-[11px] uppercase tracking-[0.2em]", connected ? "text-white/80" : "text-white/40")}>
                    {connected ? "SSE LIVE" : "POLL 30S"}
                  </span>
                </div>
              </div>
            </Link>
          </div>
        </div>

        {/* 底部 4 个数字条 */}
        <div className="mt-10 grid grid-cols-2 gap-px border-t border-white/15 pt-6 sm:grid-cols-4">
          {[
            { value: "20", unit: "SQUADS", label: "单场队伍上限" },
            { value: "60", unit: "SEATS", label: "选手席位" },
            { value: String(playingCount), unit: "LIVE", label: "进行中赛事" },
          ].map((item) => (
            <div key={item.unit} className="pr-4">
              <div className="flex items-baseline gap-1.5">
                <span className="font-display text-4xl font-bold leading-none text-white tabular-nums">
                  {item.value}
                </span>
                <span className="font-mono text-[11px] uppercase tracking-[0.24em] text-[#9aa3b2]">{item.unit}</span>
              </div>
              <div className="mt-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-white/45">{item.label}</div>
            </div>
          ))}
          <div className="pr-4">
            <div className="whitespace-nowrap font-display text-3xl font-bold leading-none text-white tabular-nums">
              <LiveCountdown iso={nextEventAt} />
            </div>
            <div className="mt-1.5 font-mono text-[11px] uppercase tracking-[0.2em] text-white/45">NEXT DROP · 距下一场</div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------
 * 02 · COMPETE —— 三栏：赛程 / 赛制 / 报名 + 大号 REGISTER CTA
 * -------------------------------------------------------------------------- */
function ApexCompete({ live }: { live: LiveProps }) {
  const { open, ongoing } = live;
  const subject = open ?? ongoing;
  const format = subject?.format ?? "match_point";

  return (
    <section className="algs-block py-14 lg:py-20">
      <SectionHead
        eyebrow="02 / COMPETE"
        title="COMPETE"
        hint="赛程、赛制与报名信息。"
        action={<ArrowLink to="/tournaments">赛事矩阵</ArrowLink>}
      />

      <div className="algs-divide-x grid grid-cols-1 lg:grid-cols-3">
        <div className="py-6 lg:pr-8">
          <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted">SCHEDULE / 赛程</div>
          <dl className="mt-4 space-y-2.5">
            <SpecRow label="签到开启" value="T-30 分钟" />
            <SpecRow label="签到截止" value="T-5 分钟" />
            <SpecRow label="单场局数" value={`${subject?.totalMatches ?? 10} 局`} />
            <SpecRow label="开赛时间" value={subject ? formatDateTime(subject.startsAt) : "待定"} />
          </dl>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            未在截止前签到的正选自动失去资格，候补按顺位实时转正，不需要人工点名单。
          </p>
        </div>

        <div className="py-6 lg:px-8">
          <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted">FORMAT / 赛制</div>
          <dl className="mt-4 space-y-2.5">
            <SpecRow label="计分" value="ALGS 名次分 + 击杀分" />
            <SpecRow
              label="模式"
              value={format === "match_point" ? `赛点制 · 阈值 ${subject?.matchPointThreshold ?? 50}` : "常规积分制"}
            />
            <SpecRow
              label="击杀上限"
              value={subject && subject.killsCapPerMatch > 0 ? `${subject.killsCapPerMatch} / 局` : "不限"}
            />
            <SpecRow label="同分判序" value="最佳单局 → 顺位" />
          </dl>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            赛点制达标即亮 MP，吃鸡瞬间冻结积分榜并产出冠军；常规积分制则打完所有局按总分排名。
          </p>
        </div>

        <div className="py-6 lg:pl-8">
          <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted">REGISTER / 报名</div>
          <dl className="mt-4 space-y-2.5">
            <SpecRow
              label="正选名额"
              value={subject ? `${subject.confirmedCount} / ${subject.maxTeams} 队` : "20 队"}
            />
            <SpecRow label="候补队列" value={subject ? `${subject.waitlistCount} 队` : "0 队"} />
            <SpecRow label="队伍规模" value="3 主力 + 1 替补" />
            <SpecRow label="流程" value="建队 → 报名 → 签到 → 进房" />
          </dl>
          <p className="mt-3 text-[13px] leading-relaxed text-muted">
            房间码只对已确认且已签到的队伍成员可见，外泄路径在源头就被堵死。
          </p>
        </div>
      </div>

      <div className="mt-10 flex flex-col gap-6 border-t border-line pt-8 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="algs-eyebrow">REGISTRATION WINDOW</div>
          <div className="mt-2 font-display text-[clamp(2.6rem,7vw,5rem)] font-bold uppercase leading-[0.84] text-ink">
            REGISTER
          </div>
          <p className="mt-2 max-w-md text-[13px] leading-relaxed text-muted">
            {open
              ? `${open.title} 正在接受报名，${open.confirmedCount}/${open.maxTeams} 个正选名额被占，超出自动进入候补。`
              : "当前没有开放报名的场次。"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link to={open ? `/tournaments/${open.id}` : "/tournaments"} className="algs-cta-primary">
            报名 / 查看场次
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link to="/teams" className="algs-cta-ghost">
            先建队
          </Link>
        </div>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------
 * 03 · SCHEDULE —— 行式赛程表 + 右侧舞台大图 + 最近节点
 * -------------------------------------------------------------------------- */
function ApexSchedule({
  schedule,
  events,
  isLoading,
  calendarLoading,
}: {
  schedule: TournamentView[];
  events: CalendarEvent[];
  isLoading: boolean;
  calendarLoading: boolean;
}) {
  return (
    <section className="algs-block py-14 lg:py-20">
      <SectionHead
        eyebrow="03 / SCHEDULE"
        title="SCHEDULE"
        hint="按状态排序，名额实时更新。"
        action={<ArrowLink to="/calendar">作战日历</ArrowLink>}
      />

      <div className="grid grid-cols-12 gap-y-8 gap-x-2 lg:gap-8">
        <div className="col-span-12 min-w-0 lg:col-span-8">
          <div className="overflow-x-auto">
            <table className="algs-table min-w-[560px]">
              <thead>
                <tr>
                  <th className="w-[130px]">时间</th>
                  <th>赛事</th>
                  <th className="w-[110px]">状态</th>
                  <th className="w-[90px] text-right">名额</th>
                </tr>
              </thead>
              <tbody>
                {isLoading
                  ? Array.from({ length: 4 }).map((_, index) => (
                      <tr key={`schedule-skeleton-${index}`}>
                        <td colSpan={4}>
                          <Skeleton className="h-6 w-full" />
                        </td>
                      </tr>
                    ))
                  : schedule.map((tournament) => {
                      const live = tournament.status === "ongoing" || tournament.status === "checkin";
                      return (
                        <tr key={tournament.id}>
                          <td className="is-num whitespace-nowrap text-[13px] text-muted">
                            {formatDateTime(tournament.startsAt)}
                          </td>
                          <td>
                            <Link to={`/tournaments/${tournament.id}`} className="group inline-flex flex-wrap items-baseline gap-2">
                              <span className="font-display text-[15px] font-semibold text-ink transition-colors group-hover:text-ember">
                                {tournament.title}
                              </span>
                              <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                                {formatLabel(tournament.format)}
                              </span>
                            </Link>
                          </td>
                          <td>
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.16em]",
                                live ? "text-ember" : "text-muted",
                              )}
                            >
                              {live ? <span className="h-1.5 w-1.5 bg-ember" aria-hidden="true" /> : null}
                              {statusLabel(tournament.status)}
                            </span>
                          </td>
                          <td className="is-num whitespace-nowrap text-right text-[13px]">
                            {tournament.confirmedCount}
                            <span className="text-muted">/{tournament.maxTeams}</span>
                          </td>
                        </tr>
                      );
                    })}
                {!isLoading && schedule.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-[13px] text-muted">
                      赛程空仓，管理员正在筹备下一场社区赛。
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className="mt-7 border-t border-line pt-4">
            <div className="flex items-center justify-between gap-3">
              <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted">最近节点 / NEXT NODES</div>
              <ArrowLink to="/calendar">全部节点</ArrowLink>
            </div>
            <ul className="mt-3 divide-y divide-line/60">
              {calendarLoading
                ? Array.from({ length: 3 }).map((_, index) => (
                    <li key={`node-skeleton-${index}`} className="py-2.5">
                      <Skeleton className="h-4 w-2/3" />
                    </li>
                  ))
                : events.slice(0, 4).map((event) => {
                    const parts = dateParts(event.startsAt);
                    const meta = CAL_META[event.type];
                    return (
                      <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5">
                        <Link
                          to={`/tournaments/${event.tournamentId}`}
                          className="min-w-0 font-display text-[13px] font-semibold text-ink transition-colors hover:text-ember"
                        >
                          {event.title}
                        </Link>
                        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                          {parts.month} {parts.day} · {event.allDay ? "全天" : parts.time} · {meta.label}
                        </span>
                      </li>
                    );
                  })}
              {!calendarLoading && events.length === 0 ? (
                <li className="py-6 text-center text-[12px] text-muted">最近窗口内没有排期，打开作战日历切换月份。</li>
              ) : null}
            </ul>
          </div>
        </div>

        <div className="col-span-12 lg:col-span-4">
          <Link to="/tournaments" className="algs-on-media group relative block h-full min-h-[300px] overflow-hidden border border-line">
            <img
              src="/assets/algs/stage.webp"
              alt="ALGS 赛事舞台"
              className="absolute inset-0 h-full w-full object-cover opacity-70 transition-transform duration-500 group-hover:scale-[1.03]"
              loading="lazy"
              decoding="async"
              onError={hideImage}
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#050506] via-[#050506]/45 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-4">
              <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-white/60">ALGS STAGE</div>
              <div className="mt-1.5 font-display text-2xl font-bold uppercase leading-none text-white">
                SPLIT 1
                <br />
                DROP ZONE
              </div>
              <div className="mt-2 flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.18em] text-white/55">
                <span>20 SQUADS · 60 SEATS</span>
                <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-y-0.5" />
              </div>
            </div>
          </Link>
        </div>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------
 * 04 · STANDINGS —— 20 队行式榜单，前三红色
 * -------------------------------------------------------------------------- */
function ApexStandings({ live }: { live: LiveProps }) {
  const { rows, ongoing, connected } = live;

  return (
    <section className="algs-block py-14 lg:py-20">
      <SectionHead
        eyebrow="04 / STANDINGS"
        title="STANDINGS"
        hint="名次分 + 击杀分 + 赛点标记。"
        action={<ArrowLink to="/points">积分中心</ArrowLink>}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
        <span>{ongoing ? `${ongoing.title} · ${ongoing.roundsPlayed}/${ongoing.totalMatches} 局` : "20 队 · ALGS 计分引擎"}</span>
        <span className={connected ? "text-ember" : undefined}>{connected ? "SSE LIVE" : "30S POLL"}</span>
      </div>

      <div className="overflow-x-auto">
        <table className="algs-table min-w-[680px]">
          <thead>
            <tr>
              <th className="w-[64px]">#</th>
              <th>队伍</th>
              <th className="w-[80px] text-right">击杀</th>
              <th className="w-[70px] text-right">局数</th>
              <th className="w-[96px] text-right">最佳单局</th>
              <th className="w-[70px] text-right">赛点</th>
              <th className="w-[80px] text-right">积分</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 20).map((row) => {
              const top = row.rank <= 3;
              return (
                <tr key={row.teamId} className={cn(top && "is-top")}>
                  <td className={cn("is-num text-lg font-bold", top ? "text-ember" : "text-muted")}>
                    {String(row.rank).padStart(2, "0")}
                  </td>
                  <td>
                    <div className="flex items-center gap-3">
                      <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                      <div className="min-w-0">
                        <div
                          className={cn(
                            "truncate font-display text-[15px] font-semibold",
                            top ? "text-ember" : "text-ink",
                          )}
                        >
                          {row.name}
                        </div>
                        <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">{row.tag}</div>
                      </div>
                    </div>
                  </td>
                  <td className="is-num text-right text-[13px]">{row.totalKills}</td>
                  <td className="is-num text-right text-[13px] text-muted">{row.rounds}</td>
                  <td className="is-num text-right text-[13px] text-muted">{row.bestMatchPoints}</td>
                  <td className="text-right">
                    {row.matchPointEligible ? (
                      <span className="matchpoint-badge px-1.5 font-mono text-[11px] uppercase tracking-[0.14em]">
                        MP
                      </span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="is-num text-right text-lg font-bold text-ink">{row.totalPoints}</td>
                </tr>
              );
            })}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-[13px] text-muted">
                  {ongoing ? "等待裁判录入第一局战绩…" : "暂无进行中的赛事。"}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------
 * 05 · NEWS —— 两列大图卡
 * -------------------------------------------------------------------------- */
function ApexNews({ news }: { news: NewsPost[] }) {
  // 只展示真实资讯：以前这里会拼两条写死的示例卡片，清库后点进去是空页。
  const cards = news.slice(0, 2).map((post) => ({
    href: `/news/${post.slug}`,
    cover: newsCover(post),
    tag: newsTags(post)[0] ?? "NEWS",
    day: formatNewsDay(post.publishedAt ?? post.createdAt),
    title: post.title,
    summary: post.summary,
  }));

  return (
    <section className="algs-block py-14 lg:py-20">
      <div className="border-b border-line pb-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="algs-eyebrow">05 / NEWS</div>
            <h2 className="algs-block-title mt-2">NEWS</h2>
            <p className="mt-2.5 max-w-xl text-[13px] leading-relaxed text-muted">
              赛事公告、赛后复盘与社区动态。
            </p>
          </div>
          <div className="pb-1">
            <ArrowLink to="/news">全部资讯</ArrowLink>
          </div>
        </div>
      </div>

      {cards.length === 0 ? (
        <p className="mt-6 border border-line/70 bg-panel/40 px-4 py-8 text-center text-[13px] text-muted">
          暂无资讯。
        </p>
      ) : (
      <div className="mt-6 grid gap-6 md:grid-cols-2">
        {cards.map((card, index) => (
          <Link
            key={`${card.href}-${card.title}`}
            to={card.href}
            className="group block border border-line transition-colors hover:border-ember/50"
          >
            <div className="relative aspect-[16/9] overflow-hidden bg-panel-2">
              <img
                src={card.cover}
                alt=""
                className="h-full w-full object-cover opacity-90 transition-transform duration-500 group-hover:scale-[1.03]"
                loading="lazy"
                decoding="async"
                onError={(event) =>
                  withFallback(
                    event,
                    index === 0 ? "/assets/algs/champs.webp" : "/assets/covers/community-cup.webp",
                  )
                }
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#050506]/80 via-[#050506]/15 to-transparent" />
              <span className="algs-on-media absolute left-3 top-3 border border-white/25 bg-black/45 px-2 py-0.5 font-mono text-[11px] uppercase tracking-[0.24em] text-white/85">
                {card.tag}
              </span>
            </div>
            <div className="px-4 py-4">
              <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-ember">{card.day}</div>
              <h3 className="mt-2 font-display text-xl font-bold leading-snug text-ink sm:text-[1.4rem]">
                {card.title}
              </h3>
              <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">{card.summary}</p>
              <span className="mt-3 inline-flex items-center gap-1.5 font-display text-[12px] uppercase tracking-[0.2em] text-ember">
                阅读全文 <ArrowUpRight className="h-3.5 w-3.5" />
              </span>
            </div>
          </Link>
        ))}
      </div>
      )}
    </section>
  );
}

/* --------------------------------------------------------------------------
 * 06 · WHAT IS —— 左文右传奇图，讲社区赛闭环
 * -------------------------------------------------------------------------- */
function ApexWhatIs({ live }: { live: LiveProps }) {
  const { playingCount, registeringCount, eventCount } = live;

  return (
    <section className="algs-block py-14 lg:py-20">
      <div className="grid grid-cols-12 items-center gap-y-8 gap-x-2 lg:gap-12">
        <div className="col-span-12 lg:col-span-6">
          <div className="algs-eyebrow">06 / WHAT IS APEXNEXUS</div>
          <h2 className="algs-block-title mt-3">
            一个
            <br />
            社区赛闭环
          </h2>
          <p className="mt-5 max-w-xl text-[13px] leading-relaxed text-muted">
            社区赛的环节是报名、名额、签到、房间码、录分与冠军判定。ApexNexus
            把这些环节放进一套系统：名额不超卖，签到自动递补，房间码只发给签到过的队伍，裁判录完一局积分榜即时更新。
          </p>
          <ol className="mt-7 grid grid-cols-3 gap-px border-y border-line sm:grid-cols-6">
            {LOOP_NODES.map((node, index) => (
              <li key={node} className="px-2 py-3">
                <div className="font-mono text-[11px] tracking-[0.2em] text-ember">
                  {String(index + 1).padStart(2, "0")}
                </div>
                <div className="mt-1 font-display text-[13px] font-semibold uppercase tracking-[0.08em] text-ink">
                  {node}
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
            <span>进行中 {playingCount}</span>
            <span className="text-line">/</span>
            <span>报名中 {registeringCount}</span>
            <span className="text-line">/</span>
            <span>已排期 {eventCount}</span>
          </div>
          <Link
            to="/tournaments"
            className="mt-6 inline-flex items-center gap-2 font-display text-[13px] uppercase tracking-[0.2em] text-ember transition-colors hover:text-ember-soft"
          >
            查看赛事流程 <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="col-span-12 lg:col-span-6">
          <div className="relative overflow-hidden border border-line">
            <img
              src="/assets/covers/legends-lineup.webp"
              alt="五名传奇列队"
              className="h-full w-full object-cover opacity-90"
              loading="lazy"
              decoding="async"
              onError={hideImage}
            />
            <div className="absolute inset-0 bg-gradient-to-tr from-[#050506]/75 via-transparent to-transparent" />
            <div className="algs-on-media absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 px-4 py-3 font-mono text-[11px] uppercase tracking-[0.22em] text-white/70">
              <span>LEGEND LINEUP · 5 ROLES</span>
              <span>3 ON DROP</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------
 * 07 · SYSTEM —— 保留原有实用信息：模块 / 定位 / 流程 + 收尾 CTA
 * -------------------------------------------------------------------------- */
function ApexSystem() {
  return (
    <section className="algs-block py-14 lg:py-20">
      <SectionHead
        eyebrow="07 / SYSTEM"
        title="SYSTEM"
        hint="赛事、战队、积分、资讯、工具与反馈。"
        action={<ArrowLink to="/tools">工具箱</ArrowLink>}
      />

      <div className="grid gap-x-12 sm:grid-cols-2">
        {MODULES.map((module, index) => {
          const Icon = module.icon;
          return (
            <div key={module.title} className="flex gap-4 border-b border-line/70 py-5">
              <div className="flex w-8 shrink-0 flex-col items-start gap-2">
                <span className="font-mono text-[11px] tracking-[0.2em] text-ember">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <Icon className="h-4 w-4 text-muted" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-display text-[15px] font-semibold text-ink">{module.title}</span>
                  <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">{module.tag}</span>
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{module.desc}</p>
                <div className="mt-2 font-mono text-[11px] uppercase tracking-[0.16em] text-ember/80">{module.meta}</div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-12 border-t border-line pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.3em] text-muted">LEGEND LINEUP / 五大定位</div>
          <ArrowLink to="/hall?type=lfg">组队大厅</ArrowLink>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-6 sm:grid-cols-5">
          {POSITIONS.map((position) => (
            <div key={position.key}>
              <img
                src={LEGEND_ICONS[position.key]}
                alt=""
                className="h-10 w-10 object-contain object-left opacity-85"
                loading="lazy"
                decoding="async"
                onError={hideImage}
              />
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="font-display text-[14px] font-semibold text-ink">
                  {POSITION_LABELS[position.key]}
                </span>
                <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">{position.en}</span>
              </div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{position.desc}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-12 grid grid-cols-1 gap-px border-y border-line sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((step) => (
          <div key={step.index} className="px-0 py-4 sm:px-4">
            <div className="font-mono text-[11px] tracking-[0.3em] text-ember">{step.index}</div>
            <div className="mt-1.5 font-display text-xl font-bold uppercase tracking-[0.1em] text-ink">{step.title}</div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{step.desc}</p>
            <div className="mt-2 font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">{step.meta}</div>
          </div>
        ))}
      </div>

      <div className="mt-10 flex flex-col gap-6 border border-line bg-panel/40 p-6 sm:p-8 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="algs-eyebrow">READY TO DROP</div>
          <h3 className="mt-2 font-display text-2xl font-bold uppercase leading-tight text-ink sm:text-3xl">
            三人小队，从建队到进房
          </h3>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            建队、报名、签到、进房，四步都在浏览器内完成。
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="h-3 w-3 text-ember" /> 社区赛 · 全平台
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Timer className="h-3 w-3 text-muted" /> 开赛前 30 分钟签到
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link to="/register" className="algs-cta-primary">
            立即注册
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link to="/lft" className="algs-cta-ghost">
            找队友
          </Link>
        </div>
      </div>
    </section>
  );
}

/** APEX 皮肤整页装配 */
function ApexEditorial({
  seo,
  live,
  schedule,
  events,
  isLoading,
  calendarLoading,
  news,
}: EditorialProps) {
  return (
    <div className="algs-page">
      {seo}
      <ApexEditorialHero live={live} />
      <ApexCompete live={live} />
      <ApexSchedule schedule={schedule} events={events} isLoading={isLoading} calendarLoading={calendarLoading} />
      <ApexStandings live={live} />
      <ApexNews news={news} />
      <ApexWhatIs live={live} />
      <ApexSystem />
    </div>
  );
}

/* ==========================================================================
 * EMBER · 首屏：居中编辑式 + ribbon-field 主视觉 + 大圆角浮层（Top3 三列）
 * ========================================================================== */
function EmberHero({ live }: { live: LiveProps }) {
  const { t } = useTranslation();
  const { ongoing, open, rows, connected, playingCount, registeringCount, eventCount, nextEventAt } = live;
  const top = rows.slice(0, 3);
  const detail = focusLink(live);

  return (
    <section className="relative -mx-4 -mt-8 sm:-mx-6 sm:-mt-10 lg:-mx-10">
      <div className="absolute inset-0 overflow-hidden">
        <div className="ember-stage absolute inset-0" />
        <div className="ribbon-field ember-ribbon-hero" />
        <img
          src={ongoing?.coverUrl || "/assets/hero-arena.webp"}
          alt="三名传奇俯瞰峡谷竞技场"
          className="skin-bg-media absolute inset-0 h-full w-full object-cover opacity-25 [filter:sepia(0.2)_saturate(1.06)]"
          loading="eager"
          fetchPriority="high"
          decoding="async"
          onError={hideImage}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-void/65 via-void/85 to-void" />
        <Aurora className="absolute inset-0" intensity={0.85} />
        <Particles className="absolute inset-0" quantity={40} />
        <div className="fx-grain absolute inset-0" />
        <div className="scanline absolute inset-0" />
      </div>

      <div className="relative mx-auto w-full max-w-[1180px] px-4 pt-16 text-center sm:px-6 lg:px-10 lg:pt-20">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Badge tone="ember">{t("home.eyebrow")}</Badge>
          <Badge tone="ion">SSE 实时跳分</Badge>
          <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">
            SEASON LIVE / 20 队制
          </span>
        </div>

        <h1 className="mx-auto mt-6 max-w-4xl font-display text-[2.4rem] font-bold uppercase leading-[1.02] tracking-[-0.01em] text-ink sm:text-6xl xl:text-[4.6rem]">
          {t("home.title1")}
          <br />
          <GradientText className="[filter:drop-shadow(0_0_28px_var(--glow-1))]">{t("home.title2")}</GradientText>
        </h1>

        <p className="mx-auto mt-5 max-w-2xl text-sm leading-relaxed text-muted sm:text-base">
          {t("home.description")}
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link to="/tournaments">
            <Button size="lg" className="px-7">
              {t("home.ctaTournaments")}
              <ArrowRight className="h-4 w-4" />
            </Button>
          </Link>
          <Link to="/teams">
            <Button size="lg" variant="outline" className="px-7">
              {t("home.ctaTeams")}
            </Button>
          </Link>
          <Link
            to="/calendar"
            className="inline-flex items-center gap-1.5 px-2 font-mono text-[12px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
          >
            {t("home.openCalendar")} <ChevronRight className="h-3 w-3" />
          </Link>
        </div>

        <div className="mx-auto mt-10 grid max-w-3xl grid-cols-2 gap-px overflow-hidden border border-line/60 bg-line/40 [border-radius:var(--radius-lg)] sm:grid-cols-4">
          <div className="bg-void/70 px-4 py-4 backdrop-blur-sm">
            <CountUp to={20} suffix="队" className="font-display text-3xl font-bold leading-none text-ink" />
            <div className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              单场队伍上限
            </div>
          </div>
          <div className="bg-void/70 px-4 py-4 backdrop-blur-sm">
            <CountUp to={60} suffix="人" className="font-display text-3xl font-bold leading-none text-flare" />
            <div className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              选手席位
            </div>
          </div>
          <div className="bg-void/70 px-4 py-4 backdrop-blur-sm">
            <span className="font-display text-3xl font-bold leading-none text-ion">
              &lt;
              <CountUp to={1} suffix="s" className="font-display text-3xl font-bold leading-none text-ion" />
            </span>
            <div className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              SSE 跳分延迟
            </div>
          </div>
          <div className="bg-void/70 px-4 py-4 backdrop-blur-sm">
            <CountUp to={0} suffix="次" className="font-display text-3xl font-bold leading-none text-ink" />
            <div className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              房间码外泄
            </div>
          </div>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
          <span>进行中 {playingCount}</span>
          <span className="text-line">/</span>
          <span>开放报名 {registeringCount}</span>
          <span className="text-line">/</span>
          <span>已排期 {eventCount}</span>
          <span className="text-line">/</span>
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="h-3 w-3" />
            距下一场 <LiveCountdown iso={nextEventAt} className="text-flare" />
          </span>
        </div>
      </div>

      {/* 浮层：大圆角 + 横向三列 Top3 卡 */}
      <div className="relative z-10 mx-auto -mb-16 w-full max-w-[1180px] px-4 pt-10 sm:px-6 lg:px-10">
        <div className="ember-float-panel relative overflow-hidden p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <LiveDot
                label={ongoing ? (ongoing.status === "checkin" ? "CHECK-IN" : "LIVE OPS") : "STANDBY"}
              />
              <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
                {ongoing ? `ROUND ${ongoing.roundsPlayed}/${ongoing.totalMatches}` : "AWAITING DROP"}
              </span>
              <span className="hidden font-mono text-[12px] uppercase tracking-[0.2em] text-muted sm:inline">
                · {ongoing?.title ?? open?.title ?? "等待下一场赛事"}
              </span>
            </div>
            <span className={cn("font-mono text-[12px] uppercase tracking-[0.2em]", connected ? "text-ion" : "text-flare")}>
              {connected ? "SSE LIVE" : "POLL 30S"}
            </span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {top.map((row) => (
              <div
                key={row.teamId}
                className="flex items-center gap-3 border border-line/60 bg-void/40 px-4 py-3.5 [border-radius:20px]"
              >
                <span
                  className={cn(
                    "font-display text-2xl font-bold tabular-nums leading-none",
                    row.rank === 1 ? "text-flare" : row.rank === 2 ? "text-ink" : "text-muted",
                  )}
                >
                  {row.rank}
                </span>
                <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-sm font-semibold text-ink">{row.name}</div>
                  <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                    {row.tag} · {row.totalKills} KILLS
                  </div>
                </div>
                {row.matchPointEligible ? <Badge tone="flare">MP</Badge> : null}
                <div className="font-display text-xl font-bold tabular-nums text-ember">{row.totalPoints}</div>
              </div>
            ))}
            {top.length === 0 ? (
              <div className="flex min-h-[92px] items-center justify-center border border-line/50 bg-void/30 px-4 text-center text-[12px] leading-relaxed text-muted [border-radius:20px] sm:col-span-3">
                {ongoing ? "等待裁判录入第一局战绩…" : "当前没有进行中的赛事。"}
              </div>
            ) : null}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line/50 pt-3">
            <Link
              to={detail.href}
              className="inline-flex items-center gap-1.5 font-display text-sm uppercase tracking-[0.16em] text-ember transition-colors hover:text-ember-soft"
            >
              {detail.label} <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
              {ongoing
                ? `${ongoing.confirmedCount}/${ongoing.maxTeams} 队 · ${formatDateTime(ongoing.startsAt)}`
                : open
                  ? `报名中 · ${open.confirmedCount}/${open.maxTeams} 队`
                  : "20 队上限"}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ==========================================================================
 * EVO · 首屏：黑白蓝三平面 + 左侧超大标题 7 列 + 右侧数据面板 + 通栏条带
 * ========================================================================== */
function EvoHero({ live }: { live: LiveProps }) {
  const { t } = useTranslation();
  const { ongoing, open, rows, connected, playingCount, registeringCount, eventCount, nextEventAt } = live;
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
                EVO CUP
                <br />
                <span className="text-ember">玩家社区</span>
              </h1>

              {/*
                EVO 分站的副标题只做中性说明：主皮肤那句「20 支队伍 · 一个指挥中枢」
                是 ALGS 版式的主张，挂在 EVO 域名上就前后对不上了。
              */}
              <p className="mt-6 max-w-xl text-[13px] leading-relaxed text-muted sm:text-sm">
                Apex 英雄玩家的社区赛事平台：赛事、战队、积分与日历都在这里。
              </p>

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
                <span>EVO CUP · PLAYER COMMUNITY</span>
                <span className="hidden h-3 w-px bg-line sm:block" />
                <span>SSE 实时跳分</span>
                <span className="hidden h-3 w-px bg-line sm:block" />
                <Link to="/calendar" className="inline-flex items-center gap-1 text-ember hover:opacity-80">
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

              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <CountUp to={20} suffix="队" className="font-display text-3xl font-bold leading-none" />
                  <div className="mt-1 font-mono text-[12px] uppercase tracking-[0.18em] opacity-70">
                    单场队伍上限
                  </div>
                </div>
                <div>
                  <CountUp to={60} suffix="人" className="font-display text-3xl font-bold leading-none" />
                  <div className="mt-1 font-mono text-[12px] uppercase tracking-[0.18em] opacity-70">
                    选手席位
                  </div>
                </div>
                <div>
                  <span className="font-display text-3xl font-bold leading-none">
                    &lt;
                    <CountUp to={1} suffix="s" className="font-display text-3xl font-bold leading-none" />
                  </span>
                  <div className="mt-1 font-mono text-[12px] uppercase tracking-[0.18em] opacity-70">
                    SSE 跳分延迟
                  </div>
                </div>
                <div>
                  <CountUp to={0} suffix="次" className="font-display text-3xl font-bold leading-none" />
                  <div className="mt-1 font-mono text-[12px] uppercase tracking-[0.18em] opacity-70">
                    房间码外泄
                  </div>
                </div>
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

      {/* 平面三 · 通栏条带 + 蓝色横条 */}
      <div className="relative mt-8 h-[200px] overflow-hidden border-y border-line/70 sm:h-[240px]">
        <img
          src={ongoing?.coverUrl || "/assets/hero-arena.webp"}
          alt="三名传奇俯瞰峡谷竞技场"
          className="skin-bg-media h-full w-full object-cover opacity-80 grayscale-[0.4]"
          loading="eager"
          fetchPriority="high"
          decoding="async"
          onError={hideImage}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/35 to-transparent" />
        <Aurora className="absolute inset-0 opacity-20" intensity={0.4} />
        <div className="absolute inset-x-0 bottom-0 evo-plane-blue evo-slant-right [--evo-bevel:14px]">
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

function EmberLiveOps({ live }: { live: LiveProps }) {
  const { t } = useTranslation();
  const { isLoading, ongoing, rows, connected } = live;

  return (
    <section className=" pt-16">
      <SectionTitle
        index="02 / LIVE OPS"
        title={t("home.liveOps")}
        hint="进行中的赛事与实时积分榜。"
        action={liveOpsAction()}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="ember-showcase relative overflow-hidden">
          {isLoading ? (
            <Skeleton className="h-[420px] w-full" />
          ) : ongoing ? (
            <Link
              to={`/tournaments/${ongoing.id}`}
              className="group relative block h-full min-h-[420px] overflow-hidden"
            >
              <img
                src={ongoing.coverUrl || "/assets/covers/community-cup.webp"}
                alt=""
                className="skin-bg-media absolute inset-0 h-full w-full object-cover opacity-75 transition-transform duration-[900ms] group-hover:scale-[1.04]"
                loading="lazy"
                decoding="async"
                onError={hideImage}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-void via-void/50 to-void/5" />
              <div className="fx-grain absolute inset-0" />

              <div className="absolute inset-x-0 top-0 flex flex-wrap items-center justify-between gap-2 p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{ongoing.status === "checkin" ? "签到进行中" : "比赛进行中"}</Badge>
                  <Badge tone={ongoing.format === "match_point" ? "flare" : "ion"}>
                    {formatLabel(ongoing.format)}
                  </Badge>
                </div>
                <LiveDot label="LIVE" />
              </div>

              <div className="absolute inset-x-0 bottom-0 p-5 sm:p-6">
                <h3 className="font-display text-2xl font-bold leading-tight text-ink sm:text-3xl">
                  {ongoing.title}
                </h3>
                <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted">{ongoing.description}</p>

                <div className="mt-4 grid grid-cols-2 gap-2.5">
                  <div className="border border-line/50 bg-void/55 px-3 py-2 [border-radius:16px]">
                    <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">已打局数</div>
                    <div className="mt-0.5 font-display text-lg font-bold text-ink tabular-nums">
                      {ongoing.roundsPlayed}/{ongoing.totalMatches}
                    </div>
                  </div>
                  <div className="border border-line/50 bg-void/55 px-3 py-2 [border-radius:16px]">
                    <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">确认队伍</div>
                    <div className="mt-0.5 font-display text-lg font-bold text-ink tabular-nums">
                      {ongoing.confirmedCount}/{ongoing.maxTeams}
                    </div>
                  </div>
                  <div className="border border-line/50 bg-void/55 px-3 py-2 [border-radius:16px]">
                    <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">赛制</div>
                    <div className="mt-0.5 truncate font-display text-lg font-bold text-flare">
                      {formatLabel(ongoing.format)}
                    </div>
                  </div>
                  <div className="border border-line/50 bg-void/55 px-3 py-2 [border-radius:16px]">
                    <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">开赛时间</div>
                    <div className="mt-0.5 truncate font-display text-lg font-bold text-ink">
                      {formatDateTime(ongoing.startsAt)}
                    </div>
                  </div>
                </div>

                <span className="mt-4 inline-flex items-center gap-2 font-display text-sm uppercase tracking-[0.18em] text-ember">
                  进入赛事实时页 <ArrowRight className="h-4 w-4" />
                </span>
              </div>
            </Link>
          ) : (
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
          )}
        </div>

        <div className="ember-glass flex h-full flex-col overflow-hidden border border-line/70 bg-panel/85">
          <div className="flex items-center justify-between border-b border-line/60 px-5 py-4">
            <span className="font-display text-sm uppercase tracking-[0.22em] text-ink">实时积分榜</span>
            <span
              className={cn(
                "font-mono text-[12px] uppercase tracking-[0.2em]",
                connected ? "text-ion" : "text-muted",
              )}
            >
              {connected ? "SSE LIVE" : "30S POLL"}
            </span>
          </div>

          <div className="flex-1 divide-y divide-line/50">
            {rows.slice(0, 8).map((row) => (
              <div key={row.teamId} className="flex items-center gap-3 px-5 py-3">
                <span className="w-6 font-display text-xl font-bold text-muted tabular-nums">{row.rank}</span>
                <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-sm font-semibold text-ink">{row.name}</div>
                  <div className="font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                    {row.tag} · {row.totalKills} 击杀
                  </div>
                </div>
                {row.matchPointEligible ? <Badge tone="flare">MP</Badge> : null}
                <div className="font-display text-xl font-bold text-ember tabular-nums">{row.totalPoints}</div>
              </div>
            ))}
            {rows.length === 0 ? (
              <div className="flex min-h-40 items-center justify-center px-6 text-center text-xs text-muted">
                {ongoing ? "等待裁判录入本局战绩…" : "暂无进行中的赛事"}
              </div>
            ) : null}
          </div>

          <div className="border-t border-line/60 px-5 py-3.5 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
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
              <img
                src={ongoing.coverUrl || "/assets/covers/community-cup.webp"}
                alt=""
                className="absolute inset-0 h-full w-full object-cover opacity-70 grayscale-[0.35] transition-transform duration-[900ms] group-hover:scale-[1.03]"
                loading="lazy"
                decoding="async"
                onError={hideImage}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-void via-void/45 to-transparent" />

              <div className="absolute inset-x-0 top-0 flex flex-wrap items-center justify-between gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{ongoing.status === "checkin" ? "签到进行中" : "比赛进行中"}</Badge>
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
                  <span>队伍 {ongoing.confirmedCount}/{ongoing.maxTeams}</span>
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
  const skin = usePreferencesStore((state) => state.skin);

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
  const playingCount = tournaments.filter(
    (item) => item.status === "ongoing" || item.status === "checkin",
  ).length;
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

  /* ALGS 主皮肤：编辑式长页，独立于另外两套皮肤的版式 */
  if (skin === "apex") {
    return (
      <ApexEditorial
        seo={seo}
        live={live}
        schedule={schedule}
        events={events}
        isLoading={isLoading}
        calendarLoading={calendarLoading}
        news={news}
      />
    );
  }

  /* Ember 走 2 列排布，EVO 走平面条带，Apex 保持原有 3 列矩阵 */
  const magazine = skin === "ember";
  const flat = skin === "evo";
  const spotlightColor =
    skin === "ember"
      ? "rgba(255,197,107,0.16)"
      : skin === "evo"
        ? "rgba(107,152,242,0.16)"
        : "rgba(255,46,67,0.18)";

  const matrixGrid = cn(
    "grid gap-5",
    magazine ? "md:grid-cols-2" : "md:grid-cols-2 xl:grid-cols-3",
  );
  const calendarGrid = cn(
    "grid grid-cols-2 gap-3",
    magazine ? "xl:grid-cols-4" : "sm:grid-cols-3 xl:grid-cols-6",
  );
  const calendarEmpty = magazine ? "col-span-2 xl:col-span-3" : "col-span-2 sm:col-span-2 xl:col-span-5";
  const positionsGrid = cn(
    "grid gap-3",
    magazine ? "sm:grid-cols-2" : "sm:grid-cols-2 xl:grid-cols-5",
  );
  const modulesGrid = cn(
    "grid gap-4",
    magazine ? "sm:grid-cols-2" : "sm:grid-cols-2 xl:grid-cols-3",
  );
  const stepsGrid = cn(
    "grid gap-4",
    magazine ? "sm:grid-cols-2" : "sm:grid-cols-2 xl:grid-cols-4",
  );

  return (
    <div className="space-y-14 pb-6 lg:space-y-20">
      {seo}

      {/* 01 · HERO —— Ember 居中编辑式 / EVO 三平面 */}
      {skin === "ember" ? <EmberHero live={live} /> : <EvoHero live={live} />}

      {/* 02 · LIVE OPS */}
      {skin === "ember" ? <EmberLiveOps live={live} /> : <EvoLiveOps live={live} />}

      {/* 03 · TOURNAMENT MATRIX */}
      <section className={cn(flat && "border-y border-line/60 bg-panel/40 py-8")}>
        <SectionTitle
          index="03 / TOURNAMENT MATRIX"
          title="赛事矩阵"
          hint="进行中、报名中、即将开赛——按状态自动排位。"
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
            // EVO 下组队大厅是隐藏模块：这里再挂一个「去自由人大厅」只会点回首页
            action={
              flat ? undefined : (
                <Link to="/lft">
                  <Button variant="secondary" size="sm">
                    去自由人大厅
                  </Button>
                </Link>
              )
            }
          />
        )}

        <div className={cn("mt-5 grid gap-4", magazine ? "md:grid-cols-2" : "md:grid-cols-3")}>
          <div className="flex items-start gap-3 border border-line/70 bg-panel/40 px-4 py-3">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-ember" />
            <div>
              <div className="font-display text-sm text-ink">名额原子锁</div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                20 个正选槽位由 Lua 脚本一次扣减，高并发下也不会超卖。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 border border-line/70 bg-panel/40 px-4 py-3">
            <ListOrdered className="mt-0.5 h-4 w-4 shrink-0 text-flare" />
            <div>
              <div className="font-display text-sm text-ink">候补自动递补</div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                候补队列实时排序，有人放弃名额时按顺位自动转正。
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3 border border-line/70 bg-panel/40 px-4 py-3">
            <Gauge className="mt-0.5 h-4 w-4 shrink-0 text-ion" />
            <div>
              <div className="font-display text-sm text-ink">赛点实时判定</div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">
                赛点制达标即亮 MP 标记，吃鸡瞬间冻结积分榜并产出冠军。
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 04 · CALENDAR */}
      <section className="">
        <SectionTitle
          index="04 / BATTLE CALENDAR"
          title="赛程日历"
          hint="最近 5 个关键节点。"
          action={
            <Link
              to="/calendar"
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
                签到 / 开赛 / 对局
              </div>
            </div>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.2em] text-ember">
              进入 <ArrowRight className="h-3 w-3" />
            </span>
          </Link>
        </div>
      </section>

      {/* 05 · LEGENDS */}
      <section className=" relative -mx-4 overflow-hidden border-y border-line/60 sm:-mx-6 lg:-mx-10">
        <img
          src="/assets/covers/legends-lineup.webp"
          alt="五名传奇列队"
          className="absolute inset-0 h-full w-full object-cover object-center opacity-45 [[data-mode=light]_&]:opacity-30"
          loading="lazy"
          decoding="async"
          onError={hideImage}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/30 [[data-mode=light]_&]:via-void/78" />
        <div className="absolute inset-0 bg-gradient-to-t from-void via-transparent to-void/60 [[data-mode=light]_&]:to-void/45" />
        <div className="scanline absolute inset-0" />

        <div className="relative mx-auto w-full max-w-[1680px] px-4 py-14 sm:px-6 lg:px-10 lg:py-16">
          <div className="grid grid-cols-12 gap-y-8 gap-x-2 lg:gap-8">
            <div className={cn("col-span-12 min-w-0", magazine ? "lg:col-span-5" : "lg:col-span-4")}>
              <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ion">
                05 / LEGEND LINEUP
              </div>
              <h2 className="mt-2 font-display text-3xl font-bold uppercase leading-[1.02] text-ink sm:text-4xl">
                五大定位
                <br />
                <GradientText>一支完整小队</GradientText>
              </h2>
              <p className="mt-4 max-w-sm text-xs leading-relaxed text-muted">
                三个人上场，五个位置各司其职：突击开团、游击切后、侦察喂信息、控制切圈、支援兜底。
              </p>
              {/* 组队大厅（含「找队友」入口）在 EVO 分站是隐藏模块，链接直接不渲染 */}
              {flat ? null : (
                <Link
                  to="/hall?type=lfg"
                  className="mt-6 inline-flex items-center gap-2 font-display text-xs uppercase tracking-[0.2em] text-ember transition-colors hover:text-ember-soft"
                >
                  去组队大厅补位 <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>

            <div className={cn("col-span-12", magazine ? "lg:col-span-7" : "lg:col-span-8")}>
              <div className={positionsGrid}>
                {POSITIONS.map((position) => (
                  <div
                    key={position.key}
                    className="hud-frame clip-notch-sm border border-line/70 bg-void/75 p-4 backdrop-blur-sm transition-colors hover:border-ember/40"
                  >
                    <img
                      src={LEGEND_ICONS[position.key]}
                      alt=""
                      loading="lazy"
                      className="mb-2 h-16 w-16 object-contain object-left opacity-90"
                    />
                    <div className="font-display text-2xl leading-none text-ember">
                      {POSITION_ICONS[position.key]}
                    </div>
                    <div className="mt-2.5 font-display text-base font-bold text-ink">
                      {POSITION_LABELS[position.key]}
                    </div>
                    <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                      {position.en}
                    </div>
                    <p className="mt-2 text-[13px] leading-relaxed text-muted">{position.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 06 · MODULES */}
      <section className={cn(flat && "border-y border-line/60 bg-panel-2 py-8")}>
        <SectionTitle
          index="06 / SYSTEM MODULES"
          title="作战模块"
          hint="赛事、战队、积分、资讯、工具与反馈。"
          action={
            <Link
              to="/tournaments"
              className="inline-flex items-center gap-1 font-mono text-[12px] uppercase tracking-[0.2em] text-muted transition-colors hover:text-ember"
            >
              去赛事里验证 <ChevronRight className="h-3 w-3" />
            </Link>
          }
        />

        <div className={modulesGrid}>
          {MODULES.map((module) => {
            const Icon = module.icon;
            return (
              <SpotlightCard
                key={module.title}
                className="hud-frame clip-notch-sm p-5"
                spotlightColor={spotlightColor}
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="flex h-10 w-10 items-center justify-center border border-line/80 bg-void/60 text-ember">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
                    {module.tag}
                  </span>
                </div>
                <h3 className="mt-4 font-display text-lg font-semibold text-ink">{module.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-muted">{module.desc}</p>
                <div className="mt-4 flex items-center gap-2 border-t border-line/60 pt-3 font-mono text-[11px] uppercase tracking-[0.16em] text-ember/80">
                  <span className="h-1 w-1 rounded-full bg-ember" />
                  {module.meta}
                </div>
              </SpotlightCard>
            );
          })}
        </div>
      </section>

      {/* 07 · FLOW */}
      <section
        className={cn(
          "relative overflow-hidden border border-line/70 bg-panel/40 [border-radius:var(--radius-lg)]",
          flat ? "border-transparent bg-panel" : magazine ? "bg-panel/70" : "",
        )}
      >
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30" />
        <div className="relative grid grid-cols-12 gap-y-8 gap-x-2 p-6 sm:p-10 lg:gap-8">
          <div className={cn("col-span-12", magazine ? "lg:col-span-5" : "lg:col-span-3")}>
            <div className="font-mono text-[12px] uppercase tracking-[0.3em] text-ion">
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
                <div className="mt-2.5 flex flex-wrap items-center gap-2 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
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

          <div className={cn("col-span-12", magazine ? "lg:col-span-7" : "lg:col-span-9")}>
            <div className={stepsGrid}>
              {STEPS.map((step) => (
                <div key={step.index} className="relative border-t border-line pt-4">
                  <span className="absolute -top-px left-0 h-px w-12 bg-ember" />
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[12px] tracking-[0.3em] text-ember">
                      {step.index}
                    </span>
                    <Zap className="h-3.5 w-3.5 text-line" />
                  </div>
                  <div className="mt-2 font-display text-xl font-bold tracking-[0.12em] text-ink">
                    {step.title}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-muted">{step.desc}</p>
                  <div className="mt-3 font-mono text-[11px] uppercase tracking-[0.18em] text-muted/70">
                    {step.meta}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section
        className={cn(
          "relative overflow-hidden border border-ember/25 bg-gradient-to-r from-ember/10 via-panel/40 to-transparent [border-radius:var(--radius-lg)]",
          flat ? "border-transparent bg-panel-2 bg-none" : "",
        )}
      >
        <Aurora className="absolute inset-0" intensity={0.45} />
        <div className="scanline absolute inset-0" />
        <div className="relative flex flex-col items-start justify-between gap-6 p-8 sm:p-10 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.3em] text-ember">
              <Sparkles className="h-3 w-3" /> READY TO DROP
            </div>
            <h2 className="mt-2 font-display text-3xl font-bold uppercase tracking-[0.03em] text-ink sm:text-4xl">
              三人小队，从建队到进房
            </h2>
            <p className="mt-2 text-xs text-muted">
              建队、报名、签到、进房，四步都在浏览器内完成。
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-4 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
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
            {/* 「找队友」最终落到组队大厅，EVO 下那个模块不存在，按钮留着只能把人送回首页 */}
            {flat ? null : (
              <Link to="/lft">
                <Button size="lg" variant="secondary">
                  找队友
                </Button>
              </Link>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
