# -*- coding: utf-8 -*-
"""分组（A/B/C）场景下的跨组可比性实验。

构造：三个封闭池，每组 20 队 / 60 人 / 6 厅，组内从不对局。
真实水平刻意拉开：A 组团队强度 3.0、B 组 2.0、C 组 1.0（正态 sd 0.8）。
两组设置对比：
  ① 全员 2400 起评（当前模型默认）
  ② 分级先验：A 2500 / B 2400 / C 2300
看两种设置下，合并榜单能否把 A/B/C 分开。
"""
import sys
from collections import defaultdict

import numpy as np

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Entry, Lobby, Params, rate

RNG = np.random.default_rng(20261211)
GROUPS = {"A": 3.0, "B": 2.0, "C": 1.0}
N_TEAM, N_PLAYER, N_LOBBY, N_GAME = 20, 3, 6, 6

# 建队：每队 3 人，个人强度 = 队伍强度 + 队内差异
teams = {}
for g, base in GROUPS.items():
    for t in range(N_TEAM):
        ts = base + RNG.normal(0, 0.8)
        roster = [(f"{g}{t:02d}p{i}", ts + RNG.normal(0, 0.35), g) for i in range(N_PLAYER)]
        teams[f"{g}{t:02d}"] = dict(group=g, strength=ts, roster=roster)


def make_stats(skill):
    """把个人强度映射成八列原始值（带噪声）。核心只取厅内分位，量纲不影响结果。"""
    s = skill + RNG.normal(0, 0.4)
    return dict(kills=max(0.5, 3.0 + s), assists=max(0.5, 3.0 + 0.6 * s), knocks=max(0.5, 3.5 + s),
                dmg=max(200, 900 + 180 * s), dmg_diff=120 * s, revives=max(0.0, 1.0 + 0.3 * s),
                survival=max(60, 700 + 90 * s), kp=min(1.0, 0.65 + 0.06 * s))


def simulate():
    lobbies = []
    for g in GROUPS:
        pool = [t for t in teams if teams[t]["group"] == g]
        for day in range(N_LOBBY):
            draw = list(RNG.permutation(pool))[:N_TEAM]
            noise = {t: RNG.normal(0, 1.0) for t in draw}
            order = sorted(draw, key=lambda t: -(teams[t]["strength"] + noise[t]))
            place = {t: i + 1 for i, t in enumerate(order)}
            entries = []
            for t in draw:
                for name, skill, grp in teams[t]["roster"]:
                    entries.append(Entry(name=name, team=t, games=N_GAME, place=place[t],
                                         n_teams=N_TEAM, stats=make_stats(skill)))
            lobbies.append(Lobby(sheet=f"{g}_D{day+1}", entries=entries, stage="group"))
    return lobbies


def report(tag, lobbies, priors=None, params=Params()):
    # 传 priors 时按分组给不同起始分
    p = Params(**{**{f.name: getattr(params, f.name) for f in params.__dataclass_fields__.values()}})
    recs, board = rate(lobbies, p, priors=priors)
    top = sorted(board.rows, key=lambda r: -r["rating"])
    by_g = defaultdict(list)
    for r in top:
        by_g[r["name"][0]].append(r)
    # 组均值（用全量选手）
    allr = defaultdict(list)
    for r in board.rows:
        allr[r["name"][0]].append(r["rating"])
    print(f"\n=== {tag} ===")
    print("组均值:", {g: round(float(np.mean(v)), 1) for g, v in sorted(allr.items())})
    print("各组榜首:", {g: round(max(x["rating"] for x in v), 1) for g, v in sorted(by_g.items())})
    pool = {
        "A": sorted(allr["A"], reverse=True),
        "C": sorted(allr["C"], reverse=True),
    }
    print("A 组第 1 与 C 组第 1 的分差:",
          round(pool["A"][0] - pool["C"][0], 1))
    t10 = [r["name"][0] for r in top[:10]]
    print("合并榜前 10 的组别:", "".join(t10), "|  A 占", t10.count("A"), "/10")
    t40 = [r["name"][0] for r in top[:40]]
    print("合并榜前 40 的组别构成: A%d B%d C%d" % (t40.count("A"), t40.count("B"), t40.count("C")))
    # 跨组排序正确率：所有 A-C 配对中 A 分数更高的比例
    a, c = allr["A"], allr["C"]
    win = sum(1 for x in a for y in c if x > y)
    print("A 与 C 两两比较中 A 更高的比例: %.3f（理想 1.000，随机 0.5）" % (win / (len(a) * len(c))))
    return top


lobbies = simulate()
report("① 全员 2400 起评（当前默认）", lobbies)

priors = {}
for t, info in teams.items():
    base = {"A": 2500.0, "B": 2400.0, "C": 2300.0}[info["group"]]
    for name, *_ in info["roster"]:
        priors[name] = (base, 0)
report("② 分级先验 A2500 / B2400 / C2300", lobbies, priors=priors)
