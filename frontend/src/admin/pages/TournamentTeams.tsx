import { useEffect, useState } from "react";

import { AdminStatsStrip } from "@/admin/components/AdminStats";
import { TeamManagePanel } from "@/admin/components/TeamManageDialog";
import { TournamentPicker } from "@/admin/components/TournamentPicker";
import {
  isFinished,
  useSelectedTournament,
  useTournamentOptions,
} from "@/admin/components/tournamentSelection";

import { EmptyBlock, Meta, Panel, PageHeader, SkeletonRows, TableWrap } from "../components/AdminKit";
import { Registrations } from "./Registrations";

type Tab = "registrations" | "teams";

/**
 * 赛事战队管理页（波 P7 合并版，波 P18 重做选择器，波 P19 抽共享 + 数据栏）：
 *
 * - 标签上方共用一个赛事选择器（波 P19 抽到 TournamentPicker，选中态走
 *   tournamentSelection 的模块级存储 + localStorage，跨页面不丢）；
 * - 顶部六格数据栏（总用户 / 超管 / 维护者 / 玩家 / 待审核 / 佣兵市场）；
 * - 报名与审核、战队名单两个标签同页。
 */
export default function TournamentTeams() {
  const [tab, setTab] = useState<Tab>("registrations");
  const [selected, setSelected] = useSelectedTournament();
  const { items, loading } = useTournamentOptions();
  const current = items.find((item) => item.id === selected) ?? null;

  // 默认选中第一场进行中的赛事；一场进行中的都没有时退回列表第一场。
  // 存储里的选择还活着（且仍有效）就不动它——跨页面带过来的上下文优先。
  useEffect(() => {
    if (selected && items.some((item) => item.id === selected)) return;
    const first = items.find((item) => !isFinished(item.status)) ?? items[0];
    if (first) setSelected(first.id);
  }, [selected, items, setSelected]);

  const activeCount = items.filter((item) => !isFinished(item.status)).length;

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="运营"
        title="赛事战队管理"
        description="上方选赛事（官方 / 社区 × 进行中 / 已结束分段、可搜索），下面两个标签共用这个选择：报名与审核走审核 / 递补 / 移出 / 批量，战队名单搜队直接放进 confirmed 报名。"
      />

      <AdminStatsStrip variant="tournaments" />

      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <TournamentPicker items={items} value={current?.id ?? ""} onChange={setSelected} />
          <Meta className="ml-auto">
            共 <span className="text-ink">{items.length}</span> 场 · 进行中{" "}
            <span className="text-ink">{activeCount}</span>
          </Meta>
        </div>
      </Panel>

      <div className="flex items-center gap-2">
        {(
          [
            { key: "registrations", label: "报名与审核" },
            { key: "teams", label: "战队名单" },
          ] as { key: Tab; label: string }[]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={
              "border px-4 py-2 font-mono text-[12px] uppercase tracking-[0.14em] transition-colors " +
              (tab === item.key
                ? "border-ember/60 bg-ember/10 text-ember"
                : "border-line/70 text-muted hover:border-ember/40 hover:text-ink")
            }
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "registrations" ? (
        <Registrations tournamentId={current?.id ?? ""} />
      ) : current ? (
        <TeamManagePanel tournament={current} />
      ) : loading ? (
        <Panel>
          <TableWrap>
            <SkeletonRows rows={4} />
          </TableWrap>
        </Panel>
      ) : (
        <Panel>
          <EmptyBlock title="还没有赛事" hint="先在赛事管理里建一场赛事" />
        </Panel>
      )}
    </div>
  );
}