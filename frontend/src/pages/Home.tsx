import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  ChevronRight,
  KeyRound,
  ListOrdered,
  Radio,
  ShieldCheck,
  Timer,
  Trophy,
  Users2,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/misc";
import { TeamLogo } from "@/components/hud";
import { TournamentCard } from "@/components/TournamentCard";
import { api, qk } from "@/lib/api";
import { countdown, formatDateTime, formatLabel } from "@/lib/format";
import type { StandingsView, TournamentView } from "@/lib/types";

const MODULES = [
  {
    icon: Users2,
    title: "三人小队与邀请码",
    desc: "队长一键建队生成 6 位邀请码，3 名主力 + 1 名替补的槽位管理，自由人大厅按定位与段位筛选。",
  },
  {
    icon: ShieldCheck,
    title: "20 队原子名额",
    desc: "Redis Lua 脚本原子扣减，高并发抢位不超卖。第 21 队自动落入候补队列并显示实时排位。",
  },
  {
    icon: Timer,
    title: "自动签到与递补",
    desc: "开赛前 30 分钟自动开签到，前 5 分钟未签到正选自动失去资格，候补按顺序转正。",
  },
  {
    icon: KeyRound,
    title: "房间码保险箱",
    desc: "自定义房间密码只对 CONFIRMED + CHECKED_IN 的队伍成员可见，从源头杜绝外泄。",
  },
  {
    icon: Trophy,
    title: "ALGS 计分引擎",
    desc: "官方名次分表 + 击杀分 + 同分顺位 + 赛点制，后台可自定义分表与单局击杀上限。",
  },
  {
    icon: Radio,
    title: "SSE 实时跳分",
    desc: "裁判录入战绩后，所有前端积分榜通过 SSE 免刷新更新，赛点达标瞬间亮灯。",
  },
];

const STEPS = [
  { index: "01", title: "BUILD", desc: "创建三人小队，拉满主力位，拿到专属邀请码。" },
  { index: "02", title: "LOCK", desc: "队长提交报名，原子抢占 20 队名额；超出进入候补。" },
  { index: "03", title: "CHECK-IN", desc: "T-30 签到通道开启，队长确认参赛；T-5 未签到自动让位。" },
  { index: "04", title: "DROP", desc: "拿到房间码进房开打，裁判录分，积分榜实时跳动。" },
];

