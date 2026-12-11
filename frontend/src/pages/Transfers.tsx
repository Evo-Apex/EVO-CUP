import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowLeftRight,
  Check,
  Inbox,
  Loader2,
  LogIn,
  Search,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";

import { EmptyState, PageHeader } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MemberAvatar, RankTag } from "@/features/team/shared";
import { useFreshMe } from "@/features/profile/useFreshMe";
import { api, qk } from "@/lib/api";
import { fromNow } from "@/lib/format";
import type {
  RankTier,
  TeamView,
  TransferOfferView,
  TransferView,
  VerifyStatus,
} from "@/lib/types";
import { useAuthStore } from "@/store/auth";

/* -------------------------------------------------------------------------- */
/* 选人池条目                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 选人池一行。
 *
 * 为什么不塞进 lib/types.ts：类型文件由多名 Agent 共写，
 * 这个响应只有本页消费，放本地既避免合并冲突，也能一眼看到「池子里到底有什么」。
 */
interface TransferPoolItem {
  userId: string;
  username: string;
  nickname: string;
  eaId: string;
  rankTier: RankTier | "";
  rankTierLabel: string;
  verifyStatus: VerifyStatus;
  avatarUrl: string;
  teamId: string;
  teamName: string;
}

const VERIFY_META: Record<VerifyStatus, { label: string; tone: BadgeProps["tone"] }> = {
  none: { label: "未提交审核", tone: "muted" },
  pending: { label: "待审核", tone: "warning" },
  approved: { label: "审核通过", tone: "success" },
  rejected: { label: "已驳回", tone: "ember" },
};

const OFFER_META: Record<TransferOfferView["status"], { label: string; tone: BadgeProps["tone"] }> = {
  pending: { label: "待处理", tone: "warning" },
  accepted: { label: "已接受", tone: "success" },
  declined: { label: "已拒绝", tone: "muted" },
  cancelled: { label: "已取消", tone: "muted" },
};

/** 昵称优先、用户名为兜底：老账号没填昵称时列表不能整列空白。 */
function displayName(name?: string | null, fallback?: string | null): string {
  const nickname = (name ?? "").trim();
  if (nickname) return nickname;
  const username = (fallback ?? "").trim();
  return username || "未知选手";
}

/* -------------------------------------------------------------------------- */
/* Tab                                                                         */
/* -------------------------------------------------------------------------- */

const TAB_KEYS = ["hall", "pool", "inbox"] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** 非法 / 缺省的 tab 一律回落到大厅：分享出去的坏链接不该白屏。 */
function parseTab(raw: string | null): TabKey {
  return raw === "pool" || raw === "inbox" ? raw : "hall";
}

/* -------------------------------------------------------------------------- */
/* 小组件                                                                      */
/* -------------------------------------------------------------------------- */

function VerifyBadge({ status }: { status?: VerifyStatus | string | null }) {
  const meta = VERIFY_META[(status ?? "none") as VerifyStatus] ?? VERIFY_META.none;
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

function LoginGuide({ title, description }: { title: string; description: string }) {
  return (
    <EmptyState
      title={title}
      description={description}
      icon={<LogIn className="h-6 w-6" />}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/login" state={{ from: "/transfers?tab=pool" }}>
            <Button size="sm">
              <LogIn className="h-3.5 w-3.5" />
              登录账号
            </Button>
          </Link>
          <Link to="/register">
            <Button size="sm" variant="secondary">
              注册新账号
            </Button>
          </Link>
        </div>
      }
    />
  );
}

