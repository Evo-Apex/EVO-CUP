import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, FieldError, Input, Label, Select } from "@/components/ui/form";
import {
  EP_MODE_HINT,
  MAX_REWARD_AMOUNT,
  MAX_REWARD_NAME,
  MAX_REWARD_QUANTITY,
  MAX_REWARD_ROWS,
  REWARD_TYPES,
  supportsEP,
} from "@/features/tournament/rewards";
import type { RewardItem, RewardType, TournamentMode } from "@/lib/types";

/** 表单里的一行：数字先按输入框的原文存，提交时再转，清空重填时不会跳成 0。 */
interface RewardRow {
  key: number;
  target: RewardItem["target"];
  rankFrom: string;
  rankTo: string;
  kind: RewardItem["kind"];
  name: string;
  quantity: string;
  amount: string;
}

let nextKey = 1;

function rowOf(item: Partial<RewardItem> & Pick<RewardItem, "target">): RewardRow {
  const text = (value?: number) => (value ? String(value) : "");
  return {
    key: nextKey++,
    target: item.target,
    rankFrom: text(item.rankFrom),
    // 只有一个名次时右边留空，和「第 1 名」的读法一致
    rankTo: item.rankTo && item.rankTo !== item.rankFrom ? text(item.rankTo) : "",
    kind: item.kind ?? "cash",
    name: item.name ?? "",
    quantity: text(item.quantity) || "1",
    amount: text(item.amount),
  };
}

const toInt = (raw: string) => (/^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN);
const inRange = (value: number, max: number) => value >= 1 && value <= max;

function toItem(row: RewardRow): RewardItem {
  const rank = row.target === "rank";
  const from = rank ? toInt(row.rankFrom) : 0;
  const item = row.kind === "item";
  return {
    target: row.target,
    rankFrom: from,
    rankTo: rank ? (row.rankTo.trim() ? toInt(row.rankTo) : from) : 0,
    kind: row.kind,
    name: item ? row.name.trim() : "",
    quantity: item ? toInt(row.quantity) : 0,
    amount: item ? 0 : toInt(row.amount),
  };
}

function errorOf(item: RewardItem, maxTeams: number): string | null {
  if (item.target === "rank") {
    if (!(item.rankFrom >= 1)) return "请填写名次";
    if (!(item.rankTo >= item.rankFrom)) return "后面的名次要比前面大";
    if (item.rankTo > maxTeams) return `名次不能超过队伍上限 ${maxTeams}`;
  }
  if (item.kind === "item") {
    if (!item.name) return "请填写奖品名称";
    if (!inRange(item.quantity, MAX_REWARD_QUANTITY)) return `数量填 1-${MAX_REWARD_QUANTITY}`;
  } else if (!inRange(item.amount, MAX_REWARD_AMOUNT)) {
    return `金额填 1-${MAX_REWARD_AMOUNT.toLocaleString("zh-CN")} 元`;
  }
  return null;
}

/**
 * 奖励一栏的状态：新建、编辑赛事共用。
 * 不放进 react-hook-form：行数会变，而且开赛后锁定时不该再校验。
 */
