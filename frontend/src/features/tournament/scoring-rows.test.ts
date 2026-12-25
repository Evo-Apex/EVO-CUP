// 波 P97：scoring-rows 单测——P96 真 bug（placement 0 走 ?? 提交被后端 400）的回归门。
import { describe, expect, it } from "vitest";
import { rowAt, toSubmitResults, withRow } from "./scoring-rows";

const teams = [{ teamId: "t1" }, { teamId: "t2" }];

describe("rowAt 默认行", () => {
  it("没碰过的队 = index+1 / 0", () => {
    expect(rowAt({}, "t1", 0)).toEqual({ placement: 1, kills: 0 });
    expect(rowAt({}, "t2", 1)).toEqual({ placement: 2, kills: 0 });
  });

  it("碰过的队原样透出", () => {
    expect(rowAt({ t1: { placement: 3, kills: 7 } }, "t1", 0)).toEqual({ placement: 3, kills: 7 });
  });
});

describe("withRow 行更新", () => {
  it("只填击杀：placement 兜底 0（历史语义，消费端负责换回 index+1）", () => {
    const next = withRow({}, "t1", { kills: 14 });
    expect(next.t1).toEqual({ placement: 0, kills: 14 });
  });

  it("只填名次：kills 兜底 0", () => {
    const next = withRow({}, "t1", { placement: 2 });
    expect(next.t1).toEqual({ placement: 2, kills: 0 });
  });

  it("其它队不被波及", () => {
    const next = withRow({ t2: { placement: 2, kills: 5 } }, "t1", { kills: 3 });
    expect(next.t2).toEqual({ placement: 2, kills: 5 });
  });
});

describe("toSubmitResults 提交映射", () => {
  it("空 rows：全按 index+1 / 0", () => {
    expect(toSubmitResults({}, teams)).toEqual([
      { teamId: "t1", placement: 1, kills: 0 },
      { teamId: "t2", placement: 2, kills: 0 },
    ]);
  });

  it("P96 回归：只填击杀（placement 0）换回 index+1，不提交 0", () => {
    const rows = withRow({}, "t1", { kills: 14 });
    const out = toSubmitResults(rows, teams);
    expect(out[0]).toEqual({ teamId: "t1", placement: 1, kills: 14 });
    expect(out.every((r) => r.placement >= 1 && r.placement <= 20)).toBe(true);
  });

  it("显式名次保留", () => {
    const out = toSubmitResults({ t1: { placement: 2, kills: 0 } }, teams);
    expect(out[0].placement).toBe(2);
  });

  it("kills 0 是合法值，?? 不能换掉", () => {
    const out = toSubmitResults({ t1: { placement: 1, kills: 0 } }, teams);
    expect(out[0].kills).toBe(0);
  });
});

describe("组合契约（P96 全链路）", () => {
  it("withRow 兜底 0 → toSubmitResults 接住", () => {
    let rows = withRow({}, "t1", { kills: 14 });
    rows = withRow(rows, "t2", { kills: 9 });
    const out = toSubmitResults(rows, teams);
    expect(out).toEqual([
      { teamId: "t1", placement: 1, kills: 14 },
      { teamId: "t2", placement: 2, kills: 9 },
    ]);
  });
});