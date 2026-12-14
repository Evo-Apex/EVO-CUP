import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import {
  Bug,
  Lightbulb,
  Link2,
  Loader2,
  MessagesSquare,
  RotateCcw,
  Send,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation } from "react-router-dom";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldError, Input, Label, Textarea } from "@/components/ui/form";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

import { FeedbackSuccess, buildReceiptCode, type FeedbackReceipt } from "./FeedbackSuccess";
import { isFeedbackType } from "./meta";
import {
  FEEDBACK_LIMITS,
  FEEDBACK_TYPES,
  FEEDBACK_TYPE_HINT,
  FEEDBACK_TYPE_LABEL,
  defaultFeedbackValues,
  feedbackSchema,
  type FeedbackType,
  type FeedbackValues,
} from "./schema";

/** 四种类型各一个图标：举报用警示盾，避免和「报错」的虫子混在一起。 */
const TYPE_ICON: Record<FeedbackType, LucideIcon> = {
  bug: Bug,
  feature: Lightbulb,
  cheat: ShieldAlert,
  other: MessagesSquare,
};

/** 字数计数：接近上限转 flare，满了转 ember，纯视觉提醒，真正的拦截交给 Zod。 */
function Counter({ value, max }: { value: number; max: number }) {
  const ratio = max > 0 ? value / max : 0;
  return (
    <span
      className={cn(
        "shrink-0 font-mono text-[12px] tabular-nums",
        ratio >= 1 ? "text-ember" : ratio > 0.85 ? "text-flare" : "text-muted/80",
      )}
    >
      {value}/{max}
    </span>
  );
}

/**
 * 回执持久化：sessionStorage 里的键。
 * 刷新页面后仍能看到回执号（页面文案承诺「追问时附上回执号」），
 * 「再提一条 / 清除回执」会把它清掉；7 天后自动过期。
 */
