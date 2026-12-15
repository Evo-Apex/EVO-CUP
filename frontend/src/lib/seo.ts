import { BRAND_APEXNEXUS, brandById, type BrandId } from "./brand";

/**
 * SEO 基础设施：站点常量 / 路由默认 meta / 绝对 URL / 站点级结构化数据。
 *
 * 页面自己的 title、description 仍然写在各自的 <Seo /> 上；这里只管三件事：
 * 1. 兜底默认值：页面没给就用路由表，路由表也没有就落到站点默认；
 * 2. 拼绝对地址：canonical 与 og:image 按规范必须是绝对 URL，且不能出现域名重复拼接；
 * 3. Organization + WebSite 两份全站 JSON-LD 只在这里定义一次，任何页面挂 <Seo /> 都自动带上。
 */

/**
 * 站点级常量。品牌可见值（名称 / 标语 / logo / 分享图）来自品牌注册表的
 * **站点默认品牌**（ApexNexus）；evo 皮肤的品牌档案见 lib/brand.ts，
 * <Seo /> 按当前皮肤取档案覆盖。换正式域名只改 placeholderOrigin。
 */
export const SITE = {
  ...BRAND_APEXNEXUS,
  /** 已知尺寸的站内图片前缀：只有这些才敢声明 og:image:width / height。 */
  knownImagePrefixes: [
    "/assets/hero-arena.webp",
    "/assets/covers/",
    "/assets/brand/apexnexus.png",
    "/assets/evo/evo.png",
  ],
  locale: "zh_CN",
  lang: "zh-CN",
  contactEmail: "ops@apexnexus.example",
  /**
   * 占位域名：robots.txt / sitemap.xml / index.html 里写死的都是它。
   * 上线前全站替换成正式域名（README「部署」一节有说明），或用 VITE_SITE_URL 覆盖运行时值。
   */
  placeholderOrigin: "https://apexnexus.example",
} as const;

export type JsonLdNode = Record<string, unknown>;

/** 一份路由的默认 meta：页面没显式传就取这里。 */
export interface RouteMeta {
  title: string;
  description: string;
  /** 该路由是否禁止收录（后台 / 个人中心 / 登录注册）。 */
  noIndex?: boolean;
  type?: "website" | "article" | "profile";
  image?: string;
}

/** 运行时可用的站点根：优先 VITE_SITE_URL，其次当前 origin，最后回落占位域名。 */
export function siteOrigin(): string {
  // import.meta.env 只有 Vite 构建时才存在，写可选链方便单独跑逻辑测试
  const fromEnv = (import.meta.env?.VITE_SITE_URL as string | undefined)?.trim();
  if (fromEnv && /^https?:\/\//i.test(fromEnv)) return fromEnv.replace(/\/+$/, "");
  if (typeof window !== "undefined" && /^https?:\/\//i.test(window.location.origin)) {
    return window.location.origin.replace(/\/+$/, "");
  }
  return SITE.placeholderOrigin;
}

/** 只留路径：去掉协议+域名、query、hash，折叠重复斜杠，去掉尾斜杠（根路径除外）。 */
export function normalizePath(input: string): string {
  let path = (input || "/").trim();
  // 传进来已经是完整 URL（含域名）时先把域名剥掉，避免后面再拼一次 origin
  const absolute = path.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/i);
  if (absolute) path = absolute[1] ?? "/";
  path = path.split("#")[0] ?? "/";
  path = path.split("?")[0] ?? "/";
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return path || "/";
}

/**
 * 绝对 URL。canonical / og:image / JSON-LD 都走这里：
 * - 已经是 http(s) 或 data: 的原样返回（后端返回的绝对图床地址不会被改写）；
 * - 站内相对路径统一补上站点根；
 * - 传空则回落到默认分享图。
 */
export function absoluteUrl(input?: string | null): string {
  const raw = (input ?? "").trim();
  const origin = siteOrigin();
  if (!raw) return `${origin}${SITE.defaultImage}`;
  if (/^(https?:|data:)/i.test(raw)) return raw;
  return `${origin}${raw.startsWith("/") ? "" : "/"}${raw}`;
}

/** canonical 永远指向「站点根 + 干净路径」，不带 query、不带 hash、不重复域名。 */
export function canonicalUrl(input?: string | null): string {
  const path = normalizePath(
    input && input.trim() ? input : typeof window !== "undefined" ? window.location.pathname : "/",
  );
  const origin = siteOrigin();
  return path === "/" ? `${origin}/` : `${origin}${path}`;
}

/** 超长描述会截断在标点/空格处，避免 meta description 被搜索引擎整段丢弃。 */
export function clampText(text: string, max = 160): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("；"), cut.lastIndexOf("，"), cut.lastIndexOf(" "));
  return `${(lastStop > max * 0.6 ? cut.slice(0, lastStop) : cut).trim()}…`;
}

