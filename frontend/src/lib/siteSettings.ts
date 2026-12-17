/**
 * 站点级公开设置：EVO 分站域名清单 + 是否锁死 EVO 皮肤。
 *
 * 这两项以前写死在 `store/preferences.ts` 的正则里 —— 改一次分站域名就得发一次版。
 * 现在由后台 `/api/public/settings` 下发，前端只做「匹配 + 回落」：
 *  - 接口 404（还没合入）/ 超时 / 断网 / 返回不认识的结构，一律回落到「空设置」：
 *    不认任何 EVO 域名、不锁皮肤。可选配置坏掉不能把首屏也拖下水。
 *  - 只拉一次：main.tsx 等它回来再渲染，模块级缓存让重复 import 不会再打一遍接口。
 */

export interface SiteSettings {
  /** EVO 分站域名模式，支持「精确 / `*.前缀` / `后缀.*`」三种写法，大小写不敏感。 */
  evoDomains: string[];
  /** 命中 EVO 域名时是否锁死 evo 皮肤：true = 只能 evo；false = 允许切回主皮肤。 */
  evoLock: boolean;
  /** 首访默认皮肤（后台设计设置下发）；空串 = 未设置，前端回落 evo。 */
  defaultSkin: string;
  /** 被后台屏蔽的皮肤子集：切换器不再出现，已选中的会被换走。 */
  disabledSkins: string[];
  /**
   * 主题×角色矩阵：皮肤 → 允许使用该皮肤的角色键列表。
   * 缺键 = 全员开放；有键 = 白名单。默认主题由 preferences 侧恒开放。
   */
  roleAccess: Record<string, string[]>;
}

/** 回落值必须永远是「最保守」的那套：不认域名、不锁皮肤、不屏蔽、默认交给前端。 */
const EMPTY_SETTINGS: SiteSettings = {
  evoDomains: [],
  evoLock: false,
  defaultSkin: "",
  disabledSkins: [],
  roleAccess: {},
};

/** 全站请求都走 /api 前缀（见 lib/api.ts）。这是公开接口，不带登录态。 */
const SETTINGS_PATH = "/api/public/settings";

/**
 * 启动等待上限。设置决定首屏皮肤，值得等一下，但不能无限等：
 * 后端慢 / 反代挂掉时 2 秒后按空设置继续渲染，最多首屏用默认皮肤，不会白屏。
 */
const TIMEOUT_MS = 2000;

let current: SiteSettings = EMPTY_SETTINGS;
let resolved = false;
let pending: Promise<SiteSettings> | null = null;

/** 已解析的站点设置（未加载完时是空设置）。 */
export function getSiteSettings(): SiteSettings {
  return current;
}

/**
 * 拉取站点设置，进程内只拉一次。
 *
 * 用 pending 而不是「已加载」标记做并发保护：StrictMode 下组件会 render 两次，
 * 但这里被 main.tsx 在渲染前调用，更多是为了 HMR / 多次 import 时也只发一个请求。
 */
