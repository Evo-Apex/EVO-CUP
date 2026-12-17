import { create } from "zustand";

import { getSiteSettings, matchHostTheme } from "@/lib/siteSettings";

export type Skin = "apex" | "ember" | "evo";
export type ThemeMode = "system" | "dark" | "light";
export type ResolvedMode = "dark" | "light";
export type Language = "zh-CN" | "en-US" | "ja-JP" | "ko-KR" | "es-ES" | "pt-BR" | "fr-FR" | "de-DE";

const STORAGE_KEY = "apexnexus.preferences";
/** 用户「亲手选过皮肤」的意图标记：菜单皮肤行 / ThemeEntry 入口才写。 */
const PICKED_KEY = "apexnexus.skinPicked";

export const LANGUAGES: { value: Language; label: string; short: string }[] = [
  { value: "zh-CN", label: "简体中文", short: "中" },
  { value: "en-US", label: "English", short: "EN" },
  { value: "ja-JP", label: "日本語", short: "日" },
  { value: "ko-KR", label: "한국어", short: "한" },
  { value: "es-ES", label: "Español", short: "ES" },
  { value: "pt-BR", label: "Português", short: "PT" },
  { value: "fr-FR", label: "Français", short: "FR" },
  { value: "de-DE", label: "Deutsch", short: "DE" },
];

export interface SkinOption {
  value: Skin;
  label: string;
  hint: string;
}

/**
 * 全部皮肤。
 *
 * 切换器渲染的是下面按站点过滤过的 SKINS；这里保留全量，是因为「校验本地存储」必须认得出
 * 每一套皮肤——EVO 分站上的老用户可能存的是 apex，不能把他的选择当成脏数据丢掉。
 */
export const ALL_SKINS: SkinOption[] = [
  { value: "apex", label: "ALGS 全球系列", hint: "红橙黑撞色 · 转播 HUD" },
  { value: "ember", label: "余烬缎带", hint: "暖黑舞台 · 鎏金紫红" },
  { value: "evo", label: "EVO 三平面", hint: "黑白蓝 · 0 圆角斜切" },
];

/**
 * 皮肤切换器里可见的皮肤。
 *
 * 默认全量；站点设置拉到之后由 applySiteSettings() 收窄：
 * 只有「命中 EVO 域名 + 后台 lock=true」才剩单个 evo —— 域名和主题必须是同一套品牌，
 * 否则用户切回 apex 后，地址栏是分站域名、界面却是主站皮肤，截图和分享出去全是错位的。
 * lock=false 时域名只当「首开默认」，切换器保持全量，用户可以自己切回去。
 *
 * 用 let 导出：设置是启动时才拿到的（main.tsx await 完再 apply），
 * 而 PreferencesMenu 每次渲染都重新读这个绑定，不需要额外订阅。
 */
export let SKINS: SkinOption[] = ALL_SKINS;

/** 当前站点是否 EVO 品牌分站：只看后台配置的域名清单，前端不再写死正则。 */
export function isEvoHost(): boolean {
  if (typeof window === "undefined") return false;
  return matchHostTheme(window.location.hostname) !== null;
}

/**
 * 皮肤是否被站点设置锁死。
 *
 * 两个条件必须同时成立：命中后台配置的 EVO 域名，且后台把 evoLock 打开。
 * lock=false 时域名只决定首开默认，用户随时可以切回主皮肤。
 */
export function isSkinLocked(): boolean {
  if (typeof window === "undefined") return false;
  return getSiteSettings().evoLock && matchHostTheme(window.location.hostname) !== null;
}

function prefersLight(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: light)").matches;
}

export function resolveMode(mode: ThemeMode): ResolvedMode {
  if (mode === "system") return prefersLight() ? "light" : "dark";
  return mode;
}

interface PreferencesState {
  skin: Skin;
  mode: ThemeMode;
  resolvedMode: ResolvedMode;
  language: Language;
  setSkin: (skin: Skin) => void;
  setMode: (mode: ThemeMode) => void;
  setLanguage: (language: Language) => void;
}

