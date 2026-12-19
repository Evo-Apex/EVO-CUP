import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Search,
  Trash2,
  UserMinus,
  UserPlus,
  UsersRound,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, regStatusLabel, thumbUrl } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { RegistrationRosterEntry, RosterVerifyBrief, TeamView } from "@/lib/types";

import {
  EmptyBlock,
  Meta,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
} from "../components/AdminKit";
import { TeamDossierDialog } from "./TeamDossierDialog";
import { ImageLightbox } from "./ImageLightbox";
import { ReviewBadge, TeamReviewDialog } from "./TeamReviewDialog";

/**
 * 赛事战队管理：针对一场赛事手动添加 / 删除战队。
 *
 * 添加走 POST /admin/tournaments/:id/registrations（运营拍板，不走选手侧
 * 报名闸）；删除复用 bulk-delete 的 registrations 资源（单条或批量），
 * 与报名管理页同一套名额副作用，不另开口径。
 *
 * 添加区与报名列表各自分页（10 条/页）：添加区支持队名过滤、只看可添加、
 * 页内多选批量添加（逐条提交、失败汇总进 toast）；报名列表支持过滤、
 * 多选批量移出。点队名开战队档案弹窗。队伍数据一次拉全 200 支，
 * 添加区 / 档案弹窗共用这份映射，不再各发请求。
 */

interface ManageRegRow {
  id: string;
  status: string;
  /** 赛位：main 正赛 / substitute 替补（后端 RegistrationView.slot）。 */
  slot?: string;
  createdAt: string;
  team: { id: string; name: string; tag: string; logoUrl: string } | null;
  teamSize?: number;
  roster?: RegistrationRosterEntry[];
  contactQq?: string;
  lastRankScreenshotUrl?: string;
  seasonBadges?: string[];
  /** 审核材料源（波 L2）：后端摊平的队员验证资料快照。 */
  rosterVerifications?: RosterVerifyBrief[];
  /** 审核维度（波 L）：空串 = 本场没开审核闸。 */
  reviewStatus?: string;
  reviewNote?: string;
  reviewedAt?: string | null;
}

/** 列表截图缩略图（波 L2 换源）：队员验证资料的两张截图，行里摆前两张 + 余数。 */
function rowShots(row: ManageRegRow): { url: string; label: string }[] {
  const shots: { url: string; label: string }[] = [];
  for (const member of row.rosterVerifications ?? []) {
    const name = member.nickname || member.username || "队员";
    if (member.rankScreenshotUrl) {
      shots.push({ url: member.rankScreenshotUrl, label: `${name} · 上赛季排位` });
    }
    if (member.historyRankScreenshotUrl) {
      shots.push({ url: member.historyRankScreenshotUrl, label: `${name} · 历史段位` });
    }
  }
  return shots;
}

