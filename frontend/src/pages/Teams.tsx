import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckSquare,
  Crosshair,
  Crown,
  Download,
  Loader2,
  LogIn,
  Megaphone,
  Plus,
  ShieldHalf,
  Swords,
  UserRound,
  Users,
} from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Aurora } from "@/components/fx/Aurora";
import { CountUp } from "@/components/fx/CountUp";
import { GradientText } from "@/components/fx/GradientText";
import { SpotlightCard } from "@/components/fx/SpotlightCard";
import { TiltCard } from "@/components/fx/TiltCard";
import { EmptyState, SectionTitle, TeamLogo } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { Pagination } from "@/components/Pagination";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import { MIN_PLAYERS_TO_REGISTER, registrableCount } from "@/features/mercenary/shared";
import { CreateTeamDialog } from "@/features/team/dialogs";
import { useFreshMe } from "@/features/profile/useFreshMe";
import { MemberAvatar, RoleBadge } from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import { exportTeamLogos } from "@/lib/team-logos";
import type { TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const PROMO = [
  {
    to: "/teams",
    kicker: "TEAMS",
    title: "战队名录",
    text: "队徽与队员同屏展示，点开看每支队的阵容。",
  },
  {
    to: "/lft",
    kicker: "FREE AGENTS",
    title: "自由人市场",
    text: "在自由人市场挂牌后，可被队长邀请入队。",
  },
  {
    to: "/tournaments",
    kicker: "TOURNAMENTS",
    title: "赛事报名",
    text: "队里满 3 人后可在赛事页报名，名额按确认顺序分配。",
  },
];

/** 未登录时右侧的新手攻略：按身份说清第一步该做什么。 */
const GUEST_GUIDE: { icon: typeof Users; kicker: string; title: string; text: string }[] = [
  {
    icon: Crown,
    kicker: "01 · CAPTAIN",
    title: "队长",
    text: "创建战队，递交审核、邀请队员",
  },
  {
    icon: UserRound,
    kicker: "02 · PLAYER",
    title: "队员",
    text: "创建个人资料，等待战队的转会邀请！",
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

function TeamsHero({ stats, token }: { stats: { teams: number; members: number }; token: boolean }) {
  return (
    <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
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
            <div className="grid w-full grid-cols-2 gap-px border border-line/60 bg-line/40 lg:max-w-xs">
              <HeroStat label="战队数" value={stats.teams} accent="text-ink" />
              <HeroStat label="队员" value={stats.members} suffix="人" accent="text-ember" />
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

/**
 * 战队审核状态 → 红框徽章（建队后一律 pending，通过后才能报名）。
 * 2026-12-15 起已通过的不显示（维护者定的），只在还没通过时用红框提示；返回 null 就是不显示。
 */
function teamVerifyMeta(status?: string | null): { label: string; tone: "danger" } | null {
  if (status === "approved") return null;
  if (status === "rejected") return { label: "战队审核未通过", tone: "danger" };
  return { label: "战队待审核", tone: "danger" };
}

/** 卡片上最多列几名队员：战队人数不限（2026-12-15 起），多出来的只写人数。 */
const CARD_MEMBER_LIMIT = 4;

/**
 * 波 P103：社区名册每页 50 支战队。
 * 后端 /teams 支持 limit+offset 并回真总数 total，前端不再靠「写死上限」截断。
 */
const COMMUNITY_PAGE_SIZE = 50;

function TeamCard({ team }: { team: TeamView }) {
  // 雇佣兵算进报名人数，最多算 2 人（2026-12-15 维护者定的）。
  const playable = registrableCount(team.members.length, team.mercenaryCount);
  const qualified = playable >= MIN_PLAYERS_TO_REGISTER;
  const moreMembers = Math.max(0, team.members.length - CARD_MEMBER_LIMIT);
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
              {team.description ? team.description : "队长还没有填写战队简介。"}
            </p>
            {/* 2026-12-15 起不显示「具备报名资格」，人不够时才提示（维护者定的） */}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {qualified ? null : <Badge tone="flare">还差 {MIN_PLAYERS_TO_REGISTER - playable} 人才能报名</Badge>}
              <Badge tone="muted">{team.memberCount} 人</Badge>
            </div>
          </div>
        </div>

        <ul className="relative mt-4 space-y-1.5">
          {team.members.slice(0, CARD_MEMBER_LIMIT).map((member) => (
            <li key={member.userId} className="flex items-center gap-2">
              <MemberAvatar name={member.username} avatarUrl={member.avatarUrl} className="h-6 w-6 text-[11px]" />
              <span className="truncate text-xs text-ink">{member.username}</span>
              <span className="ml-auto shrink-0">
                <RoleBadge role={member.role} />
              </span>
            </li>
          ))}
          {moreMembers > 0 ? (
            <li className="flex items-center gap-2 border-t border-dashed border-line/70 pt-1.5 font-mono text-[12px] uppercase tracking-[0.18em] text-muted/70">
              <Users className="h-3.5 w-3.5" />
              还有 {moreMembers} 名队员
            </li>
          ) : null}
        </ul>

        <div className="relative mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-3">
          {/* 入队只走转会邀请（2026-12-15 起入队申请停用）；还没通过审核时这里挂红框 */}
          {verify ? <Badge tone={verify.tone}>{verify.label}</Badge> : null}
          <Link to={`/teams/${team.id}`} className="ml-auto">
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
                创建属于你的战队！
              </h2>
              <p className="max-w-xl text-sm leading-relaxed text-muted">
                登录后即可创建、加入战队，组建你的最强三人组，征战 ApexNexus 吧！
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

        <div className="grid auto-rows-fr gap-3 lg:col-span-5">
          {GUEST_GUIDE.map((step) => {
            const Icon = step.icon;
            return (
              <Card key={step.title} className="flex items-center gap-4 p-5">
                <span className="clip-notch-sm flex h-11 w-11 shrink-0 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
                  <Icon className="h-5 w-5" />
                </span>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.24em] text-ember">{step.kicker}</div>
                  <h3 className="mt-1 font-display text-lg font-semibold tracking-[0.1em] text-ink">{step.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{step.text}</p>
                </div>
              </Card>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {PROMO.map((item) => (
          <Link
            key={item.title}
            to={item.to}
            className="group relative block border border-line/80 bg-panel/70 p-4 transition-colors duration-200 hover:border-ember/50"
          >
            <div className="font-mono text-[12px] uppercase tracking-[0.28em] text-ember">{item.kicker}</div>
            <div className="mt-1 font-display text-lg font-bold uppercase tracking-[0.06em] text-ink transition-colors group-hover:text-ember">
              {item.title}
            </div>
            <p className="mt-1 text-[13px] leading-relaxed text-muted">{item.text}</p>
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
  const [createOpen, setCreateOpen] = useState(false);

  // 波 P103：社区名册分页态。page 是 1-based（Pagination 的契约），
  // 只作用于「02 / REGISTRY」公开名册；上面「01 / ROSTER」是我的战队，不分页。
  const [page, setPage] = useState(1);
  const registryRef = useRef<HTMLElement | null>(null);

  // 波 P110.5（公开页补齐）：队徽导出——名册多选 + 一键导出所有。
  // pickMode 开多选（卡片右上角勾选框），picked 是当前页选中集，
  // 导出走 lib/team-logos.ts（512 透明 PNG，文件名 TAG 大写）。
  const [pickMode, setPickMode] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const togglePick = (id: string) =>
    setPicked(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const runExport = async (list: TeamView[]) => {
    if (!list.length) return;
    setExporting(true);
    try {
      const result = await exportTeamLogos(list, (done, total) => setProgress({ done, total }));
      toast.success(
        result.placeholder.length
          ? `已导出 ${result.count} 枚队徽，其中 ${result.placeholder.length} 支无队徽用占位卡（${result.zip}）`
          : `已导出 ${result.count} 枚队徽（${result.zip}）`,
      );
    } catch {
      toast.error("队徽导出失败，请重试");
    } finally {
      setExporting(false);
      setProgress(null);
    }
  };

  // 一键导出所有：跨页全量——/teams 公开路由 cap 5000（teamListMaxLimit）。
  const runExportAll = async () => {
    try {
      const fresh = await api.get<{ items: TeamView[] }>("/teams?limit=5000");
      await runExport(fresh.items);
    } catch {
      toast.error("名册读取失败，请重试");
    }
  };

  // 会话途中被审核通过时，建队按钮要立刻解禁：这里刷新一次服务端 user。
  useFreshMe();

  const teamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  // 波 P103：公开名册带 limit/offset 取真分页；queryKey 带 page，每页各自缓存。
  const communityQuery = useQuery({
    queryKey: ["teams", "community", COMMUNITY_PAGE_SIZE, page],
    queryFn: () =>
      api.get<{ items: TeamView[]; total?: number }>(
        `/teams?limit=${COMMUNITY_PAGE_SIZE}&offset=${(page - 1) * COMMUNITY_PAGE_SIZE}`,
      ),
  });

  const teams = teamsQuery.data?.items ?? [];
  const community = communityQuery.data?.items ?? [];
  // total 是后端回的真总数（不是本页条数）；老后端没回时退回本页条数，分页条自然只有一页。
  const communityTotal = communityQuery.data?.total ?? community.length;

  // 波 P103：翻页后把视口滚回名册顶部，否则人还停在上一页翻到的位置。
  const changeCommunityPage = (next: number) => {
    setPage(next);
    window.requestAnimationFrame(() => {
      registryRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  // 建队要先过选手资料审核（后端 403），前端先把入口关掉并说明原因，
  // 别让人填完一整个弹窗才被拒。
  const verified = user?.verifyStatus === "approved";
  const membersTotal = teams.reduce((sum, team) => sum + team.members.length, 0);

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
        title="我的战队"
        description="创建或加入 ApexNexus 战队：人数不限，满 3 人就能报名 20 队社区赛事；入队走转会邀请。"
        canonicalPath="/teams"
      />
      <TeamsHero
        token={Boolean(token)}
        stats={{ teams: teams.length, members: membersTotal }}
      />

      {!token ? (
        <GuestPanel />
      ) : (
        <section>
          <SectionTitle
            index="01 / ROSTER"
            title="我所在的战队"
            hint="战队人数不限，满 3 人就能报名；入队走转会邀请。"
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
              description="自己建一支；或在个人档案里开启「接受转会」，等队长发转会邀请。"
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

      <section id="squad-registry" className="cv-auto" ref={registryRef}>
        <SectionTitle
          index="02 / REGISTRY"
          title="社区战队名册"
          hint={`已登记 ${communityTotal} 支战队 · 点开查看阵容`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPickMode(m => !m);
                  setPicked(new Set());
                }}
                disabled={community.length === 0}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                {pickMode ? "退出选择" : "选择队徽"}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void runExportAll()} disabled={exporting || communityTotal === 0}>
                {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {exporting && progress ? `导出中 ${progress.done}/${progress.total}` : "导出全部队徽"}
              </Button>
              <Link to="/transfers?tab=pool">
                <Button variant="secondary" size="sm">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  转会选人
                </Button>
              </Link>
            </div>
          }
        />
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
            description="成为第一支在 ApexNexus 登记的战队。"
            action={<CreateTeamButton verified={verified} onOpen={openCreate} />}
          />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {community.map((team) => {
                const verify = teamVerifyMeta(team.verifyStatus);
                const isPicked = picked.has(team.id);
                return (
                  <div
                    key={team.id}
                    className={
                      "clip-notch-sm relative flex flex-col gap-2.5 border p-3 transition-colors " +
                      (pickMode && isPicked
                        ? "border-ember/70 bg-white/[0.06] ring-1 ring-ember/40"
                        : "border-line/70 bg-panel/50 hover:border-ember/50 hover:bg-white/[0.04]")
                    }
                    // 波 P110.5：选择模式下整卡点击切换勾选，Link 的跳转被拦下。
                    onClick={pickMode ? (e) => { e.preventDefault(); togglePick(team.id); } : undefined}
                  >
                    {pickMode && (
                      <span
                        aria-hidden
                        className={
                          "absolute right-2.5 top-2.5 z-10 flex h-5 w-5 items-center justify-center border " +
                          (isPicked ? "border-ember bg-ember/25 text-ember" : "border-line bg-void/60 text-muted")
                        }
                      >
                        {isPicked ? <Check className="h-3.5 w-3.5" /> : null}
                      </span>
                    )}
                    <Link to={`/teams/${team.id}`} className="group flex items-center gap-3">
                      <TeamLogo src={team.logoUrl} name={team.name} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-display text-sm font-semibold text-ink transition-colors group-hover:text-ember">
                          {team.name}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                          {team.tag} · {team.memberCount} 人
                        </div>
                      </div>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted transition-colors group-hover:text-ember" />
                    </Link>

                    {/* 2026-12-15 起不再标「我的战队」（维护者定的），这一行只在还没通过审核时挂红框 */}
                    {verify ? (
                      <div className="border-t border-line/60 pt-2">
                        <Badge tone={verify.tone}>{verify.label}</Badge>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {/* 波 P103：名册分页条——total 用后端真总数，不再把全队堆成一长串 */}
            <Pagination
              className="mt-3"
              page={page}
              total={communityTotal}
              pageSize={COMMUNITY_PAGE_SIZE}
              onChange={changeCommunityPage}
              totalLabel={`${communityTotal} 支战队`}
            />
          </>
        )}
      </section>

      {/* 2026-12-15 去掉了「建队节奏」四步和「入队方式 · 转会邀请」两块（维护者定的） */}
      <section className="relative overflow-hidden border border-line/70">
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/80 to-void/30" />
        <div className="scanline absolute inset-0" />
        <div className="relative flex flex-col items-start justify-between gap-5 p-6 sm:flex-row sm:items-center sm:p-8">
          <div>
            <h3 className="font-display text-2xl font-bold uppercase tracking-[0.06em] text-ink">
              阵容齐整即可报名
            </h3>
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

      {/* 波 P110.5：选择模式浮动批量条——底部居中，选中数 + 本页全选 + 导出选中。 */}
      {pickMode && (
        <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
          <div className="flex flex-wrap items-center gap-2 border border-ember/40 bg-void/95 px-4 py-2.5 shadow-[0_8px_32px_rgba(0,0,0,0.5)] backdrop-blur">
            <span className="font-mono text-xs uppercase tracking-[0.16em] text-muted">已选 {picked.size} 支</span>
            <Button size="sm" variant="secondary" onClick={() => setPicked(new Set(community.map(t => t.id)))} disabled={community.length === 0}>
              本页全选
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setPicked(new Set())} disabled={picked.size === 0}>
              清空
            </Button>
            <Button
              size="sm"
              onClick={() => void runExport(community.filter(t => picked.has(t.id)))}
              disabled={exporting || picked.size === 0}
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {exporting && progress ? `导出中 ${progress.done}/${progress.total}` : "导出选中队徽"}
            </Button>
          </div>
        </div>
      )}

      <CreateTeamDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
