/**
 * 选手管理中的资料审核面板。
 *
 * 界面与样式以这一份为准：工具条（审核状态 / 搜索本页 / 刷新队列 / 待审计数）、
 * 队列表（选手 / EA ID / QQ / 截图 / 缺失项 / 状态 / 提交时间 / 盾形操作）、
 * 上一页下一页翻页、通过 / 驳回 / 要求补充三个弹窗、截图对比与大图缩放。
 */
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  ImageOff,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  ShieldX,
  TriangleAlert,
  X,
  ZoomIn,
} from "lucide-react";
import { toast } from "sonner";

import { TeamLogo } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { api, qk } from "@/lib/api";
import { formatDateTime, thumbUrl } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { RankTier, VerifyStatus } from "@/lib/types";
import type { AdminUserRow } from "../pages/Users";

import {
  EmptyBlock,
  ErrorBlock,
  Meta,
  Panel,
  SkeletonRows,
  TD,
  TH,
  THead,
  TR,
  TableWrap,
  Toolbar,
  ToolbarField,
} from "./AdminKit";
import { VERIFY_FILTERS, VerifyBadge, verifyStatusOf } from "./verifyStatus";
import { OverstatClaimInfo, useOverstatClaims } from "./OverstatClaims";
import { PlayerOverstatAccounts } from "./PlayerOverstatAccounts";
import { refreshElo } from "./elo/shared";
/**
 * 后台 /admin/player-verifications 的行字段。
 *
 * 字段全按可选处理：队列是「历史数据 + 新数据」混在一起的地方，
 * 一条缺 QQ 缺截图的老记录不应该让整张表渲染失败。
 */
export interface PlayerVerificationRow {
  id: string;
  username: string;
  nickname?: string;
  qq?: string;
  eaId?: string;
  rankTier?: RankTier | "";
  rankTierLabel?: string;
  rankScreenshotUrl?: string;
  historyRankScreenshotUrl?: string;
  avatarUrl?: string;
  verifyStatus?: VerifyStatus;
  verifyNote?: string;
  /** 选手提交时写给审核员的备注（波 P34 拆列），审核弹窗资料区展示。 */
  verifyRequestNote?: string;
  /** 后端现算的「现在还缺哪些必填项」，比只看状态更能反映能不能通过。 */
  missingFields?: string[];
  /** 通过资料时没绑上的 Overstat 账号和原因，只有审核那一次的回包带。 */
  overstatProblems?: string[];
  createdAt?: string;
  updatedAt?: string;
}

/** 一屏 50 条：与后端 playerVerifyListDefault 一致，翻页时行为可预期。 */
const VERIFY_PAGE_SIZE = 50;

/** 备注上限与后端 playerVerifyNoteMax 对齐，超了后端会 400。 */
const VERIFY_NOTE_MAX = 300;

function displayNameOf(row: PlayerVerificationRow): string {
  return (row.nickname ?? "").trim() || row.username;
}

/** 截图缩略图：没图时给一个「缺」占位，别让整格空着让人以为是加载失败。 */
export function ScreenshotThumb({
  src,
  label,
  onOpen,
}: {
  src?: string;
  label: string;
  onOpen: () => void;
}) {
  const url = (src ?? "").trim();
  if (!url) {
    return (
      <span
        className="flex h-9 w-12 shrink-0 flex-col items-center justify-center gap-0.5 border border-dashed border-line text-[10px] text-muted/70"
        title={`${label}未上传`}
      >
        <ImageOff className="h-3 w-3" />
        缺
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`查看${label}`}
      aria-label={`查看${label}`}
      className="group h-9 w-12 shrink-0 overflow-hidden border border-line bg-void/60 transition-colors hover:border-ember/60 focus-visible:border-ember focus-visible:outline-none"
    >
      <img
        src={thumbUrl(url)}
        alt={`${label}缩略图`}
        loading="lazy"
        onError={(event) => {
          // 缩略图文件不在（转化中途 / 外链误判）就回退全图，不裂格。
          const el = event.currentTarget;
          if (el.dataset.thumbFallback !== url) {
            el.dataset.thumbFallback = url;
            el.src = url;
          }
        }}
        className="h-full w-full object-cover opacity-80 transition-opacity group-hover:opacity-100"
      />
    </button>
  );
}

/** 打开大图时看的是一张哪来的截图（列表缩略图与审核弹窗共用这一份形状）。 */
export interface ShotPreview {
  src: string;
  title: string;
}

/**
 * 缩放档位：1x 看整张，2x 看段位数字。只给三档 —— 手机截图再放大就只剩马赛克。
 * 循环切换（1 → 1.5 → 2 → 1），一个按钮就能满足「看得清」这个唯一目的。
 */
const ZOOM_STEPS = [1, 1.5, 2] as const;
type ZoomStep = (typeof ZOOM_STEPS)[number];

/**
 * 截图放大层：点开一张后可在 1x / 1.5x / 2x 之间切换。
 *
 * 为什么要 createPortal：审核弹窗自带 animate-rise（transform）动画，
 * 直接写 fixed 会被那个 transform 关进弹窗里裁掉，大图就看不全了。
 * Esc 走 capture 阶段并 stopPropagation：否则按下 Esc 会把下面的审核弹窗一起关掉，
 * 运营刚放大的那张图连「关掉大图」这一步都没有就消失了。
 */
