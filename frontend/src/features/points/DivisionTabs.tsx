import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { Division } from "@/lib/types";

/** URL / 接口共用的组别筛选值：all 表示三档合并。 */
export type DivisionFilter = "all" | Division;

export interface DivisionOption {
  value: DivisionFilter;
  /** i18n key（现有 points.* key）。 */
  labelKey: string;
  labelFallback: string;
  /** 组别英文代号，做视觉标签用。 */
  code: string;
  /** 组别说明的 i18n key 与中文兜底。 */
  descKey: string;
  descFallback: string;
  /** 选中态文字色。 */
  text: string;
  /** 选中态边框 + 底色。 */
  frame: string;
  /** 选中态顶部条 / 圆点（同时作强调色块）。 */
  bar: string;
  tone: "ember" | "flare" | "ion" | "default";
}

/**
 * 四档组别定义：全部 / 精英 / 挑战 / 新秀。
 * 颜色全部走语义 token（ember / flare / ion），不写死十六进制。
 */
export const DIVISION_OPTIONS: DivisionOption[] = [
  {
    value: "all",
    labelKey: "points.allDivisions",
    labelFallback: "全部组别",
    code: "ALL DIVISIONS",
    descKey: "points.allDesc",
    descFallback: "精英 / 挑战 / 新秀三档合并统计，先看整个赛季的总盘子。",
    text: "text-ink",
    frame: "border-line bg-panel-2/70",
    bar: "bg-gradient-to-r from-ember via-flare to-ion",
    tone: "default",
  },
  {
    value: "elite",
    labelKey: "points.elite",
    labelFallback: "精英组",
    code: "ELITE",
    descKey: "points.eliteDesc",
    descFallback: "赛季最高强度档位，冠军与 S 级战队集中，赛点制为主。",
    text: "text-ember",
    frame: "border-ember/60 bg-ember/[0.08]",
    bar: "bg-ember",
    tone: "ember",
  },
  {
    value: "challenger",
    labelKey: "points.challenger",
    labelFallback: "挑战组",
    code: "CHALLENGER",
    descKey: "points.challengerDesc",
    descFallback: "进阶档位，常规积分制为主，赛季末按积分向上晋级。",
    text: "text-flare",
    frame: "border-flare/60 bg-flare/[0.08]",
    bar: "bg-flare",
    tone: "flare",
  },
  {
    value: "rookie",
    labelKey: "points.rookie",
    labelFallback: "新秀组",
    code: "ROOKIE",
    descKey: "points.rookieDesc",
    descFallback: "新人档位，首次参赛与青训阵容，先看完赛率再谈分数。",
    text: "text-ion",
    frame: "border-ion/60 bg-ion/[0.08]",
    bar: "bg-ion",
    tone: "ion",
  },
];

/** 按值取组别定义，越界值统一回落到「全部组别」。 */
export function divisionMeta(value: DivisionFilter): DivisionOption {
  return DIVISION_OPTIONS.find((option) => option.value === value) ?? DIVISION_OPTIONS[0];
}

/**
 * 积分页专用面板容器：靠 bg-panel 的明度差分层 + 细描边，
 * 不挂 .panel-sheen（三套皮肤对它各有覆盖），保证 apex / ember / evo 表现一致。
 */
export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "clip-notch-sm relative border border-line/70 bg-panel/60 backdrop-blur-sm",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function DivisionTabs({
  value,
  onChange,
  className,
}: {
  value: DivisionFilter;
  onChange: (next: DivisionFilter) => void;
  className?: string;
}) {
  const { t } = useTranslation();

  return (
    <div
      className={cn("grid grid-cols-2 gap-2 sm:grid-cols-4", className)}
      role="group"
      aria-label={t("points.division", "组别")}
    >
      {DIVISION_OPTIONS.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "group relative overflow-hidden border px-3 pb-2.5 pt-3 text-left transition-colors duration-200",
              active
                ? option.frame
                : "border-line/70 bg-panel/40 hover:border-line hover:bg-panel-2/50",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "absolute inset-x-0 top-0 h-[2px] transition-opacity",
                option.bar,
                active ? "opacity-100" : "opacity-0 group-hover:opacity-60",
              )}
            />
            <div className="flex items-center justify-between gap-2">
              <span
                className={cn(
                  "font-display text-sm font-semibold tracking-[0.1em]",
                  active ? option.text : "text-ink",
                )}
              >
                {t(option.labelKey, option.labelFallback)}
              </span>
              <span
                aria-hidden="true"
                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", active ? option.bar : "bg-line")}
              />
            </div>
            <div className="mt-0.5 font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
              {option.code}
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
              {t(option.descKey, option.descFallback)}
            </p>
          </button>
        );
      })}
    </div>
  );
}

export default DivisionTabs;
