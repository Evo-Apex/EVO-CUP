import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Gavel,
  Inbox,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Undo2,
} from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, formatFullDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";

/* -------------------------------------------------------------------------- */
/* 契约类型                                                                    */
/*   · 判罚只增不改：撤销是补 revokedAt，不是删行，所以列表要同时显示两种状态   */
/*   · 后端回包 { data: { items, total } }，api 层已剥掉 data 壳                */
/* -------------------------------------------------------------------------- */

interface PenaltyRow {
  id: string;
  type: string;
  /** 后端给的中文名；缺省时用本地表兜底，别把英文枚举直接丢给运营。 */
  typeLabel?: string | null;
  tournamentTitle?: string | null;
  teamName?: string | null;
  username?: string | null;
  reason?: string | null;
  evidenceUrl?: string | null;
  createdAt: string;
  revokedAt?: string | null;
}

/** 一页条数：与接口默认 limit 对齐，只在这里写一处。 */
const PENALTY_LIMIT = 50;

/**
 * 判罚类型。
 * value 必须与后端 model.PenaltyType 的四个英文枚举一致（筛选参数直接透传），
 * 中文与配色只是展示。
 */
const PENALTY_TYPES = [
  { value: "disqualify", label: "取消资格", tone: "ember" },
  { value: "withdraw", label: "移出报名", tone: "flare" },
  { value: "zero_result", label: "单局置零", tone: "warning" },
  { value: "chat_mute", label: "聊天禁言", tone: "ion" },
] as const;

type PenaltyTone = (typeof PENALTY_TYPES)[number]["tone"];

/** 类型 → 中文 + 徽章色。后端 typeLabel 优先，其次本地表，最后原样显示 type。 */
function penaltyMeta(
  type?: string | null,
  label?: string | null,
): { label: string; tone: PenaltyTone | "muted" } {
  const hit = PENALTY_TYPES.find((item) => item.value === type);
  return { label: label || hit?.label || type || "未知类型", tone: hit?.tone ?? "muted" };
}

/* -------------------------------------------------------------------------- */
/* 撤销（二次确认）                                                            */
/* -------------------------------------------------------------------------- */

/**
 * 撤销判罚等于「把已经生效的处罚收回」：对当事人是真金白银的恢复，
 * 点错一次就会让被取消资格的人重新回到赛事里，所以必须勾选确认才放行。
 */
