import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Gavel, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Textarea } from "@/components/ui/form";
import { ApiError, api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AppealStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/* -------------------------------------------------------------------------- */
/* 契约与常量                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 「我的判罚」行：字段与 GET /api/me/penalties 的契约一一对应。
 *
 * 为什么不在 lib/types.ts 里定义：那个文件由 lead 统一维护接线（本模块没有改动权），
 * 接口投影只有这张卡在用，就近定义能让字段名与契约贴在一起读。
 * 所有可空字段都按「后端可能漏发」处理：老版本后端漏发 appealStatus 时，
 * 卡片会退到 /api/me/appeals 里按 penaltyId 补状态（见 indexAppeals）。
 */
export interface MyPenaltyRow {
  id: string;
  /** 英文枚举（disqualify / withdraw / zero_result / chat_mute），用于配色与兜底文案。 */
  type: string;
  /** 后端给的中文名；缺省时用本地表兜底，别把英文枚举直接丢给玩家看。 */
  typeLabel?: string | null;
  tournamentTitle?: string | null;
  teamName?: string | null;
  reason?: string | null;
  createdAt: string;
  /** 非空表示这条判罚已被撤销（只标记不删除，见后端 AdminRevokePenalty）。 */
  revokedAt?: string | null;
  /** 已申诉时后端直接给状态，省掉一次按 penaltyId 的反查。 */
  appealStatus?: AppealStatus | null;
  appealId?: string | null;
}

/** 「我的申诉」行：这里只用到判罚关联与状态，理由正文由后台队列展示。 */
interface MyAppealRow {
  id: string;
  penaltyId: string;
  status: AppealStatus;
  createdAt: string;
}

interface PenaltiesPayload {
  items: MyPenaltyRow[];
}

/** 这张卡的查询形状：判罚列表 + 用来补状态的我方申诉列表。 */
interface PenaltiesData {
  penalties: MyPenaltyRow[];
  appeals: MyAppealRow[];
}

/**
 * 本卡自己的缓存键。
 *
 * qk 在 lib/api.ts（lead 接线，本模块不改），但 invalidateQueries 只要 key 对得上，
 * 用本地字面量常量同样能精确命中这张卡，且不会误刷别处的缓存。
 */
const MY_PENALTIES_KEY = ["my-penalties"] as const;

/** 与后端 appealReasonMax 一致：超长会被 400 拒绝，前端先拦一道。 */
const APPEAL_REASON_MAX = 300;
/** 与后端 appealEvidenceMax 一致（model.Appeal 的列宽 512）。 */
const APPEAL_EVIDENCE_MAX = 512;

/**
 * 判罚类型：value 必须与后端 model.PenaltyType 的四个英文枚举一致，
 * 中文与配色只是展示（与后台判罚总账保持同一套说法，玩家与运营看到的名词不会打架）。
 */
const PENALTY_TYPES = [
  { value: "disqualify", label: "取消资格", tone: "ember" },
  { value: "withdraw", label: "移出报名", tone: "flare" },
  { value: "zero_result", label: "单局置零", tone: "warning" },
  { value: "chat_mute", label: "聊天禁言", tone: "ion" },
] as const;

type PenaltyTone = (typeof PENALTY_TYPES)[number]["tone"];

/** 类型 → 中文 + 徽章色：后端 typeLabel 优先，其次本地表，最后原样显示枚举。 */
function penaltyMeta(
  type?: string | null,
  label?: string | null,
): { label: string; tone: PenaltyTone | "muted" } {
  const hit = PENALTY_TYPES.find((item) => item.value === type);
  return { label: label || hit?.label || type || "未知类型", tone: hit?.tone ?? "muted" };
}

/**
 * 申诉状态 → 中文 + 配色。
 * 只有「待处理」还等着赛事组，「已通过」意味着判罚已被撤销，「已驳回」是结论已定。
 */
const APPEAL_META: Record<AppealStatus, { label: string; tone: BadgeProps["tone"] }> = {
  pending: { label: "待处理", tone: "warning" },
  approved: { label: "已通过", tone: "success" },
  rejected: { label: "已驳回", tone: "ember" },
};

/* -------------------------------------------------------------------------- */
/* 状态归一                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 把「我的申诉」按 penaltyId 建索引。
 *
 * 同一条判罚可能有多条申诉（驳回后重新提交），这里只留最新的一条：
 * 行上要展示的是「当前这条判罚的申诉结论」，旧记录只属于历史。
 * 时间解析失败时保留先遇到的那条，不为一条坏时间把整张表做成错误态。
 */
function indexAppeals(appeals: MyAppealRow[]): Map<string, MyAppealRow> {
  const map = new Map<string, MyAppealRow>();
  for (const appeal of appeals) {
    const penaltyId = (appeal.penaltyId ?? "").trim();
    if (!penaltyId) continue;
    const existing = map.get(penaltyId);
    if (!existing || Date.parse(appeal.createdAt) > Date.parse(existing.createdAt)) {
      map.set(penaltyId, appeal);
    }
  }
  return map;
}

/**
 * 一条判罚当前的申诉（没有则为 null）。
 *
 * 优先用判罚行自带的 appealStatus：一次查询就能带回，不必依赖第二份列表；
 * 缺失时再按 penaltyId 反查「我的申诉」——给还没补上这两个字段的后端留兜底，
 * 否则玩家会看到「申诉」按钮，点下去却收到 409「已有一条待处理申诉」。
 */
function resolveAppeal(
  row: MyPenaltyRow,
  byPenalty: Map<string, MyAppealRow>,
): { id: string; status: AppealStatus } | null {
  // 后端会用 "none" 表示未申诉；只判断 truthy 会把 "none" 当已申诉，按钮就永远不出现。
  if (row.appealStatus && (row.appealStatus as string) !== "none") {
    return { id: row.appealId ?? "", status: row.appealStatus };
  }
  const hit = byPenalty.get(row.id);
  return hit ? { id: hit.id, status: hit.status } : null;
}

/* -------------------------------------------------------------------------- */
/* 申诉弹窗                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 申诉弹窗。
 *
 * 一次只对一条判罚提交：POST /api/penalties/:id/appeals 是「这条判罚的申诉」，
 * 不是批量动作；同一判罚同时只受理一条待处理申诉（后端 409 兜底）。
 *
 * 打开即清空：上一条判罚的理由不能被顺手带进下一条申诉，否则玩家会以为
 * 自己填过，提交上去的却是别人的理由。
 */
function AppealDialog({
  target,
  open,
  onOpenChange,
}: {
  target: MyPenaltyRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReason("");
      setEvidence("");
      setError(null);
    }
  }, [open, target?.id]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; reason: string; evidenceUrl: string }) =>
      api.post<{ id: string; status: AppealStatus }>(
        `/penalties/${encodeURIComponent(vars.id)}/appeals`,
        {
          reason: vars.reason,
          // 证据链接选填：留空就不发这个字段，别让后端收到一个空串再校验一遍
          ...(vars.evidenceUrl ? { evidenceUrl: vars.evidenceUrl } : {}),
        },
      ),
    onSuccess: (_created, vars) => {
      toast.success("申诉已提交，等待赛事组处理");
      // 先在本地把这一行标成「待处理」：判罚接口不保证回传 appealStatus（老后端），
      // 只等 refetch 会让「申诉」按钮继续挂着，玩家容易以为没提交成功再点一次
      queryClient.setQueryData<PenaltiesData>(MY_PENALTIES_KEY, (previous) => {
        if (!previous) return previous;
        return {
          ...previous,
          penalties: previous.penalties.map((row) =>
            row.id === vars.id && !row.appealStatus
              ? { ...row, appealStatus: "pending" as AppealStatus }
              : row,
          ),
        };
      });
      // 再整键失效一次，让服务端的真实状态（可能已被别人审核）覆盖本地补的值
      void queryClient.invalidateQueries({ queryKey: MY_PENALTIES_KEY });
      onOpenChange(false);
    },
    onError: (err) => {
      // 直接展示后端 message：重复申诉（409）这类结论只有服务端知道，
      // 前端替它编一句「提交失败」等于把可以照做的提示吞掉
      const text = (err as Error).message || "申诉提交失败";
      setError(text);
      toast.error(text);
      // 409 = 服务端已有一条待处理申诉（另一个标签页刚提交过）：本地列表是旧的，
      // 刷新一次让按钮换成「待处理」，避免反复点一个必然失败的按钮
      if (err instanceof ApiError && err.status === 409) {
        void queryClient.invalidateQueries({ queryKey: MY_PENALTIES_KEY });
      }
    },
  });

  const submit = () => {
    const trimmedReason = reason.trim();
    const trimmedEvidence = evidence.trim();
    if (!trimmedReason) {
      setError("申诉理由为必填项");
      return;
    }
    if (trimmedReason.length > APPEAL_REASON_MAX) {
      setError(`申诉理由最多 ${APPEAL_REASON_MAX} 个字符`);
      return;
    }
    if (trimmedEvidence && !/^https?:\/\//i.test(trimmedEvidence)) {
      // 只收 http(s)：证据常被贴成 javascript: 之类的伪协议，进后台队列就是点击即执行
      setError("证据链接需以 http:// 或 https:// 开头");
      return;
    }
    if (trimmedEvidence.length > APPEAL_EVIDENCE_MAX) {
      setError(`证据链接最多 ${APPEAL_EVIDENCE_MAX} 个字符`);
      return;
    }
    if (!target) return;
    setError(null);
    mutation.mutate({ id: target.id, reason: trimmedReason, evidenceUrl: trimmedEvidence });
  };

  const meta = penaltyMeta(target?.type, target?.typeLabel);
  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="申诉判罚"
      description="申诉由赛事组人工复核；同一条判罚同时只受理一条待处理申诉。"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button onClick={submit} disabled={pending || !target}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gavel className="h-4 w-4" />}
            提交申诉
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {/* 先把被判罚的那一条摆在最上面：写理由时不用回去翻列表核对是哪一局 */}
        <div className="border border-line/70 bg-white/[0.02] p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={meta.tone}>{meta.label}</Badge>
            {target?.tournamentTitle ? <Badge tone="muted">{target.tournamentTitle}</Badge> : null}
            {target?.teamName ? <Badge tone="muted">{target.teamName}</Badge> : null}
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
            {target?.reason || "赛事组未填写判罚原因"}
          </p>
        </div>

        <Field>
          <Label htmlFor="appeal-reason">申诉理由（必填，最多 {APPEAL_REASON_MAX} 字）</Label>
          <Textarea
            id="appeal-reason"
            value={reason}
            maxLength={APPEAL_REASON_MAX}
            disabled={pending}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：这一局掉线被判弃赛，附比赛录像与重连日志"
            className="min-h-24"
          />
          <div className="mt-1 flex justify-end font-mono text-[11px] tabular-nums text-muted/70">
            {reason.length}/{APPEAL_REASON_MAX}
          </div>
        </Field>

        <Field>
          <Label htmlFor="appeal-evidence">证据链接（选填，http(s)）</Label>
          <Input
            id="appeal-evidence"
            value={evidence}
            maxLength={APPEAL_EVIDENCE_MAX}
            disabled={pending}
            inputMode="url"
            autoComplete="url"
            onChange={(event) => setEvidence(event.target.value)}
            placeholder="https://..."
          />
        </Field>

        <FieldError>{error}</FieldError>

        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
          申诉只复核这一条判罚，不会改动比赛数据
        </p>
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 单行                                                                        */
/* -------------------------------------------------------------------------- */