/** 标题补站点后缀；已经带站点名的（首页那种）不重复加。brandId 缺省站点默认品牌。 */
export function withSiteSuffix(title: string, brandId?: BrandId): string {
  const brand = brandById(brandId);
  const clean = (title ?? "").trim();
  if (!clean) return brand.defaultTitle;
  if (clean.includes(brand.name)) return clean;
  return `${clean} · ${brand.name}`;
}

/** 私密路由：后台、个人中心、登录注册。这些路径一律 noindex。 */
const PRIVATE_PREFIXES = ["/admin", "/profile", "/login", "/register"] as const;

export function isPrivatePath(input: string): boolean {
  const path = normalizePath(input);
  return PRIVATE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** 静态路由 → 默认 meta。这里列的是「可被收录的公开页」+ 需要 noindex 的登录注册页。 */
const ROUTE_META: Record<string, RouteMeta> = {
  "/": {
    title: SITE.defaultTitle,
    description: SITE.defaultDescription,
  },
  "/tournaments": {
    title: "赛事矩阵 · 社区赛报名",
    description:
      "浏览 ApexNexus 全部社区赛事：20 队名额锁定、候补自动递补、赛前签到与 ALGS 实时计分。",
  },
  "/calendar": {
    title: "赛程日历 · 赛季时间轴",
    description:
      "按天查看 ApexNexus 全部社区赛事与官方赛程：赛前签到、开赛时间与比赛轮次，支持按月切换与筛选。",
  },
  "/news": {
    title: "作战资讯 · 赛事预告与规则",
    description: "赛事预告、版本动态与社区规则，由官方裁判组发布；每篇资讯带封面、标签与全文阅读。",
  },
  "/points": {
    title: "赛事积分中心 · ALGS 积分榜",
    description: "按组别汇总整个赛季的战队积分、排名与选手数据，赛点制夺冠判定与积分榜冻结状态实时同步。",
  },
  "/teams": {
    title: "我的战队 · 三人小队编制",
    description:
      "创建或加入 ApexNexus 战队：3 名主力 + 1 名替补，6 位邀请码入队，满编即可报名 20 队社区赛事。",
  },
  "/hall": {
    title: "集结大厅 · 招募 / 求组 / 素材",
    description: "战队招募、自由人求组与高光素材集中发布的大厅，按位置、段位与类型筛选，找到下一支三人小队。",
  },
  "/tools": {
    title: "工具箱 · 画质 / 启动项 / 武器库",
    description:
      "Apex 工具箱：画质配置生成 videoconfig.txt 参考文本、启动项命令行、20 把武器数据库、封禁申诉入口与地图服务器参考，全部本地计算。",
  },
  "/feedback": {
    title: "反馈中心 · SIGNAL CHANNEL",
    description:
      "ApexNexus 反馈中心：功能建议、Bug 与体验问题都收，无需登录即可提交，页面路径自动带入，按「提交 → 分诊 → 处理」推进。",
  },
  "/login": {
    title: "登录 · 接入指挥网",
    description: "登录 ApexNexus，管理三人小队、赛事报名与积分战绩。",
    noIndex: true,
  },
  "/register": {
    title: "注册 · 建立作战档案",
    description: "注册 ApexNexus 账号，创建或加入三人小队，报名社区赛事并同步 ALGS 积分。",
    noIndex: true,
  },
  "/profile": {
    title: "个人中心",
    description: "管理 ApexNexus 账号资料、段位信息与所属战队。",
    noIndex: true,
  },
};

/** 带参数的路由：拿不到实体名时给一个中性标题，页面自己传 title 会覆盖。 */
const DYNAMIC_ROUTES: Array<{ test: RegExp; meta: RouteMeta }> = [
  {
    test: /^\/tournaments\/[^/]+$/,
    meta: {
      title: "赛事详情",
      description: "赛事规则、参赛名单、签到状态与实时积分榜，全部在这一页。",
      type: "article",
    },
  },
  {
    test: /^\/news\/[^/]+$/,
    meta: {
      title: "资讯详情",
      description: "ApexNexus 官方裁判组发布的赛事预告、版本动态与社区规则。",
      type: "article",
    },
  },
  {
    test: /^\/teams\/[^/]+$/,
    meta: {
      title: "战队档案",
      description: "战队阵容、主力与替补名单、历史战绩与报名记录。",
      type: "profile",
    },
  },
  {
    test: /^\/admin(\/.*)?$/,
    meta: {
      title: "后台管理",
      description: "ApexNexus 赛事后台。",
      noIndex: true,
    },
  },
];

/** 按路径取默认 meta；匹配不到返回 null（调用方自己兜站点默认）。 */
export function resolveRouteMeta(input: string): RouteMeta | null {
  const path = normalizePath(input);
  const exact = ROUTE_META[path];
  if (exact) return exact;
  for (const rule of DYNAMIC_ROUTES) {
    if (rule.test.test(path)) return rule.meta;
  }
  return null;
}

/** 站点级 Organization 节点：全站共用一份，页面节点用 @id 引用它。brandId 缺省站点默认品牌。 */
export function organizationNode(brandId?: BrandId): JsonLdNode {
  const origin = siteOrigin();
  const brand = brandById(brandId);
  return {
    "@type": "Organization",
    "@id": `${origin}/#organization`,
    name: brand.name,
    alternateName: brand.tagline,
    url: `${origin}/`,
    description: brand.defaultDescription,
    logo: {
      "@type": "ImageObject",
      "@id": `${origin}/#logo`,
      url: absoluteUrl(brand.logo),
      width: brand.logoWidth,
      height: brand.logoHeight,
      caption: brand.name,
    },
    image: { "@id": `${origin}/#logo` },
    contactPoint: [
      {
        "@type": "ContactPoint",
        contactType: "customer support",
        email: SITE.contactEmail,
        availableLanguage: [SITE.lang],
      },
    ],
  };
}

/** 站点级 WebSite 节点。没做站内搜索 URL，所以不写 SearchAction（写了也走不通）。 */
export function websiteNode(brandId?: BrandId): JsonLdNode {
  const origin = siteOrigin();
  const brand = brandById(brandId);
  return {
    "@type": "WebSite",
    "@id": `${origin}/#website`,
    url: `${origin}/`,
    name: brand.name,
    alternateName: brand.tagline,
    description: brand.defaultDescription,
    inLanguage: SITE.lang,
    publisher: { "@id": `${origin}/#organization` },
  };
}

/**
 * 页面节点收敛：去掉 @context、丢弃空值、把站点相关的内联节点换成 @id 引用，
 * 避免同一个 WebSite / Organization 在一个页面里出现两三份。
 */
function sanitizeNode(raw: JsonLdNode): JsonLdNode | null {
  const origin = siteOrigin();
  const node: JsonLdNode = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || key === "@context") continue;
    node[key] = value;
  }
  if (typeof node["@type"] !== "string") return null;

  // schema 要求 competitor 是对象，页面里常直接写队名
  if (typeof node.competitor === "string") {
    node.competitor = { "@type": "SportsTeam", name: node.competitor };
  }
  // isPartOf 指向站点 → 收敛成 @id
  const partOf = node.isPartOf;
  if (
    partOf &&
    typeof partOf === "object" &&
    !Array.isArray(partOf) &&
    (partOf as JsonLdNode)["@type"] === "WebSite"
  ) {
    node.isPartOf = { "@id": `${origin}/#website` };
  }
  // publisher 指向本站 → 收敛成 @id（Logo 信息站点级已经有了）
  const publisher = node.publisher;
  if (
    publisher &&
    typeof publisher === "object" &&
    !Array.isArray(publisher) &&
    (publisher as JsonLdNode)["@type"] === "Organization"
  ) {
    node.publisher = { "@id": `${origin}/#organization` };
  }
  return node;
}

