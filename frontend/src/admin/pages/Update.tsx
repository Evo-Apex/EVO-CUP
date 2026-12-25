import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ChevronDown,
  CheckCircle2,
  History,
  Loader2,
  ListOrdered,
  RefreshCw,
  Rocket,
  RotateCcw,
  ScrollText,
  Timer,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { ApiError, api, qk } from "@/lib/api";
import { formatFullDateTime } from "@/lib/format";
import type { UpdateCheck, UpdateJobState, UpdateJobTarget, UpdateLog } from "@/lib/types";
import { cn } from "@/lib/utils";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  MiniBar,
  PageHeader,
  Panel,
  PanelHead,
  SkeletonRows,
} from "../components/AdminKit";

/* -------------------------------------------------------------------------- */
/* 版本更新（GHCR 镜像拉取 + 宿主机 Updater）                                    */
/*                                                                             */
/* 页面职责：把「服务器现在跑哪个 tag、GitHub 上最新是哪个 tag、要不要点那一下、 */
/* 点完之后 Updater 干到哪一步了」这四件事放进一屏。原来这一步是运维 SSH 上去   */
/* 手敲 docker compose up -d --build，没有进度、没有回滚锚点、没有日志。          */
/*                                                                             */
/* 与 Updater 的三接口对应（契约 §7，后端只做透传，字段名原样 snake_case）：      */
/*   GET  /api/admin/update/check              → Updater op=check               */
/*   POST /api/admin/update/apply              → Updater op=apply（异步，回 job_id）*/
/*   GET  /api/admin/update/status?job_id=     → Updater op=status（幂等）        */
/*                                                                             */
/* 为什么 status 轮询必须容忍 502 / 网络错误 / 404（契约 §8 第 4 条）：            */
/* apply 是异步的，api 在 Updater recreate 它自己「之前」就把 job_id 交回浏览器。 */
/* 于是状态机跑到 recreating 那一步时，**回答 status 的那个进程正是正在被换掉的    */
/* 进程**：nginx 会回 502、fetch 会直接抛错、刚重建完的一瞬还可能因为 Updater     */
/* 状态文件重写而短暂 404。这些全是「更新正在进行的正常表情」，不是失败信号。      */
/* 所以这里把「失败」的定义收窄成一条：从进入轮询算起 180s 内一次都没读到状态，   */
/* 才判定卡住、亮 failed 横幅并给出「重新查询」。HEALTH_TIMEOUT 默认 120s，       */
/* 180s = 120s 健康窗 + 重建余量，正好覆盖一次合法的完整升级。                    */
/* -------------------------------------------------------------------------- */

/** 带数据库迁移时的二次确认暗号：照 Backup 的 RESTORE 思路，不用「确定」而是英文 UPDATE。 */
const UPDATE_PHRASE = "UPDATE";

/** 状态轮询间隔：2s 足够跟上状态机，又不至于在 502 窗口里打出几十次无效请求。 */
const POLL_INTERVAL_MS = 2_000;

/** 轮询止损闸门：进入轮询后 180s 仍一次都没读到状态，判卡住（见文件头注释）。 */
const POLL_GIVEUP_MS = 180_000;

/** 波 P108：更新到终态后的自动刷新倒计时——5s 读完 toast 再走，可取消可立即。 */
const RELOAD_COUNTDOWN_MS = 5_000;

/** 状态机的主链（契约 §5.4）：rolling_back / failed 是分支与终态，不在这条线上。 */
const STATE_ORDER = [
  "queued",
  "pulling",
  "digest_verifying",
  "dumping",
  "recreating",
  "waiting_healthy",
  "version_checking",
  "healthy",
] as const;

/** state 的中文文案：未登记的值原样展示，方便发现 Updater 新增的阶段。 */
const STATE_LABELS: Record<string, string> = {
  queued: "排队中",
  pulling: "拉取镜像",
  digest_verifying: "校验 digest",
  dumping: "备份数据库",
  recreating: "重建容器",
  waiting_healthy: "等待健康检查",
  version_checking: "复核版本号",
  healthy: "已完成",
  rolling_back: "回滚中",
  failed: "失败",
};

/** 终态：轮询到这两个就停，不必再每 2s 打一次接口。 */
const TERMINAL_STATES = new Set(["healthy", "failed"]);

/**
 * failure_class 的中文文案（契约 §5.4 六选一）。
 *
 * 为什么每条都带一句「怎么查」：这六个值直接对应六个不同的排查现场，
 * 只翻成「拉取失败」的话，运维还得回去翻契约才知道是凭据问题还是网络问题。
 */
const FAILURE_LABELS: Record<string, string> = {
  manifest_error: "release.json 读不到或格式坏了（查 RELEASE_MANIFEST_URL 与 Release Asset）",
  pull_failed: "拉镜像失败（docker login ghcr.io 的凭据、或宿主到 GHCR 的网络）",
  digest_mismatch: "digest 与清单不符（tag 被覆盖过，或宿主缓存了同 tag 的旧镜像）",
  health_timeout: "健康检查超时（容器起来了但 /api/health 一直没通过）",
  version_mismatch: "健康检查通了但版本号对不上（compose 拉的还是旧 tag）",
  compose_error: "docker compose 本身报错（compose 文件语法 / .env 变量 / 权限）",
};

function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

function failureLabel(failureClass?: string | null): string {
  const key = (failureClass ?? "").trim();
  if (!key) return "";
  return FAILURE_LABELS[key] ?? key;
}

/* -------------------------------------------------------------------------- */
/* 回包归一                                                                    */
/*                                                                             */
/* 后端对 check / status 是透传 Updater 的 data，所以形状由 Updater 定；          */
/* 这里只补两件事：字段缺失时不炸渲染（联调期 Updater 少回一个字段是常事），       */
/* 以及把 logs / target 收敛成数组与对象，页面里就不用到处写 ?. 与 ?? []。        */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;
}

