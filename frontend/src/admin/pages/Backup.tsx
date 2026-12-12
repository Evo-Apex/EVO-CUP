import { useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArchiveRestore,
  CheckCircle2,
  Database,
  Download,
  FileJson,
  Loader2,
  ShieldCheck,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { api } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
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
} from "../components/AdminKit";

/* -------------------------------------------------------------------------- */
/* 数据备份 / 恢复                                                              */
/*   · 下载：GET  /api/admin/backup   → {data: {version, exportedAt, tables}}      */
/*   · 恢复：POST /api/admin/restore  → {mode:"merge", data: <整份备份>}            */
/*       回包：{inserted:{表:条数}, skipped:{表:条数}, note}                        */
/*                                                                             */
/* 为什么恢复固定 merge：这个页面是给运营「换库 / 补数据」用的，不是迁移工具。              */
/* 后端也只实现了 merge（mode 传别的值直接 400）——覆盖模式会让一份旧备份把线上最新的             */
/* 报名 / 成绩静默改回去。传错了最多多一批「跳过」，不会把线上删空。                            */
/* -------------------------------------------------------------------------- */

/** 二次确认要输入的暗号：不用「确定」而是英文 RESTORE，避免长按回车直接过。 */
const RESTORE_PHRASE = "RESTORE";

/** 后端单次恢复的上限（service.MaxRestoreJSONBytes = 20 MB）。 */
const MAX_RESTORE_BYTES = 20 << 20;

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

/** 备份覆盖范围：给运营一眼看清「这份文件里大概有什么」。 */
const BACKUP_SCOPE: { label: string; hint: string }[] = [
  { label: "账号", hint: "users · 角色、昵称 / EA ID（不含密码）" },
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
  /** 服务端提示（目前是「新用户拿到随机密码，需重置密码」）。 */
  note: string;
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
 */
async function downloadBackup(): Promise<void> {
  const token = useAuthStore.getState().token;
  const headers = new Headers({ Accept: "application/json, */*" });
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch("/api/admin/backup", { headers });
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

  const restoreMutation = useMutation({
    mutationFn: (payload: unknown) =>
      api.post<unknown>("/admin/restore", { mode: "merge", data: payload }),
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
  const tooLarge = (file?.size ?? 0) > MAX_RESTORE_BYTES;

  const totalPreviewRows = useMemo(
    () => (file?.tables ?? []).reduce((sum, row) => sum + row.rows, 0),
    [file],
  );

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadBackup();
      toast.success("备份 JSON 已开始下载");
    } catch (error) {
      toast.error((error as Error)?.message || "备份下载失败");
    } finally {
      setDownloading(false);
    }
  };

  const handlePickFile = async (picked: File | null | undefined) => {
    setParseError(null);
    setResult(null);
    setFinishedAt(null);
    setConfirmText("");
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
      }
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
    setFile(null);
    setParseError(null);
    setConfirmText("");
    setResult(null);
    setFinishedAt(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / backup"
        title="数据备份"
        description="把整站数据导出成 JSON，或用备份文件把缺失的数据合并回来；恢复前必须预览并输入 RESTORE。"
        actions={
          <Meta>
            恢复模式固定 <span className="text-ink">merge</span>
          </Meta>
        }
      />

      <div className="grid gap-2.5 lg:grid-cols-2">
        <Panel>
          <PanelHead title="备份说明" hint="导出范围 / 不含内容" icon={Database} />
          <div className="space-y-3 px-4 py-3">
            <p className="text-[13px] leading-relaxed text-muted">
              备份是一个 JSON 文件：<span className="font-mono text-ink">tables</span> 里按表名分数组，
              共九张表。恢复按 <span className="font-mono text-ink">id</span> 判重 ——
              已存在的记录跳过，不覆盖、不删除；未知表名会被后端直接拒绝。
              导出对 staff 开放，恢复只有超级管理员能执行。
            </p>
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
                不含密码、登录令牌与上传文件本体。恢复出来的<span className="text-ink">新用户</span>
                会拿到随机密码，必须走一次「忘记密码」重置后才能登录；同 ID 被跳过的那批账号密码不变。
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleDownload()}
                disabled={downloading}
              >
                {downloading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {downloading ? "打包中" : "下载备份 JSON"}
              </Button>
              <Meta>GET /api/admin/backup · 下载走 Bearer 鉴权</Meta>
            </div>
          </div>
        </Panel>

        <Panel>
          <PanelHead title="恢复数据" hint="上传 → 预览 → 确认" icon={ArchiveRestore} />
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

                <div className="border-t border-line pt-3">
                  <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      即将把 <span className="font-mono tabular-nums">{totalPreviewRows}</span> 条记录
                      合并进线上库：同 ID 跳过，冲突以线上为准，这一步不可撤销；每张表补了几条、
                      跳过几条会在下面给出（inserted / skipped）。确认请在下面输入{" "}
                      <span className="font-mono">{RESTORE_PHRASE}</span>。
                    </span>
                  </p>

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
                      disabled={!confirmed || pending || tooLarge}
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
                    输入 <span className="text-ink">{RESTORE_PHRASE}</span> 后才能点按钮 · mode=merge 固定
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
