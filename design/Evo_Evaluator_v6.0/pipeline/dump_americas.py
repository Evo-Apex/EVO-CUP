# -*- coding: utf-8 -*-
"""美洲常规赛榜单：同一次身份归并，跑两套口径
  ① 常规赛 Day1–Day9（9 天 / 每天 6 局 / 权重全部 1.00）= 主榜
  ② 全赛程含决赛日（第 10 天 / 10 局 / 权重 1.50）= 对照列
"""
import json
import sys
from collections import defaultdict

import numpy as np

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
import resolve
from elo_core import COLUMNS, Params, component_shares, rate, zero_sum_error
from lan_loader import load
from validate import evaluate

P = Params()
XLS = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files\b8\b835be7b2b2d31fbd163802468acdbab1872d801e2cb0ef3da3f48a704832460\Y6S2美洲.xlsx"
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"

lobs, info = load(XLS, SCORES)
alias, mlog, mstat = resolve.build(lobs, "美洲")
resolve.apply(lobs, alias)

reg = [l for l in lobs if "final" not in l.sheet.lower()]
full = list(lobs)
print("常规赛厅数 %d / 全赛程 %d" % (len(reg), len(full)))

recs_r, board_r = rate(reg, P)
recs_f, board_f = rate(full, P)
R_R = {b["name"]: b["rating"] for b in board_r.rows}
R_F = {b["name"]: b["rating"] for b in board_f.rows}


def agg(recs, lobs_):
    by = defaultdict(list)
    for r in recs:
        by[r.name].append(r)
    place = defaultdict(list)
    for lb in lobs_:
        for e in lb.entries:
            place[e.name].append(e.place)
    out = {}
    for n, rs in by.items():
        tms = []
        for x in rs:
            if x.team not in tms:
                tms.append(x.team)
        out[n] = dict(
            team=" → ".join(tms) if len(tms) > 1 else tms[0],
            main_team=max(tms, key=lambda t: sum(1 for x in rs if x.team == t)),
            games=sum(int(round(x.g)) for x in rs), lobbies=len(rs),
            place_mean=float(np.mean(place[n])), best_place=float(np.min(place[n])),
            s_mean=float(np.mean([x.s_place for x in rs])),
            p_mean=float(np.mean([x.p_perf for x in rs])),
            delta_total=sum(x.delta for x in rs),
            cols={k: float(np.mean([x.perf_detail[k] for x in rs])) for k, _ in COLUMNS})
    return out


A_R, A_F = agg(recs_r, reg), agg(recs_f, full)
for d in (A_R, A_F):
    for n in d:
        d[n]["rating"] = (R_R if d is A_R else R_F)[n]

order = sorted(A_R, key=lambda n: -R_R[n]) + sorted([n for n in A_F if n not in A_R],
                                                    key=lambda n: -R_F[n])
rows = []
for i, n in enumerate(order, 1):
    base = A_R.get(n) or A_F[n]
    rows.append(dict(rank_first=i,
                     name=n, team=base["team"], main_team=base["main_team"],
                     rating_reg=A_R[n]["rating"] if n in A_R else None,
                     games=A_R[n]["games"] if n in A_R else 0,
                     lobbies=A_R[n]["lobbies"] if n in A_R else 0,
                     place_mean=base["place_mean"], best_place=base["best_place"],
                     s_mean=base["s_mean"], p_mean=base["p_mean"],
                     delta_total=base["delta_total"], cols=base["cols"],
                     rating_full=A_F[n]["rating"], games_full=A_F[n]["games"],
                     lobbies_full=A_F[n]["lobbies"]))
reg_only = [r for r in rows if r["rating_reg"] is not None]
for i, r in enumerate(reg_only, 1):
    r["rank"] = i
    r["qualified"] = r["games"] >= P.min_games_board
for r in rows:
    r.setdefault("rank", None)
    r.setdefault("qualified", False)
fr = sorted(rows, key=lambda r: -r["rating_full"])
for i, r in enumerate(fr, 1):
    r["rank_full"] = i

teams = defaultdict(list)
for r in rows:
    teams[r["main_team"]].append(r)
team_rows = sorted([dict(team=t, n=len(m),
                         rating=float(np.mean([x["rating_reg"] or x["rating_full"] for x in m])),
                         best=max(x["rating_reg"] or x["rating_full"] for x in m),
                         place_mean=float(np.mean([x["place_mean"] for x in m])))
                    for t, m in teams.items()], key=lambda x: -x["rating"])

m_reg = evaluate(reg, P)
m_full = evaluate(full, P)
rr = np.array([r["rating_reg"] for r in reg_only])
sh = component_shares(recs_r, P.lam)
summary = dict(
    region="美洲", players=len(rows), reg_players=len(reg_only), records=len(recs_r),
    lobbies_reg=len(reg), lobbies_full=len(full), teams=info["teams"],
    unmatched=info["unmatched_teams"], kp_derived=info["kp_derived"], merge=mstat,
    merge_log=mlog,
    rating_min=float(rr.min()), rating_max=float(rr.max()), rating_mean=float(rr.mean()),
    rating_sd=float(rr.std()), rating_median=float(np.percentile(rr, 50)),
    dR_abs=float(np.mean([abs(x.delta) for x in recs_r])),
    zero_max=float(max(abs(v) for v in zero_sum_error(recs_r).values())),
    share_place=sh["place"], share_perf=sh["perf"],
    qualified=sum(1 for r in reg_only if r["qualified"]),
    few=[[r["name"], r["games"], r["rank"]] for r in reg_only if not r["qualified"]],
    reg_only_players=[[r["name"], r["games_full"]] for r in rows if r["rating_reg"] is None],
    pct={str(p): float(np.percentile(rr, p)) for p in (5, 10, 25, 50, 75, 90, 95)},
    metrics_reg=m_reg, metrics_full=m_full, lam=P.lam,
)
json.dump(dict(summary=summary, rows=rows, teams=team_rows),
          open(r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\board_americas.json", "w",
               encoding="utf-8"), ensure_ascii=False, indent=1)

print(json.dumps({k: (round(v, 4) if isinstance(v, float) else v)
                  for k, v in summary.items()
                  if k not in ("few", "merge_log", "reg_only_players", "merge")}, ensure_ascii=False, indent=1))
print("\n身份归并:", mstat)
print("仅决赛出场:", summary["reg_only_players"])
print("样本不足:", len(summary["few"]), "人")
print("\n常规赛前 20：")
for r in reg_only[:20]:
    print("%-3d %-18s %-18s %7.1f %3d %7.2f %6.3f   [全赛程 %7.1f / 第%3d]" %
          (r["rank"], r["name"], r["team"], r["rating_reg"], r["lobbies"],
           r["place_mean"], r["p_mean"], r["rating_full"], r["rank_full"]))
print("\n末 5：")
for r in reg_only[-5:]:
    print("%-3d %-18s %-18s %7.1f %3d %7.2f %6.3f" %
          (r["rank"], r["name"], r["team"], r["rating_reg"], r["lobbies"],
           r["place_mean"], r["p_mean"]))
print("\n队伍前 8：")
for t in team_rows[:8]:
    print("  %-18s 队均分 %.1f  最好 %.1f  队均名次 %.2f" %
          (t["team"], t["rating"], t["best"], t["place_mean"]))
