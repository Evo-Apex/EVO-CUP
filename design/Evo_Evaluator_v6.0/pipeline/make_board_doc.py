# -*- coding: utf-8 -*-
"""生成《Evo Evaluator v2 · 拉斯维加斯线下赛 Elo 榜单》"""
import json
import sys

import numpy as np
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import COLUMNS, Params

DIR = r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2"
B = json.load(open(rf"{DIR}\board_lan.json", encoding="utf-8"))
S, ROWS, TEAMS = B["summary"], B["rows"], B["teams"]
P = Params()

# 队伍 Elo 名次 → 个人相对队伍的偏离
team_rank = {t["team"]: i + 1 for i, t in enumerate(TEAMS)}
n_t = len(TEAMS)
for r in ROWS:
    tr = team_rank[r["team"]]
    pct_p = 1 - (r["rank"] - 1) / (len(ROWS) - 1)
    pct_t = 1 - (tr - 1) / (n_t - 1)
    r["team_rank"] = tr
    r["gap"] = pct_p - pct_t

doc = Document()
sec = doc.sections[0]
sec.left_margin = sec.right_margin = Cm(1.9)
sec.top_margin = sec.bottom_margin = Cm(2.0)
st = doc.styles["Normal"]; st.font.name = "Calibri"; st.font.size = Pt(10)
st.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")


def ea(r, f="宋体"):
    r.font.name = "Calibri"; r._element.rPr.rFonts.set(qn("w:eastAsia"), f)


def h1(t):
    p = doc.add_heading(level=1); r = p.add_run(t)
    r.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79); ea(r, "黑体")


def h2(t):
    p = doc.add_heading(level=2); r = p.add_run(t)
    r.font.color.rgb = RGBColor(0x2E, 0x74, 0xB5); ea(r, "黑体")


def para(t, bold=False, size=10.5):
    p = doc.add_paragraph(); r = p.add_run(t); r.bold = bold; r.font.size = Pt(size); ea(r)
    p.paragraph_format.space_after = Pt(4)


def bullet(t, size=10.5):
    p = doc.add_paragraph(style="List Bullet"); r = p.add_run(t); r.font.size = Pt(size); ea(r)


def table(headers, rows, fs=8.5):
    t = doc.add_table(rows=1, cols=len(headers)); t.style = "Light Grid Accent 1"
    for i, hd in enumerate(headers):
        c = t.rows[0].cells[i]; c.text = ""
        r = c.paragraphs[0].add_run(str(hd)); r.bold = True; r.font.size = Pt(fs); ea(r, "黑体")
    for row in rows:
        cs = t.add_row().cells
        for i, v in enumerate(row):
            cs[i].text = ""
            r = cs[i].paragraphs[0].add_run(str(v)); r.font.size = Pt(fs); ea(r)
    return t


p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("Evo Evaluator v2"); r.bold = True; r.font.size = Pt(22); ea(r, "黑体")
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("拉斯维加斯线下赛 · 全系列赛 Elo 榜单"); r.font.size = Pt(13); ea(r, "黑体")
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("Y6S2 · 40 队 / 121 人 / 601 条出场记录 / 10 个大厅　·　2026-12-11")
r.font.size = Pt(9); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

# ---------------------------------------------------------------- 0
h1("0  榜单说明")
para("本榜由 v2 模型对整届线下赛（Day1 三厅、Day2 三厅、Day3 三轮、决赛）逐厅结算得到，"
     "每厅零和，全场累计。所有选手从 2400 起评。", bold=True)
table(["项目", "数值"],
      [["模型", f"v2.1：名次 {1-P.lam:.2f} / 表现 {P.lam:.2f}（λ={P.lam}），三核占战斗侧 64%"
       f"，表现分含 {P.p_relative:.0%} 队内对比"],
       ["初始分", f"{P.init_rating:.0f}"],
       ["分数区间", f"{S['rating_min']:.1f} ~ {S['rating_max']:.1f}（中位 {np.percentile([r['rating'] for r in ROWS], 50):.1f}，sd {S['rating_sd']:.1f}）"],
       ["分数分档", f"90% 分位 {np.percentile([r['rating'] for r in ROWS], 90):.0f}　75% {np.percentile([r['rating'] for r in ROWS], 75):.0f}　25% {np.percentile([r['rating'] for r in ROWS], 25):.0f}　10% {np.percentile([r['rating'] for r in ROWS], 10):.0f}"],
       ["单场幅度", f"平均 |ΔR| {S['dR_abs']:.1f} 分；同队三人同厅最大差 平均 {S['gap_mean']:.1f} 分"],
       ["零和校验", f"每个大厅 ΣΔR = 0，最大残差 {S['zero_max']:.1e}"],
       ["实际份额", f"名次 {S['share_place']:.0%} / 表现 {S['share_perf']:.0%}"],
       ["上榜资格", f"{S['qualified']} / {S['players']} 人达到 {P.min_games_board} 局门槛"]], fs=9)
para("分数含义：2400 是全体的起点。2500 以上属于本届前列，2300 以下属于本届后段。"
     "因为全场零和，总分恒定为 121×2400。")

# ---------------------------------------------------------------- 1
h1("1  完整榜单")
rows = []
for r in ROWS:
    rows.append([r["rank"], r["name"], r["team"], f"{r['rating']:.1f}",
                 f"{r['delta_total']:+.0f}", r["lobbies"], f"{r['place_mean']:.1f}",
                 f"{r['p_mean']:.3f}", "是" if r["qualified"] else "否"])
