# -*- coding: utf-8 -*-
"""通用双口径榜单：python dump_region_board.py <赛区> <输出后缀>
  ① 常规赛（去掉 Final 表，权重 1.00）= 主榜
  ② 全赛程（含 Final，权重 1.50）= 对照列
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

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
FILES = {
    "线下": BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx",
    "亚太南": BASE + r"\36\362a72460dc3fdbb1fc428392ba7d4c9f80372454233da26bf356d8114b62e61\Y6S2亚太南.xlsx",
    "亚太北": BASE + r"\af\af25532d0213d1217dab98a288239d8504f62d3f73248ea004af392d8dcbd0ce\Y6S2亚太北.xlsx",
    "美洲": BASE + r"\b8\b835be7b2b2d31fbd163802468acdbab1872d801e2cb0ef3da3f48a704832460\Y6S2美洲.xlsx",
}
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"

region = sys.argv[1]
tag = sys.argv[2] if len(sys.argv) > 2 else region
P = Params()

lobs, info = load(FILES[region], SCORES)
alias, mlog, mstat = resolve.build(lobs, region)
resolve.apply(lobs, alias)
print("载入:", info, "| 归并:", mstat)
for ln in mlog:
    print("   ", ln)

reg = [l for l in lobs if "final" not in l.sheet.lower()]
full = list(lobs)
recs_r, _ = rate(reg, P)
recs_f, _ = rate(full, P)
R_R = {b["name"]: b["rating"] for b in rate(reg, P)[1].rows}
R_F = {b["name"]: b["rating"] for b in rate(full, P)[1].rows}


def agg(recs, lobs_, R):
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
        out[n] = dict(team=" → ".join(tms) if len(tms) > 1 else tms[0],
                      main_team=max(tms, key=lambda t: sum(1 for x in rs if x.team == t)),
                      games=sum(int(round(x.g)) for x in rs), lobbies=len(rs),
                      place_mean=float(np.mean(place[n])), best_place=float(np.min(place[n])),
                      s_mean=float(np.mean([x.s_place for x in rs])),
                      p_mean=float(np.mean([x.p_perf for x in rs])),
                      delta_total=sum(x.delta for x in rs), rating=R[n],
                      cols={k: float(np.mean([x.perf_detail[k] for x in rs])) for k, _ in COLUMNS})
    return out


A_R, A_F = agg(recs_r, reg, R_R), agg(recs_f, full, R_F)
order = sorted(A_R, key=lambda n: -A_R[n]["rating"]) + \
        sorted([n for n in A_F if n not in A_R], key=lambda n: -A_F[n]["rating"])
rows = []
for n in order:
    b = A_R.get(n) or A_F[n]
    rows.append(dict(name=n, team=b["team"], main_team=b["main_team"],
                     rating_reg=A_R[n]["rating"] if n in A_R else None,
                     games=A_R[n]["games"] if n in A_R else 0,
                     lobbies=A_R[n]["lobbies"] if n in A_R else 0,
                     place_mean=b["place_mean"], best_place=b["best_place"],
                     s_mean=b["s_mean"], p_mean=b["p_mean"], delta_total=b["delta_total"],
                     cols=b["cols"], rating_full=A_F[n]["rating"], games_full=A_F[n]["games"],
                     lobbies_full=A_F[n]["lobbies"]))
k = 0
for r in rows:
    if r["rating_reg"] is not None:
        k += 1
        r["rank"] = k
        r["qualified"] = r["games"] >= P.min_games_board
    else:
        r["rank"] = None
        r["qualified"] = False
for i, r in enumerate(sorted(rows, key=lambda x: -x["rating_full"]), 1):
    r["rank_full"] = i

teams = defaultdict(list)
for r in rows:
    teams[r["main_team"]].append(r)

# 队伍改标：两个原始队名共 ≥2 名选手 → 同一支队；规范名取选手-厅次更多的那个
raw_roster = defaultdict(set)
raw_weight = defaultdict(int)
for r in rows:
    for lab in r["team"].split(" → "):
        raw_roster[lab].add(r["name"])
        raw_weight[lab] += r["lobbies"] or r["lobbies_full"]
parent = {t: t for t in raw_roster}


def find(x):
    while parent[x] != x:
        parent[x] = parent[parent[x]]
        x = parent[x]
    return x


team_log = []
labs = sorted(raw_roster)
for i, a in enumerate(labs):
    for b in labs[i + 1:]:
        if len(raw_roster[a] & raw_roster[b]) >= 2:
            ra, rb = find(a), find(b)
            if ra == rb:
                continue
            keep, drop = (a, b) if raw_weight[a] >= raw_weight[b] else (b, a)
            parent[find(drop)] = find(keep)
            team_log.append(f"{drop} = {keep}（{len(raw_roster[a] & raw_roster[b])} 名共同选手）")
canon = {t: find(t) for t in raw_roster}
teams = defaultdict(list)
for r in rows:
    r["main_team"] = canon.get(r["main_team"], r["main_team"])
    seen = []
    for p in r["team"].split(" → "):
        c = canon.get(p, p)
        if c not in seen:
            seen.append(c)
    r["team"] = " → ".join(seen)
    teams[r["main_team"]].append(r)
for t in teams:
    teams[t].sort(key=lambda x: x["rank"] or 999)

team_rows = sorted([dict(team=t, n=len(m),
                         rating=float(np.mean([x["rating_reg"] or x["rating_full"] for x in m])),
                         best=max(x["rating_reg"] or x["rating_full"] for x in m),
                         place_mean=float(np.mean([x["place_mean"] for x in m])))
                    for t, m in teams.items()], key=lambda x: -x["rating"])

m_reg, m_full = evaluate(reg, P), evaluate(full, P)
rr = np.array([r["rating_reg"] for r in rows if r["rating_reg"] is not None])
sh = component_shares(recs_r, P.lam)
summary = dict(region=region, players=len(rows), reg_players=len(rr), records=len(recs_r),
               lobbies_reg=len(reg), lobbies_full=len(full), teams=info["teams"],
               unmatched=info["unmatched_teams"], kp_derived=info["kp_derived"],
               merge=mstat, merge_log=mlog, team_merge_log=team_log,
               rating_min=float(rr.min()), rating_max=float(rr.max()),
               rating_mean=float(rr.mean()), rating_sd=float(rr.std()),
               rating_median=float(np.percentile(rr, 50)),
               dR_abs=float(np.mean([abs(x.delta) for x in recs_r])),
               zero_max=float(max(abs(v) for v in zero_sum_error(recs_r).values())),
               share_place=sh["place"], share_perf=sh["perf"],
               qualified=sum(1 for r in rows if r["qualified"]),
               few=[[r["name"], r["games"], r["rank"]] for r in rows if r["rank"] and not r["qualified"]],
               reg_only_players=[[r["name"], r["games_full"]] for r in rows if r["rank"] is None],
               pct={str(p): float(np.percentile(rr, p)) for p in (5, 10, 25, 50, 75, 90, 95)},
               metrics_reg=m_reg, metrics_full=m_full, lam=P.lam)
out = rf"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\board_{tag}.json"
json.dump(dict(summary=summary, rows=rows, teams=team_rows),
          open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

print(json.dumps({k2: (round(v, 4) if isinstance(v, float) else v)
                  for k2, v in summary.items()
                  if k2 not in ("few", "merge_log", "reg_only_players", "merge")},
                 ensure_ascii=False, indent=1))
print("\n仅决赛出场:", summary["reg_only_players"], "| 不足 24 局:", len(summary["few"]))
R = [r for r in rows if r["rank"]]
print("\n常规赛前 20：")
for r in R[:20]:
    print("%-3d %-20s %-20s %7.1f %3d %6.2f %6.3f  [全 %7.1f/#%3d]" %
          (r["rank"], r["name"], r["team"], r["rating_reg"], r["lobbies"], r["place_mean"],
           r["p_mean"], r["rating_full"], r["rank_full"]))
print("\n末 5：")
for r in R[-5:]:
    print("%-3d %-20s %-20s %7.1f %3d %6.2f %6.3f" %
          (r["rank"], r["name"], r["team"], r["rating_reg"], r["lobbies"], r["place_mean"], r["p_mean"]))
print("\n队伍前 8：")
for t in team_rows[:8]:
    print("  %-20s %.1f  最好 %.1f  队均名次 %.2f  %d人" %
          (t["team"], t["rating"], t["best"], t["place_mean"], t["n"]))
print("保存:", out)