function bool(value: unknown): boolean {
  return value === true || value === "true";
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function normalizeTarget(raw: unknown): UpdateJobTarget {
  const record = isRecord(raw) ? raw : {};
  return {
    api_image: str(record.api_image),
    web_image: str(record.web_image),
    version: str(record.version),
  };
}

function normalizeCheck(raw: unknown): UpdateCheck {
  const record = isRecord(raw) ? raw : {};
  return {
    current_version: str(record.current_version),
    current_commit: str(record.current_commit) || undefined,
    latest_version: str(record.latest_version),
    has_update: bool(record.has_update),
    changelog: str(record.changelog),
    requires_db_migrate: bool(record.requires_db_migrate),
    migrations_added: strList(record.migrations_added),
    published_at: str(record.published_at),
    target_api_image: str(record.target_api_image),
    target_web_image: str(record.target_web_image),
    manifest_cached_at: str(record.manifest_cached_at) || undefined,
  };
}

function normalizeJobState(raw: unknown): UpdateJobState {
  const record = isRecord(raw) ? raw : {};
  const logs: UpdateLog[] = (Array.isArray(record.logs) ? record.logs : [])
    .filter(isRecord)
    .map((entry) => ({
      ts: str(entry.ts),
      level: str(entry.level, "info"),
      msg: str(entry.msg),
    }));
  const failureClass = record.failure_class;
  return {
    job_id: str(record.job_id),
    state: str(record.state),
    failure_class: typeof failureClass === "string" && failureClass.trim() ? failureClass : null,
    started_at: str(record.started_at) || undefined,
    updated_at: str(record.updated_at) || undefined,
    deadline_at: str(record.deadline_at) || undefined,
    target: normalizeTarget(record.target),
    previous: normalizeTarget(record.previous),
    logs,
    rolled_back: bool(record.rolled_back),
  };
}

/* -------------------------------------------------------------------------- */
/* 展示件                                                                      */
/* -------------------------------------------------------------------------- */

/** 日志行的时间：只保留时:分:秒。完整日期在 job 里都是同一天，一列 20 位日期没信息量。 */
function logTime(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts || "--:--:--";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** level 上色：info 灰、warn 琥珀、error 红（未知 level 按 info 走，不吞行）。 */
function levelClass(level: string): string {
  const key = level.trim().toLowerCase();
  if (key === "error" || key === "fatal") return "text-red-400";
  if (key === "warn" || key === "warning") return "text-warning";
  return "text-muted";
}

/** 状态链上的一个节点：主链逐段点亮，当前段高亮，走到的段用 ember 收口。 */
function StateChain({ state }: { state: string }) {
  const current = STATE_ORDER.indexOf(state as (typeof STATE_ORDER)[number]);
  const rolledBack = state === "rolling_back";
  const failed = state === "failed";
  const reached = rolledBack || failed ? STATE_ORDER.length - 1 : current;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {STATE_ORDER.map((step, index) => {
        const active = !rolledBack && !failed && index === current;
        const done = index < reached;
        return (
          <span
            key={step}
            className={cn(
              "inline-flex items-center gap-1 border px-2 py-1 font-mono text-[11px] tracking-[0.1em] transition-colors",
              active
                ? "border-ember/60 bg-ember/15 text-ink"
                : done
                  ? "border-line bg-panel-2/60 text-ink/80"
                  : "border-line/60 bg-void/30 text-muted/60",
            )}
          >
            {active ? <Loader2 className="h-3 w-3 animate-spin text-ember" /> : null}
            {stateLabel(step)}
          </span>
        );
      })}
      {rolledBack ? (
        <span className="inline-flex items-center gap-1 border border-warning/50 bg-warning/10 px-2 py-1 font-mono text-[11px] tracking-[0.1em] text-warning">
          <Undo2 className="h-3 w-3" />
          {stateLabel("rolling_back")}
        </span>
      ) : null}
      {failed ? (
        <span className="inline-flex items-center gap-1 border border-red-500/50 bg-red-500/10 px-2 py-1 font-mono text-[11px] tracking-[0.1em] text-red-400">
          <TriangleAlert className="h-3 w-3" />
          {stateLabel("failed")}
        </span>
      ) : null}
    </div>
  );
}

/** 结果横幅：成功绿 / 回滚琥珀 / 失败红，三种皮肤一套结构。 */
function Banner({
  tone,
  icon: Icon,
  title,
  children,
  actions,
}: {
  tone: "success" | "warning" | "danger";
  icon: typeof CheckCircle2;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "border px-4 py-3",
        tone === "success"
          ? "border-success/40 bg-success/[0.08]"
          : tone === "warning"
            ? "border-warning/40 bg-warning/[0.08]"
            : "border-red-500/40 bg-red-500/[0.07]",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <Icon
            className={cn(
              "mt-0.5 h-4 w-4 shrink-0",
              tone === "success"
                ? "text-success"
                : tone === "warning"
                  ? "text-warning"
                  : "text-red-400",
            )}
          />
          <div className="min-w-0">
            <div className="font-display text-[14px] font-semibold tracking-[0.06em] text-ink">
              {title}
            </div>
            {children ? (
              <div className="mt-1 text-[13px] leading-relaxed text-muted">{children}</div>
            ) : null}
          </div>
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div> : null}
      </div>
    </div>
  );
}

/**
 * 更新日志面板。
 *
 * 默认展开与否跟着场景走：执行中 / 回滚中 / 失败时展开（出事的现场就在日志里），
 * 一次顺顺利利的升级没人想读 30 行 info。用户手动开合过一次后以手动为准——
 * `logOpen` 的 null 就是「还没手动过」，所以 2s 一次的轮询重渲染不会把面板顶回去。
 *
 * 最新在底 + 自动滚到底：日志是流水，人关心的是「最后一条说了什么」。
 */
function LogPanel({
  logs,
  open,
  onToggle,
}: {
  logs: UpdateLog[];
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);

  // 行数变了才滚：轮询每 2s 都回来一次，但日志没长就不该抢滚动条。
  useEffect(() => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logs.length, open]);

  return (
    <Panel>
      <PanelHead
        title="更新日志"
        hint={`${logs.length} 行 · Updater 侧已脱敏`}
        icon={ScrollText}
        actions={<Meta>最新在底</Meta>}
      />
      <details
        open={open}
        onToggle={(event) => onToggle(event.currentTarget.open)}
        className="group border-b border-line bg-void/20"
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-4 py-2.5 [&::-webkit-details-marker]:hidden">
          <ChevronDown className="h-3.5 w-3.5 text-muted transition-transform group-open:rotate-180" />
          <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
            展开 / 收起日志
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted/70">
            {logs.length} 条
          </span>
        </summary>

        {logs.length === 0 ? (
          <p className="border-t border-line/70 px-4 py-3 text-[12px] leading-relaxed text-muted">
            这个 job 还没有日志行（刚 queued 时正常）。
          </p>
        ) : (
          <div
            ref={boxRef}
            className="max-h-[22rem] overflow-auto border-t border-line/70 bg-void/40"
          >
            {logs.map((entry, index) => (
              <div
                key={`${entry.ts}-${index}`}
                className="flex items-start gap-3 border-b border-line/40 px-4 py-1.5 font-mono text-[12px] leading-relaxed last:border-0"
              >
                <span className="shrink-0 tabular-nums text-muted/60">{logTime(entry.ts)}</span>
                <span
                  className={cn(
                    "w-12 shrink-0 uppercase tracking-[0.14em]",
                    levelClass(entry.level),
                  )}
                >
                  {entry.level || "info"}
                </span>
                <span className="min-w-0 flex-1 break-words text-ink/85">{entry.msg}</span>
              </div>
            ))}
          </div>
        )}
      </details>
    </Panel>
  );
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

