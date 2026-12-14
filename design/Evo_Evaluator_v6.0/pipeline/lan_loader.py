"""lan_loader.py —— 把 Y6S2 五赛区的原始表读成 elo_core 的输入。

只读三类数据：队伍名次、七列个人面板（含击杀参与与净伤害）、大厅局数。
Top10% / T10→T5% / T5→T1% / Best P. 等队伍级指标不进入个人表现分：
它们衡量的是整队结果，已经体现在名次分 S 里，放进 P 会与名次重复计分。
Kill Participation% 只有线下表自带，其余赛区按 (击杀+助攻)/队伍总击杀 反算。
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from typing import Dict, List, Optional, Tuple

import openpyxl

#: 表头 → 内部字段
FIELD = {
    "Kills": "kills",
    "Assists": "assists",
    "Kill Participation%": "kp",
    "Knocks": "knocks",
    "Dmg dealt": "dmg",
    "Dmg diff": "dmg_diff",
    "Rez.": "revives",
    "Surv. time": "survival",
    "Games": "games",
}


def clean_name(s) -> str:
    """选手名归一化：剥末尾分组字母 A–D、剥 _g 队伍后缀、去符号、转小写。

    末尾字母只在两种情况下剥：紧邻前一位是字母数字（`VaxlonC`），
    或前一位是分隔符但再往前已有 ≥2 个字符（`FWG kaydnw.B`）。
    这样 `J.A` 这类本身以「.A」结尾的名字不会被误切。
    """
    s = str(s or "").strip()
    if len(s) >= 2 and s[-1] in "ABCD":
        if s[-2].isalnum():
            s = s[:-1]
        elif len(re.sub(r"[^0-9A-Za-z]", "", s[:-2])) >= 2:
            s = s[:-2]
    s = re.sub(r"_[gG]$", "", s)
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff\u3040-\u30ff]+", "", s).lower()


def clean_team(s) -> str:
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff\u3040-\u30ff]+", "", str(s or "")).upper()


def _dur(v) -> Optional[float]:
    """'1h 31m 2s' / '6m 28s' → 秒。"""
    s = str(v or "").strip()
    h, m, c = re.search(r"(\d+)\s*h", s), re.search(r"(\d+)\s*m", s), re.search(r"(\d+)\s*s", s)
    if not (h or m or c):
        return None
    return (int(h.group(1)) if h else 0) * 3600 + (int(m.group(1)) if m else 0) * 60 + \
           (int(c.group(1)) if c else 0)


def _num(v) -> Optional[float]:
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _stage_of(sheet: str) -> str:
    low = sheet.lower()
    if "final" in low:
        return "final"
    if "winners" in low or "losers" in low:
        return "playoff"
    return "group"


def load(path: str, scores_path: str, with_units: bool = False):
    """读一张赛区表。scores_path 提供 source_url → 队伍名次。

    with_units=True 时返回 (lobbies, info, entries)，entries 为扁平记录，
    便于做权重敏感性等二次实验；默认只返回 (lobbies, info)。
    """
    from elo_core import Entry, Lobby

    scores = json.load(open(scores_path, encoding="utf-8"))
    wb = openpyxl.load_workbook(path, data_only=True)

    rows: List[dict] = []
    for sheet in wb.sheetnames:
        data = list(wb[sheet].iter_rows(values_only=True))
        if not data:
            continue
        idx = {h: i for i, h in enumerate(data[0])}
        if "Player" not in idx:
            continue
        for r in data[1:]:
            if r[idx["Player"]] is None:
                continue
            st: Dict[str, Optional[float]] = {}
            for src, key in FIELD.items():
                if src not in idx:
                    st[key] = None
                    continue
                v = r[idx[src]]
                st[key] = _dur(v) if key == "survival" else _num(v)
            rows.append(dict(sheet=sheet, url=r[idx["source_url"]],
                             name=str(r[idx["Player"]]), team=str(r[idx["Team"]]),
                             games=st.get("games") or 0.0, st=st))

    # 队内聚合：KP% 反算（表里没这列时）
    by_team: Dict[Tuple[str, str], List[dict]] = defaultdict(list)
    for x in rows:
        by_team[(x["sheet"], clean_team(x["team"]))].append(x)
    kp_derived = 0
    for _k, mem in by_team.items():
        tk = sum((x["st"].get("kills") or 0) for x in mem)
        if any(x["st"].get("kp") is None for x in mem):
            for x in mem:
                x["st"]["kp"] = (((x["st"].get("kills") or 0) + (x["st"].get("assists") or 0)) / tk
                                 if tk else 0.0)
                kp_derived += 1

    # 名次：source_url → 队伍名次，用选手名单重合度匹配
    matched: Dict[Tuple[str, str], float] = {}
    unmatched = 0
    for (sheet, team), mem in by_team.items():
        roster = {clean_name(x["name"]) for x in mem}
        cand = scores.get(mem[0]["url"], {})
        best, hits = None, 0
        for tid, v in cand.items():
            h = sum(1 for p in v["players"] if clean_name(p) in roster)
            if h > hits:
                best, hits = tid, h
        if best and hits >= 2:
            q = [z for z in cand[best]["placements"] if z is not None]
            if q:
                matched[(sheet, team)] = sum(q) / len(q)
                continue
        unmatched += 1

    # 排序：Final 放最后，其余保持文件顺序
    order = [s for s in wb.sheetnames if "final" not in s.lower()] + \
            [s for s in wb.sheetnames if "final" in s.lower()]

    by_lobby: Dict[Tuple[str, str], List[Tuple[str, List[dict]]]] = defaultdict(list)
    for (sheet, team), mem in by_team.items():
        by_lobby[(sheet, mem[0]["url"])].append((team, mem))

    lobbies: List[Lobby] = []
    flat: List[dict] = []
    for sheet in order:
        for (s, _u), grp in sorted(by_lobby.items()):
            if s != sheet:
                continue
            teams = {t for t, _ in grp}
            if len(teams) < 8:
                continue
            entries: List[Entry] = []
            for team, mem in grp:
                place = matched.get((sheet, team))
                if place is None:
                    continue
                n_teams = len(teams)
                for x in mem:
                    e = Entry(name=clean_name(x["name"]), team=team, games=x["games"],
                              place=place, n_teams=n_teams, stats=x["st"])
                    entries.append(e)
                    flat.append(dict(name=e.name, team=team, sheet=sheet, games=e.games,
                                     place=place, n_teams=n_teams, stats=x["st"]))
            if entries:
                lobbies.append(Lobby(sheet=sheet, entries=entries, stage=_stage_of(sheet)))

    info = dict(lobbies=len(lobbies), players=len({e.name for l in lobbies for e in l.entries}),
                teams=len({e.team for l in lobbies for e in l.entries}),
                records=sum(len(l.entries) for l in lobbies),
                unmatched_teams=unmatched, kp_derived=kp_derived)
    return (lobbies, info, flat) if with_units else (lobbies, info)