const RECEIPT_STORAGE_KEY = "apexnexus.feedback.receipt";
const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function readStoredReceipt(): FeedbackReceipt | null {
  try {
    const raw = window.sessionStorage.getItem(RECEIPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FeedbackReceipt> | null;
    if (
      !parsed ||
      typeof parsed.code !== "string" ||
      typeof parsed.title !== "string" ||
      typeof parsed.at !== "string" ||
      // 类型字典在扩容（多了 cheat），这里用运行时收窄而不是硬编码三个值，
      // 否则新增类型后老回执会被判成损坏、直接清掉。
      !isFeedbackType(parsed.type)
    ) {
      return null;
    }
    const age = Date.now() - new Date(parsed.at).getTime();
    if (!Number.isFinite(age) || age < 0 || age > RECEIPT_TTL_MS) {
      window.sessionStorage.removeItem(RECEIPT_STORAGE_KEY);
      return null;
    }
    return {
      code: parsed.code,
      type: parsed.type,
      title: parsed.title,
      page: typeof parsed.page === "string" ? parsed.page : "",
      contact: typeof parsed.contact === "string" ? parsed.contact : "",
      at: parsed.at,
    };
  } catch {
    return null;
  }
}

function writeStoredReceipt(receipt: FeedbackReceipt | null) {
  try {
    if (receipt) window.sessionStorage.setItem(RECEIPT_STORAGE_KEY, JSON.stringify(receipt));
    else window.sessionStorage.removeItem(RECEIPT_STORAGE_KEY);
  } catch {
    // 隐私模式或存储不可用：回执只留在内存里，不影响提交本身。
  }
}

/**
 * 左侧反馈表单：RHF + Zod。
 * 登录与否都能提交——未登录走匿名通道，联系方式只用于回访。
 */
export function FeedbackForm() {
  const location = useLocation();
  const user = useAuthStore((state) => state.user);
  const currentPath = `${location.pathname}${location.search}`;

  const [receipt, setReceipt] = useState<FeedbackReceipt | null>(() => readStoredReceipt());
  /** 上一次自动带入的路径：用户手改过就不再覆盖。 */
  const autoPageRef = useRef(currentPath);

  const form = useForm<FeedbackValues>({
    resolver: zodResolver(feedbackSchema),
    defaultValues: defaultFeedbackValues(currentPath, user?.email ?? ""),
    mode: "onSubmit",
  });
  const { errors } = form.formState;
  const type = form.watch("type");
  const titleText = form.watch("title");
  const bodyText = form.watch("body");
  const pageText = form.watch("page");
  const targetText = form.watch("target");
  const isCheat = type === "cheat";

  useEffect(() => {
    if (form.getValues("page") === autoPageRef.current) {
      form.setValue("page", currentPath, { shouldDirty: false, shouldValidate: false });
    }
    autoPageRef.current = currentPath;
  }, [currentPath, form]);

  useEffect(() => {
    // 切走「举报」就把对象清空：否则先填了对象再改回 Bug，
    // 残留的名字会被当成普通反馈悄悄提交上去。
    if (type !== "cheat" && form.getValues("target") !== "") {
      form.setValue("target", "", { shouldDirty: false, shouldValidate: false });
    }
  }, [type, form]);

  const mutation = useMutation({
    mutationFn: (values: FeedbackValues) =>
      api.post<{ id?: string } | null>("/feedback", {
        type: values.type,
        title: values.title,
        body: values.body,
        contact: values.contact,
        page: values.page,
        // 只有举报才带 target：其它类型多传一个字段没有意义，
        // 也会让后台「对象」列出现无主数据。
        ...(values.type === "cheat" ? { target: values.target.trim() } : {}),
      }),
    onSuccess: (created, values) => {
      const next: FeedbackReceipt = {
        code: buildReceiptCode(created?.id),
        type: values.type,
        title: values.title,
        page: values.page,
        contact: values.contact,
        at: new Date().toISOString(),
      };
      setReceipt(next);
      writeStoredReceipt(next);
      toast.success(
        values.type === "cheat" ? "举报已提交，赛事组会尽快核实" : "反馈已提交，正在分诊",
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const submit = form.handleSubmit((values) => mutation.mutate(values));

  const resetForm = (message?: string) => {
    form.reset(defaultFeedbackValues(currentPath, user?.email ?? ""));
    autoPageRef.current = currentPath;
    if (message) toast.success(message);
  };

  const handleAgain = () => {
    setReceipt(null);
    writeStoredReceipt(null);
    resetForm();
  };

  const handleClearReceipt = () => {
    setReceipt(null);
    writeStoredReceipt(null);
    resetForm("回执已清除");
  };

  const useCurrentPage = () => {
    form.setValue("page", currentPath, { shouldDirty: true, shouldValidate: true });
    autoPageRef.current = currentPath;
  };

  return (
    <Card className="overflow-hidden p-0">
      {/* 频道头：左标题右身份，登录与匿名都在这里显形 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 bg-panel-2/50 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="clip-notch-sm flex h-8 w-8 items-center justify-center border border-ember/40 bg-ember/10 text-ember">
            <Send className="h-4 w-4" />
          </span>
          <div>
            <h2 className="font-display text-sm font-semibold uppercase tracking-[0.12em] text-ink">
              提交反馈
            </h2>
            <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted">
              open channel · 无需登录
            </p>
          </div>
        </div>
        {user ? (
          <Badge tone="ion" className="max-w-[180px]">
            <span className="min-w-0 truncate">已登录 · {user.username}</span>
          </Badge>
        ) : (
          <Badge tone="muted">匿名通道</Badge>
        )}
      </div>

      <div className="p-5">
        {receipt ? (
          <FeedbackSuccess receipt={receipt} onAgain={handleAgain} onClear={handleClearReceipt} />
        ) : (
          <form className="space-y-4" onSubmit={submit} noValidate>
            {/* 类型：原生 radio + 样式化标签，键盘方向键可用 */}
            <div>
              <div className="flex items-center justify-between gap-2">
                <Label className="mb-0">反馈类型</Label>
                <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted/70">
                  4 类 · 同一队列
                </span>
              </div>
              <div role="radiogroup" aria-label="反馈类型" className="mt-1.5 grid gap-2 sm:grid-cols-2">
                {FEEDBACK_TYPES.map((value) => {
                  const Icon = TYPE_ICON[value];
                  const active = type === value;
                  return (
                    <label key={value} className="relative block cursor-pointer">
                      <input
                        type="radio"
                        value={value}
                        className="peer sr-only"
                        {...form.register("type")}
                      />
                      <span
                        className={cn(
                          "clip-notch-sm flex h-full flex-col gap-1 border px-3 py-2.5 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ember/25",
                          active
                            ? "border-ember bg-ember/10"
                            : "border-line bg-panel-2/40 hover:border-ember/40",
                        )}
                      >
                        <span
                          className={cn(
                            "flex items-center gap-1.5 font-display text-xs font-semibold uppercase tracking-[0.1em]",
                            active ? "text-ember" : "text-ink",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {FEEDBACK_TYPE_LABEL[value]}
                        </span>
                        <span className="text-[12px] leading-relaxed text-muted">
                          {FEEDBACK_TYPE_HINT[value]}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <FieldError>{errors.type?.message}</FieldError>
            </div>

            {/* 举报专属：没有对象的举报赛事组无从核实，所以这里必填。
                其余类型不渲染该输入，提交体里也不带 target。 */}
            {isCheat ? (
              <Field>
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="feedback-target">
                    被举报对象（EA ID / 昵称） <span className="text-ember">*</span>
                  </Label>
                  <Counter value={targetText.length} max={FEEDBACK_LIMITS.targetMax} />
                </div>
                <Input
                  id="feedback-target"
                  maxLength={FEEDBACK_LIMITS.targetMax}
                  autoComplete="off"
                  placeholder="例：EA ID、游戏昵称或对局里的显示名"
                  aria-invalid={errors.target ? true : undefined}
                  {...form.register("target")}
                />
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted/70">
                  赛事组按这个对象核对对局录像。同一局多人疑似开挂，逐个分开提。
                </p>
                <FieldError>{errors.target?.message}</FieldError>
              </Field>
            ) : null}

            <Field>
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="feedback-title">标题</Label>
                <Counter value={titleText.length} max={FEEDBACK_LIMITS.titleMax} />
              </div>
              <Input
                id="feedback-title"
                maxLength={FEEDBACK_LIMITS.titleMax}
                autoComplete="off"
                placeholder="一句话说清：例如「报名页提交后状态没刷新」"
                aria-invalid={errors.title ? true : undefined}
                {...form.register("title")}
              />
              <FieldError>{errors.title?.message}</FieldError>
            </Field>

            <Field>
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="feedback-body">正文</Label>
                <Counter value={bodyText.length} max={FEEDBACK_LIMITS.bodyMax} />
              </div>
              <Textarea
                id="feedback-body"
                rows={8}
                maxLength={FEEDBACK_LIMITS.bodyMax}
                className="min-h-[180px]"
                placeholder={"按三步写最快定位：\n1. 我在哪一页、点了什么\n2. 我以为会发生什么\n3. 实际发生了什么（有报错直接贴原文）"}
                aria-invalid={errors.body ? true : undefined}
                {...form.register("body")}
              />
              <p className="mt-1.5 font-mono text-[12px] leading-relaxed tracking-[0.06em] text-muted/70">
                能复现的路径比截图更有用；涉密内容请走裁判频道。
              </p>
              <FieldError>{errors.body?.message}</FieldError>
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <Label htmlFor="feedback-contact">联系方式（可选）</Label>
                <Input
                  id="feedback-contact"
                  maxLength={FEEDBACK_LIMITS.contactMax}
                  autoComplete="off"
                  placeholder="QQ / 邮箱 / Discord"
                  {...form.register("contact")}
                />
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted/70">
                  {user
                    ? "已登录：留空也能按账号回访。"
                    : "未登录也能提交，留一个可回访的联系方式即可。"}
                </p>
                <FieldError>{errors.contact?.message}</FieldError>
              </Field>

              <Field>
                <div className="mb-1.5 flex items-baseline justify-between gap-2">
                  <Label htmlFor="feedback-page" className="mb-0">
                    页面路径
                  </Label>
                  <button
                    type="button"
                    onClick={useCurrentPage}
                    className="shrink-0 font-mono text-[13px] uppercase tracking-[0.18em] text-muted transition-colors hover:text-ember"
                  >
                    用当前页
                  </button>
                </div>
                <Input
                  id="feedback-page"
                  maxLength={FEEDBACK_LIMITS.pageMax}
                  className="font-mono text-xs"
                  {...form.register("page")}
                />
                <p className="mt-1.5 flex items-start gap-1 text-[13px] leading-relaxed text-muted/70">
                  <Link2 className="mt-0.5 h-3 w-3 shrink-0 text-ember" />
                  自动带入当前页面路径，用于定位问题。
                </p>
                <FieldError>{errors.page?.message}</FieldError>
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 border-t border-line/70 pt-4">
              <Button type="submit" size="lg" disabled={mutation.isPending} className="min-w-36">
                {mutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                {mutation.isPending ? "发送中" : "发送反馈"}
              </Button>
              <Button
                type="button"
                size="lg"
                variant="ghost"
                disabled={mutation.isPending}
                onClick={() => resetForm("表单已清空")}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                清空
              </Button>
              <span className="ml-auto hidden max-w-[220px] truncate font-mono text-[11px] uppercase tracking-[0.18em] text-muted/70 sm:block">
                {pageText.length > 0 ? pageText : "page=—"}
              </span>
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}

export default FeedbackForm;
