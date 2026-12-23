import { useEffect, useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Loader2,
  RotateCcw,
  Search,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, thumbUrl } from "@/lib/format";
import { entryModeOf } from "@/lib/entry_slots";
import { cn } from "@/lib/utils";
import type { TeamView } from "@/lib/types";

import {
  EmptyBlock,
  Meta,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
} from "../components/AdminKit";
import { StatCard } from "./AdminStats";
import { TeamDossierDialog } from "./TeamDossierDialog";
import { ImageLightbox } from "./ImageLightbox";
import {
  medalReview, registrationSeatLabel, ReviewActions, ReviewBadge, reviewResult, TeamReviewDialog,
  type ReviewAction, type ReviewRegRow,
} from "./TeamReviewDialog";

function reviewGroup(row: ManageRegRow) {
  if (row.status === "withdrawn" || row.status === "disqualified") return "inactive";
  return row.reviewStatus === "rejected" ? "info_requested" : row.reviewStatus;
}

interface ManageRegRow extends ReviewRegRow {
  teamSize?: number;
}

/** 列表截图缩略图（波 L2 换源）：队员验证资料的两张截图，行里摆前两张 + 余数。 */
function rowShots(row: ManageRegRow, pendingOnly: boolean): { url: string; label: string }[] {
  const shots: { url: string; label: string }[] = [];
  for (const member of row.rosterVerifications ?? []) {
    if (pendingOnly && member.userId && (member.metalExempt || member.greenExempt)) continue;
    const name = member.nickname || member.username || "队员";
    const suffix = member.mercenary ? " · 雇佣兵" : "";
    if (member.rankScreenshotUrl) {
      shots.push({ url: member.rankScreenshotUrl, label: `${name}${suffix} · 上赛季排位` });
    }
    if (member.historyRankScreenshotUrl) {
      shots.push({ url: member.historyRankScreenshotUrl, label: `${name}${suffix} · 历史段位` });
    }
  }
  return shots;
}

const PICKER_PAGE_SIZE = 10;

