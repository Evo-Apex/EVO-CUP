// 波 P78：seo.ts 单测——路径规范化 / 绝对 URL / canonical / 截断 / 私密路由。
// node 环境（无 window、无 VITE_SITE_URL）→ siteOrigin 走 placeholderOrigin，确定性。
import { describe, expect, it } from "vitest";
import { absoluteUrl, canonicalUrl, clampText, isPrivatePath, normalizePath, siteOrigin, withSiteSuffix } from "./seo";
import { SITE } from "./seo";

describe("siteOrigin（vitest node 环境）", () => {
  it("无 env 无 window → placeholderOrigin", () => {
    expect(siteOrigin()).toBe(SITE.placeholderOrigin);
  });
});

describe("normalizePath", () => {
  it("剥协议+域名", () => {
    expect(normalizePath("https://evo.apexcup.xyz/tournaments/abc")).toBe("/tournaments/abc");
    expect(normalizePath("http://localhost:48773/teams")).toBe("/teams");
  });

  it("去 query + hash", () => {
    expect(normalizePath("/tournaments?a=1#top")).toBe("/tournaments");
    expect(normalizePath("/teams/123?tab=roster")).toBe("/teams/123");
  });

  it("折叠重复斜杠 + 去尾斜杠（根除外）", () => {
    expect(normalizePath("//admin//users//")).toBe("/admin/users");
    expect(normalizePath("/tournaments/")).toBe("/tournaments");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("")).toBe("/");
  });

  it("无前导斜杠补上", () => {
    expect(normalizePath("teams")).toBe("/teams");
  });
});

describe("absoluteUrl", () => {
  it("空 → origin + 默认分享图", () => {
    expect(absoluteUrl()).toBe(`${siteOrigin()}${SITE.defaultImage}`);
    expect(absoluteUrl(null)).toBe(`${siteOrigin()}${SITE.defaultImage}`);
  });

  it("http(s)/data: 原样（后端图床地址不改写）", () => {
    expect(absoluteUrl("https://cdn.example.com/a.webp")).toBe("https://cdn.example.com/a.webp");
    expect(absoluteUrl("data:image/png;base64,xxx")).toBe("data:image/png;base64,xxx");
  });

  it("站内相对路径补 origin（带不带前导斜杠都行）", () => {
    expect(absoluteUrl("/assets/logo.png")).toBe(`${siteOrigin()}/assets/logo.png`);
    expect(absoluteUrl("assets/logo.png")).toBe(`${siteOrigin()}/assets/logo.png`);
  });
});

describe("canonicalUrl", () => {
  it("根路径 → origin + /", () => {
    expect(canonicalUrl("/")).toBe(`${siteOrigin()}/`);
    expect(canonicalUrl(null)).toBe(`${siteOrigin()}/`); // node 无 window 落 /
  });

  it("干净路径不带 query/hash", () => {
    expect(canonicalUrl("/tournaments/abc?utm=x#y")).toBe(`${siteOrigin()}/tournaments/abc`);
  });
});

describe("clampText", () => {
  it("空白折叠 + 短文本原样", () => {
    expect(clampText("  a  b \n c ")).toBe("a b c");
    expect(clampText("短文本", 10)).toBe("短文本");
  });

  it("超长在标点处截断加省略号", () => {
    const text = "一二三四五。六七八九十".repeat(20); // 超 160
    const out = clampText(text, 20);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(21); // 20 + 省略号
    expect(out).toContain("。");
  });

  it("截断点太靠前（<60%）时硬切", () => {
    // 前 60% 没有标点 → 硬切到 max
    const text = "a".repeat(10) + "。" + "b".repeat(200);
    const out = clampText(text, 100);
    expect(out.endsWith("…")).toBe(true);
    expect(out.startsWith("a".repeat(10))).toBe(true);
  });
});

describe("withSiteSuffix", () => {
  it("空标题 → 品牌默认标题", () => {
    expect(withSiteSuffix("")).toBe("ApexNexus · Apex 社区赛指挥中枢");
    expect(withSiteSuffix("  ")).toBe("ApexNexus · Apex 社区赛指挥中枢");
  });

  it("已含品牌名不重复加", () => {
    expect(withSiteSuffix("ApexNexus 首页")).toBe("ApexNexus 首页");
  });

  it("普通标题补后缀；brandId 切品牌", () => {
    expect(withSiteSuffix("赛事矩阵")).toBe("赛事矩阵 · ApexNexus");
    expect(withSiteSuffix("赛事矩阵", "evo-cup")).toBe("赛事矩阵 · EVO CUP");
  });
});

describe("isPrivatePath（noindex 名单）", () => {
  it("四大私密前缀 + 子路径", () => {
    expect(isPrivatePath("/admin")).toBe(true);
    expect(isPrivatePath("/admin/users/123")).toBe(true);
    expect(isPrivatePath("/profile/edit")).toBe(true);
    expect(isPrivatePath("/login")).toBe(true);
    expect(isPrivatePath("/register")).toBe(true);
  });

  it("公开页与近似名不误伤", () => {
    expect(isPrivatePath("/tournaments")).toBe(false);
    expect(isPrivatePath("/teams/admin-tools")).toBe(false); // admin 不在段首
    expect(isPrivatePath("/profilex")).toBe(false); // 前缀必须整段
    expect(isPrivatePath("/")).toBe(false);
  });
});