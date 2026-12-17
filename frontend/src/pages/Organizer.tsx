import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  Edit3,
  MapPin,
  ShieldAlert,
  Trophy,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { toast } from "sonner";

import { Seo } from "@/components/Seo";
import { StartTimePicker } from "@/components/StartTimePicker";
import { EmptyState, PageHeader, TournamentStatusBadge } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";
import {
  LandingSettingField,
  landingChanges,
  landingError,
  landingSettingOf,
  type LandingSetting,
} from "@/features/landing/LandingSettingField";
import { landingModeLabel } from "@/features/landing/meta";
import { api, qk } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { mapLabel } from "@/lib/maps";
import type { TournamentView } from "@/lib/types";
import { isAdmin, useAuthStore } from "@/store/auth";

interface EditValues {
  title: string;
  description: string;
  startsAt: string;
  totalMatches: string;
  roomCode: string;
  landing: LandingSetting;
}

/** 后端存 UTC，开赛时间选择器要的是本地时间串。 */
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
    totalMatches: String(tournament.totalMatches),
    roomCode: "",
    landing: landingSettingOf(tournament),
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
  if (next.totalMatches !== initial.totalMatches) patch.totalMatches = Number(next.totalMatches);
  if (next.roomCode.trim().length > 0) patch.roomCode = next.roomCode.trim();
  return { ...patch, ...landingChanges(initial.landing, next.landing) };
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
  const landingOpen =
    tournament?.status === "draft" ||
    (tournament?.status === "registering" && Date.parse(tournament.startsAt) - Date.now() > 3 * 3600_000);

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
      description="可修改基础信息、时间、房间码与跳点参数。"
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
            <StartTimePicker
              id="org-starts"
              value={values.startsAt}
              onChange={(startsAt) => setValues({ ...values, startsAt })}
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
        </div>
        <LandingSettingField
          id="org-landing"
          value={values.landing}
          teams={tournament?.maxTeams}
          locked={!landingOpen}
          error={landingError(values.landing)}
          onChange={(landing) => setValues({ ...values, landing })}
        />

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
  return (
    <article className="hud-frame clip-notch-sm relative overflow-hidden border border-line/70 bg-panel/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <TournamentStatusBadge status={tournament.status} />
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
            {tournament.landingMaps.map(mapLabel).join("、") || "—"}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">落点</dt>
          <dd className="mt-0.5 text-ink">{landingModeLabel(tournament.landingMode)}</dd>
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
          to={`/tournaments/${tournament.id}#landing`}
          className="inline-flex items-center gap-1.5 border border-line/70 px-2.5 py-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-ink transition-colors hover:border-ember hover:text-ember"
        >
          <MapPin className="h-3 w-3" aria-hidden />
          落点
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
          description="先在赛事页提交办赛申请；审核通过后赛事会出现在这里。"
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
        description="自己组织的社区赛：改时间、房间码与跳点设置。"
        canonicalPath="/organizer"
        noIndex
      />

      <PageHeader
        eyebrow="ORGANIZER WORKSPACE"
        title="我的赛事"
        description="仅显示当前账号创建的赛事，可改时间与跳点设置。"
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
          title="还没有可管理的赛事"
          description="审核通过后会自动建一场 draft 赛事并归属当前账号。"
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
        改开赛时间会同步改报名截止时间（开赛前 3 小时截止报名，房间码开赛前 5 分钟解锁）；
        落点方式在报名截止后不能再改。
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
