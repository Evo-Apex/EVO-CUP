# -*- coding: utf-8 -*-
"""导出赛区榜单 xlsx：python make_region_xlsx.py 亚太南 apacs"""
import json
import sys

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

DIR = r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2"
REGION, TAG = sys.argv[1], sys.argv[2]

B = json.load(open(rf"{DIR}\board_{TAG}.json", encoding="utf-8"))
S, ROWS, TEAMS = B["summary"], B["rows"], B["teams"]
REG = [r for r in ROWS if r["rating_reg"] is not None]

HEAD_FILL = PatternFill("solid", fgColor="1F4E79")
HEAD_FONT = Font(color="FFFFFF", bold=True, size=10, name="微软雅黑")
THIN = Side(style="thin", color="D9D9D9")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
TOP3 = PatternFill("solid", fgColor="FFF2CC")
LOW = PatternFill("solid", fgColor="F2F2F2")


def style_head(ws, n, widths):
    for j in range(1, n + 1):
        c = ws.cell(row=1, column=j)
        c.fill, c.font = HEAD_FILL, HEAD_FONT
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for j, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(j)].width = w
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(n)}{ws.max_row}"


wb = Workbook()
ws = wb.active; ws.title = "常规赛榜单"
head = ["名次", "选手", "队伍", "Elo", "累计变化", "厅数", "局数", "队均名次", "最好名次",
        "名次分", "表现分", "击杀", "参战率", "净伤害", "伤害", "助攻", "击倒", "存活", "救援",
        "资格", "含决赛Elo", "含决赛名次"]
ws.append(head)
for r in sorted(REG, key=lambda x: x["rank"]):
    c = r["cols"]
    ws.append([r["rank"], r["name"], r["team"], round(r["rating_reg"], 1), round(r["delta_total"], 1),
               r["lobbies"], r["games"], round(r["place_mean"], 2), round(r["best_place"], 0),
               round(r["s_mean"], 3), round(r["p_mean"], 3), round(c["kills"], 3), round(c["kp"], 3),
               round(c["dmg_diff"], 3), round(c["dmg"], 3), round(c["assists"], 3),
               round(c["knocks"], 3), round(c["survival"], 3), round(c["revives"], 3),
               "是" if r["qualified"] else "否", round(r["rating_full"], 1), r["rank_full"]])
for i in range(2, ws.max_row + 1):
    for j in range(1, len(head) + 1):
        cell = ws.cell(row=i, column=j)
        cell.border = BORDER
        cell.alignment = Alignment(horizontal="left" if j in (2, 3) else "center")
    if i <= 4:
        for j in range(1, len(head) + 1):
            ws.cell(row=i, column=j).fill = TOP3
    if ws.cell(row=i, column=20).value == "否":
        for j in range(1, len(head) + 1):
            ws.cell(row=i, column=j).fill = LOW
style_head(ws, len(head), [6, 18, 18, 8, 10, 6, 6, 9, 9, 8, 8, 7, 8, 8, 7, 7, 7, 7, 7, 6, 10, 10])

ws2 = wb.create_sheet("队伍榜")
h2 = ["名次", "队伍", "队均 Elo", "队内最高", "队内最低", "队均名次", "人数"]
ws2.append(h2)
by_team = {}
for r in REG:
    by_team.setdefault(r["main_team"], []).append(r)
for i, t in enumerate(TEAMS, 1):
    mem = by_team.get(t["team"], [])
    ws2.append([i, t["team"], round(t["rating"], 1), round(t["best"], 1),
                round(min(m["rating_reg"] for m in mem), 1) if mem else None,
                round(t["place_mean"], 2), t["n"]])
style_head(ws2, len(h2), [6, 22, 11, 11, 11, 10, 6])

ws3 = wb.create_sheet("个人与队伍偏离")
h3 = ["选手", "队伍", "个人名次", "Elo", "队伍名次", "偏离（个人-队伍）"]
ws3.append(h3)
tr = {t["team"]: i + 1 for i, t in enumerate(TEAMS)}
recs = []
for r in REG:
    base = 1 - (r["rank"] - 1) / max(len(REG) - 1, 1)
    tb = 1 - (tr.get(r["main_team"], len(TEAMS)) - 1) / max(len(TEAMS) - 1, 1)
    recs.append((r, base - tb))
for r, g in sorted(recs, key=lambda z: -z[1]):
    ws3.append([r["name"], r["team"], r["rank"], round(r["rating_reg"], 1),
                tr.get(r["main_team"]), round(g, 3)])
style_head(ws3, len(h3), [20, 20, 10, 8, 10, 16])

ws4 = wb.create_sheet("说明")
info = [
    ["赛区", f"{REGION} · 常规赛（{S['lobbies_reg']} 个比赛日，权重 1.00）"],
    ["模型", "Evo Evaluator v2.1（名次 0.58 / 表现 0.42，λ=0.42；表现分含 40% 队内对比）"],
    ["八列权重", "击杀 .24 / 参战率 .18 / 净伤害 .22 / 伤害 .12 / 助攻 .08 / 击倒 .06 / 存活 .08 / 救援 .02"],
    ["样本", f"{S['reg_players']} 人 / {S['records']} 条 / {S['lobbies_reg']} 厅"],
    ["分数", f"{S['rating_min']:.1f} ~ {S['rating_max']:.1f}，sd {S['rating_sd']:.1f}，中位 {S['rating_median']:.1f}"],
    ["零和", f"每厅 ΣΔR=0，最大残差 {S['zero_max']:.1e}"],
    ["实际份额", f"名次 {S['share_place']:.0%} / 表现 {S['share_perf']:.0%}"],
    ["上榜资格", f"≥24 局；{S['qualified']} 人达标，{len(REG)-S['qualified']} 人不足（灰底）"],
    ["身份归并", f"{S['merge']['before']} 个原始名 → {S['merge']['after']} 人（{S['merge']['groups']} 组）"],
    ["队伍归并", "；".join(S.get("team_merge_log") or []) or "无改标"],
    ["最后一列", "「含决赛Elo / 含决赛名次」= 把决赛日（权重 1.5）也计入的结果，仅作对照"],
    ["", ""],
    ["列值含义", "击杀/参战率/净伤害/伤害/助攻/击倒/存活/救援 = 各厅分位平均值（0~1，0.5 为厅内中位）"],
    ["", "队均名次 = 所在队在各厅的平均名次（20 队制，10.5 为中间）"],
    ["", "名次分 = (队数−平均名次)/(队数−1)；表现分 = 八列加权"],
    ["", "偏离 = 个人 Elo 百分位 − 队伍 Elo 百分位；正数表示个人强于队伍"],
]
for row in info:
    ws4.append(row)
ws4.column_dimensions["A"].width = 16
ws4.column_dimensions["B"].width = 84
for i in range(1, len(info) + 1):
    ws4.cell(row=i, column=1).font = Font(bold=True, size=10, name="微软雅黑")
    ws4.cell(row=i, column=2).alignment = Alignment(wrap_text=True, vertical="top")

out = rf"C:\Users\ROG\lobsterai\project\Elo积分模型\Evo Evaluator v2.1 {REGION}常规赛Elo榜单_2026-12-11.xlsx"
wb.save(out)
print("saved:", out, wb.sheetnames, [w.max_row for w in wb.worksheets])
