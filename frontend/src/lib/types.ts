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
  /** 接受转会：开启后出现在队长的自由选手市场。 */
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
  /** 个人 ELO，没有分数时是起始分 2400。 */
  eloRating?: number;
  eloGames?: number;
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
  /** 平均 ELO 和社区排名，只有战队详情带；rank = 0 表示还没有排名，teams 是有排名的战队数。 */
  elo?: { average: number; rank: number; teams: number };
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
  /** 上场队员的账号；旧报名与手填阵容没有它。 */
  userId?: string;
  nickname: string;
  eaId: string;
  rankTier: RankTier | "";
  /** 最高段位：空串时前端按 rankTier 兜底。 */
  bestRankTier?: RankTier | "";
  rankScreenshotUrl: string;
  /** 雇佣兵临时补位标记。 */
  mercenary?: boolean;
}

/** 审核材料源（波 L2）的单人快照：上场队员的验证资料 + 两张截图 + 缺项。 */
export interface RosterVerifyBrief {
  metalExempt?: boolean;
  greenExempt?: boolean;
  userId: string;
  username: string;
  nickname: string;
  qq: string;
  eaId: string;
  avatarUrl: string;
  rankTier: RankTier | "";
  rankTierLabel: string;
  rankScreenshotUrl: string;
  historyRankScreenshotUrl: string;
  verifyStatus: string;
  verifyNote: string;
  missingFields: string[];
  /** 波 P18：雇佣兵临时补位标记——审核/档案里和固定队员分开标。 */
  mercenary?: boolean;
}

export interface RegistrationView {
  id: string;
  status: "pending" | "confirmed" | "waitlist" | "withdrawn" | "disqualified";
  /** 赛位：main 正赛（占名额）/ substitute 替补（不占名额，可「顶上」）。 */
  slot?: string;
  /** 波 P24：单人报名——team 是报名者专属的单人队（tag=SOLO）。 */
  solo?: boolean;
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
  /**
   * 审核维度（波 L）：空串 = 本场没开审核闸；pending 待审核 / approved 通过 /
   * rejected 驳回 / info_requested 要求补充。只有后台名单与本人可见。
   */
  reviewStatus?: string;
  metalAutoApproved?: boolean;
  greenAutoApproved?: boolean;
  manualReviewRequired?: boolean;
  reviewNote?: string;
  reviewedBy?: string;
  reviewedAt?: string | null;
  /** 审核材料源（波 L2）：上场队员的验证资料快照，按阵容顺序排。 */
  rosterVerifications?: RosterVerifyBrief[];
}

/** 奖励方式：无 / EVO 积分（不写明细）/ 奖品或现金。 */
export type RewardType = "none" | "evo_points" | "custom";

/** 奖励明细的一行：名次奖励按每支战队算，MVP 按个人算。 */
export interface RewardItem {
  target: "rank" | "mvp";
  /** 名次范围，含两头；MVP 都是 0。 */
  rankFrom: number;
  rankTo: number;
  kind: "item" | "cash";
  /** 奖品用：名称和数量。 */
  name: string;
  quantity: number;
  /** 现金用，单位元。 */
  amount: number;
}