export async function loadSiteSettings(): Promise<SiteSettings> {
  if (resolved) return current;
  if (typeof window === "undefined") {
    // 没有浏览器环境（单测 / SSR）：直接按空设置算加载完，别让调用方挂住。
    resolved = true;
    return current;
  }
  if (!pending) {
    pending = fetchSiteSettings()
      .then((next) => {
        current = next;
        resolved = true;
        return next;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/**
 * 当前 hostname 命中 EVO 域名时返回 "evo"，否则 null。
 *
 * 入参显式传 hostname（而不是内部读 location），单测和 node 端都能直接调。
 */
export function matchHostTheme(hostname: string): "evo" | null {
  const host = normalizeHost(hostname);
  if (!host) return null;
  for (const pattern of current.evoDomains) {
    if (hostMatches(host, pattern)) return "evo";
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* 拉取与解析                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 只认两种成功：HTTP 2xx + JSON。
 *
 * `cache: "no-store"`：公开接口后端带了 `stale-while-revalidate=5`，
 * 后台刚把域名改掉时不能被浏览器里的旧响应顶回去（改完刷新就该生效）。
 */
async function fetchSiteSettings(): Promise<SiteSettings> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(SETTINGS_PATH, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return EMPTY_SETTINGS;
    return readSiteSettings(await response.json());
  } catch {
    // AbortError / TypeError（断网、反代没配、JSON 坏了）走这里：回落空设置。
    return EMPTY_SETTINGS;
  } finally {
    window.clearTimeout(timer);
  }
}

interface RawSiteSettings {
  evoDomains?: unknown;
  /** 后端结构体是 camelCase，这里顺手认一下 snake_case，省得字段名对不上时静默失效。 */
  evo_domains?: unknown;
  evoLock?: unknown;
  evo_lock?: unknown;
  defaultSkin?: unknown;
  default_skin?: unknown;
  disabledSkins?: unknown;
  disabled_skins?: unknown;
  roleAccess?: unknown;
  role_access?: unknown;
  /** 统一响应信封 {data: ...}（见后端 respond.go）。 */
  data?: unknown;
}

/**
 * 解析响应体。
 *
 * 契约里写的是裸对象 `{evoDomains, evoLock}`，但后端所有成功响应都套了一层 `{data}`，
 * 谁先合入都可能对不上，所以两种都认 —— 否则表现就是「设置了域名但前端永远不生效」。
 */
function readSiteSettings(payload: unknown): SiteSettings {
  if (!payload || typeof payload !== "object") return EMPTY_SETTINGS;
  const root = payload as RawSiteSettings;
  const inner =
    root.data && typeof root.data === "object" ? (root.data as RawSiteSettings) : root;
  return {
    evoDomains: readDomains(inner.evoDomains ?? inner.evo_domains),
    // 锁开关只认明确的 true：缺失 / 写错一律按「不锁」处理，宁可让用户能切，也不能误锁。
    evoLock: readLock(inner.evoLock ?? inner.evo_lock),
    defaultSkin: readSkin(inner.defaultSkin ?? inner.default_skin),
    disabledSkins: readSkinList(inner.disabledSkins ?? inner.disabled_skins),
    roleAccess: readRoleAccess(inner.roleAccess ?? inner.role_access),
  };
}

/** 皮肤名：小写去空；认不出的值原样返回，由 preferences 的白名单再挡一层。 */
function readSkin(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * 屏蔽列表：数组或逗号串都认；脏项（非字符串）跳过，白名单校验留给 preferences。
 */
function readSkinList(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\s,]+/)
      : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const skin = item.trim().toLowerCase();
    if (skin && !out.includes(skin)) out.push(skin);
  }
  return out;
}

/**
 * 矩阵解析：对象{皮肤: 角色串数组}；脏皮肤键跳过、脏角色项跳过。
 * 读路径容忍脏值（与 readSkinList 同脾气），白名单严格校验在写路径后端。
 */
function readRoleAccess(value: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [skinRaw, rolesRaw] of Object.entries(value)) {
    const skin = skinRaw.trim().toLowerCase();
    if (!skin || !Array.isArray(rolesRaw)) continue;
    const roles: string[] = [];
    for (const item of rolesRaw) {
      if (typeof item !== "string") continue;
      const role = item.trim().toLowerCase();
      if (role && !roles.includes(role)) roles.push(role);
    }
    out[skin] = roles;
  }
  return out;
}

/**
 * 域名字段。约定是数组，但后台存的是 Setting.Value（字符串），
 * 兼容一下「逗号 / 空白分隔的一整串」，避免少一个 JSON.parse 就整项失效。
 */
function readDomains(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\s,]+/)
      : [];
  const domains: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const domain = normalizePattern(item);
    // 纯 "*" 会把所有域名都锁成 EVO，属于误配：直接丢掉，别让它生效。
    if (!domain || domain === "*" || domain === ".") continue;
    domains.push(domain);
  }
  return domains;
}

/** 锁开关：布尔，或数据库里常见的 "true" / "1" / "on"。 */
function readLock(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "on";
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* 域名匹配                                                                    */
/* -------------------------------------------------------------------------- */

/** hostname 归一化：小写、去掉端口与末尾点（FQDN 里 `evo.example.` 和 `evo.example` 是同一个）。 */
function normalizeHost(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/\.+$/, "");
}

/**
 * 配置里的域名模式归一化。
 *
 * 后台输入框里最常见的是整条 URL（`https://evo.apexcup.xyz/`）：粘进来也按域名处理，
 * 否则填了 URL 却静默不生效，排查时只能靠猜。
 */
function normalizePattern(raw: string): string {
  let pattern = raw.trim().toLowerCase();
  if (!pattern) return "";
  pattern = pattern.replace(/^[a-z][a-z0-9+.-]*:\/\//, ""); // 协议
  pattern = pattern.split("/")[0]; // 路径 / query
  pattern = pattern.replace(/:\d+$/, ""); // 端口
  pattern = pattern.replace(/\.+$/, ""); // 末尾点
  return pattern;
}

/**
 * 三种匹配（pattern 已在 readDomains 里归一化过）：
 *  - 精确：`evo.apexcup.xyz` 只命中同名 host；
 *  - 星号前缀通配：`*.evo.example` 命中任意子域，但不命中裸的 `evo.example`；
 *  - 星号后缀通配：`evo.*` 命中 `evo.apexcup.xyz` 这类以 `evo.` 开头的域名。
 */
function hostMatches(host: string, pattern: string): boolean {
  if (!pattern) return false;

  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1); // ".evo.example"
    // 长度必须大于后缀：否则 host 本身等于后缀（".evo.example"）时会被当成「子域为空」也算命中
    return host.length > suffix.length && host.endsWith(suffix);
  }

  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1); // "evo."
    // 同理：host 必须比前缀更长，"evo." 这种空后缀不算命中
    return host.length > prefix.length && host.startsWith(prefix);
  }

  // 裸星号：后台输入框里「全部域名」的最直觉写法。上面三种通配都带点，
  //  lone "*" 会掉进精确比较永远不命中——特判成命中一切。
  if (pattern === "*") return true;

  // 单标签模式（www / evo / apexcup）：标签精确等于、或作为 host 的前缀标签时命中
  // （www.apexcup.xyz、evo.apexcup.xyz）。只看标签边界，"apex" 不会误命中 apexcup.xyz。
  if (!pattern.includes(".")) {
    return host === pattern || host.startsWith(`${pattern}.`);
  }

  return host === pattern;
}
