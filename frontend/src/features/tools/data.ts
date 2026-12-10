/**
 * Apex 工具箱 · 静态数据层
 *
 * 这里的所有数据都是「人工整理 + 口算参考值」：
 *   · 不请求任何后端接口，也不代表 EA / Respawn 的实时数据；
 *   · 面板里统一挂 <StaticNote>，避免被误读成官方实时接口；
 *   · 数值只保证「相对关系」靠谱（谁快谁慢、谁吃弹药），绝对值随版本浮动。
 */

export const STATIC_REFERENCE_NOTE =
  "本模块数据为静态整理参考，不连接任何实时接口；数值、格式与规则以游戏内和 EA 官方公告为准。";

/* ==========================================================================
 * 1. 武器数据库
 * ========================================================================== */

export type WeaponCategory = "ar" | "smg" | "lmg" | "marksman" | "sniper" | "shotgun" | "pistol";

export type WeaponTier = "S" | "A" | "B";

export interface Weapon {
  id: string;
  /** 名称 */
  name: string;
  /** 类型 */
  category: WeaponCategory;
  /** 弹药 */
  ammo: string;
  /** 单发躯干伤害（霰弹为整发合计） */
  damage: number;
  /** 单发头部伤害 */
  headshot: number;
  /** 射速 RPM */
  fireRate: number;
  /** 弹匣容量，0 表示无弹匣（过热机制） */
  mag: number;
  /** 评价 */
  verdict: string;
  tier: WeaponTier;
  /** 霰弹枪弹丸数 */
  pellet?: number;
  /** 附加备注 */
  note?: string;
}

export const WEAPON_CATEGORY_LABELS: Record<WeaponCategory, string> = {
  ar: "突击步枪",
  smg: "冲锋枪",
  lmg: "轻机枪",
  marksman: "精确射手",
  sniper: "狙击枪",
  shotgun: "霰弹枪",
  pistol: "手枪",
};

export const WEAPON_CATEGORY_FILTERS: { value: WeaponCategory | "all"; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "ar", label: "突击步枪" },
  { value: "smg", label: "冲锋枪" },
  { value: "lmg", label: "轻机枪" },
  { value: "marksman", label: "精确射手" },
  { value: "sniper", label: "狙击枪" },
  { value: "shotgun", label: "霰弹枪" },
  { value: "pistol", label: "手枪" },
];

