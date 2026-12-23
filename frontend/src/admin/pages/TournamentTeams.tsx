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
  supportsPostReview,
  useSelectedTournament,
  useTournamentOptions,
} from "@/admin/components/tournamentSelection";
import { AdminTabs, EmptyBlock, PageHeader, Panel, SkeletonRows } from "../components/AdminKit";
import { Registrations } from "./Registrations";
import { TeamRoster } from "../components/TeamRoster";
import { PostReview } from "../components/PostReview";

export default function TournamentTeams({ canEditGroup, canPostReview }: { canEditGroup: boolean; canPostReview: boolean }) {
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
  const wantsPostReview = params.get("tab") === "post-review";
  // 从勋章管理进入时优先沿用已选完赛场次。赛事列表的直达链接始终绑定指定场次。
  const candidates = !requested && wantsPostReview
    ? items.filter(supportsPostReview).sort((a, b) => b.startsAt.localeCompare(a.startsAt))
    : items;
  // 显式指定的赛事失效时不能静默跳到另一场。
  // 默认落点（波 P30 / P31 补）：从侧栏点进来时优先落在「进行中的赛事」——旧口径先吃
  // 模块级 selected，队长上次留在哪场就钉在哪场，哪怕是三个月前结束的那场；
  // 「选择框应该在我正在办的赛事里」才是进这页的预期。链路：
  // URL 显式 event → selected 且仍在进行 → 任意进行中 → 最近开赛的（全结束期）
  // → selected → 第一场。P31：全站没有进行中赛事时不再钉死上次选择，
  // 落在最近开赛的一场（确定性落点，列表顺序怎么排都一样）。
  const activeTournament = items.find((item) => !isFinished(item.status));
  const latestTournament = items.length > 0
    ? items.reduce((a, b) => (b.startsAt > a.startsAt ? b : a))
    : undefined;
  const current = requested
    ? items.find((item) => item.id === requested)
    : (wantsPostReview
        ? candidates.find((item) => item.id === selected) ??
          candidates.find((item) => !isFinished(item.status)) ??
          candidates[0]
        : items.find((item) => item.id === selected && !isFinished(item.status)) ??
          activeTournament ??
          latestTournament ??
          items.find((item) => item.id === selected) ??
          items[0]);
  // 「切回进行中」直达（波 P30 补）：从赛事列表卡片带 ?event 点进来时显式指定优先——
  // 那是有意的；但落在一场已结束的赛事上、场上又有进行中的赛事时，页头给一个
  // 一键跳回，省得再开选择框翻。
  const canJumpToActive = Boolean(
    current && activeTournament && !isFinished(activeTournament.status) && current.id !== activeTournament.id,
  );
  const reviewable = canPostReview && current && supportsPostReview(current);
  const manual = current?.kind !== "community" && current?.entryMode === "teams";
  const editing = manual && !current?.rosterPublished && ["registering", "checkin"].includes(current?.status ?? "");
  const tab = wantsPostReview && reviewable ? "post-review"
    : params.get("tab") === "review" ? "review" : editing && params.get("tab") === "changes" ? "changes" : "roster";

  useEffect(() => {
    if (!current) return;
    if (current.id !== selected) setSelected(current.id);
    if (!requested) setParams({ event: current.id, tab: wantsPostReview ? "post-review" : tab }, { replace: true });
  }, [current?.id, requested, selected, setSelected, setParams, tab, wantsPostReview]);

  if (loading) return <SkeletonRows />;
  const back = <Link to="/admin/tournaments" onClick={(e) => {
    if (!dirty || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    changeView(() => navigate("/admin/tournaments"));
  }} className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
    <ArrowLeft size={16} /> 返回赛事列表
  </Link>;
  if (!current) return <Panel>{back}<EmptyBlock title={!requested && wantsPostReview ? "暂无已完赛的 EVO CUP 官方赛事" : "未找到这场赛事"} /></Panel>;

  return (
    <div className="space-y-4">
      {back}
      <PageHeader
        eyebrow="赛事管理"
        title={current.title}
        actions={
          <div className="w-full sm:w-72">
            {canJumpToActive && activeTournament ? (
              <button
                type="button"
                onClick={() => changeView(() => setParams({ event: activeTournament.id, tab }))}
                className="mb-2 flex w-full items-center justify-center gap-1 border border-ion/40 bg-ion/[0.07] px-2 py-1 font-mono text-[11px] uppercase tracking-[0.12em] text-ion transition-colors hover:bg-ion/15"
              >
                切回进行中的赛事 · {activeTournament.title}
              </button>
            ) : null}
            <TournamentPicker items={items} value={current.id} onChange={(event) => {
              if (event === current.id) return;
              const target = items.find(item => item.id === event);
              const next = tab === "post-review" && target && !supportsPostReview(target) ? "roster" : tab;
              changeView(() => setParams({ event, tab: next }));
            }} />
          </div>
        }
      />
      <AdminStatsStrip variant="tournaments" />
      <AdminTabs
        className="flex-wrap max-sm:[&>button]:px-2"
        tabs={[
          { key: "review", label: "报名审核" },
          { key: "roster", label: "参赛名单" },
          ...(editing ? [{ key: "changes", label: "退赛与资格处理" }] : []),
          ...(reviewable ? [{ key: "post-review", label: "赛后复核" }] : []),
        ]}
        value={tab}
        onChange={(next) => {
          if (tab !== next) changeView(() => setParams({ event: current.id, tab: next }, { replace: true }));
        }}
      />
      {tab === "post-review" ? (
        <PostReview key={current.id} id={current.id} />
      ) : tab === "review" ? (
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
