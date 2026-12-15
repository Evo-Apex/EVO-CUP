export type UserRole = "player" | "captain" | "organizer" | "maintainer" | "admin";

/** 选手 / 战队的赛事组审核状态。 */
export type VerifyStatus = "none" | "pending" | "approved" | "rejected";

/** 段位 8 档（与后端 model.RankTier 一一对应）。RP 已从产品中移除。 */
export type RankTier =
  | "rookie"
  | "bronze"
  | "silver"
  | "gold"
  | "platinum"
  | "diamond"
  | "master"
  | "predator";

/** 战队里的常用位置：一号位、二号位、三号位。 */
export type Position = "slot1" | "slot2" | "slot3";

export interface User {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  eaId: string;
  steamId: string;
  preferredRoles: Position[] | null;
  /** 本命传奇（选手卡片），玩家在个人资料里维护。 */
  favoriteLegends: string[];
  /** 平台昵称（展示名）；Username 仍是登录名。 */
  nickname?: string;
  /** 赛事组联系用 QQ。 */
  qq?: string;
  /** 上赛季排位数据图；历史段位图在 historyRankScreenshotUrl。 */
  historyRankScreenshotUrl?: string;
  verifyStatus?: VerifyStatus;
  verifyNote?: string;
  verifiedAt?: string | null;
  /** 接受转会：开启后出现在队长的转会选人池。 */
  openToTransfer?: boolean;
  /** 可接受雇佣兵邀请（临时补位，不改变所属战队）。 */
  mercenaryAvailable?: boolean;
  /** 可选直播平台；liveUrl 是直播间或视频链接。 */
  livePlatform?: "" | "douyin" | "bilibili" | "douyu";
  liveUrl?: string;
  rankTier: RankTier | "";
  /** 后端给的中文段位名，前端不自己拼。 */
  rankTierLabel?: string;
  /** 最高段位：历史上到过的最高一档；空串表示老用户没补填，按 rankTier 兜底。 */
  bestRankTier?: RankTier | "";
  rankScreenshotUrl: string;
  avatarUrl: string;
  bio: string;
  createdAt: string;
  updatedAt: string;
}

export interface TeamMemberView {
  userId: string;
  username: string;
  /** 个人资料里的昵称（报名阵容用），没填时为空串；旧后端不返回。 */
  nickname?: string;
  eaId: string;
  avatarUrl: string;
  rankTier: RankTier | "";
  rankTierLabel?: string;
  preferredRoles: Position[] | null;
  role: "captain" | "member" | "sub";
  joinedAt: string;
}

export interface TeamView {
  id: string;
  name: string;
  tag: string;
  logoUrl: string;
  description: string;
  captainId: string;
  /** 本队生效中的雇佣兵人数（2026-12-15 起报名时最多算 2 人进人数）。 */
  mercenaryCount?: number;
  /** 已废弃：入队只走转会邀请（2026-12-15 起），前端不再展示邀请码。 */
  inviteCode?: string;
  verifyStatus?: VerifyStatus;
  verifyNote?: string;
  verifiedAt?: string | null;
  /**
   * 战队启用状态：suspended 冻结对外动作（发邀请 / 发转会邀请 / 接受入队 / 报名一律 409），
   * 后台管理不受限。与后端 model.Team.Status 同源（0015_team_status.sql）。
   */
  status?: "active" | "suspended";
  suspendedAt?: string | null;
  memberCount: number;
  members: TeamMemberView[];
  createdAt: string;
}

export interface TeamBrief {
  id: string;
  name: string;
  tag: string;
  logoUrl: string;
}

export interface LFTView {
  id: string;
  userId: string;
  username: string;
  eaId: string;
  avatarUrl: string;
  note: string;
  preferredRoles: Position[] | null;
  rankTier: RankTier | "";
  rankTierLabel?: string;
  rankScreenshotUrl: string;
  status: string;
  createdAt: string;
}

export interface InviteView {
  id: string;
  status: string;
  createdAt: string;
  team: TeamBrief | null;
  user?: TeamBrief | null;
}

