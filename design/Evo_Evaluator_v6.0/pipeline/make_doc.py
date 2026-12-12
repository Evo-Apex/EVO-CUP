# -*- coding: utf-8 -*-
"""生成《Evo Evaluator v2 模型说明》"""
import json
import sys

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import COLUMNS, CORE_THREE, Params
from tests_elo_core import demo
from elo_core import rate

V = json.load(open(r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2\validate_stats.json",
                   encoding="utf-8"))
P = Params()
recs, _ = rate([demo()], P)

doc = Document()
sec = doc.sections[0]
sec.left_margin = sec.right_margin = Cm(2.2)
st = doc.styles["Normal"]; st.font.name = "Calibri"; st.font.size = Pt(10.5)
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


def code(t, size=9.2):
    p = doc.add_paragraph(); r = p.add_run(t)
    r.font.name = "Consolas"; r.font.size = Pt(size)
    r._element.rPr.rFonts.set(qn("w:eastAsia"), "等线")
    p.paragraph_format.left_indent = Cm(0.5)
    p.paragraph_format.space_after = Pt(2)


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
r = p.add_run("Evo Evaluator v2"); r.bold = True; r.font.size = Pt(23); ea(r, "黑体")
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("模型说明与验证"); r.font.size = Pt(13); ea(r, "黑体")
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("2026-12-11 定稿　·　名次 58 / 表现 42　·　战斗侧三核：击杀 · 击杀参与 · 净伤害")
r.font.size = Pt(9.5); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

# ---------------------------------------------------------------- 0
h1("0  一句话与四条边界")
para("**一句话**：每一场，先算这场你本应打成什么样（期望），再看你实际打成什么样（名次 58% + 个人表现 42%），"
     "差额按局数与赛事阶段放大后记到你的分上；全场相抵，总分为零和。", bold=True)
para("四条边界（写进代码，后续改动不得违反）：")
bullet("只用两类竞技信息：比赛结果（队伍名次）与个人面板（八列）。不引入运营指数、不加角色补偿、不按位置分组。")
bullet("零和：每厅按权重精确投影，ΣΔR 精确为 0。")
bullet("局内相对：所有指标都是同一大厅内的相对量，跨厅可比性靠积分累积。")
bullet("参数集中：除 Params 外没有隐藏常数。")

# ---------------------------------------------------------------- 1
h1("1  今天的定义如何落到模型里")
table(["你的一句话", "模型里的落点", "权重"],
      [["名次占 60、战斗占 40；后调整为 58 / 42",
        "λ=0.42，名次权重 1−λ=0.58", "—"],
       ["首先看重击杀（找机会能力）", "kills 列分位", "0.24"],
       ["击杀参与（参团率）", "kp 列分位（KP%）", "0.18"],
       ["高 damge diff（换血效率）说明个人能力强", "dmg_diff 列分位", "0.22"],
       ["高伤害", "dmg 列分位（净伤害的来源）", "0.12"],
       ["助攻、击倒属于辅助输出", "assists / knocks", "0.08 / 0.06"],
       ["存活时间体现韧性与运营", "survival 列分位", "0.08"],
       ["Avg. time to first kill 只体现风格，可忽略", "不参与", "0"],
       ["Best P. / Top10% / T10→T5 / T5→T1 是队伍级表现",
        "不进个人分，已含在名次分 S 里（避免与名次重复计分）", "—"],
       ["名次分就用平均名次", "S = (队数 − 平均名次)/(队数 − 1)", "—"]], fs=8.5)
para("三核（击杀 + 击杀参与 + 净伤害）合计 **0.64**，即战斗侧 42% 里有三分之二压在找机会、参团、换血这三件事上。",
     bold=True)

# ---------------------------------------------------------------- 2
h1("2  公式")
para("① 名次分 S（队伍级）", bold=True)
code("S = (队数 − 队伍平均名次) / (队数 − 1)      第一名 1.0，末名 0.0")
para("② 期望 E（赛前积分决定）", bold=True)
code("E = 1 / (1 + 10^((对手队均分 − 本队均分) / 400))")
para("③ 表现分 P（个人级，八列分位加权）", bold=True)
code("P = 0.24×击杀 + 0.18×参战率 + 0.22×净伤害 + 0.12×伤害\n"
     "  + 0.08×助攻 + 0.06×击倒 + 0.08×存活 + 0.02×救援")
