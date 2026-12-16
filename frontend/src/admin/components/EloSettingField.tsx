import { Select } from "@/components/ui/form";

import { eloWeightOptions } from "./elo/shared";

/** 建赛、编辑里的「计入 ELO」和系数（2026-12-16 维护者定的）；开赛后锁定。 */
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
            className="h-9 w-40"
            value={String(weight)}
            onChange={(event) => onChange({ enabled, weight: Number(event.target.value) })}
          >
            {eloWeightOptions(weight).map((item) => (
              <option key={item.value} value={item.value}>
                {item.value} · {item.label}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {locked ? <span className="text-[12px] text-muted">比赛已经开始，不能再改。</span> : null}
    </fieldset>
  );
}
