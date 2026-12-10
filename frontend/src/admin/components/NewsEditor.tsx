import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Hash, Loader2, Pin, Save, UserRound } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { NewsPost } from "@/lib/types";

/** 与后端 service/news.go 的常量保持一致，前端先拦一轮省一次请求。 */
const TAGS_MAX = 8;
const TAG_LEN_MAX = 24;

const newsSchema = z.object({
  title: z
    .string()
    .trim()
    .min(4, "标题至少 4 个字符")
    .max(80, "标题最多 80 个字符"),
  summary: z.string().trim().max(280, "摘要最多 280 个字符"),
  body: z.string().trim().min(1, "正文不能为空"),
  coverUrl: z.string().trim().max(500, "封面地址最多 500 个字符"),
  tags: z.string().max(400, "标签输入过长，最多 8 个短标签"),
  pinned: z.boolean(),
  status: z.enum(["draft", "published"]),
});

type NewsFormValues = z.infer<typeof newsSchema>;

interface NewsPayload {
  title: string;
  summary: string;
  body: string;
  coverUrl: string;
  tags: string[];
  pinned: boolean;
  status: "draft" | "published";
}

interface NewsEditorProps {
  open: boolean;
  /** 传 null 表示新建，传对象表示编辑该篇。 */
  post: NewsPost | null;
  onOpenChange: (open: boolean) => void;
}

