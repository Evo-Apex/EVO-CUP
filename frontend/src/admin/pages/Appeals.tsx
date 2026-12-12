import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  CheckCheck,
  ExternalLink,
  Inbox,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, formatFullDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AppealStatus, AppealView } from "@/lib/types";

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
/*   · GET   /api/admin/appeals?status=  → { data: { items, total } }           */
/*   · PATCH /api/admin/appeals/:id       { action, note }                      */
/*   · POST  /api/admin/bulk-approve      { resource:"appeals", ids }            */
/*   · 通过 = 撤销对应判罚 + 申诉置 approved（同一个事务）；驳回只置 rejected。        */
/* -------------------------------------------------------------------------- */

/** 一页条数：与判罚页一致，两页之间来回看时条数不会跳。 */
const APPEAL_LIMIT = 50;

/** 驳回理由上限：与后端 appealNoteMax（size:200）一致，超出会被 400 打回。 */
const NOTE_MAX = 200;

const STATUS_META: Record<AppealStatus, { label: string; tone: BadgeProps["tone"]; hint: string }> = {
  pending: {
    label: "待处理",
    tone: "warning",
    hint: "玩家已提交申诉，判罚仍然生效；处理前先看理由与证据。",
  },
  approved: {
    label: "已通过",
    tone: "success",
    hint: "申诉已通过，对应判罚已在同一事务里撤销（撤销时间与操作人留痕）。",
  },
  rejected: {
    label: "已驳回",
    tone: "ember",
    hint: "申诉被驳回，判罚保持生效；驳回理由会随通知发给申诉人。",
  },
};

const STATUS_OPTIONS: { value: "all" | AppealStatus; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: "pending", label: "待处理" },
  { value: "approved", label: "已通过" },
  { value: "rejected", label: "已驳回" },
];

/**
 * 判罚类型的中文名。
 * 后端 typeLabel 优先，其次本地表，最后原样显示 type（发现新类型时也看得懂）。
 */
const PENALTY_TYPE_LABELS: Record<string, string> = {
  disqualify: "取消资格",
  withdraw: "移出报名",
  zero_result: "单局置零",
  chat_mute: "聊天禁言",
};

function penaltyTypeLabel(type?: string | null, label?: string | null): string {
  const text = (label ?? "").trim();
  if (text) return text;
  return PENALTY_TYPE_LABELS[type ?? ""] ?? type ?? "未知类型";
}

/** 后端可能回未知状态：一律按「待处理」展示，别把行做成无法操作。 */
function normalizeAppealStatus(raw: unknown): AppealStatus {
  return raw === "approved" || raw === "rejected" ? raw : "pending";
}

function httpStatusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 申诉列表回包：{items,total} 与裸数组都认，total 缺省按本页条数。 */
interface AppealPage {
  items: AppealView[];
  total: number;
}

async function fetchAppeals(status: "all" | AppealStatus, offset: number): Promise<AppealPage> {
  const params = new URLSearchParams({
    limit: String(APPEAL_LIMIT),
    offset: String(offset),
  });
  // all = 不带 status，由后端返回全部状态
  if (status !== "all") params.set("status", status);
  const payload = await api.get<{ items?: AppealView[]; total?: number } | AppealView[]>(
    `/admin/appeals?${params.toString()}`,
  );
  if (Array.isArray(payload)) return { items: payload, total: payload.length };
  const items = payload?.items ?? [];
  return { items, total: payload?.total ?? items.length };
}

/* -------------------------------------------------------------------------- */
/* 批量通过结果                                                                */
/* -------------------------------------------------------------------------- */

interface BulkApproveRow {
  id: string;
  ok: boolean;
  error?: string;
}

interface BulkApproveOutcome {
  rows: BulkApproveRow[];
  succeeded: number;
  failed: number;
}

/**
 * 批量通过的回包。
 *
 * 契约只约定了入参（resource + ids），没约定回包结构：
 * 既可能是 bulk-delete 那种 {results:[{id,ok,error}],deleted,failed}，
 * 也可能只回 {approved, failed} 两个总数。两种都收敛成同一份结果，
 * 避免后端挑一种写法时整块结果变空、运营以为「一条都没通过」。
 */
