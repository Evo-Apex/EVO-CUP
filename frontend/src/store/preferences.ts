import { create } from "zustand";

export type Skin = "apex" | "ember" | "evo";
export type ThemeMode = "system" | "dark" | "light";
export type ResolvedMode = "dark" | "light";
export type Language = "zh-CN" | "en-US" | "ja-JP" | "ko-KR" | "es-ES" | "pt-BR" | "fr-FR" | "de-DE";

const STORAGE_KEY = "apexnexus.preferences";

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
const ALL_SKINS: SkinOption[] = [
  { value: "apex", label: "ALGS 全球系列", hint: "红橙黑撞色 · 转播 HUD" },
  { value: "ember", label: "余烬缎带", hint: "暖黑舞台 · 鎏金紫红" },
  { value: "evo", label: "EVO 三平面", hint: "黑白蓝 · 0 圆角斜切" },
];

/**
 * 判断当前站点是不是 EVO 品牌分站（evo.apexcup.xyz / evo-apexcup.xyz / apexcup-evo.xyz）。
 *
 * 只看 hostname 的标签，不看路径：
 *  - 首段精确等于 `evo` → evo.apexcup.xyz
 *  - 首段以 `evo-` 开头 → evo-apexcup.xyz（DNS 标签里不能带点，子品牌只能用连字符）
 *  - 任意一段以 `-evo` 结尾 → apexcup-evo.xyz
 *
 * 本地开发一律不算：127.0.0.1 / localhost / *.localhost 天天在跑，自动切皮会把开发者
 * 自己选好的皮肤顶掉，调试时看到的永远是 EVO。裸 IP 也直接排除，避免误判。
 */
export function isEvoHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname.toLowerCase();
  if (host.length === 0) return false;
  // IPv6 字面量（含 ::1）：带冒号，不可能是分站域名
  if (host.includes(":")) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;

  const labels = host.split(".");
  // 显式标上 undefined：host 可能只剩一个标签，首段也不一定存在
  const first: string | undefined = labels[0];
  // 纯数字首段 = IPv4（127.0.0.1 / 192.168.x.x），不参与任何规则
  if (first === undefined || /^\d+$/.test(first)) return false;

  if (first === "evo" || first.startsWith("evo-")) return true;
  return labels.some((label) => label.endsWith("-evo"));
}

/**
 * 当前域名是否 EVO 分站。hostname 在 SPA 生命周期里不会变，模块加载时算一次就够，
 * 别放进 render 里反复读 location。
 */
export const EVO_HOST = isEvoHost();

/**
 * 皮肤切换器里可见的皮肤。
 *
 * EVO 分站只留 EVO：域名和主题必须是同一套。否则用户切回 apex 之后，
 * 地址栏是 evo.* 而界面还是 ALGS，截图和分享出去全是错位的品牌。
 */
export const SKINS: SkinOption[] = EVO_HOST
  ? ALL_SKINS.filter((item) => item.value === "evo")
  : ALL_SKINS;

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
}

function readStored(): StoredPreferences {
  const fallback: StoredPreferences = {
    // 全新浏览器 + EVO 分站 = 直接进 EVO；普通域名还是主皮肤 ALGS
    skin: EVO_HOST ? "evo" : "apex",
    mode: "system",
    language: "zh-CN",
    hasSkin: false,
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
    };
  } catch {
    return fallback;
  }
}

const initial = readStored();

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
      // EVO 分站锁死皮肤：切换器里只列了 EVO，这里再挡一层 /apex/* 之类的直达链接，
      // 免得「域名是 EVO、主题却是 ALGS」这种半吊子状态。
      if (EVO_HOST && skin !== "evo") return;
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
 * EVO 分站首次访问（本地还没有皮肤偏好）：当场按 EVO 落盘。
 *
 * 走 setSkin 而不是直接写 localStorage，是为了顺便把 data-skin 应用到 <html>——
 * 否则首屏会先闪一下默认皮肤，再跳到 EVO。
 * 已经选过皮肤的人（哪怕选的是 apex）一律不覆盖：域名只给默认值，不是强制值。
 */
if (EVO_HOST && !initial.hasSkin) {
  try {
    usePreferencesStore.getState().setSkin("evo");
  } catch {
    // 隐私模式 / 禁用存储：写不进去也不影响首屏，initial.skin 本来就已经是 evo
  }
}

if (typeof window !== "undefined" && window.matchMedia) {
  const media = window.matchMedia("(prefers-color-scheme: light)");
  const onChange = () => {
    const { skin, mode, language } = usePreferencesStore.getState();
    if (mode === "system") {
      applyPreferences(skin, mode, language);
      usePreferencesStore.setState({ resolvedMode: resolveMode(mode) });
    }
  };
  media.addEventListener("change", onChange);
}
