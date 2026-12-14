# -*- coding: utf-8 -*-
"""给 P 加「队内对比」的几种方案对比。

方案：
  abs      现状：每列取厅内绝对分位
  share    队内占比：每列先算「个人 / 队伍总和」，再取厅内分位
  resid    队内残差：每列先减去队伍均值，再取厅内分位
  mix60/40 ◇ 绝对 + ◇ 队内残差（保留绝对量级，同时剥离队伍强弱）
  mix50/50 ◇ 绝对 + ◇ 队内占比

指标（都是越低/越高越好）：
  mate   与两名队友 P 的相关（越接近 0，说明越只看个人）
  withS  与队伍名次 S 的相关（越低，与名次项越不重复）
  split  奇偶分厅的个人层面信度（越高越可重复）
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


def variants(lb):
    """返回 {方案名: {name: P}}。"""
    teams = defaultdict(list)
    for e in lb.entries:
        teams[e.team].append(e)
    tot = {t: {k: sum((x.stats.get(k) or 0) for x in mem) for k, _ in COLUMNS}
           for t, mem in teams.items()}
    mean = {t: {k: np.mean([(x.stats.get(k) or 0) for x in mem]) for k, _ in COLUMNS}
            for t, mem in teams.items()}

    def pack(getter):
        cols = {k: percentile([getter(e, k) for e in lb.entries]) for k, _ in COLUMNS}
        return {e.name: sum(w * cols[k][i] for k, w in COLUMNS)
                for i, e in enumerate(lb.entries)}

    a = pack(lambda e, k: e.stats.get(k) or 0)
    s = pack(lambda e, k: (e.stats.get(k) or 0) / tot[e.team][k] if tot[e.team][k] else 1 / 3)
    r = pack(lambda e, k: (e.stats.get(k) or 0) - mean[e.team][k])
    m = {n: 0.6 * a[n] + 0.4 * r[n] for n in a}
    m2 = {n: 0.5 * a[n] + 0.5 * s[n] for n in a}
    return dict(abs=a, share=s, resid=r, mix_r=m, mix_s=m2)


def run(region, path):
    lobs, _ = load(path, SCORES)
    al, _, _ = resolve.build(lobs, region)
    resolve.apply(lobs, al)
    recs, _ = rate(lobs, Params())
    S = {(r.sheet, r.name): r.s_place for r in recs}
    V = {lb.sheet: variants(lb) for lb in lobs}

    out = {}
    for scheme in ("abs", "share", "resid", "mix_r", "mix_s"):
        mate_a, mate_b, s_a = [], [], []
        odd, even = defaultdict(list), defaultdict(list)
        for i, lb in enumerate(lobs):
            by_team = defaultdict(list)
            for e in lb.entries:
                by_team[e.team].append(e.name)
            for t, names in by_team.items():
                if len(names) < 2:
                    continue
                for n in names:
                    others = [V[lb.sheet][scheme][m] for m in names if m != n]
                    mate_a.append(V[lb.sheet][scheme][n])
                    mate_b.append(float(np.mean(others)))
            for e in lb.entries:
                s_a.append((V[lb.sheet][scheme][e.name], S[(lb.sheet, e.name)]))
                (odd if i % 2 == 0 else even)[e.name].append(V[lb.sheet][scheme][e.name])
        com = [n for n in odd if n in even]
        out[scheme] = dict(
            mate=spearmanr(mate_a, mate_b).statistic,
            withS=spearmanr([x for x, _ in s_a], [y for _, y in s_a]).statistic,
            split=spearmanr([np.mean(odd[n]) for n in com],
                            [np.mean(even[n]) for n in com]).statistic)
    return out


res = {k: run(k, v) for k, v in FILES.items()}
names = {"abs": "现状（绝对分位）", "share": "纯队内占比",
         "resid": "纯队内残差", "mix_r": "混合 0.6绝对+0.4残差", "mix_s": "混合 0.5绝对+0.5占比"}
print("%-24s %8s %8s %8s" % ("方案", "队友相关", "与S相关", "分半信度"))
for sc, label in names.items():
    m = {k: float(np.mean([res[r][sc][k] for r in res])) for k in ("mate", "withS", "split")}
    print("%-24s %+8.3f %+8.3f %8.3f" % (label, m["mate"], m["withS"], m["split"]))
print("\n分赛区明细（与 S 的相关，越低越不与名次项重复）：")
for r in res:
    print("  %-5s " % r + "  ".join("%s %+.3f" % (s, res[r][s]["withS"]) for s in names))