/** semver 比较：去前导 v，逐段数字比。a>b 正、a<b 负、等 0。 */
function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** changelog 条目列表（波 P48 更新记录 / P49 追平预览共用）。 */
function ChangelogEntries({
  entries,
}: {
  entries: { version: string; title: string; date: string; items: string[] }[];
}) {
  return (
    <ul className="divide-y divide-line/60">
      {entries.map((entry) => (
        <li key={entry.version} className="px-4 py-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-mono text-[13px] font-bold text-ink">{entry.version}</span>
            <span className="text-[13px] text-ink">{entry.title}</span>
            {entry.date ? <Meta>{entry.date}</Meta> : null}
          </div>
          {entry.items.length ? (
            <ul className="mt-1.5 space-y-1">
              {entry.items.map((item, i) => (
                <li key={i} className="flex gap-2 text-[12px] leading-relaxed text-muted">
                  <span className="mt-[7px] h-1 w-1 shrink-0 bg-line" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** 自动更新排程表单（波 P50）：开关 + 时间 + 迁移确认 + 保存。 */
function AutoUpdateForm({
  schedule,
  pending,
  saving,
  onSave,
}: {
  schedule: { enabled: boolean; time: string; confirmMigration: boolean } | null;
  pending: boolean;
  saving: boolean;
  onSave: (body: { enabled: boolean; time: string; confirmMigration: boolean }) => void;
}) {
  const [enabled, setEnabled] = useState(schedule?.enabled ?? false);
  const [time, setTime] = useState(schedule?.time ?? "04:30");
  const [confirmMigration, setConfirmMigration] = useState(schedule?.confirmMigration ?? true);
  // 排程到达后同步一次（query 回来前表单先挂默认值）。
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    if (schedule && !synced) {
      setEnabled(schedule.enabled);
      setTime(schedule.time);
      setConfirmMigration(schedule.confirmMigration);
      setSynced(true);
    }
  }, [schedule, synced]);

  if (pending) {
    return <div className="text-[12px] text-muted">加载中…</div>;
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex items-center gap-2 text-[13px] text-ink">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4"
          />
          启用自动更新
        </label>
        <label className="flex items-center gap-2 text-[13px] text-ink">
          每天
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="border border-line/70 bg-panel-2 px-2 py-1 font-mono text-[13px] text-ink"
          />
          （北京时间）
        </label>
        <label className="flex items-center gap-2 text-[13px] text-ink">
          <input
            type="checkbox"
            checked={confirmMigration}
            onChange={(e) => setConfirmMigration(e.target.checked)}
            className="h-4 w-4"
          />
          自动确认数据库迁移
        </label>
        <Button
          size="sm"
          disabled={saving}
          onClick={() => onSave({ enabled, time, confirmMigration })}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          保存排程
        </Button>
      </div>
      {!confirmMigration ? (
        <p className="text-[12px] leading-relaxed text-warning">
          注意：关掉迁移确认后，带数据库迁移的版本到点会停在确认闸——需要手动进页面补一次确认。
          默认开着，Updater 侧还有 last_good 回滚兜底。
        </p>
      ) : null}
    </div>
  );
}

export default function Update() {
  const queryClient = useQueryClient();

  /**
   * 正在跟的 job。
   *
   * job_id 为空串是**有意义的一档**，不是「还没选」：apply 撞 E_BUSY（已有 job 在跑）时
   * 后端只回 409 job_running、不回 job_id，而 status 的 job_id 缺省就是「最近一个 job」——
   * 于是「接上那个正在跑的 job」= 空串去查 status，不必再猜一个 id 出来。
   * startedAt 是首次进入轮询的时刻，180s 止损闸门从它算起。
   */
  const [poll, setPoll] = useState<{ job_id: string; started_at: number } | null>(null);
  /** 轮询止损：180s 内一次都没读到状态。true 时停轮询、亮 failed 横幅。 */
  const [stalled, setStalled] = useState(false);
  /** 日志面板开合：null = 跟随场景自动；用户开合过一次后以手动为准。 */
  const [logOpen, setLogOpen] = useState<boolean | null>(null);
  /** 迁移暗号输入框的内容（照 Backup 的 RESTORE 模式：输入 UPDATE 才放行）。 */
  const [phrase, setPhrase] = useState("");

  /*
   * check：进入页面拉一次，staleTime 60s 内路由来回切不重复打。
   * 为什么 retry 用默认：503 updater_unavailable 是「socket 真没挂进来」的配置问题，
   * 重试一次拿到同样结论就够了，下面的错误块会把话说明白。
   */
  const checkQuery = useQuery({
    queryKey: qk.admin("update-check"),
    queryFn: async () => normalizeCheck(await api.get<unknown>("/admin/update/check")),
    staleTime: 60_000,
  });

  const check = checkQuery.data ?? null;
  const hasUpdate = check?.has_update === true;
  const needMigrate = check?.requires_db_migrate === true;
  const confirmed = phrase.trim().toUpperCase() === UPDATE_PHRASE;

  /** 状态轮询：2s 一次；错误全部当「在飞」，靠 180s 闸门止损（见文件头）。 */
  const statusQuery = useQuery({
    queryKey: qk.admin("update-status", poll?.job_id ?? ""),
    queryFn: async () =>
      normalizeJobState(
        await api.get<unknown>(
          poll?.job_id
            ? `/admin/update/status?job_id=${encodeURIComponent(poll.job_id)}`
            : "/admin/update/status",
        ),
      ),
    enabled: poll !== null && !stalled,
    retry: (failureCount, error) => {
      // 0 = fetch 都没抛到服务端；502/503 = nginx 后面那个 api 正在被换；404 = Updater
      // 状态文件正在重写。这三种都是升级过程中的正常表情，重试到闸门为止。
      // 其余 4xx（401/403/400）是真错，直接停，别让权限问题伪装成「还在升级」。
      const err = error as { status?: number } | null;
      const status = err?.status ?? 0;
      if (status === 0 || status >= 500 || status === 404) return failureCount < 60;
      return false;
    },
    retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 8_000),
    // 终态就停；到 180s 也停（真正翻横幅靠下面的定时器，这里只是不再发无谓的请求）。
    refetchInterval: (query) => {
      if (poll === null || stalled) return false;
      const state = (query.state.data as UpdateJobState | undefined)?.state;
      if (state && TERMINAL_STATES.has(state)) return false;
      if (Date.now() - poll.started_at >= POLL_GIVEUP_MS) return false;
      return POLL_INTERVAL_MS;
    },
    // 轮询要的是「不管人在不在看都在走」：切到别的标签页回来仍是最新进度。
    refetchIntervalInBackground: true,
  });

  // 波 P48：更新记录——manifest 分支的手写 changelog，后端 5 分钟缓存。
  const historyQuery = useQuery({
    queryKey: qk.admin("update-history"),
    queryFn: () =>
      api.get<{
        entries: { version: string; title: string; date: string; items: string[] }[];
        source: string;
      }>("/admin/update/history"),
    refetchInterval: 5 * 60_000,
    retry: false,
  });

  // 波 P50：自动更新排程——北京时间到点自动 check + apply。
  const scheduleQuery = useQuery({
    queryKey: qk.admin("update-schedule"),
    queryFn: () =>
      api.get<{
        enabled: boolean;
        time: string;
        confirmMigration: boolean;
        lastRun: string;
        lastResult: { at: string; outcome: string; detail: string; version: string } | null;
        serverTime: string;
      }>("/admin/update/schedule"),
    retry: false,
  });
  const scheduleMutation = useMutation({
    mutationFn: (body: { enabled: boolean; time: string; confirmMigration: boolean }) =>
      // 波 P101：后端注册的是 PUT /admin/update/schedule（router.go P50），
      // 这里原来写 POST——gin 无此路由直接 404「保存排程请求失败」。
      api.put<{ data?: unknown }>("/admin/update/schedule", body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.admin("update-schedule") });
      toast.success("自动更新排程已保存");
    },
    onError: (error) => {
      toast.error((error as Error).message || "保存失败");
    },
  });

  const job = statusQuery.data ?? null;
  const state = job?.state ?? "";
  const healthy = state === "healthy";
  const failed = state === "failed";
  const rolledBack = job?.rolled_back === true;
  const inFlight = poll !== null && !stalled && !TERMINAL_STATES.has(state);
  /** 502 窗口提示：轮询在跑、这一发没读到状态、但还没到止损线。 */
  const bridging = inFlight && statusQuery.isError;

  /*
   * 止损定时器：轮询停下来之后不会再有重渲染，所以「亮横幅」这件事只能由定时器触发，
   * 不能指望 refetchInterval 回调里的副作用（它可能被求值很多次，也可能一次都不求值）。
   * 到点只停轮询 + 置 stalled，不清 jobId —— 最后读到的状态与日志要留在屏上给人看。
   */
  useEffect(() => {
    if (poll === null) return;
    if (TERMINAL_STATES.has(state)) {
      setStalled(false);
      return;
    }
    const remain = poll.started_at + POLL_GIVEUP_MS - Date.now();
    if (remain <= 0) {
      setStalled(true);
      return;
    }
    const timer = window.setTimeout(() => setStalled(true), remain);
    return () => window.clearTimeout(timer);
  }, [poll, state]);

  /*
   * healthy 的收尾三件事：toast 一次、失效 check 缓存（刷新后头部就该显示「已是最新」）、
   * 日志面板保持展开供事后回看。job_id 做去重键，避免 2s 一次的轮询把 toast 刷成一排。
   */
  const toastKeyRef = useRef("");
  useEffect(() => {
    if (!job || !healthy) return;
    const key = job.job_id || "latest";
    if (toastKeyRef.current === key) return;
    toastKeyRef.current = key;
    void queryClient.invalidateQueries({ queryKey: qk.admin("update-check") });
    if (job.rolled_back) {
      toast.warning(`更新已回滚到 ${job.previous.version || "上一版本"}`, {
        description: "Updater 已按 last_good.env 重建容器；展开日志看是哪一步失败的。",
        duration: 12_000,
      });
      return;
    }
    toast.success(`更新完成：${job.previous.version || "?"} → ${job.target.version || "?"}`, {
      description: "容器已换到新镜像，刷新页面加载新版前端资源。",
      duration: 10_000,
    });
  }, [job, healthy, queryClient]);

  /*
   * 波 P108：更新到终态（healthy / rolledBack）后 5s 倒计时自动刷新页面——
   * 容器已经换到新镜像，浏览器手里还攥着旧 index.html 与 assets 缓存。
   * 5s 留给爸爸读完 toast；「取消」= 留在页面对日志，「立即刷新」= 马上走。
   * 只在 poll 非空（用户真的点过更新）时触发：进页面接到历史 healthy job 不算。
   */
  const [reloadAt, setReloadAt] = useState<number | null>(null);
  const [reloadOff, setReloadOff] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (healthy && poll !== null && !reloadOff && reloadAt === null) {
      setReloadAt(Date.now() + RELOAD_COUNTDOWN_MS);
    }
  }, [healthy, poll, reloadOff, reloadAt]);
  useEffect(() => {
    if (reloadAt === null) return;
    const remain = reloadAt - Date.now();
    if (remain <= 0) {
      window.location.reload();
      return;
    }
    const tick = window.setInterval(() => setNowTick(Date.now()), 250);
    const timer = window.setTimeout(() => window.location.reload(), remain);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(timer);
    };
  }, [reloadAt]);

  /** 清掉 job 之后重开一轮轮询：重新查询最近一个 job（不带 job_id）。 */
  const restartPolling = () => {
    setStalled(false);
    setLogOpen(null);
    setReloadOff(false);
    setReloadAt(null);
    setPoll({ job_id: "", started_at: Date.now() });
  };

  /** 彻底清屏：回到「只看 check」的静默态。 */
  const clearJob = () => {
    setStalled(false);
    setLogOpen(null);
    setReloadOff(false);
    setReloadAt(null);
    setPoll(null);
    toastKeyRef.current = "";
  };

  /**
   * 发 apply。
   *
   * confirm_migration 只在「清单说要迁移」时给 true：后端还会挡一层（契约 §7.2），
   * 这里给 true 只是为了别让它 409 一次再走一遍确认。
   */
  const applyMutation = useMutation({
    mutationFn: (confirmMigration: boolean) => {
      const target = (check?.latest_version ?? "").trim();
      return api.post<unknown>("/admin/update/apply", {
        // target_version 显式带上：不带的话后端用「最近一次 check 的缓存」，
        // 而这中间 Updater 的 5 分钟 manifest 缓存可能已经换了版本，写死更可对账。
        // 读不到时**整个键不发**而不是发空串：契约里「缺省 = 缓存 latest」，
        // 发一个空 target_version 上去会被 Updater 拿空串去比清单，白挨一次 E_VERSION_MISMATCH。
        ...(target ? { target_version: target } : {}),
        confirm_migration: confirmMigration,
      });
    },
    onSuccess: (raw) => {
      const jobId = isRecord(raw) ? String(raw.job_id ?? "").trim() : "";
      setPhrase("");
      setLogOpen(null);
      setStalled(false);
      setPoll({ job_id: jobId, started_at: Date.now() });
      toast.success(jobId ? `已提交更新任务：${jobId}` : "已提交更新任务", {
        description: "Updater 开始拉镜像；容器重建那十几秒接口会短暂 502，属正常。",
        duration: 8_000,
      });
    },
    onError: (error) => {
      const code = error instanceof ApiError ? error.code : "";
      if (code === "confirm_required") {
        // 后端发现清单要迁移、而请求没带 confirm_migration：把暗号区亮出来再走一遍。
        toast.warning("这次更新带数据库迁移", {
          description: "在下面输入 UPDATE 确认后重新提交。",
          duration: 10_000,
        });
        setPhrase("");
        return;
      }
      if (code === "job_running") {
        // E_BUSY：已有 job 在跑。回包不带 job_id，改用「最近一个 job」接上它的状态。
        toast.warning("已有一个更新任务在跑", {
          description: "接上它的状态继续显示，不重复提交。",
          duration: 10_000,
        });
        setLogOpen(null);
        setStalled(false);
        setPoll({ job_id: "", started_at: Date.now() });
        return;
      }
      toast.error((error as Error)?.message || "提交更新失败");
    },
  });

  /** 点「开始更新」：带迁移的走暗号区，不带的走一次普通 confirm。 */
  const handleApply = () => {
    if (!hasUpdate) return;
    if (needMigrate) {
      if (!confirmed) {
        toast.error(`这次更新带数据库迁移：请在下面输入 ${UPDATE_PHRASE} 确认`);
        return;
      }
      applyMutation.mutate(true);
      return;
    }
    if (
      window.confirm(
        `开始更新：${check?.current_version || "?"} → ${check?.latest_version || "?"}？\n\n` +
          "Updater 会拉镜像、pg_dump 备份、重建 api / web 容器，失败自动回滚。",
      )
    ) {
      applyMutation.mutate(false);
    }
  };

  const checkCode = checkQuery.error instanceof ApiError ? checkQuery.error.code : "";
  const pending = applyMutation.isPending;
  const logs = job?.logs ?? [];
  const logAutoOpen = failed || state === "rolling_back" || rolledBack;
  const failureText = failureLabel(job?.failure_class);

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / update"
        title="版本更新"
        description="服务器改成从 GHCR 拉镜像，构建不再发生在服务器上：这里读 Updater 的 release.json 缓存看有没有新版本，点一下由宿主 Updater 拉镜像、校验 digest、pg_dump 备份、重建 api / web 容器，失败自动回到 last_good.env。"
        actions={
          <>
            {check ? (
              <Badge
                tone={hasUpdate ? "warning" : "success"}
                title={
                  hasUpdate
                    ? "Updater 比对 .env 当前 tag 与远端 release.json，发现更高版本"
                    : "当前版本就是远端最新"
                }
              >
                {hasUpdate ? `有更新 · ${check.latest_version}` : "已是最新"}
              </Badge>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              disabled={checkQuery.isFetching}
              onClick={() => void checkQuery.refetch()}
            >
              {checkQuery.isFetching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              检查更新
            </Button>
          </>
        }
        meta={
          <>
            <Meta>GET /api/admin/update/check</Meta>
            <Meta>POST /api/admin/update/apply</Meta>
            <Meta>GET /api/admin/update/status</Meta>
          </>
        }
      />

      {/* ------------------ 追平提醒（波 P49） ------------------ */}
      {/* has_update 且 changelog 在手：当前→最新之间每一版的更新内容
          直接列出来，点更新前先看拿到啥。 */}
      {hasUpdate && check ? (
        <Panel>
          <PanelHead
            title="追平提醒"
            hint={`当前 ${check.current_version || "—"} → 最新 ${check.latest_version || "—"}`}
            icon={ArrowRight}
          />
          <div className="space-y-2 px-4 py-3">
            {(() => {
              const pending = (historyQuery.data?.entries ?? []).filter(
                (e) => compareVersions(e.version, check.current_version) > 0,
              );
              if (pending.length === 0) {
                return (
                  <p className="text-[12px] leading-relaxed text-muted">
                    有 {pending.length === 0 ? "若干" : ""} 个版本待追平——更新记录还没覆盖到
                    当前版本之前的段落，详情见下方「更新记录」。
                  </p>
                );
              }
              return (
                <>
                  <p className="text-[13px] leading-relaxed text-ink">
                    落后 <span className="font-mono font-bold text-ink">{pending.length}</span>{" "}
                    个版本，点「开始更新」将依次拿到以下内容：
                    {check.published_at ? (
                      <Meta className="ml-2">发布于 {formatFullDateTime(check.published_at)}</Meta>
                    ) : null}
                  </p>
                  <div className="-mx-4">
                    <ChangelogEntries entries={pending} />
                  </div>
                </>
              );
            })()}
          </div>
        </Panel>
      ) : null}

      {/* ---------------------------- 结果横幅 ---------------------------- */}
      {/* 顺序：失败 > 回滚 > 完成 > 502 窗口 > 进行中。终态优先，进行中的进度靠状态链看。 */}
      {stalled ? (
        <Banner
          tone="danger"
          icon={Timer}
          title="180s 内没读到更新状态"
          actions={
            <>
              <Button variant="outline" size="sm" onClick={restartPolling}>
                <RotateCcw className="h-3.5 w-3.5" />
                重新查询
              </Button>
              <Button variant="ghost" size="sm" onClick={clearJob}>
                清除
              </Button>
            </>
          }
        >
          轮询一直在报错或读不到（多半是 api 容器还在重建 / 刚重建完）。
          {job ? (
            <>
              {" "}最后读到的是 <span className="text-ink">{stateLabel(state)}</span>
              {job.job_id ? <> · job <span className="font-mono">{job.job_id}</span></> : null}。
            </>
          ) : null}{" "}
          先点「重新查询」接上最近一个 job；仍然读不到就 SSH 上去{" "}
          <span className="font-mono text-ink">apexnexus-updater -status</span> 与{" "}
          <span className="font-mono text-ink">docker compose ps</span> 核对。
        </Banner>
      ) : failed ? (
        <Banner
          tone="danger"
          icon={TriangleAlert}
          title={failureText ? `更新失败 · ${failureText}` : "更新失败"}
          actions={
            <>
              <Button variant="outline" size="sm" onClick={restartPolling}>
                <RotateCcw className="h-3.5 w-3.5" />
                重新查询
              </Button>
              <Button variant="ghost" size="sm" onClick={clearJob}>
                清除
              </Button>
            </>
          }
        >
          job <span className="font-mono text-ink">{job?.job_id || "—"}</span> ·{" "}
          {job?.previous.version || "?"} → {job?.target.version || "?"}。
          回滚也失败了，容器可能停在半新半旧的状态：按上面日志尾部的最后一条排查，
          必要时宿主上手敲{" "}
          <span className="font-mono text-ink">
            docker compose up -d --no-deps api web
          </span>
          （`.env` 里的镜像指针就是 last_good.env 那两行）。
          {logs.length > 0 ? (
            <span className="mt-2 block border-l border-line pl-2.5 font-mono text-[12px] leading-relaxed text-muted/80">
              {logs.slice(-3).map((entry, index) => (
                <span key={`${entry.ts}-${index}`} className="block break-words">
                  {logTime(entry.ts)} [{entry.level}] {entry.msg}
                </span>
              ))}
            </span>
          ) : null}
        </Banner>
      ) : healthy && rolledBack ? (
        <Banner
          tone="warning"
          icon={Undo2}
          title={`已回滚到 ${job?.previous.version || "上一版本"}`}
          actions={
            reloadAt !== null ? (
              <div className="flex items-center gap-2">
                <span className="text-xs tabular-nums text-muted">{Math.max(1, Math.ceil((reloadAt - nowTick) / 1000))}s 后自动刷新</span>
                <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  立即刷新
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { setReloadOff(true); setReloadAt(null); }}>
                  取消
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                <RefreshCw className="h-3.5 w-3.5" />
                刷新页面
              </Button>
            )
          }
        >
          这次更新中途出错，Updater 按 last_good.env 把 api / web 重建回了{" "}
          <span className="text-ink">{job?.previous.version || "?"}</span>
          {job?.failure_class ? (
            <>
              {" "}（失败分类 <span className="font-mono">{job.failure_class}</span>
              {failureText ? `：${failureText}` : ""}）
            </>
          ) : null}
          。服务是好的，但要展开日志看是哪一步失败、修完再更一次。
        </Banner>
      ) : healthy ? (
        <Banner
          tone="success"
          icon={CheckCircle2}
          title={`更新完成 · ${job?.target.version || check?.latest_version || "?"}`}
          actions={
            reloadAt !== null ? (
              <div className="flex items-center gap-2">
                <span className="text-xs tabular-nums text-muted">{Math.max(1, Math.ceil((reloadAt - nowTick) / 1000))}s 后自动刷新</span>
                <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  立即刷新
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { setReloadOff(true); setReloadAt(null); }}>
                  取消
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                <RefreshCw className="h-3.5 w-3.5" />
                刷新页面
              </Button>
            )
          }
        >
          digest 校验与健康检查都通过，api / web 已经跑在新镜像上，
          {reloadAt !== null ? "马上自动刷新加载新版前端资源。" : "点「刷新页面」加载新版前端资源。"}
        </Banner>
      ) : bridging ? (
        <Banner
          tone="warning"
          icon={Timer}
          title="接口暂时读不到（容器正在被换）"
          actions={
            <Button variant="ghost" size="sm" onClick={clearJob}>
              清除
            </Button>
          }
        >
          <span className="font-mono text-[12px]">
            {(statusQuery.error as Error)?.message || "网络错误"}
          </span>{" "}
          —— recreate 阶段回答状态的就是正在被重建的那个进程，502 属正常。
          继续等，超过 180s 才会判卡住。
        </Banner>
      ) : inFlight ? (
        <Banner tone="success" icon={Rocket} title="更新进行中">
          {state ? (
            <>
              当前阶段 <span className="text-ink">{stateLabel(state)}</span>
              {job?.deadline_at ? (
                <>
                  {" "}· 健康检查截止 {formatFullDateTime(job.deadline_at)}
                </>
              ) : null}
              。
            </>
          ) : (
            <>任务已提交，正在等 Updater 回第一个状态…</>
          )}
        </Banner>
      ) : null}

      {/* ---------------------------- 版本对比 ---------------------------- */}
      <div className="grid gap-2.5 lg:grid-cols-2">
        <Panel>
          <PanelHead title="版本" hint="当前 → 最新" icon={Rocket} />
          <div className="space-y-3 px-4 py-3">
            {checkQuery.isLoading ? (
              <SkeletonRows rows={3} className="p-0" />
            ) : checkQuery.isError ? (
              <ErrorBlock
                title={checkCode === "updater_unavailable" ? "Updater 不可用" : "读不到更新信息"}
                message={
                  checkCode === "updater_unavailable"
                    ? "api 容器里的 UPDATER_SOCKET 不是 socket：compose 没挂 updater.sock（本地开发没跑 Updater 时最常见，用 docker-compose.dev.yml 覆盖即可）。原始信息：" +
                      ((checkQuery.error as Error)?.message ?? "未知错误")
                    : checkCode === "updater_auth"
                      ? "签名被 Updater 拒了（E_BADSIG）：.env 的 UPDATE_HMAC_SECRET 与 config.env 不一致。原始信息：" +
                        ((checkQuery.error as Error)?.message ?? "未知错误")
                      : ((checkQuery.error as Error)?.message ?? "未知错误")
                }
                onRetry={() => void checkQuery.refetch()}
                retryLabel="重新检查"
              />
            ) : check ? (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0">
                    <span className="block font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                      当前版本
                    </span>
                    <span className="mt-0.5 block font-display text-2xl font-bold tabular-nums leading-none text-ink">
                      {check.current_version || "dev"}
                    </span>
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-muted" />
                  <span className="min-w-0">
                    <span className="block font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                      最新版本
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 block font-display text-2xl font-bold tabular-nums leading-none",
                        hasUpdate ? "text-warning" : "text-success",
                      )}
                    >
                      {check.latest_version || check.current_version || "—"}
                    </span>
                  </span>
                  <div className="ml-auto space-y-1 text-right">
                    <Meta className="block">发布时间 {formatFullDateTime(check.published_at)}</Meta>
                    {check.manifest_cached_at ? (
                      <Meta className="block">
                        清单缓存 {formatFullDateTime(check.manifest_cached_at)}
                      </Meta>
                    ) : null}
                  </div>
                </div>

                <div className="border border-line bg-void/40 px-3 py-2.5 font-mono text-[12px] leading-relaxed text-muted">
                  <div className="break-all">
                    api <span className="text-ink">{check.target_api_image || "—"}</span>
                  </div>
                  <div className="break-all">
                    web <span className="text-ink">{check.target_web_image || "—"}</span>
                  </div>
                  {check.current_commit ? (
                    <div className="mt-1 break-all text-muted/70">
                      当前 commit <span className="text-ink/80">{check.current_commit}</span>
                    </div>
                  ) : null}
                </div>

                {!hasUpdate ? (
                  <p className="flex items-start gap-2 border border-success/30 bg-success/[0.06] px-3 py-2.5 text-[12px] leading-relaxed text-muted">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                    <span>
                      已是最新：Updater 比对 .env 里的 tag 与远端 release.json 后没有更高版本。
                      刚推完 tag 但这里没变，多半是 Updater 的 5 分钟 manifest 缓存还没过期。
                    </span>
                  </p>
                ) : null}
              </>
            ) : (
              <EmptyBlock
                icon={Rocket}
                title="还没有读到版本信息"
                hint="点右上角「检查更新」拉一次 release.json。"
              />
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHead
            title="更新说明与迁移"
            hint={needMigrate ? "含数据库迁移" : "无迁移"}
            icon={ListOrdered}
          />
          <div className="space-y-3 px-4 py-3">
            {needMigrate ? (
              <p className="flex items-start gap-2 border border-warning/40 bg-warning/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-warning">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  这次更新带 <span className="text-ink">数据库迁移</span>
                  ：CI 在两个 tag 之间 diff 了 backend/migrations，新增{" "}
                  <span className="font-mono">{check?.migrations_added?.length ?? 0}</span>{" "}
                  个文件。迁移纪律是只加不改不删（加列 / 加表 / 加索引），
                  Updater 会在重建容器前 pg_dump 一份兜底快照。
                </span>
              </p>
            ) : null}

            {check?.migrations_added?.length ? (
              <ul className="border border-line bg-void/40 px-3 py-2 font-mono text-[12px] leading-relaxed text-muted">
                {check.migrations_added.map((name) => (
                  <li key={name} className="break-all">
                    · {name}
                  </li>
                ))}
              </ul>
            ) : null}

            <div>
              <div className="mb-1 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                changelog
              </div>
              {/*
                为什么是等宽预格式而不是 Markdown 渲染：changelog 是 release.json 里的
                GitHub Release Notes 原文，内容完全由发版人控制。这页的邻居（备份 / 审计）
                呈现长文本一律走 pre-wrap 文本块，页面里也没有第二个 Markdown 渲染器；
                真要读排版好的说明，Release 页上就有一份。
              */}
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words border border-line bg-void/40 px-3 py-2.5 text-[12px] leading-relaxed text-ink/85">
                {check?.changelog?.trim() || "这个版本没写 changelog。"}
              </pre>
            </div>
          </div>
        </Panel>
      </div>

      {/* ---------------------------- 执行更新 ---------------------------- */}
      <Panel>
        <PanelHead
          title="执行更新"
          hint={
            hasUpdate
              ? `${check?.current_version || "?"} → ${check?.latest_version || "?"}`
              : "无可用更新"
          }
          icon={History}
          actions={
            poll ? (
              <Button variant="ghost" size="sm" onClick={clearJob}>
                清除任务状态
              </Button>
            ) : null
          }
        />
        <div className="space-y-3 px-4 py-3">
          <p className="border-l border-line pl-2.5 text-[12px] leading-relaxed text-muted">
            apply 是异步的：api 在 Updater recreate 自己<strong className="text-ink">之前</strong>
            就把 job_id 交回来。所以下面轮询状态时，502 / 网络错误 / 404 一律当「还在进行」——
            回答状态的那个进程正是正在被换掉的那个。连续 180s 读不到才判卡住。
          </p>

          {hasUpdate ? (
            <div className="flex flex-wrap items-end gap-2">
              {needMigrate ? (
                <label className="min-w-[12rem] flex-1">
                  <span className="mb-1 block font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                    迁移确认输入
                  </span>
                  <Input
                    value={phrase}
                    onChange={(event) => setPhrase(event.target.value)}
                    placeholder={UPDATE_PHRASE}
                    aria-label={`输入 ${UPDATE_PHRASE} 确认带迁移的更新`}
                    disabled={pending}
                    className="h-9 font-mono text-[13px] uppercase tracking-[0.12em]"
                  />
                </label>
              ) : null}
              <Button
                variant={needMigrate ? "danger" : "primary"}
                size="sm"
                // 铺设日实锤：此处曾写成 `(!needMigrate || !confirmed)`——无迁移时
                // 恒真 → 按钮永久灰。语义应为「带迁移才需要暗号放行；无迁移点击
                // 走 handleApply 的普通 confirm」。mock 恰好全走带迁移分支，测试失明。
                disabled={(needMigrate && !confirmed) || pending || inFlight}
                title={
                  inFlight
                    ? "已有 job 在跑"
                    : needMigrate && !confirmed
                      ? `输入 ${UPDATE_PHRASE} 后才能点`
                      : `更新到 ${check?.latest_version || ""}`
                }
                onClick={handleApply}
              >
                {pending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Rocket className="h-3.5 w-3.5" />
                )}
                {pending ? "提交中" : "开始更新"}
              </Button>
              <Meta>
                {needMigrate
                  ? `输入 ${UPDATE_PHRASE} 后放行 · confirm_migration=true`
                  : "二次确认为普通弹窗 · 失败自动回滚"}
              </Meta>
            </div>
          ) : (
            <p className="text-[12px] leading-relaxed text-muted">
              {checkQuery.isLoading
                ? "正在读版本信息…"
                : "当前已是最新：先点「检查更新」确认，或等 Updater 的 5 分钟 manifest 缓存过期。"}
            </p>
          )}

          {applyMutation.isError ? (
            <p className="flex items-start gap-2 border border-ember/40 bg-ember/10 px-3 py-2.5 text-[12px] leading-relaxed text-ember">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">
                提交被拒：{(applyMutation.error as Error)?.message || "未知错误"}
                {applyMutation.error instanceof ApiError && applyMutation.error.code
                  ? `（${applyMutation.error.code}）`
                  : ""}
              </span>
            </p>
          ) : null}
        </div>
      </Panel>

      {/* ---------------------------- 任务进度 ---------------------------- */}
      {poll ? (
        <Panel>
          <PanelHead
            title="任务进度"
            hint={job?.job_id || poll.job_id || "最近一个 job"}
            icon={History}
            actions={
              <>
                <Meta>
                  {job?.previous.version || "?"} <ArrowRight className="inline h-3 w-3" />{" "}
                  {job?.target.version || check?.latest_version || "?"}
                </Meta>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={statusQuery.isFetching}
                  onClick={() => void statusQuery.refetch()}
                >
                  <RefreshCw
                    className={cn("h-3.5 w-3.5", statusQuery.isFetching && "animate-spin")}
                  />
                  立即刷新
                </Button>
              </>
            }
          />

          <div className="space-y-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Badge
                tone={
                  failed || stalled
                    ? "danger"
                    : rolledBack
                      ? "warning"
                      : healthy
                        ? "success"
                        : "ember"
                }
              >
                {stalled && !job
                  ? "读不到状态"
                  : failed
                    ? "失败"
                    : healthy
                      ? rolledBack
                        ? "已回滚"
                        : "已完成"
                      : state
                        ? stateLabel(state)
                        : "等待首个状态"}
              </Badge>
              <span className="font-display text-[22px] font-bold leading-none text-ink">
                {stalled && !job
                  ? "——"
                  : failed
                    ? "失败"
                    : healthy
                      ? rolledBack
                        ? "已回滚"
                        : "已完成"
                      : state
                        ? stateLabel(state)
                        : "…"}
              </span>
              {job?.updated_at ? (
                <Meta className="ml-auto">更新于 {formatFullDateTime(job.updated_at)}</Meta>
              ) : null}
            </div>

            {state ? (
              <>
                <StateChain state={state} />
                <MiniBar
                  value={
                    ((failed || rolledBack
                      ? STATE_ORDER.length - 1
                      : STATE_ORDER.indexOf(state as (typeof STATE_ORDER)[number])) /
                      (STATE_ORDER.length - 1)) *
                    100
                  }
                  tone={failed || stalled ? "flare" : "ember"}
                />
              </>
            ) : null}

            {failed && failureText ? (
              <p className="flex items-start gap-2 border border-red-500/40 bg-red-500/[0.07] px-3 py-2.5 text-[12px] leading-relaxed text-muted">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                <span>
                  失败分类{" "}
                  <span className="font-mono text-ink">{job?.failure_class}</span>：{failureText}
                </span>
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {job?.job_id ? <Meta>job {job.job_id}</Meta> : null}
              {job?.started_at ? <Meta>开始 {formatFullDateTime(job.started_at)}</Meta> : null}
              {job?.deadline_at ? <Meta>健康窗截止 {formatFullDateTime(job.deadline_at)}</Meta> : null}
              <Meta>
                api <span className="text-ink">{job?.target.api_image || "—"}</span>
              </Meta>
            </div>
          </div>
        </Panel>
      ) : null}

      {/* ---------------------------- 日志 ---------------------------- */}
      {poll ? (
        <LogPanel logs={logs} open={logOpen ?? logAutoOpen} onToggle={setLogOpen} />
      ) : (
        <Panel>
          <PanelHead title="更新日志" hint="还没提交任务" icon={ScrollText} />
          <div className="px-4 py-3">
            <EmptyBlock
              icon={ScrollText}
              title="还没有任务日志"
              hint="提交一次更新后，这里逐行显示 Updater 的操作日志（时间 + level + 内容，最新在底）。"
            />
          </div>
        </Panel>
      )}

      {/* --------------------- 自动更新（波 P50） --------------------- */}
      <Panel>
        <PanelHead
          title="自动更新"
          hint={
            scheduleQuery.data
              ? `每天 ${scheduleQuery.data.time}（北京时间）检查并更新 · 服务器 ${scheduleQuery.data.serverTime}`
              : "到点自动检查最新版本并更新"
          }
          icon={Timer}
        />
        <div className="space-y-3 px-4 py-3">
          <AutoUpdateForm
            schedule={scheduleQuery.data ?? null}
            pending={scheduleQuery.isPending}
            saving={scheduleMutation.isPending}
            onSave={(body) => scheduleMutation.mutate(body)}
          />
          {scheduleQuery.data?.lastResult &&
          ["check-failed", "apply-failed", "busy"].includes(scheduleQuery.data.lastResult.outcome) ? (
            <p className="border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] leading-relaxed text-ink">
              最近一次自动更新没有成功（{scheduleQuery.data.lastResult.outcome}）——已推站内通知，
              详情见下方；修好后今天不会再重试，明天到点照常。
            </p>
          ) : null}
          {scheduleQuery.data?.lastResult ? (
            <p className="border border-line/70 bg-panel-2/40 px-3 py-2 text-[12px] leading-relaxed text-muted">
              最近一次调度 <span className="text-ink">{scheduleQuery.data.lastResult.at}</span> ·{" "}
              <span className="font-mono text-ink">{scheduleQuery.data.lastResult.outcome}</span>
              {scheduleQuery.data.lastResult.version ? (
                <> · 目标 <span className="font-mono text-ink">{scheduleQuery.data.lastResult.version}</span></>
              ) : null}
              {scheduleQuery.data.lastResult.detail ? <> · {scheduleQuery.data.lastResult.detail}</> : null}
            </p>
          ) : null}
          <p className="text-[11px] leading-relaxed text-muted">
            调度器每分钟看一次排程：到点后的第一个 tick 触发，按北京日期每天只跑一次。
            apply 走和手动按钮同一条 Updater 链路——失败有 last_good 回滚兜底，
            api 容器被重建也不影响 job 继续。
          </p>
        </div>
      </Panel>

      {/* --------------------- 更新记录（波 P48） --------------------- */}
      <Panel>
        <PanelHead title="更新记录" hint="手写 changelog · 随每次发布同步 manifest 分支" icon={History} />
        {historyQuery.isPending ? (
          <div className="px-4 py-3 text-[12px] text-muted">加载中…</div>
        ) : historyQuery.isError ? (
          <div className="px-4 py-3 text-[12px] text-warning">
            {(historyQuery.error as Error).message || "加载失败"}
          </div>
        ) : (historyQuery.data?.entries.length ?? 0) === 0 ? (
          <div className="px-4 py-3 text-[12px] text-muted">
            还没有更新记录——docs/CHANGELOG.md 随首次发布同步后出现在这里。
          </div>
        ) : (
          <ChangelogEntries entries={historyQuery.data!.entries} />
        )}
      </Panel>

      <p className="font-mono text-[11px] leading-relaxed text-muted">
        回滚锚点是 /var/lib/apexnexus-updater/last_good.env（Updater 在动手前先写当前两行镜像指针）：
        更新中途失败即恢复它再重建一次，healthy 且 rolled_back=true 就代表退回旧版本而不是升级成功。
        {job?.previous.version ? ` 上一次的好版本是 ${job.previous.version}。` : ""}
      </p>
    </div>
  );
}