export const WEAPONS: Weapon[] = [
  {
    id: "r301",
    name: "R-301 卡宾枪",
    category: "ar",
    ammo: "轻型",
    damage: 14,
    headshot: 22,
    fireRate: 810,
    mag: 18,
    tier: "A",
    verdict: "全能教科书：后坐小、弹速稳、配件成型后几乎无短板，新号到顶猎都能用。",
    note: "弹匣 18 / 24 / 30 三档配件，缺弹扩时优先补。",
  },
  {
    id: "flatline",
    name: "Flatline",
    category: "ar",
    ammo: "重型",
    damage: 19,
    headshot: 30,
    fireRate: 600,
    mag: 20,
    tier: "S",
    verdict: "单发伤害换射速，腰射命中率高，近中距离不带镜也能打，压枪门槛低。",
    note: "重型弹药消耗快，建议搭配轻型枪错开弹药。",
  },
  {
    id: "hemlok",
    name: "Hemlok",
    category: "ar",
    ammo: "重型",
    damage: 20,
    headshot: 28,
    fireRate: 480,
    mag: 18,
    tier: "B",
    verdict: "三连发节奏枪，中距离抽头很赚，但节奏一旦乱掉容错很低。",
    note: "可以切单发模式做精确射击，适合信息位。",
  },
  {
    id: "nemesis",
    name: "Nemesis",
    category: "ar",
    ammo: "能量",
    damage: 17,
    headshot: 26,
    fireRate: 620,
    mag: 20,
    tier: "A",
    verdict: "蓄力越久越准越快，连续压制时几乎不需要控后坐，中距离非常舒服。",
    note: "蓄力条打满再开火，别一直点射浪费机制。",
  },
  {
    id: "volt",
    name: "Volt",
    category: "smg",
    ammo: "能量",
    damage: 15,
    headshot: 22,
    fireRate: 720,
    mag: 19,
    tier: "A",
    verdict: "能量冲锋枪，后坐几乎为零，近中距离万金油，子弹比 R-99 省。",
  },
  {
    id: "r99",
    name: "R-99",
    category: "smg",
    ammo: "轻型",
    damage: 11,
    headshot: 17,
    fireRate: 1080,
    mag: 20,
    tier: "A",
    verdict: "贴脸爆发之王，一梭子能直接破甲带走；代价是子弹消耗与备弹压力最大。",
    note: "没扩弹匣时尽量别用来打中距离。",
  },
  {
    id: "car",
    name: "CAR",
    category: "smg",
    ammo: "轻型 / 重型",
    damage: 13,
    headshot: 20,
    fireRate: 780,
    mag: 20,
    tier: "S",
    verdict: "双弹药兼容，落地捡到什么弹药都能喂，排位里最省心的过渡枪。",
    note: "同队一轻一重时，CAR 可以随时切换弹药口径。",
  },
  {
    id: "alternator",
    name: "Alternator",
    category: "smg",
    ammo: "轻型",
    damage: 13,
    headshot: 20,
    fireRate: 600,
    mag: 19,
    tier: "B",
    verdict: "射速慢但极稳，腰射散步小，新手最容易打出稳定伤害的冲锋枪。",
  },
  {
    id: "devotion",
    name: "Devotion",
    category: "lmg",
    ammo: "能量",
    damage: 17,
    headshot: 24,
    fireRate: 900,
    mag: 44,
    tier: "A",
    verdict: "预热完成后撕碎一切，但预热期是最大破口：先找掩体再开枪。",
    note: "射速会随持续射击爬升，标注的是满预热上限。",
  },
  {
    id: "spitfire",
    name: "Spitfire",
    category: "lmg",
    ammo: "重型",
    damage: 18,
    headshot: 26,
    fireRate: 600,
    mag: 55,
    tier: "B",
    verdict: "弹药库式压制，55 发不用换弹的威慑力在混战里非常好用，机动性差是硬伤。",
  },
  {
    id: "lstar",
    name: "L-STAR",
    category: "lmg",
    ammo: "能量",
    damage: 18,
    headshot: 26,
    fireRate: 720,
    mag: 0,
    tier: "B",
    verdict: "不用换弹，只看过热条：会控温的人能一直输出，不会控温的人打到一半就得躲。",
    note: "无弹匣，热量打满后强制冷却，节奏比容量更重要。",
  },
  {
    id: "wingman",
    name: "Wingman",
    category: "pistol",
    ammo: "重型",
    damage: 45,
    headshot: 90,
    fireRate: 150,
    mag: 6,
    tier: "S",
    verdict: "一发换一个身位，吃手感也吃准度：打身体也能两三枪带走，打头直接终结。",
    note: "六发弹巢，容错全在手感上；扩弹匣后 8 发质变。",
  },
  {
    id: "re45",
    name: "RE-45",
    category: "pistol",
    ammo: "轻型",
    damage: 12,
    headshot: 18,
    fireRate: 900,
    mag: 16,
    tier: "B",
    verdict: "落地最容易打出伤害的副枪，射速高、切换快，收残血很好用。",
  },
  {
    id: "peacekeeper",
    name: "Peacekeeper",
    category: "shotgun",
    ammo: "霰弹",
    damage: 99,
    headshot: 110,
    fireRate: 65,
    mag: 5,
    pellet: 9,
    tier: "A",
    verdict: "口径即正义：贴脸打头能一枪带走，收束器让中距离也有威胁。",
    note: "9 颗弹丸，每颗 11 点；打不满是常态，先练收束时机。",
  },
  {
    id: "eva8",
    name: "EVA-8",
    category: "shotgun",
    ammo: "霰弹",
    damage: 56,
    headshot: 63,
    fireRate: 120,
    mag: 8,
    pellet: 8,
    tier: "B",
    verdict: "自动霰弹，跟枪走位优先：打不中不是伤害问题，是身法问题。",
    note: "8 颗弹丸，每颗 7 点；弹匣大，适合边打边撤。",
  },
  {
    id: "mastiff",
    name: "Mastiff",
    category: "shotgun",
    ammo: "霰弹",
    damage: 88,
    headshot: 99,
    fireRate: 60,
    mag: 5,
    pellet: 8,
    tier: "A",
    verdict: "散射窄、单发高，隔门与转角的第一枪威慑力最强。",
    note: "8 颗弹丸，每颗 11 点；距离拉开后衰减明显。",
  },
  {
    id: "sentinel",
    name: "Sentinel",
    category: "sniper",
    ammo: "狙击",
    damage: 70,
    headshot: 140,
    fireRate: 40,
    mag: 4,
    tier: "A",
    verdict: "可蓄力破甲，一枪打掉紫甲的心理压力极大，信息位狙击首选。",
    note: "蓄力后伤害与破甲能力提升，蓄力时移动会中断。",
  },
  {
    id: "longbow",
    name: "Longbow",
    category: "sniper",
    ammo: "狙击",
    damage: 55,
    headshot: 110,
    fireRate: 78,
    mag: 6,
    tier: "A",
    verdict: "稳、快、容错高，中远距离通用狙，抽头两枪带走蓝甲。",
  },
  {
    id: "kraber",
    name: "Kraber",
    category: "sniper",
    ammo: "狙击",
    damage: 145,
    headshot: 290,
    fireRate: 30,
    mag: 4,
    tier: "S",
    verdict: "空投狙，一枪一个；拿到手就是在替全队改写交战距离。",
    note: "空投专属，弹药无法补给，每一发都要算。",
  },
  {
    id: "g7",
    name: "G7 Scout",
    category: "marksman",
    ammo: "轻型",
    damage: 36,
    headshot: 54,
    fireRate: 240,
    mag: 12,
    tier: "B",
    verdict: "中距离点射消耗血线，配合冲锋枪做「远抽近打」的经典组合。",
  },
];