interface StoredPreferences {
  skin: Skin;
  mode: ThemeMode;
  language: Language;
  /** 本地有没有一份「用户自己选过」的皮肤。首次访问时 EVO 分站可以替用户选，之后就不动。 */
  hasSkin: boolean;
  /** 用户是否亲手选过皮肤（PICKED_KEY）。首屏默认写入不算。 */
  picked: boolean;
}

function readStored(): StoredPreferences {
  const fallback: StoredPreferences = {
    // 站点设置还没拉到 / 拉失败时一律按 EVO 起步：爸爸定的默认主题；
    // 命中屏蔽或后台默认主题由 applySiteSettings() 在首屏渲染前修正，
    // 见下面的调用顺序说明。
    skin: "evo",
    mode: "dark",
    language: "zh-CN",
    hasSkin: false,
    picked: false,
  };
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<{ skin: Skin; mode: ThemeMode; language: Language }>;
    const hasSkin = Boolean(parsed.skin && ALL_SKINS.some((s) => s.value === parsed.skin));
    return {
      skin: hasSkin ? (parsed.skin as Skin) : fallback.skin,
      mode: parsed.mode === "light" || parsed.mode === "dark" || parsed.mode === "system" ? parsed.mode : fallback.mode,
      language: LANGUAGES.some((l) => l.value === parsed.language) ? (parsed.language as Language) : fallback.language,
      hasSkin,
      picked: window.localStorage.getItem(PICKED_KEY) === "true",
    };
  } catch {
    return fallback;
  }
}

const initial = readStored();

/**
 * 当前登录角色（主题×角色矩阵闸用）：null = 未登录。
 * 由 AppShell 在 user 落地时喂进来（setSkinRole），变化时重算 SKINS 并弹走越权皮肤。
 */
let skinRole: string | null = null;

/**
 * 矩阵闸：这套皮肤当前角色能不能用。
 * 缺键 = 全员开放；有键 = 白名单（空列表 = 谁都不行）；默认主题恒开放。
 * 未登录不按白名单收窄（访客只有首访默认主题一条路，切换入口在登录后）。
 */
export function skinAccessible(skin: string): boolean {
  const settings = getSiteSettings();
  if (settings.defaultSkin && settings.defaultSkin === skin) return true;
  const allowed = settings.roleAccess[skin];
  if (!allowed) return true;
  if (!skinRole) return true;
  return allowed.includes(skinRole);
}

/** 登录态变化时喂角色并重算（值没变就什么都不做，避免 render 循环）。 */
export function setSkinRole(role: string | null | undefined): void {
  const next = typeof role === "string" && role !== "" ? role : null;
  if (skinRole === next) return;
  skinRole = next;
  applySiteSettings();
}

/**
 * 用户亲手选皮肤（菜单皮肤行 / ThemeEntry 路由入口）：写意图标记。
 * 之后 applySiteSettings() 不再拿后台默认主题盖他；没写过标记的存量存储
 * （旧版菜单缺皮肤行、或首屏默认写入）视同「没选过」，默认主题仍可接管。
 */
export function markSkinPicked(): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(PICKED_KEY, "true");
}

export function applyPreferences(skin: Skin, mode: ThemeMode, language: Language) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const resolved = resolveMode(mode);
  root.dataset.skin = skin;
  root.dataset.mode = resolved;
  root.dataset.modePreference = mode;
  root.lang = language;
  root.style.colorScheme = resolved;
}

applyPreferences(initial.skin, initial.mode, initial.language);

export const usePreferencesStore = create<PreferencesState>((set, get) => {
  const persist = () => {
    const { skin, mode, language } = get();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ skin, mode, language }));
    applyPreferences(skin, mode, language);
    set({ resolvedMode: resolveMode(mode) });
  };

  return {
    ...initial,
    resolvedMode: resolveMode(initial.mode),
    setSkin: (skin) => {
      // 后台锁定（EVO 域名 + evoLock=true）时不允许切走：这里挡的是 /apex/* 这类直达链接
      // 和旧书签，免得出现「域名是 EVO、主题却是 ALGS」的半吊子状态。
      // 锁定期的强制 evo 不走 setSkin，见 applySiteSettings() —— 它不写本地存储。
      if (isSkinLocked() && skin !== "evo") return;
      // 主题×角色矩阵闸：白名单里没有当前角色的皮肤切不进去（直达链接同挡）。
      if (!skinAccessible(skin)) return;
      set({ skin });
      persist();
    },
    setMode: (mode) => {
      set({ mode });
      persist();
    },
    setLanguage: (language) => {
      set({ language });
      persist();
    },
  };
});

