import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Send, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select } from "@/components/ui/form";
import { api } from "@/lib/api";
import type { LFTView, TeamView } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

const ROLES = [
  { value: "assault", label: "突击" },
  { value: "skirmisher", label: "游击" },
  { value: "recon", label: "侦察" },
  { value: "controller", label: "控制" },
  { value: "support", label: "支援" },
];

const TIERS = ["青铜", "白银", "黄金", "白金", "钻石", "大师", "猎杀"];

export function LftStrip() {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [tier, setTier] = useState("钻石");
  const [roles, setRoles] = useState<string[]>(["assault"]);

  const lftQuery = useQuery({
    queryKey: ["lft", "open"],
    queryFn: () => api.get<{ items: LFTView[] }>("/lft"),
  });

  const teamsQuery = useQuery({
    queryKey: ["my-teams"],
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
  });

  const captainTeam = (teamsQuery.data?.items ?? []).find((team) => team.captainId === user?.id);

  const invite = useMutation({
    mutationFn: (userId: string) =>
      api.post("/lft/invites", { teamId: captainTeam?.id, userId }),
    onSuccess: () => toast.success("邀请已发出"),
    onError: (error) => toast.error((error as Error).message),
  });

  const publish = useMutation({
    mutationFn: () => api.put("/me/lft", { note, preferredRoles: roles, rankTier: tier }),
    onSuccess: () => {
      toast.success("自由人挂牌已发布");
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["lft"] });
    },
    onError: (error) => toast.error((error as Error).message),
  });

  const items = (lftQuery.data?.items ?? []).slice(0, 6);

  return (
    <section className="border border-line/70 bg-panel/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/60 pb-3">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.24em] text-ion">FREE AGENTS</div>
          <h3 className="mt-1 font-display text-lg font-semibold text-ink">自由人挂牌 · 已并入组队大厅</h3>
          <p className="mt-1 text-xs text-muted">
            不再单独维护自由人页面；这里的挂牌会同步到求组筛选，队长可直接邀请入队。
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)} disabled={!token}>
          <UserPlus className="h-3.5 w-3.5" />
          发布挂牌
        </Button>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {lftQuery.isLoading ? (
          <div className="text-xs text-muted">正在读取自由人…</div>
        ) : items.length === 0 ? (
          <div className="text-xs text-muted">暂无开放的自由人，发一条挂牌让队长找到你。</div>
        ) : (
          items.map((item) => (
            <div key={item.id} className="flex items-start gap-3 border border-line/60 bg-void/40 p-3">
              {item.avatarUrl ? (
                <img src={item.avatarUrl} alt="" className="h-9 w-9 object-cover" />
              ) : (
                <span className="flex h-9 w-9 items-center justify-center bg-white/5 font-display text-sm text-muted">
                  {item.username.slice(0, 2).toUpperCase()}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-display text-sm font-semibold text-ink">{item.username}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  <Badge tone="muted">{item.rankTier || "段位未填"}</Badge>
                  {(item.preferredRoles ?? []).map((role) => (
                    <Badge key={role} tone="ion">
                      {ROLES.find((r) => r.value === role)?.label ?? role}
                    </Badge>
                  ))}
                </div>
                <p className="mt-1 line-clamp-1 text-[11px] text-muted">{item.note || "开放求组中"}</p>
              </div>
              {captainTeam ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={invite.isPending}
                  onClick={() => invite.mutate(item.userId)}
                  title={`以 ${captainTeam.name} 邀请`}
                >
                  <Send className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          ))
        )}
      </div>

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="发布自由人挂牌"
        description="挂牌后队长可在组队大厅直接邀请你入队。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button onClick={() => publish.mutate()} disabled={publish.isPending || !token}>
              发布
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field>
            <Label>求组说明</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="在线时间、想打的赛事、能否指挥…" />
          </Field>
          <Field>
            <Label>段位</Label>
            <Select value={tier} onChange={(e) => setTier(e.target.value)}>
              {TIERS.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </Select>
          </Field>
          <Field>
            <Label>常用定位</Label>
            <div className="flex flex-wrap gap-2">
              {ROLES.map((role) => {
                const active = roles.includes(role.value);
                return (
                  <button
                    key={role.value}
                    type="button"
                    onClick={() =>
                      setRoles((prev) =>
                        active ? prev.filter((item) => item !== role.value) : [...prev, role.value],
                      )
                    }
                    className={`border px-3 py-1.5 text-xs ${
                      active ? "border-ember bg-ember/10 text-ember" : "border-line text-muted"
                    }`}
                  >
                    {role.label}
                  </button>
                );
              })}
            </div>
          </Field>
        </div>
      </Dialog>
    </section>
  );
}
