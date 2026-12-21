import { useState } from "react";
import { Select } from "@/components/ui/form";

import { ELO_WEIGHT_MAX, ELO_WEIGHT_MIN, eloWeightOptions } from "./elo/shared";

/**
 * 建赛、编辑里的「计入 ELO」和系数（2026-12-19 规则 v7.0 阶梯）；开赛后锁定。
 * 下拉给阶梯预设（0.5 训练 / 1 小组 / 1.2 B组常规 / 1.5 决赛组 / 2 最高），
 * 阶梯外的值由下拉透传成「自定义」选项；右边输入框允许手动填 0.5-2 任意系数。
 */
export function EloSettingField({
  id,
  enabled,
  weight,
  locked = false,
  onChange,
}: {
  id: string;
  enabled: boolean;
  weight: number;
  locked?: boolean;
  onChange: (next: { enabled: boolean; weight: number }) => void;
}) {
  /** 输入框的草稿值：null = 跟着 weight 走；输入期间不提交，blur / Enter 才落。 */
  const [draft, setDraft] = useState<string | null>(null);

  const commitDraft = () => {
    if (draft === null) return;
    const raw = Number(draft);
    setDraft(null);
    if (!draft.trim() || Number.isNaN(raw)) return;
    const clamped = Math.min(ELO_WEIGHT_MAX, Math.max(ELO_WEIGHT_MIN, raw));
    const next = Math.round(clamped * 100) / 100;
    if (next !== weight) onChange({ enabled, weight: next });
  };

  return (
    <fieldset
      disabled={locked}
      className="flex min-h-14 min-w-0 flex-wrap items-center gap-x-5 gap-y-2.5 border border-line/70 bg-panel-2/40 px-4 py-2 disabled:opacity-70"
    >
      <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-ink">
        <input
          type="checkbox"
          className="h-4 w-4 shrink-0 accent-[color:var(--accent)]"
          checked={enabled}
          onChange={(event) => onChange({ enabled: event.target.checked, weight })}
        />
        计入 ELO
      </label>
      {enabled ? (
        <div className="flex items-center gap-2 text-[13px] text-muted">
          <label htmlFor={id}>系数</label>
          <Select
            id={id}
            className="h-9 w-44"
            value={String(weight)}
            onChange={(event) => onChange({ enabled, weight: Number(event.target.value) })}
          >
            {eloWeightOptions(weight).map((item) => (
              <option key={item.value} value={item.value}>
                {item.value} · {item.label}
              </option>
            ))}
          </Select>
          <input
            type="number"
            aria-label="手动自定义系数"
            className="h-9 w-24 border border-line/70 bg-panel-2/40 px-2 font-mono text-[13px] text-ink"
            min={ELO_WEIGHT_MIN}
            max={ELO_WEIGHT_MAX}
            step={0.1}
            value={draft ?? String(weight)}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitDraft}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitDraft();
              } else if (event.key === "Escape") {
                setDraft(null);
              }
            }}
          />
          <span className="text-[12px] text-muted">
            {ELO_WEIGHT_MIN}–{ELO_WEIGHT_MAX}，手动直接填
          </span>
        </div>
      ) : null}
      {locked ? <span className="text-[12px] text-muted">比赛已经开始，不能再改。</span> : null}
    </fieldset>
  );
}