export default function Home() {
  const { data: listData, isLoading } = useQuery({
    queryKey: qk.tournaments(),
    queryFn: () => api.get<{ items: TournamentView[] }>("/tournaments"),
  });

  const tournaments = listData?.items ?? [];
  const ongoing = tournaments.find((item) => item.status === "ongoing" || item.status === "checkin");
  const open = tournaments.find((item) => item.status === "registering");

  const { data: standings } = useQuery({
    queryKey: qk.standings(ongoing?.id ?? "none"),
    queryFn: () => api.get<StandingsView>(`/tournaments/${ongoing!.id}/standings`),
    enabled: Boolean(ongoing),
    refetchInterval: 30000,
  });

  const upcoming = tournaments
    .filter((item) => item.id !== ongoing?.id)
    .slice(0, 3);

  return (
    <div className="space-y-16">
      {/* HERO */}
      <section className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10">
        <div className="absolute inset-0">
          <img
            src="/assets/hero-arena.png"
            alt=""
            className="h-full w-full object-cover opacity-60"
            onError={(event) => {
              event.currentTarget.style.display = "none";
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-r from-void via-void/80 to-void/20" />
          <div className="absolute inset-0 bg-gradient-to-t from-void via-transparent to-void/60" />
          <div className="hud-grid animate-drift absolute inset-0 opacity-30" />
        </div>

        <div className="relative mx-auto max-w-7xl px-4 py-16 sm:px-6 sm:py-24">
          <Badge tone="ember" className="mb-5">
            APEX LEGENDS · COMMUNITY OPS
          </Badge>
          <h1 className="max-w-3xl font-display text-5xl font-bold uppercase leading-[0.95] tracking-[0.02em] text-white sm:text-6xl lg:text-7xl">
            20 支队伍
            <br />
            一个 <span className="text-glow text-ember">指挥中枢</span>
          </h1>
          <p className="mt-5 max-w-xl text-sm leading-relaxed text-muted sm:text-base">
            从三人小队集结、原子名额抢占、候补自动递补，到 ALGS 计分与赛点夺冠判定——
            ApexNexus 把社区赛里最脏最累的活，全部交给系统。
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link to="/tournaments">
              <Button size="lg">
                进入赛事矩阵
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link to="/teams">
              <Button size="lg" variant="outline">
                创建三人小队
              </Button>
            </Link>
          </div>

          <div className="mt-12 grid max-w-2xl grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-4">
            {[
              ["20", "队上限 / 场"],
              ["60", "选手席位"],
              ["<1s", "SSE 跳分"],
              ["0", "房间码外泄"],
            ].map(([value, label]) => (
              <div key={label} className="bg-void/80 px-4 py-4">
                <div className="font-display text-3xl font-bold text-white tabular-nums">{value}</div>
                <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted">{label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* LIVE SPOTLIGHT */}
      <section>
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.3em] text-ember">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ember opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-ember" />
              </span>
              LIVE OPS
            </div>
            <h2 className="mt-1 font-display text-3xl font-bold uppercase tracking-[0.04em] text-white">
              战场态势
            </h2>
          </div>
          <Link
            to="/tournaments"
            className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.2em] text-muted hover:text-ember"
          >
            全部赛事 <ChevronRight className="h-3 w-3" />
          </Link>
        </div>

        {isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : ongoing ? (
          <div className="grid gap-5 lg:grid-cols-[1.25fr_1fr]">
            <Link to={`/tournaments/${ongoing.id}`} className="group relative overflow-hidden border border-line/80">
              <img
                src={ongoing.coverUrl || "/assets/covers/community-cup.png"}
                alt=""
                className="h-72 w-full object-cover opacity-75 transition-transform duration-700 group-hover:scale-105 lg:h-full"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-void via-void/50 to-transparent" />
              <div className="scanline absolute inset-0" />
              <div className="absolute inset-x-0 bottom-0 p-6">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ember">{ongoing.status === "checkin" ? "签到进行中" : "比赛进行中"}</Badge>
                  <Badge tone={ongoing.format === "match_point" ? "flare" : "ion"}>
                    {formatLabel(ongoing.format)}
                  </Badge>
                  <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-white/60">
                    {ongoing.confirmedCount}/{ongoing.maxTeams} 队
                  </span>
                </div>
                <h3 className="mt-3 font-display text-2xl font-bold text-white sm:text-3xl">{ongoing.title}</h3>
                <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.18em] text-white/60">
                  {formatDateTime(ongoing.startsAt)} · 已打 {ongoing.roundsPlayed} 局
                  {ongoing.format === "match_point" ? ` · 赛点 ${ongoing.matchPointThreshold} 分` : ""}
                </p>
                <div className="mt-4 inline-flex items-center gap-2 font-display text-sm uppercase tracking-[0.2em] text-ember">
                  进入赛事实时页 <ArrowRight className="h-4 w-4" />
                </div>
              </div>
            </Link>

            <div className="border border-line/80 bg-panel/70">
              <div className="flex items-center justify-between border-b border-line/70 px-5 py-3">
                <span className="font-display text-sm uppercase tracking-[0.2em] text-white">实时积分榜</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-ion">SSE LIVE</span>
              </div>
              <div className="divide-y divide-line/60">
                {(standings?.rows ?? []).slice(0, 4).map((row) => (
                  <div key={row.teamId} className="flex items-center gap-3 px-5 py-3">
                    <span className="w-6 font-display text-lg font-bold text-muted tabular-nums">{row.rank}</span>
                    <TeamLogo src={row.logoUrl} name={row.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-display text-sm font-semibold text-white">{row.name}</div>
                      <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                        {row.tag} · {row.totalKills} 击杀
                      </div>
                    </div>
                    {row.matchPointEligible ? <Badge tone="flare">MP</Badge> : null}
                    <div className="font-display text-xl font-bold text-ember tabular-nums">{row.totalPoints}</div>
                  </div>
                ))}
                {!standings?.rows?.length ? (
                  <div className="px-5 py-10 text-center text-xs text-muted">等待裁判录入本局战绩…</div>
                ) : null}
              </div>
              <div className="border-t border-line/70 px-5 py-3 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                {ongoing.format === "match_point"
                  ? `赛点门槛 ${ongoing.matchPointThreshold} 分 · 达标后吃鸡夺冠`
                  : `共 ${ongoing.totalMatches} 局 · 总分最高者夺冠`}
              </div>
            </div>
          </div>
        ) : open ? (
          <TournamentCard tournament={open} />
        ) : (
          <div className="border border-dashed border-line bg-panel/40 p-10 text-center text-sm text-muted">
            当前没有进行中的赛事。下一场开赛时，这里会实时跳动。
          </div>
        )}
      </section>

      {/* UPCOMING */}
      {upcoming.length > 0 ? (
        <section>
          <div className="mb-5 flex items-end justify-between">
            <h2 className="font-display text-2xl font-bold uppercase tracking-[0.04em] text-white">即将开赛</h2>
            <Link to="/tournaments" className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted hover:text-ember">
              查看全部
            </Link>
          </div>
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {upcoming.map((tournament) => (
              <TournamentCard key={tournament.id} tournament={tournament} />
            ))}
          </div>
        </section>
      ) : null}

      {/* MODULES */}
      <section>
        <div className="mb-6">
          <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-ember">SYSTEM MODULES</div>
          <h2 className="mt-1 font-display text-3xl font-bold uppercase tracking-[0.04em] text-white">
            作战模块
          </h2>
        </div>
        <div className="grid gap-px border border-line/60 bg-line/40 md:grid-cols-2 lg:grid-cols-3">
          {MODULES.map((module) => {
            const Icon = module.icon;
            return (
              <div key={module.title} className="group bg-void/90 p-6 transition-colors hover:bg-panel/80">
                <Icon className="h-6 w-6 text-ember transition-transform group-hover:scale-110" />
                <h3 className="mt-4 font-display text-lg font-semibold text-white">{module.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-muted">{module.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* FLOW */}
      <section className="relative overflow-hidden border border-line/70 bg-panel/40 p-6 sm:p-10">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30" />
        <div className="relative">
          <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-ion">MATCH FLOW</div>
          <h2 className="mt-1 font-display text-3xl font-bold uppercase tracking-[0.04em] text-white">
            从报名到冠军
          </h2>
          <div className="mt-8 grid gap-6 md:grid-cols-4">
            {STEPS.map((step) => (
              <div key={step.index} className="relative border-t border-line pt-4">
                <span className="absolute -top-px left-0 h-px w-10 bg-ember" />
                <div className="font-mono text-[10px] tracking-[0.3em] text-ember">{step.index}</div>
                <div className="mt-2 font-display text-xl font-bold tracking-[0.12em] text-white">{step.title}</div>
                <p className="mt-2 text-xs leading-relaxed text-muted">{step.desc}</p>
              </div>
            ))}
          </div>
          {open ? (
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link to={`/tournaments/${open.id}`}>
                <Button>
                  报名 {open.title}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
              <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                距离开赛 {countdown(open.startsAt)} · 已确认 {open.confirmedCount}/{open.maxTeams}
              </span>
            </div>
          ) : null}
        </div>
      </section>

      {/* CTA */}
      <section className="flex flex-col items-start justify-between gap-6 border border-ember/25 bg-gradient-to-r from-ember/10 via-transparent to-transparent p-8 sm:flex-row sm:items-center">
        <div>
          <h3 className="font-display text-2xl font-bold uppercase tracking-[0.06em] text-white">
            今晚，你的三人小队该上场了
          </h3>
          <p className="mt-1 text-xs text-muted">建队、报名、签到、进房——四步，全部在浏览器完成。</p>
        </div>
        <div className="flex gap-3">
          <Link to="/register">
            <Button>立即注册</Button>
          </Link>
          <Link to="/lft">
            <Button variant="secondary">找队友</Button>
          </Link>
        </div>
      </section>
    </div>
  );
}