export function useRewardsForm(maxTeams: number) {
  const [type, setTypeState] = useState<RewardType>("none");
  const [rows, setRows] = useState<RewardRow[]>([]);
  // 第一次点提交之后才显示报错，之后边改边更新
  const [checked, setChecked] = useState(false);

  const items = useMemo(() => rows.map(toItem), [rows]);
  const errors = type === "custom" ? items.map((item) => errorOf(item, maxTeams)) : [];
  const emptyError = type === "custom" && rows.length === 0 ? "至少加一行奖励" : null;
  const valid = !emptyError && errors.every((message) => !message);

  return {
    type,
    rows,
    errors: checked ? errors : [],
    emptyError: checked ? emptyError : null,
    reset(nextType: RewardType = "none", nextItems: RewardItem[] = []) {
      setTypeState(nextType);
      setRows(nextItems.map(rowOf));
      setChecked(false);
    },
    setType(next: RewardType) {
      setTypeState(next);
      setChecked(false);
      if (next === "custom" && rows.length === 0) setRows([rowOf({ target: "rank", rankFrom: 1 })]);
    },
    addRank() {
      const used = items.filter((item) => item.target === "rank").map((item) => item.rankTo || 0);
      const last = Math.max(0, ...used.filter((value) => !Number.isNaN(value)));
      setRows([...rows, rowOf({ target: "rank", rankFrom: last + 1 <= maxTeams ? last + 1 : undefined })]);
    },
    addMvp() {
      setRows([...rows, rowOf({ target: "mvp" })]);
    },
    update(key: number, patch: Partial<RewardRow>) {
      setRows(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    },
    remove(key: number) {
      setRows(rows.filter((row) => row.key !== key));
    },
    /** 提交前调用：返回 false 时报错已经显示在对应的行下面。 */
    validate() {
      setChecked(true);
      return valid;
    },
    payload(): { rewardType: RewardType; rewards: RewardItem[] } {
      return { rewardType: type, rewards: type === "custom" ? items : [] };
    },
  };
}

export type RewardsForm = ReturnType<typeof useRewardsForm>;

export function RewardsEditor({
  id,
  form,
  mode,
  locked = false,
}: {
  id: string;
  form: RewardsForm;
  mode: TournamentMode;
  locked?: boolean;
}) {
  const full = form.rows.length >= MAX_REWARD_ROWS;
  const epDisabled = !supportsEP(mode);
  const mismatch = epDisabled && form.type === "evo_points";

  return (
    <fieldset disabled={locked} className="min-w-0 space-y-3 disabled:opacity-70">
      <Field>
        <Label htmlFor={id}>奖励</Label>
        <Select
          id={id}
          value={form.type}
          aria-invalid={mismatch || undefined}
          aria-describedby={epDisabled ? `${id}-ep` : undefined}
          onChange={(event) => form.setType(event.target.value as RewardType)}
        >
          {REWARD_TYPES.map((item) => (
            <option key={item.value} value={item.value} disabled={epDisabled && item.value === "evo_points"}>
              {item.label}
            </option>
          ))}
        </Select>
        {epDisabled && (
          <p id={`${id}-ep`} role={mismatch ? "alert" : undefined} className={`mt-1.5 text-xs ${mismatch ? "text-warning" : "text-muted"}`}>
            {EP_MODE_HINT}
            {mismatch && (locked ? "当前模式无法结算 EP，请联系赛事组核实。" : "请更换比赛模式或选择其他奖励。")}
          </p>
        )}
        {locked ? <p className="mt-1.5 text-[12px] text-muted">比赛已经开始，奖励不能再改。</p> : null}
      </Field>

      {form.type === "custom" ? (
        <div className="space-y-2.5 border border-line/70 bg-panel-2/40 p-3">
          <p className="text-[12px] text-muted">名次奖励填每支战队得到的，MVP 奖励填个人得到的。</p>

          {form.rows.map((row, index) => (
            <div key={row.key}>
              <div className="flex flex-wrap items-center gap-2">
                {row.target === "rank" ? (
                  <div className="flex w-[10.5rem] shrink-0 items-center gap-1.5 text-[13px] text-ink">
                    第
                    <Input
                      aria-label={`第 ${index + 1} 行：从第几名`}
                      inputMode="numeric"
                      maxLength={2}
                      className="w-11 px-1 text-center font-mono tabular-nums"
                      value={row.rankFrom}
                      onChange={(event) => form.update(row.key, { rankFrom: event.target.value })}
                    />
                    ～
                    <Input
                      aria-label={`第 ${index + 1} 行：到第几名，只有一个名次就留空`}
                      inputMode="numeric"
                      maxLength={2}
                      placeholder={row.rankFrom}
                      className="w-11 px-1 text-center font-mono tabular-nums"
                      value={row.rankTo}
                      onChange={(event) => form.update(row.key, { rankTo: event.target.value })}
                    />
                    名
                  </div>
                ) : (
                  <div className="w-[10.5rem] shrink-0 font-display text-sm font-semibold text-ink">MVP</div>
                )}

                <div className="w-24 shrink-0">
                  <Select
                    aria-label={`第 ${index + 1} 行：奖品还是现金`}
                    value={row.kind}
                    onChange={(event) => form.update(row.key, { kind: event.target.value as RewardRow["kind"] })}
                  >
                    <option value="cash">现金</option>
                    <option value="item">奖品</option>
                  </Select>
                </div>

                {row.kind === "cash" ? (
                  <div className="flex min-w-[9rem] flex-1 items-center gap-1.5 text-[13px] text-muted">
                    <Input
                      aria-label={`第 ${index + 1} 行：现金金额`}
                      inputMode="numeric"
                      placeholder="金额"
                      className="min-w-0 flex-1 font-mono tabular-nums"
                      value={row.amount}
                      onChange={(event) => form.update(row.key, { amount: event.target.value })}
                    />
                    元
                  </div>
                ) : (
                  <div className="flex min-w-[12rem] flex-1 items-center gap-1.5 text-[13px] text-muted">
                    <Input
                      aria-label={`第 ${index + 1} 行：奖品名称`}
                      maxLength={MAX_REWARD_NAME}
                      placeholder="奖品名称"
                      className="min-w-0 flex-1"
                      value={row.name}
                      onChange={(event) => form.update(row.key, { name: event.target.value })}
                    />
                    ×
                    <Input
                      aria-label={`第 ${index + 1} 行：奖品数量`}
                      inputMode="numeric"
                      maxLength={4}
                      className="w-14 px-1 text-center font-mono tabular-nums"
                      value={row.quantity}
                      onChange={(event) => form.update(row.key, { quantity: event.target.value })}
                    />
                  </div>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`删除第 ${index + 1} 行奖励`}
                  onClick={() => form.remove(row.key)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <FieldError>{form.errors[index]}</FieldError>
            </div>
          ))}

          <FieldError>{form.emptyError}</FieldError>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={form.addRank} disabled={full}>
              <Plus className="h-3.5 w-3.5" /> 名次奖励
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={form.addMvp} disabled={full}>
              <Plus className="h-3.5 w-3.5" /> MVP 奖励
            </Button>
          </div>
        </div>
      ) : null}
    </fieldset>
  );
}
