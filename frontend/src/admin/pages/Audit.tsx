import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Layers,
  Loader2,
  RefreshCw,
  ScrollText,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { auditActionSensitive } from "../components/sensitiveActions";
import type { AuditLog } from "@/lib/types";
import { useAuthStore } from "@/store/auth";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  MiniBar,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
  type AdminTone,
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
  // 站点级写入：改谁有什么能力、改站点设置、跑一次自动备份
  "permission.update",
  "settings.update",
  "backup.auto",
] as const;

/**
 * 「权限变更」快捷筛选的 q 值。
 *
 * 后端 q 是自由文本前缀/包含匹配，置成 permission. 就能一次捞出
 * permission.update（以及以后 permission.* 的任何新动作）；
 * 角色权限只有少数几个人会动，单独给一个 chip 比在动作下拉里逐条勾更快。
 */
const PERMISSION_QUERY = "permission.";

/** 审计动作的中文名；未登记的 action 原样展示，方便发现新写入点。 */
const ACTION_LABELS: Record<string, string> = {
  "news.create": "新建资讯",
  "news.update": "更新资讯",
  "news.delete": "删除资讯",
  "news.*": "资讯类",
  "tournament.create": "创建赛事",
  "elo.import": "导入赛果",
  "elo.undo": "撤销导入",
  "elo.bind": "绑定选手账号",
  "elo.adjust": "手动改 ELO",
  "elo.adjust_undo": "撤销改 ELO",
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
  "permission.update": "修改角色权限",
  "settings.update": "更新站点设置",
  "backup.auto": "自动备份",
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

/**
 * 明细行里的操作人昵称。
 *
 * 聚合接口这次明确会回 username（AuditActorRank 里的展示名），明细行是老接口的
 * actorName；两个字段都可能出现，也可能只来一个。统一从这里取，
 * 表格、本地过滤与「按操作人」反查表都走同一口径，避免一处叫昵称、一处叫 ID。
 */
type AuditActorFields = AuditLog & { actorUsername?: string; username?: string };

function actorNameOf(log: AuditLog): string {
  const raw = log as AuditActorFields;
  return (raw.actorUsername ?? raw.username ?? raw.actorName ?? "").trim();
}

/**
 * 自由文本 q 的本地匹配：动作、对象、详情、操作人，任一处包含即命中。
 *
 * 为什么本地也要匹配一次：q 是契约里「快捷筛选」要发的参数，
 * 但 /admin/audit/filtered 的实现可能还没认它；只发不筛会让 chip
 * 点亮了却一条也没少。服务端已经筛过时，这段只是把同一批再筛一遍，
 * 不会多删任何一行。
 */
function matchesQuery(log: AuditLog, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const haystack =
    `${log.action} ${log.targetType} ${log.targetId ?? ""} ${log.detail ?? ""} ${actorNameOf(log)}`.toLowerCase();
  return haystack.includes(needle);
}

/**
 * 「敏感操作」的本地球筛口径（v33 · E-5 升级）：改用共享模块
 * sensitiveActions.auditActionSensitive——精确集合 + 前缀族 + user.update
 * 带角色 detail，与后端 auditActionSensitive 同清单。
 *
 * 为什么不用 q 交给后端：q 是自由文本（动作 / 对象 / 详情任意位置包含即可），
 * 而「敏感」是固定清单 —— 共享模块让页面 chip 与 CSV 第 7 列不会漂移。
 * 它仍只作用于当前这一页（与服务端分页并存），计数按「本页命中」标注。
 */

function actionTone(action: string): "ion" | "flare" | "ember" {
  // 配置类写入（资讯 / 主办方 / 角色权限 / 站点设置 / 自动备份）统一走青色；
  // 只有用户与账号相关的动作走橙色，危险动作才落到默认的 ember。
  if (
    action.startsWith("news") ||
    action.startsWith("organizer") ||
    action.startsWith("permission") ||
    action.startsWith("settings") ||
    action.startsWith("backup")
  ) {
    return "ion";
  }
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
  // 站点级写入的对象：role_permission 是「角色:权限键」，setting 是整份站点设置，
  // backup 是自动备份写下的文件（targetId 是文件名）
  "role_permission",
  "setting",
  "backup",
] as const;

const RANGE_OPTIONS = [
  { key: "today", label: "今天" },
  { key: "7d", label: "近 7 天" },
  { key: "30d", label: "近 30 天" },
  { key: "all", label: "全部" },
] as const;

type RangeKey = (typeof RANGE_OPTIONS)[number]["key"];

/* -------------------------------------------------------------------------- */
/* 聚合与导出                                                                  */
/* -------------------------------------------------------------------------- */

/** 聚合卡只取 Top 10：Top 列表本来就是给「谁在狂点」用的，再多也读不完。 */
const SUMMARY_LIMIT = 10;

/**
 * 明细筛选 / 聚合卡 / CSV 导出共用同一个时间窗口。
 * 'all' 折成 90 天：聚合与导出都在服务端扫表，不能真的「全量」拉一次；
 * 页面上把窗口写出来（近 N 天），比让运营以为导了十年数据更诚实。
 */
const RANGE_DAYS: Record<RangeKey, number> = {
  today: 1,
  "7d": 7,
  "30d": 30,
  all: 90,
};

/** 资源类型的中文名；未登记的取值原样展示，方便发现新写入点。 */
const TARGET_TYPE_LABELS: Record<string, string> = {
  tournament: "赛事",
  registration: "报名",
  user: "用户",
  news: "资讯",
  tournament_application: "办赛申请",
  feedback: "反馈",
  hall_post: "大厅帖",
  team: "战队",
  role_permission: "角色权限",
  setting: "站点设置",
  backup: "备份文件",
};

function targetTypeLabel(value: string): string {
  return TARGET_TYPE_LABELS[value] ?? value;
}

/**
 * /admin/audit/summary 的三种分桶走同一套归一化：
 * 后端可能回 {actorName,count} / {action,count} / {targetType,count}，
 * 也可能回 {key,count} 这种通用形态 —— 契约只约定了字段名 actors/actions/targets，
 * 没约定桶里的键叫什么，前端两种都认，避免后端一改名整块聚合就空掉。
 */
interface AuditBucket {
  key: string;
  label: string;
  count: number;
}

interface AuditSummaryPayload {
  /** 后端回的是「真正生效」的窗口与 Top N（会被夹到 1..365 / 1..50）。 */
  days?: number;
  limit?: number;
  total?: number;
  actors?: unknown;
  actions?: unknown;
  targets?: unknown;
}

function readText(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function readCount(record: Record<string, unknown>): number {
  for (const key of ["count", "n", "total", "hits", "value"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return 0;
}

function normalizeBuckets(raw: unknown, keys: readonly string[]): AuditBucket[] {
  if (!Array.isArray(raw)) return [];
  const rows: AuditBucket[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const key = readText(record, keys);
    rows.push({ key, label: key, count: readCount(record) });
  }
  // 后端已经排过序，这里再排一次是保险：分桶顺序错了运营会以为「Top1」是最大值。
  return rows.sort((a, b) => b.count - a.count).slice(0, SUMMARY_LIMIT);
}

/** 看起来像 uuid 的键：聚合按 actorId 返回时用它去明细里反查昵称。 */
const UUID_LIKE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}/i;

/**
 * 带 Bearer 拉文件再触发浏览器下载。
 * 为什么不用 window.open('/api/admin/audit/export.csv')：登录态是 localStorage 里的
 * Bearer token，浏览器自己发起的导航不会带 Authorization 头，只会稳定拿到 401。
 * 所以走 fetch → blob → objectURL → a.download（与 features/admin/ScoreEntryPanel 同法）。
 *
 * 返回值里的 truncated 来自 X-Audit-Export-Truncated：
 * 后端一次最多导 20000 行，超出会悄悄截断 —— 不提示的话，拿这份文件对账的人
 * 会以为数据就这么多。
 *
 * 导出的列与聚合卡同口径：时间 / actorUsername（操作人昵称）/ 动作 / 对象类型 /
 * 对象 ID / 详情 / sensitive。为什么用 actorUsername 而不是 actorId：拿 CSV 对账的人
 * 认的是昵称，ID 只适合排查程序问题；列名与后端表头保持一致，运维照文档就能找出对应列。
 *
 * sensitiveOnly=true 时带上 ?sensitive=1（v33 · E-5）：与页面「敏感操作」chip
 * 同口径，导出的就是那份清单——不用导完再拿 Excel 筛一遍。
 */
async function downloadAuditCsv(
  days: number,
  sensitiveOnly = false,
): Promise<{ truncated: boolean }> {
  const token = useAuthStore.getState().token;
  const headers = new Headers({ Accept: "text/csv, text/plain, */*" });
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const query = sensitiveOnly ? `?days=${days}&sensitive=1` : `?days=${days}`;
  const response = await fetch(`/api/admin/audit/export.csv${query}`, { headers });
  if (!response.ok) {
    // 导出失败时后端照样回 JSON 信封，把 message 透出来，运营才知道是权限还是没数据。
    const raw = await response.text();
    let message = `导出失败（HTTP ${response.status}）`;
    try {
      const payload = JSON.parse(raw) as { error?: { message?: string } };
      if (payload?.error?.message) message = payload.error.message;
    } catch {
      /* 非 JSON（网关错误页）就沿用上面的默认文案 */
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  // 后端已经给了一个只由「窗口天数 + 日期」拼的干净文件名，优先用它。
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const matched = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
  link.download =
    matched?.[1]?.trim() || `audit-${days}d-${new Date().toISOString().slice(0, 10)}.csv`;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // 延后释放：同步 revoke 在部分浏览器上会把刚开始的下载一起掐掉。
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { truncated: response.headers.get("X-Audit-Export-Truncated") === "1" };
}

/* -------------------------------------------------------------------------- */
/* 聚合卡                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 三个聚合卡（操作人 / 操作 / 资源）共用一块：
 * 列宽、占比口径、空态必须完全一致 —— 复制三遍后只要有人改了一处，
 * 三张卡就会画出三种「占比」算法，运营会以为数据出错了。
 * 条长按本卡最大值归一，而不是按 total 归一：Top10 榜看不出量级差异就白搭了。
 */
function AggregatePanel({
  title,
  hint,
  icon: Icon,
  column,
  rows,
  tone,
  loading,
  error,
  onRetry,
  emptyHint,
}: {
  title: string;
  hint: string;
  icon: LucideIcon;
  column: string;
  rows: AuditBucket[];
  tone: AdminTone;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  emptyHint: string;
}) {
  const max = rows.reduce((top, row) => Math.max(top, row.count), 0);

  return (
    <Panel>
      <PanelHead title={title} hint={hint} icon={Icon} />
      {loading ? (
        <SkeletonRows rows={6} />
      ) : error ? (
        <div className="p-2">
          <ErrorBlock
            title={`${title}聚合加载失败`}
            message="聚合接口可能还没上线，明细表与筛选不受影响。"
            onRetry={onRetry}
          />
        </div>
      ) : rows.length === 0 ? (
        <div className="p-3">
          <EmptyBlock icon={Icon} title="这个窗口还没有记录" hint={emptyHint} />
        </div>
      ) : (
        <TableWrap minWidth="min-w-[340px]">
          <THead>
            <TH>{column}</TH>
            <TH className="w-16 text-right">次数</TH>
            <TH className="w-[34%]">占比</TH>
          </THead>
          <tbody>
            {rows.map((row, index) => (
              <TR key={`${row.key}:${index}`}>
                <TD className="max-w-[12rem]">
                  <span
                    className="block truncate text-[13px] text-ink"
                    title={row.key || row.label}
                  >
                    {row.label}
                  </span>
                </TD>
                <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ink">
                  {row.count.toLocaleString("en-US")}
                </TD>
                <TD>
                  <MiniBar
                    value={max > 0 ? Math.max(3, (row.count / max) * 100) : 0}
                    tone={tone}
                  />
                </TD>
              </TR>
            ))}
          </tbody>
        </TableWrap>
      )}
    </Panel>
  );
}


/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Audit() {
  const [actorInput, setActorInput] = useState("");
  const [actor, setActor] = useState("");
  const [selectedActions, setSelectedActions] = useState<string[]>([]);
  const [targetType, setTargetType] = useState("");
  /** 自由文本筛选：目前只由「权限变更」快捷 chip 写入（q=permission.）。 */
  const [q, setQ] = useState("");
  /**
   * 「敏感操作」chip：本地过滤本页，不走 q。
   * 为什么单独一个开关：q 是服务端的自由文本匹配，而「敏感」是固定的四类动作；
   * 写成本地开关后，后端换 q 的口径也不会让这个 chip 悄悄多捞或少捞记录。
   */
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [rangeKey, setRangeKey] = useState<RangeKey>("all");
  const [offset, setOffset] = useState(0);
  /** true = /admin/audit/filtered 还没上线，退到旧接口 + 本地过滤。 */
  const [retroMode, setRetroMode] = useState(false);
  /** CSV 导出是异步下载：按钮要有「导出中」，否则运营会连点五次导五个文件。 */
  const [exporting, setExporting] = useState(false);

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
  }, [actor, actionsKey, targetType, rangeKey, q]);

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
      : ([...qk.admin("audit", "filtered"), offset, actor, actionsKey, targetType, rangeKey, q] as const),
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
      if (q) params.set("q", q);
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
      if (!matchesQuery(log, q)) return false;
      if (needle) {
        const haystack = `${actorNameOf(log)} ${log.actorId ?? ""}`.toLowerCase();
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
  }, [retroMode, page.items, actor, selectedActions, targetType, timeWindow, q]);

  /**
   * 非降级模式下 q 的本页兜底（见 matchesQuery 的注释）：
   * 服务端已经按 q 筛过时这里是恒等变换，旧实现忽略 q 时至少本页能筛出来。
   */
  const queryFiltered = useMemo<AuditLog[] | null>(() => {
    if (!q) return null;
    return page.items.filter((log) => matchesQuery(log, q));
  }, [q, page.items]);

  /**
   * 「敏感操作」只在本页过滤：和 q / 其余筛选叠加，但不去改服务端分页。
   * 为什么不去改 total：敏感是本地口径，拿过滤后的条数当总数会让页码算飞；
   * 所以 chip 与底部一律写「本页命中」，翻页仍按后端的总数走。
   */
  const sensitiveFiltered = useMemo<AuditLog[] | null>(() => {
    if (!sensitiveOnly) return null;
    return (retroFiltered ?? queryFiltered ?? page.items).filter((log) =>
      auditActionSensitive(log.action, log.detail ?? ""),
    );
  }, [sensitiveOnly, retroFiltered, queryFiltered, page.items]);

  const logs = sensitiveFiltered ?? retroFiltered ?? queryFiltered ?? page.items;
  const total = retroFiltered ? retroFiltered.length : page.total;

  const pageIndex = Math.floor(offset / AUDIT_LIMIT) + 1;
  const totalPages = Math.max(1, Math.ceil(total / AUDIT_LIMIT));
  const canPrev = offset > 0;
  const canNext = offset + AUDIT_LIMIT < total;

  /** 聚合卡与 CSV 导出跟着时间范围走：三个数字必须和导出的文件是同一段时间。 */
  const summaryDays = RANGE_DAYS[rangeKey];

  const summaryQuery = useQuery({
    queryKey: qk.admin("audit", `summary:${summaryDays}:${SUMMARY_LIMIT}`),
    queryFn: () =>
      api.get<AuditSummaryPayload>(
        `/admin/audit/summary?days=${summaryDays}&limit=${SUMMARY_LIMIT}`,
      ),
    // 聚合接口还没上线时不要重试三次：三张空卡比一次红色报错更难解释。
    retry: false,
    placeholderData: keepPreviousData,
  });

  const summary = summaryQuery.data;
  /** 聚合卡标题用它：后端会把窗口夹到 1..365，回显的是真正生效的天数。 */
  const effectiveDays = summary?.days ?? summaryDays;

  /**
   * 操作人桶可能是 actorId 而不是昵称（后端按 user_id group by 最省事）。
   * 明细里同时有 actorId / actorName，顺手建一张反查表：聚合卡就能直接显示昵称。
   */
  const actorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const log of page.items) {
      const name = actorNameOf(log);
      if (log.actorId && name) map.set(log.actorId, name);
    }
    return map;
  }, [page.items]);

  const actorBuckets = useMemo(() => {
    const rows = normalizeBuckets(summary?.actors, [
      // 后端 AuditActorRank 回的是 {actorId, username, count}：username 是展示名，
      // actorUsername 是明细导出口径，两个都认，避免后端改字段名时整块聚合空掉。
      "username",
      "actorUsername",
      "actorName",
      "actor",
      "name",
      "label",
      "key",
      "actorId",
      "id",
    ]);
    return rows.map((row) => {
      const resolved =
        UUID_LIKE.test(row.key) && actorNameById.has(row.key)
          ? (actorNameById.get(row.key) as string)
          : row.label;
      return { ...row, label: resolved || "系统 / 匿名" };
    });
  }, [summary, actorNameById]);

  const actionBuckets = useMemo(
    () =>
      normalizeBuckets(summary?.actions, ["action", "key", "name", "label", "value"]).map((row) => ({
        ...row,
        label: row.key ? actionLabel(row.key) : "（未标动作）",
      })),
    [summary],
  );

  const targetBuckets = useMemo(
    () =>
      normalizeBuckets(summary?.targets, ["targetType", "target", "key", "name", "label"]).map(
        (row) => ({
          ...row,
          label: row.key ? targetTypeLabel(row.key) : "（未标对象）",
        }),
      ),
    [summary],
  );

  const summaryTotal =
    typeof summary?.total === "number" && Number.isFinite(summary.total)
      ? summary.total
      : actionBuckets.reduce((sum, row) => sum + row.count, 0);

  const handleExport = async () => {
    setExporting(true);
    try {
      // chip 开着就导敏感清单：与页面过滤同一口径，导出的行全带 sensitive=true。
      const { truncated } = await downloadAuditCsv(summaryDays, sensitiveOnly);
      toast.success(
        sensitiveOnly ? `已导出近 ${summaryDays} 天的敏感操作` : `已导出近 ${summaryDays} 天的审计流水`,
        {
          description: truncated
            ? "超过 20000 行，文件只包含最早的那一批；要更早的记录请缩小时间范围后分批导。"
            : undefined,
          duration: truncated ? 12_000 : 5_000,
        },
      );
    } catch (error) {
      toast.error((error as Error)?.message || "审计导出失败");
    } finally {
      setExporting(false);
    }
  };

  const filterActive =
    actorInput !== "" ||
    actor !== "" ||
    selectedActions.length > 0 ||
    targetType !== "" ||
    rangeKey !== "all" ||
    q !== "" ||
    sensitiveOnly;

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
    setQ("");
    setSensitiveOnly(false);
    setRangeKey("all");
    setOffset(0);
  };

  /** 「权限变更」是一个开关 chip：点亮时 q=permission.，再点一下恢复全部。 */
  const togglePermissionQuery = () => {
    setQ((prev) => (prev === PERMISSION_QUERY ? "" : PERMISSION_QUERY));
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / audit"
        title="审计日志"
        description="记录资讯、赛事、报名、用户角色与站点设置的管理操作，只读。"
        actions={
          <>
            <Meta>
              共 <span className="text-ink">{total}</span> 条
            </Meta>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExport()}
              disabled={exporting}
              title={`导出近 ${summaryDays} 天的审计流水（CSV，含 actorUsername 列）`}
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {exporting ? "导出中" : "导出 CSV"}
            </Button>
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

      <div className="grid gap-2.5 lg:grid-cols-3">
        <AggregatePanel
          title="按操作人"
          hint={`actor · 近 ${effectiveDays} 天`}
          icon={UserRound}
          column="操作人"
          rows={actorBuckets}
          tone="ember"
          loading={summaryQuery.isLoading}
          error={summaryQuery.isError}
          onRetry={() => void summaryQuery.refetch()}
          emptyHint="这段时间没有管理操作；操作人桶只在有人动过数据时出现。"
        />
        <AggregatePanel
          title="按操作"
          hint={`action · Top ${summary?.limit ?? SUMMARY_LIMIT}`}
          icon={Layers}
          column="操作"
          rows={actionBuckets}
          tone="flare"
          loading={summaryQuery.isLoading}
          error={summaryQuery.isError}
          onRetry={() => void summaryQuery.refetch()}
          emptyHint="这段时间没有管理操作，动作桶会是空的。"
        />
        <AggregatePanel
          title="按资源"
          hint={`target · Top ${summary?.limit ?? SUMMARY_LIMIT}`}
          icon={Crosshair}
          column="资源"
          rows={targetBuckets}
          tone="ink"
          loading={summaryQuery.isLoading}
          error={summaryQuery.isError}
          onRetry={() => void summaryQuery.refetch()}
          emptyHint="这段时间没有管理操作，资源桶会是空的。"
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <Meta>
          聚合窗口 近 <span className="text-ink">{effectiveDays}</span> 天 · 共{" "}
          <span className="text-ink">{summaryTotal}</span> 次操作
        </Meta>
        <Meta>
          聚合只看时间窗口（不受操作人 / 动作 / 对象筛选影响）· GET
          /api/admin/audit/summary?days={summaryDays}&amp;limit={SUMMARY_LIMIT} · 导出
          /api/admin/audit/export.csv?days={summaryDays}
          {sensitiveOnly ? "&amp;sensitive=1" : ""}
        </Meta>
        <Meta>
          CSV 列：时间 · actorUsername · 动作 · 对象类型 · 对象 ID · 详情 · sensitive ·
          与「按操作人」聚合同一份展示名 · 敏感清单与 sensitiveActions.ts 同源
        </Meta>
      </div>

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

          <ToolbarField label="快捷筛选" className="w-auto">
            <div className="flex flex-wrap gap-1" role="group" aria-label="快捷筛选">
              <button
                type="button"
                aria-pressed={q === PERMISSION_QUERY}
                title={`全文筛选 q=${PERMISSION_QUERY}，只留角色权限变更`}
                onClick={togglePermissionQuery}
                className={cn(
                  "h-9 border px-2.5 font-mono text-[12px] tracking-[0.04em] transition-colors",
                  q === PERMISSION_QUERY
                    ? "border-ember/50 bg-ember/10 text-ember"
                    : "border-line bg-void/40 text-muted hover:border-ember/30 hover:text-ink",
                )}
              >
                权限变更
              </button>
              {/* 敏感操作：本地过滤本页（sensitiveActions.ts 清单，不走后端 q） */}
              <button
                type="button"
                aria-pressed={sensitiveOnly}
                title="本地过滤本页：与导出 CSV 的 sensitive 列同清单——user.password/delete/suspend/resume、role.*/permission.*、backup.restore、settings.update、tournaments.delete、registration.bulk_action、含角色 detail 的 user.update"
                onClick={() => setSensitiveOnly((prev) => !prev)}
                className={cn(
                  "h-9 border px-2.5 font-mono text-[12px] tracking-[0.04em] transition-colors",
                  sensitiveOnly
                    ? "border-flare/50 bg-flare/10 text-flare"
                    : "border-line bg-void/40 text-muted hover:border-flare/30 hover:text-ink",
                )}
              >
                敏感操作
                {sensitiveOnly ? (
                  <span className="ml-1 tabular-nums">{sensitiveFiltered?.length ?? 0}</span>
                ) : null}
              </button>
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
            {sensitiveOnly ? " · 敏感操作本页过滤" : ""}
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
                  ? sensitiveOnly
                    ? "本页没有命中敏感清单的条目：关掉「敏感操作」或翻到有改角色 / 权限 / 备份 / 密码 / 停用恢复的那一页。"
                    : "换个操作人 / 动作，或把时间范围放宽到「全部」；「权限变更」只筛角色权限的改动。"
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
                    <span className="block truncate text-ink" title={actorNameOf(log) || "系统"}>
                      {actorNameOf(log) || "系统"}
                    </span>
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
              : `GET /api/admin/audit/filtered?limit=${AUDIT_LIMIT}${q ? `&q=${q}` : ""}`}
            {sensitiveOnly
              ? ` · 敏感操作本页命中 ${sensitiveFiltered?.length ?? 0} 条（本地过滤，不改服务端分页）`
              : ""}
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
