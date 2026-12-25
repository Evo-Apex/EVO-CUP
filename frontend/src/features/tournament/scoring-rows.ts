// 波 P97：录分面板的行状态与提交映射抽成纯函数——P96 的 bug（placement 0
// 走 `??` 接不住）是纯逻辑类，值得单测钉死，不用渲染组件。
//
// 行状态语义：rows[teamId] 只在用户碰过输入框后存在；placement 兜底 0
// （setRow 的旧语义，保留），消费端用 `||` 把 0 换回 index+1。

export interface ScoreRow {
  placement: number;
  kills: number;
}

export type ScoreRows = Record<string, ScoreRow>;

export interface SubmitResult {
  teamId: string;
  placement: number;
  kills: number;
}

/** 输入框的默认行：没碰过的队显示 index+1 / 0。 */
export function rowAt(rows: ScoreRows, teamId: string, index: number): ScoreRow {
  return rows[teamId] ?? { placement: index + 1, kills: 0 };
}

/**
 * 输入框 onChange 的行更新（纯版 setRow）。
 * placement 兜底 0 是历史语义：消费端（toSubmitResults）负责用 `||` 换回 index+1。
 */
export function withRow(prev: ScoreRows, teamID: string, patch: Partial<ScoreRow>): ScoreRows {
  return {
    ...prev,
    [teamID]: {
      placement: patch.placement ?? prev[teamID]?.placement ?? 0,
      kills: patch.kills ?? prev[teamID]?.kills ?? 0,
    },
  };
}

/**
 * 提交映射：`placement: row?.placement || index + 1`——
 * `||` 不是 `??`：setRow 兜底 0 时 `??` 会放行 0 让后端 400（波 P96 真 bug）。
 * kills 用 `??`：0 是合法击杀数，不能被换掉。
 */
export function toSubmitResults(rows: ScoreRows, teams: { teamId: string }[]): SubmitResult[] {
  return teams.map((item, index) => {
    const row = rows[item.teamId];
    return {
      teamId: item.teamId,
      placement: row?.placement || index + 1,
      kills: row?.kills ?? 0,
    };
  });
}