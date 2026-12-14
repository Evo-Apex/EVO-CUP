import { ChevronDown, HelpCircle } from "lucide-react";
import { useState } from "react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

import { FEEDBACK_FAQ, type FaqEntry } from "./faq";

/**
 * 常见问题折叠面板：一次只开一条，答案按「定性 + 自查步骤」排列。
 * FAQ 数据在 faq.ts，同一份数据也用于 Seo 的 FAQPage 结构化数据。
 */
export function FaqAccordion({
  items = FEEDBACK_FAQ,
  onAsk,
}: {
  items?: FaqEntry[];
  onAsk?: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(items[0]?.id ?? null);

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="clip-notch-sm flex h-7 w-7 items-center justify-center border border-ion/40 bg-ion/10 text-ion">
            <HelpCircle className="h-3.5 w-3.5" />
          </span>
          <h2 className="font-display text-sm font-semibold uppercase tracking-[0.12em] text-ink">
            常见问题
          </h2>
        </div>
        <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
          {items.length} 条 · 自助排查
        </span>
      </div>

      <ul className="mt-3 space-y-2">
        {items.map((item, index) => {
          const open = openId === item.id;
          const panelId = `faq-panel-${item.id}`;
          return (
            <li key={item.id} className="border border-line/70 bg-panel-2/40">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpenId(open ? null : item.id)}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-panel-2/70"
              >
                <span className="clip-notch-sm flex h-5 w-5 shrink-0 items-center justify-center border border-line/80 bg-void/50 font-mono text-[11px] tabular-nums text-muted">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span
                  className={cn(
                    "flex-1 font-display text-[13px] font-semibold tracking-[0.04em] transition-colors",
                    open ? "text-ember" : "text-ink",
                  )}
                >
                  {item.question}
                </span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-200",
                    open && "rotate-180 text-ember",
                  )}
                />
              </button>

              {open ? (
                <div id={panelId} role="region" className="border-t border-line/70 px-3 py-3">
                  <p className="text-[13px] leading-relaxed text-muted">{item.answer}</p>
                  <ul className="mt-2 space-y-1.5">
                    {item.tips.map((tip) => (
                      <li key={tip} className="flex items-start gap-2 text-[12px] leading-relaxed text-muted">
                        <span aria-hidden="true" className="mt-[7px] h-1 w-1 shrink-0 bg-ember" />
                        <span>{tip}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
        <span className="font-mono text-[12px] leading-relaxed tracking-[0.06em] text-muted">
          没对上号？那就是信号要补的地方。
        </span>
        {onAsk ? (
          <button
            type="button"
            onClick={onAsk}
            className="font-mono text-[13px] uppercase tracking-[0.18em] text-ember transition-colors hover:text-ember-soft"
          >
            提一条反馈 →
          </button>
        ) : null}
      </div>
    </Card>
  );
}

export default FaqAccordion;