function normalizeBulkApprove(raw: unknown, ids: string[]): BulkApproveOutcome {
  const record = isRecord(raw) ? raw : {};
  const list = Array.isArray(record.results) ? record.results : [];

  const rows: BulkApproveRow[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id : "";
    if (!id) continue;
    rows.push({
      id,
      ok: entry.ok === true || entry.approved === true,
      error: typeof entry.error === "string" && entry.error ? entry.error : undefined,
    });
  }

  if (rows.length > 0) {
    const succeeded = rows.filter((row) => row.ok).length;
    return { rows, succeeded, failed: rows.length - succeeded };
  }

  const total = typeof record.approved === "number" ? record.approved : ids.length;
  const succeeded = Math.max(0, Math.min(ids.length, total));
  const failedRaw = typeof record.failed === "number" ? record.failed : 0;
  const failed = Math.max(0, Math.min(ids.length - succeeded, failedRaw));
  return {
    rows: ids.map((id, index) => ({ id, ok: index < succeeded })),
    succeeded,
    failed: failed || Math.max(0, ids.length - succeeded),
  };
}

/* -------------------------------------------------------------------------- */
/* 单条审批（通过 / 驳回）                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 单条处理弹窗。
 *
 * 为什么通过也要二次确认：通过是「认可申诉」，驳回是「维持处罚」，
 * 两个方向都会发通知给当事人，手滑点错一次就要再发一条更正通知。
 * 驳回必须填理由 —— 通知里只有理由，没理由等于只告诉玩家「不行」。
 */