function PenaltyItem({
  row,
  appeal,
  onAppeal,
}: {
  row: MyPenaltyRow;
  appeal: { id: string; status: AppealStatus } | null;
  onAppeal: () => void;
}) {
  const meta = penaltyMeta(row.type, row.typeLabel);
  const revoked = Boolean(row.revokedAt);
  // 撤销与「申诉已通过」是同一件事的两面：通过申诉会顺手撤销判罚，
  // 已撤销的行再挂一个「已通过」只是重复。但待处理 / 已驳回仍然要显示——
  // 撤销也可能是运营人工操作，申诉还躺在队列里，玩家必须知道。
  const repeatApproved = revoked && appeal?.status === "approved";
  const canAppeal = !revoked && !appeal;
  const showAppeal = appeal !== null && !repeatApproved;

  return (
    <li
      className={cn(
        "border border-line/70 bg-void/40 p-3",
        // 已撤销的行降低对比度：它还在记录里，但已经不再对玩家生效
        revoked && "opacity-70",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={meta.tone}>{meta.label}</Badge>
            {revoked ? <Badge tone="muted">已撤销</Badge> : null}
            {showAppeal ? (
              <Badge tone={APPEAL_META[appeal.status].tone}>{APPEAL_META[appeal.status].label}</Badge>
            ) : null}
          </div>

          <div className="mt-1.5 truncate font-display text-sm font-semibold tracking-wide text-ink">
            {row.tournamentTitle || "未关联赛事"}
          </div>
          <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
            {row.teamName || "个人判罚"} · {formatDateTime(row.createdAt)}
          </div>

          {/* 原因常常是运营手写的一大段：最多三行，完整内容去后台申诉队列看 */}
          <p className="mt-1.5 line-clamp-3 text-[12px] leading-relaxed text-muted">
            {row.reason || "赛事组未填写原因"}
          </p>

          {revoked ? (
            <p className="mt-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted/70">
              撤销于 {formatDateTime(row.revokedAt)}
            </p>
          ) : null}
        </div>

        {canAppeal ? (
          <Button size="sm" variant="outline" onClick={onAppeal}>
            <Gavel className="h-3.5 w-3.5" />
            申诉
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* 卡片                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 「我的判罚」卡：个人档案页挂在「赛事组审核」下方。
 *
 * 空数据整卡隐藏（连壳都不渲染）：档案页是玩家的门面，为「零条判罚」留一块
 * 空块只会让人以为资料没加载出来。接口没上线 / 被禁用时同样按空处理，
 * 宁可少一张卡，也不在页面上留一个永远转圈的区块。
 */
export function MyPenaltiesCard() {
  const token = useAuthStore((state) => state.token);
  const [target, setTarget] = useState<MyPenaltyRow | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const query = useQuery({
    queryKey: MY_PENALTIES_KEY,
    queryFn: async (): Promise<PenaltiesData> => {
      const [penalties, appeals] = await Promise.all([
        api.get<PenaltiesPayload>("/me/penalties"),
        // 「我的申诉」只用来补状态：判罚行自带 appealStatus 时完全用不到它，
        // 所以它失败不该把整张卡拖成错误态（老后端 / 网络抖动都要能看判罚）
        api
          .get<{ items: MyAppealRow[] }>("/me/appeals")
          .catch(() => ({ items: [] as MyAppealRow[] })),
      ]);
      return { penalties: penalties.items ?? [], appeals: appeals.items ?? [] };
    },
    enabled: Boolean(token),
    // 这个接口不存在时不必连点三次：一次 404 就按空处理，档案页照常可用
    retry: false,
  });

  const appealIndex = useMemo(() => indexAppeals(query.data?.appeals ?? []), [query.data]);

  // 未登录：个人档案本就不该给未登录用户看判罚，卡片直接不渲染
  if (!token) return null;
  // 加载中 / 接口失败 / 没有数据：整卡隐藏，不显示空块
  if (query.isLoading || query.isError) return null;

  // 顺序沿用接口（新→旧），前端不再排一次：两端口径不一致时容易把「最新」排错
  const rows = query.data?.penalties ?? [];
  if (rows.length === 0) return null;

  const activeCount = rows.filter((row) => !row.revokedAt).length;

  const openAppeal = (row: MyPenaltyRow) => {
    setTarget(row);
    setDialogOpen(true);
  };

  return (
    <>
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-mono text-[12px] tracking-[0.3em] text-ember/80">PENALTY / 我的判罚</div>
            <h2 className="mt-1 font-display text-xl font-bold uppercase tracking-[0.08em] text-ink">
              判罚与申诉
            </h2>
          </div>
          <Badge tone={activeCount > 0 ? "ember" : "muted"}>
            {activeCount > 0 ? `${activeCount} 条生效` : "全部已撤销"}
          </Badge>
        </div>

        <p className="mt-1 text-[12px] leading-relaxed text-muted">
          判罚由赛事组下发；对结论有异议可提交申诉，由赛事组复核。
        </p>

        <ul className="mt-3 space-y-2">
          {rows.map((row) => (
            <PenaltyItem
              key={row.id}
              row={row}
              appeal={resolveAppeal(row, appealIndex)}
              onAppeal={() => openAppeal(row)}
            />
          ))}
        </ul>

        <p className="mt-3 font-mono text-[11px] leading-relaxed tracking-[0.1em] text-muted/70">
          每条判罚只能同时申诉一条；已撤销的判罚不再受理申诉
        </p>
      </Card>

      <AppealDialog
        target={target}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
      />
    </>
  );
}

export default MyPenaltiesCard;
