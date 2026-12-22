import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IdCard, Medal, Search } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/form";
import medalImage from "@/features/medals/astra.webp";
import { metalKey, type MetalAward } from "@/features/medals/metal";
import { PlayerCardDialog } from "@/features/player/PlayerCardDialog";
import { usePlayerCardDialog } from "@/features/player/usePlayerCard";
import { MemberAvatar } from "@/features/team/shared";
import { api, ApiError, qk } from "@/lib/api";
import { EmptyBlock, ErrorBlock, SkeletonRows, Toolbar, ToolbarField } from "./AdminKit";
import { Pager } from "./Pager";

type Player = {
  id: string;
  username: string;
  nickname: string;
  avatarUrl: string;
  eaId: string;
  status: "none" | MetalAward["status"];
  awardedAt: string | null;
};
type Players = { items: Player[]; total: number; awarded: number };

const actions = {
  none: {
    label: "颁发勋章", action: "grant", success: "已获勋章和免审资格",
    detail: "勋章将显示在选手档案和名片中。免审仅对后续金属杯报名生效，已有报名保持原状态。",
  },
  exempt: {
    label: "撤销勋章", action: "revoke", success: "已撤销勋章并取消免审",
    detail: "选手档案和名片将移除这枚勋章，金属杯免审资格同时取消。名单尚未公布时，凭该选手资格自动过审的战队将退回待审。人工审核通过的战队和已公布的名单不受影响。",
  },
} as const;

