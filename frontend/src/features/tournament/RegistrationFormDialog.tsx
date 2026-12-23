import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, ShieldCheck, Ticket } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { eloOrInitial, formatMercenaryElo, mercenaryKeys, mercenaryName } from "@/features/mercenary/shared";
import { api } from "@/lib/api";
import { rankLabel } from "@/lib/ranks";
import type { MercenaryContractView, RegistrationView, TeamMemberView, TeamView } from "@/lib/types";

/**
 * 报名表：队长勾上场队员，确认后提交（波 L2 起是纯阵容声明）。
 *
 * - 阵容：2026-12-15 起战队人数不限、不分主力替补，队长从队员里勾 3～4 人上场；
 *   提交时只传勾了谁（playerIds），昵称 / EA ID 由后端从队员资料生成，要改请队员去「个人档案」改。
 *   每局谁真上场，由裁判录分时记的传奇为准，多带的 1 人可以轮换。
 * - 雇佣兵（2026-12-15）：赛事允许雇佣兵时，本队的雇佣兵也列在名单里，最多勾 2 名（和后端一致）。
 * - 参赛门槛（2026-12-16）：赛事设了平均 ELO 时，按勾上的人（含雇佣兵）现算平均分，不够不能提交；
 *   后端报名时会再算一次。
 * - 材料（波 L2，2026-12-19）：不再填联系 QQ、不再传段位截图 —— 赛事组审核时直接看
 *   每位上场队员验证资料里的两张截图（上赛季排位 + 历史段位），报名只声明「谁上场」。
 *   联系 QQ 后端仍选填收着，审核弹窗的 QQ 从队员资料里取。
 * - 2026-12-15 起不再填赛季徽章、不再传段位截图（维护者定的）。
 */

/** 报名时上场人数：和后端 minMembersToRegister / maxRosterEntries 一致。 */
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 4;
/** 每队阵容最多几名雇佣兵：和后端 maxMercenariesPerRoster 一致。 */
const MAX_MERCENARIES = 2;

/** 和后端生成阵容的顺序一致：队长在前，其余按入队先后。 */
function membersOf(team: TeamView | null): TeamMemberView[] {
  return [...(team?.members ?? [])].sort(
    (a, b) => (a.role === "captain" ? 0 : 1) - (b.role === "captain" ? 0 : 1),
  );
}

/** 打开报名表时默认勾谁：队里不超过 4 人就全勾；人多时只勾队长，由队长自己挑。 */
function defaultPicks(members: TeamMemberView[]): string[] {
  if (members.length <= MAX_PLAYERS) return members.map((member) => member.userId);
  return members.filter((member) => member.role === "captain").map((member) => member.userId);
}

