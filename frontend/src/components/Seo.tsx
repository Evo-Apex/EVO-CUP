import { useEffect, useMemo } from "react";
import { useLocation } from "react-router-dom";

import {
  SITE,
  absoluteUrl,
  buildSiteGraph,
  canonicalUrl,
  clampText,
  hasKnownImageSize,
  imageMimeType,
  isPrivatePath,
  normalizePath,
  resolveRouteMeta,
  withSiteSuffix,
  type JsonLdNode,
} from "@/lib/seo";
import { brandForSkin } from "@/lib/brand";
import { useSkinIcon } from "@/lib/skinIcon";
import { usePreferencesStore } from "@/store/preferences";
import { brandById, type BrandId } from "@/lib/brand";

export interface SeoProps {
  /** 页面标题；不传则用路由默认值。 */
  title?: string;
  description?: string;
  /** 分享图，站内相对路径会自动补站点根。 */
  image?: string;
  type?: "website" | "article" | "profile";
  /** 传了就用它当 canonical 路径，不传按当前 pathname 自动算。 */
  canonicalPath?: string;
  /** 页面自己的结构化数据，会和站点级 Organization + WebSite 合并进同一个 @graph。 */
  jsonLd?: JsonLdNode | JsonLdNode[] | null;
  /** 强制 noindex（后台、个人中心、登录注册会按路径自动判定，一般不用手动传）。 */
  noIndex?: boolean;
  /** 品牌主题：专门品牌的赛事页传它的 id，标题后缀 / 分享图 / JSON-LD 站点节点自动切。 */
  brand?: BrandId;
}

function upsertMeta(attr: "name" | "property", key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function removeMeta(attr: "name" | "property", key: string) {
  document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`)?.remove();
}

function upsertLink(rel: string, href: string) {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", rel);
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

const JSON_LD_ID = "apexnexus-jsonld";

/**
 * 轻量 SEO：标题、描述、OG/Twitter、canonical、robots、JSON-LD。
 *
 * 所有 props 都可省略——`<Seo />` 裸挂一个就能拿到路由默认标题、绝对 canonical、
 * 站点级 Organization + WebSite 结构化数据；页面只需要覆盖自己想改的字段。
 */
export function Seo({
  title,
  description,
  image,
  type,
  canonicalPath,
  jsonLd,
  noIndex,
  brand,
}: SeoProps) {
  const location = useLocation();
  const pathname = normalizePath(location.pathname);
  const routeMeta = useMemo(() => resolveRouteMeta(pathname), [pathname]);
  // 品牌两层：赛事级 prop 优先（Tournament.brand），没挂的按皮肤取。
  const skin = usePreferencesStore((state) => state.skin);
  const brandProfile = brand ? brandById(brand) : brandForSkin(skin);
  // 页签图标跟皮肤走（/login 这类无 AppShell 的路由靠这里覆盖）
  useSkinIcon(skin);

  const rawTitle = (title ?? routeMeta?.title ?? brandProfile.defaultTitle).trim() || brandProfile.defaultTitle;
  const fullTitle = withSiteSuffix(rawTitle, brandProfile.id);
  const rawDescription = (description ?? routeMeta?.description ?? brandProfile.defaultDescription)
    .trim()
    .replaceAll("ApexNexus", brandProfile.name);
  const metaDescription = clampText(rawDescription || brandProfile.defaultDescription, 160);
  const shareDescription = clampText(rawDescription || brandProfile.defaultDescription, 200);
  const imageUrl = absoluteUrl(image ?? routeMeta?.image ?? brandProfile.defaultImage);
  const ogType = type ?? routeMeta?.type ?? "website";
  const canonical = canonicalUrl(canonicalPath ?? pathname);
  const shouldNoIndex = Boolean(noIndex) || Boolean(routeMeta?.noIndex) || isPrivatePath(pathname);

  // 页面常把 jsonLd 写成内联对象（每次渲染都是新引用），这里先序列化成字符串当依赖，
  // 保证内容没变就不重复写 DOM。
  const jsonLdText = useMemo(
    () => JSON.stringify(buildSiteGraph(jsonLd, canonical, brandProfile.id)),
    [jsonLd, canonical, brandProfile.id],
  );

  useEffect(() => {
    document.title = fullTitle;

    // 基础
    upsertMeta("name", "description", metaDescription);

    // Open Graph
    upsertMeta("property", "og:title", fullTitle);
    upsertMeta("property", "og:description", shareDescription);
    upsertMeta("property", "og:type", ogType);
    upsertMeta("property", "og:site_name", brandProfile.name);
    upsertMeta("property", "og:locale", SITE.locale);
    upsertMeta("property", "og:url", canonical);
    upsertMeta("property", "og:image", imageUrl);
    upsertMeta("property", "og:image:secure_url", imageUrl);
    upsertMeta("property", "og:image:alt", `${fullTitle} 分享图`);
    const mime = imageMimeType(imageUrl);
    if (mime) upsertMeta("property", "og:image:type", mime);
    else removeMeta("property", "og:image:type");
    if (hasKnownImageSize(imageUrl)) {
      upsertMeta("property", "og:image:width", String(brandProfile.defaultImageWidth));
      upsertMeta("property", "og:image:height", String(brandProfile.defaultImageHeight));
    } else {
      // 后端图床尺寸未知，宁可不说，也别声明错
      removeMeta("property", "og:image:width");
      removeMeta("property", "og:image:height");
    }

    // Twitter（官方账号还没有，就先只出卡片三件套，不瞎编 twitter:site）
    upsertMeta("name", "twitter:card", "summary");
    upsertMeta("name", "twitter:title", fullTitle);
    upsertMeta("name", "twitter:description", shareDescription);
    upsertMeta("name", "twitter:image", imageUrl);
    upsertMeta("name", "twitter:image:alt", `${fullTitle} 分享图`);

    // 收录策略
    const robots = shouldNoIndex
      ? "noindex, nofollow, noarchive"
      : "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";
    upsertMeta("name", "robots", robots);
    upsertMeta("name", "googlebot", robots);

    // canonical：绝对地址，不带 query / hash，不重复域名
    upsertLink("canonical", canonical);

    // JSON-LD：一个页面一份，站点级 + 页面级合并在同一个 @graph 里
    let script = document.getElementById(JSON_LD_ID) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement("script");
      script.id = JSON_LD_ID;
      script.type = "application/ld+json";
      document.head.appendChild(script);
    }
    script.textContent = jsonLdText;

    return () => {
      // 离开本页时把结构化数据回退成「站点级基线」（不是删掉）：没挂 <Seo /> 的页面
      // 也还能保住 Organization + WebSite。内容已被新页面覆盖时就不动它。
      const current = document.getElementById(JSON_LD_ID);
      if (current && current.textContent === jsonLdText) {
        current.textContent = JSON.stringify(buildSiteGraph(null, undefined, brandProfile.id));
      }
    };
  }, [
    fullTitle,
    metaDescription,
    shareDescription,
    imageUrl,
    ogType,
    canonical,
    shouldNoIndex,
    jsonLdText,
  ]);

  return null;
}
