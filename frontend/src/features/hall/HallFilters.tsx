import { Filter, RotateCcw, Search } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Field, Input, Label, Select } from "@/components/ui/form";
import { RANK_PRESETS } from "@/features/hall/meta";
import { POSITION_OPTIONS } from "@/features/team/shared";
import { positionLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface HallFilterState {
  /** 位置：`all` 或不筛选时表示不限。 */
  role: string;
  /** 段位关键词（原始输入，页面负责防抖）。 */
  rank: string;
  /** 全文关键词（原始输入，页面负责防抖）。 */
  q: string;
}

export const EMPTY_FILTER: HallFilterState = { role: "all", rank: "", q: "" };

export function isFilterDirty(filters: HallFilterState): boolean {
  return filters.role !== "all" || filters.rank.trim().length > 0 || filters.q.trim().length > 0;
}

/**
 * 大厅筛选条：位置（下拉）+ 段位（输入 + 常见段位快捷键）+ 关键词。
 * 输入框保持「原始输入」受控，防抖在页面里做，避免每敲一个字都打一次请求。
 */
export function HallFilters({
  value,
  onChange,
  onReset,
  hitCount,
}: {
  value: HallFilterState;
  onChange: (patch: Partial<HallFilterState>) => void;
  onReset: () => void;
  hitCount: number;
}) {
  const dirty = isFilterDirty(value);

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Filter className="h-3.5 w-3.5 text-ember" />
          <span className="font-mono text-[10px] uppercase tracking-[0.24em] text-muted">筛选条件</span>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
          命中 <span className="text-ink tabular-nums">{hitCount}</span> 条
        </span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1.3fr)_auto] xl:items-end">
        <Field>
          <Label htmlFor="hall-filter-role">位置</Label>
          <Select
            id="hall-filter-role"
            value={value.role}
            onChange={(event) => onChange({ role: event.target.value })}
            className="h-9"
          >
            <option value="all">全部位置</option>
            {POSITION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field>
          <Label htmlFor="hall-filter-rank">段位</Label>
          <Input
            id="hall-filter-rank"
            value={value.rank}
            onChange={(event) => onChange({ rank: event.target.value })}
            placeholder="例如 钻石"
            maxLength={16}
            className="h-9"
          />
        </Field>

        <Field>
          <Label htmlFor="hall-filter-q">关键词</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              id="hall-filter-q"
              value={value.q}
              onChange={(event) => onChange({ q: event.target.value })}
              placeholder="搜标题、正文、作者或战队"
              maxLength={60}
              className="h-9 pl-8"
            />
          </div>
        </Field>

        <Button
          type="button"
          variant="secondary"
          onClick={onReset}
          disabled={!dirty}
          className="h-9"
          aria-label="重置全部筛选条件"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          重置
        </Button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-line/70 pt-3">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted/80">
          常见段位
        </span>
        {RANK_PRESETS.map((rank) => {
          const active = value.rank.trim() === rank;
          return (
            <button
              key={rank}
              type="button"
              aria-pressed={active}
              onClick={() => onChange({ rank: active ? "" : rank })}
              className={cn(
                "clip-notch-sm border px-2 py-0.5 font-mono text-[10px] tracking-[0.12em] transition-colors",
                active
                  ? "border-ember/60 bg-ember/15 text-ember"
                  : "border-line bg-white/[0.03] text-muted hover:border-line/80 hover:text-ink",
              )}
            >
              {rank}
            </button>
          );
        })}
      </div>

      <div className="mt-2 font-mono text-[10px] uppercase tracking-[0.16em] text-muted/70">
        role={value.role === "all" ? "any" : positionLabel(value.role)} · rank=
        {value.rank.trim().length > 0 ? value.rank.trim() : "any"} · q=
        {value.q.trim().length > 0 ? value.q.trim() : "any"}
      </div>
    </Card>
  );
}

export default HallFilters;
