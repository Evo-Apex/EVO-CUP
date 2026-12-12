# -*- coding: utf-8 -*-
"""v2 模型在四赛区（线下 + 亚太南 + 亚太北 + 美洲）的验证。

指标：零和、分布、与结果一致性、厅内预测力、奇偶分半、bootstrap 前十留存、
      λ 敏感性、分量份额、队内分化、榜单资格。
"""
import json
import random
import sys

import numpy as np
from scipy.stats import spearmanr

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Params, component_shares, percentile, rate, zero_sum_error
from lan_loader import load

BASE = r"C:\Users\ROG\AppData\Roaming\LobsterAI\dsh-profile\attachments\v1\files"
SCORES = r"C:\Users\ROG\lobsterai\project\.cowork-temp\algs\scores.json"
FILES = {
    "线下": BASE + r"\36\36596aa8138fa5e33a867b8c7a975d3a8efad5d3c20484d988a3f8c3ac5388eb\Y6S2拉斯维加斯线下.xlsx",
    "亚太南": BASE + r"\36\362a72460dc3fdbb1fc428392ba7d4c9f80372454233da26bf356d8114b62e61\Y6S2亚太南.xlsx",
    "亚太北": BASE + r"\af\af25532d0213d1217dab98a288239d8504f62d3f73248ea004af392d8dcbd0ce\Y6S2亚太北.xlsx",
    "美洲": BASE + r"\b8\b835be7b2b2d31fbd163802468acdbab1872d801e2cb0ef3da3f48a704832460\Y6S2美洲.xlsx",
}
P = Params()


def evaluate(lobs, params=None, boot=100, seed=61):
    p = params or P
    recs, board = rate(lobs, p)
    rate_map = {b["name"]: b["rating"] for b in board.rows}
    place_by = {(lb.sheet, e.team): e.place for lb in lobs for e in lb.entries}

    hist = {}
    for lb in lobs:
        for e in lb.entries:
            hist.setdefault(e.name, []).append(e.place)
    rho_place = spearmanr([rate_map[n] for n in rate_map],
                          [float(np.mean(hist[n])) for n in rate_map]).statistic

    fin = {e.name: e.place for lb in lobs if lb.stage == "final" for e in lb.entries}
    fn = [n for n in fin if n in rate_map]
    rho_final = spearmanr([rate_map[n] for n in fn], [fin[n] for n in fn]).statistic

    acc = {}
    for r in recs:
        acc.setdefault(r.sheet, {}).setdefault(r.team, []).append(r.rating_before)
    hit = tot = 0
    for s in list(acc)[1:]:
        tm = {t: float(np.mean(v)) for t, v in acc[s].items()}
        ts = sorted(tm)
        for i in range(len(ts)):
            for j in range(i + 1, len(ts)):
                a, b = ts[i], ts[j]
                pa, pb = place_by.get((s, a)), place_by.get((s, b))
                if pa is None or pb is None or abs(pa - pb) < 1e-9 or abs(tm[a] - tm[b]) < 1e-9:
                    continue
                tot += 1
                hit += (tm[a] - tm[b]) * (pa - pb) < 0
    conc = hit / tot if tot else float("nan")

    odd = [l for i, l in enumerate(lobs) if i % 2 == 0]
    even = [l for i, l in enumerate(lobs) if i % 2 == 1]
    m1 = {b["name"]: b["rating"] for b in rate(odd, p)[1].rows}
    m2 = {b["name"]: b["rating"] for b in rate(even, p)[1].rows}
    com = [n for n in m1 if n in m2]
    split = spearmanr([m1[n] for n in com], [m2[n] for n in com]).statistic

    rnd = random.Random(seed)
    top10 = [b["name"] for b in board.by_rating()[:10]]
    cnt = {n: 0 for n in top10}
    for _ in range(boot):
        smp = [lobs[i] for i in [rnd.randrange(len(lobs)) for _ in lobs]]
        bb = {b["name"]: b["rating"] for b in rate(smp, p)[1].rows}
        for n in sorted(bb, key=lambda z: -bb[z])[:10]:
            if n in cnt:
                cnt[n] += 1
    retain = float(np.mean([cnt[n] / boot for n in top10]))

    gaps = {}
    for r in recs:
        gaps.setdefault((r.sheet, r.team), []).append(r.delta)
    gap = float(np.mean([max(v) - min(v) for v in gaps.values() if len(v) >= 2]))

    rr = np.array([b["rating"] for b in board.rows])
    sh = component_shares(recs, p.lam)
    return dict(n=len(rr), rmin=float(rr.min()), rmax=float(rr.max()), sd=float(rr.std()),
                zero=max(abs(v) for v in zero_sum_error(recs).values()),
                dR_abs=float(np.mean([abs(r.delta) for r in recs])),
                rho_place=float(rho_place), rho_final=float(rho_final), conc=float(conc),
                split=float(split), retain=retain, gap=gap,
                share_place=sh["place"], share_perf=sh["perf"],
                qualified=len(board.qualified(p)), **{})


def main():
    OUT = {"params": dict(init=P.init_rating, scale=P.scale, lam=P.lam,
                          k=[P.k_new, P.k_mid, P.k_top], k_mode=P.k_mode,
                          w=dict(group=P.w_group, playoff=P.w_playoff, final=P.w_final),
                          min_games=P.min_games_board), "regions": {}}
    ALL_LOBS = {}
    for reg, path in FILES.items():
        lobs, info = load(path, SCORES)
        ALL_LOBS[reg] = lobs
        OUT["regions"][reg] = dict(info=info, **evaluate(lobs))
        m = OUT["regions"][reg]
        print("%-5s 人%3d 零和 %.1e 终分 %.0f~%.0f sd%.0f ρ名次%+.3f ρ决赛%+.3f 并列%.3f 分半%.3f 留存%.2f 队内%.1f 份额%.0f/%.0f"
              % (reg, m["n"], m["zero"], m["rmin"], m["rmax"], m["sd"], m["rho_place"],
                 m["rho_final"], m["conc"], m["split"], m["retain"], m["gap"],
                 m["share_place"] * 100, m["share_perf"] * 100))

    # λ 敏感性（四区平均）
    sens = {}
    for lam in (0.30, 0.35, 0.40, 0.42, 0.45, 0.50):
        rows = [evaluate(ALL_LOBS[r], Params(lam=lam), boot=1) for r in FILES]
        sens[f"{lam:.2f}"] = dict(rho_place=float(np.mean([x["rho_place"] for x in rows])),
                                  conc=float(np.mean([x["conc"] for x in rows])),
                                  gap=float(np.mean([x["gap"] for x in rows])))
    OUT["lam_sensitivity"] = sens
    print("\nλ 敏感性（四区均值）：")
    for k, v in sens.items():
        print("  λ=%s  ρ名次 %+.3f  并列 %.3f  队内分化 %.1f" % (k, v["rho_place"], v["conc"], v["gap"]))

    # 汇总
    keys = ["zero", "sd", "rho_place", "rho_final", "conc", "split", "retain", "gap",
            "share_place", "share_perf"]
    OUT["summary"] = {k: float(np.mean([OUT["regions"][r][k] for r in FILES])) for k in keys}
    OUT["summary"]["zero_max"] = float(max(OUT["regions"][r]["zero"] for r in FILES))

    json.dump(OUT, open(r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\validate_stats.json",
                        "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("\n四区均值：", {k: round(v, 3) if isinstance(v, float) else v for k, v in OUT["summary"].items()})


if __name__ == "__main__":
    main()
