import { useMemo, useState } from "react";
import { Gauge, MonitorCog, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/form";
import { cn } from "@/lib/utils";

import { buildVideoConfig } from "./builders";
import {
  ANTIALIAS_OPTIONS,
  DETAIL_OPTIONS,
  FPS_OPTIONS,
  RESOLUTIONS,
  STATIC_REFERENCE_NOTE,
  TEXTURE_OPTIONS,
  VIDEO_PRESETS,
  VIDEOCONFIG_PATH,
  type VideoState,
} from "./data";
import { Chip, CodeBlock, CopyButton, StaticNote, SubHeading, ToolPanel } from "./shared";

const DEFAULT_STATE: VideoState = VIDEO_PRESETS[1].state;

export function VideoConfigPanel() {
  const [state, setState] = useState<VideoState>(DEFAULT_STATE);

  const built = useMemo(
    () => buildVideoConfig(state, new Date().toLocaleString("zh-CN", { hour12: false })),
    [state],
  );

  const patch = (next: Partial<VideoState>) => setState((prev) => ({ ...prev, ...next }));

  const resolution = RESOLUTIONS.find((item) => item.value === state.resolution) ?? RESOLUTIONS[2];
  const [width, height] = state.resolution.split("x");
  const megapixels = ((Number(width) * Number(height)) / 1_000_000).toFixed(1);
  const activePreset = VIDEO_PRESETS.find(
    (preset) =>
      preset.state.resolution === state.resolution &&
      preset.state.antiAlias === state.antiAlias &&
      preset.state.texture === state.texture,
  );

  return (
    <div className="space-y-4">
      <StaticNote>
        {STATIC_REFERENCE_NOTE} 生成的 videoconfig 文本是「按社区口径整理的参考模板」，键名与取值可能随补丁变化，
        覆盖前务必备份原文件。
      </StaticNote>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* ---------------- 表单 ---------------- */}
        <ToolPanel
          eyebrow="VIDEO CONFIG"
          title="画质与配置"
          hint="改任意一项，右侧文本即时重算；预设只是把一组参数一次性填好。"
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setState(DEFAULT_STATE)}
              className="gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置
            </Button>
          }
        >
          <div className="space-y-4">
            {/* 预设 */}
            <div>
              <SubHeading hint={activePreset ? `当前接近「${activePreset.name}」` : "自定义参数"}>
                快速预设
              </SubHeading>
              <div className="flex flex-wrap gap-1.5">
                {VIDEO_PRESETS.map((preset) => (
                  <Chip
                    key={preset.id}
                    active={activePreset?.id === preset.id}
                    onClick={() => setState(preset.state)}
                    title={preset.hint}
                  >
                    {preset.name}
                  </Chip>
                ))}
              </div>
            </div>

            {/* 分辨率 + 帧率 */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="tools-resolution">分辨率</Label>
                <Select
                  id="tools-resolution"
                  value={state.resolution}
                  onChange={(event) => patch({ resolution: event.target.value })}
                >
                  {RESOLUTIONS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}（{item.ratio}）
                    </option>
                  ))}
                </Select>
                <p className="mt-1 font-mono text-[12px] text-muted">
                  {resolution.ratio} · {megapixels} MP
                  {resolution.hint ? ` · ${resolution.hint}` : ""}
                </p>
              </div>

              <div>
                <Label htmlFor="tools-fps">帧率上限</Label>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="tools-fps"
                    type="number"
                    min={30}
                    max={300}
                    step={1}
                    value={state.fpsMax}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      if (!Number.isFinite(next)) return;
                      patch({ fpsMax: Math.min(300, Math.max(30, Math.round(next))) });
                    }}
                  />
                  <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">fps</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {FPS_OPTIONS.map((fps) => (
                    <Chip key={fps} active={state.fpsMax === fps} onClick={() => patch({ fpsMax: fps })}>
                      {fps}
                    </Chip>
                  ))}
                </div>
              </div>
            </div>

            {/* FOV + 亮度 */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="flex items-end justify-between">
                  <Label htmlFor="tools-fov">视野 FOV</Label>
                  <span className="mb-1.5 font-mono text-xs tabular-nums text-ember">{state.fov}</span>
                </div>
                <input
                  id="tools-fov"
                  type="range"
                  min={70}
                  max={110}
                  step={1}
                  value={state.fov}
                  onChange={(event) => patch({ fov: Number(event.target.value) })}
                  className="w-full accent-ember"
                />
                <p className="mt-1 font-mono text-[12px] text-muted">
                  cl_fovScale ≈ {built.meta.fovScale} · 视野越大目标越小
                </p>
              </div>

              <div>
                <div className="flex items-end justify-between">
                  <Label htmlFor="tools-brightness">亮度</Label>
                  <span className="mb-1.5 font-mono text-xs tabular-nums text-ember">{state.brightness}</span>
                </div>
                <input
                  id="tools-brightness"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={state.brightness}
                  onChange={(event) => patch({ brightness: Number(event.target.value) })}
                  className="w-full accent-ember"
                />
                <p className="mt-1 font-mono text-[12px] text-muted">
                  gamma ≈ {built.meta.gamma} · 过高容易丢失暗部层次
                </p>
              </div>
            </div>

            {/* 抗锯齿 */}
            <div>
              <SubHeading hint={built.meta.antialias}>抗锯齿</SubHeading>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {ANTIALIAS_OPTIONS.map((option) => {
                  const active = state.antiAlias === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => patch({ antiAlias: option.value })}
                      className={cn(
                        "border px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-ember/60 bg-ember/10"
                          : "border-line/70 bg-void/40 hover:border-ember/40 hover:bg-panel-2/60",
                      )}
                    >
                      <div className={cn("font-display text-xs font-semibold", active ? "text-ember" : "text-ink")}>
                        {option.label}
                      </div>
                      <div className="mt-0.5 text-[12px] leading-snug text-muted">{option.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 纹理质量 */}
            <div>
              <SubHeading hint={built.meta.texture}>纹理质量</SubHeading>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {TEXTURE_OPTIONS.map((option) => {
                  const active = state.texture === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => patch({ texture: option.value })}
                      className={cn(
                        "border px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-ember/60 bg-ember/10"
                          : "border-line/70 bg-void/40 hover:border-ember/40 hover:bg-panel-2/60",
                      )}
                    >
                      <div className={cn("font-display text-xs font-semibold", active ? "text-ember" : "text-ink")}>
                        {option.label}
                      </div>
                      <div className="mt-0.5 text-[12px] leading-snug text-muted">{option.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 垂直同步 + 模型细节 */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="tools-model-detail">模型细节</Label>
                <Select
                  id="tools-model-detail"
                  value={state.modelDetail}
                  onChange={(event) => patch({ modelDetail: event.target.value as VideoState["modelDetail"] })}
                >
                  {DETAIL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label} · {option.desc}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="flex flex-col justify-end">
                <Label>垂直同步</Label>
                <button
                  type="button"
                  aria-pressed={state.vsync}
                  onClick={() => patch({ vsync: !state.vsync })}
                  className={cn(
                    "flex h-10 items-center justify-between border px-3 text-xs transition-colors",
                    state.vsync
                      ? "border-ember/60 bg-ember/10 text-ember"
                      : "border-line bg-void/60 text-muted hover:border-ember/40 hover:text-ink",
                  )}
                >
                  <span className="font-display uppercase tracking-[0.16em]">
                    {state.vsync ? "开启（画面更稳）" : "关闭（延迟更低）"}
                  </span>
                  <span
                    className={cn(
                      "relative h-4 w-8 border transition-colors",
                      state.vsync ? "border-ember/60 bg-ember/30" : "border-line bg-void",
                    )}
                  >
                    <span
                      className={cn(
                        "absolute top-0.5 h-3 w-3 transition-all",
                        state.vsync ? "left-4 bg-ember" : "left-0.5 bg-muted",
                      )}
                    />
                  </span>
                </button>
              </div>
            </div>
          </div>
        </ToolPanel>

        {/* ---------------- 输出 ---------------- */}
        <div className="space-y-3">
          <ToolPanel
            eyebrow="OUTPUT"
            title="videoconfig.txt（参考模板）"
            hint="复制或下载后按提示覆盖；右侧参数与左侧表单完全对应。"
            actions={
              <span className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
                <Gauge className="h-3.5 w-3.5 text-ember" />
                {state.fpsMax} fps cap
              </span>
            }
          >
            <CodeBlock
              value={built.text}
              filename="videoconfig.txt"
              maxHeight="max-h-[460px]"
              caption={
                <span className="font-mono">
                  {width}×{height} · FOV {state.fov} · AA {built.meta.antialias} · TEX {built.meta.texture} · 细节{" "}
                  {built.meta.detail}
                </span>
              }
            />

            <div className="mt-3 space-y-2">
              <div className="flex items-start gap-2 border border-line/70 bg-void/40 px-3 py-2">
                <MonitorCog className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ember" />
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">覆盖路径</div>
                  <p className="mt-0.5 break-all font-mono text-[12px] text-ink">{VIDEOCONFIG_PATH}</p>
                </div>
                <CopyButton value={VIDEOCONFIG_PATH} size="sm" variant="ghost" label="复制路径" iconOnly />
              </div>

              <ul className="space-y-1.5 text-[12px] leading-relaxed text-muted">
                <li>1. 先关游戏，把原来的 videoconfig.txt 改名备份（例如 .bak）。</li>
                <li>2. 删除生成文本顶部所有以 ; 开头的说明行，再整段覆盖保存。</li>
                <li>3. 如果想锁死设置，可以把文件设为只读；记得留一条回滚路。</li>
                <li>4. 帧率上限也可用启动项 +fps_max 覆盖，两者保持一致最省心。</li>
              </ul>
            </div>
          </ToolPanel>
        </div>
      </div>
    </div>
  );
}
