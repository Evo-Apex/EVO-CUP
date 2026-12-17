import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ListOrdered, Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

import { EmptyBlock, ErrorBlock, Panel, PanelHead, SkeletonRows, TD, TH, THead, TR, TableWrap } from "../AdminKit";
import { deltaTone, eloKeys, formatDelta, formatElo, refreshElo, type OverstatImportRow, type OverstatPlayerRow } from "./shared";

/** 下载分数表：接口要登录，不能直接放链接。 */
async function downloadLedger(token: string | null, query: string, filename: string) {
  const response = await fetch(`/api/admin/elo/ledger.csv${query}`, { headers: { Authorization: `Bearer ${token ?? ""}` } });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error?.message || "下载失败");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/** 已导入的比赛：看每个人的加减分、下载分数表、撤销。 */
export function HistoryPanel() {
  const token = useAuthStore((state) => state.token);
  const [open, setOpen] = useState<OverstatImportRow | null>(null);
  const [undoing, setUndoing] = useState<OverstatImportRow | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: eloKeys.imports,
    queryFn: () => api.get<{ items: OverstatImportRow[] }>("/admin/elo/imports"),
  });
  const rows = data?.items ?? [];
  const download = (query: string, filename: string) =>
    void downloadLedger(token, query, filename).catch((err) => toast.error((err as Error).message));

  return (
    <Panel>
      <PanelHead
        title="已导入的比赛"
        icon={ListOrdered}
        hint={`${rows.length} 场`}
        actions={
          <Button size="sm" variant="outline" disabled={rows.length === 0} onClick={() => download("", "ELO_现在.csv")}>
            <Download className="h-3.5 w-3.5" /> 下载现在的分数表
          </Button>
        }
      />
      {error ? <ErrorBlock title="读不到记录" message={(error as Error).message} onRetry={() => void refetch()} /> : null}
      {isLoading ? <SkeletonRows /> : null}
      {!isLoading && !error && rows.length === 0 ? (
        <div className="p-3">
          <EmptyBlock title="还没有导入过比赛" />
        </div>
      ) : null}
      {rows.length > 0 ? (
        <TableWrap minWidth="min-w-[860px]">
          <THead>
            <TH>比赛</TH>
            <TH className="w-36">开赛时间</TH>
            <TH className="w-40">规模</TH>
            <TH className="w-28">ELO</TH>
            <TH className="w-80 text-right">操作</TH>
          </THead>
          <tbody>
            {rows.map((item) => {
              const counted = item.eloEnabled && item.final;
              return (
                <TR key={item.id}>
                  <TD>
                    <span className="text-ink">{item.title}</span>
                    {item.tournamentId ? null : (
                      <Badge tone="muted" className="ml-2">
                        网站上没有
                      </Badge>
                    )}
                  </TD>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">{formatDateTime(item.playedAt)}</TD>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {item.teams} 队 · {item.players} 人 · {item.played} 局
                  </TD>
                  <TD className="whitespace-nowrap text-[13px]">
                    {counted ? `系数 ${item.eloWeight}` : <span className="text-muted">{item.final ? "不计入" : "还没打完"}</span>}
                  </TD>
                  <TD>
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="secondary" onClick={() => setOpen(item)}>
                        加减分
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!counted}
                        title="做赛果图时当「赛前ELO.csv」用"
                        onClick={() => download(`?import=${item.id}&when=before`, `赛前ELO_${item.title}.csv`)}
                      >
                        <Download className="h-3.5 w-3.5" /> 赛前分数
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setUndoing(item)}>
                        <Undo2 className="h-3.5 w-3.5" /> 撤销
                      </Button>
                    </div>
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </TableWrap>
      ) : null}
      <DetailDialog item={open} onClose={() => setOpen(null)} />
      <UndoDialog item={undoing} onClose={() => setUndoing(null)} />
    </Panel>
  );
}

function DetailDialog({ item, onClose }: { item: OverstatImportRow | null; onClose: () => void }) {
  const { data, isLoading, error } = useQuery({
    queryKey: eloKeys.detail(item?.id ?? ""),
    queryFn: () => api.get<{ players: OverstatPlayerRow[] }>(`/admin/elo/imports/${item?.id}`),
    enabled: Boolean(item),
  });
  const counted = Boolean(item?.eloEnabled && item.final);
  return (
    <Dialog
      open={Boolean(item)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={item?.title ?? ""}
      description={counted ? `每个人的加减分，系数 ${item?.eloWeight}` : "这场没有计入 ELO"}
      className="max-w-3xl"
    >
      {isLoading ? <SkeletonRows /> : null}
      {error ? <p className="text-[13px] text-ember">{(error as Error).message}</p> : null}
      {data ? (
        <TableWrap minWidth="min-w-[560px]">
          <THead>
            <TH>选手</TH>
            <TH>战队</TH>
            <TH className="text-right">原来</TH>
            <TH className="text-right">变动</TH>
            <TH className="text-right">之后</TH>
          </THead>
          <tbody>
            {data.players.map((row) => (
              <TR key={row.overstatId}>
                <TD>
                  <span className="text-ink">{row.name}</span>
                  {row.userId ? null : <span className="ml-2 text-[12px] text-muted">没绑账号</span>}
                </TD>
                <TD className="text-muted">{row.team}</TD>
                <TD className="text-right font-mono tabular-nums text-muted">{counted ? formatElo(row.before) : "—"}</TD>
                <TD className={cn("text-right font-mono tabular-nums", deltaTone(row.delta))}>{counted ? formatDelta(row.delta) : "—"}</TD>
                <TD className="text-right font-mono tabular-nums text-ink">{counted ? formatElo(row.after) : "—"}</TD>
              </TR>
            ))}
          </tbody>
        </TableWrap>
      ) : null}
    </Dialog>
  );
}

function UndoDialog({ item, onClose }: { item: OverstatImportRow | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (id: string) => api.del<unknown>(`/admin/elo/imports/${id}`),
    onSuccess: () => {
      toast.success(`《${item?.title}》的导入已撤销`);
      refreshElo(queryClient);
      onClose();
    },
    onError: (error) => toast.error((error as Error).message),
  });
  return (
    <Dialog
      open={Boolean(item)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="撤销导入"
      description={item?.title}
      className="max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            取消
          </Button>
          <Button type="button" variant="danger" disabled={mutation.isPending || !item} onClick={() => item && mutation.mutate(item.id)}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            撤销
          </Button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-ink">
        这场的 ELO 会退回去，之后的比赛重新计算。
        {item?.tournamentId && item.hasGames ? "网站上这场的积分榜、每局战绩和冠军也会清空，赛事回到进行中。" : ""}
      </p>
    </Dialog>
  );
}
