import { Filter, RotateCcw, Search } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Field, Input, Label, Select } from "@/components/ui/form";
import { POSITION_OPTIONS } from "@/features/team/shared";

export interface HallFilterState {
  /** 位置：`all` 或不筛选时表示不限。 */
  role: string;
  /** 全文关键词（原始输入，页面负责防抖）。 */
  q: string;
}

export const EMPTY_FILTER: HallFilterState = { role: "all", q: "" };

export function isFilterDirty(filters: HallFilterState): boolean {
  return filters.role !== "all" || filters.q.trim().length > 0;
}

/**
 * 大厅筛选条：位置（下拉）+ 关键词。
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
          <span className="font-mono text-[12px] uppercase tracking-[0.24em] text-muted">筛选条件</span>
        </div>
        <span className="font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
          命中 <span className="text-ink tabular-nums">{hitCount}</span> 条
        </span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-[10rem_minmax(0,1fr)_auto] xl:items-end">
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
    </Card>
  );
}

export default HallFilters;
