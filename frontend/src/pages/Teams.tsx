import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Crosshair,
  LogIn,
  Plus,
  Radar,
  ShieldHalf,
  Ticket,
  UserRoundPlus,
  Users,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { EmptyState, PageHeader, SectionTitle, TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/misc";
import { CreateTeamDialog, JoinTeamDialog } from "@/features/team/dialogs";
import {
  InviteCodeChip,
  MemberAvatar,
  RankTag,
  RoleBadge,
} from "@/features/team/shared";
import { api, qk } from "@/lib/api";
import type { TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const SELLING_POINTS: { icon: typeof Users; title: string; text: string }[] = [
  {
    icon: Users,
    title: "三人主力阵容",
    text: "3 名主力 + 1 名替补的固定编制，满 3 主力即刻具备赛事报名资格。",
  },
  {
    icon: Ticket,
    title: "邀请码入队",
    text: "队长生成 6 位邀请码，队员输入即可精准入队，无需重复审核。",
  },
  {
    icon: Radar,
    title: "替补轮换",
    text: "替补席位独立可见，训练与正赛轮换一目了然，不占主力名额。",
  },
];

function GuestPanel() {
  return (
    <div className="space-y-6">
      <Card className="scanline relative overflow-hidden p-8">
        <div className="hud-grid animate-drift pointer-events-none absolute inset-0 opacity-30" />
        <div className="relative max-w-xl space-y-4">
          <span className="font-mono text-[10px] uppercase tracking-[0.35em] text-ember">
            squad ops · 需要登录
          </span>
          <h2 className="font-display text-3xl font-bold uppercase tracking-[0.04em] text-white">
            先建立你的战术小队
          </h2>
          <p className="text-sm leading-relaxed text-muted">
            登录后即可创建战队、生成邀请码、管理主力与替补席位，并以队长身份报名 ApexNexus 赛事。
            未登录状态下你仍可以浏览自由人列表。
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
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
      </Card>

      <div className="grid gap-4 md:grid-cols-3">
        {SELLING_POINTS.map((point) => {
          const Icon = point.icon;
          return (
            <Card key={point.title} className="p-5">
              <div className="flex items-center gap-2">
                <span className="clip-notch-sm flex h-8 w-8 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="font-display text-base font-semibold uppercase tracking-[0.1em] text-ink">
                  {point.title}
                </h3>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted">{point.text}</p>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function TeamCard({ team }: { team: TeamView }) {
  const starters = team.members.filter((member) => member.role !== "sub");
  const emptySeats = Math.max(0, 4 - team.members.length);

  return (
    <Card className="group relative flex flex-col overflow-hidden p-5 transition-colors hover:border-ember/40">
      <div className="pointer-events-none absolute inset-0 hud-grid opacity-20" />
      <div className="relative flex items-start gap-4">
        <TeamLogo src={team.logoUrl} name={team.name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-display text-xl font-bold uppercase tracking-[0.06em] text-white">
              {team.name}
            </h3>
            <Badge tone="ember">{team.tag}</Badge>
          </div>
          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">
            {team.description ? team.description : "队长还没有填写战术简介。"}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
            <span className="text-ion">{team.memberCount}/4 人</span>
            <span className="text-line">|</span>
            <span>主力 {starters.length}/3</span>
            <span className="text-line">|</span>
            <span>
              替补 {team.members.filter((member) => member.role === "sub").length}/1
            </span>
          </div>
        </div>
      </div>

      <ul className="relative mt-4 space-y-1.5">
        {team.members.slice(0, 4).map((member) => (
          <li key={member.userId} className="flex items-center gap-2">
            <MemberAvatar
              name={member.username}
              avatarUrl={member.avatarUrl}
              className="h-6 w-6 text-[9px]"
            />
            <span className="truncate text-xs text-ink">{member.username}</span>
            <RankTag tier={member.rankTier} rp={null} className="ml-auto text-[10px]" />
            <RoleBadge role={member.role} />
          </li>
        ))}
        {emptySeats > 0 ? (
          <li className="flex items-center gap-2 border-t border-dashed border-line/70 pt-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted/70">
            <UserRoundPlus className="h-3.5 w-3.5" />
            还有 {emptySeats} 个席位待招募
          </li>
        ) : null}
      </ul>

      <div className="relative mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-3">
        {team.inviteCode ? (
          <InviteCodeChip code={team.inviteCode} />
        ) : (
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/70">
            仅队长可见邀请码
          </span>
        )}
        <Link to={`/teams/${team.id}`}>
          <Button variant="secondary" size="sm">
            进入战队
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
        </Link>
      </div>
    </Card>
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

export default function Teams() {
  const token = useAuthStore((state) => state.token);
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  const teamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const teams = teamsQuery.data?.items ?? [];

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="squad registry"
        title="我的战队"
        description="管理你的战术小队：主力三人编制、替补轮换席位与邀请码入队。"
        actions={
          token ? (
            <>
              <Button variant="secondary" onClick={() => setJoinOpen(true)}>
                <Ticket className="h-4 w-4" />
                加入战队
              </Button>
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                创建战队
              </Button>
            </>
          ) : null
        }
      />

      {!token ? (
        <GuestPanel />
      ) : (
        <section>
          <SectionTitle
            index="01 / ROSTER"
            title="我所在的战队"
            hint="每支战队最多 3 名主力 + 1 名替补，队长可见邀请码。"
          />

          {teamsQuery.isLoading ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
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
                  <Button variant="secondary" onClick={() => setJoinOpen(true)}>
                    <Ticket className="h-4 w-4" />
                    加入战队
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {teams.map((team) => (
                <TeamCard key={team.id} team={team} />
              ))}
            </div>
          )}
        </section>
      )}

      <CreateTeamDialog open={createOpen} onOpenChange={setCreateOpen} />
      <JoinTeamDialog open={joinOpen} onOpenChange={setJoinOpen} />
    </div>
  );
}