/* ==========================================================================
 * 2. 画质与配置（videoconfig.txt 参考模板）
 * ========================================================================== */

export type AntiAliasValue = "off" | "tsaa" | "msaa2" | "msaa4" | "msaa8";
export type TextureValue = "min" | "low" | "mid" | "high" | "ultra";
export type DetailValue = "min" | "low" | "mid" | "high";

export interface ResolutionOption {
  value: string;
  label: string;
  ratio: string;
  hint?: string;
}

export const RESOLUTIONS: ResolutionOption[] = [
  { value: "1280x720", label: "1280 × 720", ratio: "16:9", hint: "极限帧率" },
  { value: "1600x900", label: "1600 × 900", ratio: "16:9", hint: "低配友好" },
  { value: "1920x1080", label: "1920 × 1080", ratio: "16:9", hint: "职业与大众共识" },
  { value: "2560x1440", label: "2560 × 1440", ratio: "16:9", hint: "清晰度优先" },
  { value: "3440x1440", label: "3440 × 1440", ratio: "21:9", hint: "带鱼屏" },
  { value: "3840x2160", label: "3840 × 2160", ratio: "16:9", hint: "4K，吃显卡" },
];

export interface AntiAliasOption {
  value: AntiAliasValue;
  label: string;
  desc: string;
  msaa: number;
  tsaa: boolean;
}

export const ANTIALIAS_OPTIONS: AntiAliasOption[] = [
  { value: "off", label: "关闭", desc: "最省显卡，边缘有锯齿", msaa: 0, tsaa: false },
  { value: "tsaa", label: "TSAA", desc: "时间抗锯齿，性价比最高", msaa: 0, tsaa: true },
  { value: "msaa2", label: "MSAA 2x", desc: "轻量多重采样", msaa: 2, tsaa: false },
  { value: "msaa4", label: "MSAA 4x", desc: "画质与开销均衡", msaa: 4, tsaa: false },
  { value: "msaa8", label: "MSAA 8x", desc: "最干净，也最贵", msaa: 8, tsaa: false },
];

export interface TextureOption {
  value: TextureValue;
  label: string;
  desc: string;
  picmip: number;
  aniso: number;
}

export const TEXTURE_OPTIONS: TextureOption[] = [
  { value: "min", label: "最低", desc: "贴图糊，换来显存与帧率", picmip: 3, aniso: 1 },
  { value: "low", label: "低", desc: "远景识别够用", picmip: 2, aniso: 2 },
  { value: "mid", label: "中", desc: "默认档，平衡点", picmip: 1, aniso: 8 },
  { value: "high", label: "高", desc: "地面纹理清晰", picmip: 0, aniso: 16 },
  { value: "ultra", label: "最高", desc: "细节拉满，吃显存", picmip: 0, aniso: 16 },
];

export interface DetailOption {
  value: DetailValue;
  label: string;
  desc: string;
  level: number;
}

