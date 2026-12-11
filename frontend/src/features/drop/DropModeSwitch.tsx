import { Dices, Info, Lock, ShieldCheck, TrendingDown } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import type { DropMode } from "@/lib/types";

import { DROP_MODES, dropModeMeta } from "./modes";

const MODE_ICONS: Record<DropMode, LucideIcon> = {
  random: Dices,
  algs: ShieldCheck,
  weak: TrendingDown,
};

/**
 * 顶部模式切换 + 说明。
 *
 * 按钮本身不写库：mode 作为查询参数交给后端，后端只在还没人选点时才会
 * 采纳它并重排顺位，一旦有队伍选过点就忽略。说明卡永远把当前模式的 rule
 * 摆出来，避免队员以为「切了模式就换了顺位」。
 * modeLocked 为 true 时（后端已有选点）额外提示：此时切模式连后端都不会重排。
 */
export function DropModeSwitch({
  mode,
  onModeChange,
  modeLocked = false,
  className,
}: {
  mode: DropMode;
  onModeChange: (mode: DropMode) => void;
  /** 已有队伍选过点：模式只改列表排序，后端顺位已冻结。 */
  modeLocked?: boolean;
  className?: string;
}) {
  const meta = dropModeMeta(mode);

  return (
    <div className={cn("space-y-3", className)}>
      <div
        role="tablist"
        aria-label="跳点模式"
        className="flex flex-wrap gap-1 border border-line/80 bg-void/40 p-1"
      >
        {DROP_MODES.map((item) => {
          const Icon = MODE_ICONS[item.key];
          const active = item.key === mode;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onModeChange(item.key)}
              className={cn(
                "inline-flex items-center gap-1.5 px-3 py-1.5 font-display text-xs font-semibold uppercase tracking-[0.16em] transition-colors",
                active
                  ? "bg-ember text-[color:var(--on-accent)]"
                  : "text-muted hover:bg-white/5 hover:text-ink",
              )}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden />
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="flex items-start gap-2 border border-line/70 bg-panel/50 px-3 py-2.5">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ion" aria-hidden />
        <div className="min-w-0 space-y-1">
          <p className="font-mono text-[11px] uppercase tracking-[0.24em] text-ember/85">
            {meta.code}
          </p>
          <p className="text-[13px] leading-relaxed text-ink">{meta.rule}</p>
          <p className="text-xs leading-relaxed text-muted">{meta.description}</p>
        </div>
      </div>

      {modeLocked ? (
        <p className="flex items-start gap-2 border border-flare/40 bg-flare/[0.07] px-3 py-2 text-xs leading-relaxed text-muted">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-flare" aria-hidden />
          已有队伍选点，切模式只影响列表排序，后端顺位不变
        </p>
      ) : null}
    </div>
  );
}

export default DropModeSwitch;
