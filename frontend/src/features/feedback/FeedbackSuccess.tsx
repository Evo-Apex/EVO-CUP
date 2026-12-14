import { Check, Eraser, Send } from "lucide-react";
import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FEEDBACK_TYPE_LABEL, type FeedbackType } from "./schema";

export interface FeedbackReceipt {
  /** 回执号：后端给 id 就用 id 前 8 位，否则本地生成。 */
  code: string;
  type: FeedbackType;
  title: string;
  page: string;
  contact: string;
  /** ISO 时间串。 */
  at: string;
}

/** 回执号：有 id 用 id，没 id（204 / 老接口）退化成时间戳。 */
export function buildReceiptCode(id?: string | null): string {
  const trimmed = (id ?? "").trim();
  if (trimmed.length >= 6) {
    return trimmed.slice(0, 8).toUpperCase();
  }
  return `AX${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

function formatMoment(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return "刚刚";
  return when.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * 提交成功后的回执面板：保留这条反馈的关键信息，
 * 并给「再提一条」的出口——表单本体重置后回到输入态。
 */
export function FeedbackSuccess({
  receipt,
  onAgain,
  onClear,
}: {
  receipt: FeedbackReceipt;
  onAgain: () => void;
  /** 清除本地保存的回执，回到空白表单。 */
  onClear?: () => void;
}) {
  const rows: { label: string; value: string }[] = [
    { label: "回执号", value: receipt.code },
    { label: "类型", value: FEEDBACK_TYPE_LABEL[receipt.type] },
    { label: "提交时间", value: formatMoment(receipt.at) },
    {
      label: "回访方式",
      value: receipt.contact.length > 0 ? "按预留的联系方式" : "匿名 · 按页面路径复现",
    },
  ];

  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-3">
        <span className="clip-notch-sm flex h-11 w-11 shrink-0 items-center justify-center border border-ember/50 bg-ember/10 text-ember">
          <Check className="h-5 w-5" strokeWidth={2.6} />
        </span>
        <div className="min-w-0">
          <h3 className="font-display text-xl font-bold uppercase tracking-[0.08em] text-ink">
            信号已接收
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            已进入分诊队列，按「提交 → 分诊 → 处理」推进。追问时附上回执号，我们能直接翻到这条记录。
            回执保存在本标签页，刷新后仍能看到。
          </p>
        </div>
      </div>

      <p className="mt-4 line-clamp-2 border-l-2 border-ember/60 bg-panel-2/40 py-1.5 pl-3 text-xs leading-relaxed text-ink/90">
        {receipt.title}
      </p>

      <dl className="mt-4 grid gap-px border border-line/70 bg-line/40 sm:grid-cols-2">
        {rows.map((row) => (
          <div key={row.label} className="bg-void/50 px-3 py-2">
            <dt className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">{row.label}</dt>
            <dd className="mt-0.5 truncate font-mono text-[12px] text-ink">{row.value}</dd>
          </div>
        ))}
      </dl>

      {receipt.page.length > 0 ? (
        <div className="mt-2 flex items-center gap-2 font-mono text-[12px] text-muted">
          <span className="uppercase tracking-[0.2em] text-muted/70">来源页</span>
          <span className="truncate text-ink/80">{receipt.page}</span>
        </div>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button type="button" size="lg" onClick={onAgain}>
          <Send className="h-4 w-4" />
          再提一条
        </Button>
        <Link to="/">
          <Button type="button" size="lg" variant="secondary">
            回首页
          </Button>
        </Link>
        {onClear ? (
          <Button
            type="button"
            size="lg"
            variant="ghost"
            onClick={onClear}
            aria-label="清除回执并返回空白表单"
          >
            <Eraser className="h-4 w-4" />
            清除回执
          </Button>
        ) : null}
        <Badge tone="success" className="ml-auto">
          已入队
        </Badge>
      </div>

      <p className="mt-4 border-t border-line/70 pt-3 font-mono text-[12px] leading-relaxed tracking-[0.08em] text-muted">
        想补充截图或复现步骤？直接再提一条并在标题里带上回执号 {receipt.code}。
      </p>
    </div>
  );
}

export default FeedbackSuccess;