export function MetalMedalPanel() {
  const cache = useQueryClient();
  const card = usePlayerCardDialog();
  const [keyword, setKeyword] = useState("");
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const [selection, setSelection] = useState<Player | null>(null);
  const [note, setNote] = useState("");

  const pendingSearch = keyword.trim() !== term;
  useEffect(() => {
    if (!pendingSearch) return;
    const timer = window.setTimeout(() => {
      setTerm(keyword.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [keyword, pendingSearch]);

  const params = new URLSearchParams({
    q: term, status: filter, limit: String(size), offset: String((page - 1) * size),
  }).toString();
  const query = useQuery({
    queryKey: qk.admin("metal-medals", params),
    queryFn: () => api.get<Players>(`/admin/metal-medals?${params}`),
    enabled: !pendingSearch,
    refetchOnWindowFocus: "always",
  });
  const data = pendingSearch ? undefined : query.data;
  // 筛选结果在操作后可能少一页，例如给最后一名未获章选手颁奖。
  useEffect(() => {
    if (data && page > 1 && (page - 1) * size >= data.total) {
      setPage(Math.max(1, Math.ceil(data.total / size)));
    }
  }, [data, page, size]);

  const change = useMutation({
    mutationFn: (player: Player) => api.patch(`/admin/metal-medals/${encodeURIComponent(player.id)}`, {
      action: actions[player.status].action,
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
    onSuccess: (_, player) => {
      toast.success(`${player.username} · ${actions[player.status].success}`);
      setSelection(null);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) setSelection(null);
      toast.error(error.message);
    },
    onSettled: async (_, error, player) => {
      const keys: (readonly string[])[] = [["admin", "metal-medals"], metalKey(player.id)];
      if (!error) {
        for (const key of ["registrations", "admin-registrations", "team-roster", "tournaments", "stats", "audit"]) {
          keys.push(["admin", key]);
        }
        keys.push(["me", "registrations"], ["tournament"], ["tournaments"]);
      }
      await Promise.all(keys.map((queryKey) => cache.invalidateQueries({ queryKey })));
    },
  });

  function confirm() {
    if (!selection || change.isPending || query.isFetching) return;
    if (data?.items.find((player) => player.id === selection.id)?.status !== selection.status) {
      setSelection(null);
      toast.warning("该选手的勋章状态已变更，请重新确认。");
      return;
    }
    change.mutate(selection);
  }

  return (
    <>
      <Toolbar>
        <ToolbarField label="搜索选手" htmlFor="medal-player" className="w-full sm:max-w-xs">
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-3 size-4 text-muted" />
            <Input id="medal-player" type="search" placeholder="用户名 / 昵称 / EA ID" className="pl-9"
              value={keyword} onChange={(e) => setKeyword(e.target.value)} />
          </div>
        </ToolbarField>
        <ToolbarField label="勋章状态" htmlFor="medal-status" className="min-w-36">
          <Select id="medal-status" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}>
            <option value="all">全部选手</option>
            <option value="exempt">已获章 · 免审</option>
            <option value="none">未获章</option>
          </Select>
        </ToolbarField>
        <span className="py-3 text-xs text-muted tabular-nums" role="status">{data ? `共 ${data.total} 人` : ""}</span>
        <div className="flex gap-4 py-3 text-xs text-muted tabular-nums sm:ml-auto">
          <span>全站持章免审 <strong className="text-ion">{data?.awarded ?? "—"}</strong> 人</span>
        </div>
      </Toolbar>

      {!pendingSearch && query.isError ? (
        <ErrorBlock title="选手列表加载失败" message={query.error.message} onRetry={() => void query.refetch()} />
      ) : !data ? <SkeletonRows /> : data.total === 0 ? (
        <EmptyBlock title="没有匹配的选手" action={
          <Button variant="outline" size="sm" onClick={() => { setKeyword(""); setTerm(""); setFilter("all"); setPage(1); }}>
            清空筛选
          </Button>
        } />
      ) : (
        <ul className="divide-y divide-line/60">
          {data.items.map((player) => (
            <li key={player.id} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-panel-2/40">
              <MemberAvatar name={player.username} avatarUrl={player.avatarUrl} className="size-10 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink" title={player.username}>
                  {player.username}
                  {player.nickname && player.nickname !== player.username && (
                    <span className="ml-2 text-xs font-normal text-muted">{player.nickname}</span>
                  )}
                </p>
                <p className="truncate font-mono text-xs text-muted">EA ID · {player.eaId || "未填写"}</p>
              </div>
              <div className="flex items-center gap-2 sm:w-36">
                {player.status === "none" ? <span className="text-[13px] text-muted">未获章</span> : (
                  <>
                    <img src={medalImage} alt="已获章" className="size-8" />
                    <Badge tone="success">免审</Badge>
                  </>
                )}
              </div>
              <div className="flex w-full justify-end gap-2 sm:w-auto">
                <Button variant="ghost" size="sm" aria-label={`查看 ${player.username} 的名片`}
                  onClick={() => card.openPlayer(player.id, player)}>
                  <IdCard className="size-4" /> 查看名片
                </Button>
                <Button variant="outline" size="sm" className="min-w-28"
                  aria-label={`${actions[player.status].label} · ${player.username}`}
                  disabled={change.isPending || query.isFetching}
                  onClick={() => { setSelection(player); setNote(""); }}>
                  {player.status === "none" && <Medal className="size-4" />}
                  {actions[player.status].label}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > 25 && (
        <Pager total={data.total} page={page} pageSize={size} onPage={setPage} onPageSize={setSize} />
      )}
      <PlayerCardDialog {...card.dialogProps} />
      {selection && (
        <Dialog
          open
          onOpenChange={() => { if (!change.isPending) setSelection(null); }}
          title={actions[selection.status].label}
          description="金属杯 · 铸星 · 碎晶"
          footer={
            <>
              <Button variant="ghost" disabled={change.isPending} onClick={() => setSelection(null)}>返回</Button>
              <Button variant={selection.status === "exempt" ? "danger" : "primary"}
                disabled={change.isPending || query.isFetching || query.isError} onClick={confirm}>
                {change.isPending ? "提交中…" : `确认${actions[selection.status].label}`}
              </Button>
            </>
          }
        >
          <div className="flex items-center gap-4">
            <img src={medalImage} alt="" className="size-16" />
            <div className="min-w-0">
              <p className="break-all font-semibold text-ink">{selection.username}</p>
              <p className="break-all font-mono text-xs text-muted">EA ID · {selection.eaId || "未填写"}</p>
              <p className="mt-2 text-sm leading-relaxed text-ink">{actions[selection.status].detail}</p>
            </div>
          </div>
          <div className="mt-4">
            <Label htmlFor="metal-medal-note">操作备注（选填，仅后台可见，最多 120 字）</Label>
            <Textarea id="metal-medal-note" value={note} maxLength={120} disabled={change.isPending}
              onChange={(e) => setNote(e.target.value)} />
          </div>
        </Dialog>
      )}
    </>
  );
}
