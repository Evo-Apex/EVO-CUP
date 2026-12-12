import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArchiveRestore,
  CheckCircle2,
  Database,
  Download,
  FileJson,
  Loader2,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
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
} from "../components/AdminKit";

/* -------------------------------------------------------------------------- */
/* 数据备份 / 恢复                                                              */
/*   · 下载：GET  /api/admin/backup?tournamentId=&from=&to=                       */
/*       → {data: {version, exportedAt, tables}}                                  */
/*   · 预演：POST /api/admin/restore {mode:"merge", dryRun:true, data}             */
/*       → 逐表 missing / existing 与样例 id                                      */
/*   · 恢复：同一个接口把 dryRun 置 false，merge 写入                              */
/*                                                                             */
/* 为什么恢复固定 merge：这个页面是给运营「换库 / 补数据」用的，不是迁移工具。              */
/* 后端也只实现了 merge（mode 传别的值直接 400）——覆盖模式会让一份旧备份把线上最新的             */
/* 报名 / 成绩静默改回去。传错了最多多一批「跳过」，不会把线上删空。                            */
/* -------------------------------------------------------------------------- */

/** 二次确认要输入的暗号：不用「确定」而是英文 RESTORE，避免长按回车直接过。 */
const RESTORE_PHRASE = "RESTORE";

/** 后端单次恢复的上限（service.MaxRestoreJSONBytes = 20 MB）。 */
const MAX_RESTORE_BYTES = 20 << 20;

/** 样例 id 每张表最多展示几个：与后端 RestoreDiff 的 5 条上限一致。 */
const SAMPLE_ID_LIMIT = 5;

/** 九张表的展示名：与后端 backupTableKeys 一一对应，顺序也按「账号 → 赛事 → 内容」。 */
const TABLE_LABELS: Record<string, string> = {
  users: "用户",
  teams: "战队",
  teamMembers: "战队成员",
  tournaments: "赛事",
  registrations: "报名",
  matches: "对局",
  matchResults: "单局成绩",
  news: "资讯",
  feedback: "反馈",
};

function tableLabel(key: string): string {
  return TABLE_LABELS[key] ?? key;
}

/* -------------------------------------------------------------------------- */
/* 能力闸门                                                                    */
/*   · backup.read    —— 下载备份（文件里含用户邮箱与密码哈希）                     */
/*   · backup.restore —— 执行恢复（只有拿到这个键才能写库）                          */
/*   前端只负责禁用与提示，真正的拒绝仍在服务端（403）；                          */
/*   先挡住是为了别让人填完 RESTORE、点了按钮才收到一句「没有该操作权限」。            */
/* -------------------------------------------------------------------------- */

const BACKUP_READ_PERMISSION = "backup.read";
const RESTORE_PERMISSION = "backup.restore";

interface MyPermissionsPayload {
  permissions?: unknown;
}

interface PermissionCatalogPayload {
  matrix?: Record<string, Record<string, boolean>>;
}

/**
 * 当前账号的备份能力：GET /api/me/permissions 为准，读不到才退到矩阵。
 *
 * 为什么以「我的权限」为准：它回的是这个账号实际拥有的键（数据库里的角色覆盖也算进去了）；
 * 矩阵只是「我这个角色的默认列」，拿它当日常口径会在「同一角色、只给个别人开恢复」时判错。
 * 矩阵只在 /me/permissions 没挂载 / 被网关拦掉时兜底，避免整页永远只读。
 */
function useBackupPermissions(): {
  loading: boolean;
  failed: boolean;
  has: (key: string) => boolean;
} {
  const user = useAuthStore((s) => s.user);
  const role = String(user?.role ?? "").trim().toLowerCase();

  const meQuery = useQuery({
    queryKey: qk.admin("me-permissions"),
    queryFn: async () => {
      const payload = await api.get<MyPermissionsPayload>("/me/permissions");
      return Array.isArray(payload?.permissions)
        ? payload.permissions.filter((key): key is string => typeof key === "string")
        : [];
    },
    retry: false,
    staleTime: 60_000,
  });

  const catalogQuery = useQuery({
    // 与「权限」页的矩阵分开缓存：这一把只在「我的权限」读不到时兜底
    queryKey: qk.admin("permissions", "gate"),
    queryFn: () => api.get<PermissionCatalogPayload>("/admin/permissions"),
    enabled: meQuery.isError,
    retry: false,
    staleTime: 60_000,
  });

  const me = meQuery.data ?? null;
  const column = catalogQuery.data?.matrix?.[role] ?? {};

  return {
    loading: meQuery.isLoading || (meQuery.isError && catalogQuery.isLoading),
    failed: meQuery.isError && catalogQuery.isError,
    // 拿不到结论时一律 false：宁可先禁用，也不要让没权限的人白填一遍 RESTORE。
    has: (key: string) => (me !== null ? me.includes(key) : column[key] === true),
  };
}

/** 备份覆盖范围：给运营一眼看清「这份文件里大概有什么」。 */
const BACKUP_SCOPE: { label: string; hint: string }[] = [
  { label: "账号", hint: "users · 角色、昵称 / EA ID、密码哈希" },
  { label: "战队", hint: "teams / teamMembers · 成员关系与队长" },
  { label: "赛事", hint: "tournaments / registrations" },
  { label: "对局", hint: "matches / matchResults · 单局成绩" },
  { label: "内容", hint: "news · 资讯正文与封面" },
  { label: "运营", hint: "feedback · 反馈与状态" },
];

