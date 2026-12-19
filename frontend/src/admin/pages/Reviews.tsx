/**
 * 审核管理：选手资料审核 + 战队资料审核收进一页两个标签。
 *
 * 选手走 /admin/player-verifications（通过 / 驳回 / 要求补充三动作），
 * 战队走 /admin/teams 的 verifyStatus / verifyNote 两个字段——「要求补充」
 * 对战队就是把状态打回「未提交」并留备注，选手补完队名 / 队徽再提交。
 *
 * 批量是顺序循环单条 PATCH：两类审核的批量端点都不存在，而审核动作天然是
 * 个位数到几十条的量级，循环比再造一组批量接口便宜得多，失败逐条收集上报。
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, RefreshCw, Search, UserCheck, Users } from "lucide-react";
import { toast } from "sonner";

import { AdminOverstatForm, OverstatClaimsPanel, useOverstatClaims } from "@/admin/components/OverstatClaims";
import { refreshElo } from "@/admin/components/elo/shared";
import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { TeamView, VerifyStatus } from "@/lib/types";
import {
  ErrorBlock,
  PageHeader,
  Panel,
  SkeletonRows,
  TableWrap,
  TD,
  TH,
  THead,
  TR,
} from "../components/AdminKit";
import { VERIFY_FILTERS, VerifyBadge, verifyStatusOf } from "../components/verifyStatus";

interface PlayerVerifyRow {
  id: string;
  username: string;
  email: string;
  nickname: string;
  qq: string;
  eaId: string;
  rankTierLabel: string;
  avatarUrl: string;
  historyRankScreenshotUrl: string;
  rankScreenshotUrl: string;
  verifyStatus: string;
  verifyNote: string;
  missingFields: string[];
  /** 提交 / 重新提交时间（用户表 updated_at 回灌），列表「提交时间」列。 */
  updatedAt: string;
  /** 通过资料时没绑上的 Overstat 账号和原因，只有审核那一次的回包带。 */
  overstatProblems?: string[];
}

interface TeamsResponse {
  items: TeamView[];
}

interface PlayersResponse {
  items: PlayerVerifyRow[];
  total: number;
}

type Tab = "players" | "teams";

type BulkAction = "approve" | "reject" | "request-info";

const TABS: { value: Tab; label: string; icon: typeof UserCheck }[] = [
  { value: "players", label: "选手审核", icon: UserCheck },
  { value: "teams", label: "战队审核", icon: Users },
];