function CardSkeleton() {
  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center gap-3">
        <Skeleton className="h-11 w-11" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      </div>
      <Skeleton className="h-3 w-full" />
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Transfers() {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const queryClient = useQueryClient();

  // 队长身份决定「邀请转会」按钮能不能点，进页面先对一次服务端 user。
  useFreshMe();

  const [searchParams, setSearchParams] = useSearchParams();
  // tab 落进 query string：/transfers?tab=pool 能被战队页直链过来，刷新也不丢当前视图。
  const tab = parseTab(searchParams.get("tab"));
  const setTab = (next: string) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === "hall") params.delete("tab");
        else params.set("tab", next);
        return params;
      },
      { replace: true },
    );
  };

  // 搜索框即时输入、请求防抖：每敲一个字打一次接口既浪费也会让列表闪烁。
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 320);
    return () => window.clearTimeout(timer);
  }, [search]);

  const [offerTarget, setOfferTarget] = useState<TransferPoolItem | null>(null);
  const [offerMessage, setOfferMessage] = useState("");

  const hallQuery = useQuery({
    queryKey: ["transfer-hall"],
    queryFn: () => api.get<{ items: TransferView[] }>("/transfers?limit=60"),
    staleTime: 30_000,
  });

  const poolQuery = useQuery({
    queryKey: ["transfer-pool", term],
    queryFn: () => {
      const params = new URLSearchParams({ limit: "60" });
      if (term) params.set("q", term);
      return api.get<{ items: TransferPoolItem[] }>(`/transfers/pool?${params.toString()}`);
    },
    // 池子有 EA ID 与段位，接口本身就要登录；未登录时不必白跑一趟。
    enabled: Boolean(token) && tab === "pool",
  });

  const inboxQuery = useQuery({
    queryKey: ["transfer-inbox"],
    queryFn: () => api.get<{ items: TransferOfferView[] }>("/me/transfers"),
    enabled: Boolean(token),
  });

  // 谁能发报价由后端判（仅队长）；前端拿「我的战队」只是为了把按钮先置灰并给出理由。
  const myTeamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const captainTeam = useMemo(() => {
    if (!user) return null;
    return (myTeamsQuery.data?.items ?? []).find((team) => team.captainId === user.id) ?? null;
  }, [myTeamsQuery.data, user]);
  const captainTeamFull = captainTeam ? captainTeam.members.length >= 4 : false;

  const hall = hallQuery.data?.items ?? [];
  const pool = poolQuery.data?.items ?? [];
  const inbox = inboxQuery.data?.items ?? [];
  const pendingOffers = inbox.filter((item) => item.status === "pending").length;

  const offerMutation = useMutation({
    mutationFn: (vars: { userId: string; message: string }) =>
      api.post<TransferOfferView>("/transfers/offers", {
        userId: vars.userId,
        message: vars.message,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["transfer-pool"] });
      void queryClient.invalidateQueries({ queryKey: ["transfer-inbox"] });
      toast.success("转会邀请已发出，等对方在收件箱处理");
      setOfferTarget(null);
      setOfferMessage("");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const acceptMutation = useMutation({
    mutationFn: (id: string) => api.post<TransferView>(`/transfers/offers/${id}/accept`),
    onSuccess: (transfer) => {
      // 接受 = 真的换队：收件箱、池子、大厅、我的战队四处缓存都会过期。
      void queryClient.invalidateQueries({ queryKey: ["transfer-inbox"] });
      void queryClient.invalidateQueries({ queryKey: ["transfer-pool"] });
      void queryClient.invalidateQueries({ queryKey: ["transfer-hall"] });
      void queryClient.invalidateQueries({ queryKey: qk.myTeams() });
      const teamName = transfer?.toTeam?.name;
      toast.success(teamName ? `已转会加入 ${teamName}` : "转会已接受");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const declineMutation = useMutation({
    // 后端回 204，api.post 会解析成 undefined，这里不读返回值。
    mutationFn: (id: string) => api.post<void>(`/transfers/offers/${id}/decline`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["transfer-inbox"] });
      toast.success("已拒绝这条转会邀请");
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const offerBlockedReason = !user
    ? "请先登录"
    : !captainTeam
      ? "仅队长可发起转会邀请"
      : captainTeamFull
        ? "你的战队已满员，先清出席位再邀请"
        : "";
  const busy = offerMutation.isPending || acceptMutation.isPending || declineMutation.isPending;

  return (
    <div className="space-y-6">
      <Seo
        title="转会大厅 · 选人池与转会收件箱"
        description="ApexNexus 转会大厅：公开的转会流水、队长可挖角的选人池，以及选手处理转会邀请的收件箱。"
        canonicalPath="/transfers"
      />

      <PageHeader
        eyebrow="TRANSFER WINDOW · 转会窗口"
        title="转会大厅"
        description="大厅公开所有已完成的转会；队长可在选人池向开放转会的选手发出邀请，选手在收件箱里决定接受或拒绝。"
        actions={
          <>
            {token ? (
              <Link to="/profile">
                <Button variant="secondary" size="sm">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  转会开关
                </Button>
              </Link>
            ) : null}
            <Link to="/teams">
              <Button variant="outline" size="sm">
                <Users className="h-3.5 w-3.5" />
                战队名册
              </Button>
            </Link>
          </>
        }
      />

      <Tabs value={tab} defaultValue="hall" onValueChange={setTab}>
        <TabsList className="w-full justify-start sm:w-auto">
          <TabsTrigger value="hall">转会大厅</TabsTrigger>
          <TabsTrigger value="pool">选人池</TabsTrigger>
          <TabsTrigger value="inbox">
            我的收件箱
            {pendingOffers > 0 ? (
              <span className="ml-1.5 border border-ember/40 bg-ember/10 px-1 font-mono text-[11px] text-ember">
                {pendingOffers}
              </span>
            ) : null}
          </TabsTrigger>
        </TabsList>

        {/* ---------------------------------------------------------------- */}
        {/* 转会大厅（公开）                                                   */}
        {/* ---------------------------------------------------------------- */}
        <TabsContent value="hall" className="mt-4">
          {hallQuery.isLoading ? (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <CardSkeleton />
              <CardSkeleton />
              <CardSkeleton />
            </div>
          ) : hallQuery.isError ? (
            <EmptyState
              title="转会大厅读取失败"
              description={(hallQuery.error as Error).message}
              icon={<ArrowLeftRight className="h-6 w-6" />}
              action={
                <Button variant="secondary" size="sm" onClick={() => void hallQuery.refetch()}>
                  重新加载
                </Button>
              }
            />
          ) : hall.length === 0 ? (
            <EmptyState
              title="还没有转会记录"
              description="选手接受转会邀请后，这笔转会会出现在这里。"
              icon={<ArrowLeftRight className="h-6 w-6" />}
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {hall.map((row) => (
                <Card key={row.id} className="flex flex-col gap-3 p-4">
                  <div className="flex items-center gap-3">
                    <MemberAvatar
                      name={displayName(row.user?.username)}
                      avatarUrl={row.user?.avatarUrl}
                      className="h-11 w-11 text-sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-display text-base font-semibold tracking-[0.06em] text-ink">
                        {displayName(row.user?.username)}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[12px] text-muted">
                          EA ID：{row.user?.eaId ? row.user.eaId : "未填写"}
                        </span>
                        {/* 大厅响应只带 EA ID，没有 rankTier，这里不硬塞段位徽章 */}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-line/60 pt-2.5 text-xs text-muted">
                    {row.fromTeam ? (
                      <Link to={`/teams/${row.fromTeam.id}`} className="text-muted hover:text-ember">
                        {row.fromTeam.name}
                      </Link>
                    ) : (
                      <span>自由身</span>
                    )}
                    <ArrowRight className="h-3.5 w-3.5 text-ember" />
                    {row.toTeam ? (
                      <Link to={`/teams/${row.toTeam.id}`} className="text-ink hover:text-ember">
                        {row.toTeam.name}
                      </Link>
                    ) : (
                      <span>未知战队</span>
                    )}
                    <span className="ml-auto font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                      {fromNow(row.createdAt)}
                    </span>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {/* ---------------------------------------------------------------- */}
        {/* 选人池（需登录）                                                   */}
        {/* ---------------------------------------------------------------- */}
        <TabsContent value="pool" className="mt-4">
          {!token ? (
            <LoginGuide
              title="登录后可查看选人池"
              description="选人池里带 EA ID 与段位，属于选手资料，需要登录才能浏览。"
            />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative w-full sm:max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="搜索昵称 / 用户名 / EA ID"
                    aria-label="搜索转会选手"
                    className="pl-9"
                  />
                </div>
                <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                  {poolQuery.isLoading ? "检索中…" : `${pool.length} 名开放转会的选手`}
                </span>
              </div>

              {offerBlockedReason ? (
                <p className="border border-line/80 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
                  {offerBlockedReason}。发起转会需要你是队长、对方已开启「接受转会」、你的战队还有空席位。
                </p>
              ) : null}

              {poolQuery.isLoading ? (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  <CardSkeleton />
                  <CardSkeleton />
                  <CardSkeleton />
                </div>
              ) : poolQuery.isError ? (
                <EmptyState
                  title="选人池读取失败"
                  description={(poolQuery.error as Error).message}
                  icon={<Users className="h-6 w-6" />}
                  action={
                    <Button variant="secondary" size="sm" onClick={() => void poolQuery.refetch()}>
                      重新加载
                    </Button>
                  }
                />
              ) : pool.length === 0 ? (
                <EmptyState
                  title={term ? "没有匹配的选手" : "选人池还是空的"}
                  description={
                    term
                      ? "换个昵称、用户名或 EA ID 再试一次。"
                      : "选手在个人档案里打开「接受转会」后，就会出现在这里。"
                  }
                  icon={<Users className="h-6 w-6" />}
                />
              ) : (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {pool.map((row) => {
                    const name = displayName(row.nickname, row.username);
                    const isSelf = user?.id === row.userId;
                    return (
                      <Card key={row.userId} className="flex flex-col gap-3 p-4">
                        <div className="flex items-center gap-3">
                          <MemberAvatar name={name} avatarUrl={row.avatarUrl} className="h-11 w-11 text-sm" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-display text-base font-semibold tracking-[0.06em] text-ink">
                              {name}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <RankTag tier={row.rankTier} className="text-[12px]" />
                              <VerifyBadge status={row.verifyStatus} />
                            </div>
                          </div>
                        </div>

                        <div className="space-y-1 border-t border-line/60 pt-2.5">
                          <div className="font-mono text-[12px] text-muted">
                            EA ID：{row.eaId ? row.eaId : "未填写"}
                          </div>
                          <div className="font-mono text-[12px] text-muted">
                            当前战队：
                            {row.teamId ? (
                              <Link to={`/teams/${row.teamId}`} className="text-ink hover:text-ember">
                                {row.teamName || "查看战队"}
                              </Link>
                            ) : (
                              <span>自由身</span>
                            )}
                          </div>
                        </div>

                        <div className="mt-auto flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                            @{row.username}
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={Boolean(offerBlockedReason) || isSelf || busy}
                            title={
                              isSelf
                                ? "不能邀请自己"
                                : offerBlockedReason || "发出转会邀请"
                            }
                            onClick={() => {
                              setOfferTarget(row);
                              setOfferMessage("");
                            }}
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5" />
                            邀请转会
                          </Button>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </TabsContent>

        {/* ---------------------------------------------------------------- */}
        {/* 我的收件箱（需登录）                                               */}
        {/* ---------------------------------------------------------------- */}
        <TabsContent value="inbox" className="mt-4">
          {!token ? (
            <LoginGuide
              title="登录后可查看转会收件箱"
              description="队长发出的转会邀请会进到这里，需要你本人决定接受或拒绝。"
            />
          ) : inboxQuery.isLoading ? (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <CardSkeleton />
              <CardSkeleton />
              <CardSkeleton />
            </div>
          ) : inboxQuery.isError ? (
            <EmptyState
              title="收件箱读取失败"
              description={(inboxQuery.error as Error).message}
              icon={<Inbox className="h-6 w-6" />}
              action={
                <Button variant="secondary" size="sm" onClick={() => void inboxQuery.refetch()}>
                  重新加载
                </Button>
              }
            />
          ) : inbox.length === 0 ? (
            <EmptyState
              title="收件箱是空的"
              description="在个人档案里打开「接受转会」，队长才能在选人池里找到你并发出邀请。"
              icon={<Inbox className="h-6 w-6" />}
              action={
                <Link to="/profile">
                  <Button size="sm" variant="secondary">
                    去个人档案
                  </Button>
                </Link>
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {inbox.map((offer) => {
                const meta = OFFER_META[offer.status] ?? OFFER_META.pending;
                const pending = offer.status === "pending";
                const fromName = offer.fromTeam?.name ?? "无战队";
                return (
                  <Card key={offer.id} className="flex flex-col gap-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-ember/80">
                          转会邀请
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-display text-base font-semibold text-ink">{fromName}</span>
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ember" />
                          <span className="truncate font-display text-base font-semibold text-ink">
                            {offer.toTeam?.name ?? "邀请方战队"}
                          </span>
                        </div>
                      </div>
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </div>

                    <p className="text-xs leading-relaxed text-muted">
                      {offer.message && offer.message.trim().length > 0
                        ? offer.message
                        : "队长没有留言，直接发出了邀请。"}
                    </p>

                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2.5">
                      <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                        {fromNow(offer.createdAt)}
                        {offer.handledAt ? ` · 处理于 ${fromNow(offer.handledAt)}` : ""}
                      </span>
                      {pending ? (
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => acceptMutation.mutate(offer.id)}
                          >
                            {acceptMutation.isPending ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            接受
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => declineMutation.mutate(offer.id)}
                          >
                            <X className="h-3.5 w-3.5" />
                            拒绝
                          </Button>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                          已处理
                        </span>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* 转会邀请弹窗：只在选中某个人时挂载内容，关掉即清空草稿 */}
      <Dialog
        open={offerTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setOfferTarget(null);
            setOfferMessage("");
          }
        }}
        title={offerTarget ? `邀请 ${displayName(offerTarget.nickname, offerTarget.username)} 转会` : "邀请转会"}
        description="留言会出现在对方的转会收件箱里，最多 200 字。"
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setOfferTarget(null)} disabled={offerMutation.isPending}>
              取消
            </Button>
            <Button
              type="button"
              disabled={offerMutation.isPending || offerMessage.trim().length > 200}
              onClick={() => {
                if (!offerTarget) return;
                offerMutation.mutate({ userId: offerTarget.userId, message: offerMessage.trim() });
              }}
            >
              {offerMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowLeftRight className="h-4 w-4" />
              )}
              发出邀请
            </Button>
          </>
        }
      >
        {offerTarget ? (
          <div className="space-y-4">
            <div className="clip-notch-sm border border-line/80 bg-black/30 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-lg font-bold uppercase tracking-[0.08em] text-ink">
                  {displayName(offerTarget.nickname, offerTarget.username)}
                </span>
                <RankTag tier={offerTarget.rankTier} className="text-[12px]" />
                <VerifyBadge status={offerTarget.verifyStatus} />
              </div>
              <p className="mt-2 font-mono text-[12px] text-muted">
                EA ID：{offerTarget.eaId ? offerTarget.eaId : "未填写"} · 当前战队：
                {offerTarget.teamName || "自由身"}
              </p>
              <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
                邀请方：{captainTeam?.name ?? "我的战队"}
              </p>
            </div>

            <div className="flex flex-col">
              <Label htmlFor="offer-message">留言（选填，最多 200 字）</Label>
              <Textarea
                id="offer-message"
                value={offerMessage}
                onChange={(event) => setOfferMessage(event.target.value)}
                placeholder="说明战术定位、训练时段、赛事安排……"
                maxLength={200}
                className="min-h-24"
              />
              <p className="mt-1 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
                {offerMessage.trim().length}/200
              </p>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
