// 波 P76：entry_slots.ts 单测——报名形态派生 + 名额口径 + 公开时机。
import { describe, expect, it } from "vitest";
import { entryModeOf, entrySlots, slotsRevealed } from "./entry_slots";

describe("entryModeOf（波 P25 派生口径）", () => {
  it("显式 entryMode 直收", () => {
    expect(entryModeOf({ entryMode: "teams" })).toBe("teams");
    expect(entryModeOf({ entryMode: "solo" })).toBe("solo");
    expect(entryModeOf({ entryMode: "mixed" })).toBe("mixed");
  });

  it("缺省按 soloEnabled 派生（存量零迁移）", () => {
    expect(entryModeOf({ soloEnabled: true })).toBe("mixed");
    expect(entryModeOf({ soloEnabled: false })).toBe("teams");
    expect(entryModeOf({})).toBe("teams");
  });

  it("非法 entryMode 回落派生", () => {
    expect(entryModeOf({ entryMode: "weird", soloEnabled: true })).toBe("mixed");
    expect(entryModeOf({ entryMode: "weird" })).toBe("teams");
  });
});

describe("entrySlots 配额口径", () => {
  it("teams：total=maxTeams，单位「支队伍」", () => {
    const s = entrySlots({ entryMode: "teams", maxTeams: 20, usedSlots: 5 });
    expect(s.total).toBe(20);
    expect(s.used).toBe(5);
    expect(s.unit).toBe("支队伍");
    expect(s.isTeams).toBe(true);
    expect(s.remaining).toBe(15);
    expect(s.full).toBe(false);
  });

  it("solo：total=soloCap，缺省 60", () => {
    expect(entrySlots({ entryMode: "solo", soloCap: 30 }).total).toBe(30);
    expect(entrySlots({ entryMode: "solo" }).total).toBe(60); // 缺省
    expect(entrySlots({ entryMode: "solo", soloCap: 0 }).total).toBe(60); // 0 也回落
  });

  it("mixed：totalSlots 优先，否则 maxTeams*3+soloCap", () => {
    expect(entrySlots({ entryMode: "mixed", totalSlots: 100, maxTeams: 10, soloCap: 40 }).total).toBe(100);
    expect(entrySlots({ entryMode: "mixed", maxTeams: 10, soloCap: 40 }).total).toBe(70);
  });

  it("used 缺省回落 confirmedCount", () => {
    expect(entrySlots({ entryMode: "teams", maxTeams: 10, confirmedCount: 3 }).used).toBe(3);
    expect(entrySlots({ entryMode: "teams", maxTeams: 10, usedSlots: 7, confirmedCount: 3 }).used).toBe(7);
  });

  it("publicCap：publicTeamSlots>0 取 min，否则 = total", () => {
    expect(entrySlots({ entryMode: "teams", maxTeams: 20, publicTeamSlots: 12 }).publicCap).toBe(12);
    expect(entrySlots({ entryMode: "teams", maxTeams: 20, publicTeamSlots: 99 }).publicCap).toBe(20); // min 封顶
    expect(entrySlots({ entryMode: "teams", maxTeams: 20 }).publicCap).toBe(20);
  });

  it("full：remaining=0 即满（负数不咬人）", () => {
    expect(entrySlots({ entryMode: "teams", maxTeams: 10, usedSlots: 10 }).full).toBe(true);
    expect(entrySlots({ entryMode: "teams", maxTeams: 10, usedSlots: 15 }).remaining).toBe(0);
  });
});

describe("slotsRevealed（波 P26 公开时机）", () => {
  const future = new Date(Date.now() + 86_400_000).toISOString(); // 明天开赛
  const past = new Date(Date.now() - 86_400_000).toISOString();

  it("已结束/已取消照旧全显", () => {
    expect(slotsRevealed({ status: "finished", startsAt: future, revealLeadHours: 24 })).toBe(true);
    expect(slotsRevealed({ status: "cancelled", startsAt: future, revealLeadHours: 24 })).toBe(true);
  });

  it("lead=0 全程公开", () => {
    expect(slotsRevealed({ startsAt: future, revealLeadHours: 0 })).toBe(true);
    expect(slotsRevealed({ startsAt: future })).toBe(true);
  });

  it("开赛前 lead 小时内才公开", () => {
    // future = now+24h：lead=24 → start-24h = now → 临界公开；
    // lead=48 → start-48h = now-24h 已过 → 也公开（提前量大于剩余时间）。
    expect(slotsRevealed({ startsAt: future, revealLeadHours: 24 })).toBe(true);
    expect(slotsRevealed({ startsAt: future, revealLeadHours: 48 })).toBe(true);
    // 真·未公开：start = now+100h，lead=48 → start-48h = now+52h > now → 藏。
    const far = new Date(Date.now() + 100 * 3_600_000).toISOString();
    expect(slotsRevealed({ startsAt: far, revealLeadHours: 48 })).toBe(false);
    // 临近公开：start = now+40h，lead=48 → 剩余 40h ≤ 48h → start-48h 已过 → 公开。
    const near = new Date(Date.now() + 40 * 3_600_000).toISOString();
    expect(slotsRevealed({ startsAt: near, revealLeadHours: 48 })).toBe(true);
  });

  it("坏 startsAt 兜底公开", () => {
    expect(slotsRevealed({ startsAt: "garbage", revealLeadHours: 24 })).toBe(true);
    expect(slotsRevealed({ startsAt: undefined, revealLeadHours: 24 })).toBe(true);
  });

  it("已开赛的赛事全显", () => {
    expect(slotsRevealed({ startsAt: past, revealLeadHours: 24 })).toBe(true);
  });
});