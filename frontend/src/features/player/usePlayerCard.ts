import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { api, qk } from "@/lib/api";
import { normalizeRank, rankLabel } from "@/lib/ranks";
import type {
  PlayerProfile,
  PlayerRecentMatch,
  PlayerStats,
  PlayerTeamHistoryItem,
  RankTier,
  PlayerTeamRole,
  Position,
} from "@/lib/types";
import { readElo, type EloReadout, type EloSource } from "./elo";

/**
 * 入口页能提供的「公开可见」字段。
 * 后端 GET /api/players/:id 还没上线（或返回 404）时，卡片用它们渲染降级版本，
 * 保证从战队阵容 / 选手榜点进来不会白屏。
 */
export interface PlayerCardFallback {
  username?: string;
  avatarUrl?: string;
  rankTier?: RankTier | "";
  rankTierLabel?: string;
  teamName?: string;
}

/** 卡片渲染用的视图模型：把接口数据与兜底数据合并成「一定有值」的形状。 */
export interface PlayerCardView {
  userId: string;
  username: string;
  avatarUrl: string;
  eaId: string;
  rankTier: RankTier | "";
  rankTierLabel: string;
  bio: string;
  favoriteLegends: string[];
  preferredRoles: Position[];
  createdAt: string | null;
  team: PlayerProfile["team"];
  teamHistory: PlayerTeamHistoryItem[];
  /** null = 战绩接口不可用（降级）；对象 = 真实数据（可能是全零）。 */
  stats: PlayerStats | null;
  /** null = 战绩接口不可用（降级）；[] = 接口正常但确实没有比赛。 */
  recentMatches: PlayerRecentMatch[] | null;
  /** 个人 ELO（EVO 计分模式）；没有结算过任何一局时 hasData=false，展示「暂无」。 */
  elo: EloReadout;
  /** true 表示当前展示的是兜底数据，界面会给出提示与重试入口。 */
  degraded: boolean;
}

const TEAM_ROLES: PlayerTeamRole[] = ["captain", "member", "sub"];

/** 后端返回的 role 是字符串，类型收窄一下，避免脏数据把 RoleBadge 渲染成空白。 */
function asTeamRole(value: unknown): PlayerTeamRole {
  return TEAM_ROLES.includes(value as PlayerTeamRole) ? (value as PlayerTeamRole) : "member";
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function count(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 后端字段可能因版本差异缺失 / 为 null：统一补成 0，别让 UI 出现 NaN。 */
function normalizeStats(stats: PlayerStats | null | undefined): PlayerStats {
  return {
    kills: count(stats?.kills),
    matches: count(stats?.matches),
    points: count(stats?.points),
    wins: count(stats?.wins),
    bestPlacement: count(stats?.bestPlacement),
    rank: count(stats?.rank),
  };
}

/** 只有队伍名可用时的伪战队对象（没有 teamId，所以不渲染战队主页链接）。 */
function fallbackTeam(name?: string): PlayerProfile["team"] {
  const teamName = text(name);
  if (!teamName) return null;
  return { teamId: "", name: teamName, tag: "", logoUrl: "", role: "member" };
}

function normalizeTeam(profile: PlayerProfile): PlayerProfile["team"] {
  const team = profile.team;
  if (!team || !text(team.name)) return null;
  return {
    teamId: text(team.teamId),
    name: text(team.name),
    tag: text(team.tag),
    logoUrl: text(team.logoUrl),
    role: asTeamRole(team.role),
  };
}

function normalizeHistory(items: unknown): PlayerTeamHistoryItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item): item is PlayerTeamHistoryItem => Boolean(item) && typeof item === "object")
    .map((item) => ({
      teamId: text(item.teamId),
      name: text(item.name),
      tag: text(item.tag),
      logoUrl: text(item.logoUrl),
      role: asTeamRole(item.role),
      joinedAt: text(item.joinedAt),
      current: Boolean(item.current),
    }))
    .filter((item) => item.name.length > 0);
}

function normalizeMatches(items: unknown): PlayerRecentMatch[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item): item is PlayerRecentMatch => Boolean(item) && typeof item === "object")
    .map((item, index) => ({
      // key 缺失时退回下标：React 列表仍然稳定，不至于整表渲染失败。
      key: text(item.key) || `match-${index}`,
      tournamentId: text(item.tournamentId),
      tournamentTitle: text(item.tournamentTitle),
      matchNumber: count(item.matchNumber),
      mapName: text(item.mapName),
      placement: count(item.placement),
      kills: count(item.kills),
      points: count(item.points),
      playedAt: item.playedAt ?? null,
    }));
}

