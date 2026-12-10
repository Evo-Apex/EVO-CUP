import type { HallPostType } from "@/lib/types";

/**
 * 组队大厅的静态词表：三种帖子类型的展示元数据、常见段位/地区预设，
 * 以及素材链接的解析（YouTube / B 站识别成外链卡，其余当普通链接处理）。
 */

export interface PostTypeMeta {
  value: HallPostType;
  /** 中文标签，用于徽章与 Tab。 */
  label: string;
  /** 英文代号，用于等宽字体的装饰行。 */
  en: string;
  /** Tab 上的一句话说明。 */
  hint: string;
  tone: "ember" | "ion" | "flare";
  /** 无封面时的占位字符。 */
  glyph: string;
}

export const POST_TYPES: readonly PostTypeMeta[] = [
  {
    value: "recruit",
    label: "招募",
    en: "RECRUIT",
    hint: "战队缺人，公开招新",
    tone: "ember",
    glyph: "⬢",
  },
  {
    value: "lfg",
    label: "求组",
    en: "LFG",
    hint: "自己找队，亮出段位",
    tone: "ion",
    glyph: "◈",
  },
  {
    value: "clip",
    label: "素材",
    en: "CLIPS",
    hint: "高光集锦与外链视频",
    tone: "flare",
    glyph: "▶",
  },
] as const;

const POST_TYPE_INDEX = new Map<string, PostTypeMeta>(
  POST_TYPES.map((item) => [item.value, item]),
);

/** 后端返回未知类型时回落到「招募」，卡片不会因为缺字典而空掉。 */
export function postTypeMeta(type?: string | null): PostTypeMeta {
  return POST_TYPE_INDEX.get(type ?? "") ?? POST_TYPES[0];
}

export const RANK_PRESETS = ["青铜", "白银", "黄金", "白金", "钻石", "大师", "猎杀"] as const;

export const REGION_PRESETS = ["国服", "亚服", "欧服", "美服", "主机服"] as const;

/** 正文摘要：压掉换行与多余空白，超长截断。 */
export function excerpt(body?: string | null, max = 110): string {
  const text = (body ?? "").replace(/\s+/g, " ").trim();
  if (text.length === 0) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

/** 补全协议：`b23.tv/abc` → `https://b23.tv/abc`，空值原样返回空串。 */
export function normalizeUrl(raw?: string | null): string {
  const value = (raw ?? "").trim();
  if (value.length === 0) return "";
  if (value.startsWith("//")) return `https:${value}`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  return `https://${value}`;
}

export function isWebUrl(raw?: string | null): boolean {
  const value = normalizeUrl(raw);
  if (value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export interface MediaRef {
  platform: "youtube" | "bilibili" | "external";
  /** 平台展示名：YouTube / 哔哩哔哩 / 外链。 */
  label: string;
  href: string;
  /** 视频 ID（BV 号、YouTube video id）；普通外链为空串。 */
  id: string;
  /** 平台缩略图；B 站与普通外链没有可用直链，回落到占位图。 */
  thumb: string | null;
}

const YOUTUBE_RE =
  /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{6,})/i;
const BILIBILI_RE =
  /(?:bilibili\.com\/video\/|b23\.tv\/)((?:BV[0-9A-Za-z]{8,})|(?:av\d+)|(?:[0-9A-Za-z]{5,}))/i;

/**
 * 解析素材链接：
 * - YouTube / B 站 → 外链视频卡（带平台角标与缩略图）
 * - 其它 http(s) 链接 → 普通外链（卡片里给一个小链接条）
 * - 空值或非法链接 → null，调用方回落到封面
 */
export function parseMedia(raw?: string | null): MediaRef | null {
  const href = normalizeUrl(raw);
  if (href.length === 0) return null;

  const youtube = YOUTUBE_RE.exec(href);
  if (youtube) {
    return {
      platform: "youtube",
      label: "YouTube",
      href,
      id: youtube[1],
      thumb: `https://img.youtube.com/vi/${youtube[1]}/hqdefault.jpg`,
    };
  }

  const bilibili = BILIBILI_RE.exec(href);
  if (bilibili) {
    return {
      platform: "bilibili",
      label: "哔哩哔哩",
      href,
      id: bilibili[1],
      thumb: null,
    };
  }

  if (!isWebUrl(href)) return null;
  return { platform: "external", label: "外链", href, id: "", thumb: null };
}

/** 帖子详情里展示的地区 / 空缺位兜底文案。 */
export function regionLabel(region?: string | null): string {
  const value = (region ?? "").trim();
  return value.length > 0 ? value : "不限地区";
}

export function contactLabel(contact?: string | null): string {
  const value = (contact ?? "").trim();
  return value.length > 0 ? value : "未留联系方式";
}
