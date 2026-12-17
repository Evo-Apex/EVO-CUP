import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import type { PointsLeaders } from "@/lib/types";
import { cn } from "@/lib/utils";

/** 局均，保留两位；没打过是「—」。 */
export function perGame(total: number, games: number, digits = 2): string {
  return games > 0 ? (total / games).toFixed(digits) : "—";
}

/* ------------------------------ 领奖台 ------------------------------ */

const METAL = {
  1: { line: "border-t-[#ffd166]", text: "text-[#ffd166]", step: "h-24 text-5xl sm:h-36 sm:text-8xl" },
  2: { line: "border-t-[#c3ccd8]", text: "text-[#c3ccd8]", step: "h-16 text-4xl sm:h-24 sm:text-6xl" },
  3: { line: "border-t-[#d08b5b]", text: "text-[#d08b5b]", step: "h-12 text-2xl sm:h-16 sm:text-4xl" },
} as const;

export interface PodiumItem {
  key: string;
  rank: number;
  name: string;
  note: ReactNode;
  image: ReactNode;
  elo: number;
  /** 点名字：战队去战队页，选手打开名片。 */
  link: (className: string, children: ReactNode) => ReactNode;
}

/** 前三名的领奖台：第 2、1、3 名从左到右。读屏和键盘仍按名次顺序。 */
export function Podium({ items }: { items: PodiumItem[] }) {
  if (items.length === 0) return null;
  const order = ["order-2", "order-1", "order-3"];
  return (
    <ol className="grid grid-cols-3 items-end gap-2 sm:gap-4">
      {items.slice(0, 3).map((item, index) => {
        // 台阶按位置，数字按名次：并列时两个台子写同一个数字
        const metal = METAL[(index + 1) as 1 | 2 | 3];
        return (
          <li key={item.key} className={cn("min-w-0 text-center", order[index])}>
            <div className="flex flex-col items-center px-1 pb-3 sm:pb-5">
              {item.image}
              {item.link(
                "mt-2 line-clamp-2 max-w-full break-words font-display text-sm font-bold leading-tight text-ink transition-colors hover:text-ember focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40 sm:mt-3 sm:text-xl",
                item.name,
              )}
              <div className="mt-1 w-full truncate text-[12px] text-muted">{item.note}</div>
              <div
                className={cn(
                  "mt-1 font-display font-bold leading-none tabular-nums text-ink sm:mt-2",
                  index === 0 ? "text-3xl sm:text-6xl" : "text-2xl sm:text-4xl",
                )}
              >
                {Math.round(item.elo)}
              </div>
            </div>
            <div
              className={cn(
                "flex items-center justify-center border border-t-4 border-line/70 bg-gradient-to-b from-panel-2 to-panel motion-safe:animate-rise",
                metal.line,
                metal.step,
              )}
            >
              <span
                className={cn(
                  "font-display font-bold leading-none tabular-nums [[data-mode=light]_&]:brightness-[0.62]",
                  metal.text,
                )}
              >
                {item.rank}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------ 完整榜单 ------------------------------ */

export interface BoardColumn<T> {
  key: string;
  label: string;
  /** 排序用的值；null 排最后。 */
  value: (row: T) => number | null;
  render: (row: T) => ReactNode;
  /** 手机上也显示。 */
  mobile?: boolean;
}

/** 先显示几行，其余点「显示全部」。 */
const FIRST_ROWS = 10;

/**
 * 榜单：桌面是能点表头排序的表格，手机是一行一张卡片加排序下拉框。
 * 名次永远是 ELO 名次，按别的数据排序时不变。
 */
export function Board<T>({
  title,
  rows,
  columns,
  rowKey,
  rank,
  searchText,
  searchLabel,
  identity,
  mine,
  footnote,
}: {
  title: string;
  rows: T[];
  columns: BoardColumn<T>[];
  rowKey: (row: T) => string;
  rank: (row: T) => number;
  searchText: (row: T) => string;
  searchLabel: string;
  identity: (row: T) => ReactNode;
  mine: (row: T) => boolean;
  footnote?: string;
}) {
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: "elo", desc: true });
  const [keyword, setKeyword] = useState("");
  const [all, setAll] = useState(false);

  const sorted = useMemo(() => {
    const column = columns.find((item) => item.key === sort.key);
    // 默认就是后端排好的名次顺序
    if (!column || (sort.key === "elo" && sort.desc)) return rows;
    return [...rows].sort((a, b) => {
      const x = column.value(a);
      const y = column.value(b);
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return sort.desc ? y - x : x - y;
    });
  }, [columns, rows, sort]);

  const term = keyword.trim().toLowerCase();
  const found = term ? sorted.filter((row) => searchText(row).toLowerCase().includes(term)) : sorted;
  const open = all || term.length > 0;
  // 自己排在后面时，收起状态也把自己那行带上
  const visible = open ? found : found.filter((row, index) => index < FIRST_ROWS || mine(row));

  const toggle = (key: string) =>
    setSort((prev) => (prev.key === key ? { key, desc: !prev.desc } : { key, desc: true }));

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-bold tracking-[0.04em] text-ink">{title}</h2>
        <div className="flex w-full gap-2 sm:w-auto">
          <Select
            aria-label="排序"
            className="w-32 shrink-0 md:hidden"
            value={sort.key}
            onChange={(event) => setSort({ key: event.target.value, desc: true })}
          >
            {columns.map((column) => (
              <option key={column.key} value={column.key}>
                {column.label}
              </option>
            ))}
          </Select>
          <div className="relative min-w-0 flex-1 sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
              aria-hidden
            />
            <Input
              type="search"
              className="pl-9"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder={searchLabel}
              aria-label={searchLabel}
            />
          </div>
        </div>
      </div>

      <Card className="p-0">
        {visible.length === 0 ? (
          <p className="p-6 text-center text-[13px] text-muted">没有找到「{keyword.trim()}」</p>
        ) : (
          <>
            <table className="hidden w-full border-collapse text-sm md:table">
              <thead>
                <tr className="border-b border-line/70 text-[12px] text-muted">
                  <th scope="col" className="w-16 py-3 pl-4 text-left font-medium">
                    排名
                  </th>
                  <th scope="col" className="py-3 text-left font-medium">
                    <span className="sr-only">名字</span>
                  </th>
                  {columns.map((column) => {
                    const on = sort.key === column.key;
                    const Arrow = on && !sort.desc ? ArrowUp : ArrowDown;
                    return (
                      <th
                        key={column.key}
                        scope="col"
                        aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"}
                        className="px-2 py-1 text-right font-medium last:pr-4"
                      >
                        <button
                          type="button"
                          onClick={() => toggle(column.key)}
                          className={cn(
                            "inline-flex min-h-9 items-center gap-1 whitespace-nowrap transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40",
                            on && "text-ink",
                          )}
                        >
                          <Arrow className={cn("h-3 w-3", on ? "text-ember" : "opacity-0")} aria-hidden />
                          {column.label}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-line/50">
                {visible.map((row) => (
                  <tr
                    key={rowKey(row)}
                    className={cn(
                      "transition-colors hover:bg-white/[0.03]",
                      mine(row) && "bg-ember/10 hover:bg-ember/15",
                    )}
                  >
                    <td className="py-3 pl-4">
                      <RankNumber value={rank(row)} />
                    </td>
                    <td className="w-[34%] max-w-0 py-3 pr-2">{identity(row)}</td>
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        className={cn(
                          "whitespace-nowrap px-2 py-3 text-right tabular-nums last:pr-4",
                          column.key === "elo"
                            ? "font-display text-xl font-bold text-ink"
                            : sort.key === column.key
                              ? "font-semibold text-ink"
                              : "text-muted",
                        )}
                      >
                        {column.render(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="divide-y divide-line/50 md:hidden">
              {visible.map((row) => (
                <li key={rowKey(row)} className={cn("p-3", mine(row) && "bg-ember/10")}>
                  <div className="flex items-center gap-3">
                    <div className="w-9 shrink-0">
                      <RankNumber value={rank(row)} />
                    </div>
                    <div className="min-w-0 flex-1">{identity(row)}</div>
                    <div className="shrink-0 font-display text-xl font-bold tabular-nums text-ink">
                      {columns.find((column) => column.key === "elo")?.render(row)}
                    </div>
                  </div>
                  <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 pl-12 text-[12px] text-muted">
                    {columns
                      .filter((column) => column.key !== "elo" && (column.mobile || column.key === sort.key))
                      .map((column) => (
                        <div key={column.key} className="flex gap-1">
                          <dt>{column.label}</dt>
                          <dd
                            className={cn(
                              "tabular-nums",
                              column.key === sort.key ? "font-semibold text-ink" : "text-ink/80",
                            )}
                          >
                            {column.render(row)}
                          </dd>
                        </div>
                      ))}
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}
        {!open && found.length > visible.length ? (
          <div className="border-t border-line/60 p-2 text-center">
            <Button variant="ghost" onClick={() => setAll(true)}>
              显示全部 {found.length} 名
            </Button>
          </div>
        ) : null}
      </Card>
      {footnote ? <p className="mt-2 text-[12px] text-muted">{footnote}</p> : null}
    </section>
  );
}

function RankNumber({ value }: { value: number }) {
  if (value === 0) return <span className="text-muted">—</span>;
  const metal = value <= 3 ? METAL[value as 1 | 2 | 3].text : "text-muted";
  return (
    <span
      className={cn(
        "font-display text-xl font-bold leading-none tabular-nums",
        metal,
        value <= 3 && "[[data-mode=light]_&]:brightness-[0.62]",
      )}
    >
      {value}
    </span>
  );
}

/* ------------------------------ 数据之最 ------------------------------ */

type LeaderItem = PointsLeaders["items"][number];

export interface LeaderStyle {
  key: string;
  label: string;
  format: (value: number) => string;
  unit?: string;
}

/** 每一项前三名：第一名大字，二三名一行一个。没有数据的项不出现。 */
export function Leaders({
  groups,
  styles,
  image,
  link,
  columns,
}: {
  groups: PointsLeaders[];
  styles: LeaderStyle[];
  image: (item: LeaderItem, className: string) => ReactNode;
  link: (item: LeaderItem, className: string) => ReactNode;
  columns: string;
}) {
  const shown = styles
    .map((style) => ({ style, items: groups.find((group) => group.key === style.key)?.items ?? [] }))
    .filter((group) => group.items.length > 0);
  if (shown.length === 0) return null;
  const name =
    "truncate text-left font-display font-semibold text-ink transition-colors hover:text-ember focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40";
  return (
    <section>
      <h2 className="mb-3 font-display text-2xl font-bold tracking-[0.04em] text-ink">数据之最</h2>
      <div className={cn("grid gap-3", columns)}>
        {shown.map(({ style, items }) => (
          <Card key={style.key} className="flex flex-col p-4">
            <h3 className="text-[13px] text-muted">{style.label}</h3>
            <div className="mt-2 font-display text-5xl font-bold leading-none tabular-nums text-ember">
              {style.format(items[0].value)}
              {style.unit ? <span className="ml-1 text-base font-semibold text-muted">{style.unit}</span> : null}
            </div>
            <div className="mt-3 flex min-w-0 items-center gap-3">
              {image(items[0], "h-9 w-9 text-xs")}
              <div className="flex min-w-0 flex-col">
                {link(items[0], cn(name, "text-base"))}
                {items[0].note ? <span className="truncate text-[12px] text-muted">{items[0].note}</span> : null}
              </div>
            </div>
            {items.length > 1 ? (
              <ol start={2} className="mt-3 space-y-1.5 border-t border-line/60 pt-3">
                {items.slice(1).map((item, index) => (
                  <li key={item.id} className="flex items-center gap-2 text-[13px]">
                    <span className="w-4 shrink-0 tabular-nums text-muted">{index + 2}</span>
                    <span className="flex min-w-0 flex-1">{link(item, cn(name, "text-[13px]"))}</span>
                    <span className="shrink-0 tabular-nums text-ink">{style.format(item.value)}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </Card>
        ))}
      </div>
    </section>
  );
}

export function BoardSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true">
      <div className="grid grid-cols-3 items-end gap-2 sm:gap-4">
        <Skeleton className="h-40 sm:h-64" />
        <Skeleton className="h-52 sm:h-80" />
        <Skeleton className="h-36 sm:h-56" />
      </div>
      <div className="space-y-2">
        {Array.from({ length: 6 }).map((_, index) => (
          <Skeleton key={index} className="h-14 w-full" />
        ))}
      </div>
      <span className="sr-only">正在加载</span>
    </div>
  );
}
