import { ListChecks, ShieldHalf } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

interface ProcessStep {
  key: string;
  title: string;
  code: string;
  desc: string;
  tag: string;
}

/** 三步流水线：提交 → 分诊 → 处理，右栏纵向时间线。 */
const STEPS: ProcessStep[] = [
  {
    key: "submit",
    title: "提交",
    code: "signal in",
    desc: "反馈进站时自动带上页面路径，登录的话还带账号；类型只是初判，不用纠结选哪个。",
    tag: "即时入站",
  },
  {
    key: "triage",
    title: "分诊",
    code: "triage",
    desc: "按 Bug / 建议 / 体验归堆：能复现的排进处理队列，重复与测试性反馈会直接关闭并留一句说明。",
    tag: "1-2 个工作日",
  },
  {
    key: "resolve",
    title: "处理",
    code: "resolve",
    desc: "该修的排期上线，要改的进路线图；有结论后按你留的方式回访，追问直接报回执号。",
    tag: "按优先级",
  },
];

export function FeedbackProcess() {
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="clip-notch-sm flex h-7 w-7 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
            <ListChecks className="h-3.5 w-3.5" />
          </span>
          <h2 className="font-display text-sm font-semibold uppercase tracking-[0.12em] text-ink">
            处理流程
          </h2>
        </div>
        <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
          提交 → 分诊 → 处理
        </span>
      </div>

      <ol className="mt-4">
        {STEPS.map((step, index) => (
          <li key={step.key} className="relative flex gap-3 pb-4 last:pb-0">
            {index < STEPS.length - 1 ? (
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-[13px] top-7 w-px bg-gradient-to-b from-ember/50 via-ember/20 to-line/50"
              />
            ) : null}
            <span className="relative z-10 flex h-7 w-7 shrink-0 items-center justify-center border border-ember/40 bg-void font-mono text-[12px] tabular-nums text-ember">
              {String(index + 1).padStart(2, "0")}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-display text-[13px] font-semibold uppercase tracking-[0.1em] text-ink">
                  {step.title}
                </span>
                <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted/60">
                  {step.code}
                </span>
                <Badge tone="muted" className="ml-auto">
                  {step.tag}
                </Badge>
              </div>
              <p className="mt-1 text-[13px] leading-relaxed text-muted">{step.desc}</p>
            </div>
          </li>
        ))}
      </ol>

      <p className="mt-4 flex items-start gap-2 border border-line/70 bg-panel-2/50 px-3 py-2 text-[13px] leading-relaxed text-muted">
        <ShieldHalf className="mt-0.5 h-3 w-3 shrink-0 text-ember" />
        比赛进行中的紧急问题（房间码、签到）请直接找当日裁判；从这里提交仍然会留下完整记录。
      </p>
    </Card>
  );
}

export default FeedbackProcess;