export function ScreenshotZoom({ image, onClose }: { image: ShotPreview | null; onClose: () => void }) {
  const [scale, setScale] = useState<ZoomStep>(1);

  // 换图重置缩放：上一张调到 2x，换一张仍放大着就看不到新图的整体。
  useEffect(() => {
    if (image) setScale(1);
  }, [image?.src]);

  useEffect(() => {
    if (!image) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [image, onClose]);

  if (!image) return null;

  const cycleZoom = () =>
    setScale((prev) => ZOOM_STEPS[(ZOOM_STEPS.indexOf(prev) + 1) % ZOOM_STEPS.length]);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col bg-void/92 backdrop-blur-sm [[data-mode=light]_&]:bg-ink/80">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-panel/95 px-3 py-2">
        <span className="min-w-0 truncate font-display text-[13px] font-semibold tracking-[0.06em] text-ink">
          {image.title}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            className="h-8 gap-1 px-2.5"
            onClick={cycleZoom}
            title="切换缩放 1x / 1.5x / 2x"
          >
            <ZoomIn className="h-3.5 w-3.5" />
            {scale}x
          </Button>
          <a
            href={image.src}
            target="_blank"
            rel="noreferrer"
            className="flex h-8 items-center border border-line px-2.5 font-display text-[12px] font-semibold uppercase tracking-[0.16em] text-ink transition-colors hover:border-ember/60 hover:text-ember"
          >
            打开原图
          </a>
          <Button variant="ghost" size="sm" className="h-8 px-2.5" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
            关闭
          </Button>
        </div>
      </div>

      {/* 点空白处关闭；点图片本身不关，放大后还要能对着图看 */}
      <div
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
        className="min-h-0 flex-1 overflow-auto p-3"
      >
        {/* 用宽度而不是 transform 放大：变换不会撑开布局，滚动条就不会出现，放大后看不到边角 */}
        <img
          src={image.src}
          alt={image.title}
          style={{ width: `${scale * 100}%` }}
          className="block h-auto max-w-none border border-line/60 bg-void/60"
        />
      </div>
    </div>,
    document.body,
  );
}

/**
 * 两张截图并排对比：上赛季排位 vs 历史段位，一屏就能看出段位是否对得上。
 *
 * 小屏（<sm）改成上下堆叠：并排时每张只剩半屏宽，手机截图里的段位字直接糊成一片。
 * 缺图的那一格给「未上传」占位，而不是留一块空白让人以为是加载失败。
 */
function ScreenshotCompare({
  row,
  name,
  onZoom,
}: {
  row: PlayerVerificationRow;
  name: string;
  onZoom: (image: ShotPreview) => void;
}) {
  const shots: { src: string; title: string; label: string }[] = [
    {
      src: (row.rankScreenshotUrl ?? "").trim(),
      title: `${name} · 上赛季排位截图`,
      label: "上赛季排位",
    },
    {
      src: (row.historyRankScreenshotUrl ?? "").trim(),
      title: `${name} · 历史段位截图`,
      label: "历史段位",
    },
  ];

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {shots.map((shot) => (
        <figure key={shot.label} className="border border-line bg-void/40">
          <div className="flex items-center justify-between gap-2 border-b border-line/60 px-2.5 py-1.5">
            <figcaption className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
              {shot.label}
            </figcaption>
            {shot.src ? (
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted/60">
                点击放大
              </span>
            ) : null}
          </div>
          {shot.src ? (
            <button
              type="button"
              onClick={() => onZoom({ src: shot.src, title: shot.title })}
              aria-label={`放大${shot.label}截图`}
              className="group block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
            >
              <img
                src={shot.src}
                alt={shot.title}
                loading="lazy"
                className="h-44 w-full bg-void/60 object-contain transition-opacity group-hover:opacity-90 sm:h-52"
              />
            </button>
          ) : (
            <div className="flex h-44 w-full flex-col items-center justify-center gap-1 text-[11px] text-muted/70 sm:h-52">
              <ImageOff className="h-4 w-4" />
              未上传
            </div>
          )}
        </figure>
      ))}
    </div>
  );
}

/**
 * 用户名点开的快捷 dossier：头像 + 行内全字段 + 最高段位 + 两张上传截图。
 *
 * 截图按 userId 现拉审核队列（view 的 id 就是 userId），复核的人不用
 * 再去审核面板翻页找人；点图放大走现成的 ScreenshotZoom。
 */
