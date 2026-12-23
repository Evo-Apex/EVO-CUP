import { Globe, MessageSquare, Radio, Trophy, Users } from "lucide-react";
import { useEffect, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { PageHeader, TeamLogo } from "@/components/hud";
import { Seo } from "@/components/Seo";
import { Select } from "@/components/ui/form";
import { ChatPanel } from "@/features/chat/ChatPanel";
import type { ChatRoom } from "@/features/chat/useChat";
import { useUnread } from "@/features/chat/useUnread";
import { api, qk } from "@/lib/api";
import type { TeamView, TournamentView } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/auth";

/**
 * 站内频道页：世界 / 我的战队 / 赛事 三个频道入口。
 *
 * 频道选择全部落在 URL query 上（?room=&roomId=），刷新、分享、前进后退
 * 都回到同一个频道；ChatPanel 用 `room:roomId` 作 key，参数一变整块重挂，
 * 不会把上一个频道的历史带到下一个频道里。
 */

/** URL 里的频道白名单：坏链接一律回落到世界频道，不把脏参数发给后端。 */
function parseRoom(raw: string | null): ChatRoom {
  return raw === "team" || raw === "tournament" ? raw : "global";
}

const CHANNEL_KINDS: {
  value: ChatRoom;
  label: string;
  hint: string;
  icon: typeof Globe;
}[] = [
  { value: "global", label: "世界", hint: "全站公开频道", icon: Globe },
  { value: "team", label: "我的战队", hint: "队内频道", icon: Users },
  { value: "tournament", label: "赛事", hint: "报名与赛况讨论", icon: Trophy },
];

/** 赛事状态优先级：进行中 / 报名中排最前，方便开赛前聊天。 */
const STATUS_PRIORITY: Record<string, number> = {
  ongoing: 0,
  checkin: 1,
  registering: 2,
  draft: 3,
  finished: 4,
  cancelled: 5,
};

const STATUS_GROUP_LABEL: Record<string, string> = {
  ongoing: "进行中",
  checkin: "签到中",
  registering: "报名中",
  draft: "筹备中",
  finished: "已结束",
  cancelled: "已取消",
};

export default function Chat() {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);

  const [searchParams, setSearchParams] = useSearchParams();
  const room = parseRoom(searchParams.get("room"));
  const roomId = (searchParams.get("roomId") ?? "").trim();

  // 这里声明「当前频道」，未读统计据此把它从红点里排除，并让 ChatPanel 收到消息后标记已读。
  const { unreadOf } = useUnread({ room, roomId });

  const myTeamsQuery = useQuery({
    queryKey: qk.myTeams(),
    queryFn: () => api.get<{ items: TeamView[] }>("/me/teams"),
    enabled: Boolean(token),
    staleTime: 30_000,
  });
  const myTeams = myTeamsQuery.data?.items ?? [];

  // 左栏的未读数：世界频道只有一间，战队频道按「我的每支队」累加。
  // 赛事频道不做汇总：全站赛事太多，只为红点去统计几十间房不划算。
  const globalUnread = unreadOf("global");
  const teamUnread = myTeams.reduce((sum, team) => sum + unreadOf("team", team.id), 0);

  const tournamentsQuery = useQuery({
    queryKey: qk.tournaments(),
    queryFn: () => api.get<{ items: TournamentView[] }>("/tournaments"),
    staleTime: 60_000,
  });
  const tournaments = tournamentsQuery.data?.items ?? [];

  // 进行中 → 报名中 → … 排好序，下拉与自动选中都按这个顺序来。
  const sortedTournaments = useMemo(
    () =>
      [...tournaments].sort(
        (a, b) =>
          (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9),
      ),
    [tournaments],
  );

  const groupedTournaments = useMemo(() => {
    const groups: { label: string; items: TournamentView[] }[] = [];
    for (const tournament of sortedTournaments) {
      const label = STATUS_GROUP_LABEL[tournament.status] ?? "其他";
      const group = groups.find((item) => item.label === label);
      if (group) group.items.push(tournament);
      else groups.push({ label, items: [tournament] });
    }
    return groups;
  }, [sortedTournaments]);

  /** 切频道：roomId 只在非 global 频道保留，URL 保持干净。 */
  const switchTo = (nextRoom: ChatRoom, nextId?: string) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("room", nextRoom);
        const id = (nextId ?? "").trim();
        if (nextRoom === "global" || !id) next.delete("roomId");
        else next.set("roomId", id);
        return next;
      },
      { replace: true },
    );
  };

  // 点了「我的战队 / 赛事」但还没有 roomId 时，自动落到第一支战队 / 第一场赛事，
  // 用户不用多点一下；列表还没加载出来就等数据到了再跳。
  useEffect(() => {
    if (room === "team" && !roomId && myTeams.length > 0) {
      switchTo("team", myTeams[0].id);
    }
    if (room === "tournament" && !roomId && sortedTournaments.length > 0) {
      switchTo("tournament", sortedTournaments[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, roomId, myTeams.length, sortedTournaments.length]);

  const activeTeam = myTeams.find((team) => team.id === roomId) ?? null;
  const activeTournament = tournaments.find((item) => item.id === roomId) ?? null;

  const panelTitle =
    room === "global"
      ? "世界频道"
      : room === "team"
        ? activeTeam
          ? `${activeTeam.name} · 战队频道`
          : "战队频道"
        : activeTournament
          ? activeTournament.title
          : "赛事频道";

  const panelSubtitle =
    room === "global"
      ? "全站公开频道：约战、找人、聊版本，请遵守社区守则。"
      : room === "team"
        ? "队内频道：约训、换人、赛后复盘。"
        : "赛事频道：报名咨询、赛况讨论与主办方通知都在这里。";

  return (
    <div className="space-y-6">
      <Seo
        title="站内频道"
        description="世界频道、战队频道与赛事频道：实时聊天、禁言风控与消息同步。"
        canonicalPath="/chat"
      />

      <PageHeader
        eyebrow="COMMS · 站内频道"
        title="站内频道"
        description="世界频道、战队频道、赛事频道三线并行，消息实时到达。200 字以内，发言前请看清频道归属。"
        actions={
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
            <MessageSquare className="h-3.5 w-3.5 text-ember" />
            {user ? `在线 ID · ${user.username}` : "未登录 · 频道需登录"}
          </div>
        }
      />

      <div className="grid items-start gap-4 lg:grid-cols-[236px_minmax(0,1fr)]">
        {/* 左栏：频道入口 */}
        <aside className="space-y-3 lg:sticky lg:top-20">
          {/* 频道类型：移动端三格横排，桌面竖排 */}
          <div className="grid grid-cols-3 gap-1.5 lg:grid-cols-1">
            {CHANNEL_KINDS.map((kind) => {
              const active = room === kind.value;
              const Icon = kind.icon;
              const kindUnread =
                kind.value === "global" ? globalUnread : kind.value === "team" ? teamUnread : 0;
              return (
                <button
                  key={kind.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => switchTo(kind.value)}
                  className={cn(
                    "clip-notch-sm group relative flex items-center gap-2.5 border px-3 py-2.5 text-left transition-colors lg:px-3.5",
                    active
                      ? "border-ember/60 bg-ember/10"
                      : "border-line/80 bg-void/40 hover:border-ember/40 hover:bg-white/[0.03]",
                  )}
                >
                  <span
                    className={cn(
                      "clip-notch-sm flex h-8 w-8 shrink-0 items-center justify-center border",
                      active ? "border-ember/60 bg-ember/15 text-ember" : "border-line text-muted",
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span
                      className={cn(
                        "block truncate font-display text-[13px] font-semibold uppercase tracking-[0.1em]",
                        active ? "text-ember" : "text-ink",
                      )}
                    >
                      {kind.label}
                    </span>
                    <span className="hidden font-mono text-[10px] uppercase tracking-[0.18em] text-muted/70 lg:block">
                      {kind.hint}
                    </span>
                  </span>
                  {kindUnread > 0 && !active ? (
                    <span className="ml-auto shrink-0 bg-ember px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[color:var(--on-accent)]">
                      {kindUnread > 99 ? "99+" : kindUnread}
                    </span>
                  ) : null}
                  {active ? (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-ember lg:inset-x-auto lg:inset-y-0 lg:left-0 lg:h-auto lg:w-0.5" />
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* 我的战队（非战队频道时桌面也常驻，移动端收起来） */}
          <div
            className={cn(
              "hud-frame clip-notch-sm border border-line/80 bg-panel/60 p-2.5",
              room !== "team" && "hidden lg:block",
            )}
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
                我的战队
              </span>
              <span className="font-mono text-[11px] tabular-nums text-muted/60">
                {myTeams.length}
              </span>
            </div>

            {!token ? (
              <p className="px-1 pb-1 text-[12px] leading-relaxed text-muted">
                登录后显示所在战队。
                <Link to="/login" className="ml-1 text-ember hover:underline">
                  去登录
                </Link>
              </p>
            ) : myTeamsQuery.isLoading ? (
              <div className="space-y-1.5 px-1">
                {[0, 1].map((index) => (
                  <div key={index} className="h-9 animate-pulse bg-white/[0.04]" />
                ))}
              </div>
            ) : myTeams.length === 0 ? (
              <p className="px-1 pb-1 text-[12px] leading-relaxed text-muted">
                还没加入任何战队。
                <Link to="/teams" className="ml-1 text-ember hover:underline">
                  去战队名录
                </Link>
              </p>
            ) : (
              <div className="space-y-1">
                {myTeams.map((team) => {
                  const active = room === "team" && team.id === roomId;
                  const teamUnreadCount = unreadOf("team", team.id);
                  return (
                    <button
                      key={team.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => switchTo("team", team.id)}
                      className={cn(
                        "flex w-full items-center gap-2 border px-2 py-1.5 text-left transition-colors",
                        active
                          ? "border-ember/50 bg-ember/10"
                          : "border-transparent hover:border-line hover:bg-white/[0.03]",
                      )}
                    >
                      <TeamLogo src={team.logoUrl} name={team.name} size="xs" />
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block truncate text-[12px] font-medium tracking-[0.04em]",
                            active ? "text-ember" : "text-ink",
                          )}
                        >
                          {team.name}
                        </span>
                        <span className="block font-mono text-[10px] uppercase tracking-[0.16em] text-muted/70">
                          {team.tag} · {team.memberCount}/4
                        </span>
                      </span>
                      {teamUnreadCount > 0 && !active ? (
                        <span className="shrink-0 bg-ember px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[color:var(--on-accent)]">
                          {teamUnreadCount > 99 ? "99+" : teamUnreadCount}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 赛事下拉（同上：非赛事频道时桌面常驻） */}
          <div
            className={cn(
              "hud-frame clip-notch-sm border border-line/80 bg-panel/60 p-2.5",
              room !== "tournament" && "hidden lg:block",
            )}
          >
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="font-mono text-[11px] uppercase tracking-[0.24em] text-muted">
                赛事频道
              </span>
              <Trophy className="h-3.5 w-3.5 text-muted/60" />
            </div>

            {tournamentsQuery.isLoading ? (
              <div className="h-9 animate-pulse bg-white/[0.04]" />
            ) : sortedTournaments.length === 0 ? (
              <p className="px-1 pb-1 text-[12px] leading-relaxed text-muted">
                暂时没有可聊的赛事。
                <Link to="/tournaments" className="ml-1 text-ember hover:underline">
                  去赛事大厅
                </Link>
              </p>
            ) : (
              <>
                <Select
                  value={room === "tournament" ? roomId : ""}
                  onChange={(event) => switchTo("tournament", event.target.value)}
                  aria-label="选择赛事频道"
                  className="h-9 text-[12px]"
                >
                  <option value="" disabled>
                    选择一场赛事
                  </option>
                  {groupedTournaments.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.items.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
                <p className="mt-1.5 px-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted/60">
                  {sortedTournaments.length} 场可选 · 按赛程排序
                </p>
              </>
            )}
          </div>

          <div
            className={cn(
              "hidden items-center gap-2 px-1 font-mono text-[10px] uppercase tracking-[0.18em] text-muted/60 lg:flex",
            )}
          >
            <Radio className="h-3 w-3" />
            频道消息实时同步
          </div>
        </aside>

        {/* 右栏：消息区 */}
        <ChatPanel
          key={`${room}:${roomId}`}
          room={room}
          roomId={roomId}
          title={panelTitle}
          subtitle={panelSubtitle}
          heightClass="h-[calc(100dvh-15rem)] min-h-[460px] max-h-[860px]"
          emptyHint={
            room === "global"
              ? "世界频道还没有人开口，来打个招呼，或者喊一句「三排差一」试试。"
              : room === "team"
                ? "队内频道还没有消息，约一场训练赛、定一个战术点位都行。"
                : "这场赛事的频道还没人发言，报名问题、赛况吐槽都可以放在这里。"
          }
        />
      </div>
    </div>
  );
}
