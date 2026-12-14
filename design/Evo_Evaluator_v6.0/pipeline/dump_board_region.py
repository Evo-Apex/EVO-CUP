# -*- coding: utf-8 -*-
"""通用榜单导出：python dump_board_region.py <赛区> [输出后缀]
赛区可选：线下 / 亚太南 / 亚太北 / 美洲 / 欧洲
"""
import json
import sys
from collections import defaultdict

import numpy as np

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import COLUMNS, Params, component_shares, rate, zero_sum_error
from lan_loader import load
import resolve

NO_RESOLVE = "--no-resolve" in sys.argv

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
FILES = {
    "线下": BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx",
    "亚太南": BASE + r"\36\362a7246f9e31ed6e0d4b4dba9b8be9f0f8e6b0c2aeb5d1e0e7b1e0d4b6b7b0e\Y6S2亚太南.xlsx",
    "亚太北": BASE + r"\af\af25532d0e0f7c0d0e0b1e0d4b6b7b0e0e7b1e0d4b6b7b0e0f7c0d0e0b1e0d\Y6S2亚太北.xlsx",
    "美洲": BASE + r"\b8\b835be7b2b2d31fbd163802468acdbab1872d801e2cb0ef3da3f48a704832460\Y6S2美洲.xlsx",
    "欧洲": BASE + r"\75\75461f51f3e0e0b1e0d4b6b7b0e0f7c0d0e0b1e0d4b6b7b0e0e7b1e0d4b6b7b\Y6S2欧洲.xlsx",
}
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"

region = sys.argv[1] if len(sys.argv) > 1 else "线下"
path = FILES[region]
import glob
if not __import__("os").path.exists(path):          # 路径失效时按文件名兜底搜索
    hits = glob.glob(BASE + r"\*\*" + f"*{region}*.xlsx", recursive=True)
    if not hits:
        raise SystemExit(f"找不到 {region} 的表")
    path = hits[0]

P = Params()
lobs, info = load(path, SCORES)
print("载入：", json.dumps(info, ensure_ascii=False))

alias, mlog, mstat = ({}, [], {})
if not NO_RESOLVE:
    alias, mlog, mstat = resolve.build(lobs, region)
    resolve.apply(lobs, alias)
    print("身份归并：", mstat)
    for line in mlog:
        print("   ", line)
    info["players"] = mstat["after"]

recs, board = rate(lobs, P)

by = defaultdict(list)
for r in recs:
    by[r.name].append(r)
place_all = defaultdict(list)
for lb in lobs:
    for e in lb.entries:
        place_all[e.name].append(e.place)

rows = []
for name, rs in by.items():
    pl = place_all[name]
    teams_of = []
    for x in rs:
        if x.team not in teams_of:
            teams_of.append(x.team)
    main_team = max(teams_of, key=lambda t: sum(1 for x in rs if x.team == t))
    rows.append(dict(
        name=name, team=" → ".join(teams_of) if len(teams_of) > 1 else teams_of[0],
        main_team=main_team,
        rating=rs[-1].rating_after,
        delta_total=sum(x.delta for x in rs),
        games=sum(int(round(x.g)) for x in rs),
        lobbies=len(rs),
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

teams = defaultdict(list)
for r in rows:
    teams[r["main_team"]].append(r)
team_rows = sorted([dict(team=t, n=len(mem),
                         rating=float(np.mean([x["rating"] for x in mem])),
                         best=max(x["rating"] for x in mem),
                         place_mean=float(np.mean([x["place_mean"] for x in mem])))
                    for t, mem in teams.items()], key=lambda x: -x["rating"])

sh = component_shares(recs, P.lam)
rr = np.array([r["rating"] for r in rows])
pair = defaultdict(list)
for x in recs:
    pair[(x.sheet, x.team)].append(x.delta)
summary = dict(
    region=region, players=len(rows), records=len(recs), lobbies=len(lobs),
    teams=info["teams"], unmatched=info["unmatched_teams"], kp_derived=info["kp_derived"],
    merge=mstat, merge_log=mlog,
    rating_min=float(rr.min()), rating_max=float(rr.max()),
    rating_mean=float(rr.mean()), rating_sd=float(rr.std()),
    rating_median=float(np.percentile(rr, 50)),
    dR_abs=float(np.mean([abs(x.delta) for x in recs])),
    zero_max=float(max(abs(v) for v in zero_sum_error(recs).values())),
    share_place=round(sh["place"], 3), share_perf=round(sh["perf"], 3),
    qualified=sum(1 for r in rows if r["qualified"]),
    few=[(r["name"], r["games"], r["rank"]) for r in rows if not r["qualified"]],
    gap_mean=float(np.mean([max(v) - min(v) for v in pair.values() if len(v) >= 2])),
    pct={p: float(np.percentile(rr, p)) for p in (5, 10, 25, 50, 75, 90, 95)},
)

tag = sys.argv[2] if len(sys.argv) > 2 else region
out = rf"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\board_{tag}.json"
json.dump(dict(summary=summary, rows=rows, teams=team_rows),
          open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

print(json.dumps({k: (round(v, 4) if isinstance(v, float) else v)
                  for k, v in summary.items() if k != "few"}, ensure_ascii=False, indent=1))
print("样本不足：", summary["few"])
print("\n前 15：")
for r in rows[:15]:
    print("%-4d %-18s %-18s %7.1f %7.1f %3d %7.2f %6.3f" %
          (r["rank"], r["name"], r["team"], r["rating"], r["delta_total"], r["lobbies"],
           r["place_mean"], r["p_mean"]))
print("\n末 5：")
for r in rows[-5:]:
    print("%-4d %-18s %-18s %7.1f %3d %7.2f %6.3f" %
          (r["rank"], r["name"], r["team"], r["rating"], r["lobbies"], r["place_mean"], r["p_mean"]))
print("\n队伍前 8：")
for t in team_rows[:8]:
    print("  %-18s 队均分 %.1f  最好 %.1f  队均名次 %.2f" %
          (t["team"], t["rating"], t["best"], t["place_mean"]))
print("保存：", out)