export interface TournamentView {
  updatedAt: string;
  postReviewSettled?: boolean;
  id: string;
  slug: string;
  title: string;
  description: string;
  coverUrl: string;
  /** 品牌主题：apexnexus（站点默认）/ evo-cup（专门主题）。 */
  brand: string;
  startsAt: string;
  /** 报名截止时间：波 P16 起设了显式截止时间读它，否则开赛前 3 小时。 */
  registrationClosesAt: string;
  /** 报名关闭方式（波 P16）：fill 报满即停 / deadline 截止时间。 */
  registrationMode: "fill" | "deadline";
  /** 显式报名截止时间（波 P16）：null = 开赛前 3 小时。 */
  registrationDeadline: string | null;
  maxTeams: number;
  format: TournamentFormat;
  kind: TournamentKind;
  kindLabel?: string;
  mode: TournamentMode;
  modeLabel?: string;
  teamSize: number;
  /** 是否允许雇佣兵临时补位（每队首发最多 2 名）。 */
  mercenaryEnabled?: boolean;
  /** 报名审核闸（波 L）：开了之后新报名先审后占位。 */
  reviewRequired?: boolean;
  metalExemptionEnabled?: boolean;
  greenExemptionEnabled?: boolean;
  /** 计分模式：algs / elo（EVO Evaluator）。 */
  scoringMode?: "algs" | "elo";
  scoringModeLabel?: string;
  /** 参赛门槛：上场名单的平均 ELO 至少多少，0 = 无限制。 */
  minAverageElo?: number;
  /** 计不计入 ELO，以及系数。 */
  eloEnabled?: boolean;
  eloWeight?: number;
  matchPointThreshold: number;
  killsCapPerMatch: number;
  totalMatches: number;
  rewardType?: RewardType;
  rewards?: RewardItem[];
  /** 落点方式和设置，见 features/landing。 */
  landingMode: LandingMode;
  landingMaps: string[];
  landingOrder: LandingOrder;
  landingLead: number;
  landingSeconds: number;
  /** 本场地图（波 P10）：模式白名单里的 id，空串 = 没选。 */
  map?: string;
  /** 逐局地图排期（波 P15）：位置串，第 i 段 = 第 i+1 局 的地图 id，空段不指定。 */

  status: TournamentStatus;
  confirmedCount: number;
  waitlistCount: number;
  registeredCount: number;
  /** 波 P23：池子里的队数（pending + confirmed + waitlist），公开侧「N 队已报名」。 */
  poolCount?: number;
  /** 波 P23：名单是否已公布——false 时公开侧只露摘要（队数 + 平均 ELO）。 */
  rosterPublished?: boolean;
  /** 仅后台编辑列表返回。选手端通过登录用户的队长权限单独读取。 */
  captainQqGroup?: string;
  /** 波 P23：报名平均 ELO（取整），公开侧摘要卡显示。 */
  registrationAvgElo?: number;
  /** 波 P24：公开报名名额——0 = 不限（跟 maxTeams 一样）。波 P25：solo/mixed 形态下单位是「人」。 */
  publicTeamSlots?: number;
  /** 波 P24：单人报名开关。波 P25 起由 entryMode 派生（solo/mixed = true）。 */
  soloEnabled?: boolean;
  /** 波 P24：单人名额（正选上限，缺省 60）。 */
  soloCap?: number;
  /** 波 P25：报名形态——teams 只战队 / solo 只单人 / mixed 混合。 */
  entryMode?: "teams" | "solo" | "mixed";
  /** 波 P25：混合形态总人数（队伍占 3 人、单人占 1 人）。 */
  totalSlots?: number;
  /** 波 P25：按形态单位的当前占用（卡片「已确认 x / N」的 x）。 */
  usedSlots?: number;
  /** 波 P26：名额公开时机——开赛前 N 小时才公开已确认数据，0 = 全程公开。 */
  revealLeadHours?: number;
  roundsPlayed: number;
  champion?: TeamBrief | null;
  roomCodeUnlocked: boolean;
  myRegistration?: RegistrationView | null;
  /** 建赛人（波 P11）：队长记分面板按它判定「我是创建者」。 */
  createdBy?: string;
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

/** 波 P29：参与的赛事——我的报名 + 赛事卡片快照（GET /me/registrations）。 */
export interface MyRegistrationRow {
  metalAutoApproved?: boolean;
  greenAutoApproved?: boolean;
  manualReviewRequired?: boolean;
  id: string;
  status: "pending" | "confirmed" | "waitlist" | "disqualified" | string;
  reviewStatus: string;
  reviewNote: string;
  slot: string;
  waitlistPos: number;
  solo: boolean;
  teamName: string;
  teamTag: string;
  createdAt: string;
  tournament: TournamentView;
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

/** 选手自己的一个 Overstat 账号；events / games / lastEvent 是它在网站导入过的比赛里的记录。 */
export interface OverstatAccountView {
  /** 申请的 ID，已经绑定的是空。 */
  id: string;
  overstatId: string;
  name: string;
  status: "bound" | "pending" | "rejected";
  /** 没通过的原因。 */
  note: string;
  events: number;
  games: number;
  lastEvent: string;
}

/** 后台待确认的 Overstat 账号。 */
export interface OverstatClaimView extends OverstatAccountView {
  userId: string;
  username: string;
  nickname: string;
  eaId: string;
  verifyStatus: VerifyStatus;
  /** Overstat 上的名字和 EA ID 一样。 */
  sameName: boolean;
  /** 不为空表示这个编号已经绑给了别人。 */
  boundTo: string;
  createdAt: string;
}

/** 积分中心战队榜的一行；rank = 0 表示打过比赛但还没有排名。 */
export interface PointsTeamRow {
  rank: number;
  teamId: string;
  name: string;
  tag: string;
  logoUrl: string;
  members: number;
  /** 全部队员的平均 ELO，和战队页是同一个数。 */
  elo: number;
  topPlayer?: { userId: string; username: string; elo: number } | null;
  events: number;
  championships: number;
  games: number;
  wins: number;
  kills: number;
}

/** 积分中心选手榜的一行；rank = 0 表示有比赛数据但还没有 ELO。 */
export interface PointsPlayerRow extends PlayerStats {
  rank: number;
  userId: string;
  username: string;
  avatarUrl: string;
  team?: TeamBrief | null;
  elo: number;
  eloGames: number;
  /** 最近一场的 ELO 变动；没打过是 null。 */
  lastDelta: number | null;
  bestDelta: number | null;
}

/** 一项「数据之最」的前三名。 */
export interface PointsLeaders {
  key: string;
  items: { id: string; name: string; note: string; imageUrl: string; value: number }[];
}

/** GET /api/points/teams、/api/points/players；total 是榜上一共多少行。 */
export interface PointsBoard<T> {
  total: number;
  rows: T[];
  leaders: PointsLeaders[];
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
  /** 波 P27：全部条数（不含入队申请类型）。items 只是最近 limit 条，total 告诉前端后面还有多深。 */
  total: number;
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
  /** 地区 / 设备 / 来源 host 的分布（v23）。 */
  regions?: { region: string; count: number }[];
  devices?: { device: string; count: number }[];
  referrers?: { host: string; count: number }[];

