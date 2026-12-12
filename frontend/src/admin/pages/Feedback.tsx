import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Inbox,
  Loader2,
  MessageSquareWarning,
  RefreshCw,
  Save,
  StickyNote,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Label, Select, Textarea } from "@/components/ui/form";
import {
  FEEDBACK_TYPE_BADGE,
  FEEDBACK_TYPE_LABEL,
  FEEDBACK_TYPE_TONE,
  type FeedbackType,
} from "@/features/feedback/meta";
import { api, qk } from "@/lib/api";
import { formatDateTime, formatFullDateTime, fromNow } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { FeedbackItem } from "@/lib/types";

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
/* 反馈队列：独立页                                                            */
/*   · 状态筛选 + 列表 → 点「查看」开详情弹窗                                       */
/*   · 详情里能改状态（new / triaged / resolved）与运营备注，走同一条 PATCH            */
/*                                                                             */
/* 为什么从 Analytics.tsx 里拆出来：站点分析页只回答「流量怎么样」，反馈是「谁来           */
/* 报了什么、还没人处理」——两件事的筛选条件、操作按钮、翻页语义完全不同，混在一             */
/* 屏里会导致运营在分析页误点批量删除。                                                 */
/* -------------------------------------------------------------------------- */

type FeedbackStatus = FeedbackItem["status"];

/**
 * 后端 feedback.type 已经多出 cheat（举报开挂 / 炸鱼），lib/types.ts 还没同步。
 * 这里在本地补一层，不改公共类型文件（那是 lead 的接线区），
 * 同时 target 只有举报类会带值，所以也一并补成可选字段。
 */
type AdminFeedbackType = FeedbackItem["type"] | FeedbackType;
type AdminFeedbackItem = Omit<FeedbackItem, "type"> & {
  type: AdminFeedbackType;
  /** 被举报对象（EA ID / 昵称），仅 type=cheat 时非空。 */
  target?: string;
  /** 提交人邮箱：只有详情接口会带（列表不 join 用户表），用于回访。 */
  email?: string;
  /** 后端模型带 updatedAt，用来判断这条是否被分诊过。 */
  updatedAt?: string;
  /**
   * 运营备注（v31）：model.Feedback.AdminNote，最多 500 字。
   * 列表与详情都会回；老后端没有这个字段时按空串处理。
   */
  adminNote?: string;
};

type FeedbackStatusFilter = "all" | FeedbackStatus;
type FeedbackTypeFilter = "all" | AdminFeedbackType;

/** 一次拉满：后台反馈量不大，200 条足够运营在一屏里翻完，不做服务端分页。 */
const FEEDBACK_LIMIT = 200;

/** 运营备注上限与 model.Feedback.AdminNote（size:500）对齐，超了后端会 400。 */
const ADMIN_NOTE_MAX = 500;

/** 状态字典：列表徽章、详情弹窗、下拉选项共用一份，避免三处说法不一致。 */
const STATUS_META: Record<
  FeedbackStatus,
  { label: string; tone: "ember" | "ion" | "success"; hint: string }
> = {
  new: { label: "待处理", tone: "ember", hint: "刚提交，还没人接手" },
  triaged: { label: "已分诊", tone: "ion", hint: "已归类，等排期" },
  resolved: { label: "已解决", tone: "success", hint: "处理完毕并回复" },
};

const STATUS_OPTIONS: FeedbackStatus[] = ["new", "triaged", "resolved"];

const STATUS_FILTERS: { value: FeedbackStatusFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "new", label: "待处理" },
  { value: "triaged", label: "已分诊" },
  { value: "resolved", label: "已解决" },
];

/** 类型筛选单独留一份：举报要能一条条捞出来核实，不该混在缺陷里翻。 */
const TYPE_FILTERS: { value: FeedbackTypeFilter; label: string }[] = [
  { value: "all", label: "全部类型" },
  { value: "cheat", label: "举报" },
  { value: "bug", label: "缺陷" },
  { value: "feature", label: "需求" },
  { value: "other", label: "其他" },
];

function statusMeta(status: AdminFeedbackItem["status"]) {
  return STATUS_META[status] ?? { label: status, tone: "ember" as const, hint: "" };
}

/** 类型字典兜底：后端将来再加类型时，按原值展示而不是崩在 undefined 上。 */
function typeBadge(type: AdminFeedbackType): string {
  return FEEDBACK_TYPE_BADGE[type as FeedbackType] ?? type;
}

function typeTone(type: AdminFeedbackType) {
  return FEEDBACK_TYPE_TONE[type as FeedbackType] ?? "muted";
}

