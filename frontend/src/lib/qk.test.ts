// 波 P82：qk 查询键工厂单测——形状、默认值、前缀族、嵌套关系。
import { describe, expect, it } from "vitest";
import { qk } from "./api";

describe("qk 形状与默认值", () => {
  it("tournaments 缺省 all，传值覆盖", () => {
    expect(qk.tournaments()).toEqual(["tournaments", "all"]);
    expect(qk.tournaments("ongoing")).toEqual(["tournaments", "ongoing"]);
  });

  it("单赛事四件套前缀族", () => {
    expect(qk.tournament("abc")).toEqual(["tournament", "abc"]);
    expect(qk.standings("abc")).toEqual(["standings", "abc"]);
    expect(qk.matches("abc")).toEqual(["matches", "abc"]);
    expect(qk.spectator("abc")).toEqual(["spectator", "abc"]);
  });

  it("零参键是单元素数组", () => {
    expect(qk.myTeams()).toEqual(["my-teams"]);
    expect(qk.myLft()).toEqual(["my-lft"]);
    expect(qk.invites()).toEqual(["invites"]);
    expect(qk.me()).toEqual(["me"]);
    expect(qk.feedback()).toEqual(["feedback"]);
    expect(qk.notifications()).toEqual(["notifications"]);
    expect(qk.organizerTournaments()).toEqual(["organizer-tournaments"]);
  });

  it("lft / calendar 缺省补空串占位", () => {
    expect(qk.lft()).toEqual(["lft", "", ""]);
    expect(qk.lft("entry", "open")).toEqual(["lft", "entry", "open"]);
    expect(qk.calendar()).toEqual(["calendar", "", ""]);
    expect(qk.calendar("2026-01-01", "2026-02-01")).toEqual(["calendar", "2026-01-01", "2026-02-01"]);
  });

  it("newsDetail 嵌在 news 前缀下（invalidate news 连坐详情，故意的）", () => {
    expect(qk.news()).toEqual(["news", "all"]);
    expect(qk.news("patch")).toEqual(["news", "patch"]);
    expect(qk.newsDetail("s1")).toEqual(["news", "detail", "s1"]);
  });

  it("admin 系键的 params/days/limit 都转字符串", () => {
    expect(qk.admin("users")).toEqual(["admin", "users", ""]);
    expect(qk.admin("users", "page=2")).toEqual(["admin", "users", "page=2"]);
    expect(qk.adminAnalytics(7)).toEqual(["admin", "analytics", "7"]);
    expect(qk.adminAudit()).toEqual(["admin", "audit", "50"]);
    expect(qk.adminAudit(200)).toEqual(["admin", "audit", "200"]);
  });

  it("hall / hallDetail / player", () => {
    expect(qk.hall()).toEqual(["hall", "all"]);
    expect(qk.hallDetail("h1")).toEqual(["hall", "detail", "h1"]);
    expect(qk.player("u1")).toEqual(["player", "u1"]);
  });
});