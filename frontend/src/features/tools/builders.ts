/**
 * Apex 工具箱 · 纯函数生成器
 * 这里只做字符串拼装，不碰 DOM、不发请求，方便被面板 useMemo 直接消费。
 */

import {
  ANTIALIAS_OPTIONS,
  DETAIL_OPTIONS,
  LAUNCH_OPTIONS,
  TEXTURE_OPTIONS,
  type VideoState,
} from "./data";

function settingLine(key: string, value: string) {
  return `\t"${key}"\t\t"${value}"`;
}

export interface BuiltConfig {
  text: string;
  /** 生成时附带的换算说明，UI 里做小字提示 */
  meta: { fovScale: string; gamma: string; antialias: string; texture: string; detail: string };
}

/**
 * 生成 videoconfig.txt 风格文本。
 * 顶部以 ; 开头的行是说明，真正覆盖游戏文件前请删掉（见返回值 meta 之外的提示）。
 */
export function buildVideoConfig(state: VideoState, generatedAt: string): BuiltConfig {
  const [width, height] = state.resolution.split("x");
  const aa = ANTIALIAS_OPTIONS.find((item) => item.value === state.antiAlias) ?? ANTIALIAS_OPTIONS[0];
  const texture =
    TEXTURE_OPTIONS.find((item) => item.value === state.texture) ??
    TEXTURE_OPTIONS[TEXTURE_OPTIONS.length - 1];
  const detail = DETAIL_OPTIONS.find((item) => item.value === state.modelDetail) ?? DETAIL_OPTIONS[0];

  const fovScale = (state.fov / 70).toFixed(3);
  const gamma = (0.5 + state.brightness / 200).toFixed(3);

  const rows: [string, string][] = [
    ["setting.fullscreen", "1"],
    ["setting.nowindowborder", "1"],
    ["setting.defaultres", width],
    ["setting.defaultresheight", height],
    ["setting.aspectratemode", "0"],
    ["setting.videomode", "2"],
    ["setting.fps_max", String(state.fpsMax)],
    ["setting.mat_antialias", String(aa.msaa)],
    ["setting.tsaa", aa.tsaa ? "1" : "0"],
    ["setting.mat_forceaniso", String(texture.aniso)],
    ["setting.mat_picmip", String(texture.picmip)],
    ["setting.stream_memory", "0"],
    ["setting.mat_vsync", state.vsync ? "1" : "0"],
    ["setting.gamma", gamma],
    ["setting.cl_fovScale", fovScale],
    ["setting.model_detail", String(detail.level)],
  ];

  const header = [
    "; ApexNexus 工具箱 · 画质配置参考模板",
    "; 键名与取值按社区整理，不是官方导出文件；覆盖前请先备份原 videoconfig.txt",
    `; 生成时间：${generatedAt}`,
    `; 分辨率 ${width}×${height} · FOV ${state.fov} · 帧率上限 ${state.fpsMax}`,
    `; 抗锯齿 ${aa.label} · 纹理 ${texture.label} · 模型细节 ${detail.label}`,
    "; 覆盖游戏文件前，请删除所有以 ; 开头的说明行",
  ];

  const body = [
    '"VideoConfig"',
    "{",
    ...rows.map(([key, value]) => settingLine(key, value)),
    "}",
    "",
  ];

  return {
    text: [...header, "", ...body].join("\n"),
    meta: {
      fovScale,
      gamma,
      antialias: aa.label,
      texture: texture.label,
      detail: detail.label,
    },
  };
}

/** 按 LAUNCH_OPTIONS 的数组顺序拼接，保证每次生成的命令行顺序稳定、便于 diff。 */
export function buildLaunchCommand(
  enabled: Record<string, boolean>,
  values: Record<string, number>,
): string {
  const parts: string[] = [];
  for (const option of LAUNCH_OPTIONS) {
    if (!enabled[option.id]) continue;
    if (option.value) {
      const raw = values[option.id] ?? option.value.def;
      const clamped = Math.min(option.value.max, Math.max(option.value.min, Math.round(raw)));
      parts.push(`${option.arg} ${clamped}`);
    } else {
      parts.push(option.arg);
    }
  }
  return parts.join(" ");
}

/** 工单草稿：把 EA ID 填到固定模板里，方便整段复制粘贴。 */
export function buildAppealDraft(eaId: string): string {
  const id = eaId.trim() || "<填写你的 EA ID>";
  return [
    "【Apex 封禁申诉 · 工单草稿】",
    `EA ID：${id}`,
    "平台：PC（Steam / EA App）／主机（自行修改）",
    "问题类型：账号封禁 / 设备封禁 / 临时限制（保留实际那一项）",
    "封禁通知时间：<填写邮件或站内信时间>",
    "",
    "诉求：",
    "1. 请复核该账号的封禁记录与判定依据；",
    "2. 若判定有误，申请恢复账号并清除关联设备限制。",
    "",
    "补充材料：",
    "- 近期对局录像 / 截图（能证明无第三方软件）；",
    "- 硬件与外设清单（用于排除驱动误判）；",
    "- 常用登录地区与时区。",
    "",
    "备注：本模板由 ApexNexus 工具箱生成，仅作填写参考；最终处理与结论一律以 EA 官方回复为准。",
  ].join("\n");
}

/** 拿去 EA 帮助中心搜索框里粘的关键词（官方没有带参数的查询地址，所以只给可复制的检索串）。 */
export function buildSearchQuery(eaId: string): string {
  const id = eaId.trim();
  return id ? `${id} banned appeal Apex` : "Apex banned appeal";
}
