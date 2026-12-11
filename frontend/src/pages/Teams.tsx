import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Crosshair,
  KeyRound,
  LogIn,
  Megaphone,
  Plus,
  Radar,
  ShieldHalf,
  Swords,
  Ticket,
  Trophy,
  UserRoundPlus,
  Users,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { TiltCard } from "@/components/fx/TiltCard";
import { EmptyState, SectionTitle, TeamLogo } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress, Skeleton } from "@/components/ui/misc";
import { CreateTeamDialog, JoinTeamDialog } from "@/features/team/dialogs";
import { InviteCodeChip, MemberAvatar, RankTag, RoleBadge } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import type { TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const FLOW_STEPS = [
  { index: "01", title: "建队", desc: "命名、贴标签、挂队徽，几秒生成一支可被检索的战队。" },
  { index: "02", title: "发码", desc: "队长持 6 位邀请码，队友输入即精准入队，不用二次审核。" },
  { index: "03", title: "满编", desc: "3 名主力 + 1 名替补，替补席位独立，永远不占主力名额。" },
  { index: "04", title: "上赛", desc: "满 3 主力立刻具备报名资格，进赛事矩阵抢 20 队名额。" },
];

const PROMO = [
  {
    src: "/assets/covers/legends-lineup.webp",
    to: "/teams",
    kicker: "LEGENDS LINEUP",
    title: "五名传奇列队",
    text: "队徽、席位与段位同屏展示，主力与替补一眼可辨。",
  },
  {
    src: "/assets/covers/rookie-ladder.webp",
    to: "/lft",
    kicker: "ROOKIE LADDER",
    title: "训练场阶梯",
    text: "先在自由人市场挂牌，再被队长捞进固定编制。",
  },
  {
    src: "/assets/covers/community-cup.webp",
    to: "/tournaments",
    kicker: "COMMUNITY CUP",
    title: "社区赛奖杯",
    text: "满编之后直接进赛事页，20 队名额先确认先锁定。",
  },
];

const GUEST_POINTS: { icon: typeof Users; title: string; text: string }[] = [
  {
    icon: Users,
    title: "三人主力编制",
    text: "3 主力 + 1 替补的固定结构，主力满额即获赛事报名资格。",
  },
  {
    icon: Ticket,
    title: "邀请码入队",
    text: "队长生成 6 位邀请码，队员输入即入队，杜绝错拉人。",
  },
  {
    icon: Radar,
    title: "替补独立轮换",
    text: "替补席位单独可见，训练与正赛轮换清楚，不挤占主力。",
  },
];

function HeroStat({
  label,
  value,
  suffix,
  accent,
}: {
  label: string;
  value: number;
  suffix?: string;
  accent: string;
}) {
  return (
    <div className="bg-void/80 px-4 py-3.5">
      <div className="font-mono text-[12px] uppercase tracking-[0.22em] text-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <CountUp to={value} duration={900} className={`font-display text-3xl font-bold leading-none tabular-nums ${accent}`} />
        {suffix ? <span className="font-mono text-[12px] text-muted">{suffix}</span> : null}
      </div>
    </div>
  );
}

function TeamsHero({ stats, token }: { stats: { teams: number; starters: number; subs: number; seats: number }; token: boolean }) {
  const staticTiles = [
    ["3 + 1", "主力 / 替补"],
    ["6 位", "邀请码长度"],
    ["20 队", "单场名额上限"],
    ["ALGS", "积分 + 赛点"],
  ];

  return (
    <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
      <img
        src="/assets/covers/legends-lineup.webp"
        alt=""
        className="absolute inset-0 h-full w-full object-cover opacity-20 [[data-mode=light]_&]:opacity-12"
        loading="eager"
        decoding="async"
        onError={(event) => {
          event.currentTarget.style.display = "none";
        }}
      />
      <div className="absolute inset-0 bg-gradient-to-r from-void via-void/85 to-void/40 [[data-mode=light]_&]:via-void/75 [[data-mode=light]_&]:to-void/20" />
      <Aurora className="absolute inset-0" intensity={0.5} />
      <div className="hud-grid pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" />
      <div className="relative px-4 pb-8 pt-8 sm:px-6 sm:pb-10 sm:pt-10 lg:px-10">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0 lg:max-w-2xl">
            <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.32em] text-ember">
              <span className="h-px w-8 bg-ember" />
              SQUAD REGISTRY · 战队编制处
            </div>
            <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.03em] text-ink sm:text-5xl xl:text-6xl">
              <GradientText>我的战队</GradientText>
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
              主力三人 + 替补一人的固定编制，邀请码拉人、席位随时轮换。满 3 名主力即可立刻进赛事矩阵抢占名额。
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {token ? (
                <Link to="/lft">
                  <Button size="lg" variant="secondary">
                    <Megaphone className="h-4 w-4" />
                    去自由人市场
                  </Button>
                </Link>
              ) : (
                <>
                  <Link to="/login">
                    <Button size="lg">
                      <LogIn className="h-4 w-4" />
                      登录账号
                    </Button>
                  </Link>
                  <Link to="/register">
                    <Button size="lg" variant="secondary">
                      注册新账号
                    </Button>
                  </Link>
                </>
              )}
              <Link to="/tournaments">
                <Button size="lg" variant="outline">
                  <Swords className="h-4 w-4" />
                  赛事矩阵
                </Button>
              </Link>
            </div>
          </div>

          {token ? (
            <div className="grid w-full grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-4 lg:max-w-xl">
              <HeroStat label="战队数" value={stats.teams} accent="text-ink" />
              <HeroStat label="主力席位" value={stats.starters} suffix="席" accent="text-ember" />
              <HeroStat label="替补席位" value={stats.subs} suffix="席" accent="text-flare" />
              <HeroStat label="可招募" value={stats.seats} suffix="空位" accent="text-ion" />
            </div>
          ) : (
            <div className="grid w-full grid-cols-2 gap-px border border-line/60 bg-line/40 sm:grid-cols-4 lg:max-w-xl">
              {staticTiles.map(([value, label]) => (
                <div key={label} className="bg-void/80 px-4 py-3.5">
                  <div className="font-display text-2xl font-bold leading-none text-ink">{value}</div>
                  <div className="mt-1.5 font-mono text-[12px] uppercase tracking-[0.2em] text-muted">{label}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function TeamCard({ team }: { team: TeamView }) {
  const starters = team.members.filter((member) => member.role !== "sub");
  const subs = team.members.filter((member) => member.role === "sub");
  const emptySeats = Math.max(0, 4 - team.members.length);
  const qualified = starters.length >= 3;
  const fill = Math.min(100, (team.members.length / 4) * 100);

  return (
    <TiltCard className="h-full" max={7}>
      <Card className="group relative flex h-full flex-col overflow-hidden p-5 transition-colors hover:border-ember/40">
        <div className="pointer-events-none absolute inset-0 hud-grid opacity-20" />

        <div className="relative flex items-start gap-4">
          <TeamLogo src={team.logoUrl} name={team.name} size="lg" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-display text-xl font-bold uppercase tracking-[0.06em] text-ink">
                {team.name}
              </h3>
              <Badge tone="ember">{team.tag}</Badge>
            </div>
            <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">
              {team.description ? team.description : "队长还没有填写战术简介。"}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge tone={qualified ? "success" : "flare"}>
                {qualified ? "具备报名资格" : `主力还差 ${3 - starters.length} 人`}
              </Badge>
              <Badge tone="muted">{team.memberCount}/4 人</Badge>
            </div>
          </div>
        </div>

        <div className="relative mt-4">
          <div className="flex items-center justify-between font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
            <span className="text-ion">席位占用</span>
            <span>
              主力 {starters.length}/3 · 替补 {subs.length}/1
            </span>
          </div>
          <Progress value={fill} className="mt-2 h-1" />
        </div>

        <ul className="relative mt-4 space-y-1.5">
          {team.members.slice(0, 4).map((member) => (
            <li key={member.userId} className="flex items-center gap-2">
              <MemberAvatar name={member.username} avatarUrl={member.avatarUrl} className="h-6 w-6 text-[11px]" />
              <span className="truncate text-xs text-ink">{member.username}</span>
              <RankTag tier={member.rankTier} rp={null} className="ml-auto text-[12px]" />
              <RoleBadge role={member.role} />
            </li>
          ))}
          {emptySeats > 0 ? (
            <li className="flex items-center gap-2 border-t border-dashed border-line/70 pt-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted/70">
              <UserRoundPlus className="h-3.5 w-3.5" />
              还有 {emptySeats} 个席位待招募
            </li>
          ) : null}
        </ul>

        <div className="relative mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-3">
          {team.inviteCode ? (
            <InviteCodeChip code={team.inviteCode} />
          ) : (
            <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted/70">仅队长可见邀请码</span>
          )}
          <Link to={`/teams/${team.id}`}>
            <Button variant="secondary" size="sm">
              进入战队
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </Card>
    </TiltCard>
  );
}

function TeamCardSkeleton() {
  return (
    <Card className="space-y-4 p-5">
      <div className="flex gap-4">
        <Skeleton className="h-16 w-16" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      </div>
      <div className="space-y-2">
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-3/4" />
      </div>
      <Skeleton className="h-9 w-full" />
    </Card>
  );
}

function GuestPanel() {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-12">
        <SpotlightCard
          className="relative overflow-hidden border border-line/80 bg-panel/80 lg:col-span-7"
          spotlightColor="rgba(255,46,67,0.18)"
        >
          <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-25" />
          <div className="relative flex h-full flex-col justify-between gap-6 p-6 sm:p-8">
            <div className="space-y-4">
              <span className="font-mono text-[12px] uppercase tracking-[0.35em] text-ember">squad ops · 需要登录</span>
              <h2 className="font-display text-3xl font-bold uppercase leading-tight tracking-[0.04em] text-ink sm:text-4xl">
                先建立你的战术小队
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-muted">
                登录后即可创建战队、生成邀请码、管理主力与替补席位，并以队长身份报名 ApexNexus 赛事。未登录状态下你仍可以浏览自由人列表。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link to="/login">
                <Button size="lg">
                  <LogIn className="h-4 w-4" />
                  登录账号
                </Button>
              </Link>
              <Link to="/register">
                <Button size="lg" variant="secondary">
                  注册新账号
                </Button>
              </Link>
              <Link to="/lft">
                <Button size="lg" variant="ghost">
                  先看看自由人
                </Button>
              </Link>
            </div>
          </div>
        </SpotlightCard>

        <div className="grid gap-3 lg:col-span-5">
          {GUEST_POINTS.map((point) => {
            const Icon = point.icon;
            return (
              <Card key={point.title} className="flex items-start gap-3 p-4">
                <span className="clip-notch-sm flex h-9 w-9 shrink-0 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
                  <Icon className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="font-display text-base font-semibold uppercase tracking-[0.1em] text-ink">
                    {point.title}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{point.text}</p>
                </div>
              </Card>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {PROMO.map((item) => (
          <Link key={item.title} to={item.to} className="group relative block overflow-hidden border border-line/80">
            <img
              src={item.src}
              alt=""
              className="h-44 w-full object-cover opacity-70 transition-transform duration-700 group-hover:scale-105"
              loading="lazy"
              decoding="async"
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
            <div className="absolute inset-0 bg-gradient-to-t from-void via-void/50 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 p-4">
              <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ember">{item.kicker}</div>
              <div className="mt-1 font-display text-lg font-bold uppercase tracking-[0.06em] text-ink">{item.title}</div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{item.text}</p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function Teams() {
  const token = useAuthStore((state) => state.token);
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  // 未登录直接弹窗会走到「填完邀请码才吃 401 → 被踢去登录页」的体验。
  // 在入口就拦下来，并把 from 带上，登录后能回到战队页继续。
  const openJoin = () => {
    if (!token) {
      toast.error("请先登录，再输入队长给你的邀请码");
      navigate("/login", { state: { from: "/teams" } });
      return;
    }
    setJoinOpen(true);
  };

  const teamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const communityQuery = useQuery({
    queryKey: ["teams", "community"],
    queryFn: () => api.get<{ items: TeamView[] }>("/teams"),
  });
  const community = communityQuery.data?.items ?? [];

  const teams = teamsQuery.data?.items ?? [];
  const startersTotal = teams.reduce(
    (sum, team) => sum + team.members.filter((member) => member.role !== "sub").length,
    0,
  );
  const subsTotal = teams.reduce(
    (sum, team) => sum + team.members.filter((member) => member.role === "sub").length,
    0,
  );
  const seatsTotal = teams.reduce((sum, team) => sum + Math.max(0, 4 - team.members.length), 0);

  return (
    <div className="space-y-9">
      <Seo
        title="我的战队 · 三人小队编制"
        description="创建或加入 ApexNexus 战队：3 名主力 + 1 名替补，6 位邀请码入队，满编即可报名 20 队社区赛事。"
        canonicalPath="/teams"
      />
      <TeamsHero
        token={Boolean(token)}
        stats={{ teams: teams.length, starters: startersTotal, subs: subsTotal, seats: seatsTotal }}
      />

      {!token ? (
        <GuestPanel />
      ) : (
        <section>
          <SectionTitle
            index="01 / ROSTER"
            title="我所在的战队"
            hint="每支战队最多 3 名主力 + 1 名替补，队长可见邀请码。"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={openJoin}>
                  <Ticket className="h-3.5 w-3.5" />
                  加入战队
                </Button>
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  创建战队
                </Button>
              </div>
            }
          />

          {teamsQuery.isLoading ? (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <TeamCardSkeleton />
              <TeamCardSkeleton />
              <TeamCardSkeleton />
            </div>
          ) : teamsQuery.isError ? (
            <EmptyState
              title="读取战队数据失败"
              description={(teamsQuery.error as Error).message}
              icon={<ShieldHalf className="h-6 w-6" />}
              action={
                <Button variant="secondary" onClick={() => void teamsQuery.refetch()}>
                  重新加载
                </Button>
              }
            />
          ) : teams.length === 0 ? (
            <EmptyState
              title="尚未加入任何战队"
              description="创建一支新战队并生成邀请码，或用队长给你的邀请码加入现有队伍。"
              icon={<Crosshair className="h-6 w-6" />}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button onClick={() => setCreateOpen(true)}>
                    <Plus className="h-4 w-4" />
                    创建战队
                  </Button>
                  <Button variant="secondary" onClick={openJoin}>
                    <Ticket className="h-4 w-4" />
                    加入战队
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {teams.map((team) => (
                <TeamCard key={team.id} team={team} />
              ))}
            </div>
          )}
        </section>
      )}

      <section className="cv-auto">
        <SectionTitle
          index="02 / REGISTRY"
          title="社区战队名册"
          hint={`已登记 ${community.length} 支战队 · 点开查看阵容与近期战绩`}
          action={
            <Link to="/lft">
              <Button variant="secondary" size="sm">
                招募自由人
              </Button>
            </Link>
          }
        />
        {communityQuery.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-16 w-full" />
            ))}
          </div>
        ) : community.length === 0 ? (
          <EmptyState
            title="还没有登记在册的战队"
            description="成为第一支在 ApexNexus 登记的三人小队。"
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                创建战队
              </Button>
            }
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
            {community.map((team) => (
              <Link
                key={team.id}
                to={`/teams/${team.id}`}
                className="clip-notch-sm group flex items-center gap-3 border border-line/70 bg-panel/50 p-3 transition-colors hover:border-ember/50 hover:bg-white/[0.04]"
              >
                <TeamLogo src={team.logoUrl} name={team.name} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-sm font-semibold text-ink">
                    {team.name}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    {team.tag} · {team.memberCount}/4 人
                  </div>
                </div>
                <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-ember opacity-0 transition-opacity group-hover:opacity-100">
                  查看
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <SectionTitle index="02 / FLOW" title="建队节奏" hint="从起名到上赛，四步走完。" />
          <div className="grid gap-px border border-line/60 bg-line/40 sm:grid-cols-2 lg:grid-cols-4">
            {FLOW_STEPS.map((step) => (
              <div key={step.index} className="bg-void/90 p-5">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[12px] tracking-[0.3em] text-ember">{step.index}</span>
                  <span className="h-px flex-1 bg-line/70" />
                </div>
                <div className="mt-2 font-display text-lg font-bold tracking-[0.1em] text-ink">{step.title}</div>
                <p className="mt-1.5 text-xs leading-relaxed text-muted">{step.desc}</p>
              </div>
            ))}
          </div>
        </div>

        <SpotlightCard
          className="relative overflow-hidden border border-ember/25 bg-ember/[0.06] lg:col-span-4"
          spotlightColor="rgba(255,122,24,0.22)"
        >
          <div className="relative flex h-full flex-col justify-between gap-4 p-5">
            <div>
              <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ember">席位缺口</div>
              <div className="mt-2 flex items-baseline gap-2">
                <CountUp
                  to={token ? seatsTotal : 0}
                  duration={800}
                  className="font-display text-4xl font-bold leading-none text-ink tabular-nums"
                />
                <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">个空席位</span>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted">
                {token
                  ? seatsTotal > 0
                    ? "还有空位，把邀请码丢进群聊，比在自由人市场里翻页快得多。"
                    : "所有席位已满编，直接进赛事矩阵抢 20 队名额。"
                  : "登录后这里会显示你所有战队的空席位数量。"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {token ? (
                <>
                  <Button size="sm" variant="secondary" onClick={openJoin}>
                    <KeyRound className="h-3.5 w-3.5" />
                    用邀请码加入
                  </Button>
                  <Link to="/tournaments">
                    <Button size="sm" variant="outline">
                      <Trophy className="h-3.5 w-3.5" />
                      去报名
                    </Button>
                  </Link>
                </>
              ) : (
                <Link to="/login">
                  <Button size="sm">
                    <LogIn className="h-3.5 w-3.5" />
                    登录查看
                  </Button>
                </Link>
              )}
            </div>
          </div>
        </SpotlightCard>
      </section>

      <section className="relative overflow-hidden border border-line/70">
        <img
          src="/assets/covers/legends-lineup.webp"
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-25 [[data-mode=light]_&]:opacity-15"
          loading="lazy"
          decoding="async"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/80 to-void/30" />
        <div className="scanline absolute inset-0" />
        <div className="relative flex flex-col items-start justify-between gap-5 p-6 sm:flex-row sm:items-center sm:p-8">
          <div>
            <h3 className="font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
              阵容齐整，就该上场
            </h3>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-muted">
              主力满 3 人的战队可直接报名赛事；替补不占主力名额，训练轮换与正赛名单互不打架。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {token ? (
              <>
                <Link to="/tournaments">
                  <Button size="lg">
                    <Swords className="h-4 w-4" />
                    去赛事页报名
                  </Button>
                </Link>
                <Link to="/lft">
                  <Button size="lg" variant="secondary">
                    <Megaphone className="h-4 w-4" />
                    招募自由人
                  </Button>
                </Link>
              </>
            ) : (
              <Link to="/register">
                <Button size="lg">
                  立即注册
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            )}
          </div>
        </div>
      </section>

      <CreateTeamDialog open={createOpen} onOpenChange={setCreateOpen} />
      <JoinTeamDialog open={joinOpen} onOpenChange={setJoinOpen} />
    </div>
  );
}
