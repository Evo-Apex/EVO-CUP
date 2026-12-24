// 波 P74：format.ts 单测——vitest 进 CI，前端第一份单元测试。
// 只测纯函数（无 DOM），node 环境零配置。
import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatFullDateTime,
  formatTime,
  countdown,
  hasStarted,
  positionLabel,
  statusLabel,
  formatLabel,
  regStatusLabel,
  reviewStatusLabel,
  thumbUrl,
} from "./format";

describe("formatDateTime", () => {
  it("空值与坏值都落「待定」", () => {
    expect(formatDateTime()).toBe("待定");
    expect(formatDateTime(null)).toBe("待定");
    expect(formatDateTime("not-a-date")).toBe("待定");
  });

  it("ISO → MM 月 dd 日 HH:mm", () => {
    // 2026-12-25T08:30:00 本地时区渲染（date-fns 按本地时区）
    expect(formatDateTime("2026-12-25T08:30:00")).toBe("12 月 25 日 08:30");
  });
});

describe("formatFullDateTime", () => {
  it("带年 + 周几", () => {
    // 2026-12-25 是周五
    expect(formatFullDateTime("2026-12-25T08:30:00")).toContain("2026 年 12 月 25 日");
    expect(formatFullDateTime("2026-12-25T08:30:00")).toContain("周五");
  });

  it("空值落「待定」", () => {
    expect(formatFullDateTime(null)).toBe("待定");
  });
});

describe("formatTime", () => {
  it("空值落 --:--", () => {
    expect(formatTime()).toBe("--:--");
    expect(formatTime("garbage")).toBe("--:--");
  });

  it("HH:mm", () => {
    expect(formatTime("2026-12-25T21:05:00")).toBe("21:05");
  });
});

describe("countdown", () => {
  it("空值与坏值落 --:--:--", () => {
    expect(countdown()).toBe("--:--:--");
    expect(countdown("nope")).toBe("--:--:--");
  });

  it("已过时间落 --:--:--（不是负数）", () => {
    const past = new Date(Date.now() - 3600_000).toISOString();
    expect(countdown(past)).toBe("--:--:--");
  });

  it("小时内：HH:mm:ss 补零", () => {
    const soon = new Date(Date.now() + 3600_000).toISOString(); // 恰好 1 小时
    expect(countdown(soon)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("跨天：N天 HH:mm:ss", () => {
    const tomorrow = new Date(Date.now() + 90_000_000).toISOString(); // >1 天
    expect(countdown(tomorrow)).toMatch(/^\d+天 \d{2}:\d{2}:\d{2}$/);
  });
});

describe("hasStarted", () => {
  it("过去=true 未来=false 空=false", () => {
    expect(hasStarted(new Date(Date.now() - 1000).toISOString())).toBe(true);
    expect(hasStarted(new Date(Date.now() + 86_400_000).toISOString())).toBe(false);
    expect(hasStarted(null)).toBe(false);
  });
});

describe("标签族", () => {
  it("positionLabel：三 slot + 未定 + 原样透传", () => {
    expect(positionLabel("slot1")).toBe("一号位");
    expect(positionLabel("slot3")).toBe("三号位");
    expect(positionLabel(null)).toBe("未定");
    expect(positionLabel("slot9")).toBe("slot9"); // 未知 key 原样
  });

  it("statusLabel：六状态 + 未知", () => {
    expect(statusLabel("draft")).toBe("筹备中");
    expect(statusLabel("ongoing")).toBe("进行中");
    expect(statusLabel("cancelled")).toBe("已取消");
    expect(statusLabel(null)).toBe("未知");
    expect(statusLabel("weird")).toBe("weird");
  });

  it("formatLabel：赛点制 vs 积分制", () => {
    expect(formatLabel("match_point")).toBe("ALGS 赛点制");
    expect(formatLabel("points")).toBe("常规积分制");
    expect(formatLabel(null)).toBe("常规积分制");
  });

  it("regStatusLabel：池化报名语义（P23）", () => {
    expect(regStatusLabel("pending")).toBe("在池子");
    expect(regStatusLabel("confirmed")).toBe("已确认");
    expect(regStatusLabel("waitlist")).toBe("候补中");
    expect(regStatusLabel(null)).toBe("未知");
  });

  it("reviewStatusLabel：空串 = 没开审核闸", () => {
    expect(reviewStatusLabel("")).toBe("——");
    expect(reviewStatusLabel("approved")).toBe("审核通过");
    expect(reviewStatusLabel("info_requested")).toBe("退回修改");
    expect(reviewStatusLabel(null)).toBe("——");
  });
});

describe("thumbUrl（波 M 缩略图约定）", () => {
  it("uploads 的 webp → -thumb.webp", () => {
    expect(thumbUrl("/uploads/avatars/abc.webp")).toBe("/uploads/avatars/abc-thumb.webp");
  });

  it("外链 / 非 webp 原样返回", () => {
    expect(thumbUrl("https://picsum.photos/1.jpg")).toBe("https://picsum.photos/1.jpg");
    expect(thumbUrl("/uploads/avatars/abc.png")).toBe("/uploads/avatars/abc.png");
    expect(thumbUrl(null)).toBe("");
    expect(thumbUrl("  /uploads/x/a.webp  ")).toBe("/uploads/x/a-thumb.webp"); // trim
  });
});