# -*- coding: utf-8 -*-
"""导出 xlsx 版榜单（可排序筛选）。"""
import json

import numpy as np
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

DIR = r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2"
B = json.load(open(rf"{DIR}\board_lan.json", encoding="utf-8"))
ROWS, TEAMS, S = B["rows"], B["teams"], B["summary"]

team_rank = {t["team"]: i + 1 for i, t in enumerate(TEAMS)}
for r in ROWS:
    r["team_rank"] = team_rank[r["team"]]
    r["gap"] = (1 - (r["rank"] - 1) / (len(ROWS) - 1)) - (1 - (r["team_rank"] - 1) / (len(TEAMS) - 1))

HEAD_FILL = PatternFill("solid", fgColor="1F4E79")
HEAD_FONT = Font(color="FFFFFF", bold=True, size=10, name="微软雅黑")
THIN = Side(style="thin", color="D9D9D9")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
TOP3 = PatternFill("solid", fgColor="FFF2CC")
LOW = PatternFill("solid", fgColor="F2F2F2")

wb = Workbook()

# ---- Sheet1 完整榜单
ws = wb.active
ws.title = "完整榜单"
head = ["名次", "选手", "队伍", "Elo", "累计变化", "场次", "队均名次", "最好名次",
        "名次分", "表现分", "击杀", "参战率", "净伤害", "伤害", "助攻", "击倒", "存活", "救援", "资格"]
ws.append(head)
for r in ROWS:
    c = r["cols"]
    ws.append([r["rank"], r["name"], r["team"], round(r["rating"], 1), round(r["delta_total"], 1),
               r["lobbies"], round(r["place_mean"], 2), round(r["best_place"], 0),
               round(r["s_mean"], 3), round(r["p_mean"], 3),
               round(c["kills"], 3), round(c["kp"], 3), round(c["dmg_diff"], 3),
               round(c["dmg"], 3), round(c["assists"], 3), round(c["knocks"], 3),
               round(c["survival"], 3), round(c["revives"], 3),
               "是" if r["qualified"] else "否"])
for j in range(1, len(head) + 1):
    cell = ws.cell(row=1, column=j)
    cell.fill, cell.font = HEAD_FILL, HEAD_FONT
    cell.alignment = Alignment(horizontal="center", vertical="center")
for i in range(2, len(ROWS) + 2):
    for j in range(1, len(head) + 1):
        c = ws.cell(row=i, column=j)
        c.border = BORDER
        c.alignment = Alignment(horizontal="center" if j != 2 and j != 3 else "left")
    if i <= 4:
        for j in range(1, len(head) + 1):
            ws.cell(row=i, column=j).fill = TOP3
    if ws.cell(row=i, column=len(head)).value == "否":
        for j in range(1, len(head) + 1):
            ws.cell(row=i, column=j).fill = LOW
widths = [6, 18, 18, 8, 10, 6, 9, 9, 8, 8, 7, 8, 8, 7, 7, 7, 7, 7, 6]
for j, w in enumerate(widths, 1):
    ws.column_dimensions[get_column_letter(j)].width = w
ws.freeze_panes = "A2"
ws.auto_filter.ref = f"A1:{get_column_letter(len(head))}{len(ROWS)+1}"

# ---- Sheet2 队伍榜
ws2 = wb.create_sheet("队伍榜")
h2 = ["名次", "队伍", "队均 Elo", "队内最高", "队内最低", "队均名次", "人数"]
ws2.append(h2)
by_team = {}
for r in ROWS:
    by_team.setdefault(r["team"], []).append(r)
for i, t in enumerate(TEAMS, 1):
    mem = by_team[t["team"]]
    ws2.append([i, t["team"], round(t["rating"], 1), round(max(m["rating"] for m in mem), 1),
                round(min(m["rating"] for m in mem), 1), round(t["place_mean"], 2), len(mem)])
for j in range(1, len(h2) + 1):
    cell = ws2.cell(row=1, column=j); cell.fill, cell.font = HEAD_FILL, HEAD_FONT
for i in range(2, len(TEAMS) + 2):
    for j in range(1, len(h2) + 1):
        ws2.cell(row=i, column=j).border = BORDER
for j, w in enumerate([6, 20, 11, 11, 11, 10, 6], 1):
    ws2.column_dimensions[get_column_letter(j)].width = w
ws2.freeze_panes = "A2"

# ---- Sheet3 偏离
ws3 = wb.create_sheet("个人与队伍偏离")
h3 = ["选手", "队伍", "个人名次", "Elo", "队伍名次", "偏离（个人-队伍）"]
ws3.append(h3)
for r in sorted(ROWS, key=lambda z: -z["gap"]):
    ws3.append([r["name"], r["team"], r["rank"], round(r["rating"], 1), r["team_rank"], round(r["gap"], 3)])
for j in range(1, len(h3) + 1):
    cell = ws3.cell(row=1, column=j); cell.fill, cell.font = HEAD_FILL, HEAD_FONT
for i in range(2, len(ROWS) + 2):
    for j in range(1, len(h3) + 1):
        ws3.cell(row=i, column=j).border = BORDER
for j, w in enumerate([18, 18, 10, 8, 10, 16], 1):
    ws3.column_dimensions[get_column_letter(j)].width = w
ws3.freeze_panes = "A2"

# ---- Sheet4 说明
ws4 = wb.create_sheet("说明")
info = [
    ["模型", "Evo Evaluator v2.1（名次 0.58 / 表现 0.42，λ=0.42；表现分含 40% 队内对比）"],
    ["战斗侧三核", "击杀 0.24 / 击杀参与 0.18 / 净伤害 0.22（合计 0.64）"],
    ["其余列", "伤害 0.12 / 助攻 0.08 / 击倒 0.06 / 存活 0.08 / 救援 0.02"],
    ["样本", f"{S['players']} 人 / {S['records']} 条出场记录 / {S['lobbies']} 个大厅"],
    ["初始分", "2400"],
    ["分数区间", f"{S['rating_min']:.1f} ~ {S['rating_max']:.1f}，sd {S['rating_sd']:.1f}"],
    ["零和", f"每厅 ΣΔR = 0，最大残差 {S['zero_max']:.1e}"],
    ["实际份额", f"名次 {S['share_place']:.0%} / 表现 {S['share_perf']:.0%}"],
    ["上榜资格", f"≥24 局；本届 {S['qualified']}/{S['players']} 人达标"],
    ["", ""],
    ["列值含义", "击杀/参战率/净伤害/伤害/助攻/击倒/存活/救援 = 该选手各厅分位的平均值（0~1，0.5 为厅内中位）"],
    ["", "队均名次 = 所在队伍在各厅的平均名次（越小越好）"],
    ["", "偏离 = 个人 Elo 百分位 − 队伍 Elo 百分位；正数表示个人强于队伍"],
]
for row in info:
    ws4.append(row)
ws4.column_dimensions["A"].width = 16
ws4.column_dimensions["B"].width = 78
for i in range(1, len(info) + 1):
    ws4.cell(row=i, column=1).font = Font(bold=True, size=10, name="微软雅黑")
    ws4.cell(row=i, column=2).alignment = Alignment(wrap_text=True, vertical="top")

out = r"C:\Users\ROG\lobsterai\project\Elo积分模型\Evo Evaluator v2.1 线下赛Elo榜单_2026-12-11.xlsx"
wb.save(out)
print("saved:", out)
print("工作表:", wb.sheetnames, "行数:", [ws.max_row for ws in wb.worksheets])
