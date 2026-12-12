# -*- coding: utf-8 -*-
"""用 v2.1 内核实算 evo-doc 页面里的三个算例，输出可直接粘贴的表格数据。"""
import sys

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Entry, Lobby, Params, rate

# 12 人 / 4 队 / 6 局；全员老将、赛前 2400 → K=10，常规赛 W=1.0，kw=60
def mk(name, team, place, **st):
    base = dict(kills=0, kp=0, dmg_diff=0, dmg=0, assists=0, knocks=0,
                survival=0, revives=0)
    base.update(st)
    return Entry(name=name, team=team, games=6, place=place, n_teams=4, stats=base)

entries = [
    # A 队第 1：带飞 / 中庸 / 躺赢
    mk("甲", "A", 1, kills=6, kp=0.75, dmg_diff=900, dmg=1400, assists=2, knocks=8, survival=950),
    mk("丙", "A", 1, kills=2, kp=0.55, dmg_diff=250, dmg=700, assists=3, knocks=3, survival=780, revives=1),
    mk("乙", "A", 1, kills=0, kp=0.30, dmg_diff=60, dmg=300, assists=1, knocks=1, survival=620),
    # B 队第 2：三人平均
    mk("丁", "B", 2, kills=3, kp=0.60, dmg_diff=420, dmg=900, assists=3, knocks=4, survival=800, revives=1),
    mk("戊", "B", 2, kills=2, kp=0.55, dmg_diff=300, dmg=760, assists=4, knocks=3, survival=760),
    mk("己", "B", 2, kills=1, kp=0.45, dmg_diff=150, dmg=520, assists=2, knocks=2, survival=700),
    # C 队第 3：爆杀早死 / 平庸 / 挂机
    mk("庚", "C", 3, kills=5, kp=0.85, dmg_diff=850, dmg=1100, knocks=5, survival=300),
    mk("壬", "C", 3, kills=2, kp=0.50, dmg_diff=180, dmg=600, assists=2, knocks=2, survival=420, revives=1),
    mk("辛", "C", 3, kills=0, kp=0.20, dmg_diff=40, dmg=200, assists=1, survival=250),
    # D 队第 4：全队低迷
    mk("子", "D", 4, kills=1, kp=0.40, dmg_diff=80, dmg=380, assists=1, knocks=1, survival=300),
    mk("丑", "D", 4, kills=0, kp=0.25, dmg_diff=30, dmg=220, knocks=1, survival=260),
    mk("寅", "D", 4, kills=0, kp=0.15, dmg_diff=10, dmg=120, survival=200),
]

def run(w=1.0, label=""):
    p = Params(lam=0.42, init_rating=2400.0, k_mode="event_locked")
    recs, board = rate([Lobby(sheet="demo", entries=entries, weight=w)], p)
    print(f"\n===== {label}  W={w}  ΣΔR={sum(r.delta for r in recs):+.6f} =====")
    print(f"{'选手':<4}{'队':<4}{'名次':<6}{'S':>7}{'P':>8}{'E':>7}{'ΔR':>9}")
    for r in recs:
        place = 4.0 - 3.0 * r.s_place
        print(f"{r.name:<4}{r.team:<4}{place:<6.1f}{r.s_place:>7.3f}"
              f"{r.p_perf:>8.3f}{r.e_expect:>7.3f}{r.delta:>+9.2f}")
    # 队内明细，方便写文档
    for r in recs:
        d = r.perf_detail
        print("    %s %s 击杀%.3f KP%.3f 净伤害%.3f 伤害%.3f 助攻%.3f 击倒%.3f 存活%.3f 救援%.3f"
              % (r.name, r.team, d["kills"], d["kp"], d["dmg_diff"], d["dmg"],
                 d["assists"], d["knocks"], d["survival"], d["revives"]))
    return recs

r1 = run(1.0, "算例一 / 二（常规赛）")
r3 = run(1.5, "算例三（总决赛）")
print("\n倍率核对：")
for a, b in zip(r1, r3):
    print(f"  {a.name}: {a.delta:+.2f} → {b.delta:+.2f}  倍数 {b.delta / a.delta:.3f}")