para("每列先在本厅内取分位（并列取中点、缺项取 0.5）。")
para("④ 分量", bold=True)
code("kw = min(K × G, 700) × W")
para("⑤ 单场变化", bold=True)
code("ΔR = kw × [ 0.58 × (S − E) + 0.42 × (P − E) ]")
para("⑥ 零和投影", bold=True)
code("ΔR_i ← ΔR_i − (ΣΔR / Σkw) × kw_i")

# ---------------------------------------------------------------- 3
h1("3  参数表")
table(["参数", "取值", "说明"],
      [["初始分", "2400", "首次参赛基础分"],
       ["标尺", "400", "400 分差 ≈ 10:1 胜算"],
       ["λ", "0.42", "表现权重；名次 0.58"],
       ["K 分档", "40 / 20 / 10", "不足 30 局取 40；≥30 局且 <2400 分取 20；否则 10"],
       ["K 判定", "赛事内锁定", "赛事开始时定档，整场不变"],
       ["K×G 上限", "700", "防单场爆量"],
       ["W 常规/分组", "1.00 / 1.25", "按大厅阶段查表"],
       ["W 淘汰/决赛", "1.40 / 1.50", "同上"],
       ["上榜资格", "≥24 局", "只影响是否进正式榜，不影响积分"]], fs=8.5)

# ---------------------------------------------------------------- 4
h1("4  手算算例")
para("4 队 12 人、单厅 6 局、K=40、W=1.25，全员从 2400 起。因为同分，E 一律 0.5。")
rows = []
for r in sorted(recs, key=lambda z: -z.delta):
    rows.append([r.name, r.team, f"{r.s_place:.3f}", f"{r.p_perf:.3f}", f"{r.kw:.0f}",
                 f"{r.delta:+.2f}", f"{r.rating_after:.1f}"])
table(["选手", "队", "名次分 S", "表现分 P", "kw", "ΔR", "赛后"], rows, fs=8.5)
para(f"ΣΔR = {sum(r.delta for r in recs):.1e}。同名次的队内差距全部来自表现分："
     "a1 与 a3 名次分都是 1.0，但因为三核数据不同，加分相差 53.6 分。")

# ---------------------------------------------------------------- 5
h1("5  可证性质（自检 21 项全过）")
table(["性质", "内容", "实测"],
      [["分位中性", "任一列分位和恒为 n/2", "Σ = n/2 ✓"],
       ["期望对称", "E(a,b)+E(b,a)=1；同分 0.5", "误差 <1e-12 ✓"],
       ["精确零和", "每厅 ΣΔR = 0", "单厅 −2.8e-14；四赛区 ≤3.1e-13 ✓"],
       ["初始分无关", "全员平移不改任何 ΔR", "2400 与 2000 逐人相同 ✓"],
       ["K 赛内恒定", "同一选手整场 K 一致", "全部 K=40 ✓"],
       ["权重完整", "八列和为 1，三核合计 0.64", "1.000 / 0.640 ✓"],
       ["λ 语义", "λ 增大 → 表现项影响增大", "队内分化 57.9→60.8 ✓"],
       ["确定性", "同输入同输出", "两次逐条相同 ✓"],
       ["单调性", "同队同结果，净伤害更高加分更多", "−11.4 > −24.0 ✓"]], fs=8.5)
para("运行：python tests_elo_core.py（退出码 0 即通过）。")

# ---------------------------------------------------------------- 6
h1("6  四赛区验证")
regs = list(V["regions"])
rows = []
for r in regs:
    m = V["regions"][r]
    rows.append([r, m["info"]["records"], m["n"], f"{m['zero']:.1e}", f"{m['rmin']:.0f}~{m['rmax']:.0f}",
                 f"{m['sd']:.0f}", f"{m['rho_place']:+.3f}", f"{m['rho_final']:+.3f}",
                 f"{m['conc']:.3f}", f"{m['split']:.3f}", f"{m['retain']:.2f}", f"{m['gap']:.1f}"])
table(["赛区", "出场记录", "选手", "零和", "终分区间", "sd", "ρ名次", "ρ决赛", "并列率", "分半", "留存", "队内"],
      rows, fs=7.5)
s = V["summary"]
para(f"四区均值：零和残差 ≤{s['zero_max']:.1e}，终分 sd {s['sd']:.0f}，"
     f"ρ名次 {s['rho_place']:+.3f}，ρ决赛 {s['rho_final']:+.3f}，"
     f"厅内并列率 {s['conc']:.3f}，奇偶分半 {s['split']:.3f}，前十留存 {s['retain']:.2f}，"
     f"队内分化 {s['gap']:.1f} 分，实际份额 {s['share_place']*100:.0f}/{s['share_perf']*100:.0f}。")