export const DETAIL_OPTIONS: DetailOption[] = [
  { value: "min", label: "最低", desc: "模型粗糙，远处敌人更明显", level: 0 },
  { value: "low", label: "低", desc: "减少模型细节", level: 1 },
  { value: "mid", label: "中", desc: "默认", level: 2 },
  { value: "high", label: "高", desc: "模型与阴影更细", level: 3 },
];

export interface VideoState {
  /** 分辨率 */
  resolution: string;
  /** 视野 FOV（游戏内滑块 70–110） */
  fov: number;
  /** 亮度 0–100 */
  brightness: number;
  /** 帧率上限 */
  fpsMax: number;
  /** 抗锯齿 */
  antiAlias: AntiAliasValue;
  /** 纹理质量 */
  texture: TextureValue;
  /** 垂直同步 */
  vsync: boolean;
  /** 模型细节 */
  modelDetail: DetailValue;
}

export const VIDEO_PRESETS: { id: string; name: string; hint: string; state: VideoState }[] = [
  {
    id: "comp",
    name: "竞技低延迟",
    hint: "帧率优先，纹理与抗锯齿压到最低",
    state: {
      resolution: "1920x1080",
      fov: 104,
      brightness: 55,
      fpsMax: 240,
      antiAlias: "off",
      texture: "low",
      vsync: false,
      modelDetail: "low",
    },
  },
  {
    id: "balanced",
    name: "平衡",
    hint: "默认推荐：能看清远处，又不浪费帧",
    state: {
      resolution: "1920x1080",
      fov: 100,
      brightness: 62,
      fpsMax: 144,
      antiAlias: "tsaa",
      texture: "mid",
      vsync: false,
      modelDetail: "mid",
    },
  },
  {
    id: "quality",
    name: "画质优先",
    hint: "单机观感与直播录制用",
    state: {
      resolution: "2560x1440",
      fov: 96,
      brightness: 68,
      fpsMax: 120,
      antiAlias: "msaa4",
      texture: "high",
      vsync: true,
      modelDetail: "high",
    },
  },
];

/** videoconfig.txt 在 Windows 下的常规位置（说明用，不参与生成） */
export const VIDEOCONFIG_PATH = "%USERPROFILE%\\Saved Games\\Respawn\\Apex\\local\\videoconfig.txt";

export const FPS_OPTIONS = [60, 75, 120, 144, 165, 190, 240, 300];

/* ==========================================================================
 * 3. 启动项
 * ========================================================================== */

export type LaunchGroup = "performance" | "video" | "system" | "debug";

export interface LaunchOption {
  id: string;
  /** 参数本体（数字型参数不带值） */
  arg: string;
  label: string;
  desc: string;
  group: LaunchGroup;
  /** 需要附带数值时填写 */
  value?: { min: number; max: number; step: number; def: number; unit?: string };
  /** 有争议 / 可能反效果的参数 */
  risky?: boolean;
  defaultOn?: boolean;
}

export const LAUNCH_GROUP_LABELS: Record<LaunchGroup, string> = {
  performance: "性能与帧率",
  video: "画面与窗口",
  system: "系统与输入",
  debug: "调试（谨慎）",
};

