import { Select } from "@/components/ui/form";
import { LANDING_MAPS } from "@/lib/maps";
import type { LandingMode, LandingOrder } from "@/lib/types";
import { cn } from "@/lib/utils";

import { LANDING_MODES } from "./meta";

/** 建赛、编辑时的落点设置；字段名和接口一样。 */
export interface LandingSetting {
  landingMode: LandingMode;
  landingMaps: string[];
  landingOrder: LandingOrder;
  landingLead: number;
  landingSeconds: number;
}

export const DEFAULT_LANDING: LandingSetting = {
  landingMode: "ship",
  landingMaps: [],
  landingOrder: "snake",
  landingLead: 60,
  landingSeconds: 60,
};

export function landingSettingOf(source?: Partial<LandingSetting> | null): LandingSetting {
  return {
    landingMode: source?.landingMode ?? "ship",
    landingMaps: source?.landingMaps ?? [],
    landingOrder: source?.landingOrder ?? "snake",
    landingLead: source?.landingLead ?? 60,
    landingSeconds: source?.landingSeconds ?? 60,
  };
}

/** 没选图时的提示；没问题返回 null。 */
export function landingError(value: LandingSetting): string | null {
  return value.landingMode !== "ship" && value.landingMaps.length === 0 ? "请选择这场比赛打哪几张地图" : null;
}

/** 只挑出改过的几项。 */
export function landingChanges(before: LandingSetting, after: LandingSetting): Partial<LandingSetting> {
  return Object.fromEntries(
    Object.entries(after).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof LandingSetting])),
  );
}

const LEADS = [30, 60, 90, 120];
const SECONDS = [30, 60, 90];
/** 开赛前多少分钟还没选完就随机分，和后端 landingFinishLead 一致。 */
const FINISH_LEAD = 10;

/** 落点方式：跳伞 / 随机跳点 / 选点（2026-12-16 维护者定的），报名截止后锁定。 */
export function LandingSettingField({
  id,
  value,
  teams = 20,
  locked = false,
  error,
  onChange,
}: {
  id: string;
  value: LandingSetting;
  /** 按多少支队算最长要选多久。 */
  teams?: number;
  locked?: boolean;
  error?: string | null;
  onChange: (next: LandingSetting) => void;
}) {
  const { landingMode: mode, landingMaps: maps } = value;
  const set = (patch: Partial<LandingSetting>) => onChange({ ...value, ...patch });
  const toggleMap = (map: string) =>
    set({ landingMaps: maps.includes(map) ? maps.filter((item) => item !== map) : [...maps, map] });
  const longest = Math.ceil((teams * maps.length * value.landingSeconds) / 60);
  const tooLong = longest > value.landingLead - FINISH_LEAD;

  return (
    <fieldset disabled={locked} className="min-w-0 border border-line/70 bg-panel-2/40 px-4 py-3 disabled:opacity-70">
      <legend className="sr-only">落点方式</legend>
      <div className="text-[13px] font-medium text-ink">落点方式</div>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        {LANDING_MODES.map((item) => (
          <label
            key={item.value}
            className={cn(
              "flex cursor-pointer items-start gap-2.5 border px-3 py-2.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ember/40",
              mode === item.value ? "border-ember bg-ember/10" : "border-line/70 hover:border-line-strong",
            )}
          >
            <input
              type="radio"
              name={`${id}-mode`}
              value={item.value}
              checked={mode === item.value}
              onChange={() => set({ landingMode: item.value })}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[color:var(--accent)]"
            />
            <span>
              <span className="block text-[13px] font-semibold text-ink">{item.label}</span>
              <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">{item.hint}</span>
            </span>
          </label>
        ))}
      </div>

      {mode !== "ship" ? (
        <div className="mt-3">
          <div className="text-[12px] text-muted">打哪几张图，按先后点选</div>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {LANDING_MAPS.map((map) => {
              const index = maps.indexOf(map.id);
              return (
                <button
                  key={map.id}
                  type="button"
                  aria-pressed={index >= 0}
                  onClick={() => toggleMap(map.id)}
                  className={cn(
                    "inline-flex h-9 items-center gap-2 border px-3 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
                    index >= 0 ? "border-ember bg-ember/10 text-ink" : "border-line/70 text-muted hover:text-ink",
                  )}
                >
                  {index >= 0 ? <span className="font-bold tabular-nums text-ember">{index + 1}</span> : null}
                  {map.name}
                </button>
              );
            })}
          </div>
          {error ? <p className="mt-1.5 text-[12px] text-ember">{error}</p> : null}
        </div>
      ) : null}

      {mode === "draft" ? (
        <>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={`${id}-lead`} className="text-[12px] text-muted">
                开始选点
              </label>
              <Select
                id={`${id}-lead`}
                className="mt-1 h-9"
                value={String(value.landingLead)}
                onChange={(event) => set({ landingLead: Number(event.target.value) })}
              >
                {LEADS.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    开赛前 {minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor={`${id}-seconds`} className="text-[12px] text-muted">
                每队时限
              </label>
              <Select
                id={`${id}-seconds`}
                className="mt-1 h-9"
                value={String(value.landingSeconds)}
                onChange={(event) => set({ landingSeconds: Number(event.target.value) })}
              >
                {SECONDS.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} 秒
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor={`${id}-order`} className="text-[12px] text-muted">
                顺序
              </label>
              <Select
                id={`${id}-order`}
                className="mt-1 h-9"
                value={value.landingOrder}
                onChange={(event) => set({ landingOrder: event.target.value as LandingOrder })}
              >
                <option value="snake">抽签，下一轮倒过来</option>
                <option value="elo">平均 ELO 高的先选</option>
              </Select>
            </div>
          </div>
          {maps.length > 0 ? (
            <p className={cn("mt-2 text-[12px]", tooLong ? "text-warning" : "text-muted")}>
              {teams} 支队选 {maps.length} 张图，最长 {longest} 分钟。
              {tooLong ? `开赛前 ${FINISH_LEAD} 分钟没选完的会随机分，建议早点开始或缩短时限。` : null}
            </p>
          ) : null}
        </>
      ) : null}
      {locked ? <p className="mt-2 text-[12px] text-muted">报名已经截止，不能再改。</p> : null}
    </fieldset>
  );
}