function DecideDialog({
  appeal,
  action,
  open,
  onOpenChange,
}: {
  appeal: AppealView | null;
  action: "approve" | "reject";
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  // 换一条申诉 / 换方向就重置：上一份理由不能顺延成另一条申诉的驳回理由。
  useEffect(() => {
    if (open) {
      setNote("");
      setError(null);
    }
  }, [open, appeal?.id, action]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; action: "approve" | "reject"; note: string }) =>
      api.patch<unknown>(`/admin/appeals/${vars.id}`, { action: vars.action, note: vars.note }),
    onSuccess: () => {
      toast.success(action === "approve" ? "申诉已通过，判罚已撤销" : "申诉已驳回");
      // 前缀失效：列表按状态 / 分页分键，一次刷掉全部页
      void queryClient.invalidateQueries({ queryKey: qk.admin("appeals") });
      // 判罚页必须刷：通过时后端在同一个事务里撤销了判罚，别让两页说法不一致
      void queryClient.invalidateQueries({ queryKey: qk.admin("penalties") });
      onOpenChange(false);
    },
    onError: (cause) => {
      // 后端把原因写清楚了（已被处理 / 没权限 / 判罚不存在），原样展示
      const text = (cause as Error)?.message || "处理失败";
      setError(text);
      toast.error(text);
    },
  });

  const pending = mutation.isPending;
  const rejecting = action === "reject";
  const trimmed = note.trim();
  const tooLong = trimmed.length > NOTE_MAX;
  const missingNote = rejecting && trimmed.length === 0;
  // 弹窗只会对未处理的申诉打开：状态徽章按当前行取值，后端回老状态时也不至于画错
  const statusMeta = STATUS_META[normalizeAppealStatus(appeal?.status)];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={rejecting ? "驳回申诉" : "通过申诉"}
      description={
        rejecting
          ? "驳回后判罚保持生效；理由会随通知发给申诉人，必须填写。"
          : "通过会在同一事务里撤销对应判罚，并把申诉标记为「已通过」。"
      }
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            type="button"
            variant={rejecting ? "danger" : "primary"}
            disabled={pending || !appeal || missingNote || tooLong}
            onClick={() => {
              if (!appeal) return;
              mutation.mutate({ id: appeal.id, action, note: trimmed });
            }}
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : rejecting ? (
              <X className="h-4 w-4" />
            ) : (
              <Check className="h-4 w-4" />
            )}
            {pending ? "提交中" : rejecting ? "确认驳回" : "确认通过"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
            <span className="truncate font-display text-[14px] font-semibold text-ink">
              {applicantName(appeal)}
            </span>
            <Badge tone="muted">{penaltyTypeLabel(appeal?.penalty?.type, appeal?.penalty?.typeLabel)}</Badge>
            <span className="ml-auto shrink-0 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              {appeal ? formatDateTime(appeal.createdAt) : "——"}
            </span>
          </div>
          <dl className="mt-2 grid gap-x-4 gap-y-1 text-[12px] leading-relaxed sm:grid-cols-2">
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-muted">赛事</dt>
              <dd className="truncate text-ink">{appeal?.penalty?.tournamentTitle || "——"}</dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-muted">战队</dt>
              <dd className="truncate text-ink">{appeal?.penalty?.teamName || "——"}</dd>
            </div>
          </dl>
          <p className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap break-words border-t border-line/60 pt-1.5 text-[12px] leading-relaxed text-muted">
            {appeal?.reason || "未填写申诉理由"}
          </p>
          {/* 原判罚理由只作对照：判罚是事实、申诉是异议，两条要分开读 */}
          {appeal?.penalty?.reason ? (
            <p className="mt-1.5 max-h-20 overflow-y-auto whitespace-pre-wrap break-words border-t border-line/60 pt-1.5 text-[12px] leading-relaxed text-muted/80">
              原判罚理由：{appeal.penalty.reason}
            </p>
          ) : null}
        </div>

        {rejecting ? (
          <label className="block">
            <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
              驳回理由（必填）
            </span>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="例：证据不足，判罚依据的是本局结算后的击杀录像……"
              maxLength={NOTE_MAX}
              disabled={pending}
              className={cn("min-h-24", missingNote && "border-ember/50")}
            />
            <span className="mt-1 block font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              {trimmed.length}/{NOTE_MAX} · 申诉人会在通知里看到这段理由
            </span>
          </label>
        ) : (
          <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              通过会同时撤销这条判罚：资格 / 报名 / 禁言立即解除，撤销时间与操作人单独留痕。
              已经结算过的单局成绩不会回滚（置零 / 判负属于另一项补救动作）。
            </span>
          </p>
        )}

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
/* 批量通过（多选 + 二次确认）                                                   */
/* -------------------------------------------------------------------------- */

function BulkApproveDialog({
  appeals,
  open,
  onOpenChange,
  onDone,
}: {
  appeals: AppealView[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 把逐条结果交回页面：失败项留在选中集合里方便重试。 */
  onDone: (outcome: BulkApproveOutcome) => void;
}) {
  const queryClient = useQueryClient();
  const [armed, setArmed] = useState(false);
  const [outcome, setOutcome] = useState<BulkApproveOutcome | null>(null);

  // 每次打开都要求重新勾选：批量通过会一次性通知一批人，确认不能跨次复用
  useEffect(() => {
    if (open) {
      setArmed(false);
      setOutcome(null);
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<unknown>("/admin/bulk-approve", { resource: "appeals", ids }),
    onSuccess: (raw) => {
      const ids = appeals.map((item) => item.id);
      const normalized = normalizeBulkApprove(raw, ids);
      setOutcome(normalized);
      onDone(normalized);
      void queryClient.invalidateQueries({ queryKey: qk.admin("appeals") });
      void queryClient.invalidateQueries({ queryKey: qk.admin("penalties") });

      if (normalized.failed === 0) {
        toast.success(`已通过 ${normalized.succeeded} 条申诉`);
        onOpenChange(false);
        return;
      }
      // 失败原因里带上申请人：一堆 uuid 运营对不上是谁，还得回表格逐行找
      const nameById = new Map(appeals.map((item) => [item.id, applicantName(item)]));
      const failures = normalized.rows.filter((row) => !row.ok);
      const listed = failures
        .slice(0, 10)
        .map((row) => `${nameById.get(row.id) || row.id.slice(0, 8)} · ${row.error || "未知原因"}`)
        .join("；");
      const more = failures.length > 10 ? `；…等 ${failures.length} 项` : "";
      toast.error(`通过 ${normalized.succeeded}，失败 ${normalized.failed}`, {
        description: `${listed}${more}`,
        duration: 15_000,
      });
    },
    onError: (error) => {
      toast.error((error as Error)?.message || "批量通过失败");
    },
  });

  const pending = mutation.isPending;
  const count = appeals.length;
  const failures = outcome?.rows.filter((row) => !row.ok) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 请求进行中不许关窗：运营看不到逐条结果，会以为全部通过了
        if (!next && pending) return;
        onOpenChange(next);
      }}
      title={`批量通过申诉（${count} 条）`}
      description="服务端逐条处理：通过会撤销对应判罚，失败项原样保留。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            {failures.length > 0 ? "关闭" : "取消"}
          </Button>
          <Button
            type="button"
            disabled={pending || count === 0 || !armed}
            onClick={() => mutation.mutate(appeals.map((item) => item.id))}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />}
            {pending ? "处理中" : `确认通过 ${count} 条`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">批量目标</div>
          <p className="mt-1 text-[13px] text-ink">
            将对 <span className="font-mono tabular-nums">{count}</span> 条申诉执行「通过」
          </p>
          <ul className="mt-2 flex flex-wrap gap-1">
            {appeals.slice(0, 8).map((item) => (
              <li
                key={item.id}
                className="border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
              >
                {applicantName(item)}
              </li>
            ))}
            {count > 8 ? (
              <li className="px-1.5 py-0.5 font-mono text-[11px] text-muted">…等 {count} 条</li>
            ) : null}
          </ul>
        </div>

        <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            通过会逐条撤销对应判罚（同一事务）并给当事人发通知；
            已被别人处理过、判罚已撤销的申诉会逐条失败，失败项留在勾选里可重试。
          </span>
        </p>

        <label className="flex cursor-pointer items-start gap-2.5 border border-line/70 bg-void/30 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          <input
            type="checkbox"
            checked={armed}
            onChange={(event) => setArmed(event.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[color:var(--accent)]"
          />
          <span>
            我已核对这些申诉的理由与证据：通过 {count} 条申诉，并接受撤销对应判罚与发出的通知。
          </span>
        </label>

        {outcome && failures.length > 0 ? (
          <div className="space-y-1.5 border border-ember/40 bg-ember/10 px-3 py-2.5">
            <div className="font-display text-[13px] font-semibold text-ink">
              成功 {outcome.succeeded}，失败 {outcome.failed}
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {failures.map((row) => {
                const target = appeals.find((item) => item.id === row.id) ?? null;
                return (
                  <li
                    key={row.id}
                    className="break-words font-mono text-[11px] leading-relaxed text-ember"
                  >
                    {applicantName(target)}
                    <span className="text-muted"> · {row.id.slice(0, 8)} · </span>
                    {row.error || "未知原因"}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 小工具                                                                      */
/* -------------------------------------------------------------------------- */

/** 申请人展示名：昵称优先，缺了退回登录名，最后给一个中性称呼。 */
function applicantName(appeal: AppealView | null): string {
  const nickname = (appeal?.user?.nickname ?? "").trim();
  if (nickname) return nickname;
  const username = (appeal?.user?.username ?? "").trim();
  return username || "申诉人";
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Appeals() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"all" | AppealStatus>("pending");
  const [offset, setOffset] = useState(0);
  const [approving, setApproving] = useState<AppealView | null>(null);
  const [rejecting, setRejecting] = useState<AppealView | null>(null);
  // 多选集合只存 id：列表刷新会换掉申诉对象，id 才是稳定标识
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  // 状态一换就回第一页：否则旧 offset 叠新筛选多半是空结果
  useEffect(() => {
    setOffset(0);
  }, [status]);

  const appealsQuery = useQuery({
    queryKey: qk.admin("appeals", `${status}|${offset}`),
    queryFn: () => fetchAppeals(status, offset),
    // 翻页时保留上一页数据，表格不闪骨架
    placeholderData: keepPreviousData,
  });

  const items = useMemo(() => appealsQuery.data?.items ?? [], [appealsQuery.data]);
  const total = appealsQuery.data?.total ?? items.length;
  const pageIndex = Math.floor(offset / APPEAL_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / APPEAL_LIMIT));
  const canPrev = offset > 0;
  const canNext = offset + APPEAL_LIMIT < total;

  /** 只有待处理的申诉能被批量通过：已通过 / 已驳回的再也改不回来。 */
  const selectable = useMemo(
    () => items.filter((row) => normalizeAppealStatus(row.status) === "pending"),
    [items],
  );
  const selectedAppeals = useMemo(
    () => selectable.filter((row) => selectedIds.has(row.id)),
    [selectable, selectedIds],
  );
  const allSelected = selectable.length > 0 && selectedAppeals.length === selectable.length;
  const someSelected = selectedAppeals.length > 0 && !allSelected;

  // 选中集合始终收敛到「本页仍待处理」的行：筛选或翻页后，
  // 勾着的对象已经不在列表里时批量通过会作用到运营看不见的申诉上。
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(
        items.filter((row) => normalizeAppealStatus(row.status) === "pending").map((row) => row.id),
      );
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (visible.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [items]);

  // checkbox 的 indeterminate 只能走 DOM 属性，React 没有对应 prop
  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const toggleAppeal = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) selectable.forEach((row) => next.delete(row.id));
      else selectable.forEach((row) => next.add(row.id));
      return next;
    });
  };

  const notReady = appealsQuery.isError && httpStatusOf(appealsQuery.error) === 404;
  const filterActive = status !== "all";
  const pendingCount = selectable.length;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / appeals"
        title="申诉队列"
        description="被处罚人对判罚提交的申诉，按状态排队审批。通过会在同一事务里撤销对应判罚（撤销人留痕）；驳回保持判罚生效，理由随通知发给申诉人。"
        actions={
          <Link to="/admin/penalties">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-3.5 w-3.5" />
              判罚记录
            </Button>
          </Link>
        }
        meta={
          <>
            <Meta>GET /api/admin/appeals?status=</Meta>
            <Meta>PATCH /api/admin/appeals/:id</Meta>
            <Meta>批量走 /admin/bulk-approve</Meta>
          </>
        }
      />

      <Panel>
        <PanelHead
          title="申诉队列"
          icon={Inbox}
          hint={`${total} 条 · 本页待处理 ${pendingCount}`}
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void appealsQuery.refetch()}
              disabled={appealsQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", appealsQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          }
        />

        <Toolbar>
          <ToolbarField label="处理状态" htmlFor="appeal-status" className="w-44">
            <Select
              id="appeal-status"
              value={status}
              onChange={(event) => setStatus(event.target.value as "all" | AppealStatus)}
              className="h-9 text-[13px]"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          {filterActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setStatus("all")}>
              全部状态
            </Button>
          ) : null}

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {selectedAppeals.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setBulkOpen(true)}
              >
                <CheckCheck className="h-3.5 w-3.5" />
                批量通过 {selectedAppeals.length}
              </Button>
            ) : null}
            <Meta>
              本页 <span className="text-ink">{items.length}</span> 条 · limit {APPEAL_LIMIT}
            </Meta>
          </div>
        </Toolbar>

        {notReady ? (
          <div className="p-3">
            <EmptyBlock
              icon={Inbox}
              title="申诉接口还没上线"
              hint="后台 /admin/appeals 返回 404：等后端挂上申诉路由后，这里会自动列出待处理的申诉；判罚记录与其它页面不受影响。"
              action={
                <Button size="sm" variant="outline" onClick={() => void appealsQuery.refetch()}>
                  重试
                </Button>
              }
            />
          </div>
        ) : null}

        {appealsQuery.isError && !notReady ? (
          <div className="p-2">
            <ErrorBlock
              title="申诉队列加载失败"
              message={(appealsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void appealsQuery.refetch()}
            />
          </div>
        ) : null}

        {appealsQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : items.length === 0 && !appealsQuery.isError ? (
          <div className="p-3">
            <EmptyBlock
              icon={Inbox}
              title={status === "all" ? "还没有申诉" : `没有${STATUS_OPTIONS.find((o) => o.value === status)?.label ?? ""}的申诉`}
              hint={
                status === "all"
                  ? "被处罚人在判罚生效期间提交申诉后，这里会按时间倒序列出；审批前先看理由与证据。"
                  : "换个状态看看，或把筛选切回「全部状态」。"
              }
              action={
                status === "all" ? undefined : (
                  <Button size="sm" variant="outline" onClick={() => setStatus("all")}>
                    全部状态
                  </Button>
                )
              }
            />
          </div>
        ) : null}

        {!appealsQuery.isLoading && items.length > 0 ? (
          <TableWrap minWidth="min-w-[1240px]">
            <THead>
              <TH className="w-10">
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  checked={allSelected}
                  disabled={selectable.length === 0 || appealsQuery.isFetching}
                  onChange={toggleAll}
                  aria-label="全选本页待处理申诉"
                  className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
                />
              </TH>
              <TH className="w-[10rem]">申请人</TH>
              <TH className="w-[7.5rem]">判罚类型</TH>
              <TH className="w-[12rem]">赛事</TH>
              <TH className="w-[8rem]">战队</TH>
              <TH>申诉理由</TH>
              <TH className="w-[8.5rem]">时间</TH>
              <TH className="w-[6.5rem]">状态</TH>
              <TH className="w-[9.5rem] text-right">操作</TH>
            </THead>
            <tbody>
              {items.map((row) => {
                const statusKey = normalizeAppealStatus(row.status);
                const meta = STATUS_META[statusKey];
                const pendingRow = statusKey === "pending";
                const applicant = applicantName(row);
                return (
                  <TR key={row.id}>
                    <TD>
                      <input
                        type="checkbox"
                        checked={pendingRow && selectedIds.has(row.id)}
                        disabled={!pendingRow}
                        onChange={() => toggleAppeal(row.id)}
                        aria-label={`选择 ${applicant} 的申诉`}
                        className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-25"
                      />
                    </TD>
                    <TD className="max-w-[10rem]">
                      <span className="block truncate text-[13px] text-ink" title={applicant}>
                        {applicant}
                      </span>
                      <span className="block truncate font-mono text-[11px] text-muted" title={row.userId}>
                        {row.userId ? row.userId.slice(0, 8) : "——"}
                      </span>
                    </TD>
                    <TD>
                      <Badge tone="muted" title={row.penalty?.type ?? ""}>
                        {penaltyTypeLabel(row.penalty?.type, row.penalty?.typeLabel)}
                      </Badge>
                    </TD>
                    <TD className="max-w-[12rem]">
                      <span
                        className="block truncate text-[13px] leading-relaxed text-ink"
                        title={row.penalty?.tournamentTitle ?? ""}
                      >
                        {row.penalty?.tournamentTitle || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[8rem]">
                      <span
                        className="block truncate text-[13px] text-muted"
                        title={row.penalty?.teamName ?? ""}
                      >
                        {row.penalty?.teamName || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[24rem]">
                      <span
                        className="block truncate text-[13px] leading-relaxed text-muted"
                        title={row.reason || "未填写申诉理由"}
                      >
                        {row.reason || "未填写申诉理由"}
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
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD>
                      <Badge tone={meta.tone} title={meta.hint}>
                        {meta.label}
                      </Badge>
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-0.5">
                        {pendingRow ? (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 px-2 text-success hover:bg-success/10"
                              title="通过这条申诉（判罚不自动撤销）"
                              onClick={() => setApproving(row)}
                            >
                              <Check className="h-3.5 w-3.5" />
                              通过
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 px-2 text-ember hover:bg-ember/10"
                              title="驳回这条申诉（必须填写理由）"
                              onClick={() => setRejecting(row)}
                            >
                              <X className="h-3.5 w-3.5" />
                              驳回
                            </Button>
                          </>
                        ) : (
                          <span
                            className="font-mono text-[11px] uppercase tracking-[0.1em] text-muted/60"
                            title={row.handledAt ? formatFullDateTime(row.handledAt) : undefined}
                          >
                            {row.handledAt ? formatDateTime(row.handledAt) : "已处理"}
                          </span>
                        )}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>PATCH /api/admin/appeals/:id · action=approve|reject · note</Meta>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!canPrev || appealsQuery.isFetching}
              onClick={() => setOffset(Math.max(0, offset - APPEAL_LIMIT))}
            >
              上一页
            </Button>
            <Meta className="tabular-nums">
              第 {pageIndex} 页 / 共 {totalPages} 页 · 共 {total} 条
            </Meta>
            <Button
              variant="outline"
              size="sm"
              disabled={!canNext || appealsQuery.isFetching}
              onClick={() => setOffset(offset + APPEAL_LIMIT)}
            >
              下一页
            </Button>
          </div>
        </div>
      </Panel>

      <DecideDialog
        action="approve"
        appeal={approving}
        open={approving !== null}
        onOpenChange={(open) => {
          if (!open) setApproving(null);
        }}
      />

      <DecideDialog
        action="reject"
        appeal={rejecting}
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) setRejecting(null);
        }}
      />

      <BulkApproveDialog
        appeals={selectedAppeals}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onDone={(outcome) => {
          // 只把失败项留在选中集合：成功的已经处理过，再勾着只会逐条报「已处理」
          const failedIds = new Set(outcome.rows.filter((row) => !row.ok).map((row) => row.id));
          setSelectedIds(failedIds);
        }}
      />
    </div>
  );
}