/**
 * 把站点设置落到偏好里：main.tsx 在首屏渲染前调用一次（在 loadSiteSettings() 之后）。
 *
 * 顺序有意义：
 *  1) 先算可见皮肤 SKINS —— 锁定只剩 evo；未锁定按后台屏蔽列表收窄；
 *  2) 锁定：直接把皮肤钉成 evo，且刻意不写 localStorage。后台以后解锁时，
 *     用户浏览器里存的还是他自己选过的皮肤，而不是被强制期偷偷改过的 evo；
 *  3) 未锁定：
 *     - 首访（本地没存过皮肤）走后台默认主题，后台没设置时 EVO 域名落 evo、
 *       否则落存储回落（evo）——走 setSkin，同时写本地存储与应用 data-skin；
 *     - 已选过皮肤但被后台屏蔽：换到默认主题或切换器第一个可用项，
 *       不留「存储里是 evo、切换器里没 evo」的半死状态。
 */
export function applySiteSettings(): void {
  if (typeof window === "undefined") return;

  const settings = getSiteSettings();
  const disabled = new Set(
    settings.disabledSkins.filter((skin) => ALL_SKINS.some((item) => item.value === skin)),
  );
  const locked = isSkinLocked();
  SKINS = locked
    ? ALL_SKINS.filter((item) => item.value === "evo")
    : ALL_SKINS.filter((item) => !disabled.has(item.value) && skinAccessible(item.value));

  const state = usePreferencesStore.getState();
  if (locked) {
    if (state.skin === "evo") return;
    // 不走 setSkin：它会把强制值写进本地存储，解锁后就再也回不到用户原来的选择。
    applyPreferences("evo", state.mode, state.language);
    usePreferencesStore.setState({ skin: "evo", resolvedMode: resolveMode(state.mode) });
    return;
  }

  const usableSkin = (skin: string): skin is Skin =>
    ALL_SKINS.some((item) => item.value === skin) && !disabled.has(skin) && skinAccessible(skin);

  // 有存储皮肤但用户没亲手选过（旧菜单缺皮肤行 / 首屏默认写入的存量）：
  // 视同没选，后台默认主题接管——否则老域名被污染一次，默认主题永远追不上。
  if (!initial.picked && usableSkin(settings.defaultSkin)) {
    if (settings.defaultSkin !== state.skin) state.setSkin(settings.defaultSkin);
    return;
  }

  if (!initial.hasSkin) {
    const wanted: Skin = usableSkin(settings.defaultSkin)
      ? settings.defaultSkin
      : isEvoHost()
        ? "evo"
        : initial.skin;
    if (wanted !== state.skin) state.setSkin(wanted);
    return;
  }

  if (disabled.has(state.skin) || !skinAccessible(state.skin)) {
    const fallback: Skin = usableSkin(settings.defaultSkin)
      ? settings.defaultSkin
      : (SKINS[0]?.value ?? "evo");
    state.setSkin(fallback);
  }
}

if (typeof window !== "undefined" && window.matchMedia) {
  const media = window.matchMedia("(prefers-color-scheme: light)");
  const onChange = () => {
    // 后台钉死暗色（见 AdminApp useAdminDarkMode）：人在 /admin 时系统切浅色
    // 不跟——否则运营到一半系统翻白，后台会闪一帧。
    if (window.location.pathname.startsWith("/admin")) return;
    const { skin, mode, language } = usePreferencesStore.getState();
    if (mode === "system") {
      applyPreferences(skin, mode, language);
      usePreferencesStore.setState({ resolvedMode: resolveMode(mode) });
    }
  };
  media.addEventListener("change", onChange);
}
