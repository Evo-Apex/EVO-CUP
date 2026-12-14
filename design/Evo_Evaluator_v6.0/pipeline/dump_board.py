# -*- coding: utf-8 -*-
"""用 v2 模型跑线下赛（40 队 / 10 厅 / 601 条），输出完整 Elo 榜单数据。"""
import json
import sys
from collections import defaultdict

import numpy as np

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import COLUMNS, Params, component_shares, percentile, rate, zero_sum_error
from lan_loader import load

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
LAN = BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx"
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"

P = Params()
lobs, info = load(LAN, SCORES)
print("载入：", info)
recs, board = rate(lobs, P)

# 逐人汇总
by = defaultdict(list)
for r in recs:
    by[r.name].append(r)

place_all = {}
for lb in lobs:
    for e in lb.entries:
        place_all.setdefault(e.name, []).append(e.place)

rows = []
for name, rs in by.items():
    team = rs[0].team
    pl = place_all[name]
    rows.append(dict(
        name=name, team=team,
        rating=rs[-1].rating_after,
        delta_total=sum(x.delta for x in rs),
        games=sum(int(round(x.g)) for x in rs),
        lobbies=len(rs),
        stage_w=sum(x.w for x in rs),
        s_mean=float(np.mean([x.s_place for x in rs])),
        p_mean=float(np.mean([x.p_perf for x in rs])),
        e_mean=float(np.mean([x.e_expect for x in rs])),
        place_mean=float(np.mean(pl)),
        best_place=float(np.min(pl)),
        cols={k: float(np.mean([x.perf_detail[k] for x in rs])) for k, _ in COLUMNS},
    ))

rows.sort(key=lambda r: (-r["rating"], r["name"]))
for i, r in enumerate(rows, 1):
    r["rank"] = i
    r["qualified"] = r["games"] >= P.min_games_board

# 队伍层面
teams = defaultdict(list)
for r in rows:
    teams[r["team"]].append(r)
team_rows = []
for t, mem in teams.items():
    team_rows.append(dict(team=t, n=len(mem),
                          rating=float(np.mean([m["rating"] for m in mem])),
                          best=max(m["rating"] for m in mem),
                          place_mean=float(np.mean([m["place_mean"] for m in mem])),
                          s_mean=float(np.mean([m["s_mean"] for m in mem]))))
team_rows.sort(key=lambda x: -x["rating"])

# "个人强 vs 队伍成绩" 偏离
for r in rows:
    r["gap_rank"] = r["rank"] - (
        sum(1 for x in rows if x["place_mean"] < r["place_mean"]) + 1)

sh = component_shares(recs, P.lam)
rr = np.array([r["rating"] for r in rows])
summary = dict(
    players=len(rows), records=len(recs), lobbies=len(lobs),
    rating_min=float(rr.min()), rating_max=float(rr.max()),
    rating_mean=float(rr.mean()), rating_sd=float(rr.std()),
    dR_abs=float(np.mean([abs(x.delta) for x in recs])),
    zero_max=float(max(abs(v) for v in zero_sum_error(recs).values())),
    share_place=round(sh["place"], 3), share_perf=round(sh["perf"], 3),
    qualified=sum(1 for r in rows if r["qualified"]),
    few=[(r["name"], r["games"], r["rank"]) for r in rows if not r["qualified"]],
    gap_mean=float(np.mean([max(x.delta for x in v) - min(x.delta for x in v)
                            for v in [[y for y in recs if y.sheet == s and y.team == t]
                                      for s, t in {(y.sheet, y.team) for y in recs}]
                            if len(v) >= 2])),
)

json.dump(dict(summary=summary, rows=rows, teams=team_rows),
          open(r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\board_lan.json", "w",
               encoding="utf-8"), ensure_ascii=False, indent=1)

print("\n汇总：", json.dumps({k: (round(v, 3) if isinstance(v, float) else v)
                          for k, v in summary.items() if k != "few"}, ensure_ascii=False))
print("样本不足 24 局：", summary["few"])
print("\n前 20：")
print("%-4s %-16s %-14s %7s %5s %7s %7s %-6s" %
      ("名次", "选手", "队伍", "Elo", "场次", "队均名次", "表现分", "资格"))
for r in rows[:20]:
    print("%-4d %-16s %-14s %7.1f %5d %7.2f %7.3f %-6s" %
          (r["rank"], r["name"], r["team"], r["rating"], r["lobbies"], r["place_mean"],
           r["p_mean"], "是" if r["qualified"] else "否"))
print("\n末 5 名：")
for r in rows[-5:]:
    print("%-4d %-16s %-14s %7.1f %5d %7.2f %7.3f" %
          (r["rank"], r["name"], r["team"], r["rating"], r["lobbies"], r["place_mean"], r["p_mean"]))
print("\n队伍前 10：")
for t in team_rows[:10]:
    print("  %-14s 队均分 %.1f  最好 %.1f  队均名次 %.2f" %
          (t["team"], t["rating"], t["best"], t["place_mean"]))
print("\n分差分布：", {p: round(float(np.percentile(rr, p)), 1) for p in (5, 25, 50, 75, 95)})
