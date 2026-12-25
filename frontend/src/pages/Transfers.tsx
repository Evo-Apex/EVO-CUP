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
import { Pagination } from "@/components/Pagination";
import { Seo } from "@/components/Seo";
import { useBrand } from "@/lib/brand";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { MemberAvatar } from "@/features/team/shared";
import { useFreshMe } from "@/features/profile/useFreshMe";
import { api, qk } from "@/lib/api";
import { fromNow } from "@/lib/format";
import type {
  MercenaryMarketRow,
  TeamView,
  TransferOfferView,
  TransferView,
  VerifyStatus,
} from "@/lib/types";
import { MERCENARY_QUERY_ROOT } from "@/features/mercenary/shared";
import { useAuthStore } from "@/store/auth";

/* -------------------------------------------------------------------------- */
/* 自由选手市场条目                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 自由选手市场一行。
 *
 * 为什么不塞进 lib/types.ts：类型文件由多名 Agent 共写，
 * 这个响应只有本页消费，放本地既避免合并冲突，也能一眼看到「池子里到底有什么」。
 */
interface TransferPoolItem {
  userId: string;
  username: string;
  nickname: string;
  eaId: string;
  verifyStatus: VerifyStatus;
  avatarUrl: string;
  teamId: string;
  teamName: string;
  /** 个人 ELO，没打过比赛的是起评分 2400。 */
  eloRating: number;
  /** 打过至少一局的 ApexNexus 赛事数。 */
  tournamentsPlayed: number;
}

/**
 * 波 P103：分页步长。佣兵市场与自由选手市场共用，固定每页 50——
 * 只作分页粒度，不再是「写死上限」（P102 的 cap 200 随加载更多一起退役）。
 */
const PAGE_SIZE = 50;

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

const TAB_KEYS = ["hall", "pool", "invite", "mercenary", "inbox"] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** 非法 / 缺省的 tab 一律回落到大厅：分享出去的坏链接不该白屏。 */
function parseTab(raw: string | null): TabKey {
  return raw === "pool" || raw === "invite" || raw === "mercenary" || raw === "inbox" ? raw : "hall";
}

/* -------------------------------------------------------------------------- */
/* 小组件                                                                      */
/* -------------------------------------------------------------------------- */