function RevokeDialog({
  penalty,
  open,
  onOpenChange,
}: {
  penalty: PenaltyRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 换一条判罚就退回未勾选：上一次的确认不能顺延成下一次的默认同意。
  useEffect(() => {
    if (open) {
      setArmed(false);
      setError(null);
    }
  }, [open, penalty?.id]);

  const mutation = useMutation({
    mutationFn: (id: string) => api.post<unknown>(`/admin/penalties/${id}/revoke`),
    onSuccess: () => {
      toast.success("判罚已撤销");
      // 前缀失效：列表按类型 / 分页分键，一次刷掉全部页
      void queryClient.invalidateQueries({ queryKey: ["admin", "penalties"] });
      onOpenChange(false);
    },
    onError: (err) => {
      const text = (err as Error).message || "撤销失败";
      setError(text);
      toast.error(text);
    },
  });

  const pending = mutation.isPending;
  const meta = penaltyMeta(penalty?.type, penalty?.typeLabel);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="撤销判罚"
      description="撤销不会删除记录：原判罚留下，另记撤销时间与操作人，方便后来人看懂发生过什么。"
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || !penalty || !armed}
            onClick={() => {
              if (penalty) mutation.mutate(penalty.id);
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
            {pending ? "撤销中" : "确认撤销"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={meta.tone}>{meta.label}</Badge>
            <span className="truncate font-display text-[14px] font-semibold text-ink">
              {penalty?.username ?? penalty?.teamName ?? "未知对象"}
            </span>
            <span className="ml-auto shrink-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {penalty ? formatDateTime(penalty.createdAt) : "——"}
            </span>
          </div>
          <dl className="mt-2 grid gap-x-4 gap-y-1 text-[12px] leading-relaxed sm:grid-cols-2">
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-muted">赛事</dt>
              <dd className="truncate text-ink">{penalty?.tournamentTitle || "——"}</dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-muted">战队</dt>
              <dd className="truncate text-ink">{penalty?.teamName || "——"}</dd>
            </div>
          </dl>
          <p className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-muted">
            {penalty?.reason || "未填写原因"}
          </p>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 border border-line/70 bg-void/30 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          <input
            type="checkbox"
            checked={armed}
            onChange={(event) => setArmed(event.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[color:var(--accent)]"
          />
          <span>
            我已确认这条判罚该撤销：撤销后处罚立即失效（资格 / 报名 / 成绩 / 禁言），操作会写入审计流水。
          </span>
        </label>

        {error ? (
          <div className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Penalties() {
  const [type, setType] = useState("all");
  const [offset, setOffset] = useState(0);
  const [revoking, setRevoking] = useState<PenaltyRow | null>(null);

  // 类型一换就回第一页：否则旧 offset 叠新筛选多半是空结果。
  useEffect(() => {
    setOffset(0);
  }, [type]);

  const penaltiesQuery = useQuery({
    queryKey: qk.admin("penalties", `${type}|${offset}`),
    queryFn: () => {
      const params = new URLSearchParams({
        limit: String(PENALTY_LIMIT),
        offset: String(offset),
      });
      // all = 不带参数，由后端返回全部类型
      if (type !== "all") params.set("type", type);
      return api.get<{ items: PenaltyRow[]; total: number }>(
        `/admin/penalties?${params.toString()}`,
      );
    },
    // 翻页时保留上一页数据，表格不闪骨架
    placeholderData: keepPreviousData,
  });

  const items = penaltiesQuery.data?.items ?? [];
  const total = penaltiesQuery.data?.total ?? items.length;
  const pageIndex = Math.floor(offset / PENALTY_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PENALTY_LIMIT));
  const canPrev = offset > 0;
  const canNext = offset + PENALTY_LIMIT < total;

  // 生效 / 已撤销按当前页统计：只是抬头给人一个「这一页还有多少没收回」的手感，
  // 全站口径得看后端，别拿它当总量。
  const activeCount = useMemo(
    () => items.filter((row) => !row.revokedAt).length,
    [items],
  );

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / penalties"
        title="判罚记录"
        description="取消资格、移出报名、单局成绩置零、聊天禁言四类处罚的统一时间线。判罚只增不改：撤销会在原记录上补撤销时间与操作人，方便回查「谁在什么时候收回了什么处罚」。"
        actions={
          // 申诉是「对判罚的异议」，与判罚是同一条业务链：入口放在判罚页抬头，
          // 运营看完判罚能直接跳到申诉队列，不必回侧栏再找一次。
          <Link to="/admin/appeals">
            <Button variant="secondary" size="sm" title="查看被处罚人提交的申诉">
              <Inbox className="h-3.5 w-3.5 text-ember" />
              申诉队列
            </Button>
          </Link>
        }
        meta={
          <>
            <Meta>GET /api/admin/penalties</Meta>
            <Meta>只增不改 · 撤销留痕</Meta>
            <Meta>申诉单独审批 · /admin/appeals</Meta>
          </>
        }
      />

      <Panel>
        <PanelHead
          title="判罚流水"
          icon={Gavel}
          hint={`${total} 条 · 本页生效 ${activeCount}`}
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void penaltiesQuery.refetch()}
              disabled={penaltiesQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", penaltiesQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          }
        />

        <Toolbar>
          <ToolbarField label="判罚类型" htmlFor="penalty-type" className="w-44">
            <Select
              id="penalty-type"
              value={type}
              onChange={(event) => setType(event.target.value)}
              className="h-9 text-[13px]"
            >
              <option value="all">全部类型</option>
              {PENALTY_TYPES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          <Meta className="ml-auto">
            本页 <span className="text-ink">{items.length}</span> 条 · limit {PENALTY_LIMIT}
          </Meta>
        </Toolbar>

        {/* 口径说明：判罚不是「举报」，它是已经落地的处置结果；撤销也不等于记录消失 */}
        <div className="flex items-start gap-2 border-b border-line bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <Gavel className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
          <span>
            判罚由报名审核、成绩裁定与聊天治理写入。撤销后处罚立即失效，但记录保留并标记「已撤销」；已撤销的行不能再撤销。
          </span>
        </div>

        {penaltiesQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="判罚记录加载失败"
              message={(penaltiesQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void penaltiesQuery.refetch()}
            />
          </div>
        ) : null}

        {penaltiesQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : items.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={Gavel}
              title={type === "all" ? "还没有判罚记录" : "这个类型下没有判罚记录"}
              hint={
                type === "all"
                  ? "等报名审核、成绩裁定或聊天治理产生第一条处罚后，这里会按时间倒序列出。"
                  : "换个类型，或把筛选切回「全部类型」看看。"
              }
              action={
                type === "all" ? undefined : (
                  <Button size="sm" variant="outline" onClick={() => setType("all")}>
                    全部类型
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1180px]">
            <THead>
              <TH className="w-[8.5rem]">时间</TH>
              <TH className="w-[7rem]">类型</TH>
              <TH className="w-[13rem]">赛事</TH>
              <TH className="w-[9rem]">战队</TH>
              <TH className="w-[9rem]">用户</TH>
              <TH>原因</TH>
              <TH className="w-[6.5rem]">状态</TH>
              <TH className="w-[6.5rem] text-right">操作</TH>
            </THead>
            <tbody>
              {items.map((row) => {
                const meta = penaltyMeta(row.type, row.typeLabel);
                const revoked = Boolean(row.revokedAt);
                return (
                  <TR key={row.id}>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD>
                      <Badge tone={meta.tone} title={row.type || "未登记类型"}>
                        {meta.label}
                      </Badge>
                    </TD>
                    <TD className="max-w-[13rem]">
                      <span
                        className="block truncate text-[13px] leading-relaxed text-ink"
                        title={row.tournamentTitle ?? ""}
                      >
                        {row.tournamentTitle || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[9rem]">
                      <span className="block truncate text-[13px] text-muted" title={row.teamName ?? ""}>
                        {row.teamName || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[9rem]">
                      <span className="block truncate text-[13px] text-ink" title={row.username ?? ""}>
                        {row.username || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[22rem]">
                      <span
                        className="block truncate text-[13px] leading-relaxed text-muted"
                        title={row.reason || "未填写原因"}
                      >
                        {row.reason || "未填写原因"}
                      </span>
                      {row.evidenceUrl ? (
                        <a
                          href={row.evidenceUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.1em] text-ion transition-colors hover:text-ink"
                        >
                          <ExternalLink className="h-3 w-3" />
                          证据
                        </a>
                      ) : null}
                    </TD>
                    <TD>
                      {revoked ? (
                        <Badge tone="muted" title={`撤销于 ${formatFullDateTime(row.revokedAt)}`}>
                          已撤销
                        </Badge>
                      ) : (
                        <Badge tone="success">生效中</Badge>
                      )}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end">
                        {revoked ? (
                          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted/60">
                            {formatDateTime(row.revokedAt)}
                          </span>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2 text-ember hover:bg-ember/10"
                            title="撤销这条判罚（原记录保留）"
                            onClick={() => setRevoking(row)}
                          >
                            <Undo2 className="h-3.5 w-3.5" />
                            撤销
                          </Button>
                        )}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>GET /api/admin/penalties · POST /api/admin/penalties/:id/revoke</Meta>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!canPrev || penaltiesQuery.isFetching}
              onClick={() => setOffset(Math.max(0, offset - PENALTY_LIMIT))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              上一页
            </Button>
            <Meta className="tabular-nums">
              第 {pageIndex} 页 / 共 {totalPages} 页 · 共 {total} 条
            </Meta>
            <Button
              variant="outline"
              size="sm"
              disabled={!canNext || penaltiesQuery.isFetching}
              onClick={() => setOffset(offset + PENALTY_LIMIT)}
            >
              下一页
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </Panel>

      <RevokeDialog
        open={revoking !== null}
        penalty={revoking}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
      />
    </div>
  );
}
