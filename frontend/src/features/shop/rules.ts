// 前端只用于说明与试算。实际结算以服务端逐局核对后的名单为准。
export const entryEP = 40;
export const rankBands = [
  [1, 1, 80],
  [2, 2, 70],
  [3, 3, 60],
  [4, 5, 50],
  [6, 8, 40],
  [9, 10, 30],
  [11, 15, 20],
  [16, 20, 0],
].map(([first, last, bonus]) => ({
  first,
  last,
  bonus,
  rank: first === last ? String(first) : first + "–" + last,
}));

export const weeklySchedule = [
  { name: "周二常规赛", rate: 1 },
  { name: "周四金属杯", rate: 1 },
  { name: "周六赛点制", rate: 1.5 },
] as const;

export function sampleWeek(bonus: number, joined: readonly boolean[], percent: number) {
  return weeklySchedule.reduce(
    (sum, event, i) => sum + (joined[i] ? Math.round(((entryEP + bonus) * event.rate * percent) / 100) : 0),
    0,
  );
}

// 全站供货估算按三场周赛独立计算，不受单个选手的出勤设置影响。
export function weeklySupply(teams: number) {
  const fullWeek = weeklySchedule.map(() => true);
  return rankBands.reduce((sum, { first, last, bonus }) => {
    const slots = Math.max(0, Math.min(last, teams) - first + 1) * 3;
    return sum + slots * sampleWeek(bonus, fullWeek, 100);
  }, 0);
}