table(["#", "选手", "队伍", "Elo", "累计变化", "场次", "队均名次", "表现分", "资格"], rows, fs=7.5)
para(f"说明：「场次」是参加的大厅数，每厅 6 局（决赛 9 局）。「队均名次」是他所在队在各厅的平均名次。"
     f"「表现分」是八列分位的加权平均（0~1）。资格列「否」的是出场不足 {P.min_games_board} 局的两人，"
     "分数照算，但不建议进正式榜。", size=9)

# ---------------------------------------------------------------- 2
h1("2  前 20 明细")
rows = []
for r in ROWS[:20]:
    c = r["cols"]
    rows.append([r["rank"], r["name"], r["team"], f"{r['rating']:.0f}",
                 f"{c['kills']:.2f}", f"{c['kp']:.2f}", f"{c['dmg_diff']:.2f}",
                 f"{c['dmg']:.2f}", f"{c['assists']:.2f}", f"{c['knocks']:.2f}",
                 f"{c['survival']:.2f}", f"{c['revives']:.2f}"])
table(["#", "选手", "队伍", "Elo", "击杀", "参战率", "净伤害", "伤害",
       "助攻", "击倒", "存活", "救援"], rows, fs=7.5)
para("表内数值是他在各厅分位的平均值（0~1，0.5 为厅内中位）。前 20 的整体画像：击杀 0.69、伤害 0.69、"
     "参战率 0.63、净伤害 0.63、存活 0.63，五项都明显高于中位；但**个体差异比想象的大**——"
     "这 20 人里有 5 人参战率低于 0.5、4 人净伤害低于 0.5。也就是说榜首不是「每项都高」，"
     "而是「强项足够突出 + 队伍名次没有拖后腿」。", bold=True)

# ---------------------------------------------------------------- 3
h1("3  队伍榜")
rows = []
for i, t in enumerate(TEAMS, 1):
    rows.append([i, t["team"], f"{t['rating']:.1f}", f"{t['best']:.1f}",
                 f"{t['place_mean']:.2f}", t["n"]])
table(["#", "队伍", "队均 Elo", "队内最高", "队均名次", "人数"], rows, fs=7.5)

# ---------------------------------------------------------------- 4
h1("4  个人与队伍的偏离")
para("把每个人的 Elo 百分位与他所在队伍的 Elo 百分位相减：正数说明「个人强于队伍」，负数说明「队伍强于个人」。")
top_gap = sorted(ROWS, key=lambda r: -r["gap"])[:8]
low_gap = sorted(ROWS, key=lambda r: r["gap"])[:8]
rows = []
for r in top_gap:
    rows.append([r["name"], r["team"], r["rank"], f"{r['rating']:.0f}",
                 r["team_rank"], f"{r['gap']:+.0%}"])
table(["个人强于队伍（前 8）", "队伍", "个人名次", "Elo", "队伍名次", "偏离"], rows, fs=8)
rows = []
for r in low_gap:
    rows.append([r["name"], r["team"], r["rank"], f"{r['rating']:.0f}",
                 r["team_rank"], f"{r['gap']:+.0%}"])
table(["队伍强于个人（前 8）", "队伍", "个人名次", "Elo", "队伍名次", "偏离"], rows, fs=8)
para("这一栏最容易被误读：偏离大不等于「被拖累」，也不等于「被带飞」，它只说明个人的八列数据与队伍名次不同步。"
     "偏离为正的人通常是自己数据好但队伍成绩一般（或者反过来，队伍成绩拖了他的数据）；"
     "偏离为负的人通常处在强队里、个人输出占比不突出。")

# ---------------------------------------------------------------- 5
h1("5  怎么读这份榜")
bullet("**分数是相对的**：零和意味着有人涨必有人跌。2500 分不是「绝对实力值」，而是「相对这 120 人的位置」。")
bullet("**场次影响分数波动**：打 4 厅的人，波动范围天然小；打 6 厅的人波动更大。榜单已标注场次，比较时请注意。")
bullet("**队均名次是重要参照**：如果一个人 Elo 高但队均名次差，说明他的个人数据（三核）在支撑分数；"
       "如果一个人 Elo 低但队均名次好，说明他的队友或队伍结果在支撑。")
bullet("**不要用它替代官方积分**：官方 Championship Points 是累加的战功簿，决定晋级与种子；"
       "这个榜回答的是「谁更强」，两者用途不同。")

# ---------------------------------------------------------------- 6
h1("6  局限")
bullet(f"样本只有 10 个大厅，奇偶分半信度 0.29、bootstrap 前十留存 0.52——意味着换一批大厅，前十会换掉一半。"
       "这是信息量问题，不是模型问题。")
bullet("线下赛 40 队分四组，各组对手不同，队均名次的横向可比性弱于单厅循环赛制。")
bullet("决赛厅权重 1.5，对头部影响较大；如需更保守的长期实力榜，可把决赛权重降到 1.35 重跑。")
bullet("本体含参赛者 ID，如需对外发布，请先确认授权或做匿名处理。")

p = doc.add_paragraph(); r = p.add_run(
    "复现：python dump_board.py（v2 目录）→ board_lan.json；榜单由 make_board_doc.py 生成。")
r.font.size = Pt(8.5); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

out = r"C:\Users\ROG\lobsterai\project\Elo积分模型\Evo Evaluator v2.1 线下赛Elo榜单_2026-12-11.docx"
doc.save(out)
print("saved:", out, "段落", len(doc.paragraphs), "表格", len(doc.tables))
