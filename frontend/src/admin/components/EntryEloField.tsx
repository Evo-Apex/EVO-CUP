import { FieldError, Input } from "@/components/ui/form";

/** 门槛能填的最大值，和后端 maxMinAverageElo 一致。 */
export const MAX_ENTRY_ELO = 9999;

/** 参赛门槛在表单里的样子：limited = false 就是「无限制」。 */
export interface EntryEloValue {
  limited: boolean;
  value: string;
}

export function entryEloOf(minAverageElo?: number): EntryEloValue {
  return minAverageElo ? { limited: true, value: String(minAverageElo) } : { limited: false, value: "" };
}

export function entryEloError(entry: EntryEloValue): string | null {
  if (!entry.limited || /^\d{1,4}$/.test(entry.value.trim())) return null;
  return `填 0-${MAX_ENTRY_ELO} 的整数`;
}

/** 提交值：0 就是无限制。 */
export function entryEloNumber(entry: EntryEloValue): number {
  return entry.limited ? Number(entry.value.trim()) : 0;
}

/** 参赛门槛：无限制，或者上场名单的平均 ELO 至少多少（2026-12-16 维护者定的，代替组别）。 */
export function EntryEloField({
  id,
  entry,
  onChange,
  error,
}: {
  id: string;
  entry: EntryEloValue;
  onChange: (next: EntryEloValue) => void;
  error?: string | null;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 block text-[12px] font-medium uppercase tracking-[0.22em] text-muted">
        参赛门槛
      </legend>
      <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-ink">
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="radio"
            name={id}
            className="h-4 w-4 accent-[color:var(--accent)]"
            checked={!entry.limited}
            onChange={() => onChange({ ...entry, limited: false })}
          />
          无限制
        </label>
        <div className="flex items-center gap-1.5">
          <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
            <input
              type="radio"
              name={id}
              className="h-4 w-4 accent-[color:var(--accent)]"
              checked={entry.limited}
              onChange={() => onChange({ ...entry, limited: true })}
            />
            平均 ELO 至少
          </label>
          <Input
            id={id}
            aria-label="平均 ELO 至少多少"
            inputMode="numeric"
            maxLength={4}
            className="w-16 px-2 text-center font-mono tabular-nums"
            value={entry.value}
            onFocus={() => {
              if (!entry.limited) onChange({ ...entry, limited: true });
            }}
            onChange={(event) => onChange({ limited: true, value: event.target.value })}
          />
        </div>
      </div>
      <p className="mt-1 text-[12px] text-muted">新选手的 ELO 是 2400。</p>
      <FieldError>{error}</FieldError>
    </fieldset>
  );
}
