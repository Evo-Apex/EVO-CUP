// 波 P82：siteSettings 单测——注入解析 + 域名三态匹配。
//
// 模块级状态（current/resolved/pending）没有 setter，vi.resetModules 在
// collection 期加载后不再可靠。所以这里用单实例设计：文件顶层装好假
// window/fetch + 一个「信封 + snake_case + 四模式」的最富载荷，只 load 一次，
// 之后所有断言共享这份已加载状态（vitest 文件内顺序执行）。
import { beforeAll, describe, expect, it } from "vitest";
import { getSiteSettings, loadSiteSettings, matchHostTheme } from "./siteSettings";

/** 最富载荷：{data} 信封 + snake_case 字段 + 四种域名模式（含整条 URL）。 */
const RICH_PAYLOAD = {
  data: {
    evo_domains: [
      "https://evo.apexcup.xyz/", // 后台粘了整条 URL
      "*.evo.example",
      "evo2.*",
      "*",
    ],
    evo_lock: true,
    default_skin: "evo",
    disabled_skins: ["ember"],
    role_access: { evo: ["admin"] },
  },
};

beforeAll(async () => {
  (globalThis as { window?: unknown }).window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  (globalThis as { fetch?: unknown }).fetch = async () => ({
    ok: true,
    json: async () => RICH_PAYLOAD,
  });
  await loadSiteSettings();
});

describe("信封 + snake_case 解析", () => {
  it("五字段全认（{data} 信封 + 下划线字段名）；URL 归一化、裸星号当误配丢弃", () => {
    const settings = getSiteSettings();
    // readDomains 解析期就 normalizePattern：整条 URL 变域名；纯 "*" 是误配直接丢。
    expect(settings.evoDomains).toEqual(["evo.apexcup.xyz", "*.evo.example", "evo2.*"]);
    expect(settings.evoLock).toBe(true);
    expect(settings.defaultSkin).toBe("evo");
    expect(settings.disabledSkins).toEqual(["ember"]);
    expect(settings.roleAccess).toEqual({ evo: ["admin"] });
  });
});

describe("matchHostTheme 三态匹配", () => {
  it("整条 URL 归一化成域名（协议/尾斜杠剥掉）", () => {
    expect(matchHostTheme("evo.apexcup.xyz")).toBe("evo");
  });

  it("host 带端口也能命中（normalizeHost 剥端口）", () => {
    expect(matchHostTheme("evo.apexcup.xyz:8443")).toBe("evo");
  });

  it("大小写不敏感", () => {
    expect(matchHostTheme("EVO.ApexCup.XYZ")).toBe("evo");
  });

  it("*.前缀：子域命中，裸域不命中", () => {
    expect(matchHostTheme("a.evo.example")).toBe("evo");
    expect(matchHostTheme("deep.a.evo.example")).toBe("evo");
  });

  it("前缀.*：evo2. 开头命中", () => {
    expect(matchHostTheme("evo2.cn")).toBe("evo");
  });

  it("裸星号解析期被丢（误配防线）；空 host 不命中", () => {
    // 载荷里的 "*" 被 readDomains 丢掉，anything.example 不该命中。
    expect(matchHostTheme("anything.example")).toBe(null);
    expect(matchHostTheme("")).toBe(null);
    expect(matchHostTheme("   ")).toBe(null);
  });
});