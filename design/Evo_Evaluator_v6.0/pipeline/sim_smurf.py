# -*- coding: utf-8 -*-
"""炸鱼实验：一支 B 组实力的队去打 C 组，能不能在总榜上压过 A 组中游。

构造：
  A 组 20 队，真实强度 ~N(3.0, 0.8)
  C 组 20 队，真实强度 ~N(1.0, 0.8)
  炸鱼队 1 支，真实强度 2.0（B 组水平），顶替 C 组里最弱的一支报名
每组 3 人、每厅 6 局，一厅 20 队。A 组与 C 组从不同场。
看：炸鱼队打 2 厅 / 6 厅后的分数，分别与 A 组中游、A 组头部的分数比。
"""
import sys
from collections import defaultdict

import numpy as np

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Entry, Lobby, Params, rate

N_TEAM, N_PLAYER, N_GAME, N_LOBBY = 20, 3, 6, 6


def make_stats(skill, rng):
    s = skill + rng.normal(0, 0.4)
    return dict(kills=max(0.5, 3.0 + s), assists=max(0.5, 0.5 + 0.6 * s), knocks=max(0.5, 3.5 + s),
                dmg=max(200, 900 + 180 * s), dmg_diff=120 * s, revives=max(0.0, 1.0 + 0.3 * s),
                survival=max(60, 700 + 90 * s), kp=min(1.0, 0.65 + 0.06 * s))


def build(seed):
    rng = np.random.default_rng(seed)
    teams = {}
    for t in range(N_TEAM):
        teams[f"A{t:02d}"] = dict(g="A", s=3.0 + rng.normal(0, 0.8))
    for t in range(N_TEAM - 1):
        teams[f"C{t:02d}"] = dict(g="C", s=1.0 + rng.normal(0, 0.8))
    teams["SMURF"] = dict(g="C", s=2.0)          # 报名在 C 组的 B 组实力队
    roster = {k: [(f"{k}p{i}", v["s"] + rng.normal(0, 0.35)) for i in range(N_PLAYER)]
              for k, v in teams.items()}
    return rng, teams, roster


def lobbies_for(rng, teams, roster, group, n_lobby=N_LOBBY):
    out = []
    pool = [t for t in teams if teams[t]["g"] == group]
    for day in range(n_lobby):
        draw = pool[:]
        if group == "C":
            draw = [t for t in pool if t != "SMURF"] + ["SMURF"]
        noise = {t: rng.normal(0, 1.0) for t in draw}
        order = sorted(draw, key=lambda t: -(teams[t]["s"] + noise[t]))
        place = {t: i + 1 for i, t in enumerate(order)}
        entries = []
        for t in draw:
            for name, skill in roster[t]:
                entries.append(Entry(name=name, team=t, games=N_GAME, place=place[t],
                                     n_teams=len(draw), stats=make_stats(skill, rng)))
        out.append(Lobby(sheet=f"{group}_D{day+1}", entries=entries, stage="group"))
    return out


def run(seed, priors_fn=None, n_lobby=N_LOBBY):
    rng, teams, roster = build(seed)
    lobs = lobbies_for(rng, teams, roster, "A", n_lobby) + \
        lobbies_for(rng, teams, roster, "C", n_lobby)
    priors = priors_fn(roster) if priors_fn else None
    _, board = rate(lobs, Params(), priors=priors)
    r = {x["name"]: x["rating"] for x in board.rows}
    team_avg = {t: float(np.mean([r[n] for n, _ in roster[t]])) for t in teams}
    a_sorted = sorted([t for t in teams if teams[t]["g"] == "A"], key=lambda t: -team_avg[t])
    return dict(smurf=team_avg["SMURF"],
                a_top=team_avg[a_sorted[0]], a_mid=team_avg[a_sorted[9]],
                a_last=team_avg[a_sorted[-1]],
                c_best=max(team_avg[t] for t in teams if teams[t]["g"] == "C" and t != "SMURF"))


def summarize(tag, reps=30, priors_fn=None, n_lobby=N_LOBBY):
    rs = [run(1000 + i, priors_fn, n_lobby) for i in range(reps)]
    m = {k: float(np.mean([x[k] for x in rs])) for k in rs[0]}
    over_mid = float(np.mean([x["smurf"] > x["a_mid"] for x in rs]))
    over_top = float(np.mean([x["smurf"] > x["a_top"] for x in rs]))
    print(f"\n=== {tag}（{n_lobby} 厅，{reps} 次重复，均值）===")
    print(f"  炸鱼队 {m['smurf']:.1f}  vs  A 组中游 {m['a_mid']:.1f}（队均名次第 10 那支）  "
          f"差 {m['smurf'] - m['a_mid']:+.1f}")
    print(f"  炸鱼队 {m['smurf']:.1f}  vs  A 组头部 {m['a_top']:.1f}  差 {m['smurf'] - m['a_top']:+.1f}")
    print(f"  C 组最强（不含炸鱼队） {m['c_best']:.1f}")
    print(f"  炸鱼队超过 A 组中游的比例 {over_mid:.0%}；超过 A 组头部的比例 {over_top:.0%}")


def trajectory(seed=1000):
    """逐厅看：炸鱼队每打一厅涨多少、A 组中游同厅掉了多少。"""
    rng, teams, roster = build(seed)
    la = lobbies_for(rng, teams, roster, "A")
    lc = lobbies_for(rng, teams, roster, "C")
    print("\n=== 逐厅轨迹（单次模拟，同一批队）===")
    print("厅数  炸鱼队   本厅Δ   C组均值   A组中游  A组头部")
    prev = {}
    for k in range(1, N_LOBBY + 1):
        _, b = rate(la[:k] + lc[:k], Params())
        r = {x["name"]: x["rating"] for x in b.rows}
        ta = {t: float(np.mean([r[n] for n, _ in roster[t]])) for t in teams}
        a_sorted = sorted([t for t in teams if teams[t]["g"] == "A"], key=lambda t: -ta[t])
        c_mean = float(np.mean([ta[t] for t in teams if teams[t]["g"] == "C" and t != "SMURF"]))
        d = ta["SMURF"] - prev.get("SMURF", 2400.0)
        prev = ta
        print("%3d  %7.1f  %+6.1f  %8.1f  %8.1f  %8.1f" %
              (k, ta["SMURF"], d, c_mean, ta[a_sorted[9]], ta[a_sorted[0]]))


summarize("① 全员 2400 起评，只打 2 厅", n_lobby=2)
summarize("② 全员 2400 起评，打满 6 厅")
trajectory()


def tier_priors(roster):
    p = {}
    for t, mem in roster.items():
        base = 2500.0 if t.startswith("A") else 2300.0
        if t == "SMURF":
            base = 2300.0                      # 同样按 C 组报名，不受照顾
        for name, _ in mem:
            p[name] = (base, 0)
    return p


summarize("③ 分级先验 A2500 / C2300（炸鱼队按 C 组报名）", priors_fn=tier_priors)