export default function Reviews() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("players");
  const [playerStatus, setPlayerStatus] = useState("pending");
  const [teamStatus, setTeamStatus] = useState("pending");
  const [teamKeyword, setTeamKeyword] = useState("");
  const [playerKeyword, setPlayerKeyword] = useState("");
  // Overstat 待确认账号：页签角标把它和选手审核一起算（同一页处理）。
  const overstatClaims = useOverstatClaims();
  const [playerSelected, setPlayerSelected] = useState<string[]>([]);
  const [teamSelected, setTeamSelected] = useState<string[]>([]);
  const [bulk, setBulk] = useState<{ action: BulkAction; scope: Tab } | null>(null);
  const [bulkNote, setBulkNote] = useState("");

  const playersQuery = useQuery({
    queryKey: qk.admin("player-verifications", `reviews|${playerStatus}`),
    queryFn: () =>
      api.get<PlayersResponse>(
        `/admin/player-verifications?status=${encodeURIComponent(playerStatus)}&limit=100`,
      ),
  });

  const teamsQuery = useQuery({
    queryKey: qk.admin("teams", "reviews"),
    queryFn: () => api.get<TeamsResponse>("/admin/teams?limit=500"),
  });

  const invalidate = (scope: Tab) => {
    void queryClient.invalidateQueries({ queryKey: ["admin", scope === "players" ? "player-verifications" : "teams"] });
  };

  /* 批量：顺序循环单条 PATCH，失败逐条收集。 */
  const runBulk = useMutation({
    mutationFn: async (vars: { scope: Tab; action: BulkAction; note: string }) => {
      const ids = vars.scope === "players" ? playerSelected : teamSelected;
      const failed: string[] = [];
      for (const id of ids) {
        try {
          if (vars.scope === "players") {
            const body =
              vars.action === "request-info"
                ? { action: "request_info", note: vars.note }
                : { status: vars.action === "approve" ? "approved" : "rejected", note: vars.note };
            await api.patch(`/admin/player-verifications/${id}`, body);
          } else {
            const status: VerifyStatus =
              vars.action === "approve" ? "approved" : vars.action === "reject" ? "rejected" : "none";
            await api.patch(`/admin/teams/${id}`, { verifyStatus: status, verifyNote: vars.note });
          }
        } catch {
          failed.push(id);
        }
      }
      return { ids, failed };
    },
    onSuccess: (result, vars) => {
      invalidate(vars.scope);
      setBulk(null);
      setBulkNote("");
      if (vars.scope === "players") setPlayerSelected([]);
      else setTeamSelected([]);
      const ok = result.ids.length - result.failed.length;
      if (result.failed.length === 0) toast.success(`批量完成：${ok} 条`);
      else toast.warning(`完成 ${ok} 条，失败 ${result.failed.length} 条`);
    },
  });

  const reviewPlayer = useMutation({
    mutationFn: async (vars: { id: string; action: BulkAction; note: string }) => {
      const body =
        vars.action === "request-info"
          ? { action: "request_info", note: vars.note }
          : { status: vars.action === "approve" ? "approved" : "rejected", note: vars.note };
      return api.patch<PlayerVerifyRow>(`/admin/player-verifications/${vars.id}`, body);
    },
    onSuccess: (saved, vars) => {
      invalidate("players");
      if (vars.action === "approve") {
        // 通过资料时可能一起绑 Overstat：绑不上的原因在回包 overstatProblems 里。
        void queryClient.invalidateQueries({ queryKey: ["admin", "overstat-claims"] });
        refreshElo(queryClient);
        if (saved?.overstatProblems?.length) {
          toast.error(`Overstat 账号没绑上：${saved.overstatProblems.join("；")}`);
        }
      }
      toast.success(actionLabel(vars.action, "players"));
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "操作失败"),
  });

  const reviewTeam = useMutation({
    mutationFn: async (vars: { id: string; action: BulkAction; note: string }) => {
      const status: VerifyStatus =
        vars.action === "approve" ? "approved" : vars.action === "reject" ? "rejected" : "none";
      return api.patch<TeamView>(`/admin/teams/${vars.id}`, { verifyStatus: status, verifyNote: vars.note });
    },
    onSuccess: (_row, vars) => {
      invalidate("teams");
      toast.success(actionLabel(vars.action, "teams"));
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "操作失败"),
  });

  const [single, setSingle] = useState<{ scope: Tab; id: string; action: BulkAction } | null>(null);

  const players = playersQuery.data?.items ?? [];
  // 搜本页：昵称 / 用户名 / EA ID / QQ 四个字段客户端过滤（队列本身最多 100 条）。
  const playerKeywordNorm = playerKeyword.trim().toLowerCase();
  const playersFiltered = useMemo(() => {
    if (!playerKeywordNorm) return players;
    return players.filter((row) =>
      [row.nickname, row.username, row.eaId, row.qq].some((field) =>
        (field ?? "").toLowerCase().includes(playerKeywordNorm),
      ),
    );
  }, [players, playerKeywordNorm]);
  const teamsFiltered = useMemo(() => {
    const keyword = teamKeyword.trim().toLowerCase();
    return (teamsQuery.data?.items ?? []).filter((team) => {
      if (teamStatus !== "all" && verifyStatusOf(team) !== teamStatus) return false;
      if (!keyword) return true;
      return team.name.toLowerCase().includes(keyword) || team.tag.toLowerCase().includes(keyword);
    });
  }, [teamsQuery.data, teamStatus, teamKeyword]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="ops"
        title="审核管理"
        description="选手资料与战队资料的审核队列：通过 / 拒绝 / 要求补充，支持多选批量。"
        actions={
          <div className="flex items-center gap-1.5">
            {TABS.map((item) => (
              <Button
                key={item.value}
                variant={tab === item.value ? "primary" : "ghost"}
                size="sm"
                onClick={() => setTab(item.value)}
              >
                <item.icon className="mr-1.5 h-4 w-4" />
                {item.label}
                {item.value === "players" && playersFiltered.length + overstatClaims.length > 0 ? (
                  <span className="ml-1.5 rounded-sm bg-ember/20 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ember">
                    {playersFiltered.length + overstatClaims.length}
                  </span>
                ) : null}
              </Button>
            ))}
          </div>
        }
      />

      {tab === "players" ? (
        <div className="space-y-4">
          {/* 后台填写 Overstat 账号 + 待确认队列：与 Users 页选手审核 tab 同款，不删逻辑。 */}
          <AdminOverstatForm />
          <OverstatClaimsPanel />
          <Panel>
          <div className="flex items-center gap-3 border-b border-line/40 px-4 py-3">
            <Select
              className="w-32"
              value={playerStatus}
              onChange={(event) => setPlayerStatus(event.target.value)}
            >
              {VERIFY_FILTERS.map((filter) => (
                <option key={filter.value} value={filter.value}>
                  {filter.label}
                </option>
              ))}
            </Select>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                value={playerKeyword}
                onChange={(event) => setPlayerKeyword(event.target.value)}
                placeholder="搜昵称 / 用户名 / EA ID / QQ…"
                className="h-8 w-56 pl-8 text-xs"
                autoComplete="off"
              />
            </div>
            <span className="text-xs text-muted tabular-nums">共 {playersFiltered.length} 条</span>
            <Button
              size="sm"
              variant="ghost"
              className="h-8 gap-1.5"
              disabled={playersQuery.isFetching}
              onClick={() => void playersQuery.refetch()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${playersQuery.isFetching ? "animate-spin" : ""}`} />
              刷新队列
            </Button>
            {playerSelected.length > 0 ? (
              <span className="ml-auto flex items-center gap-2 text-xs text-ink tabular-nums">
                已选 {playerSelected.length} 项
                <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulk({ action: "approve", scope: "players" })}>
                  <BadgeCheck className="mr-1 h-3.5 w-3.5 text-success" />
                  通过
                </Button>
                <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulk({ action: "reject", scope: "players" })}>
                  拒绝
                </Button>
                <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulk({ action: "request-info", scope: "players" })}>
                  要求补充
                </Button>
              </span>
            ) : null}
          </div>
          {playersQuery.isError ? (
            <ErrorBlock
              title="选手审核加载失败"
              message={playersQuery.error instanceof Error ? playersQuery.error.message : "请求失败"}
              onRetry={() => void playersQuery.refetch()}
            />
          ) : playersQuery.isPending ? (
            <SkeletonRows rows={5} />
          ) : playersFiltered.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-muted">
              {playerKeyword ? "没有匹配的选手。" : "该档位下没有选手审核条目。"}
            </div>
          ) : (
            <TableWrap minWidth="min-w-[960px]">
              <THead>
                <TH className="w-8">
                  <input
                    type="checkbox"
                    checked={playersFiltered.length > 0 && playersFiltered.every((row) => playerSelected.includes(row.id))}
                    onChange={(event) =>
                      setPlayerSelected(event.target.checked ? playersFiltered.map((row) => row.id) : [])
                    }
                  />
                </TH>
                <TH className="w-[20%]">选手</TH>
                <TH className="w-[8%]">段位</TH>
                <TH className="w-[9%]">QQ</TH>
                <TH className="w-[10%]">状态</TH>
                <TH className="w-[18%]">凭证</TH>
                <TH className="w-[15%]">备注</TH>
                <TH className="w-[10%]">提交时间</TH>
                <TH className="w-[10%] text-right">操作</TH>
              </THead>
              <tbody>
                {playersFiltered.map((row) => (
                  <TR key={row.id}>
                    <TD>
                      <input
                        type="checkbox"
                        checked={playerSelected.includes(row.id)}
                        onChange={(event) =>
                          setPlayerSelected((prev) =>
                            event.target.checked ? [...prev, row.id] : prev.filter((id) => id !== row.id),
                          )
                        }
                      />
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2">
                        {row.avatarUrl ? (
                          <img src={row.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
                        ) : null}
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{row.nickname || row.username}</p>
                          <p className="truncate text-xs text-muted">
                            {row.username} · {row.eaId || row.qq || "——"}
                          </p>
                        </div>
                      </div>
                    </TD>
                    <TD className="text-xs text-muted">{row.rankTierLabel || "——"}</TD>
                    <TD className="font-mono text-xs text-muted">{row.qq || "——"}</TD>
                    <TD>
                      <VerifyBadge status={verifyStatusOf({ verifyStatus: row.verifyStatus as VerifyStatus })} />
                      {row.missingFields.length > 0 ? (
                        <p className="mt-0.5 text-[11px] text-warning">缺 {row.missingFields.length} 项</p>
                      ) : null}
                    </TD>
                    <TD>
                      <div className="flex gap-2">
                        {row.historyRankScreenshotUrl ? (
                          <a href={row.historyRankScreenshotUrl} target="_blank" rel="noreferrer">
                            <img src={row.historyRankScreenshotUrl} alt="历史段位" className="h-10 w-16 border border-line/50 object-cover" />
                          </a>
                        ) : null}
                        {row.rankScreenshotUrl ? (
                          <a href={row.rankScreenshotUrl} target="_blank" rel="noreferrer">
                            <img src={row.rankScreenshotUrl} alt="上赛季" className="h-10 w-16 border border-line/50 object-cover" />
                          </a>
                        ) : null}
                        {!row.historyRankScreenshotUrl && !row.rankScreenshotUrl ? (
                          <span className="text-xs text-muted">无截图</span>
                        ) : null}
                      </div>
                    </TD>
                    <TD className="text-xs text-muted">
                      <span className="line-clamp-2">{row.verifyNote || "——"}</span>
                    </TD>
                    <TD className="whitespace-nowrap text-xs tabular-nums text-muted">
                      {formatDateTime(row.updatedAt)}
                    </TD>
                    <TD>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => reviewPlayer.mutate({ id: row.id, action: "approve", note: "" })}>
                          通过
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setSingle({ scope: "players", id: row.id, action: "reject" })}>
                          拒绝
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setSingle({ scope: "players", id: row.id, action: "request-info" })}>
                          补充
                        </Button>
                      </div>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </TableWrap>
          )}
          </Panel>
        </div>
      ) : (
        <Panel>
          <div className="flex items-center gap-3 border-b border-line/40 px-4 py-3">
            <Select className="w-32" value={teamStatus} onChange={(event) => setTeamStatus(event.target.value)}>
              {VERIFY_FILTERS.map((filter) => (
                <option key={filter.value} value={filter.value}>
                  {filter.label}
                </option>
              ))}
            </Select>
            <input
              className="h-8 w-48 border border-line/50 bg-transparent px-2 text-sm text-ink outline-none focus:border-flare/60"
              placeholder="搜索队名 / 缩写"
              value={teamKeyword}
              onChange={(event) => setTeamKeyword(event.target.value)}
            />
            <span className="text-xs text-muted tabular-nums">共 {teamsFiltered.length} 条</span>
            {teamSelected.length > 0 ? (
              <span className="ml-auto flex items-center gap-2 text-xs text-ink tabular-nums">
                已选 {teamSelected.length} 项
                <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulk({ action: "approve", scope: "teams" })}>
                  <BadgeCheck className="mr-1 h-3.5 w-3.5 text-success" />
                  通过
                </Button>
                <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulk({ action: "reject", scope: "teams" })}>
                  拒绝
                </Button>
                <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulk({ action: "request-info", scope: "teams" })}>
                  要求补充
                </Button>
              </span>
            ) : null}
          </div>
          {teamsQuery.isError ? (
            <ErrorBlock
              title="战队审核加载失败"
              message={teamsQuery.error instanceof Error ? teamsQuery.error.message : "请求失败"}
              onRetry={() => void teamsQuery.refetch()}
            />
          ) : teamsQuery.isPending ? (
            <SkeletonRows rows={5} />
          ) : teamsFiltered.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-muted">该档位下没有战队审核条目。</div>
          ) : (
            <TableWrap minWidth="min-w-[760px]">
              <THead>
                <TH className="w-8">
                  <input
                    type="checkbox"
                    checked={teamsFiltered.length > 0 && teamsFiltered.every((row) => teamSelected.includes(row.id))}
                    onChange={(event) =>
                      setTeamSelected(event.target.checked ? teamsFiltered.map((row) => row.id) : [])
                    }
                  />
                </TH>
                <TH className="w-[34%]">战队</TH>
                <TH className="w-[8%]">成员</TH>
                <TH className="w-[10%]">状态</TH>
                <TH className="w-[28%]">审核备注</TH>
                <TH className="w-[20%] text-right">操作</TH>
              </THead>
              <tbody>
                {teamsFiltered.map((team) => (
                  <TR key={team.id}>
                    <TD>
                      <input
                        type="checkbox"
                        checked={teamSelected.includes(team.id)}
                        onChange={(event) =>
                          setTeamSelected((prev) =>
                            event.target.checked ? [...prev, team.id] : prev.filter((id) => id !== team.id),
                          )
                        }
                      />
                    </TD>
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={team.logoUrl} name={team.name} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{team.name}</p>
                          <p className="font-mono text-xs text-muted">[{team.tag}]</p>
                        </div>
                      </div>
                    </TD>
                    <TD className="text-xs tabular-nums text-muted">{team.memberCount ?? team.members?.length ?? 0}</TD>
                    <TD>
                      <VerifyBadge status={verifyStatusOf(team)} />
                    </TD>
                    <TD className="text-xs text-muted">
                      <span className="line-clamp-2">{team.verifyNote || "——"}</span>
                    </TD>
                    <TD>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => reviewTeam.mutate({ id: team.id, action: "approve", note: "" })}>
                          通过
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setSingle({ scope: "teams", id: team.id, action: "reject" })}>
                          拒绝
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setSingle({ scope: "teams", id: team.id, action: "request-info" })}>
                          补充
                        </Button>
                      </div>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Panel>
      )}

      {/* 批量备注弹窗：要求补充必填备注；通过 / 拒绝可选带一句结论。 */}
      <Dialog
        open={bulk !== null}
        onOpenChange={(open) => {
          if (!open) {
            setBulk(null);
            setBulkNote("");
          }
        }}
        title={
          bulk === null
            ? ""
            : `${bulk.scope === "players" ? "选手" : "战队"}批量 · ${actionLabel(bulk.action, bulk.scope)}`
        }
        description="逐条提交，失败会在结果提示里报数。"
        className="max-w-lg"
      >
        <div className="space-y-4">
          <Field>
            <Label>备注{bulk?.action === "request-info" ? "（必填）" : "（可选）"}</Label>
            <Textarea
              rows={3}
              maxLength={300}
              value={bulkNote}
              onChange={(event) => setBulkNote(event.target.value)}
              placeholder={
                bulk?.action === "request-info" ? "例如：历史段位截图缺失，请补一张各赛季勋章页截图。" : "审核结论备注。"
              }
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setBulk(null)}>
              取消
            </Button>
            <Button
              disabled={
                runBulk.isPending ||
                (bulk?.action === "request-info" && !bulkNote.trim()) ||
                (bulk?.scope === "players" ? playerSelected.length === 0 : teamSelected.length === 0)
              }
              onClick={() => bulk && runBulk.mutate({ scope: bulk.scope, action: bulk.action, note: bulkNote })}
            >
              提交
            </Button>
          </div>
        </div>
      </Dialog>

      {/* 单条备注弹窗：拒绝 / 要求补充时填一句结论。 */}
      <Dialog
        open={single !== null}
        onOpenChange={(open) => {
          if (!open) setSingle(null);
        }}
        title={single === null ? "" : `${single.scope === "players" ? "选手" : "战队"} · ${actionLabel(single.action, single.scope)}`}
        description="备注会写进审核结论与审计流水。"
        className="max-w-lg"
      >
        <div className="space-y-4">
          <Field>
            <Label>备注{single?.action === "request-info" ? "（必填）" : "（可选）"}</Label>
            <Textarea
              rows={3}
              maxLength={300}
              value={bulkNote}
              onChange={(event) => setBulkNote(event.target.value)}
              placeholder={single?.action === "request-info" ? "例如：队徽不清晰，请重传。" : "审核结论备注。"}
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSingle(null)}>
              取消
            </Button>
            <Button
              disabled={
                reviewPlayer.isPending ||
                reviewTeam.isPending ||
                (single?.action === "request-info" && !bulkNote.trim()) ||
                single === null
              }
              onClick={() => {
                if (!single) return;
                if (single.scope === "players") reviewPlayer.mutate({ id: single.id, action: single.action, note: bulkNote });
                else reviewTeam.mutate({ id: single.id, action: single.action, note: bulkNote });
                setSingle(null);
              }}
            >
              提交
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function actionLabel(action: BulkAction, scope: Tab): string {
  const what = scope === "players" ? "选手" : "战队";
  if (action === "approve") return `${what}通过`;
  if (action === "reject") return `${what}拒绝`;
  return "要求补充";
}