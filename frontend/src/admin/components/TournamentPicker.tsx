import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { formatDateTime, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

import { isFinished, type TourOption } from "./tournamentSelection";

/**
 * 赛事选择器（波 P18 重做，波 P19 抽共享）：
 *
 * 可搜索 + 状态徽章 + 开赛时间 + 两道分段——「全部 / 官方 / 社区」来源 ×
 * 「进行中 / 已结束」状态，已结束的默认收起，要看历史赛显式切过去。
 * 波 P19 起从 TournamentTeams 抽出，配合 tournamentSelection 的模块级选中存储，
 * 任何后台页都能挂同一个选择器、共享同一个 selected。
 */

type KindScope = "all" | "official" | "community";
const KIND_LABELS: Record<KindScope, string> = {
  all: "全部",
  official: "官方",
  community: "社区",
};

export function TournamentPicker({
  items,
  value,
  onChange,
}: {
  items: TourOption[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"active" | "finished">("active");
  const [kind, setKind] = useState<KindScope>("all");
  const boxRef = useRef<HTMLDivElement>(null);
  const current = items.find((item) => item.id === value) ?? null;

  const activeCount = items.filter((item) => !isFinished(item.status)).length;
  const finishedCount = items.length - activeCount;
  const pool = items
    .filter((item) => (kind === "all" ? true : item.kind === kind))
    .filter((item) => (scope === "active" ? !isFinished(item.status) : isFinished(item.status)));
  const term = query.trim().toLowerCase();
  const list = term ? pool.filter((item) => item.title.toLowerCase().includes(term)) : pool;

  // 点外面 / Esc 收起
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative w-full max-w-md" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-2 border border-line/70 bg-panel-2 px-3 py-2 text-left transition hover:border-ember/50"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="min-w-0 flex-1 truncate font-display text-[14px] font-semibold text-ink">
          {current?.title ?? "选择赛事"}
        </span>
        {current ? (
          <Badge tone={isFinished(current.status) ? "muted" : "ember"}>
            {statusLabel(current.status)}
          </Badge>
        ) : null}
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>

      {open ? (
        <div className="absolute left-0 right-0 z-50 mt-1 border border-line/70 bg-panel shadow-2xl shadow-black/40">
          <div className="border-b border-line/70 p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索赛事名称…"
                className="h-8 w-full border border-line/70 bg-void/40 pl-8 pr-2 text-[13px] text-ink outline-none focus:border-ember/60"
              />
            </div>
            <div className="mt-2 flex overflow-hidden border border-line/70">
              {(
                [
                  ["all", KIND_LABELS.all],
                  ["official", KIND_LABELS.official],
                  ["community", KIND_LABELS.community],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setKind(key)}
                  className={cn(
                    "flex-1 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.12em] transition-colors",
                    kind === key ? "bg-ion/15 text-ion" : "text-muted hover:text-ink",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="mt-2 flex overflow-hidden border border-line/70">
              {(
                [
                  ["active", `进行中 ${activeCount}`],
                  ["finished", `已结束 ${finishedCount}`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setScope(key)}
                  className={cn(
                    "flex-1 px-2 py-1 font-mono text-[11px] uppercase tracking-[0.12em] transition-colors",
                    scope === key ? "bg-ember/15 text-ember" : "text-muted hover:text-ink",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <ul className="max-h-72 overflow-y-auto" role="listbox">
            {list.length === 0 ? (
              <li className="px-3 py-6 text-center text-[12px] text-muted">没有匹配的赛事</li>
            ) : (
              list.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={item.id === value}
                    onClick={() => {
                      onChange(item.id);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-ember/10",
                      item.id === value && "bg-ember/10",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-ink">{item.title}</span>
                      <span className="block font-mono text-[11px] tabular-nums text-muted">
                        {item.kind === "community" ? "社区 · " : "官方 · "}
                        {formatDateTime(item.startsAt)} 开赛
                      </span>
                    </span>
                    <Badge tone={isFinished(item.status) ? "muted" : "ember"}>
                      {statusLabel(item.status)}
                    </Badge>
                    {item.id === value ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-ember" />
                    ) : null}
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}