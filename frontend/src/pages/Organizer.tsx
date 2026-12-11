import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  Edit3,
  MapPin,
  RotateCcw,
  ShieldAlert,
  Trophy,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { toast } from "sonner";

import { Seo } from "@/components/Seo";
import { EmptyState, PageHeader, TournamentStatusBadge } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, FieldError, Input, Label, Select, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import { DROP_MODES, dropModeMeta } from "@/features/drop/modes";
import { api, qk } from "@/lib/api";
import { formatDateTime, statusLabel } from "@/lib/format";
import { APEX_MAPS } from "@/lib/maps";
import type { DropMode, TournamentView } from "@/lib/types";
import { isAdmin, useAuthStore } from "@/store/auth";

/**
 * 组织者工作台：主播 / 爱好者（organizer）自己办的赛事都在这里。
 *
 * 权限口径：能进来的只有 organizer 与 staff（admin / maintainer）。
 * 但「能改哪一场」由后端判定（created_by = 我），前端只负责把不合规的操作藏起来 ——
 * 真正的闸门在 service.AuthorizeTournamentManage，越权 PATCH 会被 403。
 */
const DROP_MAP_OPTIONS = APEX_MAPS.map((map) => ({ value: map.id, label: map.name }));

interface EditValues {
  title: string;
  description: string;
  startsAt: string;
  maxTeams: string;
  totalMatches: string;
  roomCode: string;
  dropMap: string;
  dropMode: DropMode;
}

/** 后端存 UTC，datetime-local 要的是本地时间串。 */
function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildDefaults(tournament: TournamentView): EditValues {
  return {
    title: tournament.title,
    description: tournament.description,
    startsAt: toLocalInput(tournament.startsAt),
    maxTeams: String(tournament.maxTeams),
    totalMatches: String(tournament.totalMatches),
    roomCode: "",
    dropMap: tournament.dropMap,
    dropMode: (tournament.dropMode as DropMode) ?? "random",
  };
}

/**
 * 只提交改动过的字段：PATCH 是全可选语义，多传字段等于多一次误改机会。
 */
function buildPatch(initial: EditValues, next: EditValues): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (next.title.trim() !== initial.title.trim()) patch.title = next.title.trim();
  if (next.description.trim() !== initial.description.trim()) patch.description = next.description.trim();
  if (next.startsAt && next.startsAt !== initial.startsAt) {
    const parsed = new Date(next.startsAt);
    if (!Number.isNaN(parsed.getTime())) patch.startsAt = parsed.toISOString();
  }
  if (next.maxTeams !== initial.maxTeams) patch.maxTeams = Number(next.maxTeams);
  if (next.totalMatches !== initial.totalMatches) patch.totalMatches = Number(next.totalMatches);
  if (next.roomCode.trim().length > 0) patch.roomCode = next.roomCode.trim();
  if (next.dropMap !== initial.dropMap) patch.dropMap = next.dropMap;
  if (next.dropMode !== initial.dropMode) patch.dropMode = next.dropMode;
  return patch;
}

