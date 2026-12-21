import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Search } from "lucide-react";

import { TeamManagePanel } from "@/admin/components/TeamManageDialog";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { formatDateTime, statusLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

import {
  EmptyBlock,
  Meta,
  Panel,
  PageHeader,
  SkeletonRows,
  TableWrap,
} from "../components/AdminKit";
import { Registrations } from "./Registrations";

interface TourOption {
  id: string;
  title: string;
  status: string;
  startsAt: string;
  /** 波 P18：官方自办 / 社区申请——选择器里和状态分段并列再分一道。 */
  kind: string;
}

type Tab = "registrations" | "teams";

/**
 * 波 P18：赛事选择重做。
 *
 * 旧版两个标签各持一个原生 <select>，切换标签丢上下文、几十场赛事一拉到底、
 * 已结束的和进行中的混在一起。现在：
 * - 选择器提到标签上方，两个标签共用一个 selected；
 * - 可搜索 + 状态徽章 + 开赛时间；
 * - 「全部 / 官方 / 社区」来源分段 + 「进行中 / 已结束」状态分段，
 *   已结束的默认收起，要看历史赛显式切过去。
 */
const ACTIVE_STATUSES = new Set(["draft", "registering", "checkin", "ongoing"]);
const isFinished = (status: string) => !ACTIVE_STATUSES.has(status);

type KindScope = "all" | "official" | "community";
const KIND_LABELS: Record<KindScope, string> = {
  all: "全部",
  official: "官方",
  community: "社区",
};

function TournamentPicker({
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
          <Badge tone={isFinished(current.status) ? "muted" : "ember"}>{statusLabel(current.status)}</Badge>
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
                    {item.id === value ? <Check className="h-3.5 w-3.5 shrink-0 text-ember" /> : null}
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

/**
 * 赛事战队管理页（波 P7 合并版，波 P18 重做选择器）：报名与审核、战队名单两个标签同页，
 * 标签上方共用一个赛事选择器——切换标签不再丢上下文。
 */
export default function TournamentTeams() {
  const [tab, setTab] = useState<Tab>("registrations");
  const [selected, setSelected] = useState("");

  const toursQuery = useQuery({
    queryKey: ["admin", "tournaments", "team-manage-page"],
    queryFn: () => api.get<{ items?: TourOption[] } | TourOption[]>("/admin/tournaments"),
  });

  const payload = toursQuery.data;
  const rawItems = Array.isArray(payload) ? payload : (payload?.items ?? []);
  const items: TourOption[] = rawItems.map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status,
    startsAt: item.startsAt ?? "",
    kind: item.kind ?? "official",
  }));
  const current = items.find((item) => item.id === selected) ?? null;

  // 默认选中第一场进行中的赛事；一场进行中的都没有时退回列表第一场。
  useEffect(() => {
    if (selected && items.some((item) => item.id === selected)) return;
    const first = items.find((item) => !isFinished(item.status)) ?? items[0];
    if (first) setSelected(first.id);
  }, [selected, items]);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="运营"
        title="赛事战队管理"
        description="上方选赛事（官方 / 社区 × 进行中 / 已结束分段、可搜索），下面两个标签共用这个选择：报名与审核走审核 / 递补 / 移出 / 批量，战队名单搜队直接放进 confirmed 报名。"
      />

      <Panel>
        <div className="flex flex-wrap items-center gap-3">
          <TournamentPicker items={items} value={current?.id ?? ""} onChange={setSelected} />
          <Meta className="ml-auto">
            共 <span className="text-ink">{items.length}</span> 场 · 进行中{" "}
            <span className="text-ink">{items.filter((item) => !isFinished(item.status)).length}</span>
          </Meta>
        </div>
      </Panel>

      <div className="flex items-center gap-2">
        {(
          [
            { key: "registrations", label: "报名与审核" },
            { key: "teams", label: "战队名单" },
          ] as { key: Tab; label: string }[]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={
              "border px-4 py-2 font-mono text-[12px] uppercase tracking-[0.14em] transition-colors " +
              (tab === item.key
                ? "border-ember/60 bg-ember/10 text-ember"
                : "border-line/70 text-muted hover:border-ember/40 hover:text-ink")
            }
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "registrations" ? (
        <Registrations tournamentId={current?.id ?? ""} />
      ) : current ? (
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