/**
 * 组装一个页面的完整 @graph：Organization + WebSite + 页面自己的节点。
 * 页面传 WebSite / Organization 时会被丢掉（站点级已经覆盖），其余节点按 @type+name 去重。
 */
export function buildSiteGraph(
  page?: JsonLdNode | JsonLdNode[] | null,
  pageUrl?: string,
  brandId?: BrandId,
): JsonLdNode {
  const nodes: JsonLdNode[] = [organizationNode(brandId), websiteNode(brandId)];
  const incoming = Array.isArray(page) ? page : page ? [page] : [];
  const seen = new Set<string>(nodes.map((node) => `${node["@type"]}|${node["@id"] ?? ""}`));

  for (const raw of incoming) {
    const node = sanitizeNode(raw);
    if (!node) continue;
    const type = node["@type"];
    if (type === "Organization" || type === "WebSite") continue;
    if (!node["@id"] && pageUrl) node["@id"] = `${pageUrl}#main`;
    const key = `${type}|${node["@id"] ?? String(node.name ?? "")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    nodes.push(node);
  }

  return { "@context": "https://schema.org", "@graph": nodes };
}

/** 该图片是否是「已知尺寸」的站内图：只有这类才声明 og:image:width / height。 */
export function hasKnownImageSize(url: string): boolean {
  return SITE.knownImagePrefixes.some((prefix) => url.includes(prefix));
}

/** 按扩展名推 MIME，用来写 og:image:type；认不出来就返回 null（调用方删掉这条 meta）。 */
export function imageMimeType(url: string): string | null {
  const clean = (url.split("#")[0] ?? "").split("?")[0] ?? "";
  const match = clean.match(/\.([a-z0-9]+)$/i);
  switch (match?.[1]?.toLowerCase()) {
    case "webp":
      return "image/webp";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "avif":
      return "image/avif";
    case "gif":
      return "image/gif";
    case "svg":
      return "image/svg+xml";
    default:
      return null;
  }
}
