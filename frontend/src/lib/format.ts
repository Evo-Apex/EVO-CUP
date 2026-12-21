import { format, formatDistanceToNowStrict, isAfter } from "date-fns";
import { zhCN } from "date-fns/locale";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function formatDateTime(iso?: string | null): string {
  if (!iso) return "待定";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "待定";
  return format(date, "MM 月 dd 日 HH:mm", { locale: zhCN });
}

export function formatFullDateTime(iso?: string | null): string {
  if (!iso) return "待定";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "待定";
  return `${format(date, "yyyy 年 MM 月 dd 日 HH:mm", { locale: zhCN })} ${WEEKDAYS[date.getDay()]}`;
}

export function formatTime(iso?: string | null): string {
  if (!iso) return "--:--";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  return format(date, "HH:mm");
}

export function fromNow(iso?: string | null): string {
  if (!iso) return "待定";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "待定";
  return formatDistanceToNowStrict(date, { addSuffix: true, locale: zhCN });
}

/** 距离目标时间的 HH:mm:ss 倒计时；已过则返回 "00:00:00"。 */
export function countdown(iso?: string | null): string {
  if (!iso) return "--:--:--";
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return "--:--:--";
  const diff = target - Date.now();
  if (diff <= 0) return "--:--:--";
  const total = Math.floor(diff / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) {
    return `${days}天 ${[hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":")}`;
  }
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":");
}

export function hasStarted(iso?: string | null): boolean {
  if (!iso) return false;
  return isAfter(new Date(), new Date(iso));
}

export const POSITION_LABELS: Record<string, string> = {
  slot1: "一号位",
  slot2: "二号位",
  slot3: "三号位",
};

export function positionLabel(pos?: string | null): string {
  if (!pos) return "未定";
  return POSITION_LABELS[pos] ?? pos;
}

export const TOURNAMENT_STATUS_LABELS: Record<string, string> = {
  draft: "筹备中",
  registering: "报名中",
  checkin: "报名已截止",
  ongoing: "进行中",
  finished: "已结束",
  cancelled: "已取消",
};

export function statusLabel(status?: string | null): string {
  if (!status) return "未知";
  return TOURNAMENT_STATUS_LABELS[status] ?? status;
}

export function formatLabel(format?: string | null): string {
  return format === "match_point" ? "ALGS 赛点制" : "常规积分制";
}

export const REG_STATUS_LABELS: Record<string, string> = {
  // 波 P23 池化报名：pending 是「进了报名池、等管理员圈名单」，
  // 审核闸赛事的 pending 也是同一个池子语义，统一叫「在池子」。
  pending: "在池子",
  confirmed: "已确认",
  waitlist: "候补中",
  disqualified: "已取消资格",
  withdrawn: "已移出报名",
};

export function regStatusLabel(status?: string | null): string {
  if (!status) return "未知";
  return REG_STATUS_LABELS[status] ?? status;
}

const REG_REVIEW_LABELS: Record<string, string> = {
  pending: "待审核",
  approved: "审核通过",
  rejected: "退回修改",
  info_requested: "退回修改",
};

/** 报名审核状态（波 L）的中文：空串 = 没开审核闸，由调用方决定显示什么。 */
export function reviewStatusLabel(status?: string | null): string {
  if (!status) return "——";
  return REG_REVIEW_LABELS[status] ?? status;
}

/**
 * 列表缩略图约定（波 M）：/uploads/…/<name>.webp → <name>-thumb.webp。
 *
 * 上传包与回填转化器都按这个约定落缩略图（480 长边），列表、审核行、
 * 档案画廊读缩略图省带宽，放大看图读全图。外链（picsum 等演示图）
 * 或非 webp 一律原样返回，调用方直接塞 src 即可。
 */
export function thumbUrl(url?: string | null): string {
  const value = (url ?? "").trim();
  if (!value.includes("/uploads/")) return value;
  if (!/\.webp$/i.test(value)) return value;
  return value.replace(/\.webp$/i, "-thumb.webp");
}