export function UserQuickDialog({
  user,
  canManageUsers,
  canManageElo,
  open,
  onOpenChange,
  onEdit,
}: {
  user: AdminUserRow | null;
  canManageUsers: boolean;
  canManageElo: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: (user: AdminUserRow) => void;
}) {
  const [zoom, setZoom] = useState<ShotPreview | null>(null);
  const verifyQuery = useQuery({
    queryKey: qk.admin("player-verifications", `quick|${user?.id ?? ""}`),
    queryFn: () =>
      api.get<{ items: PlayerVerificationRow[] }>(
        `/admin/player-verifications?userId=${encodeURIComponent(user?.id ?? "")}&limit=1`,
      ),
    enabled: open && canManageUsers && Boolean(user?.id),
  });
  const verify = verifyQuery.data?.items?.[0] ?? null;

  const shots: { src: string; title: string; label: string }[] = [
    {
      src: (verify?.rankScreenshotUrl ?? "").trim(),
      title: `${user?.username ?? ""} · 上赛季排位截图`,
      label: "上赛季排位",
    },
    {
      src: (verify?.historyRankScreenshotUrl ?? "").trim(),
      title: `${user?.username ?? ""} · 历史段位截图`,
      label: "历史段位",
    },
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="选手档案"
      description={user ? `${user.username} · ${user.id.slice(0, 8)}` : undefined}
      className="max-w-2xl"
      footer={
        <Button type="button" variant="ghost" size="sm" disabled={!user} onClick={() => user && onEdit(user)}>
          编辑资料
        </Button>
      }
    >
      {user ? (
        <div className="space-y-4">
          <div className="flex items-start gap-4 border border-line/70 bg-void/30 p-3">
            <TeamLogo src={user.avatarUrl} name={user.username} size="lg" />
            <dl className="grid min-w-0 flex-1 gap-x-4 gap-y-1 text-[12px]">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">邮箱</dt>
                <dd className="min-w-0 truncate text-ink">{user.email || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">EA ID</dt>
                <dd className="min-w-0 truncate text-ink">{user.eaId || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">战队</dt>
                <dd className="min-w-0 truncate text-ink">
                  {user.teamName ? `${user.teamName}${user.teamTag ? ` · ${user.teamTag}` : ""}` : "自由人"}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">当前段位</dt>
                <dd className="min-w-0 truncate text-ink">{user.rankTierLabel || user.rankTier || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">最高段位</dt>
                <dd className="min-w-0 truncate text-ink">{user.bestRankTierLabel || user.bestRankTier || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">注册</dt>
                <dd className="min-w-0 truncate text-ink">{user.createdAt?.slice(0, 10) || "——"}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">最近登录</dt>
                <dd className="min-w-0 truncate text-ink">
                  {user.lastLoginAt ? String(user.lastLoginAt).slice(0, 10) : "——"}
                </dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">状态</dt>
                <dd className="min-w-0 truncate text-ink">{user.status === "suspended" ? "停用" : "正常"}</dd>
              </div>
            </dl>
          </div>
          {user.bio ? (
            <p className="border border-line/60 bg-void/20 p-3 text-[12px] leading-relaxed text-muted">{user.bio}</p>
          ) : null}
          {open && canManageUsers && canManageElo && (
            <PlayerOverstatAccounts key={user.id} userId={user.id} username={user.username} />
          )}
          {canManageUsers && <div className="grid gap-2 sm:grid-cols-2">
            {shots.map((shot) => (
              <figure key={shot.label} className="border border-line bg-void/40">
                <div className="flex items-center justify-between gap-2 border-b border-line/60 px-2.5 py-1.5">
                  <figcaption className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">
                    {shot.label}
                  </figcaption>
                  {shot.src ? (
                    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted/60">点击放大</span>
                  ) : null}
                </div>
                {shot.src ? (
                  <button
                    type="button"
                    onClick={() => setZoom({ src: shot.src, title: shot.title })}
                    aria-label={`放大${shot.label}截图`}
                    className="group block w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ember/40"
                  >
                    <img
                      src={shot.src}
                      alt={shot.title}
                      loading="lazy"
                      className="h-44 w-full bg-void/60 object-contain transition-opacity group-hover:opacity-90 sm:h-52"
                    />
                  </button>
                ) : (
                  <div className="flex h-44 w-full flex-col items-center justify-center gap-1 text-[11px] text-muted/70 sm:h-52">
                    <ImageOff className="h-4 w-4" />
                    未上传
                  </div>
                )}
              </figure>
            ))}
          </div>}
          {canManageUsers && <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
            <span className="font-mono uppercase tracking-[0.16em]">资料审核</span>
            {verify ? (
              <VerifyBadge status={verifyStatusOf(verify)} />
            ) : (
              <span className="text-muted/70">未提交 / 无记录</span>
            )}
            {verify?.verifyNote ? <span className="min-w-0 truncate">· {verify.verifyNote}</span> : null}
          </div>}
          {verify?.verifyRequestNote ? <div className="mt-2 border border-line/70 bg-void/30 px-3 py-2 text-[12px] leading-relaxed text-muted">
            <span className="font-mono uppercase tracking-[0.16em] text-ember/70">选手备注</span>
            <span className="ml-2">{verify.verifyRequestNote}</span>
          </div> : null}
        </div>
      ) : null}
      {canManageUsers && <ScreenshotZoom image={zoom} onClose={() => setZoom(null)} />}
    </Dialog>
  );
}

/** 通过 / 驳回一名选手的资料：驳回必须写理由（会原样进站内通知）。 */
function ReviewPlayerDialog({
  row,
  canManageElo,
  decision,
  onOpenChange,
}: {
  row: PlayerVerificationRow | null;
  canManageElo: boolean;
  decision: "approved" | "rejected" | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  // 点开大图的那一张；与备注一起在每次打开时清空，免得把上一个人的截图带到下一个人身上。
  const [shot, setShot] = useState<ShotPreview | null>(null);

  const approve = decision === "approved";
  const open = Boolean(row && decision);

  useEffect(() => {
    if (!open) return;
    setNote("");
    setShot(null);
  }, [open, row?.id, decision]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; status: "approved" | "rejected"; note: string }) =>
      api.patch<PlayerVerificationRow>(`/admin/player-verifications/${vars.id}`, {
        status: vars.status,
        note: vars.note,
      }),
    onSuccess: (saved, vars) => {
      if (vars.status === "approved" && claims.length > 0) refreshElo(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["admin", "overstat-claims"] });
      if (saved.overstatProblems?.length) {
        toast.error(`Overstat 账号没绑上：${saved.overstatProblems.join("；")}`);
      }
      toast.success(
        vars.status === "approved"
          ? `${row ? displayNameOf(row) : "该选手"} 的资料已通过`
          : `${row ? displayNameOf(row) : "该选手"} 的资料已驳回，理由已发出`,
      );
      // 前缀失效：列表按「状态 + offset」分键，这里一次刷掉全部页；顺手刷用户表与待审计数。
      void queryClient.invalidateQueries({ queryKey: ["admin", "player-verifications"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "todos"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "审核失败");
    },
  });

  const pending = mutation.isPending;
  const noteOk = approve || note.trim().length > 0;
  const missing = row?.missingFields ?? [];
  const claims = useOverstatClaims(open && canManageElo).filter((claim) => claim.userId === row?.id);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={approve ? "通过选手资料" : "驳回选手资料"}
      description={row ? `${displayNameOf(row)} · ${row.username}` : undefined}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant={approve ? "primary" : "danger"}
            type="button"
            disabled={pending || !row || !decision || !noteOk}
            onClick={() => {
              if (!row || !decision) return;
              mutation.mutate({ id: row.id, status: decision, note: note.trim() });
            }}
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : approve ? (
              <ShieldCheck className="h-4 w-4" />
            ) : (
              <ShieldX className="h-4 w-4" />
            )}
            {pending ? "提交中" : approve ? "确认通过" : "确认驳回"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={row?.avatarUrl} name={row ? displayNameOf(row) : "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {row ? displayNameOf(row) : "——"}
              <span className="ml-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                {row?.username ?? ""}
              </span>
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              EA {row?.eaId || "——"} · QQ {row?.qq || "——"}
            </div>
          </div>
        </div>

        {row?.verifyRequestNote ? (
          <div className="border border-line/70 bg-panel-2/40 px-4 py-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-ember/70">选手备注</div>
            <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink/80">{row.verifyRequestNote}</p>
          </div>
        ) : null}

        {/* 两张截图并排：上赛季排位和历史段位放一起，一眼看清选手水平 */}
        {row ? (
          <ScreenshotCompare row={row} name={displayNameOf(row)} onZoom={setShot} />
        ) : null}

        {claims.length > 0 ? (
          <div className="border border-line/70 bg-panel-2/40 px-4 py-3">
            <div className="text-[13px] font-semibold text-ink">
              Overstat 账号{approve ? "（通过资料时一起绑定）" : ""}
            </div>
            <ul className="mt-2 space-y-2">
              {claims.map((claim) => (
                <li key={claim.id}>
                  <OverstatClaimInfo claim={claim} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {approve ? (
          <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
            通过后这名选手可以建队并报名社区赛，他会收到一条通过通知。
          </p>
        ) : (
          <p className="border border-line/70 bg-panel-2/40 px-4 py-2.5 text-[12px] leading-relaxed text-muted">
            驳回后选手仍可改资料重新提交，但看不到驳回理由就只会反复提交同一份不合格资料。
          </p>
        )}

        {!approve && missing.length > 0 ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>这条资料目前还缺：{missing.join("、")}。要让他补齐，请把缺项写进下面的理由。</span>
          </p>
        ) : null}

        <Field>
          <Label htmlFor="pv-note">审核备注{approve ? "（可选）" : "（必填）"}</Label>
          <Textarea
            id="pv-note"
            value={note}
            maxLength={VERIFY_NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder={
              approve ? "例如：EA ID 与截图一致，段位已核对。" : "例如：段位截图模糊、看不清段位，请重传原图。"
            }
            className="min-h-20 text-[13px]"
          />
          <div className="mt-1 flex justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <span>会随站内通知一并发给选手</span>
            <span className="tabular-nums">
              {note.trim().length}/{VERIFY_NOTE_MAX}
            </span>
          </div>
        </Field>
      </div>

      {/* 大图挂在审核弹窗之上（portal + z-60）：先看细节，关掉再回到这条资料 */}
      <ScreenshotZoom image={shot} onClose={() => setShot(null)} />
    </Dialog>
  );
}

/**
 * 要求补充资料：只写一条备注并提交 action:"request_info"。
 *
 * 为什么不复用通过 / 驳回弹窗：那个弹窗的按钮语义是「改状态」，
 * 而「要求补充」通常不改状态，只是给选手发一条站内通知，让他补截图 / 补缺项；
 * 混在同一个弹窗里，运营很容易顺手点成驳回 —— 选手看到的是「被驳回」而不是「请补材料」。
 */
/**
 * 旧备注回看块：只读展示 + 复制 + 可选填入输入框。
 * 「要求补充」会用新备注顶掉旧备注，没有回看点的话运营连旧话术都抄不了；
 * 这里把 row.verifyNote 原样摆出来，复制走 clipboard API，非安全上下文退 execCommand。
 */
export function PrevNoteBlock({
  label = "上一次备注",
  note,
  onFill,
}: {
  label?: string;
  note: string;
  onFill?: (value: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  if (!note.trim()) return null;
  const copy = async () => {
    const text = note.trim();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="border border-line/50 bg-panel-2/30 px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{label}</span>
        <span className="flex items-center gap-1">
          {onFill ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => onFill(note.trim())}>
              填入
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="ghost" onClick={() => void copy()}>
            {copied ? "已复制" : "复制"}
          </Button>
        </span>
      </div>
      <p className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink/80">
        {note.trim()}
      </p>
    </div>
  );
}

function RequestInfoDialog({
  row,
  onOpenChange,
}: {
  row: PlayerVerificationRow | null;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const open = Boolean(row);

  useEffect(() => {
    if (!open) return;
    // 换一个人必须清空：上一条的补充要求不能发给下一条。
    setNote("");
  }, [open, row?.id]);

  const mutation = useMutation({
    mutationFn: (vars: { id: string; note: string }) =>
      api.patch<PlayerVerificationRow>(`/admin/player-verifications/${vars.id}`, {
        action: "request_info",
        note: vars.note,
      }),
    onSuccess: () => {
      toast.success(`${row ? displayNameOf(row) : "该选手"} 已被要求补充资料`, {
        description: "备注会作为站内通知发给选手，列表里会显示最近一条备注。",
      });
      // 队列按「状态 + offset」分键，这里整前缀失效；顺手刷用户表与待审计数。
      void queryClient.invalidateQueries({ queryKey: ["admin", "player-verifications"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "todos"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error((error as Error).message || "要求补充失败");
    },
  });

  const pending = mutation.isPending;
  const trimmed = note.trim();
  const noteOk = trimmed.length > 0;
  const missing = row?.missingFields ?? [];
  const name = row ? displayNameOf(row) : "该选手";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="要求补充资料"
      description={row ? `${name} · ${row.username}` : undefined}
      className="max-w-lg"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="ion"
            type="button"
            disabled={pending || !row || !noteOk}
            onClick={() => {
              if (!row || !noteOk) return;
              mutation.mutate({ id: row.id, note: trimmed });
            }}
          >
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <MessageSquarePlus className="h-4 w-4" />
            )}
            {pending ? "发送中" : "发送补充要求"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 border border-line bg-void/40 px-3 py-2.5">
          <TeamLogo src={row?.avatarUrl} name={row ? displayNameOf(row) : "?"} size="sm" />
          <div className="min-w-0">
            <div className="truncate font-display text-[14px] font-semibold text-ink">
              {name}
              <span className="ml-2 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                {row?.username ?? ""}
              </span>
            </div>
            <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              EA {row?.eaId || "——"} · QQ {row?.qq || "——"}
            </div>
          </div>
        </div>

        {row?.verifyRequestNote ? (
          <div className="border border-line/70 bg-panel-2/40 px-4 py-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-ember/70">选手备注</div>
            <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink/80">{row.verifyRequestNote}</p>
          </div>
        ) : null}

        {missing.length > 0 ? (
          <p className="flex items-start gap-2 border border-warning/40 bg-warning/10 px-3 py-2.5 text-[12px] leading-relaxed text-warning">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              目前还缺：{missing.join("、")}。建议在备注里点名要补哪一项，选手才知道要重传什么。
            </span>
          </p>
        ) : (
          <p className="border border-line/70 bg-panel-2/40 px-3 py-2.5 text-[12px] leading-relaxed text-muted">
            资料已齐全，但截图 / EA ID 仍需人工核对时也可以发这条要求：
            选手会收到站内通知，可改完再提交。
          </p>
        )}

        <PrevNoteBlock note={row?.verifyNote ?? ""} onFill={setNote} />

        <Field>
          <Label htmlFor="pv-request-note">
            补充说明 <span className="text-ember">*</span>
          </Label>
          <Textarea
            id="pv-request-note"
            value={note}
            maxLength={VERIFY_NOTE_MAX}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例如：段位截图看不清段位数字，请重传原图；另补一张历史段位截图。"
            className="min-h-20 text-[13px]"
          />
          <div className="mt-1 flex justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            <span>必填 · 会随站内通知发给选手</span>
            <span className="tabular-nums">
              {trimmed.length}/{VERIFY_NOTE_MAX}
            </span>
          </div>
        </Field>

      </div>
    </Dialog>
  );
}

/**
 * 选手审核队列：一排就是一个人、两张截图、一句「还缺什么」。
 *
 * 为什么单独做成组件而不是塞进 Users()：它有自己的分页与筛选状态，
 * 与用户表的 keyword / 角色筛选完全无关；混在一个组件里会让两套筛选互相重置。
 */
export function PlayerVerificationPanel({
  pendingCount,
  canManageElo = false,
  bulk = false,
}: {
  pendingCount: number;
  canManageElo?: boolean;
  /** 允许勾选多名选手一起审核。 */
  bulk?: boolean;
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkAction, setBulkAction] = useState<"approved" | "rejected" | "request_info" | null>(null);
  const [bulkNote, setBulkNote] = useState("");
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [reviewing, setReviewing] = useState<{
    row: PlayerVerificationRow;
    decision: "approved" | "rejected";
  } | null>(null);
  // 「要求补充」单独一个弹窗：它与通过 / 驳回不是同一件事，混在一个状态里容易点错。
  const [requesting, setRequesting] = useState<PlayerVerificationRow | null>(null);
  const [preview, setPreview] = useState<ShotPreview | null>(null);

  // 波 P103.1：关键词进服务端 q 参数（此前只在本页过滤——队列接口没有 q，
  // 队长在别的页就「找不到」）。debounce 300ms 不变，keyword 变化回第一页。
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // 换状态或换关键词必须回到第一页：offset 留着的话会拿到「新过滤下的第 N 页」，
  // 而那个结果集可能根本不到 N 页，运营看到的是空表。
  useEffect(() => {
    setOffset(0);
    setSelected([]);
  }, [statusFilter, keyword]);

  const listQuery = useQuery({
    queryKey: qk.admin("player-verifications", `${statusFilter}|${keyword}|${offset}`),
    queryFn: () =>
      api.get<{ items: PlayerVerificationRow[]; total: number }>(
        `/admin/player-verifications?status=${encodeURIComponent(statusFilter)}&limit=${VERIFY_PAGE_SIZE}&offset=${offset}${keyword ? `&q=${encodeURIComponent(keyword)}` : ""}`,
      ),
    placeholderData: keepPreviousData,
  });

  const rows = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;

  const filtered = useMemo(() => {
    if (!keyword) return rows;
    // 波 P103.1：keyword 不再预先 toLowerCase（服务端大小写不敏感），
    // 本地二次收窄时自己压小写。
    const kw = keyword.toLowerCase();
    return rows.filter((row) =>
      [displayNameOf(row), row.username, row.eaId, row.qq]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(kw),
    );
  }, [rows, keyword]);

  const page = Math.floor(offset / VERIFY_PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / VERIFY_PAGE_SIZE));
  const hasPrev = offset > 0;
  const hasNext = offset + VERIFY_PAGE_SIZE < total;

  const selectedNotes = useMemo(
    () =>
      rows
        .filter((row) => selected.includes(row.id) && (row.verifyNote ?? "").trim())
        .slice(0, 6)
        .map((row) => ({ id: row.id, name: displayNameOf(row), note: (row.verifyNote ?? "").trim() })),
    [rows, selected],
  );

  // 批量：顺序循环单条 PATCH，失败逐条收集（与战队批量同口径）。
  const runBulk = useMutation({
    mutationFn: async () => {
      const failed: string[] = [];
      for (const id of selected) {
        try {
          const body =
            bulkAction === "request_info"
              ? { action: "request_info", note: bulkNote }
              : { status: bulkAction === "approved" ? "approved" : "rejected", note: bulkNote };
          await api.patch(`/admin/player-verifications/${id}`, body);
        } catch {
          failed.push(id);
        }
      }
      return { total: selected.length, failed: failed.length };
    },
    onSuccess: (result) => {
      setSelected([]);
      setBulkAction(null);
      setBulkNote("");
      void queryClient.invalidateQueries({ queryKey: ["admin", "player-verifications"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "todos"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "overstat-claims"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      const ok = result.total - result.failed;
      if (result.failed === 0) toast.success(`批量完成：${ok} 条`);
      else toast.warning(`完成 ${ok} 条，失败 ${result.failed} 条`);
    },
  });

  return (
    <>
      <Panel>
        <Toolbar>
          <ToolbarField label="审核状态" htmlFor="pv-status" className="w-32">
            <Select
              id="pv-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-9 text-[13px]"
            >
              {VERIFY_FILTERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          <ToolbarField label="搜索" htmlFor="pv-search" className="min-w-[12rem] flex-1 sm:max-w-sm">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
              <Input
                id="pv-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="昵称 / 用户名 / EA ID / QQ"
                aria-label="搜索审核队列"
                className="h-9 pl-8 text-[13px]"
              />
            </div>
          </ToolbarField>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void listQuery.refetch()}
            disabled={listQuery.isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", listQuery.isFetching && "animate-spin")} />
            刷新队列
          </Button>

          <Meta className="ml-auto">
            待审 <span className="text-ink">{pendingCount}</span> ·{" "}
            {keyword ? "命中" : "本页"} <span className="text-ink">{filtered.length}</span>
            {keyword ? ` / 共 ${total}` : ""}
          </Meta>
        </Toolbar>

        {bulk && selected.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-line/40 px-4 py-2">
            <span className="text-xs tabular-nums text-muted">已选 {selected.length} 项</span>
            <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulkAction("approved")}>
              <ShieldCheck className="mr-1 h-3.5 w-3.5 text-success" />
              通过
            </Button>
            <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulkAction("rejected")}>
              <ShieldX className="mr-1 h-3.5 w-3.5 text-danger" />
              拒绝
            </Button>
            <Button size="sm" variant="outline" disabled={runBulk.isPending} onClick={() => setBulkAction("request_info")}>
              <MessageSquarePlus className="mr-1 h-3.5 w-3.5" />
              要求补充
            </Button>
          </div>
        ) : null}

        {listQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="审核队列加载失败"
              message={(listQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void listQuery.refetch()}
            />
          </div>
        ) : null}

        {listQuery.isLoading ? (
          <SkeletonRows rows={8} />
        ) : filtered.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={ClipboardCheck}
              title={
                keyword
                  ? "没有匹配的选手"
                  : statusFilter === "pending"
                    ? "待审核队列是空的"
                    : "这个状态下没有记录"
              }
              hint={
                keyword
                  ? "服务端搜了用户名/邮箱/EA ID/昵称/QQ 五个字段；换个关键词或审核状态再试。"
                  : statusFilter === "pending"
                    ? "玩家在「个人资料」里提交审核后，条目会出现在这里。"
                    : "换个审核状态看看，或切到「全部」。"
              }
              action={
                keyword ? (
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>
                    清掉关键词
                  </Button>
                ) : statusFilter !== "all" ? (
                  <Button size="sm" variant="outline" onClick={() => setStatusFilter("all")}>
                    看全部
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <TableWrap minWidth="min-w-[1240px]">
            <THead>
              {bulk ? (
                <TH className="w-8">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && filtered.every((row) => selected.includes(row.id))}
                    onChange={(event) =>
                      setSelected(event.target.checked ? filtered.map((row) => row.id) : [])
                    }
                    aria-label="选择本页全部"
                    className="h-3.5 w-3.5 cursor-pointer accent-ember"
                  />
                </TH>
              ) : null}
              <TH className="w-[16%]">选手</TH>
              <TH className="w-[8rem]">EA ID</TH>
              <TH className="w-[7rem]">QQ</TH>
              <TH className="w-[9rem]">截图</TH>
              <TH className="w-[11rem]">缺失项</TH>
              <TH className="w-[12rem]">状态</TH>
              <TH className="w-[8.5rem] max-[1365px]:hidden">提交时间</TH>
              <TH className="w-[11rem] text-right">操作</TH>
            </THead>
            <tbody>
              {filtered.map((row) => {
                const status = verifyStatusOf(row);
                const missing = row.missingFields ?? [];
                const name = displayNameOf(row);
                return (
                  <TR key={row.id}>
                    {bulk ? (
                      <TD>
                        <input
                          type="checkbox"
                          checked={selected.includes(row.id)}
                          onChange={(event) =>
                            setSelected((prev) =>
                              event.target.checked ? [...prev, row.id] : prev.filter((id) => id !== row.id),
                            )
                          }
                          aria-label={`选择 ${name}`}
                          className="h-3.5 w-3.5 cursor-pointer accent-ember"
                        />
                      </TD>
                    ) : null}
                    <TD>
                      <div className="flex items-center gap-2">
                        <TeamLogo src={row.avatarUrl} name={name} size="xs" />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">{name}</div>
                          <div className="truncate font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
                            {row.username}
                          </div>
                        </div>
                      </div>
                    </TD>
                    <TD className="max-w-[9rem] truncate font-mono text-[12px] text-muted">
                      {row.eaId || "——"}
                    </TD>
                    <TD className="max-w-[8rem] truncate font-mono text-[12px] text-muted">
                      {row.qq || "——"}
                    </TD>
                    <TD>
                      <div className="flex items-center gap-1.5">
                        <ScreenshotThumb
                          src={row.rankScreenshotUrl}
                          label="上赛季排位截图"
                          onOpen={() =>
                            setPreview({
                              src: (row.rankScreenshotUrl ?? "").trim(),
                              title: `${name} · 上赛季排位截图`,
                            })
                          }
                        />
                        <ScreenshotThumb
                          src={row.historyRankScreenshotUrl}
                          label="历史段位截图"
                          onOpen={() =>
                            setPreview({
                              src: (row.historyRankScreenshotUrl ?? "").trim(),
                              title: `${name} · 历史段位截图`,
                            })
                          }
                        />
                      </div>
                    </TD>
                    <TD>
                      {missing.length === 0 ? (
                        <Badge tone="success">齐全</Badge>
                      ) : (
                        <div
                          className="max-w-[10rem] truncate text-[12px] text-ember"
                          title={`还缺：${missing.join("、")}`}
                        >
                          还缺 {missing.length} 项：{missing.join("、")}
                        </div>
                      )}
                    </TD>
                    <TD>
                      <VerifyBadge status={status} />
                      {row.verifyNote?.trim() ? (
                        <div
                          className="mt-1 max-w-[11rem] truncate text-[11px] text-muted"
                          title={`最近备注：${row.verifyNote.trim()}`}
                        >
                          最近备注：{row.verifyNote.trim()}
                        </div>
                      ) : null}
                    </TD>
                    <TD className="whitespace-nowrap font-mono text-[12px] tabular-nums text-muted max-[1365px]:hidden">
                      {formatDateTime(row.createdAt)}
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-0.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(
                            "h-8 gap-1 px-2 text-[12px]",
                            status === "pending" ? "text-ion hover:bg-ion/10" : "text-muted/50",
                          )}
                          title={
                            status === "pending"
                              ? `要求 ${name} 补充资料（备注必填）`
                              : status === "approved"
                                ? "已通过审核，不能再要求补充"
                                : status === "rejected"
                                  ? "已驳回，等本人重新提交后再要求补充"
                                  : "还没提交资料审核"
                          }
                          aria-label={`要求 ${name} 补充资料`}
                          disabled={status !== "pending"}
                          onClick={() => setRequesting(row)}
                        >
                          <MessageSquarePlus className="h-3.5 w-3.5" />
                          要求补充
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            "h-8 w-8",
                            status === "approved" ? "text-muted/50" : "text-success hover:bg-success/10",
                          )}
                          title={status === "approved" ? "已经是已通过状态" : `通过 ${name} 的资料`}
                          aria-label={`通过 ${name} 的资料`}
                          disabled={status === "approved"}
                          onClick={() => setReviewing({ row, decision: "approved" })}
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn(
                            "h-8 w-8",
                            status === "rejected" ? "text-muted/50" : "text-ember hover:bg-ember/10",
                          )}
                          title={status === "rejected" ? "已经是已驳回状态" : `驳回 ${name} 的资料`}
                          aria-label={`驳回 ${name} 的资料`}
                          disabled={status === "rejected"}
                          onClick={() => setReviewing({ row, decision: "rejected" })}
                        >
                          <ShieldX className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            点击截图查看原图。要求补充时，请写明需要补交的资料。
          </Meta>
          <div className="flex items-center gap-1.5">
            <Meta className="tabular-nums">
              第 {page} / {pageCount} 页 · 共 {total} 条
              {filtered.length !== rows.length ? ` · 本页筛出 ${filtered.length}` : ""}
            </Meta>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              disabled={!hasPrev || listQuery.isFetching}
              onClick={() => setOffset((current) => Math.max(0, current - VERIFY_PAGE_SIZE))}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              上一页
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              disabled={!hasNext || listQuery.isFetching}
              onClick={() => setOffset((current) => current + VERIFY_PAGE_SIZE)}
            >
              下一页
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </Panel>

      <ReviewPlayerDialog
        row={reviewing?.row ?? null}
        canManageElo={canManageElo}
        decision={reviewing?.decision ?? null}
        onOpenChange={(open) => {
          if (!open) setReviewing(null);
        }}
      />

      {bulk ? (
        <Dialog
          open={bulkAction !== null}
          onOpenChange={(open) => {
            if (!open) {
              setBulkAction(null);
              setBulkNote("");
            }
          }}
          title={
            bulkAction === "approved"
              ? `批量通过（${selected.length}）`
              : bulkAction === "rejected"
                ? `批量拒绝（${selected.length}）`
                : `批量要求补充（${selected.length}）`
          }
          description="备注会原样进站内通知；要求补充必须写理由。"
          className="max-w-lg"
        >
          <div className="space-y-4">
            {selectedNotes.length > 0 ? (
              <div className="space-y-2">
                {selectedNotes.map((item) => (
                  <PrevNoteBlock key={item.id} label={`上一次备注 · ${item.name}`} note={item.note} />
                ))}
              </div>
            ) : null}
            <Field>
              <Label>备注</Label>
              <Textarea
                value={bulkNote}
                onChange={(event) => setBulkNote(event.target.value)}
                rows={4}
                maxLength={300}
                placeholder={bulkAction === "request_info" ? "例如：历史段位截图缺失，请补交。" : "可选说明。"}
              />
            </Field>
            {bulkAction === "request_info" && !bulkNote.trim() ? (
              <FieldError>要求补充必须写备注。</FieldError>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setBulkAction(null);
                  setBulkNote("");
                }}
              >
                取消
              </Button>
              <Button
                disabled={runBulk.isPending || (bulkAction === "request_info" && !bulkNote.trim())}
                onClick={() => runBulk.mutate()}
              >
                确认（{selected.length}）
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}

      <RequestInfoDialog
        row={requesting}
        onOpenChange={(open) => {
          if (!open) setRequesting(null);
        }}
      />

      {/* 列表缩略图与审核弹窗共用同一个放大层：两处看到的都是同一套 1x / 1.5x / 2x */}
      <ScreenshotZoom image={preview} onClose={() => setPreview(null)} />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* 列表页                                                                      */
/* -------------------------------------------------------------------------- */

/** 顶部页签：直角、下边线用主题色，和 AdminKit 的 hairline 风格一致。 */
