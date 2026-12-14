# -*- coding: utf-8 -*-
"""生成赛区常规赛榜单文档：python make_region_doc.py 亚太南 apacs"""
import json
import sys

import numpy as np
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from scipy.stats import spearmanr

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Params

DIR = r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2"
REGION = sys.argv[1]
TAG = sys.argv[2]

CFG = {
    "亚太南": dict(
        en="APAC South", title="亚太赛区南部 · 常规赛 Elo 榜单",
        reg_days="Day1–Day9（9 天 / 每天 20 队 6 局）", reg_dates="2026-08-21 ~ 09-06",
        fin_desc="players_Final（2026-09-12，每人 8~9 局）",
        struct="9 天里有 63 人打满 6 天、18 人打 4 天、40 人只打了 1~2 天——这是两层结构，"
               "后半段队伍只出场一两天，样本天然短。",
    ),
    "美洲": dict(
        en="Americas", title="美洲赛区 · 常规赛 Elo 榜单",
        reg_days="Day1–Day9（9 天 / 每天 20 队 6 局）", reg_dates="2026-08-22 ~ 09-07",
        fin_desc="players_Final（2026-09-14，每人 10 局）",
        struct="9 天里多数人打满 6 天，另有 40 余人因替补或轮换只出场 2~4 天。",
    ),
}[REGION]

B = json.load(open(rf"{DIR}\board_{TAG}.json", encoding="utf-8"))
S, ROWS, TEAMS = B["summary"], B["rows"], B["teams"]
P = Params()
REG = [r for r in ROWS if r["rating_reg"] is not None]
QUAL = [r for r in REG if r["qualified"]]
FEW = [r for r in REG if not r["qualified"]]
ONLY_FINAL = [r for r in ROWS if r["rating_reg"] is None]
MR, MF = S["metrics_reg"], S["metrics_full"]

team_rank = {t["team"]: i + 1 for i, t in enumerate(TEAMS)}
for r in ROWS:
    tr = team_rank.get(r["main_team"], len(TEAMS))
    r["team_rank"] = tr
    rk = r["rank"] if r["rank"] else len(REG) + 1
    r["gap"] = (1 - (rk - 1) / max(len(REG) - 1, 1)) - (1 - (tr - 1) / max(len(TEAMS) - 1, 1))

top10r = [r["name"] for r in sorted(REG, key=lambda x: x["rank"])[:10]]
top10f = [r["name"] for r in sorted(REG, key=lambda x: x["rank_full"])[:10]]
rho_rf = float(spearmanr([r["rating_reg"] for r in REG], [r["rating_full"] for r in REG]).statistic)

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
r = p.add_run(CFG["title"]); r.font.size = Pt(13); ea(r, "黑体")
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run(f"Y6S2 {CFG['en']}　·　{CFG['reg_days']}　·　{S['teams']} 支队 / {S['reg_players']} 人 / "
              f"{S['records']} 条　·　2026-12-11")
r.font.size = Pt(9); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

# ---------------------------------------------------------------- 0
h1("0  口径与数据处理")
para(f"本榜只用常规赛 9 个比赛日（{CFG['reg_dates']}），阶段权重全部 1.00。"
     f"原始表里另有一张 {CFG['fin_desc']}，那是赛区决赛日，权重 1.50，"
     "单独列在第 5 节做对照，不计入主榜。", bold=True)
table(["项目", "数值"],
      [["模型", f"v2.1：名次 {1-P.lam:.2f} / 表现 {P.lam:.2f}（λ={P.lam}），八列，三核占战斗侧 64%"
       f"，表现分含 {P.p_relative:.0%} 队内对比"],
       ["初始分 / 标尺", f"{P.init_rating:.0f} / {P.scale:.0f}"],
       ["榜单口径", f"常规赛 {S['lobbies_reg']} 厅、{S['records']} 条出场记录、{S['reg_players']} 人"],
       ["分数区间", f"{S['rating_min']:.1f} ~ {S['rating_max']:.1f}（中位 {S['rating_median']:.1f}，sd {S['rating_sd']:.1f}）"],
       ["分档", "  ".join(f"{k}% {v:.0f}" for k, v in S["pct"].items())],
       ["单场幅度", f"平均 |ΔR| {S['dR_abs']:.1f}；同队三人同厅极差平均 {MR['gap']:.1f}"],
       ["零和校验", f"每个大厅 ΣΔR = 0，最大残差 {S['zero_max']:.1e}"],
       ["实际份额", f"名次 {S['share_place']:.0%} / 表现 {S['share_perf']:.0%}"],
       ["上榜资格", f"≥{P.min_games_board} 局；{S['qualified']} 人达标，{len(FEW)} 人不足"],
       ["身份归并", f"{S['merge']['before']} 个原始名 → {S['merge']['after']} 人（{S['merge']['groups']} 组）"],
       ["队伍归并", f"{S['teams']} 个队标 → {len(TEAMS)} 支队（{'；'.join(S.get('team_merge_log') or []) or '无改标'}）"]], fs=9)

