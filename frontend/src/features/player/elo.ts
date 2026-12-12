/**
 * 个人 ELO 读数。
 *
 * 为什么单拎出来：EVO 计分模式把 ELO 记在「选手」身上（后端 model.User 的
 * eloRating / eloGames），赛事不再是 ELO 的归属单位 —— 赛事详情里的「ELO 榜」已经拆掉。
 * 个人档案的身份卡与选手卡片共用这一份读数口径，否则两处各判一次「有没有数据」，
 * 会出现「档案里 2431 分、卡片里暂无」这种互相打脸的情况。
 */

/** 后端 /me、/auth/me、/players/:id 里可能带的两个 ELO 字段。 */
export interface EloSource {
  eloRating?: number | null;
  eloGames?: number | null;
}

export interface EloReadout {
  /** 有数据时的评分（已取整）；没有数据为 null。 */
  rating: number | null;
  /** 已结算的对局数（后端用它选 K 因子）；没有数据为 0。 */
  games: number;
  /** 是否已经有可展示的 ELO 读数。 */
  hasData: boolean;
  /** 分数文案：有数据 "2431"，没有数据 "暂无"。 */
  scoreText: string;
  /** 完整读数：有数据 "2431 分 · 12 局"，没有数据 "暂无"。 */
  text: string;
}

/** 后端字段可能是字符串（老接口 / JSON 里的数字串），统一收成数字。 */
function toNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 读一份 ELO。
 *
 * 为什么 eloGames = 0 也算「暂无」：新账号的 eloRating 是初始分 2400、局数 0，
 * 那是入场券而不是战绩；直接显示「2400 分」会让没打过 ELO 赛事的人以为自己已经上榜。
 * 只有真正结算过至少一局，才把它当成可展示的读数。
 */
export function readElo(source: EloSource | null | undefined): EloReadout {
  const rating = toNumber(source?.eloRating);
  const games = Math.max(0, Math.trunc(toNumber(source?.eloGames)));
  const hasData = rating > 0 && games > 0;

  if (!hasData) {
    return { rating: null, games, hasData: false, scoreText: "暂无", text: "暂无" };
  }

  // 四舍五入到整数：榜单展示两位小数没有意义，个人读数保留整数就够看。
  const score = Math.round(rating);
  return {
    rating: score,
    games,
    hasData: true,
    scoreText: String(score),
    text: `${score} 分 · ${games} 局`,
  };
}
