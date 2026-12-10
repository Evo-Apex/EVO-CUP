import { useMemo, useState } from "react";
import { Rocket, RotateCcw, Terminal } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { buildLaunchCommand } from "./builders";
import {
  LAUNCH_DEFAULT_ENABLED,
  LAUNCH_DEFAULT_VALUES,
  LAUNCH_GROUP_LABELS,
  LAUNCH_OPTIONS,
  LAUNCH_PRESETS,
  STATIC_REFERENCE_NOTE,
  type LaunchGroup,
  type LaunchOption,
} from "./data";
import { Chip, CodeBlock, StaticNote, SubHeading, ToolPanel } from "./shared";

const GROUP_ORDER: LaunchGroup[] = ["performance", "video", "system", "debug"];

export function LaunchOptionsPanel() {
  const [enabled, setEnabled] = useState<Record<string, boolean>>(LAUNCH_DEFAULT_ENABLED);
  const [values, setValues] = useState<Record<string, number>>(LAUNCH_DEFAULT_VALUES);

  const command = useMemo(() => buildLaunchCommand(enabled, values), [enabled, values]);

  const selectedIds = useMemo(
    () => LAUNCH_OPTIONS.filter((option) => enabled[option.id]).map((option) => option.id),
    [enabled],
  );

  const activePreset = LAUNCH_PRESETS.find((preset) => {
    const presetIds = Object.keys(preset.enabled).filter((key) => preset.enabled[key]);
    return (
      presetIds.length === selectedIds.length && presetIds.every((id) => selectedIds.includes(id))
    );
  });

  const toggle = (id: string) => setEnabled((prev) => ({ ...prev, [id]: !prev[id] }));

  const applyPreset = (preset: (typeof LAUNCH_PRESETS)[number]) => {
    setEnabled(
      Object.fromEntries(LAUNCH_OPTIONS.map((option) => [option.id, Boolean(preset.enabled[option.id])])),
    );
  };

  const setValue = (option: LaunchOption, raw: number) => {
    if (!option.value || !Number.isFinite(raw)) return;
    const clamped = Math.min(option.value.max, Math.max(option.value.min, Math.round(raw)));
    setValues((prev) => ({ ...prev, [option.id]: clamped }));
  };

  return (
    <div className="space-y-4">
      <StaticNote>
        {STATIC_REFERENCE_NOTE} 启动项在不同客户端（Steam / EA App）与不同补丁下表现不一致，标了「谨慎」的参数建议先开小局验证。
      </StaticNote>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)]">
        {/* ---------------- 参数列表 ---------------- */}
        <ToolPanel
          eyebrow="LAUNCH ARGS"
          title="启动项"
          hint="勾选需要的参数，右侧命令行实时拼接；数字型参数会带上你填的值。"
          actions={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setEnabled(LAUNCH_DEFAULT_ENABLED);
                setValues(LAUNCH_DEFAULT_VALUES);
              }}
              className="gap-1.5"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置
            </Button>
          }
        >
          <div className="space-y-4">
            <div>
              <SubHeading hint={activePreset ? `当前匹配「${activePreset.name}」` : "自定义组合"}>
                快速组合
              </SubHeading>
              <div className="flex flex-wrap gap-1.5">
                {LAUNCH_PRESETS.map((preset) => (
                  <Chip
                    key={preset.id}
                    active={activePreset?.id === preset.id}
                    onClick={() => applyPreset(preset)}
                    title={preset.hint}
                  >
                    {preset.name}
                  </Chip>
                ))}
              </div>
            </div>

            {GROUP_ORDER.map((group) => {
              const options = LAUNCH_OPTIONS.filter((option) => option.group === group);
              if (options.length === 0) return null;
              return (
                <div key={group}>
                  <SubHeading hint={`${options.filter((option) => enabled[option.id]).length} / ${options.length} 已选`}>
                    {LAUNCH_GROUP_LABELS[group]}
                  </SubHeading>
                  <div className="grid gap-1.5">
                    {options.map((option) => {
                      const on = Boolean(enabled[option.id]);
                      return (
                        <div
                          key={option.id}
                          className={cn(
                            "border px-3 py-2.5 transition-colors",
                            on ? "border-ember/50 bg-ember/[0.07]" : "border-line/70 bg-void/40",
                          )}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              id={`launch-${option.id}`}
                              type="checkbox"
                              checked={on}
                              onChange={() => toggle(option.id)}
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-ember"
                            />
                            <div className="min-w-0 flex-1">
                              <label
                                htmlFor={`launch-${option.id}`}
                                className="flex cursor-pointer flex-wrap items-center gap-2"
                              >
                                <code className="font-mono text-[11px] text-ember">{option.arg}</code>
                                <span className="font-display text-xs font-semibold text-ink">{option.label}</span>
                                {option.risky ? <Badge tone="flare">谨慎</Badge> : null}
                              </label>
                              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{option.desc}</p>

                              {option.value && on ? (
                                <div className="mt-1.5 flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={option.value.min}
                                    max={option.value.max}
                                    step={option.value.step}
                                    value={values[option.id] ?? option.value.def}
                                    onChange={(event) => setValue(option, Number(event.target.value))}
                                    aria-label={`${option.label} 数值`}
                                    className="h-7 w-20 border border-line bg-void/60 px-2 font-mono text-[11px] text-ink focus:border-ember/70 focus:outline-none"
                                  />
                                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                                    {option.value.unit}
                                  </span>
                                  <span className="font-mono text-[10px] text-muted/80">
                                    {option.value.min}–{option.value.max}
                                  </span>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </ToolPanel>

        {/* ---------------- 输出 ---------------- */}
        <div className="space-y-3">
          <ToolPanel
            eyebrow="OUTPUT"
            title="启动命令行"
            hint="整段复制，粘到客户端的启动选项输入框里。"
            actions={
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
                <Terminal className="h-3.5 w-3.5 text-ember" />
                {selectedIds.length} 项
              </span>
            }
          >
            {command ? (
              <CodeBlock
                value={command}
                filename="launch-options.txt"
                maxHeight="max-h-40"
                copyLabel="复制命令行"
                caption="顺序按「性能 → 画面 → 系统 → 调试」固定拼接，方便和队友核对。"
              />
            ) : (
              <div className="border border-dashed border-line/80 bg-void/40 px-4 py-8 text-center">
                <Rocket className="mx-auto h-5 w-5 text-muted/70" />
                <p className="mt-2 font-display text-sm text-ink">还没有勾选任何启动项</p>
                <p className="mt-1 text-[11px] text-muted">左侧勾选后，这里会出现可直接粘贴的命令行。</p>
              </div>
            )}

            <div className="mt-3 space-y-2">
              <SubHeading hint="Steam / EA App 通用">怎么用</SubHeading>
              <ol className="space-y-1.5 text-[11px] leading-relaxed text-muted">
                <li>1. Steam：库 → 右键 Apex → 属性 → 启动选项，粘贴命令行。</li>
                <li>2. EA App：我的游戏库 → Apex → 管理 → 属性 → 进阶启动选项。</li>
                <li>3. 改完先打一局训练场，确认没有闪退再进排位。</li>
              </ol>
            </div>

            <div className="mt-3 border border-line/70 bg-panel-2/50 px-3 py-2 text-[11px] leading-relaxed text-muted">
              <span className="font-display text-xs uppercase tracking-[0.16em] text-ember">注意</span>
              <p className="mt-1">
                <code className="font-mono text-[11px] text-ink">-dx12</code>、{" "}
                <code className="font-mono text-[11px] text-ink">-threads</code>、{" "}
                <code className="font-mono text-[11px] text-ink">-dev</code>{" "}
                属于「看机器吃饭」的参数：可能提升帧率，也可能引发闪退或被反作弊误判，务必先小局验证并保留回滚方案。
              </p>
            </div>
          </ToolPanel>
        </div>
      </div>
    </div>
  );
}