/** checkin 沿用旧值：2026-12-15 取消签到后，它表示「报名已截止、等开赛」（开赛前 3 小时起）。 */
export type TournamentStatus =
  | "draft"
  | "registering"
  | "checkin"
  | "ongoing"
  | "finished"
  | "cancelled";

export type TournamentFormat = "points" | "match_point";

/** 赛事来源：官方自办 / 社区（用户申请或自助发布）。 */
export type TournamentKind = "official" | "community";

/** 比赛模式：大逃杀 20 队 / 娱乐 4 队 / 竞技场 2 队 3v3。 */
export type TournamentMode = "battle_royale" | "casual" | "arena";

/** 报名阵容里的一名选手快照（昵称 / EA ID / 段位 / 段位截图）。 */
export interface RegistrationRosterEntry {
  nickname: string;
  eaId: string;
  rankTier: RankTier | "";
  rankScreenshotUrl: string;
}

export interface RegistrationView {
  id: string;
  status: "pending" | "confirmed" | "waitlist" | "disqualified";
  waitlistPos: number;
  createdAt: string;
  team: TeamBrief | null;
  teamSize: number;
  totalPoints: number;
  rank: number;
  /**
   * 报名资料：只有提交者自己的 myRegistration 与后台名单会填值，
   * 公开报名列表一律为空，前端请按可选字段处理。
   */
  contactQq?: string;
  lastRankScreenshotUrl?: string;
  seasonBadges?: string[];
  roster?: RegistrationRosterEntry[];
}

export interface TournamentView {
  id: string;
  slug: string;
  title: string;
  description: string;
  coverUrl: string;
  /** 品牌主题：apexnexus（站点默认）/ evo-cup（专门主题）。 */
  brand: string;
  startsAt: string;
  /** 报名截止时间：开赛前 3 小时。 */
  registrationClosesAt: string;
  maxTeams: number;
  format: TournamentFormat;
  kind: TournamentKind;
  kindLabel?: string;
  mode: TournamentMode;
  modeLabel?: string;
  teamSize: number;
  /** 是否允许雇佣兵临时补位（每队首发最多 2 名）。 */
  mercenaryEnabled?: boolean;
  /** 计分模式：algs / elo（EVO Evaluator）。 */
  scoringMode?: "algs" | "elo";
  scoringModeLabel?: string;
  division: Division | string;
  matchPointThreshold: number;
  killsCapPerMatch: number;
  totalMatches: number;
  /** 跳点板：地图 key 与选点模式（random / algs / weak）。 */
  dropMap: string;
  dropMode: string;
  status: TournamentStatus;
  confirmedCount: number;
  waitlistCount: number;
  registeredCount: number;
  roundsPlayed: number;
  champion?: TeamBrief | null;
  roomCodeUnlocked: boolean;
  myRegistration?: RegistrationView | null;
  createdAt: string;
}

export interface MatchLine {
  matchNumber: number;
  mapName?: string;
  placement: number;
  kills: number;
  points: number;
}

export interface StandingRow {
  rank: number;
  teamId: string;
  name: string;
  tag: string;
  logoUrl: string;
  totalPoints: number;
  totalKills: number;
  rounds: number;
  bestMatchPoints: number;
  bestMatchKills: number;
  lastPlacement: number;
  matchPointEligible: boolean;
  champion: boolean;
  matches: MatchLine[] | null;
}

export interface StandingsView {
  tournamentId: string;
  status: TournamentStatus;
  format: TournamentFormat;
  roundsPlayed: number;
  matchPointThreshold: number;
  totalMatches: number;
  frozen: boolean;
  updatedAt: string;
  champion?: TeamBrief | null;
  rows: StandingRow[];
}

export interface MatchResultView {
  teamId: string;
  teamName: string;
  teamTag: string;
  logoUrl: string;
  placement: number;
  kills: number;
  points: number;
}

export interface MatchView {
  id: string;
  tournamentId: string;
  matchNumber: number;
  mapName: string;
  status: "scheduled" | "live" | "completed";
  startedAt?: string | null;
  finishedAt?: string | null;
  results: MatchResultView[] | null;
}

