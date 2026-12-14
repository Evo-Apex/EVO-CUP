import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Crosshair,
  LogIn,
  Megaphone,
  Plus,
  Radar,
  ShieldHalf,
  Swords,
  Trophy,
  UserRoundPlus,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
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
import { ApplyTeamDialog, CreateTeamDialog, type ApplyTeamTarget } from "@/features/team/dialogs";
import { useFreshMe } from "@/features/profile/useFreshMe";
import { MemberAvatar, RankTag, RoleBadge } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import type { TeamApplicationView, TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const FLOW_STEPS = [
  { index: "01", title: "建队", desc: "填好名称、标签与队徽，提交后进入赛事组审核队列。" },
  { index: "02", title: "收申请", desc: "选手在战队页提交入队申请，队长在审批面板里同意或拒绝。" },
  { index: "03", title: "满编", desc: "3 名主力 + 1 名替补，替补席位独立，不占主力名额。" },
  { index: "04", title: "上赛", desc: "满 3 名主力即具备报名资格，可在赛事页提交报名。" },
];

const PROMO = [
  {
    src: "/assets/covers/legends-lineup.webp",
    to: "/teams",
    kicker: "LEGENDS LINEUP",
    title: "五名传奇列队",
    text: "队徽、席位与段位同屏展示，主力与替补分列。",
  },
  {
    src: "/assets/covers/rookie-ladder.webp",
    to: "/lft",
    kicker: "ROOKIE LADDER",
    title: "训练场阶梯",
    text: "在自由人市场挂牌后，可被队长邀请进入固定编制。",
  },
  {
    src: "/assets/covers/community-cup.webp",
    to: "/tournaments",
    kicker: "COMMUNITY CUP",
    title: "社区赛奖杯",
    text: "满编后可在赛事页报名，名额按确认顺序分配。",
  },
];

const GUEST_POINTS: { icon: typeof Users; title: string; text: string }[] = [
  {
    icon: Users,
    title: "三人主力编制",
    text: "3 主力 + 1 替补的固定结构，主力满额即获赛事报名资格。",
  },
  {
    icon: Radar,
    title: "申请入队",
    text: "选手提交申请、队长审批通过才入队，双方都留痕。",
  },
  {
    icon: Megaphone,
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
    ["申请制", "队长审批入队"],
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
              主力三人 + 替补一人的固定编制。入队改为申请制：选手提交申请、队长审批通过即入队；满 3 名主力即可报名赛事。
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

/** 战队审核状态 → 徽章文案与配色（建队后一律 pending，通过后才能被申请加入）。 */
function teamVerifyMeta(status?: string | null): { label: string; tone: "success" | "warning" | "ember" } {
  if (status === "approved") return { label: "战队已通过审核", tone: "success" };
  if (status === "rejected") return { label: "战队审核未通过", tone: "ember" };
  return { label: "战队待审核", tone: "warning" };
}

function TeamCard({ team }: { team: TeamView }) {
  const starters = team.members.filter((member) => member.role !== "sub");
  const subs = team.members.filter((member) => member.role === "sub");
  const emptySeats = Math.max(0, 4 - team.members.length);
  const qualified = starters.length >= 3;
  const fill = Math.min(100, (team.members.length / 4) * 100);
  const verify = teamVerifyMeta(team.verifyStatus);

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
          {/* 邀请码已废弃：入队走申请制，这里只回显赛事组的战队审核结论 */}
          <Badge tone={verify.tone}>{verify.label}</Badge>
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
                建立战术小队
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-muted">
                登录后可创建战队、审批入队申请、管理主力与替补席位，并以队长身份报名 ApexNexus 赛事。未登录时可浏览社区战队名册。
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

/**
 * 建队入口。
 *
 * 为什么把「审核未通过」做成禁用 + 旁边挂一条提示，而不是点了再 toast：
 * 禁用态本身不会触发点击事件，光靠 title 提示在移动端等于没有信息，
 * 所以把原因直接写在按钮下面，并给一条去个人档案的链接。
 */
function CreateTeamButton({
  verified,
  onOpen,
  size = "sm",
}: {
  verified: boolean;
  onOpen: () => void;
  size?: "sm" | "lg";
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size={size}
        disabled={!verified}
        title={verified ? "创建战队" : "请先完成选手资料审核"}
        onClick={onOpen}
      >
        <Plus className="h-3.5 w-3.5" />
        创建战队
      </Button>
      {!verified ? (
        <Link
          to="/profile"
          className="font-mono text-[11px] uppercase tracking-[0.14em] text-warning hover:text-ember"
        >
          请先完成选手资料审核
        </Link>
      ) : null}
    </div>
  );
}

export default function Teams() {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);
  const [applyTarget, setApplyTarget] = useState<ApplyTeamTarget | null>(null);

  // 会话途中被审核通过时，建队 / 申请按钮要立刻解禁：这里刷新一次服务端 user。
  useFreshMe();

  const teamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const communityQuery = useQuery({
    queryKey: ["teams", "community"],
    queryFn: () => api.get<{ items: TeamView[] }>("/teams"),
  });

  // 「我的入队申请」决定名册卡片的按钮是「申请加入」还是「申请已提交」。
  const myApplicationsQuery = useQuery({
    queryKey: ["my-team-applications"],
    queryFn: () => api.get<{ items: TeamApplicationView[] }>("/me/team-applications"),
    enabled: Boolean(token),
  });

  const teams = teamsQuery.data?.items ?? [];
  const community = communityQuery.data?.items ?? [];

  // 建队与申请入队都要先过选手资料审核（后端 403），前端先把入口关掉并说明原因，
  // 别让人填完一整个弹窗才被拒。
  const verified = user?.verifyStatus === "approved";
  const myTeamIDs = useMemo(() => new Set(teams.map((team) => team.id)), [teams]);
  const pendingTeamIDs = useMemo(() => {
    const ids = new Set<string>();
    for (const item of myApplicationsQuery.data?.items ?? []) {
      if (item.status === "pending") ids.add(item.teamId);
    }
    return ids;
  }, [myApplicationsQuery.data]);

  const startersTotal = teams.reduce(
    (sum, team) => sum + team.members.filter((member) => member.role !== "sub").length,
    0,
  );
  const subsTotal = teams.reduce(
    (sum, team) => sum + team.members.filter((member) => member.role === "sub").length,
    0,
  );
  const seatsTotal = teams.reduce((sum, team) => sum + Math.max(0, 4 - team.members.length), 0);

  // 申请入队的唯一前置条件：已登录 + 资料已通过审核 + 当前没有战队（后端一人一队）。
  // 把它算成一条原因文案，按钮的置灰与说明就能共用同一处判断。
  const joinBlockedReason = !token
    ? "登录后可申请入队"
    : !verified
      ? "请先完成选手资料审核"
      : teams.length > 0
        ? `你已在「${teams[0]?.name ?? "某支战队"}」中，退出后才能申请其他战队`
        : "";

  // 未登录直接弹窗会走到「填完申请才吃 401 → 被踢去登录页」的体验。
  // 在入口就拦下来，并把 from 带上，登录后能回到战队页继续。
  const askApply = (target: ApplyTeamTarget) => {
    if (!token) {
      toast.error("请先登录后再申请入队");
      navigate("/login", { state: { from: "/teams" } });
      return;
    }
    if (joinBlockedReason) {
      toast.error(joinBlockedReason);
      return;
    }
    setApplyTarget(target);
  };

  const openCreate = () => {
    if (!verified) {
      toast.error("请先完成选手资料审核，通过后才能建队");
      return;
    }
    setCreateOpen(true);
  };

  return (
    <div className="space-y-9">
      <Seo
        title="我的战队 · 三人小队编制"
        description="创建或申请加入 ApexNexus 战队：3 名主力 + 1 名替补，申请制入队、队长审批，满编即可报名 20 队社区赛事。"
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
            hint="每支战队最多 3 名主力 + 1 名替补，入队需队长审批。"
            action={<CreateTeamButton verified={verified} onOpen={openCreate} />}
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
              description="自己建一支，或到下方社区名册里向目标战队提交入队申请。"
              icon={<Crosshair className="h-6 w-6" />}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <CreateTeamButton verified={verified} onOpen={openCreate} size="lg" />
                  <Button
                    variant="secondary"
                    onClick={() => {
                      document.getElementById("squad-registry")?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                  >
                    浏览社区战队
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

      <section id="squad-registry" className="cv-auto">
        <SectionTitle
          index="02 / REGISTRY"
          title="社区战队名册"
          hint={`已登记 ${community.length} 支战队 · 点开查看阵容，或直接提交入队申请`}
          action={
            <Link to="/transfers?tab=pool">
              <Button variant="secondary" size="sm">
                <ArrowUpRight className="h-3.5 w-3.5" />
                转会选人
              </Button>
            </Link>
          }
        />
        {/* 申请按钮为什么置灰：一句话说清楚，别让用户点了才发现没资格 */}
        {token && joinBlockedReason ? (
          <p className="mb-3 border border-line/80 bg-white/[0.03] px-4 py-2.5 text-[12px] leading-relaxed text-muted">
            {joinBlockedReason}
            {!verified ? (
              <>
                {" · "}
                <Link to="/profile" className="text-ember hover:underline">
                  去完善资料
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        {communityQuery.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton key={index} className="h-24 w-full" />
            ))}
          </div>
        ) : communityQuery.isError ? (
          <EmptyState
            title="社区名册读取失败"
            description={(communityQuery.error as Error).message}
            icon={<ShieldHalf className="h-6 w-6" />}
            action={
              <Button variant="secondary" size="sm" onClick={() => void communityQuery.refetch()}>
                重新加载
              </Button>
            }
          />
        ) : community.length === 0 ? (
          <EmptyState
            title="还没有登记在册的战队"
            description="成为第一支在 ApexNexus 登记的三人小队。"
            action={<CreateTeamButton verified={verified} onOpen={openCreate} />}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {community.map((team) => {
              const verify = teamVerifyMeta(team.verifyStatus);
              const joined = myTeamIDs.has(team.id);
              const applied = pendingTeamIDs.has(team.id);
              return (
                <div
                  key={team.id}
                  className="clip-notch-sm flex flex-col gap-2.5 border border-line/70 bg-panel/50 p-3 transition-colors hover:border-ember/50 hover:bg-white/[0.04]"
                >
                  <Link to={`/teams/${team.id}`} className="group flex items-center gap-3">
                    <TeamLogo src={team.logoUrl} name={team.name} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-display text-sm font-semibold text-ink transition-colors group-hover:text-ember">
                        {team.name}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                        {team.tag} · {team.memberCount}/4 人
                      </div>
                    </div>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted transition-colors group-hover:text-ember" />
                  </Link>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
                    <Badge tone={verify.tone}>{verify.label}</Badge>
                    {joined ? (
                      <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">我的战队</span>
                    ) : applied ? (
                      <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-warning">申请已提交</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={Boolean(joinBlockedReason)}
                        title={joinBlockedReason || "申请加入该战队"}
                        onClick={() =>
                          askApply({
                            id: team.id,
                            name: team.name,
                            tag: team.tag,
                            description: team.description,
                          })
                        }
                      >
                        <UserRoundPlus className="h-3.5 w-3.5" />
                        申请加入
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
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
                    ? "还有空席位：等选手提交申请、队长审批通过即可补位。"
                    : "所有席位已满编，可前往赛事矩阵报名。"
                  : "登录后显示各战队的空席位数量。"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {token ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      document.getElementById("squad-registry")?.scrollIntoView({ behavior: "smooth", block: "start" })
                    }
                  >
                    <UserRoundPlus className="h-3.5 w-3.5" />
                    去申请入队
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
              阵容齐整即可报名
            </h3>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-muted">
              主力满 3 人的战队可直接报名赛事；替补不占主力名额，训练轮换与正赛名单相互独立。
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
                <Link to="/transfers">
                  <Button size="lg" variant="secondary">
                    <Megaphone className="h-4 w-4" />
                    转会市场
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
      <ApplyTeamDialog
        open={applyTarget !== null}
        // 只在关闭时清空目标：打开过程中 team 必须还在，否则弹窗标题会瞬间变空
        onOpenChange={(open) => {
          if (!open) setApplyTarget(null);
        }}
        team={applyTarget}
      />
    </div>
  );
}