/** 数组顺序 = 生成命令行时的拼接顺序 */
export const LAUNCH_OPTIONS: LaunchOption[] = [
  {
    id: "novid",
    arg: "-novid",
    label: "跳过开场动画",
    desc: "省掉启动时的 logo 动画，进游戏更快，几乎无副作用。",
    group: "video",
    defaultOn: true,
  },
  {
    id: "high",
    arg: "-high",
    label: "提高进程优先级",
    desc: "让游戏以高优先级运行，后台软件多时更少掉帧。",
    group: "performance",
    defaultOn: true,
  },
  {
    id: "freq",
    arg: "-freq",
    label: "锁定刷新率",
    desc: "按显示器实际刷新率写死，避免游戏自动识别错误。",
    group: "performance",
    value: { min: 60, max: 360, step: 1, def: 144, unit: "Hz" },
  },
  {
    id: "fpsmax",
    arg: "+fps_max",
    label: "帧率上限",
    desc: "限帧能降低发热与功耗，让帧时间更稳；竞技一般略高于刷新率。",
    group: "performance",
    value: { min: 30, max: 300, step: 1, def: 190, unit: "fps" },
    defaultOn: true,
  },
  {
    id: "novsync",
    arg: "-forcenovsync",
    label: "强制关闭垂直同步",
    desc: "降低输入延迟，画面可能出现撕裂。",
    group: "performance",
  },
  {
    id: "dx12",
    arg: "-dx12",
    label: "DX12 渲染后端",
    desc: "部分机型帧率更高，也有机器反而卡顿或闪退；先小局试再长期用。",
    group: "performance",
    risky: true,
  },
  {
    id: "windowed",
    arg: "-windowed",
    label: "窗口化启动",
    desc: "排障时用：启动即窗口，方便切换多任务。",
    group: "video",
  },
  {
    id: "res",
    arg: "-w",
    label: "自定义宽度",
    desc: "配合窗口化使用；同时需要设置高度。",
    group: "video",
    value: { min: 640, max: 3840, step: 1, def: 1920, unit: "px" },
  },
  {
    id: "resheight",
    arg: "-h",
    label: "自定义高度",
    desc: "与宽度成对使用，比例错误会导致黑边或拉伸。",
    group: "video",
    value: { min: 480, max: 2160, step: 1, def: 1080, unit: "px" },
  },
  {
    id: "nojoy",
    arg: "-nojoy",
    label: "禁用摇杆 / 手柄",
    desc: "只用键鼠时关闭手柄轮询，减少输入干扰。",
    group: "system",
  },
  {
    id: "preload",
    arg: "-preload",
    label: "预加载资源",
    desc: "把常用资源提前读进内存，减少进场卡顿；内存小时慎重。",
    group: "system",
  },
  {
    id: "threads",
    arg: "-threads",
    label: "指定线程数",
    desc: "手动指定渲染线程数，仅在自动调度异常时尝试。",
    group: "system",
    value: { min: 2, max: 32, step: 1, def: 8, unit: "线程" },
    risky: true,
  },
  {
    id: "console",
    arg: "-console",
    label: "开启开发者控制台",
    desc: "允许调出控制台查看日志与指令，排障用。",
    group: "debug",
  },
  {
    id: "dev",
    arg: "-dev",
    label: "开发者模式",
    desc: "官方明确不建议在正式对局使用，可能影响反作弊判定，仅做本地测试。",
    group: "debug",
    risky: true,
  },
];

export const LAUNCH_DEFAULT_ENABLED: Record<string, boolean> = Object.fromEntries(
  LAUNCH_OPTIONS.map((option) => [option.id, Boolean(option.defaultOn)]),
);

export const LAUNCH_DEFAULT_VALUES: Record<string, number> = Object.fromEntries(
  LAUNCH_OPTIONS.filter((option) => option.value).map((option) => [option.id, option.value!.def]),
);

export const LAUNCH_PRESETS: { id: string; name: string; hint: string; enabled: Record<string, boolean> }[] = [
  {
    id: "comp",
    name: "竞技",
    hint: "-novid -high +fps_max 240 -forcenovsync",
    enabled: { novid: true, high: true, fpsmax: true, novsync: true },
  },
  {
    id: "steady",
    name: "稳定",
    hint: "-novid -high -freq 144",
    enabled: { novid: true, high: true, freq: true },
  },
  {
    id: "debug",
    name: "排障",
    hint: "-novid -windowed -console",
    enabled: { novid: true, windowed: true, console: true },
  },
];

/* ==========================================================================
 * 4. 封禁追踪
 * ========================================================================== */

export const OFFICIAL_LINKS = {
  eaHelp: "https://help.ea.com/",
  serviceStatus: "https://www.ea.com/service-status",
  apexNews: "https://www.ea.com/games/apex-legends/apex-legends/news",
  userAgreement: "https://www.ea.com/legal/user-agreement",
  playApex: "https://x.com/PlayApex",
  respawn: "https://x.com/Respawn",
} as const;

export const COMMUNITY_LINKS = {
  reddit: "https://www.reddit.com/r/apexlegends/",
  apexStatus: "https://apexlegendsstatus.com/",
  tracker: "https://apex.tracker.gg/apex",
} as const;

export interface BanNotice {
  id: string;
  date: string;
  title: string;
  tag: "反作弊" | "封禁" | "误封复核" | "政策";
  summary: string;
  sourceName: string;
  href: string;
  official: boolean;
}

/**
 * 静态整理条目：用于演示「公告流」的呈现方式。
 * 标题与日期均为示例占位，不指向任何真实公告编号。
 */