export interface AuthResult {
  token: string;
  user: User;
}

export interface TournamentDetailResponse {
  tournament: TournamentView;
  registrations: RegistrationView[];
}

/** 观战申请状态：申请自动通过，撤回 / 拒绝后仍保留记录。 */
export type SpectatorStatus = "approved" | "rejected" | "withdrawn";

/** 接口里的观战状态：none 表示当前用户还没申请过（不是数据库取值）。 */
export type SpectatorStateStatus = SpectatorStatus | "none";

/** GET /api/tournaments/:id/spectate 的响应。房间码只对 approved 下发。 */
export interface SpectatorView {
  status: SpectatorStateStatus;
  spectatorCount: number;
  roomCodeUnlocked: boolean;
  roomCode: string;
  roomCodeMessage: string;
}

/** POST /api/tournaments/:id/spectate 的响应。 */
export interface SpectatorApplyResult {
  status: SpectatorStatus;
  spectatorCount: number;
}

/** 后台观战名单的一行（不含邮箱等敏感信息）。 */
export interface SpectatorAdminItem {
  id: string;
  userId: string;
  username: string;
  eaId: string;
  avatarUrl: string;
  status: SpectatorStatus;
  createdAt: string;
  updatedAt: string;
}

export type CalendarEventType = "registration_close" | "start" | "match";

export interface CalendarEvent {
  id: string;
  type: CalendarEventType;
  title: string;
  subtitle: string;
  startsAt: string;
  endsAt?: string | null;
  allDay: boolean;
  tournamentId: string;
  tournamentSlug: string;
  tournamentTitle: string;
  status: TournamentStatus;
  format: TournamentFormat;
  coverUrl: string;
  myStatus?: string;
  teamName?: string;
  matchNumber?: number;
  mapName?: string;
  roomCodeReady: boolean;
}

export interface CalendarView {
  from: string;
  to: string;
  items: CalendarEvent[];
  counts: Record<string, number>;
}

export type Division = "elite" | "challenger" | "rookie";

