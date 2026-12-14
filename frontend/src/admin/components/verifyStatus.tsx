import { Badge, type BadgeProps } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { VerifyStatus } from "@/lib/types";

/**
 * 审核状态口径：战队资料审核（/admin/teams）与选手资料审核
 * （/admin/player-verifications）共用同一套 model.VerifyStatus 取值，
 * 所以文案、配色、筛选档位与徽章集中放这里，两页不会各写一份再慢慢漂移。
 *
 * 改这个文件等于改后台对「审核」的统一说法：徽章与说明会同时出现在
 * 战队列表、选手队列，以及两个审核弹窗里。
 */

/** Select / z.enum 需要字面量元组。 */
export const VERIFY_VALUES = ["none", "pending", "approved", "rejected"] as const;

/** 徽章：none 用中性灰，pending 用警示橙，approved 用成功绿，rejected 用主题红。 */
export const VERIFY_META: Record<VerifyStatus, { label: string; tone: BadgeProps["tone"] }> = {
  none: { label: "未提交", tone: "muted" },
  pending: { label: "待审核", tone: "warning" },
  approved: { label: "已通过", tone: "success" },
  rejected: { label: "已驳回", tone: "ember" },
};

/**
 * 筛选下拉的档位：任务要求的四档 + 「未提交」。
 * 老数据（v22 之前建的战队 / 从没提交过资料的玩家）落在 none，
 * 不给这一档就永远筛不出来，运营也就永远看不见这批人。
 */
export const VERIFY_FILTERS: { value: string; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待审核" },
  { value: "approved", label: "已通过" },
  { value: "rejected", label: "已驳回" },
  { value: "none", label: "未提交" },
];

/**
 * 把任意回包值收敛成四个枚举之一。
 *
 * 后端历史数据里可能存着空串（列默认值而不是 "none"），直接拿去索引
 * VERIFY_META 会拿到 undefined 并在渲染时炸掉 —— 这里统一兜成 none。
 */
export function verifyStatusOf(row: { verifyStatus?: VerifyStatus } | null | undefined): VerifyStatus {
  const value = row?.verifyStatus;
  if (value === "pending" || value === "approved" || value === "rejected") return value;
  return "none";
}

/** 详情文案里用的一句话标签。 */
export function verifyLabel(row: { verifyStatus?: VerifyStatus } | null | undefined): string {
  return VERIFY_META[verifyStatusOf(row)].label;
}

/**
 * 审核状态徽章 + 备注（备注只给悬停与一行截断）。
 *
 * 两页共用一个组件而不是各写一遍：运营在战队列表认得「橙色=待审核」，
 * 切到选手队列就不该变成另一种颜色或另一个措辞。
 */
export function VerifyBadge({
  status,
  note,
  className,
}: {
  status: VerifyStatus;
  note?: string | null;
  className?: string;
}) {
  const meta = VERIFY_META[status] ?? VERIFY_META.none;
  const trimmedNote = (note ?? "").trim();
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <Badge tone={meta.tone} title={trimmedNote ? `审核备注：${trimmedNote}` : undefined}>
        {meta.label}
      </Badge>
      {trimmedNote ? (
        <div className="max-w-[12rem] truncate text-[11px] text-muted" title={trimmedNote}>
          {trimmedNote}
        </div>
      ) : null}
    </div>
  );
}