function typeLabel(type: AdminFeedbackType): string {
  return FEEDBACK_TYPE_LABEL[type as FeedbackType] ?? type;
}

/**
 * 提交人列：后端 model.Feedback 只有 userId，没有昵称。
 * 详情接口上线后会补 username，这里先按「昵称 → ID 前 8 位 → 匿名」降级，
 * 保证匿名反馈显示「匿名」而不是一格空白。
 */
function submitterLabel(item: AdminFeedbackItem): string {
  const name = (item.username ?? "").trim();
  if (name) return name;
  const id = (item.userId ?? "").trim();
  if (id) return id.length > 8 ? `${id.slice(0, 8)}…` : id;
  return "匿名";
}

/** 详情接口还没挂（404/405）时退回列表行：列表已经带了正文与联系方式，够分诊用。 */
function isMissingEndpoint(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 404 || status === 405 || status === 501;
}

/* -------------------------------------------------------------------------- */
/* 详情弹窗                                                                    */
/* -------------------------------------------------------------------------- */

function FeedbackDetailDialog({
  item,
  open,
  onOpenChange,
}: {
  item: AdminFeedbackItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [draftStatus, setDraftStatus] = useState<FeedbackStatus | null>(null);
  // null = 还没动过备注，直接显示服务端值；输入后才变成草稿。
  const [draftNote, setDraftNote] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: qk.admin("feedback", `detail:${item?.id ?? ""}`),
    queryFn: async (): Promise<AdminFeedbackItem> => {
      if (!item) throw new Error("没有选中的反馈");
      try {
        return await api.get<AdminFeedbackItem>(`/admin/feedback/${item.id}`);
      } catch (error) {
        // 详情接口未上线时不要弹错误块：列表行本身就有标题、正文、联系方式，
        // 只缺 username / updatedAt 这类装饰字段，用列表行兜着体验最好。
        if (isMissingEndpoint(error)) return item;
        throw error;
      }
    },
    enabled: open && Boolean(item?.id),
    // 降级分支靠 catch 兜住，重试只会让弹窗多转三圈。
    retry: false,
  });

  const detail = detailQuery.data ?? item;
  const currentStatus: FeedbackStatus = detail?.status ?? "new";
  /** 下拉只改本地草稿，点「保存状态」才发请求 —— 避免误触一次下拉就改库。 */
  const nextStatus = draftStatus ?? currentStatus;
  const dirty = nextStatus !== currentStatus;

  /**
   * 备注草稿与服务端值的比较：
   * 只比 trim 后的内容 —— 末尾多敲一个空格却点亮「保存」，会让人以为真改了什么。
   */
  const savedNote = detail?.adminNote ?? "";
  const nextNote = draftNote ?? savedNote;
  const noteDirty = nextNote.trim() !== savedNote.trim();

  // 换一条反馈 / 关掉再打开：草稿必须清掉，否则上一条的备注会跟到下一条身上。
  useEffect(() => {
    if (!open) return;
    setDraftNote(null);
  }, [open, item?.id]);

  const statusMutation = useMutation({
    mutationFn: (vars: { id: string; status: FeedbackStatus }) =>
      api.patch<AdminFeedbackItem>(`/admin/feedback/${vars.id}`, { status: vars.status }),
    onSuccess: (updated, vars) => {
      toast.success(`已流转为「${statusMeta(vars.status).label}」`);
      setDraftStatus(null);
      // 列表与仪表盘的待办数字都吃这份数据，一起失效，避免两处看到不同状态。
      void queryClient.invalidateQueries({ queryKey: ["admin", "feedback"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
      if (updated?.id) {
        queryClient.setQueryData<AdminFeedbackItem>(
          qk.admin("feedback", `detail:${vars.id}`),
          (prev) => {
            const base = prev ?? updated;
            return { ...base, ...updated, status: updated.status ?? vars.status };
          },
        );
      }
    },
    onError: (error) => {
      toast.error((error as Error)?.message || "反馈状态更新失败");
    },
  });

  /**
   * 运营备注单独保存：与状态拆成两条 PATCH。
   *
   * 为什么不和状态塞进同一个按钮：运营常常先写一句备注、过两天才流转状态；
   * 合在一起会逼人为了存备注顺手改状态，或者反过来把状态改了才存得下备注。
   * 只发 {adminNote}，后端按字段 PATCH，不会碰 status。
   */
  const noteMutation = useMutation({
    mutationFn: (vars: { id: string; adminNote: string }) =>
      api.patch<AdminFeedbackItem>(`/admin/feedback/${vars.id}`, {
        adminNote: vars.adminNote,
      }),
    onSuccess: (updated, vars) => {
      const trimmed = vars.adminNote.trim();
      toast.success(trimmed ? "运营备注已保存" : "运营备注已清空", {
        description: "列表的「运营备注」列会同步显示这条备注。",
      });
      setDraftNote(null);
      // 列表与仪表盘都吃同一份反馈数据：一起失效，避免两处看到不同的备注。
      void queryClient.invalidateQueries({ queryKey: ["admin", "feedback"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "analytics"] });
      if (updated?.id) {
        queryClient.setQueryData<AdminFeedbackItem>(
          qk.admin("feedback", `detail:${vars.id}`),
          (prev) => ({
            ...(prev ?? updated),
            ...updated,
            // 后端没回 adminNote 时用本次提交值兜底，弹窗里不会立刻退回旧备注。
            adminNote: updated.adminNote ?? trimmed,
          }),
        );
      }
    },
    onError: (error) => {
      toast.error((error as Error)?.message || "运营备注保存失败");
    },
  });

  const handleClose = (next: boolean) => {
    if (!next) {
      setDraftStatus(null);
      setDraftNote(null);
    }
    onOpenChange(next);
  };

  const meta = statusMeta(currentStatus);

  return (
    <Dialog
      open={open}
      onOpenChange={handleClose}
      title={detail?.title || "（无标题）"}
      description={`${typeLabel(detail?.type ?? "other")} · ${formatFullDateTime(detail?.createdAt)}`}
      className="max-w-2xl"
      footer={
        <>
          <Button
            variant="ghost"
            type="button"
            onClick={() => handleClose(false)}
            disabled={statusMutation.isPending}
          >
            关闭
          </Button>
          <Button
            type="button"
            disabled={!dirty || statusMutation.isPending || !detail}
            onClick={() => {
              if (!detail || !dirty) return;
              statusMutation.mutate({ id: detail.id, status: nextStatus });
            }}
          >
            {statusMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            {statusMutation.isPending ? "保存中" : "保存状态"}
          </Button>
        </>
      }
    >
      {!detail ? null : (
        <div className="space-y-3.5">
          {/* 正文保留换行：反馈里经常是一段复现步骤 / 对局描述，压成一行就没法读了 */}
          <div className="border border-line bg-void/40 px-3 py-2.5">
            <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
              反馈正文
            </div>
            <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
              {detail.body || "（提交时没有写正文）"}
            </p>
          </div>

          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">类型</dt>
              <dd className="mt-1">
                <Badge tone={typeTone(detail.type)}>{typeLabel(detail.type)}</Badge>
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                被举报对象
              </dt>
              <dd className="mt-1 break-words font-mono text-[12px] text-ink">
                {detail.target ? detail.target : "——"}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                联系方式
              </dt>
              <dd className="mt-1 break-all font-mono text-[12px] text-ink">
                {detail.contact || "——"}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">页面</dt>
              <dd className="mt-1 break-all font-mono text-[12px] text-ink">
                {detail.page || "——"}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                提交人
              </dt>
              <dd className="mt-1 break-words text-[13px] text-ink">
                {submitterLabel(detail)}
                {detail.email ? (
                  <span className="mt-0.5 block break-all font-mono text-[11px] text-muted">
                    {detail.email}
                  </span>
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                提交时间
              </dt>
              <dd className="mt-1 text-[13px] text-ink">
                {formatFullDateTime(detail.createdAt)}
                <span className="ml-2 font-mono text-[11px] text-muted">
                  {fromNow(detail.createdAt)}
                </span>
              </dd>
            </div>
          </dl>

          {/* 运营备注：列表与详情都会显示；与状态分开存，改其中一项不会清掉另一项 */}
          <div className="border border-line bg-void/30 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label
                htmlFor="feedback-admin-note"
                className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted"
              >
                <StickyNote className="h-3 w-3" />
                运营备注（≤{ADMIN_NOTE_MAX}）
              </Label>
              <span className="font-mono text-[11px] tabular-nums text-muted">
                {nextNote.trim().length}/{ADMIN_NOTE_MAX}
              </span>
            </div>
            <Textarea
              id="feedback-admin-note"
              value={nextNote}
              maxLength={ADMIN_NOTE_MAX}
              onChange={(event) => setDraftNote(event.target.value)}
              placeholder="例如：已核实举报对局，转赛事组按代打处理；需求已排期，上线后回访。"
              disabled={noteMutation.isPending}
              className="mt-1.5 min-h-20 text-[13px]"
            />
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] leading-relaxed text-muted">
                保存后写回这条反馈，有内容时会通知提交人；状态流转不会覆盖备注。
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={!noteDirty || noteMutation.isPending || !detail}
                onClick={() => {
                  if (!detail) return;
                  noteMutation.mutate({ id: detail.id, adminNote: nextNote.trim() });
                }}
              >
                {noteMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {noteMutation.isPending ? "保存中" : noteDirty ? "保存备注" : "已保存"}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line pt-3">
            <div>
              <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                当前状态
              </div>
              <div className="mt-1 flex items-center gap-2">
                <Badge tone={meta.tone}>{meta.label}</Badge>
                <span className="text-[12px] text-muted">{meta.hint}</span>
              </div>
            </div>
            <label className="flex flex-col">
              <span className="mb-1 font-mono text-[11px] uppercase tracking-[0.2em] text-muted">
                改为
              </span>
              <Select
                value={nextStatus}
                disabled={statusMutation.isPending}
                aria-label="修改反馈状态"
                onChange={(event) => setDraftStatus(event.target.value as FeedbackStatus)}
                className="h-9 w-[9rem] text-[13px]"
              >
                {STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {STATUS_META[status].label}
                  </option>
                ))}
              </Select>
            </label>
          </div>

          {detailQuery.isError ? (
            <p className="break-words font-mono text-[11px] leading-relaxed text-ember">
              详情接口取不到完整资料，以下内容来自列表：{(detailQuery.error as Error)?.message}
            </p>
          ) : null}

          <p className="break-all font-mono text-[11px] leading-relaxed text-muted">
            PATCH /api/admin/feedback/{detail.id} · body {"{ status }"} / {"{ adminNote }"}
          </p>
        </div>
      )}
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

export default function Feedback() {
  const [statusFilter, setStatusFilter] = useState<FeedbackStatusFilter>("new");
  const [typeFilter, setTypeFilter] = useState<FeedbackTypeFilter>("all");
  const [selected, setSelected] = useState<AdminFeedbackItem | null>(null);

  const listQuery = useQuery({
    queryKey: qk.admin("feedback", `queue:${statusFilter}`),
    queryFn: () =>
      api.get<{ items: AdminFeedbackItem[] }>(
        `/admin/feedback?limit=${FEEDBACK_LIMIT}${
          statusFilter === "all" ? "" : `&status=${statusFilter}`
        }`,
      ),
    placeholderData: keepPreviousData,
  });

  const items = useMemo(() => listQuery.data?.items ?? [], [listQuery.data]);

  /**
   * 类型筛选在前端做：/admin/feedback 只认 status 参数，
   * 传 type 会被后端忽略，筛选看起来生效实际没生效，反而更难排查。
   */
  const rows = useMemo(
    () => (typeFilter === "all" ? items : items.filter((item) => item.type === typeFilter)),
    [items, typeFilter],
  );

  const filterActive = statusFilter !== "all" || typeFilter !== "all";
  const pendingCount = useMemo(() => rows.filter((item) => item.status === "new").length, [rows]);

  const resetFilters = () => {
    setStatusFilter("all");
    setTypeFilter("all");
  };

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="admin / feedback"
        title="反馈队列"
        description="前台提交的缺陷、需求与举报。按状态分诊，点「查看」读正文、写运营备注并推进状态。"
        actions={
          <>
            <Meta>
              当前 <span className="text-ink">{rows.length}</span> 条 · 待处理{" "}
              <span className="text-ink">{pendingCount}</span>
            </Meta>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void listQuery.refetch()}
              disabled={listQuery.isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", listQuery.isFetching && "animate-spin")} />
              刷新
            </Button>
          </>
        }
      />

      <Panel>
        <Toolbar>
          <ToolbarField label="状态" className="w-auto">
            <div
              className="flex items-center border border-line bg-void/40"
              role="group"
              aria-label="反馈状态筛选"
            >
              {STATUS_FILTERS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={statusFilter === option.value}
                  onClick={() => setStatusFilter(option.value)}
                  className={cn(
                    "h-9 border-l border-line px-2.5 font-display text-[13px] font-semibold tracking-[0.1em] transition-colors first:border-l-0",
                    statusFilter === option.value
                      ? "bg-ember text-[color:var(--on-accent)]"
                      : "text-muted hover:bg-panel-2 hover:text-ink",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </ToolbarField>

          <ToolbarField label="类型" htmlFor="feedback-type" className="w-[9.5rem]">
            <Select
              id="feedback-type"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as FeedbackTypeFilter)}
              className="h-9 text-[13px]"
            >
              {TYPE_FILTERS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </ToolbarField>

          {filterActive ? (
            <Button type="button" variant="ghost" size="sm" onClick={resetFilters}>
              清除筛选
            </Button>
          ) : null}

          <Meta className="ml-auto">
            GET /api/admin/feedback?status=
            {statusFilter === "all" ? "" : statusFilter} · limit {FEEDBACK_LIMIT}
          </Meta>
        </Toolbar>

        {listQuery.isError ? (
          <div className="p-2">
            <ErrorBlock
              title="反馈队列加载失败"
              message={(listQuery.error as Error)?.message ?? "未知错误"}
              onRetry={() => void listQuery.refetch()}
            />
          </div>
        ) : null}

        {listQuery.isLoading ? (
          <SkeletonRows rows={8} />
        ) : rows.length === 0 ? (
          <div className="p-3">
            <EmptyBlock
              icon={Inbox}
              title={
                statusFilter === "all" && typeFilter === "all"
                  ? "收件箱是空的"
                  : "这个筛选下没有反馈"
              }
              hint={
                filterActive
                  ? "换个状态或类型，或清除筛选看全部。"
                  : "用户从前台提交反馈后，会先落在这里等分诊。"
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
          <TableWrap minWidth="min-w-[1080px]">
            <THead>
              <TH className="w-40">时间</TH>
              <TH className="w-20">类型</TH>
              <TH>标题</TH>
              <TH className="w-[15%]">用户</TH>
              <TH className="w-[16%]">运营备注</TH>
              <TH className="w-28">状态</TH>
              <TH className="w-20 text-right">操作</TH>
            </THead>
            <tbody>
              {rows.map((item) => {
                const meta = statusMeta(item.status);
                return (
                  <TR key={item.id}>
                    <TD className="whitespace-nowrap">
                      <span
                        className="block font-mono text-[12px] tabular-nums text-muted"
                        title={formatFullDateTime(item.createdAt)}
                      >
                        {formatDateTime(item.createdAt)}
                      </span>
                      <span className="block font-mono text-[11px] tabular-nums text-muted/70">
                        {fromNow(item.createdAt)}
                      </span>
                    </TD>
                    <TD className="whitespace-nowrap">
                      <Badge tone={typeTone(item.type)} title={typeLabel(item.type)}>
                        {typeBadge(item.type)}
                      </Badge>
                    </TD>
                    <TD className="max-w-[24rem]">
                      <span className="block truncate text-ink" title={item.title}>
                        {item.title || "（无标题）"}
                      </span>
                      <span
                        className="mt-0.5 block truncate font-mono text-[11px] text-muted"
                        title={item.body}
                      >
                        {item.type === "cheat" && item.target
                          ? `对象：${item.target}`
                          : item.body || "——"}
                      </span>
                    </TD>
                    <TD className="max-w-[11rem]">
                      <span className="flex items-center gap-1.5">
                        <UserRound className="h-3 w-3 shrink-0 text-muted" />
                        <span
                          className="block truncate text-[12px] text-ink"
                          title={item.username ?? item.userId ?? "匿名"}
                        >
                          {submitterLabel(item)}
                        </span>
                      </span>
                    </TD>
                    <TD className="max-w-[14rem]">
                      {item.adminNote ? (
                        <span
                          className="flex items-start gap-1.5 text-[12px] leading-relaxed text-ion"
                          title={`运营备注：${item.adminNote}`}
                        >
                          <StickyNote className="mt-0.5 h-3 w-3 shrink-0" />
                          <span className="line-clamp-2 break-words">{item.adminNote}</span>
                        </span>
                      ) : (
                        <span className="font-mono text-[11px] text-muted/60">——</span>
                      )}
                    </TD>
                    <TD className="whitespace-nowrap">
                      <Badge tone={meta.tone}>{meta.label}</Badge>
                    </TD>
                    <TD className="whitespace-nowrap text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setSelected(item)}
                        aria-label={`查看反馈「${item.title || "无标题"}」`}
                      >
                        查看
                      </Button>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </TableWrap>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Meta>
            {filterActive ? "已筛选" : "全部"} · 命中 {rows.length} / 拉取 {items.length} 条
          </Meta>
          <Meta>
            类型筛选在前端做 · 状态流转 new → triaged → resolved · 备注 ≤ {ADMIN_NOTE_MAX}
          </Meta>
        </div>
      </Panel>

      <FeedbackDetailDialog
        item={selected}
        open={selected !== null}
        onOpenChange={(next) => {
          if (!next) setSelected(null);
        }}
      />

      <p className="flex items-start gap-2 font-mono text-[11px] leading-relaxed text-muted">
        <MessageSquareWarning className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
        反馈正文不做 HTML 渲染：一律按纯文本展示并保留换行，避免用户输入被当成标签执行。
      </p>
    </div>
  );
}
