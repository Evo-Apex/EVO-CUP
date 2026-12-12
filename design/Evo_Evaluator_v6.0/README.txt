Evo Evaluator v6.0 —— 模型说明与参考实现
==========================================
2026-12-11 定稿。本包与 GitHub 主仓 PR（Evo-Apex/Evo#145）和文档站
（Evo-Apex/evo-doc#2）里的规则逐条一致。

【这一版是什么】
名次 58 / 表现 42（λ=0.42），八列，三核（击杀 / 击杀参与率 / 净伤害）合计 64%。
表现分每一列都跟两名队友比一次（p_relative=0.40）：甩开队友的加权，被队友带飞的扣回来。
期望 E 用队伍均分口径。没有运营指数、没有指挥标记、不按角色分组。

【公式】
  S = (队伍数 − 队伍平均名次) / (队伍数 − 1)                     ← 队伍级，同队三人相同
  E = 1 / (1 + 10^((对手队均分 − 本队队均分)/400))                 ← 队伍级，同队三人共用一个 E
  P = .24×击杀 + .18×击杀参与率 + .22×净伤害 + .12×伤害
      + .08×助攻 + .06×击倒 + .08×存活 + .02×救助
      每列 = 0.6 × 厅内绝对分位 + 0.4 × 队内分位
      队内分位 = percentile(个人值 − 本队该项均值)   （击杀参与率已是相对量，不参与）
  kw = min(K × G, 700) × W
  ΔR = kw × [ 0.58×(S−E) + 0.42×(P−E) ]
  每厅按 kw 精确投影，使 ΣΔR = 0

【参数】
  初始 2400 / 标尺 400 / λ 0.42 / p_relative 0.40
  K = 40（生涯 <30 局）· 20（<2400 分）· 10，赛事内锁定，整场不变
  K × G ≤ 700
  W = 常规 1.00 · 半决赛/赛区决赛 1.20 · 分组循环 1.25 · 淘汰/胜败者组 1.40 · 总决赛 1.50
  上榜门槛 ≥ 24 局

【包内两个实现，rules 完全相同，用途不同】
  code/elo_model.py     仓库版参考实现（纯标准库，rate_lobby 一次结算一个大厅）。
                        对外就是这个文件，配 tests/test_elo_model.py（19 组自检）。
  pipeline/elo_core.py  数据流水线版（Params / Entry / Lobby / Record，逐厅批量结算，
                        带 bootstrap、分半信度等诊断），配 pipeline/tests_elo_core.py（26 组自检）。
                        榜单流水线 dump_*.py / make_*.py 都调它。

【自检怎么跑】
  python tests/test_elo_model.py        # 19 组，exit 0 即通过（无第三方依赖）
  python elo_model.py                   # 12 人示例，输出 ΣΔR = 0
  cd pipeline && python tests_elo_core.py   # 26 组，exit 0 即通过

【实测（2026-12-11）】
  四赛区各 10 个大厅（线下 / 亚太南 / 亚太北 / 美洲）：
    零和残差 ≤ 2.7e-13
    终分 sd 92~101
    ρ(队均名次) −0.435 ~ −0.559
    厅内配对一致率 0.554 ~ 0.631（随机 0.500）
    奇偶分半 0.327 ~ 0.558
    前十 bootstrap 留存 0.56 ~ 0.70
    队内三人 ΔR 极差均值 42.9 分
  线下赛单独看（40 队 / 10 厅 / 121 人 / 601 条）：
    |ΔR| 均值 34.2、sd 91.9、区间 2231~2680
    K 全部 40（全员首赛）、kw 最大 540（未触 700 上限）
    λ 0.30 / 0.50 / 0.55 与 0.42 的名次秩相关 0.975 / 0.993 / 0.986
    p_relative 0.30 / 0.50 与 0.40 的名次秩相关 0.996 / 0.997

【相对上一包（v2.1）改了什么】
  只有一处实质改动：文档与代码统一到仓库版 v6.0 的写法，并补进 docs/ 两篇
  （评分规则、线下赛验证）。计算方法、参数、榜单结果与 v2.1 完全一致——
  elo_model.py 的 demo 输出与 v2.1 文档算例逐行相同（甲 +170.60 / 乙 +57.06 /
  庚 +10.89 / 寅 −155.23）。

【目录】
  README.txt
  code/elo_model.py            参考实现（仓库版）
  tests/test_elo_model.py      19 组自检
  docs/Evo_Evaluator评分规则.md
  docs/Evo_Evaluator线下赛验证.md
  pipeline/                    数据流水线与批量内核
    elo_core.py                内核（26 组自检在 tests_elo_core.py）
    lan_loader.py              赛区表适配（KP% 缺失时按队伍总击杀反算）
    resolve.py                 身份归并（同人改名、队名改标）
    dump_board.py              线下赛 → 榜单数据
    dump_region_board.py       赛区 → 榜单数据（参数化）
    make_board_doc.py / make_board_xlsx.py
    make_region_doc.py / make_region_xlsx.py
    validate.py                四赛区批量验证
    sweep_prel.py              p_relative 扫描
    diag_teammate.py / diag_teammate2.py   队内信号诊断
    diag_pdf_vs_v21.py         E 口径与 K 量纲的对照实验
    sim_tiers.py               分组（A/B/C）可比性模拟
    sim_smurf.py               炸鱼（跨组报名）模拟
    demo_for_doc.py            文档算例复现

【注意】
  本包不含任何原始赛区数据（含选手 ID），也不含榜单文档。
  要重跑榜单需要自备赛区明细表，或把 dump_*.py 里的路径改成自己的。
