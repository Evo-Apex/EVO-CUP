# -*- coding: utf-8 -*-
"""队内对比权重 p_relative 的扫描：四个赛区 × 六个取值。

看四件事：
  mate   我与队友 P 的相关（越接近 0 越好：P 只反映个人）
  withS  P 与队伍名次 S 的相关（越低：越不与名次项重复计分）
  split  个人层面奇偶分厅信度（越高：越可重复）
  conc   厅内预测一致率（越高：分数越能预测名次，随机 0.500）
  gap    同队三人单厅极差（越大：战斗机与拖拉机分得越开）
"""
import json
import sys
from collections import defaultdict

import numpy as np
from scipy.stats import spearmanr

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
import resolve
from elo_core import Params, rate
from lan_loader import load
from validate import evaluate

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
FILES = {
    "线下": BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx",
    "亚太南": BASE + r"\36\362a72460dc3fdbb1fc428392ba7d4c9f80372454233da26bf356d8114b62e61\Y6S2亚太南.xlsx",
    "美洲": BASE + r"\b8\b835be7b2b2d31fbd163802468acdbab1872d801e2cb0ef3da3f48a704832460\Y6S2美洲.xlsx",
}
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"

LOBS = {}
for reg, path in FILES.items():
    lobs, _ = load(path, SCORES)
    al, _, _ = resolve.build(lobs, reg)
    resolve.apply(lobs, al)
    LOBS[reg] = lobs


def mate_corr(recs):
    g = defaultdict(list)
    for r in recs:
        g[(r.sheet, r.team)].append(r)
    a, b = [], []
    for rs in g.values():
        if len(rs) < 2:
            continue
        for r in rs:
            a.append(r.p_perf)
            b.append(float(np.mean([x.p_perf for x in rs if x.name != r.name])))
    return spearmanr(a, b).statistic


def with_s(recs):
    return spearmanr([r.p_perf for r in recs], [r.s_place for r in recs]).statistic


rows = []
for prel in (0.0, 0.2, 0.3, 0.4, 0.5, 0.6, 1.0):
    P = Params(p_relative=prel)
    agg = defaultdict(list)
    for reg, lobs in LOBS.items():
        recs, _ = rate(lobs, P)
        m = evaluate(lobs, P, boot=1)
        agg["mate"].append(mate_corr(recs))
        agg["withS"].append(with_s(recs))
        agg["split"].append(m["split"])
        agg["conc"].append(m["conc"])
        agg["gap"].append(m["gap"])
        agg["sd"].append(m["sd"])
        agg["rho"].append(m["rho_place"])
    r = {k: float(np.mean(v)) for k, v in agg.items()}
    r["prel"] = prel
    rows.append(r)
    print("p_rel=%.1f  队友相关 %+.3f  与S %+.3f  分半 %.3f  一致率 %.3f  "
          "队内极差 %5.1f  sd %5.1f  ρ名次 %+.3f" %
          (prel, r["mate"], r["withS"], r["split"], r["conc"], r["gap"], r["sd"], r["rho"]))

json.dump(rows, open(r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\sweep_prel.json",
                     "w", encoding="utf-8"), ensure_ascii=False, indent=1)
