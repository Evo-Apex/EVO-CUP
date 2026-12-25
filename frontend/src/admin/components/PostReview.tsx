import { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, CheckCheck, Flag, Users } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/form";
import green from "@/features/medals/A3.webp";
import astra from "@/features/medals/astra.webp";
import { EmptyBlock, ErrorBlock, Panel, SkeletonRows } from "./AdminKit";

// refresh：结算后要重新读取的页面数据。持章状态会显示在报名审核和参赛名单里，所以一起刷新。
const medals = {
  green: {
    name: "绿玩", image: green, manage: "管理绿玩资格", to: "/admin/users?tab=medals&medal=green",
    benefit: "", refresh: [["admin", "community-medals", "green"], ["community-medals"]],
  },
  metal: {
    name: "金属杯勋章", image: astra, manage: "管理金属杯勋章", to: "/admin/users?tab=medals&medal=astra",
    benefit: "获章选手以后报名金属杯免审。", refresh: [["admin", "metal-medals"], ["player"]],
  },
};
type Medal = keyof typeof medals;
const medalKinds = Object.keys(medals) as Medal[];

const outcomes = {
  eligible: "待发放", retained: "已持有", absent: "未核实出场", excluded: "本场不发放",
  disqualified: "已取消参赛资格", revoked: "已人工撤销", awarded: "已发放",
};

type Row = {
  teamId: string; teamName: string; userId: string; username: string; eaId: string;
  games: number; green: "active" | "none" | "revoked"; outcome: keyof typeof outcomes;
  tag?: { reason: string; note?: string; reviewer: string; updatedAt: string };
};
type Review = {
  tournamentId: string; title: string; medal: Medal; settledMedals: Medal[]; version: string; settledAt: string | null;
  settledBy: string; missing: number; rows: Row[];
};
type Edit = { action: "mark" | "clear" | "settle"; players: Row[]; medal: Medal; version: string };
const count = (rows: Row[]) => new Set(rows.map(r => r.userId)).size;
const reasons = ["触发防炸鱼", "阵容违规", "消极比赛", "违反赛事规则", "其他"];