h2("0.1  身份与队伍归并")
para("原始表里的显示名会跨天变化（加/去队伍标签、顺手改名），队名也会中途换赞助商。"
     "不归并会造成同一人被拆成两三份、同一支队被拆成两队。规则只作用于同一支队内，"
     "且要求两人从未在同一厅出场：")
bullet("包含关系：genasiazx ⊂ genasiazxd、finwiffuu ⊃ wiffuu → 同一人。")
bullet("同队内一短一长且日期不重叠 → 同一人（dadadeqiuzi / tecaqiuzi 这类加队标的改名）。")
bullet("两个队名共 ≥2 名选手 → 同一支队（本轮两例：BEARCLAWGAMING = DAYLIGHTSAVINGS、OUTSIDE = COMEBACK）。")
table(["队伍", "归并前", "归并后"],
      [[ln.split(":")[0].strip(), ln.split(":")[1].split("→")[0].strip(), ln.split("→")[1].strip()]
       for ln in S["merge_log"]], fs=7.5)
para("未做归并的：同队不同名字且无字符关联的按轮换替补保留为两个人；同一显示名出现在两队（赛中转会）按同一个人累计。", size=9)

# ---------------------------------------------------------------- 1
h1("1  常规赛榜单")
para(f"只列达到 {P.min_games_board} 局的 {len(QUAL)} 人。名次是按 {len(REG)} 人整体排的，"
     f"表里跳过的号（共 {len(FEW)} 个）就是样本不足者，见附录 A。", bold=True)
rows = [[r["rank"], r["name"], r["team"], f"{r['rating_reg']:.1f}", f"{r['delta_total']:+.0f}",
         r["lobbies"], f"{r['place_mean']:.1f}", f"{r['p_mean']:.3f}"] for r in QUAL]
table(["#", "选手", "队伍", "Elo", "累计变化", "厅数", "队均名次", "表现分"], rows, fs=7.5)
para("「厅数」是出赛的常规赛日数，每厅 6 局。「队均名次」是他所在队在各厅的平均名次（20 队制，10.5 为中间）。", size=9)

# ---------------------------------------------------------------- 2
h1("2  前 20 明细")
rows = []
for r in QUAL[:20]:
    c = r["cols"]
    rows.append([r["rank"], r["name"], r["team"], f"{r['rating_reg']:.0f}",
                 f"{c['kills']:.2f}", f"{c['kp']:.2f}", f"{c['dmg_diff']:.2f}", f"{c['dmg']:.2f}",
                 f"{c['assists']:.2f}", f"{c['knocks']:.2f}", f"{c['survival']:.2f}", f"{c['revives']:.2f}"])
table(["#", "选手", "队伍", "Elo", "击杀", "参战率", "净伤害", "伤害",
       "助攻", "击倒", "存活", "救援"], rows, fs=7.5)
t20 = QUAL[:20]
para(f"前 20 的击杀均值 {np.mean([r['cols']['kills'] for r in t20]):.2f}、净伤害均值 "
     f"{np.mean([r['cols']['dmg_diff'] for r in t20]):.2f}，但仍有 "
     f"{sum(1 for r in t20 if r['cols']['kp'] < 0.5)} 人参战率低于中位——头部不是六边形战士，是强项足够突出。", bold=True)

# ---------------------------------------------------------------- 3
h1("3  队伍榜")
rows = [[i, t["team"], f"{t['rating']:.1f}", f"{t['best']:.1f}", f"{t['place_mean']:.2f}", t["n"]]
        for i, t in enumerate(TEAMS, 1)]
table(["#", "队伍", "队均 Elo", "队内最高", "队均名次", "人数"], rows, fs=7.5)

# ---------------------------------------------------------------- 4
h1("4  个人与队伍的偏离")
para("个人 Elo 百分位减去所在队的 Elo 百分位：正数表示「个人强于队伍」，负数表示「队伍强于个人」。")
for title, sel in (("个人强于队伍（前 8）", sorted(QUAL, key=lambda r: -r["gap"])[:8]),
                   ("队伍强于个人（前 8）", sorted(QUAL, key=lambda r: r["gap"])[:8])):
    rows = [[r["name"], r["team"], r["rank"], f"{r['rating_reg']:.0f}", r["team_rank"], f"{r['gap']:+.0%}"]
            for r in sel]
    table([title, "队伍", "个人名次", "Elo", "队伍名次", "偏离"], rows, fs=8)
