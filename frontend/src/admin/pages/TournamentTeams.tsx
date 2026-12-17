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

interface TourOption {
  id: string;
  title: string;
  status: string;
}

/**
 * 战队管理页：侧栏入口，选一场赛事后直接管理参赛战队。
 *
 * 与赛事列表行的「战队管理」弹窗同一个面板（TeamManagePanel），
 * 这里只是把它从弹窗里拿出来单独成页，口径不分叉。
 */
export default function TournamentTeams() {
  const toursQuery = useQuery({
    queryKey: ["admin", "tournaments", "team-manage-page"],
    queryFn: () => api.get<{ items?: TourOption[] } | TourOption[]>("/admin/tournaments"),
  });

  const payload = toursQuery.data;
  const items: TourOption[] = Array.isArray(payload) ? payload : (payload?.items ?? []);
  const [selected, setSelected] = useState("");
  const current = items.find((item) => item.id === selected) ?? items[0] ?? null;

  useEffect(() => {
    if (!selected && current) setSelected(current.id);
  }, [selected, current]);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="运营"
        title="赛事战队管理"
        description="针对某场赛事手动添加或删除参赛战队：搜队直接放进 confirmed 报名，移出走批量删除同一条名额口径。"
      />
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
    </div>
  );
}