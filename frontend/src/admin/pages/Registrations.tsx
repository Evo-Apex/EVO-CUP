import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ClipboardCheck,
  ListChecks,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldX,
  Trash2,
  TrendingUp,
  TriangleAlert,
  Undo2,
  UserMinus,
  UsersRound,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, regStatusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BulkDeleteResult, TeamBrief } from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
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
/* 类型与常量                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 后台报名行：后端 AdminRegistrationView 是 RegistrationView 的摊平结果 + 赛事归属，
 * 因此这里既有一份报名资料字段（team / status / createdAt），也有跨赛事查看用的两个赛事字段。
 * status 故意写成 string：后端可能还有历史脏值（空串等），前端要能原样展示而不是崩在类型上。
 */
interface AdminRegistrationRow {
  id: string;
  status: string;
  waitlistPos: number;
  createdAt: string;
  team: TeamBrief | null;
  teamSize?: number;
  tournamentId: string;
  tournamentTitle: string;
  /** 波 P23：队均 ELO（报名阵容上场队员的平均分，0 分回落 2400）。圈名单防炸鱼看它。 */
  teamAvgElo?: number;
}

/** POST /api/admin/registrations/actions 的回包：逐条执行，失败项单独列出（不影响其它条）。 */
interface BatchActionPayload {
  items?: AdminRegistrationRow[];
  failed?: { id: string; message: string }[];
}

type RegistrationActionKey = "disqualify" | "withdraw" | "restore" | "select" | "bench";

/** 三个动作的文案集中在这里：列表按钮、确认弹窗、toast 用同一套说法，避免前后对不上。 */
const ACTION_META: Record<
  RegistrationActionKey,
  {
    label: string;
    dialogTitle: string;
    /** 这一下会发生什么（名额层面的后果）。 */
    effect: string;
    /** 需要注意的连带影响。 */
    caution: string;
    success: string;
  }
> = {
  disqualify: {
    label: "取消资格",
    dialogTitle: "取消报名资格",
    effect: "报名转为「已取消资格」，队伍不再进入候补队列。",
    caution: "正选名额会立刻释放，候补第一顺位将自动递补；队长会收到站内通知。",
    success: "已取消资格",
  },
  withdraw: {
    label: "移出报名",
    dialogTitle: "移出报名名单",
    effect: "报名转为「已退赛」，队伍从名单里移出。",
    caution: "正选名额会立刻释放，候补第一顺位将自动递补；队长会收到站内通知。",
    success: "已移出报名",
  },
  restore: {
    label: "恢复",
    dialogTitle: "恢复报名",
    effect: "队伍重新回到名单：名额还有空位就转正，否则进入候补队列。",
    caution: "恢复后队长会收到站内通知。",
    success: "已恢复报名",
  },
  select: {
    label: "入选名单",
    dialogTitle: "圈进参赛名单",
    effect: "报名转为「已确认」，占用正选名额；名额已满时自动落入候补队列。",
    caution: "队长会收到站内通知；防炸鱼就靠这个——分高得离谱的队先按住不选。",
    success: "已入选名单",
  },
  bench: {
    label: "移回池子",
    dialogTitle: "移回报名池",
    effect: "报名转为「在池子」，释放正选名额；候补第一顺位自动递补。",
    caution: "全队都会收到站内通知；名单已公布的话，之后要重新公布才会更新。",
    success: "已移回池子",
  },
};

/** 状态徽章配色：与前台报名列表的语义保持一致（正选绿 / 候补橙 / 处罚红）。 */
const STATUS_TONE: Record<string, BadgeProps["tone"]> = {
  pending: "warning",
  confirmed: "success",
  waitlist: "flare",
  disqualified: "ember",
  withdrawn: "muted",
};

const STATUS_OPTIONS = ["pending", "confirmed", "waitlist", "disqualified", "withdrawn"] as const;

/** 备注上限与后端 registrationActionNoteMax 一致，超了直接不给提交。 */
const NOTE_MAX = 120;

function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "default"}>{regStatusLabel(status)}</Badge>;
}

/**
 * 三种动作的可用性判断，与后端 planRegistrationTransition 一一对应：
 * 已经处在目标状态的动作禁用（后端会回 409），只有已退赛 / 已取消资格能恢复。
 */