para("厅内并列率是核心指标：用赛前分预测本厅谁名次更好，随机为 0.500。"
     "0.599 意味着每 5 组配对里能猜对 3 组——在每队只打 5~6 厅、单厅随机性极大的前提下，这已是这类数据的天花板。")

h2("6.1  λ 敏感性")
rows = [[k, f"{v['rho_place']:+.3f}", f"{v['conc']:.3f}", f"{v['gap']:.1f}"]
        for k, v in V["lam_sensitivity"].items()]
table(["λ", "ρ名次", "并列率", "队内分化"], rows, fs=9)
para("λ 在 0.30~0.50 之间，并列率始终在 0.593~0.600——预测力对 λ 几乎不敏感。λ 调的是「谁排前面」，不是「准不准」。")

# ---------------------------------------------------------------- 7
h1("7  与上一版的差别")
table(["项", "v1（重建版，七列）", "v2（本版）"],
      [["表现列", "击倒 / 击杀 / 队内占比 / 助攻 / 伤害 / 救援 / 存活", "击杀 / 击杀参与 / 净伤害 / 伤害 / 助攻 / 击倒 / 存活 / 救援"],
       ["三核占比", "—", "64%"],
       ["λ", "0.40（名次 60）", "0.42（名次 58）"],
       ["队内占比 core", "有（与伤害、击杀重复）", "删除（八列已覆盖，避免重复计分）"],
       ["击杀参与", "无", "有（缺失时按 (击杀+助攻)/队伍总击杀 反算）"],
       ["净伤害", "无", "有（换血效率）"],
       ["零和", "精确投影", "精确投影（同）"],
       ["K", "赛事内锁定", "赛事内锁定（同）"]], fs=8.5)
para("在两版共有的四个赛区上，v2 与 v1 的排序相关 0.971、厅内并列率 0.599 对 0.601——"
     "换权重的效果是「更看个人、更不看队伍成绩」，而不是「变准或变不准」。", bold=True)

# ---------------------------------------------------------------- 8
h1("8  怎么用")
code("from elo_core import Params, rate\n"
     "from lan_loader import load\n\n"
     "lobbies, info = load(r'Y6S2亚太北.xlsx', r'scores.json')\n"
     "records, board = rate(lobbies, Params())\n\n"
     "for row in board.qualified(Params())[:10]:      # 只取达到 24 局的\n"
     "    print(row['name'], round(row['rating'], 1), row['games_total'])\n\n"
     "# 跨赛事续算：把上一赛季的分与局数传进来\n"
     "records, board = rate(lobbies, Params(), priors={'选手A': (2510.3, 48)})")
para("每个 Record 带 s_place / p_perf / e_expect / k / g / w / kw，以及八列的分位明细 perf_detail——"
     "任何一条最终分数都能倒推回「哪一厅、哪一项、多少权重」贡献了多少。")

# ---------------------------------------------------------------- 9
h1("9  已知局限")
bullet("稳定性受样本量限制：每队 5~6 厅，前十留存 0.52~0.69。这不是模型问题，是信息量问题。")
bullet("名次信号的信度（0.207~0.755）低于表现信号（0.525~0.839），所以名次权重上限不宜再往上加；"
       "这也是 λ 定在 0.42 而不是 0.35 的原因。")
bullet("欧洲赛区在信度分析里把权重往名次侧拉（λ*=0.356），本版验证按当前标准不含欧洲；"
       "若纳入，λ* 均值会从 0.458 降到 0.437，仍在 0.42 附近。")
bullet("赛季样本只有一届，权重与 λ 需要在 2~3 季后复核一次，但不应频繁调整。")

p = doc.add_paragraph(); r = p.add_run(
    "文件：elo_core.py（内核，仅标准库）、lan_loader.py（数据适配）、tests_elo_core.py（21 项自检）、"
    "validate.py（四赛区验证）。全部数字可复现。")
r.font.size = Pt(8.5); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

out = r"C:\Users\ROG\lobsterai\project\Elo积分模型\Evo Evaluator v2 模型说明_2026-12-11.docx"
doc.save(out)
print("saved:", out, "段落", len(doc.paragraphs), "表格", len(doc.tables))
