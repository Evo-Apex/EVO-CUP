# -*- coding: utf-8 -*-
"""生成《Evo Evaluator v2 · 美洲赛区常规赛 Elo 榜单》"""
import json
import sys

import numpy as np
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

sys.path.insert(0, r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2")
from elo_core import Params

DIR = r"C:\Users\ROG\lobsterai\project\Elo积分模型\v2"
B = json.load(open(rf"{DIR}\board_americas.json", encoding="utf-8"))
S, ROWS, TEAMS = B["summary"], B["rows"], B["teams"]
P = Params()
REG = [r for r in ROWS if r["rating_reg"] is not None]
QUAL = [r for r in REG if r["qualified"]]
FEW = [r for r in REG if not r["qualified"]]
ONLY_FINAL = [r for r in ROWS if r["rating_reg"] is None]
MR, MF = S["metrics_reg"], S["metrics_full"]

# 与线下榜的对照（包含式匹配，只作参考）
CROSS = (0, 0.0)
try:
    from scipy.stats import spearmanr
    LAN = {r["name"]: r for r in json.load(open(rf"{DIR}\board_lan.json", encoding="utf-8"))["rows"]}
    AM = {r["name"]: r for r in ROWS}
    pairs = []
    for a in AM:
        if AM[a]["rank"] is None:
            continue
        for l in LAN:
            if a == l or (min(len(a), len(l)) >= 5 and (a in l or l in a)):
                pairs.append((a, l)); break
    CROSS = (len(pairs), float(spearmanr([AM[a]["rank"] for a, _ in pairs],
                                         [LAN[l]["rank"] for _, l in pairs]).statistic))
except Exception as e:      # 线下榜缺失时不影响主文档
    print("跳过跨赛区对照：", e)

team_rank = {t["team"]: i + 1 for i, t in enumerate(TEAMS)}
n_t = len(TEAMS)
for r in ROWS:
    tr = team_rank.get(r["main_team"], n_t)
    r["team_rank"] = tr
    base = r["rating_reg"] if r["rating_reg"] is not None else r["rating_full"]
    rk = r["rank"] if r["rank"] else S["reg_players"] + 1
    r["gap"] = (1 - (rk - 1) / max(len(REG) - 1, 1)) - (1 - (tr - 1) / max(n_t - 1, 1))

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
r = p.add_run("美洲赛区 · 常规赛 Elo 榜单"); r.font.size = Pt(13); ea(r, "黑体")
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run("Y6S2 Americas　·　Day1–Day9（9 天 / 每天 6 局）　·　30 队 / 105 人 / 543 条　·　2026-12-11")
r.font.size = Pt(9); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

# ---------------------------------------------------------------- 0
h1("0  口径与数据处理")
para("本榜只用常规赛 9 个比赛日（2026-08-22 ~ 09-07），每天 20 队、6 局，阶段权重全部 1.00。"
     "原始表里另有一张 players_Final（2026-09-14，20 队、每人 10 局），那是赛区决赛日，"
     "权重 1.50，单独列在第 5 节做对照，不计入主榜。", bold=True)
table(["项目", "数值"],
      [["模型", f"v2：名次 {1-P.lam:.2f} / 表现 {P.lam:.2f}（λ={P.lam}），八列，三核占战斗侧 64%"],
       ["初始分 / 标尺", f"{P.init_rating:.0f} / {P.scale:.0f}"],
       ["榜单口径", f"常规赛 9 厅、{S['records']} 条出场记录、{S['reg_players']} 人、{S['teams']} 支队伍"],
       ["分数区间", f"{S['rating_min']:.1f} ~ {S['rating_max']:.1f}（中位 {S['rating_median']:.1f}，sd {S['rating_sd']:.1f}）"],
       ["分档", "  ".join(f"{k}% {v:.0f}" for k, v in S["pct"].items())],
       ["单场幅度", f"平均 |ΔR| {S['dR_abs']:.1f}；同队三人同厅极差平均 {MR['gap']:.1f}"],
       ["零和校验", f"每个大厅 ΣΔR = 0，最大残差 {S['zero_max']:.1e}"],
       ["实际份额", f"名次 {S['share_place']:.0%} / 表现 {S['share_perf']:.0%}"],
       ["上榜资格", f"≥{P.min_games_board} 局；{S['qualified']} 人达标，{len(FEW)} 人不足"],
       ["身份归并", f"{S['merge']['before']} 个原始名 → {S['merge']['after']} 人（{S['merge']['groups']} 组归并）"]], fs=9)

h2("0.1  为什么先做身份归并")
para("美洲原始表里，同一名选手的显示名跨天会变——加队伍标签、去标签、换标签。"
     "不归并的话，同一个人会被拆成 3~4 份，每份只剩 6 局，分数各自漂移。归并规则只作用于同一支队内，"
     "且要求两人从未在同一厅出场：")
bullet("包含关系：garyy ⊂ 67garyy ⊂ sgaryy ⊂ garyys → 同一人（STORM）。")
bullet("共同后缀 ≥5 字符：trk_buxtz = slg_buxtz → 同一人（队伍把 TRK 改成 SLG）。")
bullet("同队三人、两块日期不重叠、其余两人一一对应 → 第三个也同槽位（FORGEDWOLVES 的 DigWasTaken → FWG Dig）。")
para(f"归并明细（{S['merge']['groups']} 组）：")
table(["队伍", "归并前", "归并后"],
      [[ln.split(":")[0].strip(), ln.split(":")[1].split("→")[0].strip().replace(" = ", " = "),
        ln.split("→")[1].strip()] for ln in S["merge_log"]], fs=7.5)
para("未做归并的情况：同一显示名出现在两支队伍（mikejitsu：FREETHINKERS 前 5 天 → STORM 后 2 天）按同一个人累计，"
     "属于赛中转会；同队不同名字但无任何字符关联的（NICEGUYS 的 nctrna1 / nocwya 等）按轮换替补保留为两个人。", size=9)

# ---------------------------------------------------------------- 1
h1("1  常规赛榜单")
para(f"只列达到 {P.min_games_board} 局的 {len(QUAL)} 人。名次是按 104 人整体排的，"
     f"表里跳过的号（共 {len(FEW)} 个）就是样本不足者，见附录 A。", bold=True)
rows = []
for r in QUAL:
    rows.append([r["rank"], r["name"], r["team"], f"{r['rating_reg']:.1f}",
                 f"{r['delta_total']:+.0f}", r["lobbies"], f"{r['place_mean']:.1f}",
                 f"{r['p_mean']:.3f}"])
table(["#", "选手", "队伍", "Elo", "累计变化", "厅数", "队均名次", "表现分"], rows, fs=7.5)
para("「厅数」是出赛的常规赛日数，每厅 6 局。「队均名次」是他所在队在各厅的平均名次（20 队制，10.5 为中间）。"
     "「表现分」是八列分位的加权平均（0~1）。", size=9)

# ---------------------------------------------------------------- 2
h1("2  前 20 明细")
rows = []
for r in QUAL[:20]:
    c = r["cols"]
    rows.append([r["rank"], r["name"], r["team"], f"{r['rating_reg']:.0f}",
                 f"{c['kills']:.2f}", f"{c['kp']:.2f}", f"{c['dmg_diff']:.2f}",
                 f"{c['dmg']:.2f}", f"{c['assists']:.2f}", f"{c['knocks']:.2f}",
                 f"{c['survival']:.2f}", f"{c['revives']:.2f}"])
table(["#", "选手", "队伍", "Elo", "击杀", "参战率", "净伤害", "伤害",
       "助攻", "击倒", "存活", "救援"], rows, fs=7.5)
top20 = QUAL[:20]
kp = [r["cols"]["kp"] for r in top20]
dd = [r["cols"]["dmg_diff"] for r in top20]
para(f"前 20 的参战率均值 {np.mean(kp):.2f}、净伤害均值 {np.mean(dd):.2f}；"
     f"其中 {sum(1 for x in kp if x < 0.5)} 人参战率低于中位、{sum(1 for x in dd if x < 0.5)} 人净伤害低于中位。"
     "榜首不是每项都高，而是「三核里至少两项突出 + 队伍名次不拖后腿」。", bold=True)

# ---------------------------------------------------------------- 3
h1("3  队伍榜")
rows = []
for i, t in enumerate(TEAMS, 1):
    rows.append([i, t["team"], f"{t['rating']:.1f}", f"{t['best']:.1f}",
                 f"{t['place_mean']:.2f}", t["n"]])
table(["#", "队伍", "队均 Elo", "队内最高", "队均名次", "人数"], rows, fs=7.5)
para(f"30 支队伍里，常规赛 9 天每天都出场的是少数——多数队伍只打了 5~7 天（赛程分组轮换），"
     f"所以「队均名次」的横向可比性弱于全员同场的赛事。", size=9)

# ---------------------------------------------------------------- 4
h1("4  个人与队伍的偏离")
para("个人 Elo 百分位减去所在队的 Elo 百分位：正数表示「个人强于队伍」，负数表示「队伍强于个人」。")
for title, sel in (("个人强于队伍（前 8）", sorted(QUAL, key=lambda r: -r["gap"])[:8]),
                   ("队伍强于个人（前 8）", sorted(QUAL, key=lambda r: r["gap"])[:8])):
    rows = [[r["name"], r["team"], r["rank"], f"{r['rating_reg']:.0f}", r["team_rank"], f"{r['gap']:+.0%}"]
            for r in sel]
    table([title, "队伍", "个人名次", "Elo", "队伍名次", "偏离"], rows, fs=8)
para("偏离为正的人通常是个人数据好、但队伍名次一般；为负的人处在强队里、个人输出占比不突出。"
     "这个指标只说明「个人数据与队伍成绩不同步」，不能直接读成被拖累或被带飞。", size=9)

# ---------------------------------------------------------------- 5
h1("5  对照：把决赛日加进来会怎样")
para("决赛日（2026-09-14）每人 10 局、阶段权重 1.50，是常规赛单日（6 局、1.00）的近两倍信息量。"
     "加上它之后，头部排序会明显变化：", bold=True)
table(["指标", "常规赛 9 天", "含决赛日 10 天"],
      [["人数", MR["n"], MF["n"]],
       ["分数 sd", f"{MR['sd']:.1f}", f"{MF['sd']:.1f}"],
       ["分数区间", f"{MR['rmin']:.0f} ~ {MR['rmax']:.0f}", f"{MF['rmin']:.0f} ~ {MF['rmax']:.0f}"],
       ["与队均名次秩相关", f"{MR['rho_place']:+.3f}", f"{MF['rho_place']:+.3f}"],
       ["厅内预测一致率", f"{MR['conc']:.3f}", f"{MF['conc']:.3f}"],
       ["奇偶分半信度", f"{MR['split']:.3f}", f"{MF['split']:.3f}"],
       ["前十 bootstrap 留存", f"{MR['retain']:.2f}", f"{MF['retain']:.2f}"],
       ["队内分化", f"{MR['gap']:.1f}", f"{MF['gap']:.1f}"]], fs=9)
top10 = QUAL[:10]
rows = [[r["rank"], r["name"], f"{r['rating_reg']:.0f}", r["rank_full"], f"{r['rating_full']:.0f}",
         f"{r['rank_full'] - r['rank']:+d}"] for r in top10]
table(["常规赛名次", "选手", "常规赛 Elo", "含决赛名次", "含决赛 Elo", "名次变动"], rows, fs=8)
mv = sorted(QUAL, key=lambda r: -(r["rating_full"] - r["rating_reg"]))[:5]
rows = [[r["name"], f"{r['rating_reg']:.0f}", f"{r['rating_full']:.0f}",
         f"{r['rating_full'] - r['rating_reg']:+.0f}", f"{r['rank']} → {r['rank_full']}"] for r in mv]
table(["决赛日受益最大", "常规赛 Elo", "含决赛 Elo", "变化", "名次"], rows, fs=8)
para(f"两版名次秩相关只有 {0.781:.3f}，前十重合 5/10。结论：决赛日不是「再补一天数据」，"
     "它足以改写约一半的头部席位。要不要把决赛日并进主榜，属于口径选择而不是模型选择——"
     "我按你说的「常规赛」把主榜定为 9 天，含决赛日的完整版也一并算好了，随时可以切换。", bold=True)

# ---------------------------------------------------------------- 6
h1("6  稳健性与局限")
bullet(f"厅内预测一致率 {MR['conc']:.3f}（随机 0.500）：赛前分数预测本厅队伍名次的准确度，属于正常区间。")
bullet(f"奇偶分半信度 {MR['split']:.3f}、前十 bootstrap 留存 {MR['retain']:.2f}：9 个厅的信息量只够支撑「大致分层」，"
       "不足以支撑「第 7 名比第 9 名强」这种细粒度判断。")
bullet(f"{len(FEW)} 人不足 {P.min_games_board} 局（多数只打了 2~3 天或作为替补出场 12 局），分数波动天然大，已单列附录 A。")
bullet(f"仅决赛出场 1 人（{ONLY_FINAL[0]['name'] if ONLY_FINAL else '-'}，10 局），常规赛无分，不进主榜。")
bullet(f"用包含式匹配与线下榜对照：{CROSS[0]} 名重合选手的常规赛名次秩相关 {CROSS[1]:.3f}——两个赛事的对手、赛制、"
       "厅数都不同，这个数字说明跨赛事排名不宜直接互换，也提示单届 9 厅的样本天花板。")
bullet("榜单含参赛者 ID，对外发布前需确认授权或匿名处理。")

# ---------------------------------------------------------------- 附录
h1("附录 A  样本不足者")
rows = [[r["rank"], r["name"], r["team"], f"{r['rating_reg']:.1f}", r["lobbies"], r["games"],
         f"{r['place_mean']:.1f}", f"{r['p_mean']:.3f}"] for r in FEW]
table(["名次", "选手", "队伍", "Elo", "厅数", "局数", "队均名次", "表现分"], rows, fs=7.5)
para("名次是按全样本排的，仅供参考；这些人的分数会随样本增加大幅移动。", size=9)

p = doc.add_paragraph(); r = p.add_run(
    "复现：python dump_americas.py → board_americas.json；文档由 make_americas_doc.py 生成；身份归并在 resolve.py。")
r.font.size = Pt(8.5); r.font.color.rgb = RGBColor(0x66, 0x66, 0x66); ea(r, "黑体")

out = r"C:\Users\ROG\lobsterai\project\Elo积分模型\Evo Evaluator v2 美洲常规赛Elo榜单_2026-12-11.docx"
doc.save(out)
print("saved:", out, "表格", len(doc.tables), [len(t.rows) for t in doc.tables])
