import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search, Trash2, UserPlus, UsersRound } from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, regStatusLabel } from "@/lib/format";
import type { TeamBrief } from "@/lib/types";

import {
  EmptyBlock,
  Meta,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
} from "../components/AdminKit";

/**
 * 赛事战队管理：针对一场赛事手动添加 / 删除战队。
 *
 * 添加走 POST /admin/tournaments/:id/registrations（运营拍板，不走选手侧
 * 报名闸）；删除复用 bulk-delete 的 registrations 资源（单条 ids），
 * 与报名管理页同一套名额副作用，不另开口径。
 */

interface ManageRegRow {
  id: string;
  status: string;
  createdAt: string;
  team: TeamBrief | null;
  teamSize?: number;
  roster?: { id: string; name: string }[];
  contactQq?: string;
}

export function TeamManagePanel({
  tournament,
  open = true,
}: {
  tournament: { id: string; title: string } | null;
  open?: boolean;
}) {
  const queryClient = useQueryClient();
  const tournamentId = tournament?.id ?? "";

  const [keyword, setKeyword] = useState("");
  const [search, setSearch] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(keyword.trim().toLowerCase()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    if (!open) {
      setKeyword("");
      setSearch("");
      setConfirmId(null);
    }
  }, [open]);

  const regsQuery = useQuery({
    queryKey: qk.admin("registrations", `manage:${tournamentId}`),
    queryFn: () =>
      api.get<{ items: ManageRegRow[] }>(
        `/admin/registrations?tournamentId=${encodeURIComponent(tournamentId)}`,
      ),
    enabled: open && Boolean(tournamentId),
  });

  const teamsQuery = useQuery({
    queryKey: qk.admin("teams", `manage:${search}`),
    queryFn: () =>
      api.get<{ items: TeamBrief[] }>(`/admin/teams?q=${encodeURIComponent(search)}&limit=20`),
    enabled: open,
  });

  const rows = regsQuery.data?.items ?? [];
  // 「已在阵中」只挡活记录：withdrawn / disqualified 的队后端走复活分支，
  // 界面上不该把它们灰掉，否则移出过的队再也加不回来。
  const takenTeamIds = new Set(
    rows
      .filter((row) => ["pending", "confirmed", "waitlist"].includes(row.status))
      .map((row) => row.team?.id)
      .filter(Boolean),
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "tournaments"] });
  };

  const addMutation = useMutation({
    mutationFn: (teamId: string) =>
      api.post<ManageRegRow>(`/admin/tournaments/${encodeURIComponent(tournamentId)}/registrations`, {
        teamId,
      }),
    onSuccess: (saved) => {
      toast.success(`战队「${saved.team?.name ?? ""}」已添加进本场赛事`);
      setConfirmId(null);
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const removeMutation = useMutation({
    mutationFn: (registrationId: string) =>
      api.post<{ deleted?: number }>("/admin/bulk-delete", {
        resource: "registrations",
        ids: [registrationId],
      }),
    onSuccess: () => {
      toast.success("战队已移出本场赛事");
      setConfirmId(null);
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const pending = addMutation.isPending || removeMutation.isPending;

  return (
    <div className="space-y-4">
        <div className="border border-line/70 bg-void/30 p-3">
          <Label htmlFor="team-manage-search" className="mb-1.5 block">
            添加战队
          </Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              id="team-manage-search"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜战队名 / 缩写…"
              className="pl-8"
              autoComplete="off"
            />
          </div>
          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto">
            {teamsQuery.isLoading ? (
              <p className="px-1 py-2 text-[12px] text-muted">加载战队…</p>
            ) : (teamsQuery.data?.items ?? []).length === 0 ? (
              <p className="px-1 py-2 text-[12px] text-muted">没搜到战队</p>
            ) : (
              (teamsQuery.data?.items ?? []).map((team) => {
                const taken = takenTeamIds.has(team.id);
                return (
                  <div
                    key={team.id}
                    className="flex items-center gap-2 border border-line/50 bg-void/20 px-2 py-1.5"
                  >
                    <TeamLogo src={team.logoUrl} name={team.name} size="xs" />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                      {team.name}
                      {team.tag ? (
                        <span className="ml-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                          {team.tag}
                        </span>
                      ) : null}
                    </span>
                    {taken ? (
                      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted/70">
                        已在阵中
                      </span>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 gap-1.5 px-2"
                        disabled={pending}
                        onClick={() => addMutation.mutate(team.id)}
                      >
                        <UserPlus className="h-3.5 w-3.5" />
                        添加
                      </Button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-center gap-2">
            <UsersRound className="h-3.5 w-3.5 text-muted" />
            <Meta>当前报名（{rows.length}）</Meta>
            {regsQuery.isFetching ? <Loader2 className="h-3 w-3 animate-spin text-muted" /> : null}
          </div>
          <TableWrap>
            <table className="w-full">
              <THead>
                <TR>
                  <TH className="w-[34%]">战队</TH>
                  <TH className="w-[16%]">状态</TH>
                  <TH className="w-[12%]">阵容</TH>
                  <TH className="w-[16%]">联系 QQ</TH>
                  <TH className="w-[14%]">报名时间</TH>
                  <TH className="w-12 text-right">操作</TH>
                </TR>
              </THead>
              <tbody>
                {regsQuery.isLoading ? (
                  <TR>
                    <TD colSpan={6}>
                      <p className="py-3 text-[12px] text-muted">加载报名…</p>
                    </TD>
                  </TR>
                ) : rows.length === 0 ? (
                  <TR>
                    <TD colSpan={6}>
                      <EmptyBlock title="还没有战队报名" hint="上面搜一支战队，点「添加」放进本场赛事" />
                    </TD>
                  </TR>
                ) : (
                  rows.map((row) => (
                    <TR key={row.id}>
                      <TD>
                        <div className="flex items-center gap-2">
                          <TeamLogo src={row.team?.logoUrl} name={row.team?.name ?? "?"} size="xs" />
                          <span className="min-w-0 truncate text-[12px] text-ink">
                            {row.team?.name ?? "——"}
                            {row.team?.tag ? (
                              <span className="ml-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                                {row.team.tag}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      </TD>
                      <TD>
                        <Badge tone={row.status === "confirmed" ? "success" : row.status === "withdrawn" || row.status === "disqualified" ? "danger" : "ion"}>
                          {regStatusLabel(row.status)}
                        </Badge>
                      </TD>
                      <TD className="font-mono text-[12px] tabular-nums text-muted">
                        {row.roster?.length ?? row.teamSize ?? 0} 人
                      </TD>
                      <TD className="font-mono text-[12px] text-muted">{row.contactQq || "——"}</TD>
                      <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                        {formatDateTime(row.createdAt)}
                      </TD>
                      <TD className="text-right">
                        {confirmId === row.id ? (
                          <span className="inline-flex items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-ember"
                              disabled={pending}
                              onClick={() => removeMutation.mutate(row.id)}
                            >
                              确认移出
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2"
                              disabled={pending}
                              onClick={() => setConfirmId(null)}
                            >
                              取消
                            </Button>
                          </span>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title="移出本场赛事"
                            aria-label={`移出《${tournament?.title ?? ""}》的战队 ${row.team?.name ?? ""}`}
                            onClick={() => setConfirmId(row.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </TD>
                    </TR>
                  ))
                )}
              </tbody>
            </table>
          </TableWrap>
        </div>
      </div>
  );
}

/** 弹窗壳：赛事列表行入口用；独立页 TournamentTeams 直接挂面板，口径不分叉。 */
export function TeamManageDialog({
  tournament,
  open,
  onOpenChange,
}: {
  tournament: { id: string; title: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="赛事战队管理"
      description={tournament ? `《${tournament.title}》· 手动添加 / 删除参赛战队` : undefined}
      className="max-w-3xl"
    >
      <TeamManagePanel tournament={tournament} open={open} />
    </Dialog>
  );
}