export function PostReview({ id }: { id: string }) {
  const cache = useQueryClient();
  const [medal, setMedal] = useState<Medal>("green");
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [reason, setReason] = useState(reasons[0]);
  const [note, setNote] = useState("");
  const key = ["admin", "post-review", id];
  const path = "/admin/post-review/" + id;
  const query = useQuery({
    queryKey: [...key, medal], queryFn: () => api.get<Review>(path + "?medal=" + medal),
    placeholderData: keepPreviousData, retry: false,
  });
  const change = useMutation({
    mutationFn: async (intent: Edit) => {
      if (intent.action === "settle") {
        const result = await api.post<{ awarded: number }>(path + "/settle", { medal: intent.medal, version: intent.version });
        return "结算完成，新增" + medals[intent.medal].name + " " + result.awarded + " 人";
      }
      await api.patch(path, {
        medal: intent.medal, version: intent.version, action: intent.action, reason, note: note.trim(),
        userIds: [...new Set(intent.players.map(p => p.userId))],
      });
      return intent.action === "clear" ? "已撤销本场标记" : "已保存本场标记";
    },
    onSuccess: async (message, intent) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: key }),
        cache.invalidateQueries({ queryKey: ["admin", "audit"] }),
        ...(intent.action === "settle" ? [
          ["admin", "todos"], ["admin", "tournaments"], ["admin", "registrations"], ["admin", "team-roster"],
          ...medals[intent.medal].refresh,
        ].map(queryKey => cache.invalidateQueries({ queryKey })) : []),
      ]);
      toast.success(message);
      setEdit(null);
    },
    onError: (error) => {
      toast.error(error.message);
      setEdit(null);
      void cache.invalidateQueries({ queryKey: key });
    },
  });
  if (query.isPending) return <SkeletonRows />;
  if (query.isError) return <ErrorBlock title="复核名单加载失败" message={query.error.message} onRetry={() => void query.refetch()} />;
  const review = query.data;
  // 切换勋章时先显示上一枚的内容，读完再换，所以文案跟着数据走。
  const current = medals[review.medal];
  const locked = !!review.settledAt;
  const playing = review.rows.filter(r => r.games > 0);
  const pending = review.rows.filter(r => r.outcome === "eligible");
  const tagged = review.rows.filter(r => r.tag);
  const teams = new Map<string, Row[]>();
  for (const row of review.rows) {
    if (!teams.has(row.teamId)) teams.set(row.teamId, []);
    teams.get(row.teamId)!.push(row);
  }
  const term = search.trim().toLowerCase();
  const matches = (p: Row) => [p.username,p.eaId,p.teamName,p.tag?.reason].some(v => v?.toLowerCase().includes(term));
  const visibleTeams = [...teams.entries()].filter(([,rows]) => rows.some(matches));
  function open(action: Edit["action"], players: Row[]) {
    const existing = players.length === 1 && action === "mark" ? players[0].tag : undefined;
    setReason(existing?.reason ?? reasons[0]);
    setNote(existing?.note ?? "");
    setEdit({ action, players, medal: review.medal, version: review.version });
  }
  const busy = change.isPending || query.isFetching;
  const stale = edit && edit.version !== review.version;
  const settledNames = review.settledMedals.map(kind => medals[kind].name).join("、");
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
      <p>违规标记仅后台可见，被标记的选手本场不发勋章，已有的勋章保留。</p>
      <Link className="inline-flex items-center gap-1 py-2 font-semibold text-ion hover:underline" to={current.to}>
        {current.manage} <ArrowUpRight className="size-4" />
      </Link>
    </div>
    <Panel className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-4">
      <img src={current.image} alt="" className="size-16 shrink-0" />
      <div className="min-w-0 flex-1 basis-52">
        <Label htmlFor="review-medal">发放勋章</Label>
        <Select id="review-medal" className="max-w-60 font-semibold pointer-coarse:h-11" value={medal} disabled={change.isPending}
          onChange={e => setMedal(e.target.value as Medal)}>
          {medalKinds.map(kind => <option key={kind} value={kind}>
            {medals[kind].name} · {review.settledMedals.includes(kind) ? "已结算" : "待结算"}
          </option>)}
        </Select>
        <p className="mt-2 text-sm text-muted">
          {locked ? "结算时的名单 · " + review.settledBy + " · " + formatDateTime(review.settledAt!)
            : "只发给已核实出场、本人无本场标记且资格未被撤销的选手。" + current.benefit}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-4 text-sm text-muted">
        <span>出场 <strong className="text-ink">{count(playing)}</strong></span>
        <span>已标记 <strong className="text-ink">{count(tagged)}</strong></span>
        <span>{locked ? "已发放" : "待发放"} <strong className="text-success">{locked ? count(review.rows.filter(r => r.outcome === "awarded")) : count(pending)}</strong></span>
      </div>
      {!locked && <Button className="max-sm:w-full" disabled={busy || !playing.length} onClick={() => open("settle", pending)}>
        <CheckCheck className="size-4" />确认结算
      </Button>}
    </Panel>
    {review.missing > 0 && <p role="status" className="text-sm text-warning">
      {review.missing} 条出场记录未匹配站内选手或战队，未计入名单。{!locked && "请在结算前核对 Overstat 绑定。"}
    </p>}
    {!playing.length && <p className="text-sm text-warning">没有可核实的出场记录。请先导入最终赛果或补齐裁判逐局记录。</p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Input type="search" aria-label="搜索复核名单" placeholder="搜索战队、选手、EA ID 或标记" className="sm:max-w-xs"
        value={search} onChange={e => setSearch(e.target.value)} />
      <span className="text-xs text-muted">{term ? "搜索只影响显示，结算仍按全场名单执行" : "已报名但没有出场记录的选手不自动获章"}</span>
    </div>
    {!visibleTeams.length && <Panel><EmptyBlock title={term ? "没有匹配的选手" : "暂无本场名单"} /></Panel>}
    {visibleTeams.map(([teamId,rows]) => {
      const active = rows.filter(p => p.games > 0);
      const marked = rows.filter(p => p.tag);
      return <Panel key={teamId}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel-2 px-4 py-2">
          <Users className="size-4 text-muted" />
          <h3 className="min-w-0 break-words font-semibold text-ink">{rows[0].teamName}</h3>
          <span className="mr-auto text-xs text-muted">出场 {active.length} 人</span>
          {!locked && marked.length > 0 && <Button variant="ghost" size="sm" disabled={busy} onClick={() => open("clear",marked)}>撤销全队标记</Button>}
          {!locked && active.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => open("mark",active)}>
            <Flag className="size-3.5" />整队标记
          </Button>}
        </div>
        <ul className="divide-y divide-line">
          {rows.filter(matches).map(p => <li key={p.userId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <div className="min-w-0 flex-1 basis-36 break-all">
              <strong className="text-sm text-ink">{p.username}</strong>
              {p.eaId && <p className="text-xs text-muted">{p.eaId}</p>}
            </div>
            <span className="w-10 text-sm tabular-nums text-muted">{p.games} 局</span>
            <div className="min-w-0 flex-1 basis-36 break-words text-sm">
              {p.tag ? <>
                <strong className="text-warning">{p.tag.reason}</strong>
                {p.tag.note && <div className="break-all text-ink">{p.tag.note}</div>}
                <div className="text-xs text-muted">{p.tag.reviewer} · {formatDateTime(p.tag.updatedAt)}</div>
              </> : <span className="text-muted">无标记</span>}
            </div>
            <div className="basis-28">
              <Badge tone={p.tag ? "warning" : ["eligible","awarded","retained"].includes(p.outcome) ? "success" : "muted"}>{outcomes[p.outcome]}</Badge>
              {p.tag && p.green === "active" && <p className="mt-1 text-xs text-muted">保留原资格</p>}
            </div>
            {!locked && <div className="ml-auto flex min-w-36 justify-end gap-2">
              {p.tag && <Button size="sm" variant="ghost" disabled={busy} aria-label={"撤销标记 " + p.username} onClick={() => open("clear",[p])}>撤销</Button>}
              <Button size="sm" variant="secondary" disabled={busy} aria-label={(p.tag ? "修改标记 " : "标记违规 ") + p.username}
                onClick={() => open("mark",[p])}>{p.tag ? "修改" : "标记违规"}</Button>
            </div>}
          </li>)}
        </ul>
      </Panel>;
    })}
    {edit && <Dialog open onOpenChange={v => { if (!v && !change.isPending) setEdit(null); }}
      title={edit.action === "settle" ? "确认结算并发放" + medals[edit.medal].name : edit.action === "clear" ? "撤销本场标记" : "标记本场违规"}
      description={review.title}
      footer={<>
        <Button variant="ghost" disabled={change.isPending} onClick={() => setEdit(null)}>返回</Button>
        <Button disabled={busy || !!stale || (edit.action === "mark" && reason === "其他" && !note.trim())} onClick={() => change.mutate(edit)}>
          {edit.action === "settle" ? "确认结算 " + count(edit.players) + " 人获章" : edit.action === "mark" ? "保存标记" : "确认撤销"}
        </Button>
      </>}>
      <div className="space-y-4 text-sm">
        <p className="text-ink">{edit.action === "settle" ? "本场新增" + medals[edit.medal].name : edit.players[0].teamName} · {count(edit.players)} 人</p>
        {!!edit.players.length && <p className="max-h-32 overflow-auto break-all text-muted">{[...new Set(edit.players.map(p=>p.username))].join("、")}</p>}
        {edit.action === "settle" ? <>
          <p>本场出场 {count(playing)} 人，已标记 {count(tagged)} 人。已持章者保留资格，人工撤销的资格不会自动恢复。{medals[edit.medal].benefit}</p>
          {edit.medal === "metal" && !review.title.includes("金属杯") && <p role="alert" className="font-semibold text-warning">
            这场赛事的名称里没有「金属杯」，请确认没有选错勋章。
          </p>}
          {review.missing > 0 && <p className="text-warning">仍有 {review.missing} 条未匹配记录，将跳过这些记录。</p>}
          <p className="text-warning">结算后锁定这枚勋章的名单和标记，不可重复发放。后续撤销或恢复资格请前往勋章管理。</p>
        </> : edit.action === "mark" ? <>
          <label className="block space-y-2"><span>违规类型</span>
            <Select value={reason} onChange={e=>setReason(e.target.value)}>{reasons.map(r=><option key={r}>{r}</option>)}</Select>
          </label>
          <label className="block space-y-2"><span>内部说明{reason === "其他" ? "（必填）" : "（选填）"}</span>
            <Textarea maxLength={120} rows={3} value={note} onChange={e=>setNote(e.target.value)} placeholder="记录发生局次或核实依据，最多 120 字" />
          </label>
          <p className="text-muted">仅阻止本场发放，不扣分、不禁赛，也不会收回已有资格。{edit.players.length > 1 && "整队操作覆盖上述出场选手原有的本场标记。"}</p>
          {settledNames && <p className="text-warning">本场{settledNames}已结算，这次标记只影响{medals[edit.medal].name}。</p>}
        </> : <p>撤销后会按本场出场记录重新判断发放资格，仍需确认结算才会发放。</p>}
        {stale && <p role="alert" className="text-warning">名单已更新，请返回重新核对。</p>}
      </div>
    </Dialog>}
  </div>;
}