export function TeamManagePanel({
  tournament,
  open = true,
  scope = "admin",
}: {
  tournament: { id: string; title: string; kind?: string; entryMode?: string; rosterPublished?: boolean; reviewRequired?: boolean } | null;
  open?: boolean;
  /** 波 P7：organizer = 队长 / 组织者的我的赛事工作台，接口走 /organizer/* 前缀（归属闸在服务层）。 */
  scope?: "admin" | "organizer";
}) {
  const queryClient = useQueryClient();
  const tournamentId = tournament?.id ?? "";
  const prefix = scope === "organizer" ? "/organizer" : "/admin";

  const [keyword, setKeyword] = useState("");
  const [search, setSearch] = useState("");
  const [teamFilter, setTeamFilter] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dossierTeamId, setDossierTeamId] = useState<string | null>(null);
  const [reviewFilter, setReviewFilter] = useState("all");
  const [reviewRowId, setReviewRowId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  // 添加区自己的状态：分页 + 多选 + 只看可添加。报名列表不分页——
  // 单场赛事最多 20 支队（Papa 2026-12-18 口径），一屏放得下。
  const [pickerPage, setPickerPage] = useState(1);
  const pickerId = useId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSelected, setPickerSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [hideTaken, setHideTaken] = useState(false);
  // 战队赛公布名单前，手动添加的主队也只进入待选名单。
  const [addSlot, setAddSlot] = useState<"main" | "substitute">("main");

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(keyword.trim().toLowerCase()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    setKeyword("");
    setSearch("");
    setTeamFilter("");
    setSelectedIds(new Set());
    setDossierTeamId(null);
    setPickerOpen(false);
    setPickerPage(1);
    setPickerSelected(new Set());
    setHideTaken(false);
    setReviewRowId(null);
    setReviewFilter("all");
    setAddSlot("main");
    setLightboxUrl(null);
  }, [open, tournamentId]);

  useEffect(() => {
    setPickerPage(1);
  }, [tournamentId, search, hideTaken]);

  const regsQuery = useQuery({
    queryKey: qk.admin(`${scope}-registrations`, `manage:${tournamentId}`),
    queryFn: () =>
      api.get<{ items: ManageRegRow[]; published?: boolean }>(
        `${prefix}/registrations?tournamentId=${encodeURIComponent(tournamentId)}`,
      ),
    enabled: open && Boolean(tournamentId),
  });

  // 队伍映射：添加区与档案弹窗共用，一次拉全 200 支。
  // organizer 作用域走公开战队列表（同一个 TeamView 形状），不碰 /admin/teams。
  const teamsMapQuery = useQuery({
    queryKey: qk.admin(`${scope}-teams`, "manage-dossier"),
    queryFn: () =>
      api.get<{ items: TeamView[] }>(
        scope === "organizer" ? "/teams?limit=200" : "/admin/teams?limit=200",
      ),
    enabled: open,
  });

  const rows = useMemo(() => (regsQuery.data?.items ?? []).map((row) =>
    tournament?.reviewRequired && !row.reviewStatus && row.status === "pending"
      ? { ...row, reviewStatus: "pending" }
      : row,
  ), [regsQuery.data, tournament?.reviewRequired]);
  const manualSelection = scope === "admin" && tournament && tournament.kind !== "community" && entryModeOf(tournament) === "teams";
  const beforeSelection = manualSelection && !(regsQuery.data?.published ?? tournament?.rosterPublished);
  // 移出后可重新添加。取消资格的战队必须先由管理员明确恢复。
  const takenTeamIds = useMemo(
    () =>
      new Set(
        rows
          .filter((row) => row.status !== "withdrawn")
          .map((row) => row.team?.id)
          .filter(Boolean),
      ),
    [rows],
  );

  // ---- 添加区：过滤 + 分页 + 多选 ----
  const allTeams = teamsMapQuery.data?.items ?? [];
  // 波 P19：过滤一次，切片和页数共用——原来 pickerPages 又把同一段 filter 抄了一遍。
  const pickerFiltered = useMemo(
    () =>
      allTeams.filter((team) => {
        if (search) {
          const name = team.name.toLowerCase();
          const tag = (team.tag ?? "").toLowerCase();
          if (!name.includes(search) && !tag.includes(search)) return false;
        }
        if (hideTaken && takenTeamIds.has(team.id)) return false;
        return true;
      }),
    [allTeams, search, hideTaken, takenTeamIds],
  );
  const pickerRows = useMemo(
    () => pickerFiltered.slice((pickerPage - 1) * PICKER_PAGE_SIZE, pickerPage * PICKER_PAGE_SIZE),
    [pickerFiltered, pickerPage],
  );
  const pickerPages = Math.max(1, Math.ceil(pickerFiltered.length / PICKER_PAGE_SIZE));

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
      if (reviewFilter !== "all" && reviewGroup(row) !== reviewFilter) return false;
      if (!needle) return true;
      const name = (row.team?.name ?? "").toLowerCase();
      const tag = (row.team?.tag ?? "").toLowerCase();
      return name.includes(needle) || tag.includes(needle);
    }).map((row) => {
      const medal = medalReview(row);
      return { row, medal, shots: rowShots(row, !!medal?.mixed) };
    });
  }, [rows, teamFilter, reviewFilter]);

  // 审核资格与席位分别统计，保留的退赛记录不计入本场有效报名。
  const reviewStats = useMemo(() => {
    const active = rows.filter((row) => reviewGroup(row) !== "inactive");
    const count = (predicate: (row: ManageRegRow) => boolean) => active.filter(predicate).length;
    return {
      total: active.length,
      pending: count((row) => row.reviewStatus === "pending"),
      info: count((row) => reviewGroup(row) === "info_requested"),
      approved: count((row) => row.reviewStatus === "approved"),
      inactive: rows.length - active.length,
      main: count((row) => row.status === "confirmed" && row.slot !== "substitute"),
      waitlist: count((row) => row.status === "waitlist"),
      sub: count((row) => row.slot === "substitute"),
    };
  }, [rows]);

  const pageIds = useMemo(() => filteredRows.filter(({ row }) => reviewGroup(row) !== "inactive").map(({ row }) => row.id), [filteredRows]);
  const selected = pageIds.filter((id) => selectedIds.has(id));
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
    void queryClient.invalidateQueries({ queryKey: qk.admin(`${scope}-registrations`, `manage:${tournamentId}`) });
    void queryClient.invalidateQueries({ queryKey: ["admin", "team-roster", tournamentId] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "registrations"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "tournaments"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "stats"] });
    void queryClient.invalidateQueries({ queryKey: ["tournaments"] });
  };

  const addMutation = useMutation({
    mutationFn: (vars: { teamId: string; slot: "main" | "substitute" }) =>
      api.post<ManageRegRow>(
        `${prefix}/tournaments/${encodeURIComponent(tournamentId)}/registrations`,
        { teamId: vars.teamId, slot: vars.slot },
      ),
    onSuccess: (saved) => {
      toast.success(`战队「${saved.team?.name ?? ""}」已添加 · ${registrationSeatLabel(saved)}`);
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
            `${prefix}/tournaments/${encodeURIComponent(tournamentId)}/registrations`,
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
      api.post<ManageRegRow>(`${prefix}/registrations/${encodeURIComponent(registrationId)}/actions`, {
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

  const restoreMutation = useMutation({
    mutationFn: (registrationId: string) =>
      api.post<ManageRegRow>(`${prefix}/registrations/${encodeURIComponent(registrationId)}/actions`, {
        action: "restore",
      }),
    onSuccess: (saved) => {
      toast.success(`「${saved.team?.name ?? ""}」已恢复 · ${registrationSeatLabel(saved)}`);
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const bulkReviewMutation = useMutation({
    mutationFn: (vars: ReviewAction & { ids: string[] }) =>
      api.post<{ failed?: { id: string; message: string }[] }>(`${prefix}/registrations/actions`, vars),
    onSuccess: (result, vars) => {
      const failed = result.failed ?? [];
      const done = vars.ids.length - failed.length;
      if (failed.length) {
        toast.error(`成功 ${done} 支，失败 ${failed.length} 支。${failed[0].message}`);
      } else {
        toast.success(`${reviewResult[vars.action]} · ${done} 支战队`);
      }
      setSelectedIds(new Set(failed.map((item) => item.id)));
      invalidate();
    },
    onError: (error) => {
      toast.error((error as Error).message);
    },
  });

  const pending =
    promoteMutation.isPending ||
    restoreMutation.isPending ||
    addMutation.isPending ||
    batchAddMutation.isPending ||
    bulkReviewMutation.isPending;
  const pickerSelectedCount = pickerSelected.size;
  const dossierTeam =
    allTeams.find((team) => team.id === dossierTeamId) ?? null;
  const dossierReg = rows.find((row) => row.team?.id === dossierTeamId) ?? null;
  const reviewRow = rows.find((row) => row.id === reviewRowId) ?? null;
  const reviewTeam = allTeams.find((team) => team.id === reviewRow?.team?.id) ?? null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <StatCard label="有效报名" value={reviewStats.total} />
        <StatCard label="待审核" value={reviewStats.pending} tone="warning" />
        <StatCard label="退回修改" value={reviewStats.info} tone="ember" />
        <StatCard label="审核通过" value={reviewStats.approved} />
        <StatCard label="替补席" value={reviewStats.sub} />
        <StatCard label="已移出或取消资格" value={reviewStats.inactive} />
      </div>

      {beforeSelection && (
        <p className="text-[13px] leading-5 text-muted">
          {tournament?.reviewRequired ? "审核通过仅获得待选资格。" : null}请在「参赛名单」中勾选正选。公布时，其余合格战队按报名时间进入候补。
        </p>
      )}
      {scope === "admin" && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 gap-2"
          aria-expanded={pickerOpen}
          aria-controls={pickerId}
          onClick={() => setPickerOpen((value) => !value)}
        >
          <UserPlus className="size-4" aria-hidden />
          手动添加战队
          {pickerSelectedCount > 0 && <span>（已选 {pickerSelectedCount}）</span>}
          <ChevronDown aria-hidden className={cn("size-4", pickerOpen && "rotate-180")} />
        </Button>
      )}
      <div id={pickerId} hidden={scope === "admin" && !pickerOpen} className="border border-line/70 bg-void/30 p-3">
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
            <option value="main">{beforeSelection ? "待选" : "正赛"}</option>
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
                    disabled={taken || pending}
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
                      {rows.some((row) => row.team?.id === team.id && row.status === "disqualified") ? "已取消资格" : "已在阵中"}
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
            正选 {reviewStats.main} · 候补 {reviewStats.waitlist}
          </span>
          {regsQuery.isFetching ? <Loader2 className="h-3 w-3 animate-spin text-muted" /> : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Select
              className="h-7 w-28 text-[12px]"
              value={reviewFilter}
              onChange={(event) => {
                setReviewFilter(event.target.value);
                setSelectedIds(new Set());
              }}
              aria-label="审核筛选"
            >
              <option value="all">全部审核</option>
              <option value="pending">待审核</option>
              <option value="info_requested">退回修改</option>
              <option value="approved">审核通过</option>
              <option value="inactive">已移出或取消资格</option>
            </Select>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={teamFilter}
                onChange={(event) => {
                  setTeamFilter(event.target.value);
                  setSelectedIds(new Set());
                }}
                placeholder="过滤队名…"
                className="h-7 w-40 pl-8 text-[12px]"
                autoComplete="off"
              />
            </div>
          </div>
        </div>
        {selected.length > 0 && (
          <ReviewActions
            key={selected.join(",")}
            count={selected.length}
            busy={pending}
            onSubmit={(request) => bulkReviewMutation.mutate({ ...request, ids: selected })}
          />
        )}
        <TableWrap>
          <table className="w-full">
            <THead>
              <TH className="w-8">
                <input
                  type="checkbox"
                  checked={allPageSelected}
                  onChange={togglePage}
                  disabled={pending || pageIds.length === 0}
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
              <TH className="w-40 text-right">操作</TH>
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
                      title={rows.length ? "没有匹配的战队" : "还没有战队报名"}
                      hint={rows.length ? "请调整筛选条件" : scope === "admin" ? "可展开「手动添加战队」搜索并添加" : "上面搜一支战队，点「添加」放进本场赛事"}
                    />
                  </TD>
                </TR>
              ) : (
                filteredRows.map(({ row, medal, shots }) => (
                  <TR key={row.id}>
                    <TD>
                      <input
                        type="checkbox"
                        checked={reviewGroup(row) !== "inactive" && selectedIds.has(row.id)}
                        disabled={pending || reviewGroup(row) === "inactive"}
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
                        {registrationSeatLabel(row)}
                      </Badge>
                    </TD>
                    <TD>
                      <div className="flex flex-col items-start gap-0.5">
                        {reviewGroup(row) !== "inactive" && <ReviewBadge status={row.reviewStatus} />}
                        {medal && <span className="text-xs leading-5 text-ion">{medal.text}</span>}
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
                        {shots.slice(0, 2).map((shot) => (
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
                        {shots.length > 2 ? (
                          <span className="font-mono text-[10px] tabular-nums text-muted">
                            +{shots.length - 2}
                          </span>
                        ) : null}
                        {shots.length === 0 ? (
                          <span className="font-mono text-[11px] text-muted">无</span>
                        ) : null}
                      </div>
                    </TD>
                    <TD className="font-mono text-[12px] tabular-nums text-muted">
                      {row.roster?.length ?? row.teamSize ?? 0} 人
                      {(row.roster ?? []).filter((entry) => entry.mercenary).length > 0 ? (
                        <span className="ml-1 text-flare">
                          含 {(row.roster ?? []).filter((entry) => entry.mercenary).length} 雇佣兵
                        </span>
                      ) : null}
                    </TD>
                    <TD className="font-mono text-[12px] text-muted">{row.contactQq || "——"}</TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD className="text-right">
                      {/* 波 P2：操作格从裸 inline 按钮改成 flex 并排——窄 TD 里 inline-block
                          会换行叠成两排，又小又难点；整排放大一号并固定不换行。 */}
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2.5"
                          disabled={pending}
                          aria-label={`${reviewGroup(row) === "inactive" ? "查看" : "审核"} ${row.team?.name ?? ""} 的报名`}
                          onClick={() => setReviewRowId(row.id)}
                        >
                          <ClipboardCheck className="h-4 w-4" />{reviewGroup(row) === "inactive" ? "查看" : "审核"}
                        </Button>
                        {!beforeSelection && row.slot === "substitute" &&
                        row.status !== "withdrawn" &&
                        row.status !== "disqualified" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2.5 text-[12px] text-ember"
                            disabled={pending}
                            onClick={() => promoteMutation.mutate(row.id)}
                          >
                            顶上
                          </Button>
                        ) : null}
                        {row.status === "withdrawn" || (row.status === "disqualified" && scope === "admin") ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2.5 text-ion"
                            disabled={pending || restoreMutation.isPending}
                            title="恢复本场报名"
                            aria-label={`恢复 ${row.team?.name ?? ""} 的报名`}
                            onClick={() => restoreMutation.mutate(row.id)}
                          >
                            <RotateCcw className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </div>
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
        tournamentId={tournament?.id ?? null}
        open={Boolean(dossierTeamId)}
        onOpenChange={(next) => {
          if (!next) setDossierTeamId(null);
        }}
      />

      <TeamReviewDialog
        scope={scope}
        row={reviewRow}
        team={reviewTeam}
        tournamentTitle={tournament?.title ?? ""}
        tournamentId={tournament?.id ?? null}
        open={Boolean(reviewRow)}
        onOpenChange={(next) => {
          if (!next) setReviewRowId(null);
        }}
        onDone={invalidate}
      />

      <ImageLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />
    </div>
  );
}

/** 数据栏格子：跟用户管理页同款样式，波 L 抄过来放在面板顶部。 */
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
      description={tournament ? `《${tournament.title}》· 添加战队与审核报名` : undefined}
      className="max-w-3xl"
    >
      <TeamManagePanel tournament={tournament} open={open} />
    </Dialog>
  );
}