const PICKER_PAGE_SIZE = 10;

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
  const [teamFilter, setTeamFilter] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  // 移出报名（留行）的二次确认：与硬删的 confirmId 互斥，一行同时只摆一个确认态。
  const [confirmKeepId, setConfirmKeepId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dossierTeamId, setDossierTeamId] = useState<string | null>(null);
  // 审核区状态（波 L）：审核筛选、单条审核弹窗、截图灯箱、批量补充说明。
  const [reviewFilter, setReviewFilter] = useState<"all" | "pending" | "info_requested" | "approved" | "rejected">("all");
  const [reviewRowId, setReviewRowId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [bulkInfoOpen, setBulkInfoOpen] = useState(false);
  const [bulkNote, setBulkNote] = useState("");
  // 添加区自己的状态：分页 + 多选 + 只看可添加。报名列表不分页——
  // 单场赛事最多 20 支队（Papa 2026-12-18 口径），一屏放得下。
  const [pickerPage, setPickerPage] = useState(1);
  const [pickerSelected, setPickerSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [hideTaken, setHideTaken] = useState(false);
  // 添加区的赛位选择：正赛占名额，替补不占名额等「顶上」。
  const [addSlot, setAddSlot] = useState<"main" | "substitute">("main");

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(keyword.trim().toLowerCase()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    if (!open) {
      setKeyword("");
      setSearch("");
      setTeamFilter("");
      setConfirmId(null);
      setSelectedIds(new Set());
      setDossierTeamId(null);
      setPickerPage(1);
      setPickerSelected(new Set());
      setHideTaken(false);
      setReviewRowId(null);
      setLightboxUrl(null);
      setBulkInfoOpen(false);
      setBulkNote("");
    }
  }, [open]);

  useEffect(() => {
    setPickerPage(1);
  }, [tournamentId, search, hideTaken]);

  const regsQuery = useQuery({
    queryKey: qk.admin("registrations", `manage:${tournamentId}`),
    queryFn: () =>
      api.get<{ items: ManageRegRow[] }>(
        `/admin/registrations?tournamentId=${encodeURIComponent(tournamentId)}`,
      ),
    enabled: open && Boolean(tournamentId),
  });

  // 队伍映射：添加区与档案弹窗共用，一次拉全 200 支。
  const teamsMapQuery = useQuery({
    queryKey: qk.admin("teams", "manage-dossier"),
    queryFn: () => api.get<{ items: TeamView[] }>("/admin/teams?limit=200"),
    enabled: open,
  });

  const rows = regsQuery.data?.items ?? [];
  // 「已在阵中」只挡活记录：withdrawn / disqualified 的队后端走复活分支，
  // 界面上不该把它们灰掉，否则移出过的队再也加不回来。
  const takenTeamIds = useMemo(
    () =>
      new Set(
        rows
          .filter((row) => ["pending", "confirmed", "waitlist"].includes(row.status))
          .map((row) => row.team?.id)
          .filter(Boolean),
      ),
    [rows],
  );

  // ---- 添加区：过滤 + 分页 + 多选 ----
  const allTeams = teamsMapQuery.data?.items ?? [];
  const pickerRows = useMemo(() => {
    const needle = search;
    return allTeams
      .filter((team) => {
        if (needle) {
          const name = team.name.toLowerCase();
          const tag = (team.tag ?? "").toLowerCase();
          if (!name.includes(needle) && !tag.includes(needle)) return false;
        }
        if (hideTaken && takenTeamIds.has(team.id)) return false;
        return true;
      })
      .slice((pickerPage - 1) * PICKER_PAGE_SIZE, pickerPage * PICKER_PAGE_SIZE);
  }, [allTeams, search, hideTaken, takenTeamIds, pickerPage]);

  const pickerPages = Math.max(1, Math.ceil((allTeams.filter((team) => {
    if (search) {
      const name = team.name.toLowerCase();
      const tag = (team.tag ?? "").toLowerCase();
      if (!name.includes(search) && !tag.includes(search)) return false;
    }
    if (hideTaken && takenTeamIds.has(team.id)) return false;
    return true;
  }).length) / PICKER_PAGE_SIZE));

  const togglePicker = (id: string) => {
    setPickerSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filteredRows = useMemo(() => {
    const needle = teamFilter.trim().toLowerCase();
    return rows.filter((row) => {
      // 审核筛选（波 L）：低段位赛一屏只看某一档审核状态。
      if (reviewFilter !== "all" && (row.reviewStatus ?? "") !== reviewFilter) return false;
      if (!needle) return true;
      const name = (row.team?.name ?? "").toLowerCase();
      const tag = (row.team?.tag ?? "").toLowerCase();
      return name.includes(needle) || tag.includes(needle);
    });
  }, [rows, teamFilter, reviewFilter]);

  // 赛位计数：正赛占名额的那批 + 替补那批，表头一眼看满没满。
  const mainSlotCount = useMemo(() => rows.filter((row) => row.slot !== "substitute").length, [rows]);
  const subSlotCount = rows.length - mainSlotCount;

  // 数据栏（波 L）：跟用户管理页同款 StatCard，口径是本场全部报名。
  const reviewStats = useMemo(() => {
    const count = (predicate: (row: ManageRegRow) => boolean) => rows.filter(predicate).length;
    return {
      total: rows.length,
      pending: count((row) => row.reviewStatus === "pending"),
      info: count((row) => row.reviewStatus === "info_requested"),
      approved: count((row) => row.reviewStatus === "approved"),
      rejected: count((row) => row.reviewStatus === "rejected"),
      sub: subSlotCount,
    };
  }, [rows, subSlotCount]);

  const pageIds = useMemo(() => filteredRows.map((row) => row.id), [filteredRows]);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
  const togglePage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) pageIds.forEach((id) => next.delete(id));
      else pageIds.forEach((id) => next.add(id));
      return next;
    });
  };
  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "tournaments"] });
  };

  const addMutation = useMutation({
    mutationFn: (vars: { teamId: string; slot: "main" | "substitute" }) =>
      api.post<ManageRegRow>(
        `/admin/tournaments/${encodeURIComponent(tournamentId)}/registrations`,
        { teamId: vars.teamId, slot: vars.slot },
      ),
    onSuccess: (saved) => {
      toast.success(`战队「${saved.team?.name ?? ""}」已添加进本场赛事`);
      setConfirmId(null);
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  // 批量添加：逐条提交（服务端逐条判定 409/复活），失败项汇总进 toast。
  const batchAddMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const failed: string[] = [];
      for (const id of ids) {
        try {
          await api.post<ManageRegRow>(
            `/admin/tournaments/${encodeURIComponent(tournamentId)}/registrations`,
            { teamId: id, slot: addSlot },
          );
        } catch {
          failed.push(id);
        }
      }
      return { ok: ids.length - failed.length, failed: failed.length };
    },
    onSuccess: (result) => {
      if (result.failed > 0) {
        toast.success(`添加 ${result.ok} 支，${result.failed} 支被拒绝（已在阵中？）`);
      } else {
        toast.success(`${result.ok} 支战队已添加进本场赛事`);
      }
      setPickerSelected(new Set());
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  // 替补顶上：替补赛位晋升正赛，向分配器要空位（正队没腾位就是满的）。
  const promoteMutation = useMutation({
    mutationFn: (registrationId: string) =>
      api.post<ManageRegRow>(`/admin/registrations/${encodeURIComponent(registrationId)}/actions`, {
        action: "promote-substitute",
      }),
    onSuccess: (saved) => {
      toast.success(`「${saved.team?.name ?? ""}」已顶上正赛名额`);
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

  // 移出报名·留行 / 恢复（波 M3）：与审核同一条动作端点。withdraw 把报名改成
  // 已退赛、释放名额、行与历史留下（赛事进入后期阶段后硬删会被 409 拦下，
  // 引导的就是这条）；restore 把 withdrawn / disqualified 拉回正赛或候补。
  const keepRemoveMutation = useMutation({
    mutationFn: (registrationId: string) =>
      api.post<ManageRegRow>(`/admin/registrations/${encodeURIComponent(registrationId)}/actions`, {
        action: "withdraw",
      }),
    onSuccess: (saved) => {
      toast.success(`「${saved.team?.name ?? ""}」已移出报名，行与历史保留`);
      setConfirmKeepId(null);
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (registrationId: string) =>
      api.post<ManageRegRow>(`/admin/registrations/${encodeURIComponent(registrationId)}/actions`, {
        action: "restore",
      }),
    onSuccess: (saved) => {
      toast.success(`「${saved.team?.name ?? ""}」已恢复回本场`);
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const bulkRemoveMutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post<{ deleted?: number; failed?: unknown[] }>("/admin/bulk-delete", {
        resource: "registrations",
        ids,
      }),
    onSuccess: (result, vars) => {
      const failed = Array.isArray(result?.failed) ? result.failed.length : 0;
      toast.success(
        failed > 0
          ? `移出 ${vars.length - failed} 支，${failed} 支被拒绝`
          : `${vars.length} 支战队已移出本场赛事`,
      );
      setSelectedIds(new Set());
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  // 批量审核（波 L）：走报名批量动作端点，与单条审核同一条服务路径。
  const bulkReviewMutation = useMutation({
    mutationFn: (vars: { action: string; note?: string }) =>
      api.post<{ items?: ManageRegRow[]; failed?: { id: string; message: string }[] }>(
        "/admin/registrations/actions",
        { ids: [...selectedIds], action: vars.action, note: vars.note ?? "" },
      ),
    onSuccess: (result, vars) => {
      const failed = result?.failed?.length ?? 0;
      const label =
        vars.action === "review-approve"
          ? "审核通过"
          : vars.action === "review-reject"
            ? "审核驳回"
            : "已要求补充材料";
      toast.success(
        failed > 0
          ? `${label} ${selectedCount - failed} 条，${failed} 条被拒绝`
          : `${label} ${selectedCount} 条`,
      );
      setSelectedIds(new Set());
      setBulkInfoOpen(false);
      setBulkNote("");
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const pending =
    addMutation.isPending ||
    batchAddMutation.isPending ||
    removeMutation.isPending ||
    bulkRemoveMutation.isPending ||
    bulkReviewMutation.isPending;
  const selectedCount = selectedIds.size;
  const pickerSelectedCount = pickerSelected.size;
  const dossierTeam =
    allTeams.find((team) => team.id === dossierTeamId) ?? null;
  const dossierReg = rows.find((row) => row.team?.id === dossierTeamId) ?? null;
  const reviewRow = rows.find((row) => row.id === reviewRowId) ?? null;
  const reviewTeam = allTeams.find((team) => team.id === reviewRow?.team?.id) ?? null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <StatCard label="报名总数" value={reviewStats.total} />
        <StatCard label="待审核" value={reviewStats.pending} tone="warning" />
        <StatCard label="待补充" value={reviewStats.info} tone="ember" />
        <StatCard label="审核通过" value={reviewStats.approved} />
        <StatCard label="已驳回" value={reviewStats.rejected} tone="ember" />
        <StatCard label="替补席" value={reviewStats.sub} />
      </div>

      <div className="border border-line/70 bg-void/30 p-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <Label htmlFor="team-manage-search" className="block">
            添加战队
          </Label>
          <label className="ml-auto flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <input
              type="checkbox"
              checked={hideTaken}
              onChange={(event) => setHideTaken(event.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-ember"
            />
            只看可添加
          </label>
          <Select
            className="h-7 w-24 text-[12px]"
            value={addSlot}
            onChange={(event) => setAddSlot(event.target.value as "main" | "substitute")}
            aria-label="添加赛位"
          >
            <option value="main">正赛</option>
            <option value="substitute">替补</option>
          </Select>
          {pickerSelectedCount > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1.5 px-2 text-ember"
              disabled={pending}
              onClick={() => batchAddMutation.mutate([...pickerSelected])}
            >
              <UserPlus className="h-3.5 w-3.5" />
              添加选中（{pickerSelectedCount}）
            </Button>
          ) : null}
        </div>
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
        <div className="mt-2 max-h-72 space-y-1 overflow-y-auto">
          {teamsMapQuery.isLoading ? (
            <p className="px-1 py-2 text-[12px] text-muted">加载战队…</p>
          ) : pickerRows.length === 0 ? (
            <p className="px-1 py-2 text-[12px] text-muted">
              {allTeams.length === 0 ? "还没有战队" : "没搜到战队，或都被过滤掉了"}
            </p>
          ) : (
            pickerRows.map((team) => {
              const taken = takenTeamIds.has(team.id);
              return (
                <div
                  key={team.id}
                  className="flex items-center gap-2 border border-line/50 bg-void/20 px-2 py-1.5"
                >
                  <input
                    type="checkbox"
                    checked={pickerSelected.has(team.id)}
                    onChange={() => togglePicker(team.id)}
                    aria-label={`选择战队 ${team.name}`}
                    className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-ember"
                  />
                  <TeamLogo src={team.logoUrl} name={team.name} size="xs" />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                    {team.name}
                    {team.tag ? (
                      <span className="ml-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                        {team.tag}
                      </span>
                    ) : null}
                    <span className="ml-1.5 font-mono text-[11px] text-muted/70">
                      {team.memberCount ?? 0} 人
                    </span>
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
                      onClick={() => addMutation.mutate({ teamId: team.id, slot: addSlot })}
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
        <div className="mt-2 flex items-center justify-between gap-2">
          <Meta>共 {pickerPages * PICKER_PAGE_SIZE > allTeams.length ? allTeams.length : pickerPages * PICKER_PAGE_SIZE} 支可列</Meta>
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              disabled={pickerPage <= 1}
              onClick={() => setPickerPage(pickerPage - 1)}
              aria-label="添加区上一页"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <span className="min-w-12 text-center font-mono text-[12px] tabular-nums text-muted">
              {pickerPage} / {pickerPages}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              disabled={pickerPage >= pickerPages}
              onClick={() => setPickerPage(pickerPage + 1)}
              aria-label="添加区下一页"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <UsersRound className="h-3.5 w-3.5 text-muted" />
          <Meta>当前报名（{filteredRows.length}）</Meta>
          <span className="font-mono text-[11px] tabular-nums text-muted/70">
            正 {mainSlotCount} · 补 {subSlotCount}
          </span>
          {regsQuery.isFetching ? <Loader2 className="h-3 w-3 animate-spin text-muted" /> : null}
          <div className="ml-auto flex items-center gap-2">
            <Select
              className="h-7 w-28 text-[12px]"
              value={reviewFilter}
              onChange={(event) =>
                setReviewFilter(event.target.value as typeof reviewFilter)
              }
              aria-label="审核筛选"
            >
              <option value="all">全部审核</option>
              <option value="pending">待审核</option>
              <option value="info_requested">待补充</option>
              <option value="approved">审核通过</option>
              <option value="rejected">已驳回</option>
            </Select>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={teamFilter}
                onChange={(event) => setTeamFilter(event.target.value)}
                placeholder="过滤队名…"
                className="h-7 w-40 pl-8 text-[12px]"
                autoComplete="off"
              />
            </div>
            {selectedCount > 0 ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2"
                  title="批量审核通过"
                  disabled={pending}
                  onClick={() => bulkReviewMutation.mutate({ action: "review-approve" })}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  通过（{selectedCount}）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2 text-ember"
                  title="批量审核驳回"
                  disabled={pending}
                  onClick={() => bulkReviewMutation.mutate({ action: "review-reject" })}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  驳回
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1 px-2 text-flare"
                  title="批量要求补充材料"
                  disabled={pending}
                  onClick={() => setBulkInfoOpen(true)}
                >
                  <MessageSquareText className="h-3.5 w-3.5" />
                  补充
                </Button>
              </>
            ) : null}
            {selectedCount > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1.5 px-2 text-ember"
                disabled={pending}
                onClick={() => bulkRemoveMutation.mutate([...selectedIds])}
              >
                <Trash2 className="h-3.5 w-3.5" />
                移出选中（{selectedCount}）
              </Button>
            ) : null}
          </div>
        </div>
        <TableWrap>
          <table className="w-full">
            <THead>
              <TH className="w-8">
                <input
                  type="checkbox"
                  checked={allPageSelected}
                  onChange={togglePage}
                  disabled={pageIds.length === 0}
                  aria-label="选择本页全部"
                  className="h-3.5 w-3.5 cursor-pointer accent-ember"
                />
              </TH>
              <TH className="w-[22%]">战队</TH>
              <TH className="w-[11%]">状态</TH>
              <TH className="w-[13%]">审核</TH>
              <TH className="w-[12%]">截图</TH>
              <TH className="w-[7%]">阵容</TH>
              <TH className="w-[10%]">联系 QQ</TH>
              <TH className="w-[13%]">报名时间</TH>
              <TH className="w-28 text-right">操作</TH>
            </THead>
            <tbody>
              {regsQuery.isLoading ? (
                <TR>
                  <TD colSpan={9}>
                    <p className="py-3 text-[12px] text-muted">加载报名…</p>
                  </TD>
                </TR>
              ) : filteredRows.length === 0 ? (
                <TR>
                  <TD colSpan={9}>
                    <EmptyBlock
                      title={teamFilter ? "没有匹配的战队" : "还没有战队报名"}
                      hint={teamFilter ? "换个过滤词试试" : "上面搜一支战队，点「添加」放进本场赛事"}
                    />
                  </TD>
                </TR>
              ) : (
                filteredRows.map((row) => (
                  <TR key={row.id}>
                    <TD>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(row.id)}
                        onChange={() => toggleRow(row.id)}
                        aria-label={`选择 ${row.team?.name ?? row.id}`}
                        className="h-3.5 w-3.5 cursor-pointer accent-ember"
                      />
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={row.team?.logoUrl} name={row.team?.name ?? "?"} size="xs" />
                        <button
                          type="button"
                          className="min-w-0 truncate text-left text-[12px] text-ink hover:underline"
                          title={`查看 ${row.team?.name ?? ""} 的战队档案`}
                          onClick={() => setDossierTeamId(row.team?.id ?? null)}
                        >
                          {row.team?.name ?? "——"}
                          {row.team?.tag ? (
                            <span className="ml-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                              {row.team.tag}
                            </span>
                          ) : null}
                        </button>
                      </div>
                    </TD>
                    <TD>
                      <Badge
                        tone={
                          row.status === "confirmed"
                            ? "success"
                            : row.status === "withdrawn" || row.status === "disqualified"
                              ? "danger"
                              : "ion"
                        }
                      >
                        {regStatusLabel(row.status)}
                      </Badge>
                      {row.slot === "substitute" ? (
                        <Badge tone="muted">替补</Badge>
                      ) : null}
                    </TD>
                    <TD>
                      <div className="flex flex-col items-start gap-0.5">
                        <ReviewBadge status={row.reviewStatus} />
                        {row.reviewNote ? (
                          <span
                            className="max-w-full truncate font-mono text-[10px] text-muted"
                            title={row.reviewNote}
                          >
                            {row.reviewNote}
                          </span>
                        ) : null}
                      </div>
                    </TD>
                    <TD>
                      <div className="flex items-center gap-1">
                        {rowShots(row).slice(0, 2).map((shot) => (
                          <button
                            key={shot.url + shot.label}
                            type="button"
                            title={shot.label}
                            onClick={() => setLightboxUrl(shot.url)}
                            className="border border-line/70 bg-void/40 p-0.5 transition hover:border-ember/60"
                          >
                            <img
                                src={thumbUrl(shot.url)}
                                alt={shot.label}
                                onError={(event) => {
                                  const el = event.currentTarget;
                                  if (el.dataset.thumbFallback !== shot.url) {
                                    el.dataset.thumbFallback = shot.url;
                                    el.src = shot.url;
                                  }
                                }}
                                className="h-8 w-10 object-cover"
                              />
                          </button>
                        ))}
                        {rowShots(row).length > 2 ? (
                          <span className="font-mono text-[10px] tabular-nums text-muted">
                            +{rowShots(row).length - 2}
                          </span>
                        ) : null}
                        {rowShots(row).length === 0 ? (
                          <span className="font-mono text-[11px] text-muted">无</span>
                        ) : null}
                      </div>
                    </TD>
                    <TD className="font-mono text-[12px] tabular-nums text-muted">
                      {row.roster?.length ?? row.teamSize ?? 0} 人
                    </TD>
                    <TD className="font-mono text-[12px] text-muted">{row.contactQq || "——"}</TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD className="text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        title="审核这条报名"
                        aria-label={`审核 ${row.team?.name ?? ""} 的报名`}
                        onClick={() => setReviewRowId(row.id)}
                      >
                        <ClipboardCheck className="h-3.5 w-3.5" />
                      </Button>
                      {row.slot === "substitute" &&
                      row.status !== "withdrawn" &&
                      row.status !== "disqualified" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-ember"
                          disabled={pending}
                          onClick={() => promoteMutation.mutate(row.id)}
                        >
                          顶上
                        </Button>
                      ) : null}
                      {row.status === "withdrawn" || row.status === "disqualified" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-ion"
                          disabled={pending || restoreMutation.isPending}
                          title="恢复回本场（已退赛 / 已判罚）"
                          aria-label={`恢复 ${row.team?.name ?? ""} 的报名`}
                          onClick={() => restoreMutation.mutate(row.id)}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      ) : confirmKeepId === row.id ? (
                        <span className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-ion"
                            disabled={pending || keepRemoveMutation.isPending}
                            onClick={() => keepRemoveMutation.mutate(row.id)}
                          >
                            确认移出·留行
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2"
                            disabled={pending}
                            onClick={() => setConfirmKeepId(null)}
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
                          title="移出报名（保留行与历史）"
                          aria-label={`移出《${tournament?.title ?? ""}》的战队 ${row.team?.name ?? ""} 的报名`}
                          onClick={() => {
                            setConfirmId(null);
                            setConfirmKeepId(row.id);
                          }}
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </Button>
                      )}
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

      <TeamDossierDialog
        team={dossierTeam}
        reg={dossierReg}
        open={Boolean(dossierTeamId)}
        onOpenChange={(next) => {
          if (!next) setDossierTeamId(null);
        }}
      />

      <TeamReviewDialog
        row={reviewRow}
        team={reviewTeam}
        tournamentTitle={tournament?.title ?? ""}
        open={Boolean(reviewRow)}
        onOpenChange={(next) => {
          if (!next) setReviewRowId(null);
        }}
        onDone={invalidate}
      />

      <ImageLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />

      <Dialog
        open={bulkInfoOpen}
        onOpenChange={setBulkInfoOpen}
        title="批量要求补充材料"
        description={`对选中的 ${selectedCount} 条报名发送补充说明`}
        className="max-w-md"
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="bulk-review-note">补充说明（随通知发给队长）</Label>
            <Textarea
              id="bulk-review-note"
              rows={3}
              value={bulkNote}
              onChange={(event) => setBulkNote(event.target.value.slice(0, 120))}
              placeholder="例：补一张带 ID 的段位截图"
            />
            <p className="mt-1 text-right font-mono text-[11px] tabular-nums text-muted">
              {bulkNote.length} / 120
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setBulkInfoOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={pending || bulkNote.trim().length === 0}
              onClick={() =>
                bulkReviewMutation.mutate({
                  action: "review-request-info",
                  note: bulkNote.trim(),
                })
              }
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              发送
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/** 数据栏格子：跟用户管理页同款样式，波 L 抄过来放在面板顶部。 */
function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "warning" | "ember";
}) {
  return (
    <div className="border border-line/70 bg-void/30 px-3 py-2">
      <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div
        className={cn(
          "mt-1 font-display text-xl font-bold tabular-nums",
          tone === "warning" ? "text-flare" : tone === "ember" ? "text-ember" : "text-ink",
        )}
      >
        {value}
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