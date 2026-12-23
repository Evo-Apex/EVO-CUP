import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Field, FieldError, Input, Label } from "@/components/ui/form";
import { overstatProfileUrl } from "@/features/overstat/shared";
import { api } from "@/lib/api";
import { eloKeys, refreshElo } from "./elo/shared";

interface Account {
  overstatId: string;
  name: string;
  source: "auto" | "manual" | "unknown";
}

type Edit = { type: "add" } | { type: "replace" | "unlink"; oldId: string };
const sources = { auto: "自动匹配", manual: "手动绑定", unknown: "未记录" };
const actions = { add: "绑定", replace: "更换", unlink: "解绑" };
const accountLimit = 3;

export function refreshBindings(client: QueryClient) {
  refreshElo(client);
  for (const key of ["users", "overstat-claims", "post-review", "player-stats", "match-results", "laurels", "audit", "todos"]) {
    void client.invalidateQueries({ queryKey: ["admin", key] });
  }
  void client.invalidateQueries({ queryKey: ["me", "overstat"] });
}

export function OverstatLink({ overstatId, name = "" }: { overstatId: string; name?: string }) {
  return (
    <a
      className="inline-flex max-w-full items-center gap-1 break-all text-ink underline decoration-line underline-offset-4 hover:text-ember"
      href={overstatProfileUrl({ overstatId, name })}
      target="_blank"
      rel="noopener noreferrer"
      title="打开 Overstat 选手主页"
    >
      {name && <span className="truncate">{name}</span>}
      <span className="shrink-0 font-mono">#{overstatId}</span>
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
    </a>
  );
}

export function PlayerOverstatAccounts({ userId, username }: { userId: string; username: string }) {
  const client = useQueryClient();
  const path = `/admin/elo/accounts/${encodeURIComponent(userId)}`;
  const query = useQuery({
    queryKey: [...eloKeys.all, "accounts", userId],
    queryFn: () => api.get<{ items: Account[] }>(path),
    refetchOnMount: "always",
    retry: false,
  });
  const accounts = query.data?.items ?? [];
  const [edit, setEdit] = useState<Edit | null>(null);
  const [link, setLink] = useState("");
  const mutation = useMutation({
    mutationFn: (change: Edit) => {
      if (change.type === "add") return api.post("/admin/elo/accounts", { userId, link: link.trim() });
      if (change.type === "replace") return api.patch(path, { oldId: change.oldId, link: link.trim() });
      return api.patch(`/admin/elo/players/${encodeURIComponent(change.oldId)}`, { userId: "", expectedUserId: userId });
    },
    onSuccess: (_, change) => {
      toast.success(`已${actions[change.type]} Overstat 账号`);
      setEdit(null);
      refreshBindings(client);
    },
    onError: () => void query.refetch(),
  });
  function start(next: Edit | null) {
    mutation.reset();
    setEdit(next);
    setLink("");
  }

  const oldId = edit && edit.type !== "add" ? edit.oldId : "";
  const needsLink = edit?.type !== "unlink";
  // 仅预览编号，原链接仍交给后端 parseOverstatRef 校验和解析。
  const nextId = link.trim().match(/^(?:(?:https?:\/\/)?(?:www\.)?overstat\.gg\/player\/)?(\d{1,10})(?:\.[^/?#]*)?(?:[/?#].*)?$/)?.[1];
  const issue = oldId && !accounts.some((item) => item.overstatId === oldId)
    ? "原账号的绑定已变化，请取消后重新选择。"
    : edit?.type === "add" && accounts.length >= accountLimit
      ? "已达绑定上限，请取消后选择要更换的账号。"
      : needsLink && link.trim() && !nextId
        ? "请填写 Overstat 选手主页链接或数字编号。"
        : nextId && accounts.some((item) => item.overstatId === nextId)
          ? "该编号已绑定到当前选手。"
          : null;
  const busy = mutation.isPending || query.isFetching;

  return (
    <section className="border border-line bg-void/20 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 px-3 py-2">
        <h3 className="font-semibold text-ink">
          Overstat 账号 {query.data && <span className="ml-1 font-mono text-muted">{accounts.length}/{accountLimit}</span>}
        </h3>
        {!edit && query.data && !query.error && accounts.length < accountLimit && (
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => start({ type: "add" })}>
            <Plus className="h-3.5 w-3.5" aria-hidden />手动绑定
          </Button>
        )}
      </div>
      {query.error ? (
        <div role="alert" className="flex items-center justify-between gap-2 p-3 text-ember">
          {query.error.message}
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void query.refetch()}>重试</Button>
        </div>
      ) : query.isLoading ? (
        <p className="p-3 text-muted" role="status">正在读取绑定账号…</p>
      ) : !accounts.length ? (
        <p className="p-3 text-muted">暂未绑定 Overstat 账号</p>
      ) : (
        <ul className="divide-y divide-line/50">
          {accounts.map(({ overstatId, name, source }) => (
            <li key={overstatId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <OverstatLink overstatId={overstatId} name={name} />
                <p className="text-xs text-muted">来源 · {sources[source] ?? sources.unknown}</p>
              </div>
              {!edit && (
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => start({ type: "replace", oldId: overstatId })}>更换</Button>
                  <Button type="button" size="sm" variant="danger" disabled={busy} onClick={() => start({ type: "unlink", oldId: overstatId })}>解绑</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <div className="space-y-3 border-t border-line bg-void/30 p-3">
          <div className="flex flex-wrap items-center gap-2 break-all text-ink">
            {username} · {actions[edit.type]} Overstat 账号
            {oldId && <OverstatLink overstatId={oldId} />}
            {nextId && <>{oldId && "→"}<OverstatLink overstatId={nextId} /></>}
          </div>
          {needsLink && (
            <Field>
              <Label htmlFor="player-overstat-link">新账号主页链接或编号</Label>
              <Input
                id="player-overstat-link"
                placeholder="overstat.gg/player/1234567.名字"
                autoComplete="off"
                value={link}
                disabled={mutation.isPending}
                onChange={(event) => {
                  mutation.reset();
                  setLink(event.target.value);
                }}
              />
            </Field>
          )}
          <p className="leading-relaxed text-muted">仅修改所选编号。系统会更新历史成绩归属并重算 ELO，其他编号的绑定保持不变。</p>
          <div role="alert"><FieldError>{issue ?? mutation.error?.message}</FieldError></div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={mutation.isPending} onClick={() => start(null)}>取消</Button>
            <Button
              type="button"
              size="sm"
              variant={needsLink ? "primary" : "danger"}
              disabled={busy || Boolean(query.error || issue) || (needsLink && !nextId)}
              onClick={() => mutation.mutate(edit)}
            >
              {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              确认{actions[edit.type]}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
