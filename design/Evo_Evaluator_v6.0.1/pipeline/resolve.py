# -*- coding: utf-8 -*-
"""选手身份归并：赛区表里的显示名会跨天变化（加/去队伍标签、改名），
不归并会把同一个人拆成好几份、把局数切碎。

规则（全部只作用于同一支队伍内部，绝不跨队合并）：
  R1  归一化已由 lan_loader.clean_name 完成（剥末尾 A–D、剥 _g、去符号、转小写）。
  R2  包含归并：两个名字一个有另一个（短的一方 ≥4 字符），且两人从未在同一厅出场
      → 视为同一人。覆盖 `garyy` ⊂ `67garyy`、`khenzo` ⊂ `twitchkhenzoss`、
      `kaydnw` ⊂ `fwgkaydnw`。
  R3  手工补充表：R2 处理不到的改名（原文证据见 MANUAL 注释），逐条写明依据。
  R4  只在同队内合并；同一显示名出现在两支队伍时按两段效力分别计分（不合并）。
"""
from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Set, Tuple

#: 手工补充：(赛区, 队伍, 小名, 大名)
#: 依据：FORGEDWOLVES 在 Day1/Day3 全队三人都不带队标（DarkB / DigWasTakenB / kaydnw.B），
#: Day4 起全队改带 FWG 前缀（FWG DarkB / FWG DigB / FWG kaydnw.B）。前两个名字能靠 R2 归并，
#: 「DigWasTaken → FWG Dig」靠同槽位推定（同队三人、两块日期不重叠、其余两人一一对应）。
MANUAL = {
    ("美洲", "FORGEDWOLVES"): [("digwastaken", "fwgdig")],
}


def _suffix(a: str, b: str) -> str:
    """两个名字的公共后缀。"""
    n = 0
    while n < min(len(a), len(b)) and a[-1 - n] == b[-1 - n]:
        n += 1
    return a[len(a) - n:] if n else ""


def clusters(names: Dict[str, List[str]]) -> List[List[str]]:
    """names: 名字 → 出场工作表列表。返回按包含关系归并后的簇。"""
    ks = list(names)
    parent = {k: k for k in ks}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for i, a in enumerate(ks):
        for b in ks[i + 1:]:
            if set(names[a]) & set(names[b]):      # 同厅出场 → 一定是两个人
                continue
            short, long = (a, b) if len(a) <= len(b) else (b, a)
            if len(short) >= 4 and short in long:
                union(a, b)
                continue
            # 共同后缀：队伍改标签导致 (TRK_buxtz → SLG_buxtz)，前缀换掉但名字本身没变
            if len(_suffix(a, b)) >= 5:
                union(a, b)

    out = defaultdict(list)
    for k in ks:
        out[find(k)].append(k)
    return [sorted(v) for v in out.values()]


def build(lobbies, region: str = ""):
    """返回 (别名映射 {(team, name): 规范名}, 日志行, 统计)。"""
    ind = defaultdict(lambda: defaultdict(list))
    for lb in lobbies:
        for e in lb.entries:
            ind[e.team][e.name].append(lb.sheet)

    alias: Dict[Tuple[str, str], str] = {}
    log: List[str] = []
    n_before = sum(len(v) for v in ind.values())
    merged_groups = 0

    for team, names in ind.items():
        for grp in clusters(names):
            if len(grp) < 2:
                continue
            # 规范名取「最长」的那个：信息最全，也便于人工核对
            canon = max(grp, key=lambda x: (len(x), x))
            for n in grp:
                alias[(team, n)] = canon
            merged_groups += 1
            log.append(f"{team}: {' = '.join(grp)} → {canon}")

        for short, long in MANUAL.get((region, team), []):
            cand_s = [n for n in names if n == short]
            cand_l = [n for n in names if n == long]
            if cand_s and cand_l:
                canon = long
                alias[(team, short)] = canon
                prev = [k for k, v in alias.items() if v == short and k[0] == team]
                for k in prev:
                    alias[k] = canon
                merged_groups += 1
                log.append(f"{team}: {short} = {long} → {canon}  [R3 手工]")

    n_after = len({alias.get((t, n), n) for t, ns in ind.items() for n in ns})
    return alias, log, dict(before=n_before, after=n_after, groups=merged_groups)


def apply(lobbies, alias):
    for lb in lobbies:
        for e in lb.entries:
            e.name = alias.get((e.team, e.name), e.name)
    return lobbies
