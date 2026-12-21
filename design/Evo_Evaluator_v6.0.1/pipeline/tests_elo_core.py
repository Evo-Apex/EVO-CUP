# -*- coding: utf-8 -*-
"""elo_core v2 的自检。python tests_elo_core.py，退出码 0 即通过。

钉住的性质：
  1 分位中性：任一列分位和 = n/2
  2 期望对称：E(a,b) + E(b,a) = 1；同分 0.5
  3 精确零和：每厅 ΣΔR = 0，赛后总分守恒
  4 初始分无关：全员平移不改变任何 ΔR
  5 K 赛内恒定；有履历者按分数定档
  6 三核权重与总权重
  7 λ 的语义：λ 变大 → 表现项影响变大（队内分化变大）
  8 确定性
  9 单调性：同队同结果，数据更好者加分更多
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from elo_core import (COLUMNS, CORE_THREE, Entry, Lobby, Params, component_shares,
                      expected, percentile, placement_score, rate, zero_sum_error)

FAIL = []


def check(name, cond, detail=""):
    print(("  ok   " if cond else "  FAIL ") + name + (f"  {detail}" if detail else ""))
    if not cond:
        FAIL.append(name)


def mk(name, team, place, games=6, **stats):
    base = dict(kills=3, kp=0.45, dmg_diff=200, dmg=700, assists=3, knocks=5,
                survival=1200, revives=1)
    base.update(stats)
    return Entry(name=name, team=team, games=games, place=place, n_teams=4, stats=base)


def demo():
    return Lobby(sheet="L1", stage="group", entries=[
        mk("a1", "A", 1, kills=6, kp=0.72, dmg_diff=1400, dmg=1600, knocks=9),
        mk("a2", "A", 1, kills=4, kp=0.55, dmg_diff=600, dmg=900, knocks=6),
        mk("a3", "A", 1, kills=2, kp=0.35, dmg_diff=100, dmg=500, knocks=3),
        mk("b1", "B", 2, kills=5, kp=0.62, dmg_diff=900, dmg=1300, knocks=7),
        mk("b2", "B", 2, kills=3, kp=0.48, dmg_diff=400, dmg=800, knocks=5),
        mk("b3", "B", 2, kills=1, kp=0.28, dmg_diff=-200, dmg=450, knocks=2),
        mk("c1", "C", 3, kills=2, kp=0.40, dmg_diff=300, dmg=650, knocks=4),
        mk("c2", "C", 3, kills=2, kp=0.38, dmg_diff=150, dmg=600, knocks=4),
        mk("c3", "C", 3, kills=1, kp=0.22, dmg_diff=-400, dmg=380, knocks=1),
        mk("d1", "D", 4, kills=1, kp=0.25, dmg_diff=-300, dmg=420, knocks=2),
        mk("d2", "D", 4, kills=1, kp=0.22, dmg_diff=-500, dmg=380, knocks=1),
        mk("d3", "D", 4, kills=0, kp=0.15, dmg_diff=-800, dmg=300, knocks=0),
    ])


print("== 1 分位 ==")
p = percentile([1, 2, 3, 4])
check("分位和 = n/2", abs(sum(p) - 2.0) < 1e-12, f"Σ={sum(p)}")
check("极值 0 与 1", abs(min(p)) < 1e-12 and abs(max(p) - 1) < 1e-12)
check("全并列 → 0.5", all(abs(x - 0.5) < 1e-12 for x in percentile([2, 2, 2])))
check("缺项 → 0.5", percentile([1, None, 3])[1] == 0.5)

print("== 2 期望与名次分 ==")
check("E 互补", abs(expected(2600, 2400) + expected(2400, 2600) - 1) < 1e-12)
check("同分 E=0.5", abs(expected(2400, 2400) - 0.5) < 1e-12)
check("名次分 1.0 / 0.0", placement_score(1, 20) == 1.0 and placement_score(20, 20) == 0.0)

print("== 3 零和 ==")
recs, board = rate([demo()])
s = sum(r.delta for r in recs)
check("单厅 ΣΔR = 0", abs(s) < 1e-9, f"Σ={s:.2e}")
check("赛后总分守恒", abs(sum(r.rating_after - r.rating_before for r in recs)) < 1e-9)
zs = zero_sum_error(recs)
check("按厅校验", max(abs(v) for v in zs.values()) < 1e-9)

print("== 4 初始分无关 ==")
r2, _ = rate([demo()], Params(init_rating=2000.0))
check("2400 与 2000 的 ΔR 相同",
      max(abs(a.delta - b.delta) for a, b in zip(recs, r2)) < 1e-9)

print("== 5 K 分档 ==")
two = [demo(), Lobby(sheet="L2", stage="group", entries=demo().entries)]
r3, _ = rate(two)
check("赛事内 K 恒定", all(x.k == 40 for x in r3), f"K={sorted({x.k for x in r3})}")
pri = {"a1": (2500.0, 60), "b1": (2450.0, 60), "c1": (2300.0, 60)}
r4, _ = rate([demo()], priors=pri)
kk = {x.name: x.k for x in r4}
check("有履历者按分数定档", kk["a1"] == 10 and kk["c1"] == 20, f"a1={kk['a1']} c1={kk['c1']}")
r5, _ = rate([demo()], Params(k_mode="rolling"))
check("rolling 仍低于门槛 → K=40", all(x.k == 40 for x in r5))

print("== 6 权重 ==")
tot = sum(w for _k, w in COLUMNS)
core = sum(w for k, w in COLUMNS if k in CORE_THREE)
check("列权重和为 1", abs(tot - 1) < 1e-12, f"Σ={tot}")
check("三核合计 0.64", abs(core - 0.64) < 1e-12, f"Σ={core}")
check("λ=0.42", abs(Params().lam - 0.42) < 1e-12)

print("== 7 λ 语义 ==")
def gap_of(lam):
    rr, _ = rate([demo()], Params(lam=lam))
    by = {}
    for x in rr:
        by.setdefault(x.team, []).append(x.delta)
    return max(max(v) - min(v) for v in by.values())
g40, g42 = gap_of(0.40), gap_of(0.42)
check("λ 变大 → 队内分化变大", g42 > g40, f"{g42:.2f} > {g40:.2f}")

print("== 8 确定性 ==")
a, _ = rate(two)
b, _ = rate(two)
check("两次完全一致", [x.delta for x in a] == [x.delta for x in b])

print("== 9 单调性 ==")
better = demo()
for e in better.entries:
    if e.name == "c2":
        e.stats["dmg_diff"] = 3000
rr, _ = rate([better])
g0 = [x.delta for x in rr if x.name == "c2"][0]
g1 = [x.delta for x in recs if x.name == "c2"][0]
check("净伤害更高 → 加分更多", g0 > g1, f"{g0:.2f} > {g1:.2f}")

print("== 10 分量份额 ==")
sh = component_shares(recs, 0.42)
check("名次与表现份额之和为 1", abs(sh["place"] + sh["perf"] - 1) < 1e-9,
      f"名次 {sh['place']:.3f} / 表现 {sh['perf']:.3f}（协方差 {sh['cov']:.3f}）")

print("== 11 队内对比（战斗机带拖拉机） ==")
check("p_relative 默认 0.40", abs(Params().p_relative - 0.40) < 1e-12)
check("kp 默认不参与相对化", "kp" in Params().p_rel_exclude)

try:
    Params(p_relative=1.5).check()
    check("p_relative 越界应报错", False, "未报错")
except ValueError:
    check("p_relative 越界应报错", True, "[0,1]")


def dupe(p_rel):
    """三队构造：A 队 80/30/30（大腿+两个矮子），B 队 100/100/100（最强但均衡），
    C 队 20/20/20（最弱）。大腿在厅内不是第一，但明显甩开队友。"""
    ents = []
    for name, team, place, kills in [
            ("a1", "A", 1, 80), ("a2", "A", 1, 30), ("a3", "A", 1, 30),
            ("b1", "B", 2, 100), ("b2", "B", 2, 100), ("b3", "B", 2, 100),
            ("c1", "C", 3, 20), ("c2", "C", 3, 20), ("c3", "C", 3, 20)]:
        ents.append(Entry(name=name, team=team, games=6, place=place, n_teams=3,
                          stats=dict(kills=kills, assists=kills * 0.6, knocks=kills * 1.1,
                                     dmg=kills * 120, dmg_diff=kills * 36, revives=2,
                                     survival=kills * 20, kp=0.5)))
    return rate([Lobby(sheet="L", entries=ents, stage="group")], Params(p_relative=p_rel))


abs_p, _ = dupe(0.0)
rel_p, _ = dupe(0.40)
p_abs = {r.name: r.p_perf for r in abs_p}
p_rel = {r.name: r.p_perf for r in rel_p}
check("大腿表现分上升", p_rel["a1"] > p_abs["a1"] + 1e-6,
      f"{p_rel['a1']:.3f} > {p_abs['a1']:.3f}")
check("同队被带者表现分下降", p_rel["a2"] < p_abs["a2"] - 1e-6,
      f"{p_rel['a2']:.3f} < {p_abs['a2']:.3f}")
check("队内差距被拉开", (p_rel["a1"] - p_rel["a2"]) > (p_abs["a1"] - p_abs["a2"]),
      f"{p_rel['a1'] - p_rel['a2']:.3f} > {p_abs['a1'] - p_abs['a2']:.3f}")
check("均衡三人组混合后仍完全相等",
      abs(p_rel["b1"] - p_rel["b2"]) < 1e-12 and abs(p_rel["b2"] - p_rel["b3"]) < 1e-12,
      f"{p_rel['b1']:.3f}")
check("强队均衡者不再因队伍强而额外加分", p_rel["b1"] < p_abs["b1"] - 1e-6,
      f"{p_rel['b1']:.3f} < {p_abs['b1']:.3f}")
check("旧口径下强队均衡者压过弱队大腿（这就是要修的问题）", p_abs["b1"] > p_abs["a1"],
      f"b1 {p_abs['b1']:.3f} > a1 {p_abs['a1']:.3f}")
check("新口径下弱队大腿反超强队均衡者", p_rel["a1"] > p_rel["b1"],
      f"a1 {p_rel['a1']:.3f} > b1 {p_rel['b1']:.3f}")

# 净伤害缺失：按 dmg − dmg_taken 自动反算（与直接给 dmg_diff 的结果完全一致）
def _dmg_lobby(explicit):
    rows = [("x1", "X", 1, 1500, 600), ("x2", "X", 1, 900, 500), ("x3", "X", 1, 400, 450),
            ("y1", "Y", 2, 1300, 700), ("y2", "Y", 2, 800, 400), ("y3", "Y", 2, 300, 300)]
    es = []
    for i, (nm, team, pl, dmg, taken) in enumerate(rows):
        st = dict(kills=2 + i, kp=0.3 + 0.08 * i, dmg=dmg, assists=2, knocks=4, survival=900, revives=1)
        if explicit:
            st["dmg_diff"] = dmg - taken
        else:
            st["dmg_taken"] = taken
        es.append(Entry(name=nm, team=team, games=6, place=pl, n_teams=2, stats=st))
    return rate([Lobby(sheet="L", entries=es, stage="")])[0]


_rec_a = {r.name: r.p_perf for r in _dmg_lobby(True)}
_rec_b = {r.name: r.p_perf for r in _dmg_lobby(False)}
check("净伤害缺失时按 伤害−承伤 自动反算",
      all(abs(_rec_a[n] - _rec_b[n]) < 1e-12 for n in _rec_a),
      f"x1 {_rec_a['x1']:.4f} / {_rec_b['x1']:.4f}")

print()
if FAIL:
    print("失败 %d 项：%s" % (len(FAIL), FAIL))
    raise SystemExit(1)
print("全部通过")
