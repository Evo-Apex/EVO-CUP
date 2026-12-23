# UPSTREAM · ApexNexus 与 Evo 的项目关系

> 记录 ApexNexus 里哪些东西来自上游、上游是谁、许可怎么咬合。

## 上游

| 项 | 值 |
|---|---|
| 仓库 | [Evo-Apex/Evo](https://github.com/Evo-Apex/Evo) |
| 项目 | Apex Legends 战绩记录桌面端（Evo 面板） |
| 代码许可 | **AGPL-3.0**（`design/EVO_assets/legends/LICENSE.txt` 首段原文：「这些图标不适用 Evo 代码的 AGPL-3.0 许可证」——即 Evo 代码本体按 AGPL-3.0 走） |
| 被采用的形态 | **素材 + 皮肤实现**；Evo 的代码没有被 vendor 进本仓库，也不是 fork |

## 采用清单（`design/EVO_assets/`）

| 路径 | 内容 | 上游来源 | 许可 |
|---|---|---|---|
| `icon/evo.svg`、`icon/evo.png` | EVO「横杠 E」图标（一竖笔 + 三条右斜横杠，顶条蓝色） | Evo 仓库 `tools/make_icon.py` 生成；形稿为用户设计稿（见 `icon/README.md`） | 随 Evo AGPL-3.0 |
| `legends/*.svg` ×28 | 传奇面板头像（Alter → Wraith） | Apex Legends Wiki（`apexlegends.wiki.gg`），逐字节同 wiki 文件；经 Evo 面板收集 | **逐文件许可**：EA 版权 / CC BY-SA 3.0 / CC BY-NC-SA 3.0 / 公有领域——全表见 [legends/LICENSE.txt](design/EVO_assets/legends/LICENSE.txt)；**明确不适用 Evo 的 AGPL-3.0** |
| `ranks/*.png` ×7 | 段位徽章 Bronze → Apex Predator | Evo 仓库素材 | 随 Evo AGPL-3.0 |
| `sounds/evo/` | 「简洁音效」包（match_end / summary / xp） | Evo `tools/make_sounds.py` 合成（pack.json `by` 字段） | AGPL-3.0（pack.json） |
| `sounds/manbo/` | 「曼波」包 | Evo 仓库 | AGPL-3.0（pack.json） |
| `sounds/woman/` | 「严肃女声」包 | Evo 仓库 | AGPL-3.0（pack.json） |
| `sounds/xiaoai/` | 「小艾同学」包 | MiniMax 语音合成（pack.json `by` 字段） | AGPL-3.0（pack.json） |
| `splash/Cinzel-tagline.ttf` | 启动画面 "APEX" 用衬线体 | Cinzel Project（OFL 字体） | SIL OFL 1.1（[splash/OFL.txt](design/EVO_assets/splash/OFL.txt)，Copyright 2020 The Cinzel Project Authors） |
| `splash/NotoSerifSC-ExtraLight-tagline.ttf` | 启动画面「爱好者」用 | Noto Serif SC（OFL 字体） | SIL OFL 1.1（同上） |

## EVO 皮肤在 ApexNexus 侧的落点（原创实现）

素材只是死文件，皮肤是本站自己写的：

- **皮肤注册**：`data-skin="evo"` 固定挂在 `<html>` 上（站点唯一
  皮肤，由 `frontend/src/store/preferences.ts` 的 `applyPreferences` 写入）；
- **令牌与装饰**：`frontend/src/index.css` 的 evo 令牌组（`:root` 默认
  深色、`[data-skin="evo"][data-mode="light"]` 亮色变体）与
  `skin-bg-media` 工具类（卡片装饰背景图全部退场）；
- **欢迎幕布**：`frontend/src/components/ux/WelcomeCurtain.tsx`
  （EVO 风格 EVO CUP 开场）；
- **后台钉暗**：`/admin` 一律暗色（`AdminApp` 的 `useAdminDarkMode`），
  EVO 皮肤在后台不漂浅色。

## 许可咬合

1. **本仓库整体**：AGPL-3.0（`LICENSE` + `NOTICE`）。
2. **Evo 侧 AGPL-3.0 素材**（icon / ranks / 三套声音包）：与本项目
   同许可，合并发布无兼容问题；AGPL §13 网络条款随服务一并适用。
3. **legends 图标**：逐文件许可表口径——CC BY-SA 3.0 / CC BY-NC-SA 3.0 /
   EA 版权 / 公有领域各自成立；站内仅作社区展示，NC 项不用于商业用途。
   上游替换或补充时以 [legends/LICENSE.txt](design/EVO_assets/legends/LICENSE.txt)
   的表为准。网站发布用的副本在 `frontend/public/assets/legends/`（同一套 28 个 svg，
   连同 `LICENSE.txt` 一起放；2026-12-14 从 Evo 仓库 `assets/legends/` 复制；录分面板选传奇、选手卡片「比赛常用传奇」在用），
   两处要一起更新。
4. **OFL 字体**：SIL OFL 1.1 允许随任何作品再分发，`OFL.txt` 已随目录携带。
5. **关系定性**：素材级采用 + 皮肤级实现（不是代码 fork、不是 submodule、
   没有 git 上游同步关系）。Evo 若改版素材，按本表逐项比对后再引入。

## EP 商城商品图

`frontend/public/assets/shop/` 下的 biubiu 字标和吉祥物依据合作方提供的品牌图标绘制，仅用于对应商品和品牌展示。对外发布或另作他用前请核对品牌授权范围。其他演示商品图包含生成式图像与本站绘制的图形，均为功能示意。

## 维护约定

- 新增 Evo 来源素材 → 在本表补一行 + 在 `NOTICE` 第 3 节补一行；
- 换素材/补素材 → 同时核对对应 LICENSE 声明文件是否还在；
- 上游若发布新许可版本 → 只影响 AGPL-3.0 素材项，legends/OFL 项不随动。