  /** 注册转化漏斗（v24 · 四段版 v33 · C10）：UV → PV → 会话 → 报名。 */
  funnel?: { uniqueVisitors?: number; pageviews: number; sessions: number; registrations: number; rate?: number };
  /** 地区 × 页面浏览量（v24）。 */
  regionPages?: { region: string; path: string; count: number }[];
  /** 来源五桶（v33 · C4）：按会话入口归桶，direct/search/social/referral/internal。 */
  sources?: { source: string; count: number }[];

}

/* -------------------------------------------------------------------------
 * 落点：跳伞 / 随机跳点 / 选点
 * ---------------------------------------------------------------------- */

export type LandingMode = "ship" | "random" | "draft";
export type LandingOrder = "snake" | "elo";

export interface LandingTeamView {
  teamId: string;
  name: string;
  tag: string;
  logoUrl: string;
  /** 超时没选，标成离开。 */
  away: boolean;
  /** 轮到没选的次数（轮空）；满 3 轮到就系统代选。 */
  miss?: number;
  /** 地图编号 → 落点编号。 */
  picks: Record<string, string>;
  /** 网站随机分的是哪几张图。 */
  random: string[];
}

/** GET /api/tournaments/:id/landing 的响应。 */
export interface LandingView {
  mode: LandingMode;
  /** open 还在报名 / scheduled 顺序已抽、等开始 / picking 正在选 / done 已经定了；跳伞的是 ship。 */
  phase: "ship" | "open" | "scheduled" | "picking" | "done";
  maps: { id: string; name: string; spots: { id: string; name: string; x: number; y: number }[] }[];
  order: LandingOrder;
  seconds: number;
  drawAt: string;
  startAt: string;
  now: string;
  teams: LandingTeamView[];
  current: string;
  makeup: boolean;
  turnEnds: string | null;
  upcoming: string[];
  myTeamId: string;
  canPick: boolean;
  canReturn: boolean;
  canManage: boolean;
}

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

/** GET /api/teams/:id/record：战队的参赛记录（总览按全部比赛算，items 是最近 10 场）。 */
export interface TeamRecordView {
  events: number;
  championships: number;
  games: number;
  wins: number;
  kills: number;
  items: {
    tournamentId: string;
    title: string;
    status: TournamentStatus;
    startsAt: string;
    champion: boolean;
    /** 积分榜上的名次；没打完时是当前名次，0 表示没有。 */
    rank: number;
    teams: number;
    kills: number;
    points: number;
    matches: { matchNumber: number; mapName?: string; placement: number; kills: number; points: number }[];
  }[];
}

/** 最近比赛表格的一行：一场比赛一行，各局加在一起。 */
export interface PlayerRecentMatch {
  key: string;
  tournamentId: string;
  tournamentTitle: string;
  games: number;
  /** 积分榜上的总名次；0 表示没有。 */
  placement: number;
  kills: number;
  points: number;
  /** 这场的 ELO 变动；不计入 ELO、还没结算的是 null。 */
  eloDelta: number | null;
  playedAt?: string | null;
}

/** 选手的个人累计，从导入的 Overstat 数据里加总；一场都没导入过时全是 0。 */
export interface PlayerStats {
  events: number;
  games: number;
  kills: number;
  assists: number;
  damage: number;
  /** 单局最高击杀；没有每一局的数据时是 0。 */
  bestKills: number;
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
  /** 现在当雇佣兵的战队；老后端没有这个字段。 */
  mercenaryTeams?: TeamBrief[];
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
 * v23：后台批量 / 后台建用户
 * ---------------------------------------------------------------------- */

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
  avatarUrl?: string;
  eloRating: number;
  eloGames?: number;
  /** 他自己所在的战队（不是当雇佣兵的这支），没有战队时为空。 */
  homeTeam?: TeamBrief | null;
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

/** 佣兵市场的一行（波 J）：可接雇佣兵且没有所属战队的选手，公开只读。 */
export interface MercenaryMarketRow {
  userId: string;
  username: string;
  nickname: string;
  rankTier: string;
  rankTierLabel?: string;
  eloRating: number;
  teams: number;
  avatarUrl?: string;
  bio?: string;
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

// ---- 回灌：drop / points 类型 ----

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

export type DropMode = "random" | "algs" | "weak";

/* -------------------------------------------------------------------------
 * 选手卡片（PLAYER CARD）
 * ---------------------------------------------------------------------- */

/** 队长 / 队员；sub（替补）是 2026-12-15 以前的旧数据，现在一律算队员。 */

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

/** 波 P16：赛事战队管理 / 审核弹窗里的选手战绩。 */
export interface TeamStatsMatch {
  matchNumber: number;
  mapName: string;
  placement: number;
  kills: number;
  points: number;
}

export interface TeamStatsPlayer {
  userId: string;
  nickname: string;
  role: string;
  elo: number;
  games: number;
  legends: string[];
  kills: number;
  assists: number;
  damage: number;
  bestKills: number;
}

export interface TeamStatsView {
  teamId: string;
  matches: TeamStatsMatch[];
  players: TeamStatsPlayer[];
}

export type DropPhase = "picking" | "complete";

/** GET /api/tournaments/:id/drop-board 的响应。 */

/* ---- 波 P20 · 用户成绩管理 ---- */

/** 用户成绩管理行：队级 MatchResult 聚合到人（后端 service/player_stats.go）。 */
export interface AdminPlayerStatRow {
  userId: string;
  username: string;
  nickname: string;
  teamId: string;
  teamName: string;
  teamTag: string;
  matches: number;
  kills: number;
  points: number;
  bestPlacement: number;
  elo: number;
  eloGames: number;
  lastPlayedAt: string | null;
}

/** 成绩域数据栏汇总（全范围口径，不随分页变）。 */
export interface AdminPlayerStatsSummary {
  players: number;
  matches: number;
  kills: number;
  points: number;
  avgElo: number;
}

export interface AdminPlayerStatsResponse {
  items: AdminPlayerStatRow[];
  total: number;
  summary: AdminPlayerStatsSummary;
}

/* ---- 波 P20.1 · 三视图：对局改分 + 战队统计 ---- */

/** 对局视图一行：队级成绩 + 局/队/赛事名（带成绩行 ID，改分用）。 */
export interface AdminMatchResultRow {
  id: string;
  matchId: string;
  matchNumber: number;
  mapName: string;
  tournamentId: string;
  tournamentTitle: string;
  teamId: string;
  teamName: string;
  teamTag: string;
  placement: number;
  kills: number;
  points: number;
  createdAt: string;
}

/** 战队视图一行：一支队的聚合成绩。 */
export interface AdminTeamStatRow {
  teamId: string;
  teamName: string;
  teamTag: string;
  members: number;
  matches: number;
  kills: number;
  points: number;
  bestPlacement: number;
  avgElo: number;
  lastPlayedAt: string | null;
}

/** 手动改 ELO（POST /admin/elo/adjustments）。 */
export interface EloAdjustmentInput {
  userId: string;
  delta: number;
  reason: string;
}

/** 常用传奇统计行（波 P21）：一个传奇在赛事里被选多少次 + 场均名次 + 夺冠率 + 总击杀。 */
export interface AdminLegendStatRow {
  key: string;
  name: string;
  icon: string;
  picks: number;
  avgPlacement: number;
  winRate: number;
  kills: number;
}

/* -------------------------------------------------------------------------- */
/* 自动更新（GHCR 镜像拉取 + 宿主 Updater）                                    */
/*                                                                             */
/* 为什么这几个类型放这里而不是页面内：它们与 AuditLog / AdminStats 同级，        */
/* 是「后端回包契约」的一部分，字段名跟着 Updater 的 socket 协议原样 snake_case   */
/* 透传（契约 §7.1 / §7.3），后端不改名、前端也不在中间换一套 camelCase——         */
/* 联调时 diff 一份 status JSON 就能一眼对上后端结构体。                          */
/* -------------------------------------------------------------------------- */

/**
 * GET /api/admin/update/check：Updater `op=check` 回包的透传（契约 §7.1）。
 *
 * current_version 来自服务器 .env 的镜像 tag，latest_version 来自 GitHub
 * release.json；has_update 由 Updater 比过这两个值，前端不自己比字符串——
 * semver 比大小不是 `!==` 能干的活。
 */
export interface UpdateCheck {
  current_version: string;
  /** 当前容器二进制的 commit；dev 构建是 unknown。 */
  current_commit?: string;
  latest_version: string;
  has_update: boolean;
  /** release.json 的 changelog（Markdown 原文，页面按等宽预格式呈现）。 */
  changelog: string;
  /** CI 在两个 tag 之间 diff backend/migrations 算出来的，服务器不猜。 */
  requires_db_migrate: boolean;
  /** 新增的迁移文件名（requires_db_migrate=true 时非空）。 */
  migrations_added: string[];
  published_at: string;
  target_api_image: string;
  target_web_image: string;
  /** Updater 侧 manifest 的缓存时间（5 分钟）；刚发版可能读到旧缓存。 */
  manifest_cached_at?: string;
}

/** apply 的 202 回包：job 落盘就返回，不等 Updater 真跑完。 */
export interface UpdateApplyResult {
  job_id: string;
  state: string;
}

/** job 里的一组镜像引用：目标版本与「上一个好版本」（回滚锚点）。 */
export interface UpdateJobTarget {
  api_image: string;
  web_image: string;
  version: string;
}

/** 一条 job 日志。Updater 侧已脱敏：只有操作语义与镜像引用，digest 截前 19 位。 */
export interface UpdateLog {
  ts: string;
  /** info / warn / error（未知值原样展示，不吞日志）。 */
  level: string;
  msg: string;
}

/**
 * GET /api/admin/update/status：一个 job 的完整状态机快照（契约 §5.4 / §7.3）。
 *
 * state 取值：queued → pulling → digest_verifying → dumping → recreating →
 * waiting_healthy → version_checking → healthy；执行态失败走 rolling_back，
 * 回滚成功 = healthy + rolled_back=true，回滚也失败才是 failed。
 */
export interface UpdateJobState {
  job_id: string;
  state: string;
  /** 六选一：manifest_error / pull_failed / digest_mismatch / health_timeout / version_mismatch / compose_error。 */
  failure_class?: string | null;
  started_at?: string;
  updated_at?: string;
  /** waiting_healthy 的超时时刻（HEALTH_TIMEOUT）；用来判断「还在等」还是「卡住」。 */
  deadline_at?: string;
  target: UpdateJobTarget;
  previous: UpdateJobTarget;
  logs: UpdateLog[];
  /** 回滚标记：true 时 healthy 表示「已经退回 previous.version」。 */
  rolled_back: boolean;
}
