import type { LandingMode } from "@/lib/types";

/** 三种落点方式（2026-12-16 维护者定的）。 */
export const LANDING_MODES: { value: LandingMode; label: string; hint: string }[] = [
  { value: "ship", label: "跳伞", hint: "比赛时各队自己跳" },
  { value: "random", label: "随机跳点", hint: "落点由游戏内随机，网站不抽签" },
  { value: "draft", label: "选点", hint: "开赛前各队轮流选" },
];

export function landingModeLabel(mode?: string | null): string {
  return LANDING_MODES.find((item) => item.value === mode)?.label ?? "跳伞";
}

/** 剩余时间：不到一小时写 mm:ss，更长的写小时和分钟。 */
export function countdownText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total >= 3600) {
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    return hours >= 24 ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : `${hours} 小时 ${minutes} 分`;
  }
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