export function RegistrationFormDialog({
  open,
  onOpenChange,
  tournamentId,
  medalReview,
  previousRoster,
  requireChange = false,
  mercenaryEnabled = false,
  minAverageElo = 0,
  team,
  onRegistered,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tournamentId: string;
  medalReview?: "metal" | "green" | "manual";
  previousRoster?: RegistrationView["roster"];
  requireChange?: boolean;
  /** 赛事允许雇佣兵时，本队的雇佣兵也能勾上场。 */
  mercenaryEnabled?: boolean;
  /** 参赛门槛：上场名单的平均 ELO 至少多少，0 = 无限制。 */
  minAverageElo?: number;
  team: TeamView | null;
  onRegistered: () => void;
}) {
  const teamId = team?.id ?? "";
  const members = membersOf(team);
  const mercenaryQuery = useQuery({
    queryKey: mercenaryKeys.team(teamId),
    queryFn: () => api.get<{ items: MercenaryContractView[] }>(`/teams/${teamId}/mercenaries`),
    enabled: open && mercenaryEnabled && Boolean(teamId),
  });
  const mercenaries = mercenaryEnabled
    ? (mercenaryQuery.data?.items ?? []).filter((item) => item.status === "active")
    : [];
  const mercenaryIds = new Set(mercenaries.map((item) => item.userId));

  const [picked, setPicked] = useState<string[]>([]);
  const previousIds = previousRoster?.flatMap((entry) => entry.userId ? [entry.userId] : []) ?? [];
  const loadingRoster = Boolean(mercenaryEnabled && mercenaryQuery.isPending && previousRoster?.some((p) => p.mercenary));
  const unchanged = requireChange && previousIds.length > 0 &&
    previousIds.length === picked.length && previousIds.every((id) => picked.includes(id));
  const pickedCount = picked.length;
  const pickedMercenaries = picked.filter((id) => mercenaryIds.has(id)).length;
  const countOk =
    pickedCount >= MIN_PLAYERS && pickedCount <= MAX_PLAYERS && pickedMercenaries <= MAX_MERCENARIES;
  const pickedElo = [...members, ...mercenaries]
    .filter((item) => picked.includes(item.userId))
    .map((item) => eloOrInitial(item.eloRating));
  // 和后端一样保留两位小数再比，免得 2499.996 这种边界两边结论不同
  const averageElo = pickedElo.length
    ? Math.round((pickedElo.reduce((sum, value) => sum + value, 0) / pickedElo.length) * 100) / 100
    : 0;
  const eloOk = minAverageElo <= 0 || averageElo >= minAverageElo;
  const pickOk = !loadingRoster && !unchanged && countOk && eloOk;

  const togglePick = (userId: string) => {
    setPicked((current) => {
      if (current.includes(userId)) return current.filter((id) => id !== userId);
      if (current.length >= MAX_PLAYERS) return current;
      if (mercenaryIds.has(userId) && current.filter((id) => mercenaryIds.has(id)).length >= MAX_MERCENARIES) {
        return current;
      }
      return [...current, userId];
    });
  };

  /**
   * 只在「打开」或「切战队」时重置：面板里有每秒 tick 引发的父级重渲染，
   * 若把 team 对象塞进依赖，正在勾的名单会被反复清空。
   */
  useEffect(() => {
    if (!open || loadingRoster) return;
    // 按原报名回填选手，等雇佣兵名单到齐后再剔除已离队或已解约的人。
    const available = new Set([...members.map((member) => member.userId), ...mercenaryIds]);
    setPicked(previousIds.length ? previousIds.filter((id) => available.has(id)) : defaultPicks(members));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, teamId, loadingRoster]);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<RegistrationView>(`/tournaments/${tournamentId}/register`, {
        teamId,
        // 按名单顺序传（队长在前、雇佣兵在后），后端也会再排一次
        playerIds: [
          ...members.map((member) => member.userId),
          ...mercenaries.map((item) => item.userId),
        ].filter((id) => picked.includes(id)),
      }),
    onSuccess: (saved) => {
      const exemption = saved.greenAutoApproved ? "绿玩" : saved.metalAutoApproved ? "金属杯" : null;
      toast.success(exemption && saved.status === "pending" ? exemption + "免审 · 待选" : "报名已提交");
      onRegistered();
      onOpenChange(false);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!team) return null;

  const submit = () => {
    if (!eloOk) {
      toast.error(`上场名单的平均 ELO 是 ${averageElo}，本场要求至少 ${minAverageElo}`);
      return;
    }
    if (!countOk) {
      toast.error(`请选 ${MIN_PLAYERS}～${MAX_PLAYERS} 名队员上场（当前选了 ${pickedCount} 人）`);
      return;
    }
    mutation.mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={requireChange ? "换人重交" : "确认报名"}
      description={medalReview ? `${team.name} · ${team.tag}` : `${team.name} · ${team.tag} —— 提交后进报名池，名单确定后公布。`}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" disabled={mutation.isPending || !pickOk} onClick={submit}>
            {mutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Ticket className="h-4 w-4" />
            )}
            {requireChange ? "确认换人重交" : "提交报名"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {medalReview && (
          <p className="border-l-2 border-ion/60 bg-ion/[0.06] px-3 py-2 text-xs leading-relaxed text-ink">
            {medalReview === "manual"
              ? "这次报名曾被退回修改。即使新阵容全员有免审资格，重交后仍需人工复核。"
              : `${medalReview === "green" ? "绿玩" : "金属杯"}免审按本场勾选的阵容判断（含替补${mercenaryEnabled ? "和雇佣兵" : ""}）。全员有资格时自动通过审核，否则只复核未获免审的选手。正选仍由赛管确定。`}
          </p>
        )}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[12px] uppercase tracking-[0.2em] text-muted">
              上场队员 · 选 {MIN_PLAYERS}～{MAX_PLAYERS} 人（已选 {pickedCount}）
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-[12px] tracking-[0.12em] text-success">
              <ShieldCheck className="h-3.5 w-3.5" />
              取自审核过的个人资料
            </span>
          </div>

          <ul className="divide-y divide-line/60 border border-line/70 bg-panel-2/40">
            {members.map((member) => {
              const checked = picked.includes(member.userId);
              const full = !checked && pickedCount >= MAX_PLAYERS;
              return (
                <li key={member.userId}>
                  <label
                    className={
                      "flex items-center gap-3 px-3 py-2.5 transition-colors " +
                      (full ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-white/[0.03]") +
                      (checked ? " bg-ember/[0.06]" : "")
                    }
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={full || mutation.isPending || loadingRoster}
                      onChange={() => togglePick(member.userId)}
                      className="h-4 w-4 shrink-0 accent-[color:var(--accent)]"
                    />
                    <span className="w-12 shrink-0 font-mono text-[12px] tracking-[0.12em] text-ember">
                      {member.role === "captain" ? "队长" : "队员"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">
                        {member.nickname || member.username}
                      </span>
                      <span className="block truncate font-mono text-[12px] tracking-[0.08em] text-muted">
                        EA ID · {member.eaId || "未填写"}
                        {minAverageElo > 0 ? ` · ELO ${formatMercenaryElo(member.eloRating)}` : ""}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
            {mercenaries.map((item) => {
              const checked = picked.includes(item.userId);
              const full =
                !checked && (pickedCount >= MAX_PLAYERS || pickedMercenaries >= MAX_MERCENARIES);
              return (
                <li key={item.userId}>
                  <label
                    className={
                      "flex items-center gap-3 px-3 py-2.5 transition-colors " +
                      (full ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-white/[0.03]") +
                      (checked ? " bg-ember/[0.06]" : "")
                    }
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={full || mutation.isPending}
                      onChange={() => togglePick(item.userId)}
                      className="h-4 w-4 shrink-0 accent-[color:var(--accent)]"
                    />
                    <span className="w-12 shrink-0 font-mono text-[12px] tracking-[0.12em] text-flare">
                      雇佣兵
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">
                        {mercenaryName(item)}
                      </span>
                      <span className="block truncate font-mono text-[12px] tracking-[0.08em] text-muted">
                        {rankLabel(item.rankTier)} · ELO {formatMercenaryElo(item.eloRating)}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {minAverageElo > 0 && pickedCount > 0 ? (
            <p className={"text-[13px] tabular-nums " + (eloOk ? "text-ink" : "text-ember")}>
              平均 ELO {averageElo}，本场要求至少 {minAverageElo}
              {eloOk ? "" : "，换人后再报名"}
            </p>
          ) : null}
          <p className={"text-xs leading-relaxed " + (countOk ? "text-muted" : "text-ember")}>
            {loadingRoster ? "正在读取原报名阵容…"
              : unchanged ? "请先更换报名选手，再重新提交。"
              : countOk
              ? "多带 1 人可以轮换，每局上场以裁判录分为准。资料有误让队员去「个人档案」改。"
              : `请选 ${MIN_PLAYERS}～${MAX_PLAYERS} 名队员上场（当前选了 ${pickedCount} 人）。`}
            {mercenaries.length > 0 ? ` 雇佣兵最多带 ${MAX_MERCENARIES} 名。` : null}
          </p>
        </div>
      </div>
    </Dialog>
  );
}

export default RegistrationFormDialog;
