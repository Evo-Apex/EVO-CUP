"""用规则的参考实现（elo_model.py）随机出一批比赛，存下标准答案，给 evaluator_test.go 比对。

规则或参考实现改了才需要重跑：python backend/internal/scoring/testdata/make_evaluator_cases.py
要 Python 3.12 以上（sum() 从这一版起带误差补偿，Go 版照这个写的）。
"""
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[3] / "design" / "Evo_Evaluator_v6.0.1" / "code"))
import elo_model  # noqa: E402

assert sys.version_info >= (3, 12), "要 Python 3.12 以上"
random.seed(20261216)
cases = []
for n in range(24):
    teams, games = random.randint(2, 20), random.randint(1, 10)
    rows = []
    for t in range(teams):
        size = random.choice([3, 3, 3, 3, 4, 2 if n % 7 == 0 else 3, 1 if n % 13 == 0 else 3])
        place = sum(random.randint(1, 20) for _ in range(games)) / games
        for _ in range(size):
            g = games if random.random() < 0.85 else random.randint(1, games)
            stat = lambda top: random.randint(0, top) / g
            kills, assists = stat(3 * g), stat(2 * g)
            dmg_diff = None if n % 3 else stat(400 * g) - 200
            # v6.0.1：净伤害缺的行里六成再给承伤 → Go 端要自己反算；其余全缺，按中性。
            dmg_taken = stat(500 * g) if dmg_diff is None and random.random() < 0.6 else None
            rows.append(dict(
                name="", team=f"T{t}", rating=2400.0 if random.random() < 0.4 else round(random.uniform(2100, 2750), 2),
                games=random.choice([0, 0, 6, 12, 29, 30, 48]), ever_top=random.random() < 0.5, avg_place=place, lobby_games=g,
                kills=kills, assists=assists, knocks=stat(3 * g), dmg=stat(700 * g), survival=stat(1200 * g), revives=stat(g),
                dmg_diff=dmg_diff, dmg_taken=dmg_taken, kp=None if random.random() < 0.5 else round(random.random(), 4)))
    explicit = [r["dmg_diff"] is not None for r in rows]
    weight = random.choice([1.0, 1.2, 1.25, 1.4, 1.5])
    out = elo_model.rate_lobby(rows, n_teams=20, stage_weight=weight)
    # rate_lobby 把反算出的 dmg_diff 就地写回了行里；存答案时把「有承伤、没导出值」
    # 的行剥回 null，让 Go 端自己反算一遍——考的正是 v6.0.1 这一条。
    saved = []
    for r, had in zip(rows, explicit):
        s = dict(r)
        if not had and s.get("dmg_taken") is not None:
            s["dmg_diff"] = None
        saved.append(s)
    cases.append({"weight": weight, "players": saved, "delta": [r["dR"] for r in out], "performance": [r["P"] for r in out]})
(HERE / "evaluator_cases.json").write_text(json.dumps(cases, separators=(",", ":")), encoding="utf-8", newline="\n")
print(len(cases), "场，", sum(len(c["players"]) for c in cases), "人次")