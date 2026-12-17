import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldError, Input, Label } from "@/components/ui/form";
import { api } from "@/lib/api";
import type { OverstatAccountView } from "@/lib/types";

import { overstatMatchText, overstatProfileUrl } from "./shared";

const KEY = ["me", "overstat"] as const;

const STATUS: Record<OverstatAccountView["status"], { label: string; tone: BadgeProps["tone"] }> = {
  bound: { label: "已绑定", tone: "success" },
  pending: { label: "等管理员确认", tone: "flare" },
  rejected: { label: "没通过", tone: "danger" },
};

interface Payload {
  items: OverstatAccountView[];
  limit: number;
}

/**
 * 个人资料里的「Overstat 账号」（2026-12-16 维护者定的）：粘贴主页网址，管理员确认后成绩归过来，最多 3 个。
 * 已经绑定的没有解除按钮：不然可以甩掉打输的小号。通知里的链接是 /profile#overstat。
 */
export function MyOverstatCard() {
  const queryClient = useQueryClient();
  const [link, setLink] = useState("");
  const query = useQuery({ queryKey: KEY, queryFn: () => api.get<Payload>("/me/overstat") });
  const items = query.data?.items ?? [];
  const limit = query.data?.limit ?? 3;
  const used = items.filter((item) => item.status !== "rejected").length;
  const full = used >= limit;

  const add = useMutation({
    mutationFn: (value: string) => api.post<Payload>("/me/overstat", { link: value }),
    onSuccess: (data) => {
      queryClient.setQueryData(KEY, data);
      setLink("");
      toast.success("已提交，等管理员确认");
    },
  });
  const remove = useMutation({
    mutationFn: (item: OverstatAccountView) => api.del<Payload>(`/me/overstat/${item.id}`),
    onSuccess: (data) => queryClient.setQueryData(KEY, data),
    onError: (error: Error) => toast.error(error.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (link.trim() && !add.isPending) add.mutate(link.trim());
  };

  return (
    <Card id="overstat" className="scroll-mt-24 p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-lg font-bold tracking-[0.04em] text-ink">Overstat 账号</h2>
        <Badge tone={full ? "flare" : "muted"}>
          {used}/{limit} 个
        </Badge>
      </div>
      <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
        在{" "}
        <a
          href="https://overstat.gg/players"
          target="_blank"
          rel="noreferrer"
          className="text-ember underline-offset-2 hover:underline"
        >
          overstat.gg
        </a>{" "}
        搜自己的名字，点进主页，把网址粘贴到下面。小号也可以加，成绩会合在一起。绑定后要解除，请找管理员。
      </p>

      {query.isLoading ? (
        <p className="mt-4 text-[13px] text-muted">正在加载…</p>
      ) : query.isError ? (
        <p className="mt-4 text-[13px] text-ember">{query.error.message}</p>
      ) : (
        <>
          {items.length > 0 ? (
            <ul className="mt-4 divide-y divide-line/60 border border-line/70 bg-panel-2/40">
              {items.map((item) => (
                <li key={item.overstatId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={overstatProfileUrl(item)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-w-0 items-center gap-1.5 font-display text-base font-semibold text-ink hover:text-ember"
                      >
                        <span className="truncate">{item.name || item.overstatId}</span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="在 Overstat 打开" />
                      </a>
                      <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
                    </div>
                    <div className="mt-0.5 text-[12px] text-muted">
                      {item.name ? `${item.overstatId} · ` : ""}
                      {overstatMatchText(item)}
                    </div>
                    {item.status === "rejected" && item.note ? (
                      <div className="mt-0.5 text-[12px] text-ember">原因：{item.note}</div>
                    ) : null}
                  </div>
                  {item.status === "bound" ? null : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(item)}
                    >
                      {item.status === "pending" ? "撤回" : "删除"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}

          {full ? null : (
            <form className="mt-4" onSubmit={submit}>
              <Label htmlFor="overstat-link">Overstat 主页网址</Label>
              <div className="flex gap-2">
                <Input
                  id="overstat-link"
                  value={link}
                  onChange={(event) => {
                    setLink(event.target.value);
                    if (add.isError) add.reset();
                  }}
                  placeholder="overstat.gg/player/1234567.名字"
                  autoComplete="off"
                  aria-invalid={add.isError}
                  aria-describedby={add.isError ? "overstat-link-error" : undefined}
                />
                <Button type="submit" className="shrink-0" disabled={!link.trim() || add.isPending}>
                  {add.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  添加
                </Button>
              </div>
              <div id="overstat-link-error" role="alert">
                <FieldError>{add.error?.message}</FieldError>
              </div>
            </form>
          )}
        </>
      )}
    </Card>
  );
}
