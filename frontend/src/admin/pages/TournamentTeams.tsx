import { useEffect, useState } from "react";

import { AdminStatsStrip } from "@/admin/components/AdminStats";
import { TeamManagePanel } from "@/admin/components/TeamManageDialog";
import { TournamentPicker } from "@/admin/components/TournamentPicker";
import {
  isFinished,
  useSelectedTournament,
  useTournamentOptions,
} from "@/admin/components/tournamentSelection";

import {
  AdminTabs,
  EmptyBlock,
  Meta,
  PageHeader,
  Panel,
  SkeletonRows,
  TableWrap,
} from "../components/AdminKit";
import { Registrations } from "./Registrations";

type Tab = "registrations" | "teams";

/**
 * 赛事战队管理页（波 P7 合并，波 P18 重做选择器，波 P19 抽共享，波 P20 布局重设计）：
 *
 * 波 P20 布局诊断：原来选择器占内容区一条全宽横栏、标签是浮在中间的方框按钮，
 * 两个页面级控件挤在同一片中间区域，观感断裂。重设计后——
 * - **选择器进页头动作区**（右上，紧凑）：「在看哪场赛事」是页头语境，回到标题行；
 *   Meta（共 N 场 · 进行中 N）走页头 meta 槽。
 * - **标签改下划线标签栏**（AdminTabs，左对齐 ember 下划线）：内容区视图切换的标准位。
 * - 中间那条全宽选择栏消失，内容区直接顶上来。
 *
 * 选中态走 tournamentSelection 的全局存储 + localStorage，与用户成绩管理页共享。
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
        actions={
          <div className="w-72">
            <TournamentPicker items={items} value={current?.id ?? ""} onChange={setSelected} />
          </div>
        }
        meta={
          <>
            <span>
              共 <span className="text-ink">{items.length}</span> 场 · 进行中{" "}
              <span className="text-ink">{activeCount}</span>
            </span>
          </>
        }
      />

      <AdminStatsStrip variant="tournaments" />

      <AdminTabs
        tabs={[
          { key: "registrations", label: "报名与审核" },
          { key: "teams", label: "战队名单" },
        ]}
        value={tab}
        onChange={setTab}
      />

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