import { Inbox, LifeBuoy, Send } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { Seo } from "@/components/Seo";
import { Aurora } from "@/components/fx/Aurora";
import { GradientText } from "@/components/fx/GradientText";
import { LiveDot } from "@/components/hud";
import { Button } from "@/components/ui/button";
import { FaqAccordion } from "@/features/feedback/FaqAccordion";
import { FeedbackForm } from "@/features/feedback/FeedbackForm";
import { FeedbackProcess } from "@/features/feedback/FeedbackProcess";
import { FAQ_JSON_LD } from "@/features/feedback/faq";
import { api, qk } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

/**
 * 未读运营回复横幅（v33 · E-2）：登录用户才有角标。
 *
 * 计数与「标记已读」是一对水位语义：GET /me/feedback/unread 数
 * last_seen_at 为空或早于回复自身的运营回复；POST /me/feedback/seen 把
 * 名下反馈的全部运营回复刷成当前时间。之后新到的回复自然重新变未读。
 *
 * 不登录 / 计数为 0 都返回 null：匿名反馈没有归属，
 * 「没有角标」与「没登录」在页面上长一个样，不弹错。
 */
function FeedbackUnreadNotice() {
  const token = useAuthStore((state) => state.token);
  const queryClient = useQueryClient();

  const unread = useQuery({
    queryKey: [...qk.feedback(), "unread"] as const,
    queryFn: () => api.get<{ count: number }>("/me/feedback/unread"),
    enabled: Boolean(token),
    staleTime: 60_000,
  });

  const markSeen = useMutation({
    mutationFn: () => api.post<{ seen: number }>("/me/feedback/seen"),
    onSuccess: () => {
      // qk.feedback() 是前缀：unread 挂在它下面，一起作废、一起重取。
      queryClient.invalidateQueries({ queryKey: qk.feedback() });
    },
  });

  const count = unread.data?.count ?? 0;
  if (!token || count <= 0) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border border-ember/40 bg-ember/[0.07] px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <Inbox className="h-4 w-4 shrink-0 text-ember" aria-hidden="true" />
        <div className="min-w-0">
          <div className="font-mono text-[12px] uppercase tracking-[0.18em] text-ember">
            运营回复 · {count} 条未读
          </div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            你在反馈下收到了运营的回复，具体内容在通知中心「反馈已回复」里；看完点「标记已读」消掉角标。
          </p>
        </div>
      </div>
      <Button size="sm" variant="secondary" onClick={() => markSeen.mutate()} disabled={markSeen.isPending}>
        标记已读
      </Button>
    </div>
  );
}

/** 页头底部的信号条，纯装饰：高度写死成 0-1 的比例。 */
const SIGNAL_BARS = [
  0.3, 0.55, 0.9, 0.42, 0.75, 1, 0.5, 0.85, 0.35, 0.65, 0.95, 0.45, 0.8, 0.6, 0.3, 0.7, 0.88, 0.52,
  0.4, 0.78, 0.62, 0.34, 0.92, 0.48,
];

export default function Feedback() {
  const scrollTo = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  return (
    <div className="space-y-6">
      <Seo
        title="反馈中心 · SIGNAL CHANNEL"
        description="ApexNexus 反馈中心：功能建议、Bug、体验问题与开挂举报都收，无需登录即可提交，页面路径自动带入，按「提交 → 分诊 → 处理」推进。"
        canonicalPath="/feedback"
        jsonLd={FAQ_JSON_LD}
      />

      {/* 页头：频道标识 + 通道状态 */}
      <header className="relative -mx-4 -mt-8 overflow-hidden border-b border-line/60 sm:-mx-6 sm:-mt-10 lg:-mx-10">
        <img
          src="/assets/covers/community-cup.webp"
          alt=""
          className="skin-bg-media absolute inset-0 h-full w-full object-cover opacity-[0.14]"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-r from-void via-void/90 to-void/50" />
        <Aurora className="absolute inset-0" intensity={0.4} />
        <div className="hud-grid pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" />

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex h-10 items-end gap-[3px] px-4 opacity-30 [mask-image:linear-gradient(to_right,transparent,black_14%,black_86%,transparent)] sm:px-6 lg:px-10"
        >
          {SIGNAL_BARS.map((value, index) => (
            <span
              key={index}
              className="flex-1 bg-gradient-to-t from-transparent via-ember/40 to-ember"
              style={{ height: `${Math.round(value * 100)}%` }}
            />
          ))}
        </div>

        <div className="relative px-4 pb-9 pt-8 sm:px-6 sm:pb-11 sm:pt-10 lg:px-10">
          <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0 lg:max-w-2xl">
              <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.32em] text-ember">
                <span className="h-px w-8 bg-ember" />
                SIGNAL CHANNEL · 反馈中心
              </div>
              <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.03em] text-ink sm:text-5xl xl:text-6xl">
                <GradientText>反馈中心</GradientText>
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
                功能建议、Bug 与体验问题均可提交，开挂与炸鱼举报同走此通道。请写明所在页面、期望结果与实际现象，按「提交
                → 分诊 → 处理」推进。
              </p>
              <p className="mt-2 font-mono text-[12px] uppercase tracking-[0.18em] text-muted/70">
                无需登录 · 登录后附账号，回访更快
              </p>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                <Button size="lg" onClick={() => scrollTo("feedback-form")}>
                  <Send className="h-4 w-4" />
                  提一条反馈
                </Button>
                <Button size="lg" variant="secondary" onClick={() => scrollTo("feedback-faq")}>
                  <LifeBuoy className="h-4 w-4" />
                  先看常见问题
                </Button>
              </div>
            </div>

            <div className="grid w-full grid-cols-3 gap-px border border-line/60 bg-line/40 lg:max-w-md">
              <div className="bg-void/80 px-3 py-3.5 sm:px-4">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">通道状态</div>
                <div className="mt-1.5">
                  <LiveDot label="OPEN" />
                </div>
                <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                  全天候接收
                </div>
              </div>
              <div className="bg-void/80 px-3 py-3.5 sm:px-4">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">分诊时效</div>
                <div className="mt-1 font-display text-3xl font-bold leading-none tabular-nums text-ink">
                  1-2
                </div>
                <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                  工作日
                </div>
              </div>
              <div className="bg-void/80 px-3 py-3.5 sm:px-4">
                <div className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">提交方式</div>
                <div className="mt-1 font-display text-base font-bold leading-tight text-ink sm:text-lg">
                  登录
                  <span className="mx-1 text-muted/50">/</span>
                  匿名
                </div>
                <div className="mt-1 font-mono text-[11px] uppercase tracking-[0.16em] text-muted/70">
                  同一队列
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* 未读运营回复角标（v33 · E-2）：登录且有未读才出现 */}
      <FeedbackUnreadNotice />

      {/* 左表单 / 右流程 + FAQ，移动端单列 */}
      <div id="feedback-form" className="grid scroll-mt-24 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 xl:col-span-8">
          <FeedbackForm />
        </div>

        {/* 右栏不吸顶：FAQ 展开后高度会变，钉住会把底下几条永久藏在视口外 */}
        <aside id="feedback-faq" className="scroll-mt-24 space-y-4 lg:col-span-5 xl:col-span-4">
          <FeedbackProcess />
          <FaqAccordion onAsk={() => scrollTo("feedback-form")} />
        </aside>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/60 pt-4 font-mono text-[12px] uppercase tracking-[0.18em] text-muted">
        <span>SIGNAL CHANNEL · 反馈直达分诊队列</span>
        <span>建议 / Bug / 举报 / 体验 · 一视同仁</span>
      </div>
    </div>
  );
}
