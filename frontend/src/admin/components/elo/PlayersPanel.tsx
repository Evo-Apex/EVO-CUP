import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search, Undo2, Users } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label } from "@/components/ui/form";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { EmptyBlock, ErrorBlock, Panel, PanelHead, SkeletonRows, TD, TH, THead, TR, TableWrap, Toolbar } from "../AdminKit";
import { deltaTone, eloKeys, formatDelta, formatElo, refreshElo, type EloAdjustmentRow, type EloPlayerRow } from "./shared";

function useDebounced(value: string, ms = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function usePlayers(q: string, unbound: boolean, enabled = true) {
  return useQuery({
    queryKey: eloKeys.players(q, unbound),
    queryFn: () => api.get<{ items: EloPlayerRow[] }>(`/admin/elo/players?q=${encodeURIComponent(q)}${unbound ? "&unbound=1" : ""}`),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** 选手分数：绑定网站账号、手动改分。 */
export function PlayersPanel() {
  const [keyword, setKeyword] = useState("");
  const [unbound, setUnbound] = useState(false);
  const [binding, setBinding] = useState<EloPlayerRow | null>(null);
  const [adjusting, setAdjusting] = useState<EloPlayerRow | null>(null);
  const { data, isLoading, error, refetch } = usePlayers(useDebounced(keyword.trim()), unbound);
  const rows = data?.items ?? [];

  return (
    <div className="space-y-4">
      <Panel>
        <PanelHead title="选手分数" icon={Users} hint={`${rows.length} 人`} />
        <Toolbar className="items-center">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" aria-hidden />
            <Input
              aria-label="搜索选手"
              className="h-9 pl-8"
              placeholder="名字、EA ID、战队、Overstat 编号"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[color:var(--accent)]"
              checked={unbound}
              onChange={(event) => setUnbound(event.target.checked)}
            />
            只看没绑账号的
          </label>
        </Toolbar>
        {error ? <ErrorBlock title="读不到选手" message={(error as Error).message} onRetry={() => void refetch()} /> : null}
        {isLoading ? <SkeletonRows /> : null}
        {!isLoading && !error && rows.length === 0 ? (
          <div className="p-3">
            <EmptyBlock title={keyword || unbound ? "没有符合的选手" : "导入第一场比赛后，选手会出现在这里"} />
          </div>
        ) : null}
        {rows.length > 0 ? (
          <TableWrap minWidth="min-w-[760px]">
            <THead>
              <TH className="w-14">#</TH>
              <TH>选手</TH>
              <TH>战队</TH>
              <TH className="w-24 text-right">ELO</TH>
              <TH className="w-20 text-right">局数</TH>
              <TH>网站账号</TH>
              <TH className="w-52 text-right">操作</TH>
            </THead>
            <tbody>
              {rows.map((row, index) => (
                <TR key={row.userId || row.overstatIds[0]}>
                  <TD className="font-mono tabular-nums text-muted">{index + 1}</TD>
                  <TD className="text-ink">{row.name}</TD>
                  <TD className="text-muted">{row.team || "—"}</TD>
                  <TD className="text-right font-mono tabular-nums text-ink">{formatElo(row.rating)}</TD>
                  <TD className="text-right font-mono tabular-nums text-muted">{row.games}</TD>
                  <TD className={row.userId ? "text-ink" : "text-muted"}>{row.userId ? row.userName : "没绑定"}</TD>
                  <TD>
                    <div className="flex justify-end gap-1.5">
                      {row.overstatIds.length > 0 ? (
                        <Button size="sm" variant={row.userId ? "ghost" : "secondary"} onClick={() => setBinding(row)}>
                          {row.userId ? "换绑" : "绑定"}
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={() => setAdjusting(row)}>
                        改分
                      </Button>
                    </div>
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        ) : null}
      </Panel>
      <AdjustmentsPanel />
      <BindDialog row={binding} onClose={() => setBinding(null)} />
      <AdjustDialog row={adjusting} onClose={() => setAdjusting(null)} />
    </div>
  );
}

function BindDialog({ row, onClose }: { row: EloPlayerRow | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");
  useEffect(() => setKeyword(row?.userId ? "" : (row?.name ?? "")), [row]);
  const q = useDebounced(keyword.trim());
  const { data, isFetching } = usePlayers(q, false, Boolean(row) && q.length > 0);
  const accounts = q ? (data?.items ?? []).filter((item) => item.userId && item.userId !== row?.userId).slice(0, 20) : [];
  const mutation = useMutation({
    // 同一个账号的几个编号一起换
    mutationFn: async (userId: string) => {
      for (const id of row?.overstatIds ?? []) await api.patch(`/admin/elo/players/${encodeURIComponent(id)}`, { userId });
    },
    onSuccess: (_, userId) => {
      toast.success(userId ? "已绑定" : "已解除绑定");
      refreshElo(queryClient);
      onClose();
    },
    onError: (error) => toast.error((error as Error).message),
  });
  return (
    <Dialog
      open={Boolean(row)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="绑定网站账号"
      description={row ? `${row.name}${row.team ? ` · ${row.team}` : ""} · Overstat 编号 ${row.overstatIds.join("、")}` : undefined}
      className="max-w-lg"
      footer={
        row?.userId ? (
          <Button type="button" variant="danger" disabled={mutation.isPending} onClick={() => mutation.mutate("")}>
            解除和 {row.userName} 的绑定
          </Button>
        ) : undefined
      }
    >
      <Field>
        <Label htmlFor="elo-bind">搜索账号</Label>
        <Input id="elo-bind" placeholder="用户名、昵称或 EA ID" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
      </Field>
      <ul className="mt-3 max-h-72 divide-y divide-line/50 overflow-y-auto border border-line">
        {accounts.map((item) => (
          <li key={item.userId} className="flex items-center gap-3 px-3 py-2 text-[13px]">
            <span className="min-w-0 flex-1 truncate text-ink">{item.userName}</span>
            <span className="font-mono text-[12px] tabular-nums text-muted">
              {formatElo(item.rating)} · {item.games} 局
            </span>
            <Button size="sm" variant="secondary" disabled={mutation.isPending} onClick={() => mutation.mutate(item.userId)}>
              绑定
            </Button>
          </li>
        ))}
        {accounts.length === 0 ? (
          <li className="px-3 py-4 text-center text-[13px] text-muted">
            {q ? (isFetching ? "正在找…" : "没有找到账号") : "输入名字开始找"}
          </li>
        ) : null}
      </ul>
    </Dialog>
  );
}

function AdjustDialog({ row, onClose }: { row: EloPlayerRow | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    setAmount("");
    setReason("");
    setChecked(false);
  }, [row]);
  const delta = /^[+-]?\d{1,4}(\.\d{1,2})?$/.test(amount.trim()) ? Number(amount) : Number.NaN;
  const amountError = !delta || Math.abs(delta) > 2000 ? "填 -2000 到 2000 之间的数，扣分前面加减号" : null;
  const reasonError = reason.trim().length < 2 ? "请写明原因" : null;
  const mutation = useMutation({
    mutationFn: () =>
      api.post("/admin/elo/adjustments", {
        userId: row?.userId ?? "",
        overstatId: row?.overstatIds[0] ?? "",
        delta,
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast.success(`${row?.name} ${formatDelta(delta)}`);
      refreshElo(queryClient);
      onClose();
    },
    onError: (error) => toast.error((error as Error).message),
  });
  return (
    <Dialog
      open={Boolean(row)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="手动改分"
      description={row ? `${row.name} · 现在 ${formatElo(row.rating)}` : undefined}
      className="max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={mutation.isPending}>
            取消
          </Button>
          <Button type="submit" form="elo-adjust" disabled={mutation.isPending}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            确认改分
          </Button>
        </>
      }
    >
      <form
        id="elo-adjust"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (!amountError && !reasonError) mutation.mutate();
        }}
      >
        <Field>
          <Label htmlFor="elo-amount">加减多少分</Label>
          <Input
            id="elo-amount"
            className="font-mono tabular-nums"
            placeholder="例：50 或 -50"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
          {row && !amountError ? (
            <p className="mt-1 text-[13px] text-muted">改完是 {formatElo(Math.max(1, row.rating + delta))}</p>
          ) : null}
          <FieldError>{checked ? amountError : null}</FieldError>
        </Field>
        <Field>
          <Label htmlFor="elo-reason">原因</Label>
          <Input
            id="elo-reason"
            maxLength={200}
            placeholder="例：补录线下赛"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <FieldError>{checked ? reasonError : null}</FieldError>
        </Field>
      </form>
    </Dialog>
  );
}

function AdjustmentsPanel() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: eloKeys.adjustments,
    queryFn: () => api.get<{ items: EloAdjustmentRow[] }>("/admin/elo/adjustments"),
  });
  const mutation = useMutation({
    mutationFn: (id: string) => api.del<unknown>(`/admin/elo/adjustments/${id}`),
    onSuccess: () => {
      toast.success("已撤销改分");
      refreshElo(queryClient);
    },
    onError: (error) => toast.error((error as Error).message),
  });
  const rows = data?.items ?? [];
  if (rows.length === 0) return null;
  return (
    <Panel>
      <PanelHead title="改分记录" hint={`${rows.length} 条`} />
      <TableWrap minWidth="min-w-[640px]">
        <THead>
          <TH className="w-36">时间</TH>
          <TH>选手</TH>
          <TH className="w-24 text-right">变动</TH>
          <TH>原因</TH>
          <TH className="w-32">操作人</TH>
          <TH className="w-24 text-right">操作</TH>
        </THead>
        <tbody>
          {rows.map((row) => (
            <TR key={row.id}>
              <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">{formatDateTime(row.createdAt)}</TD>
              <TD className="text-ink">{row.player || "账号已删除"}</TD>
              <TD className={cn("text-right font-mono tabular-nums", deltaTone(row.delta))}>{formatDelta(row.delta)}</TD>
              <TD className="break-words text-ink">{row.reason}</TD>
              <TD className="text-muted">{row.operator || "—"}</TD>
              <TD className="text-right">
                <Button size="sm" variant="ghost" disabled={mutation.isPending} onClick={() => mutation.mutate(row.id)}>
                  <Undo2 className="h-3.5 w-3.5" /> 撤销
                </Button>
              </TD>
            </TR>
          ))}
        </tbody>
      </TableWrap>
    </Panel>
  );
}
