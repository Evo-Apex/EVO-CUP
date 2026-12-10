import { useEffect } from "react";

interface SeoProps {
  title: string;
  description?: string;
  image?: string;
  type?: "website" | "article" | "profile";
  canonicalPath?: string;
  jsonLd?: Record<string, unknown> | null;
  noIndex?: boolean;
}

const SITE_NAME = "ApexNexus";
const FALLBACK_DESCRIPTION =
  "ApexNexus 是面向 Apex 英雄玩家的社区赛报名、三人小队集结、赛程日历与 ALGS 实时积分平台。";

function upsertMeta(attr: "name" | "property", key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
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

/** 轻量 SEO：标题、描述、OG/Twitter、canonical、JSON-LD。 */
export function Seo({
  title,
  description = FALLBACK_DESCRIPTION,
  image = "/assets/hero-arena.webp",
  type = "website",
  canonicalPath,
  jsonLd,
  noIndex,
}: SeoProps) {
  useEffect(() => {
    const fullTitle = title.includes(SITE_NAME) ? title : `${title} · ${SITE_NAME}`;
    document.title = fullTitle;
    upsertMeta("name", "description", description);
    upsertMeta("property", "og:title", fullTitle);
    upsertMeta("property", "og:description", description);
    upsertMeta("property", "og:type", type);
    upsertMeta("property", "og:site_name", SITE_NAME);
    upsertMeta("property", "og:image", image);
    upsertMeta("name", "twitter:card", "summary_large_image");
    upsertMeta("name", "twitter:title", fullTitle);
    upsertMeta("name", "twitter:description", description);
    upsertMeta("name", "twitter:image", image);
    upsertMeta("name", "robots", noIndex ? "noindex,nofollow" : "index,follow");
    if (canonicalPath) upsertLink("canonical", `${window.location.origin}${canonicalPath}`);

    const id = "apexnexus-jsonld";
    document.getElementById(id)?.remove();
    if (jsonLd) {
      const script = document.createElement("script");
      script.id = id;
      script.type = "application/ld+json";
      script.textContent = JSON.stringify(jsonLd);
      document.head.appendChild(script);
    }
    return () => {
      document.getElementById(id)?.remove();
    };
  }, [title, description, image, type, canonicalPath, jsonLd, noIndex]);

  return null;
}
