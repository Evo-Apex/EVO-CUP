import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, addDays, startOfDay } from "date-fns";
import { CalendarDays, Check, ChevronRight, Flame, Loader2, Send } from "lucide-react";

import { Seo } from "@/components/Seo";
import { SectionTitle } from "@/components/hud";
import { GradientText } from "@/components/fx/GradientText";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { cn } from "@/lib/utils";

/** 与后端 model.CasualVoteSlots 同一份白名单。 */
const SLOTS = [
  "12:00-14:00",
  "14:00-16:00",
  "16:00-18:00",
  "18:00-20:00",
  "20:00-22:00",
  "22:00-24:00",
];

/** 热力表铺 14 天：再长的档期也没人提前投。 */
const HEAT_DAYS = 14;

interface CasualVoteCell {
  playDate: string;
  slot: string;
  count: number;
}

interface MyVote {
  id: string;
  playDate: string;
  slot: string;
}

export default function CasualVotes() {
  const token = useAuthStore((state) => state.token);
  const queryClient = useQueryClient();
  const [playDate, setPlayDate] = useState(() => format(startOfDay(new Date()), "yyyy-MM-dd"));
  const [slot, setSlot] = useState(SLOTS[4] ?? "");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const summaryQuery = useQuery({
    queryKey: ["casual-votes", "summary"],
    queryFn: () => api.get<{ items: CasualVoteCell[]; threshold?: number }>("/casual-votes/summary"),
    staleTime: 30_000,
  });

  const mineQuery = useQuery({
    queryKey: ["casual-votes", "mine"],
    queryFn: () => api.get<{ items: MyVote[] }>("/casual-votes/mine"),
    enabled: Boolean(token),
    staleTime: 30_000,
  });

  const voteMutation = useMutation({
    mutationFn: () =>
      api.post<unknown>("/casual-votes", { playDate, slot, note: note.trim() }),
    onSuccess: () => {
      setError("");
      setNote("");
      queryClient.invalidateQueries({ queryKey: ["casual-votes"] });
    },
    onError: (err) => setError((err as Error)?.message || "投票失败，稍后再试。"),
  });

  const countMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const cell of summaryQuery.data?.items ?? []) {
      map.set(`${cell.playDate}|${cell.slot}`, cell.count);
    }
    return map;
  }, [summaryQuery.data]);

  const mineMap = useMemo(() => {
    const map = new Set<string>();
    for (const vote of mineQuery.data?.items ?? []) {
      map.add(`${vote.playDate}|${vote.slot}`);
    }
    return map;
  }, [mineQuery.data]);

  const days = useMemo(() => {
    const today = startOfDay(new Date());
    return Array.from({ length: HEAT_DAYS }, (_, index) => addDays(today, index));
  }, []);

  const totalVotes = (summaryQuery.data?.items ?? []).reduce((sum, cell) => sum + cell.count, 0);
  // 办赛线（波 P10）：summary 回包带着，缺键后端给 60。到线的档期标火苗提示主办。
  const threshold = summaryQuery.data?.threshold ?? 60;

  return (
    <>
      <Seo title="娱乐赛投票 · 开黑时间" description="投出你想打娱乐赛的日子与时段，主办按最热档期开赛。" />
      <div className="mx-auto w-full max-w-7xl px-4 pb-16 pt-8 sm:px-6">
        <div className="grid gap-8 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-8">
            <div className="flex items-center gap-2 font-mono text-[12px] uppercase tracking-[0.35em] text-ember">
              <span className="h-px w-8 bg-ember" />
              CASUAL VOTES / 开黑时间投票
            </div>
            <h1 className="mt-3 font-display text-4xl font-bold uppercase leading-[0.95] tracking-[0.02em] text-ink sm:text-5xl">
              <GradientText>娱乐赛投票</GradientText>
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted">
              投出你想打娱乐赛的日子与时段——娱乐赛不限赛制，大逃杀、竞技场都能开，
              投票热度只是开赛的信号，不锁死任何模式。某一档投到 {threshold} 票，
              就是提醒主办：该考虑排一场了。一人可投多格，同格重复提交只更新备注。
            </p>
          </div>
          <div className="lg:col-span-4">
            <div className="grid grid-cols-2 gap-px border border-line/50 bg-line/30">
              <div className="bg-void/60 px-3.5 py-3">
                <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">总票数</div>
                <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular-nums text-ember">
                  {totalVotes}
                </div>
              </div>
              <div className="bg-void/60 px-3.5 py-3">
                <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">我的票</div>
                <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular-nums text-flare">
                  {token ? (mineQuery.data?.items.length ?? 0) : "—"}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-8 grid gap-6 lg:grid-cols-12">
          {/* 左：投票表单 */}
          <Card className="p-5 lg:col-span-4">
            <SectionTitle title="投一票" hint="CAST YOUR VOTE" />
            {!token ? (
              <p className="mt-4 border border-line/60 bg-void/60 px-3 py-3 text-[13px] leading-relaxed text-muted">
                登录才能投票。
                <a href="/login" className="ml-1 text-ember hover:text-flare">去登录</a>
              </p>
            ) : null}
            <div className="mt-4 space-y-4">
              <div>
                <label className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">哪天</label>
                <div className="relative mt-1.5">
                  <CalendarDays className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                  <Input
                    type="date"
                    className="pl-9"
                    value={playDate}
                    min={format(startOfDay(new Date()), "yyyy-MM-dd")}
                    max={format(addDays(startOfDay(new Date()), 90), "yyyy-MM-dd")}
                    onChange={(event) => setPlayDate(event.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">什么时段</label>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {SLOTS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setSlot(option)}
                      className={cn(
                        "border px-2 py-1.5 font-mono text-[12px] tracking-[0.06em] transition-colors",
                        slot === option
                          ? "border-ember/70 bg-ember/10 text-ember"
                          : "border-line/60 text-muted hover:border-ember/40 hover:text-ink",
                      )}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">备注（选填）</label>
                <Input
                  className="mt-1.5"
                  maxLength={200}
                  placeholder="例如：当晚有人缺替补"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
              {error ? <p className="text-[12px] text-flare">{error}</p> : null}
              <Button
                className="w-full"
                disabled={!token || voteMutation.isPending}
                onClick={() => voteMutation.mutate()}
              >
                {voteMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                提交投票
              </Button>
            </div>
          </Card>

          {/* 右：档期热力 */}
          <Card className="p-5 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionTitle title="未来两周投票分布" hint="SLOT HEAT / 档期热力" />
              <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                {summaryQuery.isFetching ? "SYNC…" : `${HEAT_DAYS} DAYS`}
              </span>
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse">
                <thead>
                  <tr>
                    <th className="border-b border-line/60 px-2 py-2 text-left font-mono text-[10px] uppercase tracking-[0.16em] text-muted">日期</th>
                    {SLOTS.map((option) => (
                      <th key={option} className="border-b border-line/60 px-2 py-2 text-center font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                        {option}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {days.map((day) => {
                    const key = format(day, "yyyy-MM-dd");
                    return (
                      <tr key={key} className="group">
                        <td className="border-b border-line/40 px-2 py-1.5 font-mono text-[12px] text-ink/80">
                          {format(day, "MM-dd")}
                          <span className="ml-1.5 text-[10px] text-muted">{format(day, "EEE")}</span>
                        </td>
                        {SLOTS.map((option) => {
                          const count = countMap.get(`${key}|${option}`) ?? 0;
                          const mine = mineMap.has(`${key}|${option}`);
                          const hot = count >= threshold;
                          return (
                            <td key={option} className="border-b border-line/40 px-2 py-1.5 text-center">
                              <span
                                className={cn(
                                  "inline-flex h-7 w-12 items-center justify-center gap-1 border font-mono text-[12px] tabular-nums transition-colors",
                                  count === 0 && "border-line/40 text-muted/40",
                                  count > 0 && !mine && !hot && "border-ember/40 bg-ember/10 text-ember",
                                  count > 0 && mine && "border-flare/60 bg-flare/10 text-flare",
                                  hot && "border-flare/70 bg-flare/15 text-flare",
                                )}
                                title={hot ? `达到办赛线 ${threshold} 票，主办可以考虑开一场` : undefined}
                              >
                                {count > 0 ? count : "·"}
                                {hot ? <Flame className="h-2.5 w-2.5" /> : null}
                                {mine && count > 0 ? <Check className="h-2.5 w-2.5" /> : null}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-3 flex items-center gap-1.5 text-[12px] text-muted">
              <ChevronRight className="h-3 w-3 text-ember" />
              橙色是有票的档期，描边金色的是你投过的格子；
              <Flame className="h-3 w-3 text-flare" />
              满 {threshold} 票标火苗：符合办赛时间段，主办考虑开一场。
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}