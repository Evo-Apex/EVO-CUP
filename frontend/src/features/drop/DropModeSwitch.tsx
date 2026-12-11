import { Info, Lock, ShieldCheck } from "lucide-react";

import { cn } from "@/lib/utils";
import type { DropMode } from "@/lib/types";

import { DROP_MODES, dropModeMeta } from "./modes";

/**
 * 跳点模式说明卡（只读）。
 *
 * 为什么不再是切换器：跳点模式决定顺位怎么生成，属于赛制的一部分，
 * 只能由主办方在创建 / 编辑赛事时设定。参赛队伍在跳点页切模式，等于赛后临时改规则——
 * 已选点的队伍会认为自己按旧规则排的队不算数，公平性直接崩掉。
 * 所以这里只展示「当前模式 + 规则」，一个可点控件都不留。
 */
export function DropModeCard({ mode, className }: { mode: DropMode; className?: string }) {
  const meta = dropModeMeta(mode);

  return (
    <div className={cn("space-y-2.5", className)}>
      <div className="border border-line/80 bg-panel/50">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 px-3 py-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-ember/85">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
            {meta.code} · 当前选点模式
          </span>
          <span className="inline-flex items-center gap-1.5 border border-line/70 bg-void/50 px-2 py-0.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <Lock className="h-3 w-3" aria-hidden />
            只读 · 由主办方设定
          </span>
        </div>
        <div className="space-y-1 px-3 py-2.5">
          <p className="font-display text-sm font-semibold tracking-[0.06em] text-ink">{meta.label}</p>
          <p className="text-[13px] leading-relaxed text-ink">{meta.rule}</p>
          <p className="text-xs leading-relaxed text-muted">{meta.description}</p>
        </div>
      </div>

      <div className="flex items-start gap-2 border border-line/70 bg-panel/50 px-3 py-2.5">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ion" aria-hidden />
        <div className="min-w-0 space-y-1 text-xs leading-relaxed text-muted">
          <p>选点模式（随机 / ALGS 名次 / 弱者优先）由主办方在创建或编辑赛事时设定，落库后对所有队伍一致生效。</p>
          <p>参赛队伍与观众只能查看，页面不提供切换入口——真要调整请找主办方在赛事设置里改，并由主办方决定是否清空已选点位。</p>
        </div>
      </div>

      {/* 其余模式只作规则参考，不是按钮：没有点击态、没有 hover、不进 tab 顺序 */}
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 border border-line/60 bg-void/30 px-3 py-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
        {DROP_MODES.map((item) => (
          <li key={item.key} className={cn(item.key === meta.key && "text-ink")}>
            <span className={cn("mr-1", item.key === meta.key ? "text-ember" : "text-muted/60")}>
              {item.key === meta.key ? "●" : "○"}
            </span>
            {item.label}
            {item.key === meta.key ? "（生效中）" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 旧名字保留：文件名与调用点都没变，只是行为从「切换」改成了「只读说明」。 */
export const DropModeSwitch = DropModeCard;

export default DropModeCard;
