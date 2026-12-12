# -*- coding: utf-8 -*-
"""对照用户给的 PDF（Evo Evaluator v2 个人 Elo 评分公式文档）与 v2.1 的三处硬差异。

A. E 用「个人 Elo 对全厅 59 人两两配对取均值」 vs v2.1 的「队均分 vs 对手队均分」
B. P' = clip(P + γ(P − P̄_team), 0, 1) 的 clip 会破坏零和，看泄漏有多大
C. 公式里没有 G（局数）维度，看幅度缩到多少
"""
import statistics
import sys
from collections import defaultdict

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Params, expected, rate
from lan_loader import load

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
LAN = BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx"
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"

lobs, info = load(LAN, SCORES)
print("数据：", info)

sd = lambda rows: statistics.pstdev([r["rating"] for r in rows])
rng = lambda rows: (min(r["rating"] for r in rows), max(r["rating"] for r in rows))

# ---------- 基线 v2.1 与「K 只有 40、没有 G=6」的幅度对比 ----------
recs, board = rate(lobs, Params())
recs_k, board_k = rate(lobs, Params(k_new=40 / 6, k_mid=40 / 6, k_top=40 / 6,
                                    k_games_cap=1e9))
print()
print("【C】幅度：公式里没有 G 这一项")
print(f"  v2.1  kw = min(K×G,700)×W，K=40、G=6 → 单厅步长 240")
print(f"        终分 sd {sd(board.rows):.1f}   区间 {rng(board.rows)[0]:.0f}~{rng(board.rows)[1]:.0f}")
print(f"  PDF   ΔR = K×W×(S−E)，K=40       → 单厅步长  40（只有 1/6）")
print(f"        终分 sd {sd(board_k.rows):.1f}   区间 {rng(board_k.rows)[0]:.0f}~{rng(board_k.rows)[1]:.0f}")
print(f"  同一批数据，sd 比 {sd(board.rows)/sd(board_k.rows):.2f} 倍")

# ---------- A：E 的口径 ----------
recs0, _ = rate(lobs, Params(p_relative=0.0))
by = defaultdict(list)
for r in recs0:
    by[r.sheet].append(r)

d_all, d_opp, d_comp, pts, rel = [], [], [], [], []
per_lobby = []
for sh, rs in by.items():
    if len(rs) < 30:
        continue
    R = {r.name: r.rating_before for r in rs}
    tm = {r.name: r.team for r in rs}
    la, lo, lc = [], [], []
    for r in rs:
        others = [x for x in rs if x.name != r.name]
        e_all = sum(expected(R[r.name], R[x.name]) for x in others) / len(others)
        opp = [x for x in others if tm[x.name] != r.team]
        e_opp = (sum(expected(R[r.name], R[x.name]) for x in opp) / len(opp)) if opp else 0.5
        la.append(e_all - r.e_expect)
        lo.append(e_opp - r.e_expect)
        lc.append(e_all - e_opp)
        pts.append(r.kw * (e_all - r.e_expect))
        if abs(r.e_expect - 0.5) > 1e-9:
            rel.append((e_all - r.e_expect) / (0.5 - r.e_expect) if r.e_expect < 0.5 else (e_all - r.e_expect) / (0.5 - r.e_expect))
    d_all += la
    d_opp += lo
    d_comp += lc
    per_lobby.append((sh, statistics.fmean(la), statistics.fmean(lc)))

ma = lambda v: statistics.fmean(abs(x) for x in v)
print()
print("【A】E 的口径差异（全厅 59 人两两配对 − 队均分口径）")
print(f"  每人每厅 E 差：平均 |ΔE| {ma(d_all):.4f}，最大 {max(abs(x) for x in d_all):.4f}，有符号均值 {statistics.fmean(d_all):+.4f}")
print(f"  其中「队友把你期望抬高」占：平均 |ΔE| {ma(d_comp):.4f}，有符号均值 {statistics.fmean(d_comp):+.4f}")
print(f"  剔除队友、只对厅内其他队 57 人算：平均 |ΔE| {ma(d_opp):.4f}")
print(f"  换算成分数（kw=240 的常规厅）：平均 |ΔΔR| {ma(pts):.1f} 分/厅，95 分位 {sorted(abs(x) for x in pts)[int(len(pts)*0.95)]:.1f} 分")

# ---------- B：γ 修正的 clip 泄漏 ----------
print()
print("【B】P' = clip(P + γ(P − P̄_team), 0, 1) 的零和泄漏（p_relative=0 的绝对分位口径）")
for gamma in (0.3, 0.5, 1.0):
    clipped = total = 0
    leak_p = 0.0
    lob_leak = []
    for sh, rs in by.items():
        if len(rs) < 30:
            continue
        tp = defaultdict(list)
        for r in rs:
            tp[r.team].append(r.p_perf)
        tmean = {t: statistics.fmean(v) for t, v in tp.items()}
        L = 0.0
        for r in rs:
            raw = r.p_perf + gamma * (r.p_perf - tmean[r.team])
            pp = min(1.0, max(0.0, raw))
            if abs(pp - raw) > 1e-9:
                clipped += 1
            L += pp - r.p_perf
            total += 1
        leak_p += L
        lob_leak.append(L / len(rs))
    b = leak_p / total                      # 人均 P 虚增
    print(f"  γ={gamma:.1f}：被 clip 的选手 {clipped}/{total} = {clipped/total:.1%}，"
          f"人均 P 虚增 {b:+.4f}")
    print(f"        公摊后每人被扣：PDF 尺度(K=40) {0.42*40*b:+.2f} 分，v2.1 尺度(kw=240) {0.42*240*b:+.2f} 分")

# ---------- 补充：γ 对「等效名次权重」的影响 ----------
print()
print("【附】γ 会让表现项方差变大，等效名次权重被推高（与 v2.1 的 p_relative 同向）")
for gamma in (0.0, 0.3, 0.5, 1.0):
    ps, ss = [], []
    for sh, rs in by.items():
        if len(rs) < 30:
            continue
        tp = defaultdict(list)
        for r in rs:
            tp[r.team].append(r.p_perf)
        tmean = {t: statistics.fmean(v) for t, v in tp.items()}
        for r in rs:
            ps.append(min(1.0, max(0.0, r.p_perf + gamma * (r.p_perf - tmean[r.team]))))
            ss.append(r.s_place)
    mp, ms = statistics.fmean(ps), statistics.fmean(ss)
    cov = statistics.fmean((a - mp) * (b - ms) for a, b in zip(ps, ss))
    vp = statistics.pvariance(ps)
    beta = cov / vp if vp else 0.0
    eff = 0.42 + 0.58 / (1 + 0.42 / 0.58 * beta) if beta else 0.42
    print(f"  γ={gamma:.1f}  P 标准差 {vp**0.5:.4f}   P~S 斜率 {beta:+.3f}   名义表现 42% → 等效 {eff:.1%}")