/** 备份文件里的一行：表名 + 条数，只用于预览，不上屏真实内容。 */
interface BackupTableRow {
  table: string;
  rows: number;
}

interface BackupFile {
  name: string;
  size: number;
  /** 交给 POST /admin/restore 的 data：整份备份（含 version 与 tables）。 */
  payload: unknown;
  /** 预览用：表名 → 条数（从 payload 里抽出来）。 */
  tables: BackupTableRow[];
  totalRows: number;
}

interface RestoreTableStat {
  table: string;
  inserted: number;
  skipped: number;
}

interface RestoreResult {
  inserted: number;
  skipped: number;
  tables: RestoreTableStat[];
  /** 服务端回逐表计数时为 true；只回两个总数时 false。 */
  detailed: boolean;
  /** 服务端提示（恢复完成后会说明用户可直接用原密码登录）。 */
  note: string;
}

/**
 * 导出筛选。
 *
 * 为什么要按赛事与时间收窄：整站备份有 20 MB 上限，大站导一次就超；
 * 补数据 / 单场对账只需要一场赛事的报名与成绩。
 * 恢复永远按文件整份合并 —— 筛选只影响「导出什么」，不影响恢复方式。
 */
interface BackupFilters {
  tournamentId: string;
  /** datetime-local 的值（本地时区），提交前转 ISO。 */
  from: string;
  to: string;
}

/** dry-run 预览里的一行：这张表会新增多少、跳过多少、样例 id 是哪些。 */
interface DryRunTable {
  table: string;
  /** 线上没有、会新增的条数（后端 RestoreDiff.missing）。 */
  missing: number;
  /** 线上已有同 ID、会跳过的条数（后端 RestoreDiff.existing）。 */
  existing: number;
  /** 新增样例 id（后端最多回 5 条）。 */
  missingIds: string[];
  /** 已存在样例 id（后端最多回 5 条）。 */
  existingIds: string[];
}

interface DryRunPreview {
  tables: DryRunTable[];
  missing: number;
  existing: number;
  /** 逐表回数时为 true；只回两个总数时 false（退回本地条数预览）。 */
  detailed: boolean;
}

/** 筛选条件里的空值不拼进 query：后端按「没传」= 不筛，传空串可能被当成非法值。 */
function backupQuery(filters: BackupFilters): string {
  const params = new URLSearchParams();
  if (filters.tournamentId) params.set("tournamentId", filters.tournamentId);
  const from = toIsoOrEmpty(filters.from);
  const to = toIsoOrEmpty(filters.to);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** datetime-local → ISO；非法值当没填，别让后端收到 "Invalid Date"。 */
function toIsoOrEmpty(local: string): string {
  const value = local.trim();
  if (!value) return "";
  const ts = new Date(value);
  return Number.isNaN(ts.getTime()) ? "" : ts.toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 只保留「表名 → 数组」的那一层，别的字段（version / exportedAt）不进预览。 */
function tableMapOf(value: unknown): Record<string, unknown[]> | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value).filter((entry): entry is [string, unknown[]] =>
    Array.isArray(entry[1]),
  );
  if (entries.length === 0) return null;
  return Object.fromEntries(entries) as Record<string, unknown[]>;
}

/**
 * 从上传的 JSON 里同时拿到「要发给后端的整份对象」与「预览用的表」。
 *
 * 后端 RestoreBackup 解析的是 {version, tables}，所以 data 必须是整份备份；
 * 只发剥出来的 {users:[...]} 会被后端以「备份数据里没有 tables」直接 400。
 * 三种文件形态都认：
 *   1) 直接下载回来的 {data: {version, tables}}（接口信封，用户可能存了整页）
 *   2) 本页保存下来的 {version, exportedAt, tables}
 *   3) 手写的 {users: [...], teams: [...]}
 */
function extractBackup(parsed: unknown): { payload: unknown; tables: Record<string, unknown[]> } | null {
  if (isRecord(parsed) && isRecord(parsed.data)) {
    const inner = tableMapOf(parsed.data);
    const nested =
      isRecord(parsed.data) && isRecord(parsed.data.tables)
        ? tableMapOf(parsed.data.tables)
        : null;
    if (nested) return { payload: parsed.data, tables: nested };
    if (inner) return { payload: parsed.data, tables: inner };
  }
  if (isRecord(parsed) && isRecord(parsed.tables)) {
    const inner = tableMapOf(parsed.tables);
    if (inner) return { payload: parsed, tables: inner };
  }
  const flat = tableMapOf(parsed);
  if (flat) return { payload: parsed, tables: flat };
  if (Array.isArray(parsed)) return { payload: parsed, tables: { "（顶层数组）": parsed } };
  return null;
}

function toCountMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "number" && Number.isFinite(raw)) out[key] = raw;
  }
  return out;
}

/**
 * 恢复回包：{inserted:{表:条数}, skipped:{表:条数}, note}。
 * 同时兼容「只回 inserted / skipped 两个数字」的老形态 —— 后端改口径时结果页不该直接崩。
 */