/** ELO 显示成整数：池子里只用来比个高低，小数位没意义；没数据时按起评分 2400。 */
function formatElo(rating?: number | null): string {
  return String(Math.round(rating && rating > 0 ? rating : 2400));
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
    const timer = window.setTimeout(() => {
      setTerm(search.trim());
      // 波 P103：自由选手市场搜索词变了同样回第 1 页（与佣兵市场同款逻辑）。
      setPoolPage(1);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [search]);

  const [offerTarget, setOfferTarget] = useState<TransferPoolItem | null>(null);
  const [offerMessage, setOfferMessage] = useState("");

  // 佣兵市场（波 J）：公开只读列表；邀请打队长那套 /teams/:id/mercenaries。
  // 波 P103：mercLimit/poolLimit（加载更多累加）→ mercPage/poolPage 真分页（1-based）。
  // 后端已回 {items, total}，前端换算 offset=(page-1)*PAGE_SIZE；
  // 搜索词变化时重置回第 1 页，否则新词会从旧列表的中间页开始找。
  const [mercSearch, setMercSearch] = useState("");
  const [mercPage, setMercPage] = useState(1);
  const [poolPage, setPoolPage] = useState(1);
  const [mercTerm, setMercTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setMercTerm(mercSearch.trim());
      setMercPage(1);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [mercSearch]);

  const mercQuery = useQuery({
    queryKey: ["mercenary-market", mercTerm, mercPage],
    queryFn: () => {
      const params = new URLSearchParams();
      if (mercTerm) params.set("q", mercTerm);
      // 波 P103：固定 limit=PAGE_SIZE + offset 翻页，total 取后端真总数。
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String((mercPage - 1) * PAGE_SIZE));
      return api.get<{ items: MercenaryMarketRow[]; total: number }>(`/mercenary-market?${params.toString()}`);
    },
    staleTime: 30_000,
  });
  const mercs = mercQuery.data?.items ?? [];
  const mercTotal = mercQuery.data?.total ?? mercs.length;

  const mercInvite = useMutation({
    mutationFn: (row: MercenaryMarketRow) =>
      api.post(`/teams/${captainTeam?.id ?? ""}/mercenaries`, { userId: row.userId }),
    onSuccess: (_data, row) => {
      toast.success(`已邀请 ${displayName(row.nickname, row.username)} 当佣兵，等对方同意`);
      void queryClient.invalidateQueries({ queryKey: MERCENARY_QUERY_ROOT });
      void queryClient.invalidateQueries({ queryKey: ["mercenary-market"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const hallQuery = useQuery({
    queryKey: ["transfer-hall"],
    queryFn: () => api.get<{ items: TransferView[] }>("/transfers?limit=60"),
    staleTime: 30_000,
  });

  // 波 P104：市场分离——pool tab 查自由人（纯无队），invite tab 查转会邀请
  // （有队且开了「接受转会」）。同一份列表 JSX 两个 tab 共用，只有 mode 维不同。
  const poolMode = tab === "invite" ? "invite" : "free";
  const poolQuery = useQuery({
    queryKey: ["transfer-pool", poolMode, term, poolPage],
    queryFn: () => {
      // 波 P103：limit/offset 真分页，生产 414 人不再被 60/200 截断。
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String((poolPage - 1) * PAGE_SIZE),
        mode: poolMode,
      });
      if (term) params.set("q", term);
      return api.get<{ items: TransferPoolItem[]; total: number }>(`/transfers/pool?${params.toString()}`);
    },
    // 池子有 EA ID，接口本身就要登录；未登录时不必白跑一趟。
    enabled: Boolean(token) && (tab === "pool" || tab === "invite"),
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

  const hall = hallQuery.data?.items ?? [];
  const pool = poolQuery.data?.items ?? [];
  const poolTotal = poolQuery.data?.total ?? pool.length;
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

  const offerBlockedReason = !user ? "请先登录" : !captainTeam ? "仅队长可发起转会邀请" : "";
  const brand = useBrand();
  const busy = offerMutation.isPending || acceptMutation.isPending || declineMutation.isPending;

  // 波 P104：pool 与 invite 两个 tab 共用这份列表——mode 维由 poolQuery 带，
  // 文案按 poolMode 分叉（自由人市场 vs 转会邀请）。
  const renderPoolContent = () => {
    const isInvite = poolMode === "invite";
    if (!token) {
      return (
        <LoginGuide
          title={isInvite ? "登录后可查看转会邀请" : "登录后可查看自由选手市场"}
          description={
            isInvite
              ? "转会邀请里是有战队且开了「接受转会」的选手，带 EA ID，需要登录才能浏览。"
              : "自由选手市场里带 EA ID，属于选手资料，需要登录才能浏览。"
          }
        />
      );
    }
    return (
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
            {/* 波 P103：分页模式下「已显示 M」意义不大（分页条自带第 X/Y 页），只报真总数。 */}
            {poolQuery.isLoading
              ? "检索中…"
              : isInvite
                ? `共 ${poolTotal} 名可转会选手`
                : `共 ${poolTotal} 名可邀请选手`}
          </span>
        </div>

        {offerBlockedReason ? (
          <p className="border border-line/80 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
            {offerBlockedReason}。发起邀请需要你是队长；挖在队里的人需要对方已开启「接受转会」，自由身不需要。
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
            title={isInvite ? "转会邀请读取失败" : "自由选手市场读取失败"}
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
            title={term ? "没有匹配的选手" : isInvite ? "还没有可转会的选手" : "自由选手市场还是空的"}
            description={
              term
                ? "换个昵称、用户名或 EA ID 再试一次。"
                : isInvite
                  ? "在队选手打开个人档案里的「接受转会」后，会出现在这里供队长挖角。"
                  : "没有战队的选手默认就在市场里；有战队的选手去「转会邀请」tab 看。"
            }
            icon={<Users className="h-6 w-6" />}
          />
        ) : (
          <div id="pool-list" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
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
                      {/* 2026-12-15 起不显示审核状态和 EA ID，改成 ELO 和参赛场数（维护者定的） */}
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-mono text-[12px] text-muted">
                        <span>
                          ELO <span className="tabular-nums text-ink">{formatElo(row.eloRating)}</span>
                        </span>
                        <span>
                          参赛 <span className="tabular-nums text-ink">{row.tournamentsPlayed ?? 0}</span> 场
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1 border-t border-line/60 pt-2.5">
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
        {/* 波 P103：P102 的「加载更多」（60 步进、200 封顶）退役，换真分页条。
            翻页后滚回列表顶部，否则用户翻到第 3 页还停在第 2 页的页尾。 */}
        {pool.length > 0 ? (
          <Pagination
            page={poolPage}
            total={poolTotal}
            pageSize={PAGE_SIZE}
            onChange={(next) => {
              setPoolPage(next);
              document.getElementById("pool-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            totalLabel={isInvite ? `共 ${poolTotal} 名可转会选手` : `共 ${poolTotal} 名可邀请选手`}
            className="mt-1"
          />
        ) : null}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <Seo
        title="招募大厅 · 自由选手市场、佣兵市场与转会收件箱"
        description={`${brand.name} 招募大厅：公开的转会流水、队长可挖角的自由选手市场、可接雇佣兵市场的佣兵市场，以及选手处理转会邀请的收件箱。`}
        canonicalPath="/transfers"
      />

      <PageHeader
        eyebrow="RECRUIT WINDOW · 招募窗口"
        title="招募大厅"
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
          <TabsTrigger value="hall">招募大厅</TabsTrigger>
          <TabsTrigger value="pool">自由选手市场</TabsTrigger>
          <TabsTrigger value="invite">转会邀请</TabsTrigger>
          <TabsTrigger value="mercenary">佣兵市场</TabsTrigger>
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
              title="招募大厅读取失败"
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
        {/* 自由选手市场（需登录）——波 P104 分离：pool=纯无队，invite=有队开转会 */}
        {/* ---------------------------------------------------------------- */}
        <TabsContent value="pool" className="mt-4">
          {renderPoolContent()}
        </TabsContent>

        <TabsContent value="invite" className="mt-4">
          {renderPoolContent()}
        </TabsContent>

        {/* ---------------------------------------------------------------- */}
        {/* 佣兵市场（公开只读，队长可邀请）                                   */}
        {/* ---------------------------------------------------------------- */}
        <TabsContent value="mercenary" className="mt-4">
          <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full sm:max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <Input
                  value={mercSearch}
                  onChange={(event) => setMercSearch(event.target.value)}
                  placeholder="搜索昵称 / 用户名 / EA ID"
                  aria-label="搜索佣兵"
                  className="pl-9"
                />
              </div>
              <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
                {/* 波 P103：同上，分页条自带页码与总数，顶部只留计数。 */}
                {mercQuery.isLoading ? "检索中…" : `共 ${mercTotal} 名可接雇佣的佣兵`}
              </span>
            </div>

            <p className="border border-line/80 bg-white/[0.03] px-4 py-3 text-xs leading-relaxed text-muted">
              {captainTeam
                ? `以队长 ${captainTeam.name} 的身份邀请：对方同意后成为本队佣兵，报名最多算 2 人进人数，一人最多 3 支战队。有战队的选手也能被雇——同一场比赛两队都报名了同一个人时，报名查重会拦下后报的那边。`
                : token
                  ? "佣兵市场列出打开「可接雇佣兵」的选手——有战队的也能被雇；队长点卡片上的邀请，对方同意后成为本队佣兵（报名最多算 2 人，一人最多 3 支战队）。"
                  : "佣兵市场列出打开「可接雇佣兵」的选手（有战队的也在，卡片标明当前战队）；登录后浏览，队长可直接在卡片上邀请。"}
            </p>

            {mercQuery.isLoading ? (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <CardSkeleton />
                <CardSkeleton />
                <CardSkeleton />
              </div>
            ) : mercQuery.isError ? (
              <EmptyState
                title="佣兵市场读取失败"
                description={(mercQuery.error as Error).message}
                icon={<Users className="h-6 w-6" />}
                action={
                  <Button variant="secondary" size="sm" onClick={() => void mercQuery.refetch()}>
                    重新加载
                  </Button>
                }
              />
            ) : mercs.length === 0 ? (
              <EmptyState
                title={mercTerm ? "没有匹配的佣兵" : "佣兵市场还是空的"}
                description={
                  mercTerm
                    ? "换个昵称或用户名再试一次。"
                    : "选手在个人档案里打开「可接雇佣兵」且不在任何战队时，就会出现在这里。"
                }
                icon={<Users className="h-6 w-6" />}
              />
            ) : (
              <div id="mercenary-list" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {mercs.map((row) => {
                  const name = displayName(row.nickname, row.username);
                  return (
                    <Card key={row.userId} className="flex flex-col gap-3 p-4">
                      <div className="flex items-center gap-3">
                        <MemberAvatar name={name} avatarUrl={row.avatarUrl} className="h-11 w-11 text-sm" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-display text-base font-semibold tracking-[0.06em] text-ink">
                            {name}
                          </div>
                          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-mono text-[12px] text-muted">
                            <span>
                              ELO <span className="tabular-nums text-ink">{formatElo(row.eloRating)}</span>
                            </span>
                            <span>{row.rankTierLabel || row.rankTier || "未定段"}</span>
                            <span>
                              已任 <span className="tabular-nums text-ink">{row.teams}</span>/3 队佣兵
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 波 P105：有队的人也在市场里，标明当前战队让队长知道挖的是谁队里的人。 */}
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

                      {row.bio && row.bio.trim() ? (
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted">{row.bio}</p>
                      ) : null}

                      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line/60 pt-2.5">
                        <span className="truncate font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                          @{row.username}
                        </span>
                        {captainTeam ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={mercInvite.isPending}
                            onClick={() => mercInvite.mutate(row)}
                          >
                            邀请佣兵
                          </Button>
                        ) : (
                          <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                            队长可邀请
                          </span>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
            {/* 波 P103：P102 的「加载更多」（50 步进、200 封顶）退役，换真分页条。
                生产 total=66 时正好两页，翻页后滚回列表顶部。 */}
            {mercs.length > 0 ? (
              <Pagination
                page={mercPage}
                total={mercTotal}
                pageSize={PAGE_SIZE}
                onChange={(next) => {
                  setMercPage(next);
                  document.getElementById("mercenary-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                totalLabel={`共 ${mercTotal} 名可接雇佣的佣兵`}
                className="mt-1"
              />
            ) : null}
          </div>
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
              description="在个人档案里打开「接受转会」，队长才能在自由选手市场里找到你并发出邀请。"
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
              </div>
              <p className="mt-2 font-mono text-[12px] text-muted">
                ELO {formatElo(offerTarget.eloRating)} · 参赛 {offerTarget.tournamentsPlayed ?? 0} 场 · 当前战队：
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
