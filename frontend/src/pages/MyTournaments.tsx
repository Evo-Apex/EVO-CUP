import { lazy, Suspense, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  BadgeCheck,
  CalendarClock,
  FileClock,
  Trophy,
  Wrench,
} from "lucide-react";

import { Seo } from "@/components/Seo";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/hud";
import { Skeleton } from "@/components/ui/misc";
import { registrationNotice } from "@/features/tournament/registrationNotice";
import { api } from "@/lib/api";
import type { MyRegistrationRow, TournamentView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { isAdmin, useAuthStore } from "@/store/auth";
import { CaptainQqGroup } from "@/features/tournament/CaptainQqGroup";

// 波 P29b：办赛工作台并进本页——能办赛的人第四个 chip，内容就是原 /organizer 页。
const OrganizerPage = lazy(() => import("@/pages/Organizer"));

/* --------------------------------------------------------------------------
 * 波 P29：参与的赛事（原「我的赛事」位）
 *
 * Papa 口径：申请的比赛 + 参加的官方 / 社区赛事全在这页，按三段分：
 *   - 审核中：报名待审核或退回修改，包含早期 rejected 记录
 *   - 待开始：报名有效（confirmed / waitlist / pending 无审核闸）且赛事未落幕
 *   - 已结束：赛事 finished / cancelled，或报名被取消资格
 * 办赛工作台（/organizer）不删——能办赛的人从页头「办赛工作台」按钮进。
 * ------------------------------------------------------------------------ */

type Bucket = "review" | "upcoming" | "done";

const BUCKETS: { key: Bucket; label: string; icon: typeof FileClock }[] = [
  { key: "review", label: "审核中", icon: FileClock },
  { key: "upcoming", label: "待开始", icon: CalendarClock },
  { key: "done", label: "已结束", icon: Trophy },
];

/** 第四个 chip 的哨兵值：办赛工作台（波 P29b，仅能办赛的人可见）。 */
type TabKey = Bucket | "workbench";

function bucketOf(row: MyRegistrationRow): Bucket {
  const t = row.tournament;
  if (t.status === "finished" || t.status === "cancelled") return "done";
  if (row.status === "disqualified" || row.status === "withdrawn") return "done";
  if (row.reviewStatus === "pending" || row.reviewStatus === "info_requested" || row.reviewStatus === "rejected") return "review";
  return "upcoming";
}

export default function MyTournaments() {
  const [tab, setTab] = useState<TabKey>("review");
  const user = useAuthStore((state) => state.user);

  // 能办赛的闸与 AppShell 导航同款：admin / organizer 角色 / 队长自动授权键。
  const permsQuery = useQuery({
    queryKey: ["me", "permissions"],
    queryFn: () => api.get<{ permissions?: string[] }>("/me/permissions"),
    enabled: Boolean(user),
    staleTime: 60_000,
    retry: false,
  });
  const captainAllowed =
    permsQuery.data?.permissions?.includes("captain.tournaments.manage") ?? false;
  const canOrganize = isAdmin(user) || user?.role === "organizer" || captainAllowed;

  const query = useQuery({
    queryKey: ["me", "registrations"],
    queryFn: () => api.get<{ items: MyRegistrationRow[] }>("/me/registrations"),
    refetchOnWindowFocus: true,
  });

  const rows = query.data?.items ?? [];
  const grouped = useMemo(() => {
    const out: Record<Bucket, MyRegistrationRow[]> = { review: [], upcoming: [], done: [] };
    for (const row of rows) out[bucketOf(row)].push(row);
    return out;
  }, [rows]);

  const counts: Record<Bucket, number> = {
    review: grouped.review.length,
    upcoming: grouped.upcoming.length,
    done: grouped.done.length,
  };
  // 默认落在第一个非空分组：审核中 > 待开始 > 已结束。
  const firstBucket: Bucket = counts.review > 0 ? "review" : counts.upcoming > 0 ? "upcoming" : "done";
  const effectiveTab: TabKey = tab === "workbench" ? "workbench" : counts[tab] > 0 ? tab : firstBucket;
  const bucket: Bucket = effectiveTab === "workbench" ? firstBucket : effectiveTab;
  const list = grouped[bucket];

  return (
    <>
      <Seo title="参与的赛事" canonicalPath="/my-tournaments" noIndex />
      <div className="mx-auto w-full max-w-[1680px] space-y-6 px-4 py-8 sm:px-6 lg:px-10">
        {/* 页头 */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="font-mono text-[12px] uppercase tracking-[0.3em] text-muted">
              MY TOURNAMENTS · 参与的赛事
            </p>
            <h1 className="mt-1.5 font-display text-2xl font-bold uppercase tracking-wide text-ink">
              我报名 / 参加的每一场
            </h1>
            <p className="mt-1 font-mono text-[12px] tracking-[0.14em] text-muted">
              官方赛 · 社区赛 · 申请中的报名，全在这里
            </p>
          </div>
        </div>

        {/* 分段筛选 +（能办赛的人）办赛工作台 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line/70 pb-3">
          {BUCKETS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                "flex items-center gap-1.5 border px-3 py-1.5 font-mono text-[12px] uppercase tracking-[0.16em] transition-colors",
                effectiveTab === key
                  ? "border-ember/60 bg-ember/[0.08] text-ember"
                  : "border-line/80 text-muted hover:text-ink",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
              <span className="tabular-nums">{counts[key]}</span>
            </button>
          ))}
          {canOrganize ? (
            <button
              type="button"
              onClick={() => setTab("workbench")}
              className={cn(
                "ml-auto flex items-center gap-1.5 border px-3 py-1.5 font-mono text-[12px] uppercase tracking-[0.16em] transition-colors",
                effectiveTab === "workbench"
                  ? "border-ember/60 bg-ember/[0.08] text-ember"
                  : "border-line/80 text-muted hover:text-ink",
              )}
            >
              <Wrench className="h-3.5 w-3.5" />
              办赛工作台
            </button>
          ) : null}
        </div>

        {/* 办赛工作台：原 /organizer 页整体内嵌（懒加载，普通玩家不背这个 chunk）。 */}
        {effectiveTab === "workbench" ? (
          <Suspense fallback={<Skeleton className="h-96 w-full" />}>
            <OrganizerPage />
          </Suspense>
        ) : query.isLoading ? (
          <div className="grid gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        ) : query.isError ? (
          <EmptyState
            icon={<FileClock className="h-8 w-8" />}
            title="加载失败"
            description={(query.error as Error).message}
            action={
              <button
                type="button"
                onClick={() => void query.refetch()}
                className="border border-line/80 px-3 py-1.5 font-mono text-[12px] text-muted hover:text-ink"
              >
                重新加载
              </button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<CalendarClock className="h-8 w-8" />}
            title={
              bucket === "review"
                ? "没有等审核的报名"
                : bucket === "upcoming"
                  ? "没有待开始的赛事"
                  : "还没有已结束的记录"
            }
            description={
              bucket === "upcoming"
                ? "去赛事矩阵报个名，这里就会亮起来。"
                : "提交报名或打完一场后，这里会自动归档。"
            }
            action={
              <Link
                to="/tournaments"
                className="border border-ember/50 bg-ember/[0.08] px-3 py-1.5 font-mono text-[12px] uppercase tracking-[0.16em] text-ember"
              >
                去赛事矩阵
              </Link>
            }
          />
        ) : (
          <div className="grid gap-3">
            {list.map((row) => (
              <RegistrationRowCard key={row.id} row={row} bucket={bucket} />
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function RegistrationRowCard({ row, bucket }: { row: MyRegistrationRow; bucket: Bucket }) {
  const t: TournamentView = row.tournament;
  const notice = registrationNotice(row, t);
  const startsAt = new Date(t.startsAt).getTime();
  const countdown =
    startsAt > Date.now()
      ? formatCountdown(startsAt - Date.now())
      : null;

  return (
    <article className="clip-notch-sm group relative space-y-2 border border-line/70 bg-white/[0.02] p-4 transition-colors hover:border-ember/40 hover:bg-white/[0.04]">
      <Link to={`/tournaments/${encodeURIComponent(t.id)}`} aria-label={`进入赛场 · ${t.title}`}
        className="absolute inset-0 z-[5] focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ember" />
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-display text-base font-semibold tracking-wide text-ink group-hover:text-ember">
          {t.title}
        </span>
        <Badge tone={t.kind === "official" ? "ember" : "ion"}>
          {t.kind === "official" ? "官方赛事" : "社区赛事"}
        </Badge>
        {row.solo ? <Badge tone="muted">单人</Badge> : null}
        {row.teamName ? (
          <span className="font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
            {row.teamName}
            {row.teamTag ? ` · ${row.teamTag}` : ""}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-2">
          {countdown && bucket !== "done" ? (
            <span className="font-mono text-[12px] tabular-nums text-ion">{countdown}后开赛</span>
          ) : null}
          {notice ? <Badge tone={notice.tone}>{notice.label}</Badge> : <StatusBadge row={row} bucket={bucket} />}
        </span>
      </div>

      {notice ? (
        <div className="mt-2 space-y-1 break-words text-xs leading-relaxed">
          {notice.reason && <p className="whitespace-pre-wrap text-ink">{notice.reason}</p>}
          <p className="text-muted">{notice.detail}</p>
        </div>
      ) : bucket === "review" ? (
        <p className="mt-2 font-mono text-[12px] leading-relaxed tracking-[0.12em] text-flare">
          {(t.metalExemptionEnabled || t.greenExemptionEnabled) && row.manualReviewRequired
            ? "退回修改后已重交，等待赛管人工复核"
            : "报名已提交，等赛事组审核"}
          {row.reviewNote ? ` · ${row.reviewNote}` : ""}
        </p>
      ) : null}
      {bucket === "upcoming" && row.status === "waitlist" && row.waitlistPos > 0 ? (
        <p className="mt-2 font-mono text-[12px] tracking-[0.12em] text-muted">
          候补顺位 #{row.waitlistPos}，正选缺位自动递补
        </p>
      ) : null}
      {t.status === "cancelled" || t.status === "finished" ? (
        <p className="mt-2 font-mono text-[12px] tracking-[0.12em] text-muted">
          {t.status === "cancelled" ? "赛事已取消" : "赛事已结束"}
          {t.champion?.name ? ` · 冠军 ${t.champion.name}` : ""}
        </p>
      ) : null}
      <CaptainQqGroup tournamentId={t.id} />
    </article>
  );
}

function StatusBadge({ row, bucket }: { row: MyRegistrationRow; bucket: Bucket }) {
  if (bucket === "review") {
    return <Badge tone="warning">审核中</Badge>;
  }
  if (bucket === "done") {
    return row.tournament.status === "cancelled" ? (
      <Badge tone="muted">已取消</Badge>
    ) : (
      <Badge tone="success">已结束</Badge>
    );
  }
  switch (row.status) {
    case "pending":
      if (row.greenAutoApproved && row.reviewStatus === "approved") {
        return <Badge tone="ion">绿玩免审 · 待选</Badge>;
      }
      if (row.metalAutoApproved && row.reviewStatus === "approved") {
        return <Badge tone="ion">金属杯免审 · 待选</Badge>;
      }
      return <Badge tone="ion">{row.reviewStatus === "approved" ? "审核通过 · 待选" : "已报名 · 待选"}</Badge>;
    case "confirmed":
      if (row.slot === "substitute") return <Badge tone="muted">替补席</Badge>;
      return (
        <Badge tone="success">
          <BadgeCheck className="mr-0.5 h-3 w-3" />
          已确认
        </Badge>
      );
    case "waitlist":
      return <Badge tone="warning">候补</Badge>;
    default:
      return <Badge tone="ion">报名中</Badge>;
  }
}

function formatCountdown(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  return `${minutes} 分钟`;
}