const ACTION_ENABLED: Record<RegistrationActionKey, (status: string) => boolean> = {
  disqualify: (status) => status !== "disqualified",
  withdraw: (status) => status !== "withdrawn",
  restore: (status) => status === "withdrawn" || status === "disqualified",
  select: (status) => status === "pending" || status === "waitlist",
  bench: (status) => status === "confirmed" || status === "waitlist",
};

/* -------------------------------------------------------------------------- */
/* 数据                                                                        */
/* -------------------------------------------------------------------------- */

/** 波 P23：带赛事时的回包还多出公布元信息（公布开关旁的读数）。 */
interface RegistrationsPayload {
  rows: AdminRegistrationRow[];
  published: boolean;
  count: number;
  avgElo: number;
}

async function fetchAdminRegistrations(tournamentId: string): Promise<RegistrationsPayload> {
  const query = tournamentId ? `?tournamentId=${encodeURIComponent(tournamentId)}` : "";
  const payload = await api.get<
    | { items?: AdminRegistrationRow[]; published?: boolean; count?: number; avgElo?: number }
    | AdminRegistrationRow[]
  >(`/admin/registrations${query}`);
  if (Array.isArray(payload)) {
    return { rows: payload, published: false, count: payload.length, avgElo: 0 };
  }
  return {
    rows: payload?.items ?? [],
    published: payload?.published ?? false,
    count: payload?.count ?? payload?.items?.length ?? 0,
    avgElo: payload?.avgElo ?? 0,
  };
}

/* -------------------------------------------------------------------------- */
/* 确认弹窗                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 三个动作共用同一个确认弹窗：单条与批量也只是目标集合不同，交互与提交路径一致。
 * 备注不是必填 —— 有正当理由（违规细节、恢复原因）时写上，会原样带给队长；
 * 不写也不会阻塞操作，毕竟后台需要能一键止损。
 */