function EditTournamentDialog({
  tournament,
  open,
  onOpenChange,
}: {
  tournament: TournamentView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [initial] = useState<EditValues | null>(() => (tournament ? buildDefaults(tournament) : null));
  const [values, setValues] = useState<EditValues | null>(() => (tournament ? buildDefaults(tournament) : null));
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api.patchOrganizerTournament(tournament?.id ?? "", patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.organizerTournaments() });
      void queryClient.invalidateQueries({ queryKey: qk.tournament(tournament?.id ?? "") });
      toast.success("赛事资料已更新");
      onOpenChange(false);
    },
    onError: (err) => {
      const message = (err as Error).message || "保存失败";
      setError(message);
      toast.error(message);
    },
  });

  if (!values || !initial) return null;

  const patch = buildPatch(initial, values);

  const submit = () => {
    setError(null);
    if (values.title.trim().length < 4) {
      setError("赛事标题至少 4 个字符");
      return;
    }
    const maxTeams = Number(values.maxTeams);
    if (!Number.isFinite(maxTeams) || maxTeams < 2 || maxTeams > 20) {
      setError("队伍上限需在 2-20 之间");
      return;
    }
    if (Object.keys(patch).length === 0) {
      setError("没有改动");
      return;
    }
    mutation.mutate(patch);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="编辑我办的赛事"
      description="只有基础信息、时间、房间码与跳点参数可以改；状态与组别由后台统一管理。"
      footer={
        <>
          <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button type="button" onClick={submit} disabled={mutation.isPending || Object.keys(patch).length === 0}>
            {mutation.isPending ? "保存中" : "保存改动"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field>
          <Label htmlFor="org-title">赛事标题</Label>
          <Input
            id="org-title"
            value={values.title}
            maxLength={60}
            onChange={(event) => setValues({ ...values, title: event.target.value })}
          />
        </Field>

        <Field>
          <Label htmlFor="org-desc">赛事简介</Label>
          <Textarea
            id="org-desc"
            value={values.description}
            rows={3}
            maxLength={2000}
            onChange={(event) => setValues({ ...values, description: event.target.value })}
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field>
            <Label htmlFor="org-starts">开赛时间</Label>
            <Input
              id="org-starts"
              type="datetime-local"
              value={values.startsAt}
              onChange={(event) => setValues({ ...values, startsAt: event.target.value })}
            />
          </Field>
          <Field>
            <Label htmlFor="org-room">房间码（留空不改）</Label>
            <Input
              id="org-room"
              value={values.roomCode}
              placeholder="赛前再补也行"
              maxLength={64}
              onChange={(event) => setValues({ ...values, roomCode: event.target.value })}
            />
          </Field>
          <Field>
            <Label htmlFor="org-max">队伍上限（2-20）</Label>
            <Input
              id="org-max"
              type="number"
              min={2}
              max={20}
              value={values.maxTeams}
              onChange={(event) => setValues({ ...values, maxTeams: event.target.value })}
            />
          </Field>
          <Field>
            <Label htmlFor="org-total">总局数（1-20）</Label>
            <Input
              id="org-total"
              type="number"
              min={1}
              max={20}
              value={values.totalMatches}
              onChange={(event) => setValues({ ...values, totalMatches: event.target.value })}
            />
          </Field>
          <Field>
            <Label htmlFor="org-map">跳点地图</Label>
            <Select
              id="org-map"
              value={values.dropMap}
              onChange={(event) => setValues({ ...values, dropMap: event.target.value })}
            >
              {DROP_MAP_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field>
            <Label htmlFor="org-mode">选点模式</Label>
            <Select
              id="org-mode"
              value={values.dropMode}
              onChange={(event) => setValues({ ...values, dropMode: event.target.value as DropMode })}
            >
              {DROP_MODES.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </Select>
            <FieldError>{dropModeMeta(values.dropMode).rule}</FieldError>
          </Field>
        </div>

        {error ? (
          <p className="border border-ember/40 bg-ember/10 px-3 py-2 text-[13px] leading-relaxed text-ember">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function TournamentCard({
  tournament,
  onEdit,
}: {
  tournament: TournamentView;
  onEdit: (tournament: TournamentView) => void;
}) {
  const queryClient = useQueryClient();
  const mapName = APEX_MAPS.find((map) => map.id === tournament.dropMap)?.name ?? tournament.dropMap;
  const mode = (tournament.dropMode as DropMode) ?? "random";

  const resetMutation = useMutation({
    mutationFn: () => api.resetOrganizerDropBoard(tournament.id, { map: tournament.dropMap, mode }),
    onSuccess: () => {
      // 跳点板按 ["drop-board", id, mode] 分键，这里用前缀一次失效全部模式视角。
      void queryClient.invalidateQueries({ queryKey: ["drop-board"] });
      toast.success("跳点板已重置，顺位会按当前模式重新生成");
    },
    onError: (error) => toast.error((error as Error).message || "重置失败"),
  });

  return (
    <article className="hud-frame clip-notch-sm relative overflow-hidden border border-line/70 bg-panel/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <TournamentStatusBadge status={tournament.status} />
            <Badge tone="muted">{statusLabel(tournament.division)}</Badge>
            <Badge tone="ion">
              <Users className="h-3 w-3" aria-hidden />
              {tournament.confirmedCount}/{tournament.maxTeams}
            </Badge>
          </div>
          <h3 className="mt-2 truncate font-display text-lg font-bold tracking-[0.04em] text-ink">
            {tournament.title}
          </h3>
          <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">
            {tournament.description || "还没有写赛事简介。"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => onEdit(tournament)}>
            <Edit3 className="h-3.5 w-3.5" />
            编辑
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => resetMutation.mutate()}
            disabled={resetMutation.isPending}
            title="清空所有已选点位并重排顺位"
          >
            <RotateCcw className={resetMutation.isPending ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
            重置跳点
          </Button>
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-line/60 pt-3 font-mono text-[12px] tracking-[0.08em] text-muted sm:grid-cols-4">
        <div>
          <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">开赛</dt>
          <dd className="mt-0.5 text-ink">{formatDateTime(tournament.startsAt)}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">地图</dt>
          <dd className="mt-0.5 inline-flex items-center gap-1 text-ink">
            <MapPin className="h-3 w-3 text-ember" aria-hidden />
            {mapName}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">选点模式</dt>
          <dd className="mt-0.5 text-ink">{dropModeMeta(mode).label}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">已打局数</dt>
          <dd className="mt-0.5 text-ink">
            {tournament.roundsPlayed}/{tournament.totalMatches}
          </dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Link
          to={`/tournaments/${tournament.id}`}
          className="inline-flex items-center gap-1.5 border border-line/70 px-2.5 py-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-ink transition-colors hover:border-ember hover:text-ember"
        >
          赛事详情
        </Link>
        <Link
          to={`/tournaments/${tournament.id}/drop`}
          className="inline-flex items-center gap-1.5 border border-line/70 px-2.5 py-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-ink transition-colors hover:border-ember hover:text-ember"
        >
          <MapPin className="h-3 w-3" aria-hidden />
          跳点板
        </Link>
      </div>
    </article>
  );
}

export default function Organizer() {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const [editing, setEditing] = useState<TournamentView | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  const allowed = Boolean(user && (user.role === "organizer" || isAdmin(user)));

  const query = useQuery({
    queryKey: qk.organizerTournaments(),
    queryFn: () => api.organizerTournaments(),
    enabled: Boolean(token) && allowed,
  });

  const items = useMemo(() => query.data?.items ?? [], [query.data]);

  if (!token) {
    return <Navigate to="/login" replace state={{ from: "/organizer" }} />;
  }

  if (!allowed) {
    return (
      <div className="space-y-6">
        <Seo title="我的赛事" canonicalPath="/organizer" noIndex />
        <PageHeader
          eyebrow="ORGANIZER"
          title="我的赛事"
          description="这个工作台只对「主播 / 爱好者」与后台人员开放。"
        />
        <EmptyState
          icon={<ShieldAlert className="h-7 w-7" />}
          title="当前账号没有办赛权限"
          description="需要发起社区赛的话，先在赛事页提交办赛申请；审核通过后，这场赛事会出现在这里，你可以自己改时间、房间码与跳点规则。"
        />
        <div>
          <Link
            to="/tournaments"
            className="inline-flex items-center gap-1.5 border border-line/70 px-3 py-2 font-mono text-[12px] uppercase tracking-[0.16em] text-ink transition-colors hover:border-ember hover:text-ember"
          >
            去赛事页提交办赛申请
          </Link>
        </div>
      </div>
    );
  }

  const openEdit = (tournament: TournamentView) => {
    setEditing(tournament);
    setEditOpen(true);
  };

  return (
    <div className="space-y-6">
      <Seo
        title="我的赛事"
        description="主播 / 爱好者自己组织的社区赛：改时间、房间码、跳点地图与选点模式。"
        canonicalPath="/organizer"
        noIndex
      />

      <PageHeader
        eyebrow="ORGANIZER WORKSPACE"
        title="我的赛事"
        description="这里只有你办的赛事。能改的不多但够用：时间、房间码、队伍上限、跳点地图与选点模式；报名与成绩按赛事详情页的流程走。"
      />

      {query.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : query.isError ? (
        <EmptyState
          icon={<ShieldAlert className="h-7 w-7" />}
          title="赛事列表读取失败"
          description={(query.error as Error)?.message || "网络或服务异常，稍后再试。"}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Trophy className="h-7 w-7" />}
          title="还没有属于你的赛事"
          description="办赛申请审核通过后，后台会自动建一场 draft 赛事并挂到你名下，刷新即可看到。"
        />
      ) : (
        <div className="grid gap-3">
          {items.map((tournament) => (
            <TournamentCard key={tournament.id} tournament={tournament} onEdit={openEdit} />
          ))}
        </div>
      )}

      <section className="flex flex-wrap items-center gap-3 border border-line/60 bg-panel/40 px-4 py-3 font-mono text-[11px] uppercase leading-relaxed tracking-[0.14em] text-muted">
        <CalendarClock className="h-3.5 w-3.5 shrink-0 text-ion" aria-hidden />
        改开赛时间会同步重算签到窗口（开赛前 30 分钟开签到、前 5 分钟关）；
        换选点模式会清空旧顺位，下次打开跳点板按新模式重排。
      </section>

      {editing ? (
        <EditTournamentDialog
          key={editing.id}
          tournament={editing}
          open={editOpen}
          onOpenChange={(open) => {
            setEditOpen(open);
            if (!open) setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}