function normalizeRestoreResult(raw: unknown): RestoreResult {
  const record = isRecord(raw) ? raw : {};
  const note = typeof record.note === "string" ? record.note : "";
  const insertedMap = toCountMap(record.inserted);
  const skippedMap = toCountMap(record.skipped);
  const keys = new Set([...Object.keys(insertedMap), ...Object.keys(skippedMap)]);

  if (keys.size === 0) {
    const inserted = typeof record.inserted === "number" ? record.inserted : 0;
    const skipped = typeof record.skipped === "number" ? record.skipped : 0;
    return { inserted, skipped, tables: [], detailed: false, note };
  }

  const tables: RestoreTableStat[] = [...keys]
    .map((table) => ({
      table,
      inserted: insertedMap[table] ?? 0,
      skipped: skippedMap[table] ?? 0,
    }))
    // 九张表后端全给（没数据的表是 0）：预览里只列真正动过的表，零行只会把表拉长。
    .filter((row) => row.inserted + row.skipped > 0)
    .sort((a, b) => b.inserted + b.skipped - (a.inserted + a.skipped));

  return {
    inserted: tables.reduce((sum, row) => sum + row.inserted, 0),
    skipped: tables.reduce((sum, row) => sum + row.skipped, 0),
    tables,
    detailed: tables.length > 0,
    note,
  };
}

/* -------------------------------------------------------------------------- */
/* dry-run 预览                                                                */
/* -------------------------------------------------------------------------- */

/** 读第一个有限数字；后端把 missing 写成 inserted / add 时也能认。 */
function firstCount(record: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw))) {
      return Number(raw);
    }
  }
  return 0;
}

/** 样例 id 数组：只留非空字符串，并截到 SAMPLE_ID_LIMIT。 */
function sampleIdsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) continue;
    ids.push(item.trim());
    if (ids.length >= SAMPLE_ID_LIMIT) break;
  }
  return ids;
}

/**
 * dry-run 回包 → 预览表。
 *
 * 后端回的是 {differences:[{table, missing, existing, missingIds, existingIds}]}
 * （service.RestorePreview / RestoreDiff），这里以它为准；同时兼容
 * tables 命名与 {missing:{表:条数}, existing:{表:条数}} 两张 map 的旧形态，
 * 避免联调期改字段名时整块预览变空。一张表都没有时 detailed=false，
 * 页面退回本地条数预览。
 */
function normalizeDryRun(raw: unknown): DryRunPreview {
  const record = isRecord(raw) ? raw : {};
  const list = Array.isArray(record.differences)
    ? record.differences
    : Array.isArray(record.tables)
      ? record.tables
      : [];

  const rows: DryRunTable[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const table = String(entry.table ?? entry.key ?? entry.name ?? "").trim();
    if (!table) continue;
    rows.push({
      table,
      missing: firstCount(entry, ["missing", "inserted", "add", "created"]),
      existing: firstCount(entry, ["existing", "skipped", "skip", "kept"]),
      missingIds: sampleIdsOf(entry.missingIds ?? entry.ids),
      existingIds: sampleIdsOf(entry.existingIds),
    });
  }

  // 只回两张 map 的形态：表名 → 条数，样例 id 缺失（列表仍可看差异）
  if (rows.length === 0) {
    const missingMap = toCountMap(record.missing ?? record.inserted);
    const existingMap = toCountMap(record.existing ?? record.skipped);
    const names = new Set([...Object.keys(missingMap), ...Object.keys(existingMap)]);
    for (const table of names) {
      rows.push({
        table,
        missing: missingMap[table] ?? 0,
        existing: existingMap[table] ?? 0,
        missingIds: [],
        existingIds: [],
      });
    }
  }

  const tables = rows
    // 没有变化的表不列：九张表全列出来会把真正要看的那几行淹掉
    .filter((row) => row.missing + row.existing > 0)
    .sort((a, b) => b.missing + b.existing - (a.missing + a.existing));

  return {
    tables,
    missing: tables.reduce((sum, row) => sum + row.missing, 0),
    existing: tables.reduce((sum, row) => sum + row.existing, 0),
    detailed: tables.length > 0,
  };
}

/**
 * 样例 id 小标签。
 *
 * 完整 uuid 铺满一列会把表格读花，只显示前 8 位、title 挂完整值：
 * 需要和工单对号时悬停 / 复制即可，平时看「是哪个前缀」就够了。
 */
