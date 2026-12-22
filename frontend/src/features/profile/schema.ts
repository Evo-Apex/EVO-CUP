import { RANK_VALUES } from "@/lib/ranks";
import { z } from "zod";

import { POSITION_VALUES } from "@/features/team/shared";
import type { User } from "@/lib/types";

/**
 * 个人档案的表单契约。
 *
 * 为什么从 Profile.tsx 里抽出来：同一份校验要给「保存档案 / 提交审核 / 还原」
 * 三处复用，直播平台和审核截图又各自新增了字段，留在组件里只会越改越乱。
 */

/**
 * 直播平台选项。
 *
 * 空串是「不直播」的真实取值，不是占位符：后端 PATCH /me 用空串清空平台，
 * 下拉必须能提交出这个值，否则玩家选了平台就再也回不到不直播。
 */
export const LIVE_PLATFORMS = [
  { value: "", label: "不直播" },
  { value: "douyin", label: "抖音" },
  { value: "bilibili", label: "B站" },
  { value: "douyu", label: "斗鱼" },
] as const;

export type LivePlatform = (typeof LIVE_PLATFORMS)[number]["value"];

/** 与后端 PATCH /me 的枚举对齐：除空串外只认这三家。 */
const LIVE_PLATFORM_VALUES = ["douyin", "bilibili", "douyu"] as const;

/** 后端 liveUrl 长度上限 512：超长会整份 PATCH 打回，前端先拦一道。 */
export const LIVE_URL_MAX_LENGTH = 512;

/** 把后端 / 本地存储里的任意值收敛成合法平台，识别不了就当没选。 */
export function normalizeLivePlatform(raw: unknown): LivePlatform {
  const value = String(raw ?? "").trim().toLowerCase();
  return LIVE_PLATFORMS.some((item) => item.value === value) ? (value as LivePlatform) : "";
}

/** 直播平台的展示名；列表 / 徽章共用，避免各处再写一套中文。 */
export function livePlatformLabel(raw: unknown): string {
  const value = normalizeLivePlatform(raw);
  return LIVE_PLATFORMS.find((item) => item.value === value)?.label ?? "不直播";
}

/**
 * 头像 / 审核截图 / 段位图：页面上只由 ImageUpload 上传控件写入，不提供手填 URL 的输入框。
 *
 * 为什么还允许 http(s) 与站内路径：老数据、后台换图与上传接口回的站内路径都要能回填，
 * 把格式收得更窄会让一份历史资料整份 PATCH 打回（连头像都存不进去）。
 */
export const imageUrlField = z
  .string()
  .trim()
  .refine(
    (value) => value === "" || /^(https?:\/\/|\/)/i.test(value),
    "请重新上传图片（只接受上传接口返回的地址）",
  );

const profileFields = z
  .object({
    // 昵称是提交赛事组审核的必填项：报名名单、选手卡片、转会池展示的都是它。
    nickname: z.string().trim().min(2, "昵称至少 2 个字").max(24, "昵称最多 24 个字"),
    // QQ 平时选填（审核时必填），但一旦填了就必须是 5-16 位数字，
    // 否则后端会把整份 PATCH 打回，连头像都存不进去。
    qq: z
      .string()
      .trim()
      .refine((value) => value === "" || /^[0-9]{5,16}$/.test(value), "QQ 号需为 5-16 位数字"),
    eaId: z.string().trim().max(32, "EA ID 最多 32 个字符"),
    steamId: z.string().trim().max(64, "Steam ID 最多 64 个字符"),
    preferredRoles: z.array(z.enum(POSITION_VALUES)).max(3, "最多选择 3 个常用定位"),
    // 上赛季排位图与历史段位图分开存：赛事组要看的是长期水平。
    rankScreenshotUrl: imageUrlField,
    historyRankScreenshotUrl: imageUrlField,
    bestRankTier: z.union([z.literal(""), z.enum(RANK_VALUES)]),
    avatarUrl: imageUrlField,
    bio: z.string().trim().max(200, "简介最多 200 个字符"),
    // 关掉开关时也要显式提交 false。
    openToTransfer: z.boolean(),
    mercenaryAvailable: z.boolean(),
    livePlatform: z.union([z.literal(""), z.enum(LIVE_PLATFORM_VALUES)]),
    // 只放行 http(s)：后端会拒绝 javascript: / data: 这类伪协议，
    // 而链接会渲染成 <a href>，前端不挡就等于给自己留一个 XSS 入口。
    liveUrl: z
      .string()
      .trim()
      .max(LIVE_URL_MAX_LENGTH, `直播链接最多 ${LIVE_URL_MAX_LENGTH} 个字符`)
      .refine(
        (value) => value === "" || /^https?:\/\//i.test(value),
        "直播链接需以 http:// 或 https:// 开头",
      ),
  });

const settingFields = {
  livePlatform: true,
  liveUrl: true,
  openToTransfer: true,
  mercenaryAvailable: true,
} as const;

const settings = profileFields.pick(settingFields);
export type SettingsValues = z.infer<typeof settings>;

function hasLiveUrl(values: SettingsValues) {
  return values.livePlatform === "" || values.liveUrl.trim() !== "";
}

const liveUrlError = { path: ["liveUrl"], message: "选了直播平台就要填直播间或视频链接" };

// 审核前仍保存整份档案。通过后两张表单各自校验、提交各自的字段。
export const profileSchema = profileFields.refine(hasLiveUrl, liveUrlError);
export const identitySchema = profileFields.omit(settingFields);
export const settingsSchema = settings.refine(hasLiveUrl, liveUrlError);

export type ProfileFormValues = z.infer<typeof profileSchema>;

/** 把服务端 user 映射成表单初值。 */
export function toFormValues(user: User): ProfileFormValues {
  return {
    nickname: user.nickname ?? "",
    qq: user.qq ?? "",
    eaId: user.eaId ?? "",
    steamId: user.steamId ?? "",
    preferredRoles: user.preferredRoles ?? [],
    rankScreenshotUrl: user.rankScreenshotUrl ?? "",
    historyRankScreenshotUrl: user.historyRankScreenshotUrl ?? "",
    bestRankTier: user.bestRankTier ?? user.rankTier ?? "",
    avatarUrl: user.avatarUrl ?? "",
    bio: user.bio ?? "",
    openToTransfer: Boolean(user.openToTransfer),
    mercenaryAvailable: Boolean(user.mercenaryAvailable),
    livePlatform: normalizeLivePlatform(user.livePlatform),
    liveUrl: user.liveUrl ?? "",
  };
}

/**
 * 本地计算「提交审核还缺什么」。
 *
 * 为什么前端自己算而不是等后端 400：后端 missingFields 只在审核列表里下发，
 * 玩家侧拿不到；等点了提交才被告知缺 QQ，等于让人多跑一趟。
 * 顺序与后端 missingPlayerVerifyFields 一致，两处文案能对上。
 */
export function missingVerifyFields(values: ProfileFormValues): string[] {
  const required: [string, string][] = [
    ["昵称", values.nickname],
    ["EA ID", values.eaId],
    ["QQ", values.qq],
    ["上赛季排位截图", values.rankScreenshotUrl],
    ["历史段位图", values.historyRankScreenshotUrl],
  ];
  return required.filter(([, value]) => String(value ?? "").trim() === "").map(([label]) => label);
}
