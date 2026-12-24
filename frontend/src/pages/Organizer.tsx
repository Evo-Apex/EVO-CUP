import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  CalendarClock,
  Edit3,
  Info,
  Loader2,
  MapPin,
  Plus,
  ShieldAlert,
  Trophy,
  UserPlus,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { Seo } from "@/components/Seo";
import { StartTimePicker } from "@/components/StartTimePicker";
import { EmptyState, PageHeader, SectionTitle, TournamentStatusBadge } from "@/components/hud";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Label, Select, Textarea } from "@/components/ui/form";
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
import { mapLabel, mapOptionsForMode, tournamentMapLabel } from "@/lib/maps";
import type { TournamentView } from "@/lib/types";
import { isAdmin, useAuthStore } from "@/store/auth";

interface EditValues {
  title: string;
  description: string;
  startsAt: string;
  totalMatches: string;
  roomCode: string;
  map: string;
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
    map: tournament.map ?? "",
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
  if (next.map !== initial.map) patch.map = next.map;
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
  // 波 P68：编辑弹窗里的触达历史第二落点——改期/取消前想先看看都触达过谁，
  // 不用退回卡片再点一遍。折叠态默认收起，不占表单空间。
  const [reachOpen, setReachOpen] = useState(false);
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
        {tournament && (
          <div className="space-y-2">
            <Button
              size="sm"
              variant={reachOpen ? "primary" : "secondary"}
              type="button"
              onClick={() => setReachOpen((value) => !value)}
            >
              <Bell className="h-3.5 w-3.5" />
              触达历史
            </Button>
            {reachOpen && <ReachHistoryPanel tournamentId={tournament.id} />}
          </div>
        )}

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
          <Field>
            <Label htmlFor="org-map">地图（按模式白名单）</Label>
            <Select
              id="org-map"
              value={values.map}
              onChange={(event) => setValues({ ...values, map: event.target.value })}
            >
              <option value="">未选地图</option>
              {mapOptionsForMode(tournament?.mode ?? "battle_royale").map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {tournament?.mode === "battle_royale" ? (
          <LandingSettingField
            id="org-landing"
            value={values.landing}
            teams={tournament?.maxTeams}
            locked={!landingOpen}
            error={landingError(values.landing)}
            onChange={(landing) => setValues({ ...values, landing })}
          />
        ) : null}

        {error ? (
          <p className="border border-ember/40 bg-ember/10 px-3 py-2 text-[13px] leading-relaxed text-ember">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

// ReachHistoryPanel（波 P63）：组织者端触达历史——收藏三档触达
// （发布/改期/取消）的统计 + 最近明细。total=0 时显示空态文案，
// 有触达时显示类型徽章 + 逐条列表（谁、什么档、什么时候、什么标题）。
const REACH_TYPE_LABEL: Record<string, string> = {
  favorite_published: "发布触达",
  favorite_time_changed: "改期触达",
  favorite_cancelled: "取消触达",
};

function ReachHistoryPanel({ tournamentId }: { tournamentId: string }) {
  const query = useQuery({
    queryKey: ["organizer-reach", tournamentId],
    queryFn: () => api.organizerReach(tournamentId),
  });

  if (query.isLoading) {
    return <Skeleton className="h-24 w-full" />;
  }
  const data = query.data;
  if (!data || data.total === 0) {
    return (
      <p className="text-[13px] leading-relaxed text-muted">
        还没有触达历史——赛事发布、改期或取消时，收藏过它的用户会收到通知，
        这里会列出每一档触达了谁。
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 font-mono text-[12px] tracking-[0.08em]">
        <span className="text-ink">触达总数 {data.total}</span>
        {Object.entries(data.byType).map(([type, count]) => (
          <Badge key={type} tone="ion">
            {REACH_TYPE_LABEL[type] ?? type} × {count}
          </Badge>
        ))}
      </div>
      <ul className="space-y-2">
        {data.items.map((item) => (
          <li key={item.id} className="border border-line/50 bg-panel/40 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
              <span>
                {REACH_TYPE_LABEL[item.type] ?? item.type} → {item.username || "已注销用户"}
              </span>
              <span>{formatDateTime(item.createdAt)}</span>
            </div>
            <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink">{item.title}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TournamentCard({
  tournament,
  onEdit,
}: {
  tournament: TournamentView;
  onEdit: (tournament: TournamentView) => void;
}) {
  // 波 P7：卡片上直接开「战队管理」——邀请队伍进自己的赛事、移出、替补顶上，
  // 接口走 /organizer/* 前缀，归属闸在服务层按 CreatedBy 判。
  // 波 P10：另加「邀请战队」——队级邀请，对方队长在邀请弹窗里接受/拒绝。
  // 波 P11：战队管理撤掉（队级邀请取代它），赛事详情挪到右上角同排按钮。
  const [inviteOpen, setInviteOpen] = useState(false);
  const [reachOpen, setReachOpen] = useState(false);
  const navigate = useNavigate();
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
          <Button
            size="sm"
            variant={inviteOpen ? "primary" : "secondary"}
            onClick={() => setInviteOpen((value) => !value)}
          >
            <UserPlus className="h-3.5 w-3.5" />
            邀请战队
          </Button>
          <Button
            size="sm"
            variant={reachOpen ? "primary" : "secondary"}
            onClick={() => setReachOpen((value) => !value)}
          >
            <Bell className="h-3.5 w-3.5" />
            触达历史
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onEdit(tournament)}>
            <Edit3 className="h-3.5 w-3.5" />
            编辑
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => navigate(`/tournaments/${tournament.id}`)}
          >
            <Info className="h-3.5 w-3.5" />
            赛事详情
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
            {tournamentMapLabel(tournament.map) || tournament.landingMaps.map(mapLabel).join("、") || "—"}
          </dd>
        </div>
        {tournament.mode === "battle_royale" ? (
          <div>
            <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">落点</dt>
            <dd className="mt-0.5 text-ink">{landingModeLabel(tournament.landingMode)}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-[11px] uppercase tracking-[0.2em] text-muted/70">已打局数</dt>
          <dd className="mt-0.5 text-ink">
            {tournament.roundsPlayed}/{tournament.totalMatches}
          </dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {tournament.mode === "battle_royale" ? (
          <Link
            to={`/tournaments/${tournament.id}#landing`}
            className="inline-flex items-center gap-1.5 border border-line/70 px-2.5 py-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-ink transition-colors hover:border-ember hover:text-ember"
          >
            <MapPin className="h-3 w-3" aria-hidden />
            落点
          </Link>
        ) : null}
      </div>

      {inviteOpen ? (
        <div className="mt-4 border-t border-line/60 pt-4">
          <InviteTeamsDialog tournament={tournament} onOpenChange={setInviteOpen} />
        </div>
      ) : null}

      {reachOpen ? (
        <div className="mt-4 border-t border-line/60 pt-4">
          <ReachHistoryPanel tournamentId={tournament.id} />
        </div>
      ) : null}
    </article>
  );
}

export default function Organizer() {
  const user = useAuthStore((state) => state.user);
  const token = useAuthStore((state) => state.token);
  const [editing, setEditing] = useState<TournamentView | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const queryClient = useQueryClient();

  // 波 P7：队长自动授权键——带队的真队长 /me/permissions 里会带
  // captain.tournaments.manage，与 organizer 角色、后台 staff 同开这个工作台。
  const permsQuery = useQuery({
    queryKey: ["me", "permissions"],
    queryFn: () => api.get<{ permissions?: string[] }>("/me/permissions"),
    enabled: Boolean(token),
    staleTime: 60_000,
    retry: false,
  });
  const captainAllowed =
    permsQuery.data?.permissions?.includes("captain.tournaments.manage") ?? false;

  const allowed = Boolean(
    user && (user.role === "organizer" || isAdmin(user) || captainAllowed),
  );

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

      <div className="flex justify-end">
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" />
          申办赛事
        </Button>
      </div>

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

      <CreateTournamentDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={() => {
          void queryClient.invalidateQueries({ queryKey: qk.organizerTournaments() });
        }}
      />
    </div>
  );
}

/**
 * 申办弹窗（波 P7）：队长的「我的赛事 → 申办赛事」。
 *
 * 模式只给娱乐与竞技场两档（服务层同判，400 兜底）；来源固定社区赛、
 * 建完直接开报名，都在 CreateOrganizerTournament 里。staff 走同一弹窗时
 * 模式不受限（服务层放行），但这两档已经覆盖日常开黑场景，不再分叉。
 */
function CreateTournamentDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [values, setValues] = useState({
    title: "",
    description: "",
    mode: "casual",
    map: "",
    startsAt: "",
  });
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        title: values.title.trim(),
        description: values.description.trim(),
        mode: values.mode,
        // 波 P10：地图按模式白名单选，空串 = 不选。
        map: values.map,
        // 波 P9：队长档没有赛制选择，场次写死 1（服务层同判）。
        totalMatches: 1,
      };
      // 后端 CreateTournament 要 startsAt：留空就默认三天后开打，
      // 别让队长按了创建再吃一条「请选择开赛时间」。
      body.startsAt = values.startsAt || new Date(Date.now() + 3 * 86400_000).toISOString();
      return api.post<{ id?: string }>("/organizer/tournaments", body);
    },
    onSuccess: () => {
      onOpenChange(false);
      setValues((prev) => ({ ...prev, title: "", description: "" }));
      setError(null);
      onCreated();
    },
    onError: (err: unknown) => {
      setError((err as Error)?.message || "申办失败，稍后再试。");
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="申办赛事"
      description="队长的申办通道：建完直接开放报名，模式只开娱乐与竞技场。"
    >
      <div className="space-y-4">
        <Field>
          <Label htmlFor="create-title">赛事名称</Label>
          <Input
            id="create-title"
            value={values.title}
            maxLength={60}
            placeholder="例：周五夜车队内战"
            onChange={(event) => setValues({ ...values, title: event.target.value })}
          />
        </Field>
        <Field>
          <Label htmlFor="create-desc">赛事简介</Label>
          <Textarea
            id="create-desc"
            value={values.description}
            rows={3}
            maxLength={2000}
            onChange={(event) => setValues({ ...values, description: event.target.value })}
          />
        </Field>
        <Field>
          <Label htmlFor="create-mode">模式（队长只开这两种）</Label>
          <Select
            id="create-mode"
            value={values.mode}
            onChange={(event) => {
              const mode = event.target.value;
              // 换模式时旧地图可能不在新白名单里：不在就清掉，别送服务端吃 400。
              const kept = mapOptionsForMode(mode).some((option) => option.id === values.map);
              setValues({ ...values, mode, map: kept ? values.map : "" });
            }}
          >
            <option value="casual">娱乐模式（4 队 × 3）</option>
            <option value="arena">竞技场（2 队 × 3v3）</option>
          </Select>
        </Field>
        <Field>
          <Label htmlFor="create-map">地图（可选，按模式白名单）</Label>
          <Select
            id="create-map"
            value={values.map}
            onChange={(event) => setValues({ ...values, map: event.target.value })}
          >
            <option value="">未选地图</option>
            {mapOptionsForMode(values.mode).map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field>
          <Label htmlFor="create-starts">开赛时间（留空用默认）</Label>
          <StartTimePicker
            id="create-starts"
            value={values.startsAt}
            onChange={(startsAt) => setValues({ ...values, startsAt })}
          />
        </Field>
        <p className="text-[12px] leading-relaxed text-muted">
          建完直接开放报名，之后在卡片上「邀请战队」邀请其他队伍参加；
          房间码赛前在编辑里补。
        </p>
        {error ? (
          <p className="border border-ember/40 bg-ember/10 px-3 py-2 text-[13px] leading-relaxed text-ember">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button
            disabled={mutation.isPending || !values.title.trim()}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            创建并开放报名
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** 邀请行（与 service.TournamentTeamInviteView 对齐）。 */
interface TeamInviteRow {
  id: string;
  teamId: string;
  status: string;
  team?: { id: string; name: string; tag?: string } | null;
}

/** 战队列表里挑出来的一格。 */
interface TeamPick {
  id: string;
  name: string;
  tag?: string;
}

/**
 * 邀请战队面板（波 P10）：主办在「我的赛事」卡片上邀请一支战队，
 * 对方队长收到邀请弹窗（复用入队邀请那套），接受即报名。
 * 「添加战队直接进名单」是管理员权限，这里只做邀请。
 */
function InviteTeamsDialog({
  tournament,
  onOpenChange,
}: {
  tournament: TournamentView;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState("");

  const invitesQuery = useQuery({
    queryKey: ["organizer", "tournament-invites", tournament.id],
    queryFn: () =>
      api.get<{ items: TeamInviteRow[] }>(`/organizer/tournaments/${tournament.id}/invites`),
  });
  const teamsQuery = useQuery({
    queryKey: ["teams", "pick", "200"],
    queryFn: () => api.get<{ items: TeamPick[] }>("/teams?limit=200"),
  });

  const inviteMutation = useMutation({
    mutationFn: (teamId: string) =>
      api.post<unknown>(`/organizer/tournaments/${tournament.id}/invites`, { teamId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["organizer", "tournament-invites", tournament.id] });
    },
  });

  const statusByTeam = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of invitesQuery.data?.items ?? []) {
      map.set(row.teamId, row.status);
    }
    return map;
  }, [invitesQuery.data]);

  const teams = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    const all = teamsQuery.data?.items ?? [];
    if (!needle) return all;
    return all.filter(
      (team) =>
        team.name.toLowerCase().includes(needle) || (team.tag ?? "").toLowerCase().includes(needle),
    );
  }, [teamsQuery.data, keyword]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SectionTitle title="邀请战队" hint="INVITE TEAMS / 队级邀请 · 队长回应" />
        <Input
          className="h-8 w-48 font-mono text-[12px]"
          placeholder="搜队名 / 队标"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => onOpenChange(false)}
        >
          收起
        </Button>
      </div>
      {invitesQuery.data?.items?.length ? (
        <div className="flex flex-wrap gap-1.5">
          {invitesQuery.data.items.map((row) => (
            <Badge key={row.id} tone={row.status === "pending" ? "ember" : row.status === "accepted" ? "ion" : "muted"}>
              {row.team?.name ?? row.teamId.slice(0, 8)} ·{" "}
              {row.status === "pending" ? "等回应" : row.status === "accepted" ? "已接受" : "已拒绝"}
            </Badge>
          ))}
        </div>
      ) : null}
      {teamsQuery.isLoading ? (
        <p className="py-3 text-[12px] text-muted">战队列表装载中…</p>
      ) : teamsQuery.isError ? (
        <p className="py-3 font-mono text-[12px] text-flare">
          {(teamsQuery.error as Error)?.message ?? "战队列表读取失败"}
        </p>
      ) : (
        <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
          {teams.length === 0 ? (
            <p className="py-3 text-[12px] text-muted">没有匹配的战队。</p>
          ) : (
            teams.map((team) => {
              const status = statusByTeam.get(team.id);
              const pending = status === "pending";
              return (
                <div
                  key={team.id}
                  className="flex items-center gap-2 border border-line/50 bg-void/40 px-2.5 py-1.5"
                >
                  <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                    {team.name}
                    {team.tag ? (
                      <span className="ml-1.5 font-mono text-[11px] text-muted">[{team.tag}]</span>
                    ) : null}
                  </span>
                  {pending ? (
                    <span className="font-mono text-[11px] text-ember">等回应</span>
                  ) : status === "accepted" ? (
                    <span className="font-mono text-[11px] text-ion">已报名</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={inviteMutation.isPending}
                      onClick={() => inviteMutation.mutate(team.id)}
                    >
                      <UserPlus className="h-3 w-3" />
                      邀请
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
      {inviteMutation.isError ? (
        <p className="font-mono text-[12px] text-flare">
          {(inviteMutation.error as Error)?.message ?? "邀请失败"}
        </p>
      ) : null}
      <p className="font-mono text-[11px] leading-relaxed text-muted">
        邀请发给对方队长，队长在弹窗里接受即自动报名；拒绝只留痕。直接添加战队进名单是管理员权限。
      </p>
    </div>
  );
}