export interface NewsPost {
  id: string;
  slug: string;
  title: string;
  summary: string;
  body: string;
  coverUrl: string;
  tags: string[];
  pinned: boolean;
  status: "draft" | "published";
  authorId: string;
  authorName: string;
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PointsOverview {
  division: string;
  tournaments: number;
  teams: number;
  players: number;
  matches: number;
  kills: number;
  topTeams: {
    teamId: string;
    name: string;
    tag: string;
    logoUrl: string;
    points: number;
    wins: number;
  }[];
  topPlayers: {
    userId: string;
    username: string;
    teamName: string;
    kills: number;
    matches: number;
    bestPlacement: number;
  }[];
}

export interface PointsStandingRow {
  rank: number;
  teamId: string;
  name: string;
  tag: string;
  logoUrl: string;
  points: number;
  tournaments: number;
  wins: number;
  kills: number;
  bestRank: number;
  lastEventAt?: string | null;
}

export interface PointsPlayerRow {
  rank: number;
  userId: string;
  username: string;
  teamId: string;
  teamName: string;
  tag: string;
  logoUrl: string;
  kills: number;
  matches: number;
  points: number;
  wins: number;
  bestPlacement: number;
}

export interface AdminStats {
  users: number;
  teams: number;
  tournaments: number;
  registrations: number;
  news: number;
  ongoing: number;
  waitlist: number;
  recentRegistrations: {
    teamName: string;
    tournamentTitle: string;
    status: string;
    createdAt: string;
  }[];
  statusBreakdown: { status: string; count: number }[];
}

/** 站内通知：报名/候补/判负/结算等节点写给队长的一条消息。 */
export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  link: string;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationList {
  items: Notification[];
  unread: number;
}

/** 管理操作审计流水：谁在什么时候对什么做了什么。 */
export interface AuditLog {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string;
  createdAt: string;
}

export type HallPostType = "recruit" | "lfg" | "clip";

export interface HallPost {
  id: string;
  type: HallPostType;
  title: string;
  body: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  teamId?: string;
  teamName?: string;
  teamTag?: string;
  rankTier: string;
  positions: string[];
  region: string;
  contact: string;
  mediaUrl: string;
  coverUrl: string;
  slots: number;
  status: string;
  likes: number;
  commentCount: number;
  liked: boolean;
  createdAt: string;
}

export interface HallComment {
  id: string;
  postId: string;
  userId: string;
  username: string;
  avatarUrl: string;
  body: string;
  createdAt: string;
}

export interface FeedbackItem {
  id: string;
  type: "bug" | "feature" | "other";
  title: string;
  body: string;
  contact: string;
  page: string;
  status: "new" | "triaged" | "resolved";
  userId?: string;
  username?: string;
  createdAt: string;
}

export interface AnalyticsSummary {
  days: number;
  totals: {
    pageviews: number;
    sessions: number;
    visitors: number;
    registrations: number;
    users: number;
    hallPosts: number;
    feedback: number;
    /** UV（按原始 IP 去重，v33 · C10）。 */
    uniqueVisitors?: number;
    /** 被 bot=false 滤掉的行数（v33 · C10），卡片角标。 */
    botCount?: number;
  };
  daily: { date: string; pageviews: number; sessions: number; uv?: number }[];
  topPages: { path: string; views: number }[];
  topReferrers: { referrer: string; views: number }[];
  /** 地区 / 设备 / 来源 host / 脱敏 IP 的分布（v23）。 */
  regions?: { region: string; count: number }[];
  devices?: { device: string; count: number }[];
  referrers?: { host: string; count: number }[];
  /** IP 榜超管专属（v33 部署修补）：ip 是完整原始地址；非超管回包不带 IP 数据。 */
  ips?: { ip: string; count: number }[];
  /** 注册转化漏斗（v24 · 四段版 v33 · C10）：UV → PV → 会话 → 报名。 */
  funnel?: { uniqueVisitors?: number; pageviews: number; sessions: number; registrations: number; rate?: number };
  /** 地区 × 页面浏览量（v24）。 */
  regionPages?: { region: string; path: string; count: number }[];
  /** 来源五桶（v33 · C4）：按会话入口归桶，direct/search/social/referral/internal。 */
  sources?: { source: string; count: number }[];
  /** true = 超管，随包下发原始 IP 榜，前端渲染面板；缺省/false = 回包不带 IP 数据（v33 部署修补）。 */
  ipRawVisible?: boolean;
}

/* -------------------------------------------------------------------------
 * 跳点板（DROP BOARD）
 * ---------------------------------------------------------------------- */

/**
 * 跳点板上的一支队伍：第几个选（order）、选了哪个点（poi）。
 * 与后端 service.DropBoardTeam 一一对应，poi 为空表示还没轮到 / 还没选。
 */
export interface DropTeam {
  order: number;
  teamId: string;
  name: string;
  tag: string;
  logoUrl: string;
  poi: string;
  pickedAt?: string | null;
}

/** picking = 还在选点；complete = 全部队伍选完。 */
export type DropPhase = "picking" | "complete";

/** GET /api/tournaments/:id/drop-board 的响应。 */
export interface DropBoard {
  tournamentId: string;
  /** 地图 key（worlds-edge / broken-moon / storm-point / olympus / kings-canyon / edistrict）。 */
  map: string;
  /** 后端给的地图展示名，前端不自己拼。 */
  mapName: string;
  /** 当前选点模式（服务端落库值，前端切换只影响排序与下一次生成）。 */
  mode: DropMode;
  modeName: string;
  phase: DropPhase;
  /** 当前该谁选（1 起，complete 时等于队伍总数）。 */
  currentOrder: number;
  /** 当前顺位队伍 id，complete 时为空串。 */
  currentTeamId: string;
  /** 当前登录用户所在队伍中、在选点顺序里的那一支；未登录为空串。 */
  myTeamId: string;
  /** 只有「当前顺位队伍的队长」为 true。 */
  canPick: boolean;
  teams: DropTeam[];
}

/**
 * 跳点页的展示模式：
 * - random：按后端抽签顺序（真实选点顺位）
 * - algs  ：ALGS 常规赛种子顺位，强队先选
 * - weak  ：弱者优先，名次靠后的先选
 * 只是列表的排序视角，真正能选点的队伍永远以后端 currentTeamId 为准。
 */
export type DropMode = "random" | "algs" | "weak";

/* -------------------------------------------------------------------------
 * 选手卡片（PLAYER CARD）
 * ---------------------------------------------------------------------- */

/** 队长 / 队员；sub（替补）是 2026-12-15 以前的旧数据，现在一律算队员。 */
export type PlayerTeamRole = "captain" | "member" | "sub";

/** 战队历史上的一站：这名选手曾经 / 正在哪支队伍。 */
export interface PlayerTeamHistoryItem {
  teamId: string;
  name: string;
  tag: string;
  logoUrl: string;
  role: PlayerTeamRole;
  joinedAt: string;
  /** 是否当前所在的队伍。 */
  current: boolean;
}

/** 最近比赛表格的一行。 */
export interface PlayerRecentMatch {
  key: string;
  tournamentId: string;
  tournamentTitle: string;
  matchNumber: number;
  mapName: string;
  placement: number;
  kills: number;
  points: number;
  playedAt?: string | null;
}

/** 选手统计卡：数值来自战队战绩归属到个人。 */
export interface PlayerStats {
  kills: number;
  matches: number;
  points: number;
  wins: number;
  bestPlacement: number;
  /** 榜单名次，0 表示未上榜。 */
  rank: number;
}

/** GET /api/players/:id 的响应；前端也会用公开数据拼出同结构兜底。 */
/** 一位 Apex 传奇（名单由后端 model.Legends 给出；icon 是 /assets/legends/ 下的文件名）。 */
export interface LegendOption {
  key: string;
  name: string;
  icon: string;
}

/** 选手卡片上的一条「比赛常用传奇」：裁判录分时记的，按局数从多到少。 */
export interface PlayerLegendStat {
  legend: string;
  name: string;
  icon: string;
  games: number;
}

/** 录分面板：某一局里可以记传奇的一个人（现任队员或本赛事借来的雇佣兵）。 */
export interface MatchLineupMember {
  userId: string;
  name: string;
  role: "captain" | "member" | "sub" | "mercenary";
}

/** GET /api/admin/matches/:id/legends 的响应。 */
export interface MatchLegendsView {
  legends: LegendOption[];
  teams: { teamId: string; members: MatchLineupMember[] }[];
  picks: { teamId: string; userId: string; legend: string }[];
}

export interface PlayerProfile {
  userId: string;
  username: string;
  avatarUrl: string;
  eaId: string;
  rankTier: RankTier | "";
  rankTierLabel?: string;
  bio: string;
  favoriteLegends: string[];
  preferredRoles: Position[];
  createdAt?: string | null;
  team: {
    teamId: string;
    name: string;
    tag: string;
    logoUrl: string;
    role: PlayerTeamRole;
  } | null;
  teamHistory: PlayerTeamHistoryItem[];
  stats: PlayerStats;
  recentMatches: PlayerRecentMatch[];
  /** 比赛里用得最多的传奇（最多 3 个）；老后端没有这个字段。 */
  matchLegends?: PlayerLegendStat[];
}

/* -------------------------------------------------------------------------
 * 转会（入队只走邀请；入队申请 2026-12-15 整套删掉）
 * ---------------------------------------------------------------------- */

/** 转会邀请（队长 → 选手），选手在收件箱处理。 */
export interface TransferOfferView {
  id: string;
  userId: string;
  fromTeamId?: string;
  toTeamId: string;
  message?: string;
  status: "pending" | "accepted" | "declined" | "cancelled";
  createdAt: string;
  handledAt?: string | null;
  user?: Pick<TeamMemberView, "userId" | "username" | "eaId" | "avatarUrl" | "rankTier">;
  fromTeam?: TeamBrief | null;
  toTeam?: TeamBrief | null;
}

/** 转会成功的记录（转会大厅 / 后台）。 */
export interface TransferView {
  id: string;
  userId: string;
  fromTeamId?: string;
  toTeamId: string;
  createdAt: string;
  user?: Pick<TeamMemberView, "userId" | "username" | "eaId" | "avatarUrl">;
  fromTeam?: TeamBrief | null;
  toTeam?: TeamBrief | null;
}

/* -------------------------------------------------------------------------
 * v23：组别汇总 / 后台批量 / 后台建用户
 * ---------------------------------------------------------------------- */

/** 赛事列表筛选用：库里出现过的组别及数量（含自定义组别）。 */
export interface DivisionSummary {
  division: string;
  label: string;
  count: number;
}

/** 后台批量删除结果（逐项成功/失败，失败项带原因）。 */
export interface BulkDeleteResult {
  results: { id: string; ok: boolean; error?: string }[];
  deleted: number;
  failed: number;
}

/** 后台代建用户入参。 */
export interface AdminUserCreateInput {
  username: string;
  email: string;
  password: string;
  role: UserRole;
  eaId?: string;
  nickname?: string;
}

/* -------------------------------------------------------------------------
 * v24：租借可视化 / 批量资源
 * ---------------------------------------------------------------------- */

/** 雇佣兵租借记录（赛事详情 / 战队页展示）。 */
export interface MercenaryLoanView {
  id: string;
  tournamentId?: string;
  tournamentTitle?: string;
  teamId: string;
  teamName?: string;
  teamTag?: string;
  userId: string;
  username?: string;
  nickname?: string;
  eaId?: string;
  createdAt: string;
  releasedAt?: string | null;
}

/**
 * 雇佣兵关系（2026-12-15）：队长邀请、选手同意后成立，一名选手最多当 3 支战队的雇佣兵，
 * 双方都能解除；lockedBy 有值时雇佣兵在这支队还没结束的赛事上场名单里，暂时不能解除。
 */
export type MercenaryContractStatus = "pending" | "active" | "declined" | "cancelled" | "ended";

export interface MercenaryContractView {
  id: string;
  status: MercenaryContractStatus;
  teamId: string;
  teamName: string;
  teamTag: string;
  teamLogoUrl: string;
  userId: string;
  username: string;
  nickname: string;
  rankTier: string;
  eloRating: number;
  message?: string;
  createdAt: string;
  respondedAt?: string | null;
  lockedBy?: string;
}

/** 队长邀请雇佣兵时能挑的人；teams 是他现在已经是几支战队的雇佣兵。 */
export interface MercenaryCandidateView {
  userId: string;
  username: string;
  nickname: string;
  rankTier: string;
  eloRating: number;
  teams: number;
  invited: boolean;
}

/** 后台批量删除可操作资源（v24 扩到报名/资讯/反馈）。 */
export type BulkResource = "users" | "teams" | "tournaments" | "registrations" | "news" | "feedback";

/* -------------------------------------------------------------------------
 * v26：申诉 / ELO
 * ---------------------------------------------------------------------- */

export type AppealStatus = "pending" | "approved" | "rejected";

/** 申诉（对一条判罚）。 */
export interface AppealView {
  id: string;
  penaltyId: string;
  userId: string;
  teamId?: string;
  reason: string;
  evidenceUrl?: string;
  status: AppealStatus;
  handledAt?: string | null;
  createdAt: string;
  user?: { id: string; username: string; nickname?: string };
  penalty?: {
    id: string;
    type: string;
    typeLabel?: string;
    tournamentTitle?: string;
    teamName?: string;
    reason?: string;
  };
}

/** ELO 榜（按报名阵容里队员的平均 Elo 排序）。 */
export interface EloStandingView {
  teamId: string;
  teamName: string;
  teamTag: string;
  avgRating: number;
  players: { userId: string; username: string; nickname?: string; rating: number }[];
}