/** 逗号（中英）、分号、换行都当分隔符，顺手去重去空。 */
function parseTags(raw: string): string[] {
  const out: string[] = [];
  for (const piece of raw.split(/[,，;；\n]/)) {
    const tag = piece.trim();
    if (!tag) continue;
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

function buildDefaults(post: NewsPost | null): NewsFormValues {
  return {
    title: post?.title ?? "",
    summary: post?.summary ?? "",
    body: post?.body ?? "",
    coverUrl: post?.coverUrl ?? "",
    tags: (post?.tags ?? []).join(", "),
    pinned: post?.pinned ?? false,
    status: post?.status === "published" ? "published" : "draft",
  };
}

export function NewsEditor({ open, post, onOpenChange }: NewsEditorProps) {
  const queryClient = useQueryClient();

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors },
  } = useForm<NewsFormValues>({
    resolver: zodResolver(newsSchema),
    defaultValues: buildDefaults(post),
    mode: "onSubmit",
  });

  useEffect(() => {
    if (open) reset(buildDefaults(post));
  }, [open, post, reset]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string | null; payload: NewsPayload }) =>
      vars.id
        ? api.patch<NewsPost>(`/admin/news/${vars.id}`, vars.payload)
        : api.post<NewsPost>("/admin/news", vars.payload),
    onSuccess: (saved, vars) => {
      toast.success(
        vars.id
          ? `《${saved.title}》已保存${saved.status === "published" ? "并前台可见" : "（草稿）"}`
          : `《${saved.title}》已创建${saved.status === "published" ? "并发布" : "，当前为草稿"}`,
      );
      void queryClient.invalidateQueries({ queryKey: qk.admin("news") });
      void queryClient.invalidateQueries({ queryKey: qk.news() });
      void queryClient.invalidateQueries({ queryKey: qk.newsDetail(saved.slug) });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const onSubmit = handleSubmit((values) => {
    const tags = parseTags(values.tags);
    if (tags.length > TAGS_MAX) {
      toast.error(`标签最多 ${TAGS_MAX} 个，当前 ${tags.length} 个`);
      return;
    }
    const tooLong = tags.find((tag) => tag.length > TAG_LEN_MAX);
    if (tooLong) {
      toast.error(`标签「${tooLong}」超过 ${TAG_LEN_MAX} 个字符`);
      return;
    }
    mutation.mutate({
      id: post?.id ?? null,
      payload: {
        title: values.title.trim(),
        summary: values.summary.trim(),
        body: values.body,
        coverUrl: values.coverUrl.trim(),
        tags,
        pinned: values.pinned,
        status: values.status,
      },
    });
  });

  const body = watch("body") ?? "";
  const title = watch("title") ?? "";
  const pending = mutation.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={post ? "编辑资讯" : "新建资讯"}
      description={
        post
          ? "改动会立即写回；已发布资讯在保存后前台同步刷新。"
          : "先落草稿再发布，或直接勾选已发布立即上线。"
      }
      className="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button type="submit" form="news-editor-form" disabled={pending}>
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {pending ? "保存中" : post ? "保存修改" : "创建资讯"}
          </Button>
        </>
      }
    >
      <form id="news-editor-form" className="space-y-4" onSubmit={onSubmit} noValidate>
        {post ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border border-line/70 bg-panel-2/50 px-4 py-2.5 font-mono text-[12px] uppercase tracking-[0.16em] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Hash className="h-3 w-3 text-ember" />
              {post.slug}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <UserRound className="h-3 w-3" />
              {post.authorName || "未知作者"}
            </span>
            <span>更新 {formatDateTime(post.updatedAt)}</span>
            {post.publishedAt ? <span>发布 {formatDateTime(post.publishedAt)}</span> : <span>尚未发布</span>}
          </div>
        ) : null}

        <Field>
          <Label htmlFor="news-title">
            标题 <span className="text-ember">*</span>
          </Label>
          <Input
            id="news-title"
            placeholder="例：冬季邀请赛落幕，Neon Wraiths 夺冠"
            maxLength={80}
            {...register("title")}
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            <FieldError>{errors.title?.message}</FieldError>
            <span className="ml-auto font-mono text-[12px] tabular-nums text-muted">{title.length}/80</span>
          </div>
        </Field>

        <Field>
          <Label htmlFor="news-summary">摘要</Label>
          <Textarea
            id="news-summary"
            placeholder="列表页展示的一句话导语"
            maxLength={280}
            rows={2}
            className="min-h-16"
            {...register("summary")}
          />
          <FieldError>{errors.summary?.message}</FieldError>
        </Field>

        <Field>
          <Label htmlFor="news-body">
            正文 <span className="text-ember">*</span>
          </Label>
          <Textarea
            id="news-body"
            placeholder={"支持空行分段，逐行写即可。\n例：\n第一段……\n\n第二段……"}
            rows={12}
            className="min-h-[268px] resize-y text-[13px] leading-6"
            {...register("body")}
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            <FieldError>{errors.body?.message}</FieldError>
            <span className="ml-auto font-mono text-[12px] tabular-nums text-muted">
              {body.length} 字 · {body.split("\n").filter((line) => line.trim()).length} 行
            </span>
          </div>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="news-cover">封面图地址</Label>
            <Input id="news-cover" placeholder="https://..." maxLength={500} {...register("coverUrl")} />
            <FieldError>{errors.coverUrl?.message}</FieldError>
          </Field>

          <Field>
            <Label htmlFor="news-tags">标签（逗号分隔）</Label>
            <Input id="news-tags" placeholder="赛事, 公告, 版本" maxLength={400} {...register("tags")} />
            <p className="mt-1 font-mono text-[12px] uppercase tracking-[0.14em] text-muted">
              最多 {TAGS_MAX} 个 · 单个 {TAG_LEN_MAX} 字内
            </p>
            <FieldError>{errors.tags?.message}</FieldError>
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <Label htmlFor="news-status">状态</Label>
            <Select id="news-status" {...register("status")}>
              <option value="draft">草稿（前台不可见）</option>
              <option value="published">已发布（前台可见）</option>
            </Select>
            <FieldError>{errors.status?.message}</FieldError>
          </Field>

          <div className="flex flex-col justify-end">
            <Label htmlFor="news-pinned">置顶</Label>
            <label
              htmlFor="news-pinned"
              className="flex h-10 cursor-pointer items-center gap-2.5 border border-line bg-void/60 px-3 text-sm text-ink transition-colors hover:border-ember/50"
            >
              <input
                id="news-pinned"
                type="checkbox"
                className="h-3.5 w-3.5 accent-[var(--accent)]"
                {...register("pinned")}
              />
              <span className="inline-flex items-center gap-1.5 text-[13px]">
                <Pin className="h-3.5 w-3.5 text-ember" />
                列表置顶显示
              </span>
            </label>
          </div>
        </div>

        <div className="space-y-1 border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
          <p>
            slug 由标题自动生成并保证唯一；修改标题不会改动已发布的链接。
          </p>
          <p className="flex items-center gap-1.5">
            <Badge tone="ember">提示</Badge>
            正文只去掉首尾空白，段内换行原样保留，写空行即可分段。
          </p>
        </div>
      </form>
    </Dialog>
  );
}

export default NewsEditor;
