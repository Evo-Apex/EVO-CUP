import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, RefreshCw, TriangleAlert } from "lucide-react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { ErrorBlock, SkeletonTiles } from "@/admin/components/AdminKit";
import { ep, shortName } from "@/features/shop/data";
import { entryEP, rankBands, sampleWeek, weeklySchedule, weeklySupply } from "@/features/shop/rules";
import type { Catalog } from "@/features/shop/types";

type Stats = {
  accounts: number;
  available: number;
  frozen: number;
  earned: number;
  spent: number;
  credited: number;
  corrected: number;
  entries: number;
  settlements: number;
};

function Supply({ price }: { price: number }) {
  const [teams, setTeams] = useState(20);
  const [share, setShare] = useState(100);
  const weekly = weeklySupply(teams);
  const monthly = (weekly * 52) / 12;
  const units = (monthly * share) / 100 / price;
  return (
    <section aria-label="供货试算" className="mt-8 border-t border-line pt-5" data-testid="ep-supply">
      <h3 className="text-lg font-bold">每月需要准备多少件？</h3>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        按上面的单价估算。假设每周两场 1 倍、一场 1.5 倍，每队每场三人打满。个人出勤设置不会影响全站发放量。
      </p>
      <div className="my-4 grid gap-5 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          每场参赛队伍　{teams} 队
          <input
            type="range"
            aria-label="每场参赛队伍"
            min={2}
            max={20}
            value={teams}
            onChange={(e) => setTeams(+e.target.value)}
            className="h-9 w-full accent-ember"
          />
        </label>
        <label className="grid gap-1 text-sm">
          当月新增 EP 用于这件商品的比例　{share}%
          <input
            type="range"
            aria-label="用于这件商品的比例"
            min={0}
            max={100}
            step={5}
            value={share}
            onChange={(e) => setShare(+e.target.value)}
            className="h-9 w-full accent-ember"
          />
        </label>
      </div>
      <dl className="grid gap-px bg-line sm:grid-cols-3">
        {[
          ["每周发放", ep(weekly) + " EP"],
          ["月均发放", ep(Math.round(monthly)) + " EP"],
          [
            "折合月均兑换量",
            units.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " 件",
          ],
        ].map(([k, v]) => (
          <div className="bg-panel-2 p-4" key={k}>
            <dt className="text-sm text-muted">{k}</dt>
            <dd className="mt-1 text-xl font-bold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs leading-relaxed text-muted">
        仅折算新增 EP 的购买力。供货时还要考虑选手已有的余额、心愿人数、限兑周期和预约队列。
      </p>
    </section>
  );
}

function Pricing() {
  const [price, setPrice] = useState("3600");
  const [attend, setAttend] = useState([true, true, true]);
  const [percent, changePercent] = useState(100);
  const [item, setItem] = useState("");
  const { data } = useQuery({
    queryKey: ["shop", "catalog"],
    queryFn: () => api.get<Catalog>("/shop"),
    staleTime: 30_000,
  });
  const ok = Number.isSafeInteger(+price) && +price > 0 && +price <= 1000000000;
  const weekly = rankBands.map((row) => {
    const points = sampleWeek(row.bonus, attend, percent);
    const months = points && ok ? ((+price / points) * 12) / 52 : null;
    return { ...row, points, months };
  });
  return (
    <section className="border-t border-line p-4 sm:p-6">
      <h2 className="text-xl font-bold">兑换周期试算</h2>
      <p className="mt-2 text-sm text-muted">
        假设从 0 EP 开始，每场都获得同一档名次。按一年 52
        周折算，未计入其他消费和等待补货的时间。试算不会修改商品或发放规则。
      </p>
      <div className="my-5 grid gap-5 lg:grid-cols-3">
        <label className="grid min-w-0 gap-2 text-sm">
          参考商品
          <Select
            value={item}
            className="min-w-0 w-full"
            onChange={(e) => {
              const selected = data?.products.find((p) => p.id === e.target.value);
              setItem(selected?.id ?? "");
              if (selected) setPrice(String(selected.price));
            }}
          >
            <option value="">手动输入价格</option>
            {data?.products.map((p) => (
              <option key={p.id} value={p.id}>
                {shortName(p)}
              </option>
            ))}
          </Select>
        </label>
        <label className="grid min-w-0 gap-2 text-sm">
          兑换价格（EP）
          <Input
            type="number"
            value={price}
            min={1}
            max={1000000000}
            step={1}
            onChange={(e) => {
              setItem("");
              setPrice(e.target.value);
            }}
          />
        </label>
        <label className="grid gap-2 text-sm">
          每场出场比例　{percent}%
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={percent}
            className="w-full accent-ember"
            onChange={(e) => changePercent(+e.currentTarget.value)}
          />
        </label>
      </div>
      <fieldset className="mb-5 flex flex-wrap gap-x-7 gap-y-1">
        <legend className="sr-only">每周参加的比赛</legend>
        {weeklySchedule.map((event, i) => (
          <label key={event.name} className="inline-flex min-h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={attend[i]}
              className="size-4 accent-ember"
              onChange={() => setAttend((prev) => prev.map((v, j) => (i === j ? !v : v)))}
            />
            {event.name} ×{event.rate}
          </label>
        ))}
      </fieldset>
      {!ok ? (
        <p role="alert" className="text-warning">
          请输入 1 到 10 亿之间的整数价格。
        </p>
      ) : !weekly[0].points ? (
        <p role="status">请至少选一场比赛，并将出场比例调到 0% 以上。</p>
      ) : (
        <div className="grid gap-y-3 text-sm tabular-nums" data-testid="ep-projection">
          <div className="grid grid-cols-[74px_80px_1fr_auto] gap-1 text-xs text-muted sm:grid-cols-[120px_112px_1fr_110px]">
            <span>最终名次</span>
            <span>每周 EP</span>
            <span className="hidden sm:block">参考区间为 3–6 个月</span>
            <span className="col-start-4 text-right">所需月数</span>
          </div>
          {weekly.map((r) => (
            <div
              key={r.rank}
              className="grid grid-cols-[74px_80px_1fr_80px] items-center gap-1 sm:grid-cols-[120px_112px_1fr_110px]"
            >
              <span>第 {r.rank} 名</span>
              <span>{ep(r.points)}</span>
              <div aria-hidden className="relative h-2 bg-panel-2">
                <div className="absolute -inset-y-1 left-1/4 w-1/4 border-x border-line-strong bg-ink/10" />
                <div
                  className="relative h-full bg-ember"
                  style={{ width: Math.min(100, (r.months! * 100) / 12) + "%" }}
                />
              </div>
              <strong className="text-right">{r.months! < 0.1 ? "<0.1" : r.months!.toFixed(1)} 个月</strong>
            </div>
          ))}
          <p className="mt-2 text-xs leading-relaxed text-muted">
            每场按（{entryEP} EP ＋ 排名奖励）× 倍率 × 出场比例计算后四舍五入。进度条以 12 个月为满格，阴影标记 3–6
            个月。
          </p>
        </div>
      )}
      {ok && <Supply price={+price} />}
    </section>
  );
}

export function EpOperations() {
  const id = useAuthStore((s) => s.user?.id);
  const stats = useQuery({
    queryKey: ["admin", "ep", "stats", id],
    queryFn: () => api.get<Stats>("/admin/ep/stats"),
    retry: false,
  });
  const d = stats.data;
  const balanced = d && d.earned === d.credited - d.corrected && d.earned === d.available + d.frozen + d.spent;
  return (
    <>
      <section className="space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-bold">全站 EP</h2>
          <Button variant="outline" size="sm" onClick={() => void stats.refetch()} disabled={stats.isFetching}>
            <RefreshCw size={14} />
            刷新汇总
          </Button>
        </div>
        {stats.error ? (
          <ErrorBlock title="无法读取汇总" message={stats.error.message} onRetry={() => void stats.refetch()} />
        ) : !d ? (
          <SkeletonTiles />
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-4">
              {(
                [
                  ["累计净发放", d.earned],
                  ["可用总额", d.available],
                  ["预约冻结", d.frozen],
                  ["累计净消费", d.spent],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="bg-panel-2 p-3 sm:p-5">
                  <dt className="text-sm text-muted">{k}</dt>
                  <dd className="mt-2 break-all text-xl font-bold tabular-nums sm:text-2xl">{ep(v)}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-x-7 gap-y-3 text-sm text-muted">
              <span>累计发放 {ep(d.credited)}</span>
              <span>累计扣回 {ep(d.corrected)}</span>
              <span>账户 {ep(d.accounts)}</span>
              <span>人均持有 {d.accounts ? ep(Math.round((d.available + d.frozen) / d.accounts)) : "—"}</span>
              <span>结算赛事 {ep(d.settlements)}</span>
              <span>流水 {ep(d.entries)} 笔</span>
            </div>
            <div className="flex gap-2 py-1 text-sm">
              {balanced ? (
                <>
                  <CheckCircle2 className="shrink-0 text-success" size={18} />
                  汇总一致，净发放等于可用、冻结和净消费之和。
                </>
              ) : (
                <p role="alert" className="flex gap-2 text-warning">
                  <TriangleAlert size={18} />
                  汇总存在差异，请核对账户和流水。
                </p>
              )}
            </div>
          </>
        )}
      </section>
      <Pricing />
    </>
  );
}