/** 接口数据 → 视图模型；接口里空的展示字段用入口页传进来的兜底值补齐。 */
function toView(profile: PlayerProfile, userId: string, fallback?: PlayerCardFallback): PlayerCardView {
  return {
    userId: text(profile.userId) || userId,
    username: text(profile.username) || text(fallback?.username) || "未知选手",
    avatarUrl: text(profile.avatarUrl) || text(fallback?.avatarUrl),
    eaId: text(profile.eaId),
    rankTier: normalizeRank(profile.rankTier) || normalizeRank(fallback?.rankTier),
    rankTierLabel:
      text(profile.rankTierLabel) || text(fallback?.rankTierLabel) || rankLabel(profile.rankTier || fallback?.rankTier),
    bio: text(profile.bio),
    favoriteLegends: Array.isArray(profile.favoriteLegends)
      ? profile.favoriteLegends.map(text).filter((item) => item.length > 0)
      : [],
    preferredRoles: Array.isArray(profile.preferredRoles) ? profile.preferredRoles : [],
    createdAt: profile.createdAt ?? null,
    team: normalizeTeam(profile) ?? fallbackTeam(fallback?.teamName),
    teamHistory: normalizeHistory(profile.teamHistory),
    stats: normalizeStats(profile.stats),
    recentMatches: normalizeMatches(profile.recentMatches),
    // eloRating / eloGames 还没进 lib/types 的 PlayerProfile（lead 在接线），
    // 这里按扩展类型读一次：后端已经在同一个回包里下发，不用为它多打一次接口。
    elo: readElo(profile as PlayerProfile & EloSource),
    degraded: false,
  };
}

/** 只有兜底数据时拼出的降级卡片：战绩类字段留 null，界面显示「暂不可用」而不是假的 0。 */
function degradedView(userId: string, fallback?: PlayerCardFallback): PlayerCardView {
  return {
    userId,
    username: text(fallback?.username) || "未知选手",
    avatarUrl: text(fallback?.avatarUrl),
    eaId: "",
    rankTier: normalizeRank(fallback?.rankTier),
    rankTierLabel: text(fallback?.rankTierLabel) || rankLabel(fallback?.rankTier),
    bio: "",
    favoriteLegends: [],
    preferredRoles: [],
    createdAt: null,
    team: fallbackTeam(fallback?.teamName),
    teamHistory: [],
    stats: null,
    recentMatches: null,
    // 降级卡片只有列表页的公开字段，没有 ELO 可读：显示「暂无」而不是假分数。
    elo: readElo(null),
    degraded: true,
  };
}

function hasFallbackData(fallback?: PlayerCardFallback): boolean {
  return Boolean(
    text(fallback?.username) || text(fallback?.teamName) || text(fallback?.rankTier),
  );
}

/**
 * 选手卡片的数据源。
 *
 * 只有对话框真正打开时才请求（列表页可能渲染几十行，不打开就不该打接口）；
 * 404 / 接口未上线属于「能力不存在」而不是「网络抖动」，因此 retry:false，
 * 由用户点重试决定是否再试，避免打开一次卡片连打三次 404。
 */
export function usePlayerCard({
  userId,
  open,
  fallback,
}: {
  userId: string | null;
  open: boolean;
  fallback?: PlayerCardFallback;
}) {
  const query = useQuery({
    queryKey: qk.player(userId ?? "unknown"),
    queryFn: () => api.playerProfile(userId as string),
    enabled: open && Boolean(userId),
    retry: false,
    staleTime: 60_000,
  });

  const error = (query.error as Error | null) ?? null;
  const canDegrade = hasFallbackData(fallback);
  const degraded = Boolean(userId) && query.isError && canDegrade;

  let data: PlayerCardView | null = null;
  if (userId) {
    if (query.data) {
      data = toView(query.data, userId, fallback);
    } else if (degraded) {
      data = degradedView(userId, fallback);
    }
  }

  return {
    data,
    /** 首次加载（尚未拿到任何可展示内容）。 */
    isLoading: Boolean(userId) && open && query.isLoading,
    /** 阻断性错误：没有兜底数据可展示时才非空。 */
    error: query.isError && !degraded ? error : null,
    /** 降级展示时把原始错误带出去，作为横幅里的附加说明。 */
    degradedReason: degraded ? error : null,
    degraded,
    canRetry: Boolean(userId) && (query.isError || query.isFetching),
    isFetching: query.isFetching,
    retry: () => void query.refetch(),
  };
}

/** 弹窗开关 + 当前选中的选手；四个入口页共用同一套状态，免得各写一份。 */
export function usePlayerCardDialog() {
  const [selection, setSelection] = useState<{ userId: string | null; fallback?: PlayerCardFallback }>({
    userId: null,
  });
  const [open, setOpen] = useState(false);

  const openPlayer = useCallback((userId: string | null | undefined, fallback?: PlayerCardFallback) => {
    if (!userId) return;
    setSelection({ userId, fallback });
    setOpen(true);
  }, []);

  return {
    openPlayer,
    dialogProps: {
      userId: selection.userId,
      fallback: selection.fallback,
      open,
      onOpenChange: setOpen,
    },
  };
}
