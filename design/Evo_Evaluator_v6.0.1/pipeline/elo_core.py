"""elo_core.py —— Evo Evaluator v2（2026-12-11 定稿）

今天定下的标准，全部落在本文件里：
  · 名次 58 / 表现 42（λ=0.42），λ 由信度逆方差法在四个样本口径上共同支持
  · 表现分只看三核：击杀、击杀参与、净伤害，合计 64%
  · 没有运营指数、没有指挥标记、不按角色分组——所有选手同一套尺子
  · K 在赛事开始时按「生涯局数 + 当前分数」定档，整场不变
  · 每厅按权重精确投影，使 ΣΔR = 0

本文件不依赖任何第三方库，可直接当参考实现读。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

# ---------------------------------------------------------------- 列权重

#: 表现分的列与权重。三核（击杀 / 击杀参与 / 净伤害）合计 0.64。
#: 每列的口径来自 2026-12-11 的定义：
#:   击杀   找机会能力强
#:   击杀参与 参团率高
#:   净伤害   换血效率高（高伤害 + 高净伤害 = 个人能力强）
#:   伤害     净伤害的来源，单独降权保留
#:   助攻/击倒 辅助输出，与击杀部分重叠，低权
#:   存活     韧性与运营能力的代理量
#:   救援     几乎噪声，压到最低
COLUMNS: Tuple[Tuple[str, float], ...] = (
    ("kills", 0.24),
    ("kp", 0.18),
    ("dmg_diff", 0.22),
    ("dmg", 0.12),
    ("assists", 0.08),
    ("knocks", 0.06),
    ("survival", 0.08),
    ("revives", 0.02),
)

#: 三核，用于自检与文档
CORE_THREE: Tuple[str, ...] = ("kills", "kp", "dmg_diff")


@dataclass(frozen=True)
class Params:
    """全部可调参数。改模型只改这里。"""

    init_rating: float = 2400.0          # 首次参赛基础分
    scale: float = 400.0                 # Elo 标尺：400 分差 ≈ 10:1
    lam: float = 0.42                    # 表现权重；名次权重 = 1 − λ = 0.58
    # K 分档
    k_new: float = 40.0
    k_mid: float = 20.0
    k_top: float = 10.0
    k_games_threshold: int = 30          # 生涯局数门槛
    k_rating_threshold: float = 2400.0   # 分数门槛
    k_games_cap: float = 700.0           # K×G 上限
    # 阶段权重
    w_default: float = 1.00
    w_group: float = 1.25
    w_playoff: float = 1.40
    w_semi: float = 1.20
    w_final: float = 1.50
    # 榜单资格（只影响是否上榜，不影响积分）
    min_games_board: int = 24
    # K 判定口径：event_locked 赛事内恒定（推荐）/ rolling 逐厅滚动
    k_mode: str = "event_locked"
    # 队内对比（战斗机带拖拉机）：表现分每列先跟两名队友比一次，
    # 取「个人值 − 本队该项均值」的厅内分位，再与厅内绝对分位按 p_relative 混合。
    #   0.0 = 只看厅内绝对分位（v2 原口径，P 里混着队伍强弱）
    #   0.4 = 默认：保留绝对量级，同时把「被队友带飞」的部分削掉
    #   1.0 = 只看队内相对（纯占比，队友间必然负相关，不推荐）
    p_relative: float = 0.40
    #: 这些列本身就是队内相对量，再相对化会重复剥离
    p_rel_exclude: Tuple[str, ...] = ("kp",)

    def k_for(self, career_games: int, rating: float) -> float:
        if career_games < self.k_games_threshold:
            return self.k_new
        return self.k_mid if rating < self.k_rating_threshold else self.k_top

    def weight_of(self, stage: str) -> float:
        return {"group": self.w_group, "semi": self.w_semi,
                "playoff": self.w_playoff, "final": self.w_final}.get(stage, self.w_default)

    def check(self) -> None:
        s = sum(w for _k, w in COLUMNS)
        if abs(s - 1.0) > 1e-9:
            raise ValueError(f"COLUMNS 权重和为 {s}，必须为 1")
        if not 0.0 < self.lam < 1.0:
            raise ValueError("λ 必须在 (0,1) 之间")
        if not 0.0 <= self.p_relative <= 1.0:
            raise ValueError("p_relative 必须在 [0,1] 之间")
        if self.k_mode not in ("event_locked", "rolling"):
            raise ValueError("k_mode 只能是 event_locked 或 rolling")


# ---------------------------------------------------------------- 数据结构


@dataclass
class Entry:
    """一条选手-大厅输入。stats 的键与 COLUMNS 一致，缺项用 None。"""

    name: str
    team: str
    games: float
    place: float                # 队伍在该厅的平均名次
    n_teams: int
    stats: Dict[str, Optional[float]]


@dataclass
class Lobby:
    """一个大厅；阶段权重由 Params 查表，不在这里写死。"""

    sheet: str
    entries: List[Entry]
    stage: str = ""
    weight: Optional[float] = None


@dataclass
class Record:
    """一条可逐项审计的结算记录。"""

    name: str
    team: str
    sheet: str
    rating_before: float
    rating_after: float
    delta: float
    s_place: float          # 名次分
    p_perf: float           # 表现分
    e_expect: float         # 期望
    k: float
    g: float
    w: float
    kw: float
    career_games: int
    perf_detail: Dict[str, float] = field(default_factory=dict)


@dataclass
class Board:
    rows: List[dict] = field(default_factory=list)

    def by_rating(self) -> List[dict]:
        return sorted(self.rows, key=lambda r: (-r["rating"], r["name"]))

    def qualified(self, p: Params) -> List[dict]:
        return [r for r in self.by_rating() if r["games_total"] >= p.min_games_board]


# ---------------------------------------------------------------- 基础算子


def percentile(values: Sequence[Optional[float]]) -> List[float]:
    """映射成 0~1 分位；并列取中点、缺项取 0.5。返回值之和恒为 n/2。"""
    known = [v for v in values if v is not None]
    n = len(known)
    if n < 2:
        return [0.5] * len(values)
    out: List[float] = []
    for v in values:
        if v is None:
            out.append(0.5)
            continue
        below = sum(1 for u in known if u < v)
        ties = sum(1 for u in known if u == v) - 1
        out.append((below + 0.5 * ties) / (n - 1))
    return out


def placement_score(place: float, n_teams: int) -> float:
    """名次分：平均名次线性折算到 0~1，第一名 1.0、末名 0.0。"""
    if n_teams < 2:
        return 0.5
    s = (n_teams - place) / (n_teams - 1)
    return 0.0 if s < 0 else (1.0 if s > 1 else s)


def expected(own: float, opp: float, scale: float = 400.0) -> float:
    """标准 Elo 期望，只看分差。"""
    return 1.0 / (1.0 + 10.0 ** ((opp - own) / scale))


def _mean(xs: Sequence[float]) -> float:
    return sum(xs) / len(xs) if xs else 0.0


# ---------------------------------------------------------------- 主流程


def rate(
    lobbies: Iterable[Lobby],
    params: Optional[Params] = None,
    priors: Optional[Dict[str, Tuple[float, int]]] = None,
) -> Tuple[List[Record], Board]:
    """按顺序逐厅结算。priors: {name: (rating, career_games)} 用于跨赛事续算。"""
    p = params or Params()
    p.check()

    rating: Dict[str, float] = {}
    career: Dict[str, int] = {}
    games_total: Dict[str, int] = {}
    team_of: Dict[str, str] = {}
    if priors:
        for name, (r, g) in priors.items():
            rating[name], career[name] = float(r), int(g)

    def r_of(name: str) -> float:
        return rating.setdefault(name, p.init_rating)

    # K 在赛事开始时定档，整场不变：K 描述的是「现有分数有多可信」，
    # 与本届打到第几局无关。
    k_locked: Dict[str, float] = {}

    def k_of(name: str) -> float:
        if p.k_mode == "rolling":
            return p.k_for(career.get(name, 0), r_of(name))
        if name not in k_locked:
            k_locked[name] = p.k_for(career.get(name, 0), r_of(name))
        return k_locked[name]

    records: List[Record] = []

    for lb in lobbies:
        entries = list(lb.entries)
        if len(entries) < 2:
            continue
        # 净伤害缺失（导出表 Dmg. Diff 常见为 “-”）时按 dmg − dmg_taken 反算
        for e in entries:
            if e.stats.get("dmg_diff") is None:
                d, t = e.stats.get("dmg"), e.stats.get("dmg_taken")
                if d is not None and t is not None:
                    e.stats["dmg_diff"] = float(d) - float(t)
        n_teams = max(1, entries[0].n_teams)
        w_lobby = lb.weight if lb.weight is not None else p.weight_of(lb.stage)

        teams: Dict[str, List[Entry]] = {}
        for e in entries:
            teams.setdefault(e.team, []).append(e)
        team_mean = {t: sum(r_of(x.name) for x in m) / len(m) for t, m in teams.items()}
        tnames = list(teams)
        team_s = {t: placement_score(teams[t][0].place, n_teams) for t in tnames}

        e_of_team: Dict[str, float] = {}
        for t in tnames:
            others = [team_mean[u] for u in tnames if u != t]
            opp = sum(others) / len(others) if others else team_mean[t]
            e_of_team[t] = expected(team_mean[t], opp, p.scale)

        col_pct = {k: percentile([e.stats.get(k) for e in entries]) for k, _w in COLUMNS}

        # 队内对比：再把每列跟两名队友比一次，按 p_relative 与厅内绝对分位混合。
        # 这一层解决的是「厅内绝对分位里混着队伍强弱」——强队第三人数据被队友带高，
        # 却和外面对手比也高，等于把队伍成绩算了两遍。
        if p.p_relative > 0.0:
            col_mean = {t: {k: _mean([(x.stats.get(k) or 0.0) for x in m]) for k, _w in COLUMNS}
                        for t, m in teams.items()}
            for k, _w in COLUMNS:
                if k in p.p_rel_exclude:
                    continue
                rel = percentile([(e.stats.get(k) or 0.0) - col_mean[e.team][k] for e in entries])
                col_pct[k] = [(1.0 - p.p_relative) * a + p.p_relative * b
                              for a, b in zip(col_pct[k], rel)]

        raw: List[Record] = []
        kws: List[float] = []
        for i, e in enumerate(entries):
            detail = {k: col_pct[k][i] for k, _w in COLUMNS}
            perf = sum(w * detail[k] for k, w in COLUMNS)
            g = float(e.games or 0) or 1.0
            k = k_of(e.name)
            kw = min(k * g, p.k_games_cap) * w_lobby
            d = kw * ((1 - p.lam) * (team_s[e.team] - e_of_team[e.team])
                      + p.lam * (perf - e_of_team[e.team]))
            raw.append(Record(name=e.name, team=e.team, sheet=lb.sheet,
                              rating_before=rating[e.name], rating_after=0.0, delta=d,
                              s_place=team_s[e.team], p_perf=perf,
                              e_expect=e_of_team[e.team], k=k, g=g, w=w_lobby, kw=kw,
                              career_games=career.get(e.name, 0), perf_detail=detail))
            kws.append(kw)

        # 零和投影：按 kw 比例扣掉加权均值，使 ΣΔR 精确为 0
        wsum = sum(kws)
        if wsum > 0:
            shift = sum(r.delta for r in raw) / wsum
            for r in raw:
                r.delta -= shift * r.kw

        for r in raw:
            rating[r.name] = r.rating_before + r.delta
            r.rating_after = rating[r.name]
            career[r.name] = career.get(r.name, 0) + int(round(r.g))
            games_total[r.name] = games_total.get(r.name, 0) + int(round(r.g))
            team_of.setdefault(r.name, r.team)
            records.append(r)

    rows = []
    for name in rating:
        mine = [r for r in records if r.name == name]
        rows.append(dict(
            name=name, team=team_of.get(name, ""), rating=rating[name],
            delta_total=sum(r.delta for r in mine),
            games_total=games_total.get(name, 0), lobbies=len(mine),
            best_place_score=min((r.s_place for r in mine), default=0.0),
            perf_mean=sum(r.p_perf for r in mine) / len(mine) if mine else 0.0))
    return records, Board(rows)


def zero_sum_error(records: Sequence[Record]) -> Dict[str, float]:
    acc: Dict[str, float] = {}
    for r in records:
        acc[r.sheet] = acc.get(r.sheet, 0.0) + r.delta
    return acc


def component_shares(records: Sequence[Record], lam: float) -> Dict[str, float]:
    """名次项与表现项在 ΔR 方差里各占多少（协方差对半分摊）。"""
    n = len(records)
    if n < 2:
        return {}
    import statistics as st
    place = [r.kw * (1 - lam) * (r.s_place - r.e_expect) for r in records]
    perf = [r.kw * lam * (r.p_perf - r.e_expect) for r in records]
    mp, mf = st.fmean(place), st.fmean(perf)
    vp = sum((x - mp) ** 2 for x in place) / (n - 1)
    vf = sum((x - mf) ** 2 for x in perf) / (n - 1)
    cov = sum((a - mp) * (b - mf) for a, b in zip(place, perf)) / (n - 1)
    total = vp + vf + 2 * cov
    if total <= 0:
        return {}
    half = (total - vp - vf) / 2
    return dict(place=(vp + half) / total, perf=(vf + half) / total,
                cov=(total - vp - vf) / total)
