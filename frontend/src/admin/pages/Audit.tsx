import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw, ScrollText } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AuditLog } from "@/lib/types";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  PageHeader,
  Panel,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "../components/AdminKit";

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

const AUDIT_LIMIT = 50;

/** 后端 /admin/audit/filtered 回包：服务端分页 + 命中总数。 */
interface AuditPage {
  items: AuditLog[];
  total: number;
  limit: number;
  offset: number;
}

/** 旧接口 /admin/audit 的回包（只有 items）。 */
interface LegacyAuditPayload {
  items?: AuditLog[];
}

/**
 * 动作筛选的固定清单：即后台真正会写入审计的动作。
 * 带 .* 的是前缀通配（如 news.* 覆盖 news.create/update/delete），
 * 是否支持由后端实现决定，这里只是把可选值显式列出来，避免用户手打拼错。
 */
const ACTION_OPTIONS = [
  "tournament.create",
  "tournament.update",
  "tournament.delete",
  "user.update",
  "user.delete",
  "registration.action",
  "registration.bulk_action",
  "drop.reset",
  "organizer.*",
  "application.review",
  "news.*",
] as const;

/** 审计动作的中文名；未登记的 action 原样展示，方便发现新写入点。 */
const ACTION_LABELS: Record<string, string> = {
  "news.create": "新建资讯",
  "news.update": "更新资讯",
  "news.delete": "删除资讯",
  "news.*": "资讯类",
  "tournament.create": "创建赛事",
  "tournament.update": "更新赛事",
  "tournament.delete": "删除赛事",
  "tournament.room_code": "修改房间码",
  "user.update": "更新用户",
  "user.delete": "删除用户",
  "user.role": "修改角色",
  "registration.action": "报名操作",
  "registration.bulk_action": "批量报名操作",
  "drop.reset": "重置空投",
  "organizer.*": "组织者类",
  "organizer.tournament.update": "组织者改赛事",
  "organizer.drop.reset": "组织者重置空投",
  "application.review": "审核办赛申请",
  "feedback.status": "反馈状态流转",
  "hall.delete": "删除大厅帖",
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function actionTone(action: string): "ion" | "flare" | "ember" {
  if (action.startsWith("news") || action.startsWith("organizer")) return "ion";
  if (action.startsWith("user")) return "flare";
  return "ember";
}

/** 带 .* 的选项按前缀匹配，其余按全等匹配（与后端的多值 action 查询语义对齐）。 */
function actionMatches(option: string, action: string): boolean {
  if (option.endsWith(".*")) return action.startsWith(option.slice(0, -1));
  return option === action;
}

/** targetType 用的是后端真实写入值，避免下拉里出现永远命中不了的空值。 */
const TARGET_TYPE_OPTIONS = [
  "tournament",
  "registration",
  "user",
  "news",
  "tournament_application",
  "feedback",
  "hall_post",
] as const;

const RANGE_OPTIONS = [
  { key: "today", label: "今天" },
  { key: "7d", label: "近 7 天" },
  { key: "30d", label: "近 30 天" },
  { key: "all", label: "全部" },
] as const;

type RangeKey = (typeof RANGE_OPTIONS)[number]["key"];

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Audit() {
  const [actorInput, setActorInput] = useState("");
  const [actor, setActor] = useState("");
  const [selectedActions, setSelectedActions] = useState<string[]>([]);
  const [targetType, setTargetType] = useState("");
  const [rangeKey, setRangeKey] = useState<RangeKey>("all");
  const [offset, setOffset] = useState(0);
  /** true = /admin/audit/filtered 还没上线，退到旧接口 + 本地过滤。 */
  const [retroMode, setRetroMode] = useState(false);

  // 操作人防抖 300ms：每敲一个字就查一次会让分页和总数疯狂跳动。
  useEffect(() => {
    const timer = window.setTimeout(() => setActor(actorInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [actorInput]);

  // 动作数组换成字符串进依赖，避免每次 setState 造新数组导致的重复触发。
  const actionsKey = selectedActions.join(",");

  // 任何筛选变化都回到第一页：否则第 5 页的 offset 施加上新条件多半是空结果。
  useEffect(() => {
    setOffset(0);
  }, [actor, actionsKey, targetType, rangeKey]);

  // 时间窗口在查询时才转成 RFC3339：'今天' 取本地零点，'全部' 直接不带参数。
  const timeWindow = useMemo<{ from: string; to: string }>(() => {
    const now = new Date();
    const to = now.toISOString();
    if (rangeKey === "today") {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      return { from: start.toISOString(), to };
    }
    if (rangeKey === "7d") return { from: new Date(now.getTime() - 7 * 86_400_000).toISOString(), to };
    if (rangeKey === "30d") return { from: new Date(now.getTime() - 30 * 86_400_000).toISOString(), to };
    return { from: "", to: "" };
  }, [rangeKey]);

  const auditQuery = useQuery({
    queryKey: retroMode
      ? qk.adminAudit(AUDIT_LIMIT)
      : ([...qk.admin("audit", "filtered"), offset, actor, actionsKey, targetType, rangeKey] as const),
    queryFn: async (): Promise<AuditPage> => {
      // 降级分支：旧接口只有「最近 N 条」，分页与筛选都在本页兜着。
      if (retroMode) {
        const payload = await api.get<LegacyAuditPayload>(`/admin/audit?limit=${AUDIT_LIMIT}`);
        const items = payload.items ?? [];
        return { items, total: items.length, limit: AUDIT_LIMIT, offset: 0 };
      }

      const params = new URLSearchParams({
        limit: String(AUDIT_LIMIT),
        offset: String(offset),
      });
      if (actor) params.set("actor", actor);
      if (selectedActions.length > 0) params.set("action", selectedActions.join(","));
      if (targetType) params.set("targetType", targetType);
      if (timeWindow.from) params.set("from", timeWindow.from);
      if (timeWindow.to) params.set("to", timeWindow.to);

      try {
        return await api.get<AuditPage>(`/admin/audit/filtered?${params.toString()}`);
      } catch (error) {
        // 404 = 检索接口未挂载：当场切回旧接口并把数据取回来，
        // 这样不会先闪一帧「加载失败」，用户也看不到白屏。
        if ((error as { status?: number })?.status === 404) {
          setRetroMode(true);
          const payload = await api.get<LegacyAuditPayload>(`/admin/audit?limit=${AUDIT_LIMIT}`);
          const items = payload.items ?? [];
          return { items, total: items.length, limit: AUDIT_LIMIT, offset: 0 };
        }
        throw error;
      }
    },
    // 翻页时保留上一页数据，表格不闪骨架。
    placeholderData: keepPreviousData,
  });

  const page: AuditPage = auditQuery.data ?? {
    items: [],
    total: 0,
    limit: AUDIT_LIMIT,
    offset: 0,
  };

  // 降级模式下筛选退化为前端过滤：仅作用于拉回来的最近 50 条，够应急复查用。
  const retroFiltered = useMemo<AuditLog[] | null>(() => {
    if (!retroMode) return null;
    const needle = actor.trim().toLowerCase();
    const fromTs = timeWindow.from ? new Date(timeWindow.from).getTime() : null;
    const toTs = timeWindow.to ? new Date(timeWindow.to).getTime() : null;
    return page.items.filter((log) => {
      if (needle) {
        const haystack = `${log.actorName ?? ""} ${log.actorId ?? ""}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (selectedActions.length > 0 && !selectedActions.some((item) => actionMatches(item, log.action))) {
        return false;
      }
      if (targetType && log.targetType !== targetType) return false;
      const createdAt = new Date(log.createdAt).getTime();
      if (fromTs !== null && !Number.isNaN(createdAt) && createdAt < fromTs) return false;
      if (toTs !== null && !Number.isNaN(createdAt) && createdAt > toTs) return false;
      return true;
    });
  }, [retroMode, page.items, actor, selectedActions, targetType, timeWindow]);

  const logs = retroFiltered ?? page.items;
  const total = retroFiltered ? retroFiltered.length : page.total;

  const pageIndex = Math.floor(offset / AUDIT_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / AUDIT_LIMIT));
  const canPrev = offset > 0;
  const canNext = offset + AUDIT_LIMIT < total;

  const filterActive =
    actorInput !== "" || actor !== "" || selectedActions.length > 0 || targetType !== "" || rangeKey !== "all";

  const toggleAction = (option: string) => {
    setSelectedActions((prev) =>
      prev.includes(option) ? prev.filter((item) => item !== option) : [...prev, option],
    );
  };

  const resetFilters = () => {
    setActorInput("");
    setActor("");
    setSelectedActions([]);
    setTargetType("");
    setRangeKey("all");
    setOffset(0);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / audit"
        title="审计日志"
        description="记录资讯、赛事、报名、房间码与用户角色的管理操作；按操作人 / 动作 / 对象 / 时间检索，只读，不可在后台删除。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{total}</span> 条
            </Meta>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void auditQuery.refetch()}
              disabled={auditQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", auditQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      <Panel>
        <Toolbar>
          <ToolbarField label="操作人" htmlFor="audit-actor" className="min-w-[11rem] flex-1 sm:max-w-[15rem]">
            <Input
              id="audit-actor"
              value={actorInput}
              onChange={(event) => setActorInput(event.target.value)}
              placeholder="昵称或用户 ID"
              aria-label="按操作人筛选"
              className="h-9 text-[13px]"
            />
          </ToolbarField>

          <ToolbarField label="动作" className="min-w-[16rem] flex-1">
            <div className="flex flex-wrap gap-1">
              {ACTION_OPTIONS.map((option) => {
                const active = selectedActions.includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={active}
                    title={option}
                    onClick={() => toggleAction(option)}
                    className={cn(
                      "h-7 shrink-0 border px-1.5 font-mono text-[11px] tracking-[0.04em] transition-colors",
                      active
                        ? "border-ember/50 bg-ember/10 text-ember"
                        : "border-line bg-void/40 text-muted hover:border-ember/30 hover:text-ink",
                    )}
                  >
                    {ACTION_LABELS[option] ?? option}
                  </button>
                );
              })}
            </div>
          </ToolbarField>

          <ToolbarField label="对象类型" htmlFor="audit-target" className="w-[11rem]">
            <Select
              id="audit-target"
              value={targetType}
              onChange={(event) => setTargetType(event.target.value)}
              className="h-9 text-[13px]"
            >
              <option value="">全部</option>
              {TARGET_TYPE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          </ToolbarField>

          <ToolbarField label="时间范围" className="w-auto">
            <div
              className="flex items-center border border-line bg-void/40"
              role="group"
              aria-label="时间范围"
            >
              {RANGE_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={rangeKey === option.key}
                  onClick={() => setRangeKey(option.key)}
                  className={cn(
                    "h-9 border-l border-line px-2 font-mono text-[12px] tracking-[0.04em] transition-colors first:border-l-0",
                    rangeKey === option.key
                      ? "bg-ember/10 text-ember"
                      : "text-muted hover:bg-panel-2 hover:text-ink",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </ToolbarField>

          {filterActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              清除筛选
            </Button>
          ) : null}

          <Meta className="ml-auto">
            窗口 <span className="text-ink">{logs.length}</span> 条 · limit {AUDIT_LIMIT}
          </Meta>
        </Toolbar>

        {retroMode ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-flare/[0.07] px-4 py-2">
            <Meta className="text-flare">
              未启用检索 · /admin/audit/filtered 未上线，当前只拉最近 {AUDIT_LIMIT} 条并在本地过滤
            </Meta>
            <Button variant="ghost" size="sm" onClick={() => setRetroMode(false)}>
              重试检索
            </Button>
          </div>
        ) : null}

        {auditQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="审计日志加载失败"
              message={(auditQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void auditQuery.refetch()}
            />
          </div>
        ) : null}

        {auditQuery.isLoading ? (
          <SkeletonRows rows={9} />
        ) : logs.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={ScrollText}
              title={filterActive ? "没有匹配的审计记录" : "还没有审计记录"}
              hint={
                filterActive
                  ? "换个操作人 / 动作，或把时间范围放宽到「全部」试试。"
                  : "管理员创建资讯、改赛事或调角色后，这里会出现对应流水。"
              }
              action={
                filterActive ? (
                  <Button size="sm" variant="outline" onClick={resetFilters}>
                    清除筛选
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[960px]">
            <THead>
              <TH className="w-48">时间</TH>
              <TH className="w-[14%]">操作人</TH>
              <TH className="w-40">动作</TH>
              <TH className="w-[22%]">对象</TH>
              <TH className="w-[26%]">详情</TH>
            </THead>
            <tbody>
              {logs.map((log) => (
                <TR key={log.id}>
                  <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted">
                    {formatFullDateTime(log.createdAt)}
                  </TD>
                  <TD className="max-w-[9rem]">
                    <span className="block truncate text-ink">{log.actorName || "系统"}</span>
                  </TD>
                  <TD className="max-w-[11rem]">
                    <span className="flex flex-col items-start gap-0.5">
                      <Badge tone={actionTone(log.action)}>{actionLabel(log.action)}</Badge>
                      <span
                        className="max-w-full truncate font-mono text-[11px] uppercase tracking-[0.08em] text-muted"
                        title={log.action}
                      >
                        {log.action}
                      </span>
                    </span>
                  </TD>
                  <TD className="max-w-[13rem]">
                    <span className="block truncate font-mono text-[12px] text-muted">
                      {log.targetType || "——"}
                      {log.targetId ? (
                        <>
                          <span className="text-line"> / </span>
                          <span className="text-ink">{log.targetId}</span>
                        </>
                      ) : null}
                    </span>
                  </TD>
                  <TD className="text-[12px] leading-relaxed text-muted">
                    <span className="block max-w-[18rem] truncate" title={log.detail}>
                      {log.detail || "——"}
                    </span>
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            {retroMode
              ? `GET /api/admin/audit?limit=${AUDIT_LIMIT} · 本地过滤`
              : `GET /api/admin/audit/filtered?limit=${AUDIT_LIMIT}`}
          </Meta>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!canPrev || auditQuery.isFetching || retroMode}
              onClick={() => setOffset(Math.max(0, offset - AUDIT_LIMIT))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              上一页
            </Button>
            <Meta className="tabular-nums">
              第 {pageIndex} 页 / 共 {totalPages} 页 · 共 {total} 条
            </Meta>
            <Button
              variant="outline"
              size="sm"
              disabled={!canNext || auditQuery.isFetching || retroMode}
              onClick={() => setOffset(offset + AUDIT_LIMIT)}
            >
              下一页
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
