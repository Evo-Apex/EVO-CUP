# -*- coding: utf-8 -*-
"""诊断：表现分 P 里有多少是「队伍信号」，有没有跟队友对比。

三个问题：
  ① 同一厅同一队里，我的 P 和两个队友的 P 相关多少？（高 → P 在测量「队伍强不强」）
  ② P 和队伍名次分 S 相关多少？（高 → 与名次项重复计分）
  ③ 加一版「队内相对」的 P（每列先算占队伍总和的比重，再取厅内分位），
     看它能否把队友相关压下去、同时保住信度。
"""
import sys
from collections import defaultdict

import numpy as np
from scipy.stats import spearmanr

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
import resolve
from elo_core import COLUMNS, Params, percentile, rate
from lan_loader import load

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
FILES = {
    "线下": BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx",
    "亚太南": BASE + r"\36\362a72460dc3fdbb1fc428392ba7d4c9f80372454233da26bf356d8114b62e61\Y6S2亚太南.xlsx",
    "美洲": BASE + r"\b8\b835be7b2b2d31fbd163802468acdbab1872d801e2cb0ef3da3f48a704832460\Y6S2美洲.xlsx",
}
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"
P = Params()


def analyze(region, path):
    lobs, _ = load(path, SCORES)
    al, _, _ = resolve.build(lobs, region)
    resolve.apply(lobs, al)
    recs, _ = rate(lobs, P)

    # 逐厅重建：队伍总和 → 队内占比 → 厅内分位
    share_perf = {}
    team_sig = defaultdict(list)
    for lb in lobs:
        teams = defaultdict(list)
        for e in lb.entries:
            teams[e.team].append(e)
        tot = {}
        for t, mem in teams.items():
            tot[t] = {k: sum((x.stats.get(k) or 0) for x in mem) for k, _ in COLUMNS}
        # 各列入参：占比
        shares = {k: [] for k, _ in COLUMNS}
        for e in lb.entries:
            for k, _ in COLUMNS:
                v = e.stats.get(k) or 0
                d = tot[e.team][k]
                shares[k].append(v / d if d else 1.0 / len(teams[e.team]))
        pct = {k: percentile(shares[k]) for k, _ in COLUMNS}
        for i, e in enumerate(lb.entries):
            share_perf[(lb.sheet, e.name)] = sum(w * pct[k][i] for k, w in COLUMNS)

    # ① 队友相关 & ② 与 S 相关（两版 P 都算）
    by_lobby_team = defaultdict(list)
    for r in recs:
        by_lobby_team[(r.sheet, r.team)].append(r)
    rows_p, rows_p2, s_all = [], [], []
    for (sheet, team), rs in by_lobby_team.items():
        if len(rs) < 2:
            continue
        for r in rs:
            others = [x.p_perf for x in rs if x.name != r.name]
            others2 = [share_perf[(sheet, x.name)] for x in rs if x.name != r.name]
            rows_p.append((r.p_perf, float(np.mean(others))))
            rows_p2.append((share_perf[(sheet, r.name)], float(np.mean(others2))))
        for r in rs:
            s_all.append((r.p_perf, share_perf[(sheet, r.name)], r.s_place))

    r_mate = spearmanr([a for a, _ in rows_p], [b for _, b in rows_p]).statistic
    r_mate2 = spearmanr([a for a, _ in rows_p2], [b for _, b in rows_p2]).statistic
    r_s = spearmanr([a for a, _, _ in s_all], [c for _, _, c in s_all]).statistic
    r_s2 = spearmanr([b for _, b, _ in s_all], [c for _, _, c in s_all]).statistic

    # ③ 奇偶分半（个人层面）
    odd = defaultdict(list)
    even = defaultdict(list)
    for i, lb in enumerate(lobs):
        rec = {r.name: r for r in recs if r.sheet == lb.sheet}
        for n, r in rec.items():
            (odd if i % 2 == 0 else even)[n].append(
                (r.p_perf, share_perf[(lb.sheet, n)]))
    com = [n for n in odd if n in even]
    h1 = spearmanr([np.mean([x[0] for x in odd[n]]) for n in com],
                   [np.mean([x[0] for x in even[n]]) for n in com]).statistic
    h2 = spearmanr([np.mean([x[1] for x in odd[n]]) for n in com],
                   [np.mean([x[1] for x in even[n]]) for n in com]).statistic

    print(f"\n=== {region}（{len(com)} 人）===")
    print(f"  ① 我与队友 P 的相关      现状 {r_mate:+.3f}   队内占比 {r_mate2:+.3f}")
    print(f"  ② P 与队伍名次 S 的相关  现状 {r_s:+.3f}   队内占比 {r_s2:+.3f}")
    print(f"  ③ 奇偶分半信度          现状 {h1:.3f}   队内占比 {h2:.3f}")
    return r_mate, r_mate2, r_s, r_s2, h1, h2


out = [analyze(k, v) for k, v in FILES.items()]
print("\n四区均值：")
for i, name in enumerate(["队友相关 现状", "队友相关 队内占比", "与S相关 现状",
                          "与S相关 队内占比", "分半 现状", "分半 队内占比"]):
    print("  %-16s %+.3f" % (name, float(np.mean([o[i] for o in out]))))