export const BAN_NOTICES: BanNotice[] = [
  {
    id: "n1",
    date: "2026-11-28",
    title: "赛季中期反作弊清扫（示例条目）",
    tag: "反作弊",
    summary: "集中处理第三方软件与宏脚本，公告口径通常是「批量永封 + 硬件封禁」。",
    sourceName: "EA 官方公告",
    href: OFFICIAL_LINKS.apexNews,
    official: true,
  },
  {
    id: "n2",
    date: "2026-11-19",
    title: "封禁申诉复核窗口（示例条目）",
    tag: "误封复核",
    summary: "误封反馈集中期，官方一般要求带 EA ID、平台、封禁邮件时间与对局录像。",
    sourceName: "EA 帮助中心",
    href: OFFICIAL_LINKS.eaHelp,
    official: true,
  },
  {
    id: "n3",
    date: "2026-11-08",
    title: "共享账号与代练连带封禁（示例条目）",
    tag: "封禁",
    summary: "账号共享、代练、买号多数按用户协议处理，申诉成功率低，别把希望寄托在找回上。",
    sourceName: "EA 用户协议",
    href: OFFICIAL_LINKS.userAgreement,
    official: true,
  },
  {
    id: "n4",
    date: "2026-10-30",
    title: "恶意举报与刷分处罚（示例条目）",
    tag: "封禁",
    summary: "组队刷分、恶意挂机、跨区恶意撞车等行为同样计入处罚范围。",
    sourceName: "Respawn 官方",
    href: OFFICIAL_LINKS.respawn,
    official: true,
  },
  {
    id: "n5",
    date: "2026-10-21",
    title: "社区误封汇总帖（示例条目）",
    tag: "误封复核",
    summary: "社区自发汇总误封案例，只能作为参考线索，结论一律以 EA 工单回复为准。",
    sourceName: "Reddit r/apexlegends",
    href: COMMUNITY_LINKS.reddit,
    official: false,
  },
  {
    id: "n6",
    date: "2026-10-12",
    title: "反作弊系统版本更新说明（示例条目）",
    tag: "政策",
    summary: "反作弊内核升级后，部分老驱动与录屏软件可能被误判，建议先更新驱动再申诉。",
    sourceName: "EA 官方公告",
    href: OFFICIAL_LINKS.apexNews,
    official: true,
  },
];

export const APPEAL_STEPS: { title: string; desc: string }[] = [
  {
    title: "先确认封禁类型",
    desc: "登录 EA 账号中心看邮件与站内信：是「账号封禁」「设备封禁」还是「临时限制」，三类申诉路径不同。",
  },
  {
    title: "整理证据",
    desc: "EA ID、平台（Steam / EA App / 主机）、封禁邮件时间、对局录像或截图，一次提交齐全，避免反复补件。",
  },
  {
    title: "走官方工单",
    desc: "在 EA 帮助中心搜索「Banned / 封禁」提交工单，不要相信任何「代申诉」收费服务。",
  },
  {
    title: "耐心等待回复",
    desc: "工单排队通常以天计；重复开单会被合并，反而拖慢处理。",
  },
];

/* ==========================================================================
 * 5. 地图与服务器
 * ========================================================================== */

export interface ServerRegion {
  id: string;
  city: string;
  /** 大区 */
  area: string;
  /** 建议目标 ping（该区域本地玩家的理想值，非实测） */
  targetPing: number;
  /** 适合谁 */
  audience: string;
  note: string;
}

