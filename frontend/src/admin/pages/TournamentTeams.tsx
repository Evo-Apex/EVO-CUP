import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { TeamManagePanel } from "@/admin/components/TeamManageDialog";
import { api } from "@/lib/api";

import {
  EmptyBlock,
  Panel,
  PageHeader,
  SkeletonRows,
  TableWrap,
} from "../components/AdminKit";
import { Select } from "@/components/ui/form";
import { Registrations } from "./Registrations";

interface TourOption {
  id: string;
  title: string;
  status: string;
}

type Tab = "registrations" | "teams";

/**
 * 赛事战队管理页（波 P7 合并版）：报名与审核、战队名单两个标签同页。
 *
 * 旧版只有「选赛事 → TeamManagePanel」薄壳，报名审核另占一页（/admin/registrations），
 * 两页各管一半报名、口径容易漂。合并后：标签一直接挂原报名页组件（筛选 / 批量 /
 * 审核弹窗全保留），标签二保留 TeamManagePanel（搜队添加 / 移出 / 替补顶上）。
 * 两个标签各自持有赛事选择——报名页内部本就有选择器，不强求共用。
 */
export default function TournamentTeams() {
  const [tab, setTab] = useState<Tab>("registrations");
  const [selected, setSelected] = useState("");

  const toursQuery = useQuery({
    queryKey: ["admin", "tournaments", "team-manage-page"],
    queryFn: () => api.get<{ items?: TourOption[] } | TourOption[]>("/admin/tournaments"),
    enabled: tab === "teams",
  });

  const payload = toursQuery.data;
  const items: TourOption[] = Array.isArray(payload) ? payload : (payload?.items ?? []);
  const current = items.find((item) => item.id === selected) ?? items[0] ?? null;

  useEffect(() => {
    if (!selected && current) setSelected(current.id);
  }, [selected, current]);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="运营"
        title="赛事战队管理"
        description="波 P7 合并页：标签一「报名与审核」是原报名管理（审核 / 递补 / 移出 / 批量），标签二「战队名单」搜队直接放进 confirmed 报名、移出走批量删除同一条名额口径。"
      />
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
        <Registrations />
      ) : (
        <>
          <Panel>
            <div className="max-w-md">
              <label className="mb-1.5 block font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                选择赛事
              </label>
              <Select
                value={current?.id ?? ""}
                onChange={(event) => setSelected(event.target.value)}
                aria-label="选择赛事"
              >
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title} · {item.status}
                  </option>
                ))}
              </Select>
            </div>
          </Panel>
          {current ? (
            <TeamManagePanel tournament={current} />
          ) : toursQuery.isLoading ? (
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
        </>
      )}
    </div>
  );
}