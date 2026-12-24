// 波 P76：maps.ts 单测——地图白名单三口径 + 多图串标签 + 缓存戳。
import { describe, expect, it } from "vitest";
import {
  LANDING_MAPS,
  mapImage,
  mapLabel,
  TOURNAMENT_BR_MAPS,
  TOURNAMENT_ARENA_MAPS,
  TOURNAMENT_CASUAL_MAPS,
  mapOptionsForMode,
  tournamentMapLabel,
} from "./maps";

describe("地图常量", () => {
  it("落点四图 / BR 六图 / Arena 六图 / Casual 并集", () => {
    expect(LANDING_MAPS).toHaveLength(4);
    expect(TOURNAMENT_BR_MAPS).toHaveLength(6);
    expect(TOURNAMENT_ARENA_MAPS).toHaveLength(6);
    expect(TOURNAMENT_CASUAL_MAPS).toHaveLength(12); // BR ∪ Arena
    expect(TOURNAMENT_CASUAL_MAPS.every((m) =>
      [...TOURNAMENT_BR_MAPS, ...TOURNAMENT_ARENA_MAPS].some((b) => b.id === m.id),
    )).toBe(true);
  });
});

describe("mapImage / mapLabel", () => {
  it("缓存戳 v=2（CF 边缘旧货事故）", () => {
    expect(mapImage("worlds-edge")).toBe("/assets/maps/real/worlds-edge.webp?v=2");
  });

  it("mapLabel：落点图认名，认不出原样", () => {
    expect(mapLabel("olympus")).toBe("奥林匹斯");
    expect(mapLabel("storm-point")).toBe("风暴点");
    expect(mapLabel("mystery-map")).toBe("mystery-map");
    expect(mapLabel(null)).toBe("");
    expect(mapLabel("")).toBe("");
  });
});

describe("mapOptionsForMode", () => {
  it("三模式 + 未知回落 BR", () => {
    expect(mapOptionsForMode("arena")).toBe(TOURNAMENT_ARENA_MAPS);
    expect(mapOptionsForMode("casual")).toBe(TOURNAMENT_CASUAL_MAPS);
    expect(mapOptionsForMode("br")).toBe(TOURNAMENT_BR_MAPS);
    expect(mapOptionsForMode("whatever")).toBe(TOURNAMENT_BR_MAPS);
  });
});

describe("tournamentMapLabel（波 P14 多图串）", () => {
  it("单图 → 中文名", () => {
    expect(tournamentMapLabel("broken-moon")).toBe("破碎月");
    expect(tournamentMapLabel("encore")).toBe("安可");
  });

  it("逗号分隔多图串 → 顿号连接 + trim", () => {
    expect(tournamentMapLabel("worlds-edge, olympus ,storm-point")).toBe("世界尽头、奥林匹斯、风暴点");
  });

  it("认不出的段原样保留", () => {
    expect(tournamentMapLabel("broken-moon,custom-map")).toBe("破碎月、custom-map");
  });

  it("空值 → 空串", () => {
    expect(tournamentMapLabel(null)).toBe("");
    expect(tournamentMapLabel("")).toBe("");
  });
});