export const SERVER_REGIONS: ServerRegion[] = [
  {
    id: "virginia",
    city: "Virginia",
    area: "北美东部",
    targetPing: 45,
    audience: "美东 / 加拿大东部",
    note: "北美人数池最大，排位与匹配速度最稳。",
  },
  {
    id: "oregon",
    city: "Oregon",
    area: "北美西部",
    targetPing: 45,
    audience: "美西 / 跨太平洋线路",
    note: "西海岸主力服，部分亚洲线路会经此中转。",
  },
  {
    id: "dallas",
    city: "Dallas",
    area: "北美中部",
    targetPing: 45,
    audience: "美中 / 东西两岸折中",
    note: "两端都能玩，适合混合时区的固定车队。",
  },
  {
    id: "frankfurt",
    city: "Frankfurt",
    area: "欧洲西部",
    targetPing: 35,
    audience: "西欧 / 中欧",
    note: "欧服排位主池，英语沟通队伍多。",
  },
  {
    id: "amsterdam",
    city: "Amsterdam",
    area: "欧洲北部",
    targetPing: 35,
    audience: "北欧 / 荷比卢",
    note: "深夜仍有局，北欧玩家延迟更低。",
  },
  {
    id: "tokyo",
    city: "Tokyo",
    area: "亚太东北",
    targetPing: 30,
    audience: "日本 / 东亚",
    note: "东亚低延迟首选，日服节奏偏快、推进积极。",
  },
  {
    id: "singapore",
    city: "Singapore",
    area: "亚太东南",
    targetPing: 55,
    audience: "港台 / 东南亚",
    note: "混排池人多，跨区延迟差异大，进服前先看 ping。",
  },
  {
    id: "sydney",
    city: "Sydney",
    area: "亚太南部",
    targetPing: 45,
    audience: "澳新",
    note: "本地池偏小，非高峰时段匹配会明显变慢。",
  },
  {
    id: "saopaulo",
    city: "São Paulo",
    area: "南美东部",
    targetPing: 45,
    audience: "巴西 / 南美",
    note: "南美主池，跨洋连接延迟极高，不建议远程硬连。",
  },
];

export const SERVER_TIPS: string[] = [
  "进游戏大厅后看右下角的「数据中心」列表，那就是官方内置的实时 ping，比任何第三方工具都准。",
  "组队时以队长所在区服为准，全队会被拉到同一数据中心，别让低 ping 的人迁就高 ping 的人。",
  "跨区只为了人多的时段可以接受，但超过 120 ms 的对枪体验会明显失真，排位不建议。",
];

export interface MapGuide {
  headline: string;
  tips: [string, string];
}

/** 与 lib/maps.ts 里 APEX_MAPS 的 id 对齐；这里只放「打法定性」的文字，不重复坐标数据。 */
export const MAP_GUIDES: Record<string, MapGuide> = {
  "worlds-edge": {
    headline: "高层建筑与电梯井密布，垂直交战多，抢高点比抢资源更值。",
    tips: [
      "Fragment 东西区落地即热区，适合练枪但容易被夹；求稳去 Epicenter 或 Skyhook。",
      "Harvester 与 Train Yard 的铁路线是转场主通道，注意被高地视野架枪。",
    ],
  },
  "storm-point": {
    headline: "开阔 + 高低差巨大，野生动物与跳板改变转场节奏，远程压制收益高。",
    tips: [
      "Barometer 与 Command Center 是天然高地，落地别急着冲中心。",
      "The Mill 与 Downed Beast 房区密集，适合霰弹枪与近战爆发枪。",
    ],
  },
  olympus: {
    headline: "立体载具与传送门多，转场极快，被绕后概率也最高。",
    tips: [
      "Elysium 与 Estates 高压区，注意上方载具降落点与传送门出口。",
      "Hammond Labs 内部分层复杂，进楼前先确认队伍站位，别一窝蜂挤电梯。",
    ],
  },
};

export const MAP_STATIC_NOTE =
  "地图轮换与服务器列表由官方调整，本页是静态参考；实时轮换请看游戏内大厅与 EA 官方公告。";

/* ==========================================================================
 * 页面结构
 * ========================================================================== */

export type ToolTab = "video" | "launch" | "weapons" | "bans" | "maps";

export interface ToolModuleMeta {
  value: ToolTab;
  label: string;
  desc: string;
}

export const TOOL_MODULES: ToolModuleMeta[] = [
  {
    value: "video",
    label: "画质与配置",
    desc: "分辨率 / FOV / 亮度 / 帧率 / 抗锯齿 / 纹理，实时生成 videoconfig 参考文本。",
  },
  {
    value: "launch",
    label: "启动项",
    desc: "常用启动参数勾选组合，直接生成可粘贴的命令行。",
  },
  {
    value: "weapons",
    label: "武器数据库",
    desc: "20 把常用枪的弹药、伤害、射速、弹匣与一句话评价，可搜索筛选。",
  },
  {
    value: "bans",
    label: "封禁追踪",
    desc: "按 EA ID 生成官方申诉入口与工单草稿，附静态公告时间线。",
  },
  {
    value: "maps",
    label: "地图与服务器",
    desc: "三张主流地图的落点提示与九个大区的服务器参考。",
  },
];