para("偏离只说明「个人数据与队伍成绩不同步」，不能直接读成被拖累或被带飞。", size=9)

# ---------------------------------------------------------------- 5
h1("5  对照：把决赛日加进来会怎样")
para("决赛日每人 8~9 局、权重 1.50，是常规赛单日（6 局、1.00）的一点五倍信息量。加上它之后：", bold=True)
table(["指标", "常规赛 9 天", "含决赛日"],
      [["人数", MR["n"], MF["n"]],
       ["分数 sd", f"{MR['sd']:.1f}", f"{MF['sd']:.1f}"],
       ["分数区间", f"{MR['rmin']:.0f} ~ {MR['rmax']:.0f}", f"{MF['rmin']:.0f} ~ {MF['rmax']:.0f}"],
       ["与队均名次秩相关", f"{MR['rho_place']:+.3f}", f"{MF['rho_place']:+.3f}"],
       ["厅内预测一致率", f"{MR['conc']:.3f}", f"{MF['conc']:.3f}"],
       ["奇偶分半信度", f"{MR['split']:.3f}", f"{MF['split']:.3f}"],
       ["前十 bootstrap 留存", f"{MR['retain']:.2f}", f"{MF['retain']:.2f}"]], fs=9)
rows = [[r["rank"], r["name"], f"{r['rating_reg']:.0f}", r["rank_full"], f"{r['rating_full']:.0f}",
         f"{r['rank_full'] - r['rank']:+d}"] for r in QUAL[:10]]
table(["常规赛名次", "选手", "常规赛 Elo", "含决赛名次", "含决赛 Elo", "名次变动"], rows, fs=8)
mv = sorted(QUAL, key=lambda r: -(r["rating_full"] - r["rating_reg"]))[:5]
rows = [[r["name"], f"{r['rating_reg']:.0f}", f"{r['rating_full']:.0f}",
         f"{r['rating_full'] - r['rating_reg']:+.0f}", f"{r['rank']} → {r['rank_full']}"] for r in mv]
table(["决赛日受益最大", "常规赛 Elo", "含决赛 Elo", "变化", "名次"], rows, fs=8)
para(f"两版名次秩相关 {rho_rf:.3f}，前十重合 {len(set(top10r) & set(top10f))}/10。"
     "决赛日足以改写头部位次，是否并入属于口径选择而不是模型选择——主榜按「常规赛」定为 9 天，"
     "含决赛的完整版也已算好，随时可以切换。", bold=True)

# ---------------------------------------------------------------- 6
h1("6  稳健性与局限")
bullet(f"厅内预测一致率 {MR['conc']:.3f}（随机 0.500）：赛前分数预测本厅队伍名次的准确度。")
bullet(f"奇偶分半信度 {MR['split']:.3f}、前十 bootstrap 留存 {MR['retain']:.2f}。")
bullet(f"与队均名次秩相关 {MR['rho_place']:+.3f}：分数与队伍成绩同向，但没被队伍成绩吞掉。")
bullet(f"样本是两层结构：{CFG['struct']}{len(FEW)} 人不足 {P.min_games_board} 局，已单列附录 A。")
if ONLY_FINAL:
    bullet("仅决赛出场的：" + "、".join(f"{r['name']}（{r['games_full']} 局）" for r in ONLY_FINAL) +
           "，常规赛无分，不进主榜。")
bullet(f"{len(TEAMS)} 支队里每天只有 20 队出场，不同厅的对手构成不同，队均名次的横向可比性弱于全员同场赛事。")
bullet("榜单含参赛者 ID，对外发布前需确认授权或匿名处理。")

# ---------------------------------------------------------------- 附录
h1("附录 A  样本不足者")
rows = [[r["rank"], r["name"], r["team"], f"{r['rating_reg']:.1f}", r["lobbies"], r["games"],
         f"{r['place_mean']:.1f}", f"{r['p_mean']:.3f}"] for r in FEW]
table(["名次", "选手", "队伍", "Elo", "厅数", "局数", "队均名次", "表现分"], rows, fs=7.5)
para("名次按全样本排，仅供参考；这些人的分数会随样本增加大幅移动。", size=9)

p = doc.add_paragraph(); r = p.add_run(
    f"复现：python dump_region_board.py {REGION} {TAG} → board_{TAG}.json；文档由 make_region_doc.py 生成。")
r.font.size = Pt(8.5); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

out = rf"C:\Users\ROG\lobsterai\project\Elo积分模型\Evo Evaluator v2.1 {REGION}常规赛Elo榜单_2026-12-11.docx"
doc.save(out)
print("saved:", out, "表格", len(doc.tables), [len(t.rows) for t in doc.tables])
print("前十重合", len(set(top10r) & set(top10f)), "ρ", round(rho_rf, 3))