function ActionDialog({
  row,
  batch,
  action,
  onClose,
  onBatchComplete,
  onBusyChange,
}: {
  /** 单条目标（批量模式下为 null）。 */
  row: AdminRegistrationRow | null;
  /** 批量目标：非空即批量模式。 */
  batch: AdminRegistrationRow[];
  action: RegistrationActionKey | null;
  onClose: () => void;
  /** 批量成功后回调，页面据此清空选中集合。 */
  onBatchComplete: () => void;
  /** 批量请求进行中时要禁用列表上的一切操作，父组件通过它拿到这个状态。 */
  onBusyChange: (busy: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");

  const batchMode = batch.length > 0;
  const open = Boolean(action && (row || batchMode));

  // 每次打开都清空备注，避免把上一支队伍 / 上一批的说明带到下一批身上。
  useEffect(() => {
    if (open) setNote("");
  }, [open]);

  const meta = action ? ACTION_META[action] : null;

  /** 单条：沿用既有的 /:id/actions，行为与之前完全一致。 */
  const mutation = useMutation({
    mutationFn: (vars: { id: string; action: RegistrationActionKey; note: string }) =>
      api.post<AdminRegistrationRow>(`/admin/registrations/${vars.id}/actions`, {
        action: vars.action,
        note: vars.note,
      }),
    onSuccess: (_saved, vars) => {
      toast.success(`${row?.team?.name ?? "该队伍"} ${ACTION_META[vars.action].success}`);
      // 前缀失效：列表按赛事分键，一次刷掉全部分页；赛事下拉里的人数字段也会变。
      void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "tournaments"] });
      onClose();
    },
    onError: (error) => {
      toast.error((error as Error).message || "操作失败");
    },
  });

  /** 批量：一个请求带 ids 数组，后端逐条判定并回 failed 列表。 */
  const batchMutation = useMutation({
    mutationFn: (vars: { ids: string[]; action: RegistrationActionKey; note: string }) =>
      api.post<BatchActionPayload>("/admin/registrations/actions", {
        ids: vars.ids,
        action: vars.action,
        note: vars.note,
      }),
    onSuccess: (result, vars) => {
      const failed = result?.failed ?? [];
      // 成功条数 = 提交条数 - 失败条数：后端对每条都给了明确结果，不需要再猜。
      const okCount = Math.max(0, vars.ids.length - failed.length);
      if (failed.length === 0) {
        toast.success(`成功 ${okCount} 条 · ${ACTION_META[vars.action].success}`);
      } else {
        const reasons = failed
          .slice(0, 3)
          .map((item) => item.message || "未知原因")
          .join("；");
        toast.error(
          `成功 ${okCount} 条，失败 ${failed.length} 条${reasons ? `：${reasons}` : ""}`,
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "tournaments"] });
      onBatchComplete();
      onClose();
    },
    onError: (error) => {
      toast.error((error as Error).message || "批量操作失败");
    },
  });

  // 批量 pending 状态上报给页面（表格里的按钮 / 行勾选据此整体禁用）。
  useEffect(() => {
    onBusyChange(batchMutation.isPending);
  }, [batchMutation.isPending, onBusyChange]);

  const pending = mutation.isPending || batchMutation.isPending;
  const overLimit = note.trim().length > NOTE_MAX;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      title={
        batchMode
          ? `${meta?.dialogTitle ?? "调整报名"}（${batch.length} 条）`
          : (meta?.dialogTitle ?? "调整报名")
      }
      description={
        batchMode
          ? `批量调整：共 ${batch.length} 条报名`
          : row
            ? `${row.team?.name ?? "未知战队"} · ${row.tournamentTitle}`
            : undefined
      }
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={onClose} disabled={pending}>
            取消
          </Button>
          <Button
            variant={action === "disqualify" ? "danger" : "primary"}
            type="button"
            disabled={pending || !action || (!row && !batchMode) || overLimit}
            onClick={() => {
              if (!action) return;
              if (batchMode) {
                batchMutation.mutate({
                  ids: batch.map((item) => item.id),
                  action,
                  note: note.trim(),
                });
                return;
              }
              if (!row) return;
              mutation.mutate({ id: row.id, action, note: note.trim() });
            }}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
            {pending ? "提交中" : `确认${meta?.label ?? "操作"}`}
          </Button>
        </>
      }
    >
      {meta ? (
        <div className="space-y-3">
          {batchMode ? (
            <div className="border border-line bg-void/40 px-3 py-2.5">
              <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                批量目标
              </div>
              <p className="mt-1 text-[13px] text-ink">
                将对 <span className="font-mono tabular-nums">{batch.length}</span> 条报名执行
                「{meta.label}」
              </p>
              <ul className="mt-2 flex flex-wrap gap-1">
                {batch.slice(0, 6).map((item) => (
                  <li
                    key={item.id}
                    className="border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
                  >
                    {item.team?.name ?? "未知战队"}
                    {item.tournamentTitle ? ` · ${item.tournamentTitle}` : ""}
                  </li>
                ))}
                {batch.length > 6 ? (
                  <li className="px-1.5 py-0.5 font-mono text-[11px] text-muted">
                    …等 {batch.length} 条
                  </li>
                ) : null}
              </ul>
            </div>
          ) : row ? (
            <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
              <TeamLogo src={row.team?.logoUrl} name={row.team?.name ?? "?"} size="sm" />
              <div className="min-w-0">
                <div className="truncate font-display text-[14px] font-semibold text-ink">
                  {row.team?.name ?? "未知战队"}
                  {row.team?.tag ? (
                    <span className="ml-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                      {row.team.tag}
                    </span>
                  ) : null}
                </div>
                <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                  {row.tournamentTitle} · {regStatusLabel(row.status)}
                  {row.status === "waitlist" && row.waitlistPos > 0 ? ` · 第 ${row.waitlistPos} 位` : ""}
                </div>
              </div>
            </div>
          ) : null}

          <div className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
            <p className="text-ink">{meta.effect}</p>
            <p className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
              <span>{meta.caution}</span>
            </p>
          </div>

          <Field>
            <Label htmlFor="registration-note">给队长的说明（可选）</Label>
            <Textarea
              id="registration-note"
              value={note}
              maxLength={NOTE_MAX}
              onChange={(event) => setNote(event.target.value)}
              placeholder="例如：第三局上场了报名阵容以外的队员，按规则取消本场资格。"
              className="min-h-20 text-[13px]"
            />
            <div className="mt-1 flex justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              <span>会随站内通知一并发给队长</span>
              <span className={cn("tabular-nums", overLimit ? "text-ember" : "text-muted/70")}>
                {note.trim().length}/{NOTE_MAX}
              </span>
            </div>
          </Field>

          {batchMode ? (
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/80">
              逐条判定：已经处在目标状态的报名会在结果里单独列出失败原因，不影响其它条。
              本次批量操作会写入审计日志（registration.bulk_action）。
            </p>
          ) : (
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/80">
              本次操作会写入审计日志（registration.action），可在「审计日志」复查。
            </p>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 批量删除                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 底部批量条：固定贴底，长名单翻到哪儿都能直接执行。
 * z-40 压在页面内容上、低于弹窗 z-50，二次确认层不会被这条挡在后面。
 *
 * 三个状态动作（取消资格 / 移出 / 恢复）和批量删除放在同一条上：
 * 勾选只有一份，再分两条浮条会出现「勾了这行、两条都在数它」的错位感。
 */
function BulkSelectionBar({
  count,
  busy,
  onDisqualify,
  onWithdraw,
  onRestore,
  onEnterRoster,
  onBench,
  onDelete,
  onCancel,
}: {
  count: number;
  busy: boolean;
  onDisqualify: () => void;
  onWithdraw: () => void;
  onRestore: () => void;
  onEnterRoster: () => void;
  onBench: () => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-x-3 bottom-4 z-40 mx-auto flex max-w-4xl flex-wrap items-center gap-x-3 gap-y-2 border border-ember/40 bg-panel/95 px-3.5 py-2.5 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.9)] backdrop-blur">
      <Meta className="flex items-center gap-1.5">
        <ListChecks className="h-3.5 w-3.5 text-ember" />
        已选 <span className="text-ink tabular-nums">{count}</span> 条
      </Meta>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-emerald-400 hover:bg-emerald-400/10"
          onClick={onEnterRoster}
          disabled={busy}
          title={`批量圈进参赛名单（${count} 条）`}
        >
          <TrendingUp className="h-3.5 w-3.5" />
          入选
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-flare hover:bg-flare/10"
          onClick={onBench}
          disabled={busy}
          title={`批量移回报名池（${count} 条）`}
        >
          <Undo2 className="h-3.5 w-3.5" />
          移回池子
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-ember hover:bg-ember/10"
          onClick={onDisqualify}
          disabled={busy}
          title={`批量取消资格（${count} 条）`}
        >
          <ShieldX className="h-3.5 w-3.5" />
          取消资格
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-muted hover:bg-white/5 hover:text-ink"
          onClick={onWithdraw}
          disabled={busy}
          title={`批量移出报名（${count} 条）`}
        >
          <UserMinus className="h-3.5 w-3.5" />
          移出报名
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-ion hover:bg-ion/10"
          onClick={onRestore}
          disabled={busy}
          title={`批量恢复报名（${count} 条）`}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复
        </Button>
        <Button
          variant="danger"
          size="sm"
          className="h-7 gap-1 px-2 text-[12px]"
          onClick={onDelete}
          disabled={busy}
          title={`批量删除报名记录（${count} 条）`}
        >
          <Trash2 className="h-3.5 w-3.5" />
          批量删除
        </Button>
        <Button variant="ghost" size="sm" className="h-7 px-2" onClick={onCancel} disabled={busy}>
          <X className="h-3.5 w-3.5" />
          取消
        </Button>
      </div>
    </div>
  );
}

function BulkDeleteDialog({
  rows,
  open,
  onOpenChange,
  onResult,
}: {
  rows: AdminRegistrationRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 把逐条结果交回页面：成功项从选中集合移除，失败项留下可重试。 */
  onResult: (result: BulkDeleteResult) => void;
}) {
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<BulkDeleteResult | null>(null);

  useEffect(() => {
    if (open) setOutcome(null);
  }, [open]);

  const mutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<BulkDeleteResult>("/admin/bulk-delete", { resource: "registrations", ids }),
    onSuccess: (result) => {
      setOutcome(result);
      onResult(result);
      // 删掉一条报名会重算名额 / 候补顺位，赛事的已确认数与分析里的报名数都会变。
      void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "tournaments"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
      if (result.failed === 0) {
        toast.success(`成功 ${result.deleted}，失败 0`);
        onOpenChange(false);
        return;
      }
      const reasons = result.results
        .filter((item) => !item.ok)
        .slice(0, 10)
        .map((item) => `${item.id.slice(0, 8)} · ${item.error || "未知原因"}`)
        .join("；");
      toast.error(`成功 ${result.deleted}，失败 ${result.failed}`, {
        description: reasons,
        duration: 15_000,
      });
    },
    onError: (error) => {
      toast.error((error as Error).message || "批量删除失败");
    },
  });

  const pending = mutation.isPending;
  const count = rows.length;
  const failures = outcome?.results.filter((item) => !item.ok) ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // 请求进行中不许关窗，否则运营看不到逐条结果。
        if (!next && pending) return;
        onOpenChange(next);
      }}
      title={`批量删除报名（${count} 条）`}
      description="不可撤销；服务端逐条判定，被拒绝的报名会原样保留。"
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            {failures.length > 0 ? "关闭" : "取消"}
          </Button>
          <Button
            variant="danger"
            type="button"
            disabled={pending || count === 0}
            onClick={() => mutation.mutate(rows.map((row) => row.id))}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {pending ? "删除中" : `确认删除 ${count} 条`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="border border-line bg-void/40 px-3 py-2.5">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">批量目标</div>
          <p className="mt-1 text-[13px] text-ink">
            将对 <span className="font-mono tabular-nums">{count}</span> 条报名执行删除
          </p>
          <ul className="mt-2 flex flex-wrap gap-1">
            {rows.slice(0, 6).map((row) => (
              <li
                key={row.id}
                className="border border-line bg-panel px-1.5 py-0.5 font-mono text-[11px] text-muted"
              >
                {row.team?.name ?? "未知战队"}
                {row.tournamentTitle ? ` · ${row.tournamentTitle}` : ""}
              </li>
            ))}
            {count > 6 ? (
              <li className="px-1.5 py-0.5 font-mono text-[11px] text-muted">…等 {count} 条</li>
            ) : null}
          </ul>
        </div>

        <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            删除后报名从名单上消失，正选名额与候补顺位立即重算；队长不会收到站内通知，
            要说明原因请先用「移出报名」。
          </span>
        </p>

        {outcome && failures.length > 0 ? (
          <div className="space-y-1.5 border border-ember/40 bg-ember/10 px-3 py-2.5">
            <div className="font-display text-[13px] font-semibold text-ink">
              成功 {outcome.deleted}，失败 {outcome.failed}
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto">
              {failures.map((item) => (
                <li
                  key={item.id}
                  className="break-words font-mono text-[11px] leading-relaxed text-ember"
                >
                  {item.id} · {item.error || "未知原因"}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 列表页                                                                      */
/* -------------------------------------------------------------------------- */

export function Registrations({ tournamentId }: { tournamentId: string }) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [pendingRow, setPendingRow] = useState<AdminRegistrationRow | null>(null);
  const [pendingBatch, setPendingBatch] = useState<AdminRegistrationRow[]>([]);
  const [pendingAction, setPendingAction] = useState<RegistrationActionKey | null>(null);
  // 多选集合只存 id：行的数据会随刷新变化，id 才是稳定标识。
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);
  // 波 P18：分页——旧版整张表一屏全摆，赛事报名一多就滚不到底。
  const [page, setPage] = useState(1);

  // 关键词只在本地过滤，等 300ms 再算，避免每敲一个字就重排整张表。
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim().toLowerCase()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const registrationsQuery = useQuery({
    queryKey: qk.admin("registrations", tournamentId || "none"),
    queryFn: () => fetchAdminRegistrations(tournamentId),
    placeholderData: keepPreviousData,
    enabled: tournamentId !== "",
  });

  const data = registrationsQuery.data;
  const rows = data?.rows ?? [];

  // 波 P23：公布名单开关——published=true 对外露名单+候补，false 回到只露摘要。
  const publishMutation = useMutation({
    mutationFn: (published: boolean) =>
      api.post<{ rosterPublished: boolean }>(
        `/admin/tournaments/${tournamentId}/roster-publish`,
        { published },
      ),
    onSuccess: (_res, published) => {
      toast.success(published ? "名单已公布，对外可见名单与候补" : "已撤回公布，公开侧回到只露摘要");
      void queryClient.invalidateQueries({ queryKey: qk.admin("registrations", tournamentId || "none") });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournamentId) });
      void queryClient.invalidateQueries({ queryKey: qk.tournaments() });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const filtered = useMemo(() => {
    return rows.filter((row) => {
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      if (!keyword) return true;
      const haystack = [row.team?.name, row.team?.tag, row.tournamentTitle]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [rows, statusFilter, keyword]);

  // 波 P18：分页切片。换赛事回第一页；筛选把行数压少时收敛页码。
  const PAGE_SIZE = 20;
  useEffect(() => {
    setPage(1);
  }, [tournamentId]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);
  const pageRows = useMemo(
    () => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [filtered, page],
  );

  // 选中集合始终收敛到「当前可见行」：筛选一变就把看不见的行剔掉，
  // 免得批量操作作用到用户已经看不到的报名上。
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(filtered.map((row) => row.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (visible.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [filtered]);

  // 只以可见行为准：这样批量条上的「已选 N 条」永远等于用户眼前勾掉的条数。
  const selectedRows = useMemo(
    () => filtered.filter((row) => selectedIds.has(row.id)),
    [filtered, selectedIds],
  );
  const allSelected = filtered.length > 0 && selectedRows.length === filtered.length;
  const someSelected = selectedRows.length > 0 && !allSelected;

  // checkbox 的 indeterminate 只能走 DOM 属性，React 没有对应 prop。
  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = someSelected;
  }, [someSelected]);

  const filtersActive = keyword !== "" || statusFilter !== "all";

  const resetFilters = () => {
    setSearch("");
    setStatusFilter("all");
  };

  const toggleRow = (id: string) => {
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
      if (allSelected) filtered.forEach((row) => next.delete(row.id));
      else filtered.forEach((row) => next.add(row.id));
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const openAction = (row: AdminRegistrationRow, action: RegistrationActionKey) => {
    setPendingRow(row);
    setPendingBatch([]);
    setPendingAction(action);
  };

  const openBatchAction = (action: RegistrationActionKey) => {
    setPendingRow(null);
    setPendingBatch(selectedRows);
    setPendingAction(action);
  };

  const closeAction = () => {
    setPendingRow(null);
    setPendingBatch([]);
    setPendingAction(null);
  };

  const refreshing = registrationsQuery.isFetching;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / registrations"
        title="报名管理"
        description="按赛事查看报名名单，处理违规与退赛，名额自动递补。"
        actions={
          <>
            {tournamentId !== "" ? (
              <Meta>
                池子 <span className="text-ink">{data?.count ?? 0}</span> 队 · 平均 ELO{" "}
                <span className="text-ink">{data?.avgElo ?? 0}</span> ·{" "}
                <span className={data?.published ? "text-ion" : "text-flare"}>
                  {data?.published ? "名单已公布" : "圈定中"}
                </span>
              </Meta>
            ) : (
              <Meta>
                共 <span className="text-ink">{rows.length}</span> 条 · 正选{" "}
                <span className="text-ink">{rows.filter((row) => row.status === "confirmed").length}</span> ·
                候补 <span className="text-ink">{rows.filter((row) => row.status === "waitlist").length}</span>
              </Meta>
            )}
            {tournamentId !== "" ? (
              <Button
                variant={data?.published ? "outline" : "primary"}
                size="sm"
                onClick={() => publishMutation.mutate(!data?.published)}
                disabled={publishMutation.isPending || batchBusy}
              >
                <TrendingUp className="h-3.5 w-3.5" />
                {data?.published ? "撤回公布" : "公布名单"}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void registrationsQuery.refetch();
              }}
              disabled={refreshing || batchBusy}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      <Panel>
        <Toolbar>
          <ToolbarField label="状态" htmlFor="reg-status" className="w-36">
            <Select
              id="reg-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              <option value="all">全部</option>
              {STATUS_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {regStatusLabel(value)}
                </option>
              ))}
            </Select>
          </ToolbarField>

          <ToolbarField label="关键词" htmlFor="reg-search" className="min-w-[11rem] flex-1 sm:max-w-xs">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="reg-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="队伍名 / 缩写 / 赛事名"
                aria-label="搜索报名"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>

          {filtersActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              清除筛选
            </Button>
          ) : null}

          <Meta className="ml-auto">
            命中 <span className="text-ink">{filtered.length}</span>
            {keyword ? ` · q=${keyword}` : ""}
          </Meta>
        </Toolbar>

        {/* 批量动作条改到页面底部固定浮条（见 BulkSelectionBar）：长名单翻到第 N 屏也能直接执行 */}

        {registrationsQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="报名列表加载失败"
              message={(registrationsQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void registrationsQuery.refetch()}
            />
          </div>
        ) : null}

        {registrationsQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : filtered.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={UsersRound}
              title={filtersActive ? "没有匹配的报名" : "这场比赛还没有报名"}
              hint={
                filtersActive
                  ? "换个关键词，或把赛事 / 状态筛选清掉试试。"
                  : "队长在前台提交报名后，名单会出现在这里。"
              }
              action={
                filtersActive ? (
                  <Button size="sm" variant="outline" onClick={resetFilters}>
                    清除筛选
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1280px]">
            <THead>
              <TH className="w-10">
                <input
                  ref={headerCheckboxRef}
                  type="checkbox"
                  checked={allSelected}
                  disabled={batchBusy || filtered.length === 0}
                  onChange={toggleAll}
                  aria-label="全选当前列表"
                  className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
                />
              </TH>
              <TH className="w-[16%]">队伍</TH>
              <TH className="w-[18%]">赛事</TH>
              <TH className="w-[8rem]">状态</TH>
              <TH className="w-[5rem]">队均 ELO</TH>
              <TH className="w-[5rem]">候补位</TH>
              <TH className="w-[9rem] max-[1365px]:hidden">提交时间</TH>
              <TH className="w-[24rem] text-right">操作</TH>
            </THead>
            <tbody>
              {pageRows.map((row) => (
                <TR key={row.id}>
                  <TD>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(row.id)}
                      disabled={batchBusy}
                      onChange={() => toggleRow(row.id)}
                      aria-label={`选择 ${row.team?.name ?? "该报名"}`}
                      className="h-3.5 w-3.5 cursor-pointer accent-ember disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  </TD>
                  <TD>
                    <div className="flex items-center gap-2">
                      <TeamLogo src={row.team?.logoUrl} name={row.team?.name ?? "?"} size="xs" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">
                          {row.team?.name ?? "未知战队"}
                        </span>
                        {row.team?.tag ? (
                          <span className="block font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                            {row.team.tag}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </TD>
                  <TD className="max-w-[16rem]">
                    <a
                      href={`/tournaments/${row.tournamentId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="block truncate text-muted transition-colors hover:text-ember"
                      title={row.tournamentTitle}
                    >
                      {row.tournamentTitle || "——"}
                    </a>
                  </TD>
                  <TD>
                    <StatusBadge status={row.status} />
                  </TD>
                  <TD
                    className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted"
                    title="报名阵容上场队员的平均 ELO（0 分回落 2400）"
                  >
                    {row.teamAvgElo && row.teamAvgElo > 0 ? row.teamAvgElo : "——"}
                  </TD>
                  <TD className="font-mono text-[12px] tabular-nums text-muted">
                    {row.status === "waitlist" && row.waitlistPos > 0 ? `#${row.waitlistPos}` : "——"}
                  </TD>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                    {formatDateTime(row.createdAt)}
                  </TD>
                  <TD>
                    <div className="flex flex-wrap items-center justify-end gap-0.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-ember hover:bg-ember/10"
                        title={
                          ACTION_ENABLED.disqualify(row.status)
                            ? `取消 ${row.team?.name ?? "该队"} 的报名资格`
                            : "该报名已经是已取消资格状态"
                        }
                        disabled={batchBusy || !ACTION_ENABLED.disqualify(row.status)}
                        onClick={() => openAction(row, "disqualify")}
                      >
                        <ShieldX className="h-3.5 w-3.5" />
                        取消资格
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-muted hover:bg-white/5 hover:text-ink"
                        title={
                          ACTION_ENABLED.withdraw(row.status)
                            ? `把 ${row.team?.name ?? "该队"} 移出报名名单`
                            : "该报名已经是已退赛状态"
                        }
                        disabled={batchBusy || !ACTION_ENABLED.withdraw(row.status)}
                        onClick={() => openAction(row, "withdraw")}
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                        移出
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-ion hover:bg-ion/10"
                        title={
                          ACTION_ENABLED.restore(row.status)
                            ? `把 ${row.team?.name ?? "该队"} 恢复到名单`
                            : "只有已退赛或已取消资格的报名可以恢复"
                        }
                        disabled={batchBusy || !ACTION_ENABLED.restore(row.status)}
                        onClick={() => openAction(row, "restore")}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        恢复
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-emerald-400 hover:bg-emerald-400/10"
                        title={
                          ACTION_ENABLED.select(row.status)
                            ? `把 ${row.team?.name ?? "该队"} 圈进参赛名单`
                            : "只有池子里或候补中的报名可以入选名单"
                        }
                        disabled={batchBusy || !ACTION_ENABLED.select(row.status)}
                        onClick={() => openAction(row, "select")}
                      >
                        <TrendingUp className="h-3.5 w-3.5" />
                        入选
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-[12px] tracking-[0.06em] text-flare hover:bg-flare/10"
                        title={
                          ACTION_ENABLED.bench(row.status)
                            ? `把 ${row.team?.name ?? "该队"} 移回报名池`
                            : "只有已确认或候补中的报名可以移回池子"
                        }
                        disabled={batchBusy || !ACTION_ENABLED.bench(row.status)}
                        onClick={() => openAction(row, "bench")}
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                        移回池子
                      </Button>
                    </div>
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            POST /api/admin/registrations/:id/actions · 批量 POST /api/admin/registrations/actions
          </Meta>
          <div className="flex items-center gap-3">
            <Meta className="tabular-nums">
              显示 {filtered.length} 条
              {filtered.length !== rows.length ? ` / 共 ${rows.length} 条` : ""}
              {selectedRows.length > 0 ? ` · 已选 ${selectedRows.length}` : ""}
            </Meta>
            {pageCount > 1 ? (
              <span className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[12px]"
                  disabled={page <= 1 || batchBusy}
                  onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                >
                  上一页
                </Button>
                <span className="font-mono text-[12px] tabular-nums text-muted">
                  第 {page} / {pageCount} 页
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[12px]"
                  disabled={page >= pageCount || batchBusy}
                  onClick={() => setPage((prev) => Math.min(pageCount, prev + 1))}
                >
                  下一页
                </Button>
              </span>
            ) : null}
          </div>
        </div>
      </Panel>

      <ActionDialog
        row={pendingRow}
        batch={pendingBatch}
        action={pendingAction}
        onClose={closeAction}
        onBatchComplete={clearSelection}
        onBusyChange={setBatchBusy}
      />

      {selectedRows.length > 0 ? (
        <BulkSelectionBar
          count={selectedRows.length}
          busy={batchBusy}
          onDisqualify={() => openBatchAction("disqualify")}
          onWithdraw={() => openBatchAction("withdraw")}
          onRestore={() => openBatchAction("restore")}
          onEnterRoster={() => openBatchAction("select")}
          onBench={() => openBatchAction("bench")}
          onDelete={() => setBulkDeleteOpen(true)}
          onCancel={clearSelection}
        />
      ) : null}

      <BulkDeleteDialog
        rows={selectedRows}
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        onResult={(result) => {
          // 只把失败的留在选中集合：成功的已经删掉，再勾着只会报「不存在」。
          setSelectedIds(new Set(result.results.filter((item) => !item.ok).map((item) => item.id)));
        }}
      />
    </div>
  );
}

// 波 P7：报名页并入「赛事战队管理」——命名导出给合并页当标签内容，
// default 留着给可能的外部引用。
export default Registrations;
