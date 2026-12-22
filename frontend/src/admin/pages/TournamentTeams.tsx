import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { TeamManagePanel } from "@/admin/components/TeamManageDialog";
import { AdminStatsStrip } from "@/admin/components/AdminStats";
import { TournamentPicker } from "@/admin/components/TournamentPicker";
import {
  isFinished,
  useSelectedTournament,
  useTournamentOptions,
} from "@/admin/components/tournamentSelection";
import { AdminTabs, EmptyBlock, PageHeader, Panel, SkeletonRows } from "../components/AdminKit";
import { Registrations } from "./Registrations";
import { TeamRoster } from "../components/TeamRoster";

export default function TournamentTeams({ canEditGroup }: { canEditGroup: boolean }) {
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useSelectedTournament();
  const { items, loading } = useTournamentOptions();
  const [dirty, setDirty] = useState(false);
  const navigate = useNavigate();
  const [pendingChange, setPendingChange] = useState<(() => void) | null>(null);
  function changeView(action: () => void) {
    if (dirty) setPendingChange(() => action);
    else action();
  }
  const requested = params.get("event");
  // 显式指定的赛事失效时不能静默跳到另一场。
  const current = requested
    ? items.find((item) => item.id === requested)
    : items.find((item) => item.id === selected) ?? items.find((item) => !isFinished(item.status)) ?? items[0];
  const manual = current?.kind !== "community" && current?.entryMode === "teams";
  const editing = manual && !current?.rosterPublished && ["registering", "checkin"].includes(current?.status ?? "");
  const tab = params.get("tab") === "review" ? "review" : editing && params.get("tab") === "changes" ? "changes" : "roster";

  useEffect(() => {
    if (!current) return;
    if (current.id !== selected) setSelected(current.id);
    if (!requested) setParams({ event: current.id, tab }, { replace: true });
  }, [current?.id, requested, selected, setSelected, setParams, tab]);

  if (loading) return <SkeletonRows />;
  const back = <Link to="/admin/tournaments" onClick={(e) => {
    if (!dirty || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    changeView(() => navigate("/admin/tournaments"));
  }} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
    <ArrowLeft size={16} /> 返回赛事列表
  </Link>;
  if (!current) return <Panel>{back}<EmptyBlock title="未找到这场赛事" /></Panel>;

  return (
    <div className="space-y-4">
      {back}
      <PageHeader
        eyebrow="赛事管理"
        title={current.title}
        actions={
          <div className="w-full sm:w-72">
            <TournamentPicker items={items} value={current.id} onChange={(event) => {
              if (event !== current.id) changeView(() => setParams({ event, tab }));
            }} />
          </div>
        }
      />
      <AdminStatsStrip variant="tournaments" />
      <AdminTabs
        tabs={[
          { key: "review", label: "报名审核" },
          { key: "roster", label: "参赛名单" },
          ...(editing ? [{ key: "changes", label: "退赛与资格处理" }] : []),
        ]}
        value={tab}
        onChange={(next) => {
          if (tab !== next) changeView(() => setParams({ event: current.id, tab: next }, { replace: true }));
        }}
      />
      {tab === "review" ? (
        <TeamManagePanel key={current.id} tournament={current} />
      ) : editing && tab === "roster" ? (
        <TeamRoster key={current.id} tournament={current} canEditGroup={canEditGroup} onDirtyChange={setDirty} changeView={changeView} />
      ) : (
        <Registrations key={current.id} tournamentId={current.id} manual={manual} />
      )}
      {pendingChange && (
        <Dialog open title="正选勾选尚未保存" description={current.title}
          onOpenChange={() => setPendingChange(null)}
          footer={<>
            <Button variant="outline" onClick={() => setPendingChange(null)}>继续编辑</Button>
            <Button onClick={() => { setPendingChange(null); pendingChange(); }}>放弃本次更改</Button>
          </>}>
          <p className="text-sm text-muted">继续操作会丢失本次勾选。要保留更改，请返回并保存草稿。</p>
        </Dialog>
      )}
    </div>
  );
}