function SampleIds({ ids, tone }: { ids: string[]; tone: "success" | "ember" }) {
  if (ids.length === 0) {
    return <span className="font-mono text-[11px] text-muted/60">——</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {ids.map((id) => (
        <code
          key={id}
          title={id}
          className={cn(
            "border bg-panel px-1 py-0.5 font-mono text-[10px]",
            tone === "success" ? "border-success/30 text-success" : "border-ember/30 text-ember",
          )}
        >
          {id.slice(0, 8)}
        </code>
      ))}
    </span>
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 带 Bearer 拉文件再触发浏览器下载。
 *
 * 为什么不用 <a href="/api/admin/backup"> 或 window.open：
 * 登录态是 localStorage 里的 Bearer token，浏览器自己发起的导航不会带 Authorization 头，
 * 只会稳定拿到 401。所以统一走 fetch → 解析 → blob → objectURL → a.download。
 *
 * 为什么下载前要拆一层 {data: ...}：
 * 接口回的是统一信封 {data: {version, exportedAt, tables}}，直接存下来会得到一个
 * 「外面多包了一层 data」的文件；这样的文件再贴回前端也能认（extractBackup 兼容），
 * 但它不是干净的备份格式，拿去给脚本或人工核对都会多一层。所以保存前拆掉信封。
 *
 * filters 只收窄「导出什么」：恢复永远按文件整份合并，筛选不影响恢复方式。
 */
async function downloadBackup(filters: BackupFilters): Promise<void> {
  const token = useAuthStore.getState().token;
  const headers = new Headers({ Accept: "application/json, */*" });
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`/api/admin/backup${backupQuery(filters)}`, { headers });
  if (!response.ok) {
    const raw = await response.text();
    let message = `下载失败（HTTP ${response.status}）`;
    try {
      const payload = JSON.parse(raw) as { error?: { message?: string } };
      if (payload?.error?.message) message = payload.error.message;
    } catch {
      /* 非 JSON（网关错误页）就沿用上面的默认文案 */
    }
    throw new Error(message);
  }

  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("备份接口返回了非 JSON 响应：请检查 /api 反向代理是否指到后端");
  }

  const payload = isRecord(parsed) && "data" in parsed ? parsed.data : parsed;

  // 文件名优先用后端 Content-Disposition 里的那个（同一份格式，便于和工单对号）。
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const matched = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
  const stamp = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const filename =
    matched?.[1]?.trim() ||
    `apexnexus-backup-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(
      stamp.getDate(),
    )}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.json`;

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // 延后释放：同步 revoke 在部分浏览器上会把刚开始的下载一起掐掉。
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function Backup() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<BackupFile | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState<RestoreResult | null>(null);
  /** 恢复完成时间只取一次：渲染时现算会让这行字每次重渲染都在变。 */
  const [finishedAt, setFinishedAt] = useState<string | null>(null);

  /*
   * 导出筛选：只影响 GET /admin/backup 的范围。
   * 恢复永远按文件整份合并 —— 页面不会「只恢复筛出来的那部分」，
   * 那需要后端支持按范围覆盖 / 删除，风险远高于收益。
   */
  const [filters, setFilters] = useState<BackupFilters>({ tournamentId: "", from: "", to: "" });
  const filterActive = Boolean(filters.tournamentId || filters.from || filters.to);

  /** 能力闸门：下载要 backup.read，恢复要 backup.restore；拿不到结论先按无权限处理。 */
  const permissions = useBackupPermissions();
  const canRestore = permissions.has(RESTORE_PERMISSION);
  const canDownload = permissions.has(BACKUP_READ_PERMISSION);

  // 赛事下拉：独立缓存键（别复用赛事页的 qk.admin("tournaments")），
  // 这里只需要 id / title，共用键会把赛事页的整份列表挤成半份。
  const tournamentsQuery = useQuery({
    queryKey: qk.admin("tournaments", "backup-options"),
    queryFn: async () => {
      const payload = await api.get<
        { items?: { id: string; title: string }[] } | { id: string; title: string }[]
      >("/admin/tournaments");
      return Array.isArray(payload) ? payload : (payload?.items ?? []);
    },
    // 下拉只是筛选项：赛事列表拉不到不该挡住「下载 / 恢复」主流程
    retry: false,
  });
  const tournaments = tournamentsQuery.data ?? [];

  /** dry-run 结果：上传后先算一遍「会新增什么」，再让运营决定要不要写。 */
  const [preview, setPreview] = useState<DryRunPreview | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  /*
   * 预演请求的凭证：连选两个文件时，先发的请求可能后到 ——
   * 用递增 token 只接收「最后一次选择」的结果，避免把 A 文件的预演
   * 显示在 B 文件下面，进而让人按错误的 missing / existing 点恢复。
   */
  const dryRunTokenRef = useRef(0);

  /*
   * 预演与恢复走同一个接口，只有 dryRun 不同：
   * 预演不写库，所以上传后立刻自动跑；恢复需要手输 RESTORE 才执行。
   */
  const dryRunMutation = useMutation({
    mutationFn: (vars: { token: number; payload: unknown }) =>
      api.post<unknown>("/admin/restore", {
        mode: "merge",
        dryRun: true,
        data: vars.payload,
      }),
    onSuccess: (raw, vars) => {
      if (vars.token !== dryRunTokenRef.current) return;
      setDryRunError(null);
      setPreview(normalizeDryRun(raw));
    },
    onError: (error, vars) => {
      if (vars.token !== dryRunTokenRef.current) return;
      // 预演只是「先算一遍」：接口没挂载（404 / 501）不该挡住恢复本身，
      // 退回本地条数预览，是否继续由运营自己决定。
      setPreview(null);
      setDryRunError((error as Error)?.message || "预演失败");
    },
  });

  const restoreMutation = useMutation({
    mutationFn: (payload: unknown) =>
      api.post<unknown>("/admin/restore", { mode: "merge", dryRun: false, data: payload }),
    onSuccess: (raw) => {
      const normalized = normalizeRestoreResult(raw);
      setResult(normalized);
      setConfirmText("");
      setFinishedAt(new Date().toISOString());
      toast.success(`恢复完成：新增 ${normalized.inserted}，跳过 ${normalized.skipped}`, {
        description: normalized.note || undefined,
        duration: normalized.note ? 12_000 : 5_000,
      });
    },
    onError: (error) => {
      toast.error((error as Error)?.message || "恢复失败");
    },
  });

  const confirmed = confirmText.trim() === RESTORE_PHRASE;
  const pending = restoreMutation.isPending;
  const dryRunning = dryRunMutation.isPending;
  const tooLarge = (file?.size ?? 0) > MAX_RESTORE_BYTES;

  const totalPreviewRows = useMemo(
    () => (file?.tables ?? []).reduce((sum, row) => sum + row.rows, 0),
    [file],
  );

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadBackup(filters);
      toast.success(
        filterActive ? "已按筛选范围导出备份 JSON" : "备份 JSON 已开始下载",
      );
    } catch (error) {
      toast.error((error as Error)?.message || "备份下载失败");
    } finally {
      setDownloading(false);
    }
  };

  const handlePickFile = async (picked: File | null | undefined) => {
    // 先作废上一次预演：新文件还没解析完时，旧文件的预演结果不该继续覆盖预览
    dryRunTokenRef.current += 1;
    setParseError(null);
    setResult(null);
    setFinishedAt(null);
    setConfirmText("");
    setPreview(null);
    setDryRunError(null);
    if (!picked) return;
    try {
      const text = await picked.text();
      const parsed: unknown = JSON.parse(text);
      const extracted = extractBackup(parsed);
      if (!extracted) {
        // 有 JSON 却没有一张表：多半是传错了文件（前端包 / 别的配置文件）。
        // 直接挡在本地，别让后端收到一个「全是跳过」的请求。
        throw new Error("这个 JSON 里没有 tables 或表名 → 数组结构，不是本页导出的备份");
      }
      const tables = Object.entries(extracted.tables)
        .map(([table, rows]) => ({ table, rows: rows.length }))
        .sort((a, b) => b.rows - a.rows);
      const totalRows = tables.reduce((sum, row) => sum + row.rows, 0);
      setFile({
        name: picked.name,
        size: picked.size,
        payload: extracted.payload,
        tables,
        totalRows,
      });
      if (picked.size > MAX_RESTORE_BYTES) {
        toast.error(`文件 ${formatBytes(picked.size)} 超过单次恢复上限 ${formatBytes(MAX_RESTORE_BYTES)}`);
        return;
      }
      // 没有 backup.restore 时预演也过不了闸门（同一个接口）：
      // 直接给一句人话，别让一次注定 403 的请求把红字挂在文件下面。
      // 能力清单还在读时照常试一次：真有权限的人不该被「还没读到」挡住预演。
      if (!permissions.loading && !canRestore) {
        setDryRunError("没有 backup.restore 权限，无法预演；只能按文件里的条数核对");
        return;
      }
      // 上传后立刻预演：运营先看到「会新增 / 会跳过哪些」，再决定要不要输 RESTORE
      dryRunMutation.mutate({ token: dryRunTokenRef.current, payload: extracted.payload });
    } catch (error) {
      setFile(null);
      setParseError(
        error instanceof SyntaxError
          ? "文件不是合法 JSON：请选「下载备份 JSON」得到的那个文件。"
          : (error as Error)?.message || "读取文件失败",
      );
    }
  };

  const resetUpload = () => {
    // 作废在飞的预演：移除文件后回来的结果不该再往空白面板里写
    dryRunTokenRef.current += 1;
    setFile(null);
    setParseError(null);
    setConfirmText("");
    setResult(null);
    setFinishedAt(null);
    setPreview(null);
    setDryRunError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / backup"
        title="数据备份"
        description="全站备份（含用户与密码哈希，恢复后可直接登录）；仅 backup.restore 权限可恢复。导出可按赛事与时间收窄，恢复固定 merge：已存在跳过、不覆盖、不删除，执行前必须输入 RESTORE。"
        actions={
          <>
            {/* 权限结论放在抬头：运营一眼就能看出「这个账号点不点得动恢复」 */}
            <Badge
              tone={permissions.loading ? "muted" : canRestore ? "success" : "warning"}
              title={
                permissions.loading
                  ? "正在读取当前账号的能力清单"
                  : canRestore
                    ? "当前账号有 backup.restore，可以执行恢复"
                    : "仅 backup.restore 权限可恢复：当前账号没有该权限"
              }
            >
              {permissions.loading ? "权限读取中" : canRestore ? "可执行恢复" : "仅 backup.restore 可恢复"}
            </Badge>
            <Meta>
              恢复模式固定 <span className="text-ink">merge</span> · 预演 dryRun
            </Meta>
          </>
        }
        meta={
          <>
            <Meta>GET /api/admin/backup?tournamentId=&amp;from=&amp;to=</Meta>
            <Meta>POST /api/admin/restore · dryRun true → false</Meta>
          </>
        }
      />

      <div className="grid gap-2.5 lg:grid-cols-2">
        <Panel>
          <PanelHead title="备份说明" hint="导出范围 / 含密码哈希" icon={Database} />

          {/* 筛选只收窄导出：恢复永远按文件整份合并，页面不会「只恢复筛出来的那部分」 */}
          <Toolbar>
            <ToolbarField label="赛事" htmlFor="backup-tournament" className="min-w-[12rem] flex-1">
              <Select
                id="backup-tournament"
                value={filters.tournamentId}
                onChange={(event) => {
                  const next = event.target.value;
                  // 后端以赛事优先、时间窗直接忽略：选了赛事就把时间清掉，
                  // 否则页面会同时显示两个筛选条件，看起来像「再按时间裁了一次」。
                  setFilters({ tournamentId: next, from: "", to: "" });
                }}
                className="h-9 text-[13px]"
              >
                <option value="">全部赛事</option>
                {tournaments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </Select>
            </ToolbarField>

            <ToolbarField label="起始时间" htmlFor="backup-from" className="w-[11.5rem]">
              <Input
                id="backup-from"
                type="datetime-local"
                value={filters.from}
                onChange={(event) => setFilters((prev) => ({ ...prev, from: event.target.value }))}
                disabled={Boolean(filters.tournamentId)}
                title={filters.tournamentId ? "已按赛事导出：时间窗不生效" : undefined}
                className="h-9 text-[12px] tabular-nums disabled:opacity-40"
              />
            </ToolbarField>

            <ToolbarField label="结束时间" htmlFor="backup-to" className="w-[11.5rem]">
              <Input
                id="backup-to"
                type="datetime-local"
                value={filters.to}
                onChange={(event) => setFilters((prev) => ({ ...prev, to: event.target.value }))}
                disabled={Boolean(filters.tournamentId)}
                title={filters.tournamentId ? "已按赛事导出：时间窗不生效" : undefined}
                className="h-9 text-[12px] tabular-nums disabled:opacity-40"
              />
            </ToolbarField>

            {filterActive ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setFilters({ tournamentId: "", from: "", to: "" })}
              >
                清除筛选
              </Button>
            ) : null}

            <Meta className="ml-auto">
              {tournamentsQuery.isError
                ? "赛事列表未就绪 · 可按时间筛"
                : `${tournaments.length} 场赛事可选`}
            </Meta>
          </Toolbar>

          <div className="space-y-3 px-4 py-3">
            <p className="text-[13px] leading-relaxed text-muted">
              备份是一个 JSON 文件：整库导出时 <span className="font-mono text-ink">tables</span>{" "}
              里按表名分数组、共九张表；按赛事 / 时间收窄时只含相关的几张表。
              全站备份里的用户带密码哈希，恢复后可以直接用原密码登录。
              恢复按 <span className="font-mono text-ink">id</span> 判重 —— 已存在的记录跳过，
              不覆盖、不删除；未知表名会被后端直接拒绝。导出需要{" "}
              <span className="font-mono text-ink">backup.read</span>，恢复仅{" "}
              <span className="font-mono text-ink">backup.restore</span> 权限可执行。
            </p>

            {filterActive ? (
              <p className="flex items-start gap-2 border border-flare/40 bg-flare/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-flare">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  已收窄导出范围：文件只包含筛选命中的赛事 / 时间窗内的记录，
                  不能当全站快照留档；要留全量请清掉筛选再导一次。
                  {filters.tournamentId ? "选了赛事时，起止时间不生效（后端按赛事优先）。" : ""}
                </span>
              </p>
            ) : null}
            <ul className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {BACKUP_SCOPE.map((item) => (
                <li key={item.label} className="border-l border-line pl-2.5">
                  <div className="font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
                    {item.label}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] leading-relaxed text-muted">
                    {item.hint}
                  </div>
                </li>
              ))}
            </ul>
            <p className="flex items-start gap-2 border border-line bg-void/40 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ion" />
              <span>
                全站备份包含用户与<span className="text-ink">密码哈希</span>：恢复后用户可直接用原密码登录，
                这份 JSON 等同于一份登录凭据，请只放在内部可信位置、按敏感文件保管。
                它不含登录令牌与上传文件本体。
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleDownload()}
                disabled={downloading || permissions.loading || !canDownload}
                title={
                  permissions.loading
                    ? "正在读取当前账号的能力清单"
                    : canDownload
                      ? undefined
                      : "需要 backup.read 权限才能下载备份"
                }
              >
                {downloading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {downloading ? "打包中" : "下载备份 JSON"}
              </Button>
              <Meta>
                GET /api/admin/backup?tournamentId=&amp;from=&amp;to=
                {filterActive ? " · 已收窄" : " · 全量"} · 下载需{" "}
                <span className="text-ink">backup.read</span>
              </Meta>
            </div>
          </div>
        </Panel>

        <Panel>
          <PanelHead title="恢复数据" hint="上传 → 预演 → 确认" icon={ArchiveRestore} />
          <div className="space-y-3 px-4 py-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              aria-label="选择备份 JSON 文件"
              onChange={(event) => {
                void handlePickFile(event.target.files?.[0]);
                // 清空 value：同一个文件再选一次也要能触发 onChange
                event.target.value = "";
              }}
            />

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={pending}
              >
                <Upload className="h-3.5 w-3.5" />
                选择备份文件
              </Button>
              {file ? (
                <Button variant="ghost" size="sm" onClick={resetUpload} disabled={pending}>
                  移除
                </Button>
              ) : null}
              {/* 预演失败（接口后上线 / 网络抖动）时手重跑一次，不用重新选文件 */}
              {file && !tooLarge ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={dryRunning || pending}
                  onClick={() => {
                    dryRunTokenRef.current += 1;
                    dryRunMutation.mutate({
                      token: dryRunTokenRef.current,
                      payload: file.payload,
                    });
                  }}
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", dryRunning && "animate-spin")} />
                  重新预演
                </Button>
              ) : null}
              <Meta>
                {file
                  ? `${file.name} · ${formatBytes(file.size)} · ${file.tables.length} 张表`
                  : "还没选文件"}
              </Meta>
            </div>

            {parseError ? (
              <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="break-words">{parseError}</span>
              </p>
            ) : null}

            {file ? (
              <>
                <TableWrap minWidth="min-w-[320px]">
                  <THead>
                    <TH>表</TH>
                    <TH className="w-24 text-right">预览条数</TH>
                  </THead>
                  <tbody>
                    {file.tables.map((row) => (
                      <TR key={row.table}>
                        <TD className="max-w-[16rem]">
                          <span className="block truncate text-[13px] text-ink" title={row.table}>
                            {tableLabel(row.table)}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-muted">
                            {row.table}
                          </span>
                        </TD>
                        <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ink">
                          {row.rows.toLocaleString("en-US")}
                        </TD>
                      </TR>
                    ))}
                  </tbody>
                </TableWrap>

                {/* dry-run：上传后先算一遍「会新增什么」，不写库 */}
                {dryRunning ? (
                  <div className="border border-line bg-void/40 px-3 py-2.5">
                    <div className="flex items-center gap-2 text-[12px] text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-ember" />
                      正在预演（dryRun）：只统计会新增 / 会跳过的记录，不写库…
                    </div>
                    <SkeletonRows rows={2} className="mt-2 p-0" />
                  </div>
                ) : null}

                {dryRunError ? (
                  <p className="flex items-start gap-2 border border-flare/40 bg-flare/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-flare">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      预演未完成：{dryRunError}。下面只能看到文件里的条数，
                      执行恢复前请自行核对；后端仍会按 merge 规则逐条跳过重复。
                    </span>
                  </p>
                ) : null}

                {preview ? (
                  <div className="border border-line bg-void/30">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-3 py-2">
                      <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-ember">
                        dry-run 预演
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-muted">
                        新增 <span className="text-success">{preview.missing}</span> · 跳过{" "}
                        <span className="text-ember">{preview.existing}</span>
                      </span>
                    </div>

                    {preview.detailed ? (
                      <TableWrap minWidth="min-w-[760px]">
                        <THead>
                          <TH>表</TH>
                          <TH className="w-20 text-right">新增</TH>
                          <TH className="w-20 text-right">已存在</TH>
                          <TH className="w-[26%]">新增样例 id</TH>
                          <TH className="w-[26%]">已存在样例 id</TH>
                        </THead>
                        <tbody>
                          {preview.tables.map((row) => (
                            <TR key={row.table}>
                              <TD className="max-w-[14rem]">
                                <span
                                  className="block truncate text-[13px] text-ink"
                                  title={row.table}
                                >
                                  {tableLabel(row.table)}
                                </span>
                                <span className="block truncate font-mono text-[11px] text-muted">
                                  {row.table}
                                </span>
                              </TD>
                              <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-success">
                                {row.missing.toLocaleString("en-US")}
                              </TD>
                              <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ember">
                                {row.existing.toLocaleString("en-US")}
                              </TD>
                              <TD>
                                <SampleIds ids={row.missingIds} tone="success" />
                              </TD>
                              <TD>
                                <SampleIds ids={row.existingIds} tone="ember" />
                              </TD>
                            </TR>
                          ))}
                        </tbody>
                      </TableWrap>
                    ) : (
                      <p className="px-3 py-2.5 text-[12px] leading-relaxed text-muted">
                        预演没有逐表回数（多半是线上都已存在、会全部跳过）：
                        以表里「预览条数」为准即可；执行恢复后下面的结果区会给出逐表新增 / 跳过。
                      </p>
                    )}
                  </div>
                ) : null}

                <div className="border-t border-line pt-3">
                  <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      文件共 <span className="font-mono tabular-nums">{totalPreviewRows}</span> 条记录
                      {preview
                        ? `；预演会新增 ${preview.missing} 条、跳过 ${preview.existing} 条。`
                        : "。"}
                      合并进线上库时同 ID 跳过，冲突以线上为准，这一步不可撤销；每张表补了几条、
                      跳过几条会在下面给出（inserted / skipped）。确认请在下面输入{" "}
                      <span className="font-mono">{RESTORE_PHRASE}</span>。
                    </span>
                  </p>

                  {!permissions.loading && !canRestore ? (
                    <p className="mt-2 flex items-start gap-2 border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
                      <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        仅 <span className="font-mono text-ink">backup.restore</span> 权限可恢复：
                        当前账号没有该权限，恢复按钮保持禁用；下载备份不受影响。
                        {permissions.failed ? " 能力清单也读不到，请刷新后重试。" : ""}
                      </span>
                    </p>
                  ) : null}

                  {tooLarge ? (
                    <p className="mt-2 flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
                      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        文件 {formatBytes(file.size)} 超过单次恢复上限 {formatBytes(MAX_RESTORE_BYTES)}，
                        后端会直接 413；请拆分后再恢复。
                      </span>
                    </p>
                  ) : null}

                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <label className="min-w-[12rem] flex-1">
                      <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                        确认输入
                      </span>
                      <Input
                        value={confirmText}
                        onChange={(event) => setConfirmText(event.target.value)}
                        placeholder={RESTORE_PHRASE}
                        aria-label="输入 RESTORE 确认恢复"
                        disabled={pending}
                        className="h-9 font-mono text-[13px] uppercase tracking-[0.12em]"
                      />
                    </label>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={
                        !confirmed ||
                        pending ||
                        dryRunning ||
                        tooLarge ||
                        permissions.loading ||
                        !canRestore
                      }
                      title={
                        permissions.loading
                          ? "正在读取当前账号的能力清单"
                          : canRestore
                            ? undefined
                            : "仅 backup.restore 权限可恢复"
                      }
                      onClick={() => {
                        if (!file || !confirmed) return;
                        setResult(null);
                        restoreMutation.mutate(file.payload);
                      }}
                    >
                      {pending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArchiveRestore className="h-3.5 w-3.5" />
                      )}
                      {pending ? "恢复中" : "执行恢复（merge）"}
                    </Button>
                  </div>
                  <Meta className="mt-1.5 block">
                    输入 <span className="text-ink">{RESTORE_PHRASE}</span> 后才能点按钮 · mode=merge 固定 · 仅{" "}
                    <span className="text-ink">backup.restore</span> 权限可恢复
                  </Meta>
                </div>
              </>
            ) : (
              <EmptyBlock
                icon={FileJson}
                title="还没有待恢复的文件"
                hint="选一个后台导出的备份 JSON：先看表与条数，再输入 RESTORE 确认。"
              />
            )}
          </div>
        </Panel>
      </div>

      {pending ? (
        <Panel className="px-4 py-3">
          <div className="flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-ember" />
            <span className="text-[13px] text-ink">
              正在整份事务里合并数据，请不要关页面（失败会整体回滚）…
            </span>
          </div>
          <SkeletonRows rows={2} className="mt-2" />
        </Panel>
      ) : null}

      {restoreMutation.isError ? (
        <ErrorBlock
          title="恢复失败"
          message={(restoreMutation.error as Error)?.message ?? "未知错误"}
          onRetry={() => {
            if (file) restoreMutation.mutate(file.payload);
          }}
          retryLabel="重新提交"
        />
      ) : null}

      {result ? (
        <Panel>
          <PanelHead
            title="恢复结果"
            hint={result.detailed ? `${result.tables.length} 张表有变化` : "只有总数"}
            icon={CheckCircle2}
          />
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-b border-line px-4 py-3 sm:grid-cols-4">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">新增</div>
              <div className="mt-0.5 font-display text-2xl font-bold tabular-nums leading-none text-success">
                {result.inserted.toLocaleString("en-US")}
              </div>
            </div>
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-muted">跳过</div>
              <div className="mt-0.5 font-display text-2xl font-bold tabular-nums leading-none text-ember">
                {result.skipped.toLocaleString("en-US")}
              </div>
            </div>
            <div className="col-span-2 self-end">
              <div className="text-[12px] leading-relaxed text-muted">
                「跳过」通常是线上已有同 ID 记录。恢复已完成，可回审计页按{" "}
                <span className="font-mono text-ink">backup.restore</span> 查到这次写入。
              </div>
            </div>
          </div>

          {result.note ? (
            <p className="flex items-start gap-2 border-b border-line bg-flare/[0.07] px-4 py-2.5 text-[12px] leading-relaxed text-flare">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{result.note}</span>
            </p>
          ) : null}

          {result.detailed ? (
            <TableWrap minWidth="min-w-[340px]">
              <THead>
                <TH>表</TH>
                <TH className="w-20 text-right">新增</TH>
                <TH className="w-20 text-right">跳过</TH>
              </THead>
              <tbody>
                {result.tables.map((row) => (
                  <TR key={row.table}>
                    <TD className="max-w-[16rem]">
                      <span className="block truncate text-[13px] text-ink" title={row.table}>
                        {tableLabel(row.table)}
                      </span>
                      <span className="block truncate font-mono text-[11px] text-muted">
                        {row.table}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-success">
                      {row.inserted.toLocaleString("en-US")}
                    </TD>
                    <TD className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-ember">
                      {row.skipped.toLocaleString("en-US")}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </TableWrap>
          ) : (
            <div className="px-4 py-3 text-[12px] leading-relaxed text-muted">
              服务端只回了两个总数，没有逐表明细；要看每张表补了多少，可回审计页按{" "}
              <span className="font-mono text-ink">backup.restore</span> 的时间点对一遍。
            </div>
          )}

          <div className="border-t border-line px-4 py-2">
            <Meta>
              POST /api/admin/restore · mode=merge · data={"{"} version, tables {"}"}
            </Meta>
          </div>
        </Panel>
      ) : null}

      <p className="font-mono text-[11px] leading-relaxed text-muted">
        恢复前建议先「下载备份 JSON」留一份快照：merge 不会删数据，但如果这份文件本身是旧的，
        补进来的记录会带旧时间戳，排查时要以本次恢复的时间为界。
        {finishedAt ? ` 本次恢复完成于 ${formatFullDateTime(finishedAt)}。` : ""}
      </p>
    </div>
  );
}
