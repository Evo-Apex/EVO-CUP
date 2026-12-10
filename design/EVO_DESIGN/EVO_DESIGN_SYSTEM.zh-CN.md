---
name: "Evo Tracker — 三平面扁平与 0.571 斜切架构规范"
description: "Evo Tracker 统一设计规范，覆盖官方网站 evotracker.cn、社区素材池 pool.evotracker.cn 与统一后台 evo.akare.space。以 #0A0B0D 纯黑、#FFFFFF 纯白、#0F47C4 Evo 蓝三平面交替为核心，严守 0px 圆角、零阴影与 0.571 斜切几何母题。"
---

> 英文主规范：[English Canonical](EVO_DESIGN_SYSTEM.md)

## Overview

Evo Tracker 将三大产品面统一于同一套**三平面扁平与 0.571 斜切架构**，以纯黑（`#0A0B0D`）、纯白（`#FFFFFF`）与 Evo 蓝（`#0F47C4`，2026-11-26 由 `#005CF9` 调深以满足 WCAG AA+ 对比度）为基底，并配以暗底高亮蓝（`#6B98F2`）。

- **品牌性格：** 精准克制、高对比、零冗余、赛事转播级质感。
- **用色铁律：** **蓝色只留给「要你点的」与「要你记住的」**——主操作按钮、选中态、焦点框、核心指标、贡献榜前三名及素材缺口热度标尺。
- **0.571 斜切母题：** 源自 Evo `E` 图标（`viewBox="256 240 512 544"`）三根横杠右端 `64 / 112 = 0.571`（约 `29.74°`）斜切角。
- **零装饰原则：** 全局严格 `0px` 圆角、零投影、零通用渐变，仅 `.ops-team-plate` 为唯一受控特例。

## Surface Matrix

| 产品面 | 域名 | 最大宽度 | 顶栏高度 | 基础字阶 | 平面与主题策略 | 运行时与动效 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **官方网站** | `evotracker.cn` | `1200px` | `64px` | `16px / 1.75` | `.k` / `.w` / `.b` 纯色全幅平面交替；`136px` 区块留白 | 零 JS（`script-src 'none'`）；CSS 滚动驱动动画 |
| **社区素材池** | `pool.evotracker.cn` | `1200px` | `64px` | `16px / 1.75` | `.k` / `.w` 交替配 `--k2` / `--w2` 次平面；4 档蓝度缺口热度标尺 | 自托管 `Chakra Petch` WOFF2；`script-src 'self'` |
| **统一后台** | `evo.akare.space` | `1840px` | `60px`（手机端 `46px`） | `13.5px / 1.55` | 双主题平等支持（`official` 官网黑白混合 vs `dark` 全深黑 `#0A0B0D`）；方案 A 四大域双层横栏 | WCAG AA+ 语义色、`.ops-team-plate`、`#welcome-curtain` |

## Colors

```yaml
colors:
  brand:
    obsidian: "#0A0B0D"
    paper: "#FFFFFF"
    cobalt: "#0F47C4"
    luminous-cobalt: "#6B98F2"
    cut-ratio: 0.571
  planes:
    k1: "#0A0B0D"
    k2: "#16181D"
    k3: "#1E222B"
    w1: "#FFFFFF"
    w2: "#F2F3F5"
    w3: "#E6E8EC"
  dark:
    bg: "#0A0B0D"
    plane: "#16181D"
    plane-hi: "#1E222B"
    fg: "#FFFFFF"
    muted: "#A8B3C4"
    muted-pool: "rgba(255, 255, 255, 0.68)"
    faint: "#8D99AC"
    line: "rgba(255, 255, 255, 0.20)"
    line-pool: "rgba(255, 255, 255, 0.16)"
    line-strong: "rgba(255, 255, 255, 0.38)"
    accent: "#6B98F2"
    accent-solid: "#0F47C4"
    ok: "#5CE0A6"
    bad: "#FF7878"
    bad-pool: "#FF8A8A"
    warn: "#F4C464"
    info: "#B894FF"
    row-hover: "#171D28"
    row-focus: "#121D36"
    row-re: "#121926"
    sticky-bg: "#0A0B0D"
    sticky-head-bg: "#16181D"
    scrollbar-track: "#14171D"
    scrollbar-thumb: "#6D7A91"
  light:
    bg: "#FFFFFF"
    plane: "#F3F5F8"
    plane-hi: "#E6EAF0"
    fg: "#0A0B0D"
    muted: "#3F4B5E"
    muted-pool: "rgba(10, 11, 13, 0.68)"
    faint: "#4E5A6E"
    line: "rgba(10, 11, 13, 0.18)"
    line-pool: "rgba(10, 11, 13, 0.14)"
    line-strong: "rgba(10, 11, 13, 0.36)"
    accent: "#0F47C4"
    accent-solid: "#0F47C4"
    ok: "#0E6B43"
    bad: "#C42525"
    bad-pool: "#D93636"
    warn: "#8A4E00"
    info: "#5B28B5"
    row-hover: "#EDF2FA"
    row-focus: "#E9EFFB"
    row-re: "#F2F6FD"
    sticky-bg: "#FFFFFF"
    sticky-head-bg: "#EAECEF"
    sticky-head-ops: "#F3F5F8"
    scrollbar-track: "#E6E9EF"
    scrollbar-thumb: "#6B778C"
  platforms:
    douyu-light: "#D95700"
    douyu-dark: "#FF8B3D"
    huya-light: "#C26B00"
    huya-dark: "#FFB04D"
    bilibili-light: "#D63E6C"
    bilibili-dark: "#FF7BA3"
    douyin-light: "#1A1D24"
    douyin-dark: "#E2E7F0"
    twitch-light: "#6E29D9"
    twitch-dark: "#B48AFF"
  pool-heat:
    lv0-bg: "#0F47C4"
    lv0-fg: "#FFFFFF"
    lv1-bg: "rgba(15, 71, 196, 0.62)"
    lv1-fg: "#FFFFFF"
    lv2-bg: "rgba(15, 71, 196, 0.16)"
    lv2-fg: "var(--fg)"
    lv3-bg: "var(--line)"
    lv3-fg: "var(--muted)"
    sh0-bg: "var(--plane)"
    sh0-fg: "var(--muted)"
    sh1-bg: "rgba(15, 71, 196, 0.20)"
    sh1-fg: "var(--fg)"
    sh2-bg: "rgba(15, 71, 196, 0.58)"
    sh2-fg: "#FFFFFF"
    sh3-bg: "#0F47C4"
    sh3-fg: "#FFFFFF"
  backlog-rails:
    dark-gray: "#58606E"
    dark-blue: "#5B7FC4"
    dark-green: "#4C9475"
    dark-warn: "#A3844B"
    dark-bad: "#AE6262"
    light-gray: "#9AA2AE"
    light-blue: "#5474B0"
    light-green: "#428568"
    light-warn: "#A68246"
    light-bad: "#B56262"
  esports-plate:
    bg-dark: "#10141E"
    bg-light: "#141926"
    border-dark: "rgba(255, 255, 255, 0.22)"
    border-light: "rgba(10, 11, 13, 0.28)"
    fg: "#FFFFFF"
    watermark: "rgba(154, 174, 210, 0.48)"
    scrim: "linear-gradient(90deg, rgba(16, 20, 30, 0.02) 0%, rgba(16, 20, 30, 0.22) 26%, rgba(16, 20, 30, 0.78) 48%, rgba(16, 20, 30, 0.96) 72%)"
```

## Typography

自托管 **Chakra Petch**（`500` / `600` / `700` WOFF2，强制启用 `font-variant-numeric: tabular-nums`）负责所有英文标题、品牌字标、序号与计数；中文正文采用系统无衬线黑体栈（`Microsoft YaHei UI`、`Microsoft YaHei`、`PingFang SC`、`Noto Sans CJK SC`、`system-ui`、`sans-serif`），等宽代码与键位采用 `Cascadia Mono` / `Consolas`。

```yaml
typography:
  hero-display:
    fontFamily: "Chakra Petch, Microsoft YaHei UI, sans-serif"
    fontSize: "clamp(52px, 9.4vw, 132px)"
    fontWeight: 700
    lineHeight: 1.04
    letterSpacing: -0.01em
  section-heading:
    fontFamily: "Chakra Petch, Microsoft YaHei UI, sans-serif"
    fontSize: "clamp(30px, 3.6vw, 44px)"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: 0em
  stat-num:
    fontFamily: "Chakra Petch, Microsoft YaHei UI, sans-serif"
    fontSize: "clamp(40px, 5vw, 64px)"
    fontWeight: 700
    lineHeight: 1.1
    fontVariantNumeric: "tabular-nums"
  welcome-display:
    fontFamily: "Chakra Petch, Microsoft YaHei UI, sans-serif"
    fontSize: "clamp(28px, 4.4vw, 44px)"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0.04em
  brand-mark-site:
    fontFamily: "Chakra Petch, Microsoft YaHei UI, sans-serif"
    fontSize: 20px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0.14em
  brand-mark-ops:
    fontFamily: "Chakra Petch, Microsoft YaHei UI, sans-serif"
    fontSize: 17px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0.14em
  body-site:
    fontFamily: "Microsoft YaHei UI, Microsoft YaHei, PingFang SC, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.75
    letterSpacing: 0em
  body-ops:
    fontFamily: "Microsoft YaHei UI, Microsoft YaHei, PingFang SC, Noto Sans CJK SC, system-ui, sans-serif"
    fontSize: 13.5px
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: 0em
  label-ops:
    fontFamily: "Microsoft YaHei UI, sans-serif"
    fontSize: 12px
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: 0.02em
  mono-ops:
    fontFamily: "Cascadia Mono, Consolas, SFMono-Regular, ui-monospace, monospace"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0em
```

## Layout & Spacing

官网与素材池采用 `1200px` 居中容器与大呼吸留白（官网区块间距 `136px`，素材池 `96px`）。统一后台扩展至 `1840px`（左右内边距 `24px`），配备 `60px` 粘性顶栏（手机端合并为 `46px` 单行）与 `40px` 一级域切换横栏（`.ops-domain-bar`）。

```yaml
spacing:
  wrap-site: 1200px
  wrap-ops: 1840px
  pad-site: 32px
  pad-ops: 24px
  header-h-site: 64px
  header-h-ops: 60px
  header-h-ops-mobile: 46px
  ops-domain-bar-h: 40px
  section-site: 136px
  section-pool: 96px
  gutter-xs: 6px
  gutter-sm: 12px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 36px
```

## Elevation & Depth

- **全局零投影：** 禁用通用 `box-shadow`。层级仅通过黑白纯色平面交替（`.k` / `.w` / `--plane` / `--plane-hi`）、`1px` 发丝线（`--line`、`--line-strong`）以及 `3px` 左侧强调竖条 `border-left: 3px solid var(--blue)` 建立。
- **粘性顶栏吸顶信号：** `.top` 通过 CSS `container-type: scroll-state` 与 `@container evo-topbar scroll-state(stuck: top)` 规则，在吸顶时将底部分割线由 `--line` 切换为 `--blue-hi`。
- **唯一受控特例（`.ops-team-plate`）：** 电竞转播级队徽铭牌是**唯一**允许使用 `linear-gradient` 蒙版渐隐、暗罩与 `text-shadow` 护字光晕的组件。其底色始终固定深黑（暗黑主题 `#10141E`，浅色主题 `#141926`）配 `#FFFFFF` 纯白文字，确保 DreamFire、Team Liquid 等白字队徽在深浅双主题下均保持清晰可读。

## Shapes

所有按钮、输入框、下拉框、卡片、徽章、弹窗、抽屉与表格严格执行 `0px` 圆角，几何辨识度完全由 `0.571`（`64 / 112`）斜切角承担。

```yaml
shapes:
  radius-default: 0px
  cut-slope: 0.571
  icon-viewbox: "256 240 512 544"
  slash-clip: "polygon(calc(0.72em * var(--cut)) 0, 100% 0, calc(100% - 0.72em * var(--cut)) 100%, 0 100%)"
  hero-bar-clip: "polygon(0 0, 100% 0, calc(100% - 0.5em * var(--cut)) 100%, 0 100%)"
  need-ribbon-clip: "polygon(0 0, 100% 0, calc(100% - 6px * var(--cut)) 100%, 0 100%)"
```

## Motion & Micro-interaction

常规交互统一使用 `--ease: cubic-bezier(0.22, 1, 0.36, 1)` 实现利落减速。欢迎幕布 `#welcome-curtain` 默认将字形保持在静止可见态，仅在 `@media (prefers-reduced-motion: no-preference)` 下启用非对称动效：入场使用 `cubic-bezier(0.16, 1, 0.3, 1)` 配 `blur(5px) → 0`，退场使用 `cubic-bezier(0.7, 0, 0.84, 0)`，且全部阶段强制使用 `animation-fill-mode: both` 防止切换瞬间延迟字符回闪重放，并待尾字完全消散后再淡出底板。

```yaml
motion:
  ease-default: cubic-bezier(0.22, 1, 0.36, 1)
  state-change:
    duration: 180ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
  nav-sweep:
    duration: 280ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
  bar-in:
    duration: 900ms
    delay: 150ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
  welcome-letter-in:
    duration: 760ms
    delay: "var(--d, 0ms)"
    fillMode: both
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
  welcome-letter-out:
    duration: 380ms
    delay: "var(--d-out, 0ms)"
    fillMode: both
    timingFunction: cubic-bezier(0.7, 0, 0.84, 0)
  welcome-mark-in:
    duration: 480ms
    delay: 0ms
    fillMode: both
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
  welcome-mark-out:
    duration: 280ms
    delay: 0ms
    fillMode: both
    timingFunction: cubic-bezier(0.7, 0, 0.84, 0)
  welcome-sub-in:
    duration: 540ms
    delay: "var(--sub-d, 260ms)"
    fillMode: both
    timingFunction: cubic-bezier(0.16, 1, 0.3, 1)
  welcome-sub-out:
    duration: 280ms
    delay: 0ms
    fillMode: both
    timingFunction: cubic-bezier(0.7, 0, 0.84, 0)
  welcome-curtain-fade:
    duration: 240ms
    delay: 0ms
    timingFunction: cubic-bezier(0.22, 1, 0.36, 1)
  reduced-motion:
    rule: "@media (prefers-reduced-motion: reduce)"
    behavior: "Disable all transitions, animations, and smooth scrolling; force .welcome-mark, .welcome-letter, and .welcome-sub to opacity: 1, transform: none, filter: none."
```

## Voice & Content Strategy

- **语言风格：** 直接、克制、工程化，杜绝营销空话。
- **数字规范：** 所有统计计数、排名与时间戳必须使用 `Chakra Petch` 搭配 `tabular-nums` 并附带明确单位。
- **中文标点铁律：** 中文界面文案与规范正文严禁出现括号套括号，需要补充说明时改用逗号、破折号或拆句表达。

## Architectural Guardrails

1. **严禁外部 CDN 字体与脚本：** `Chakra Petch` 必须使用自托管 WOFF2（`500` / `600` / `700`）；`evotracker.cn` 强制 `script-src 'none'`，`pool.evotracker.cn` 强制 `script-src 'self'`。
2. **严禁圆角与阴影漂移：** 禁止在卡片、胶囊、抽屉或弹窗中引入大于 `0px` 的圆角或通用 `box-shadow` 投影。
3. **严禁未声明渐变：** 除 `.ops-team-plate` 队徽蒙版与暗罩外，其余表面一律保持纯色扁平填充。
4. **严禁深浅主题透明抽屉：** `.ops-shell`、`.ops-drawer-backdrop`、`.ops-modal-backdrop` 与 `.ops-mobile-drawer-backdrop` 必须在 `official` 与 `dark` 双主题下显式声明表面变量，防止挂载到 `body` 时出现透明穿透。
5. **严禁 PR 看板像素回退：** 后台 PR 看板列头与分割线必须保持锐利 `0px` 几何边界及 `--blue` / `--blue-hi` 规则。
6. **严禁中文括号套括号：** 中文文案、提示语与文档绝不允许出现双层嵌套括号，统一以逗号或破折号替代。
7. **严禁纯赛管看到 PR 看板切换器：** 仅具备研发权限的角色可见 PR 看板切换入口，纯赛管角色必须严格隐藏。

## Components

- [组件规范总览](design-system/components/index.html) — `.k` 与 `.w` 双平面交互对照索引
- [按钮 Button](design-system/components/button.html) — `.btn-primary`、`.btn-ghost`、`.btn-sm`、`.icon-btn`
- [卡片 Card](design-system/components/card.html) — `.need`、`.ecard.need`、`.ops-team-plate-card`、`.shot`
- [芯片与标签 Chip](design-system/components/chip.html) — `.tag`、`.pill`、`.badge`、`.chip`、`.plat-*`、`.ops-team-plate-chip`
- [导航与域页签 Tabs](design-system/components/tabs.html) — `.nav`、`.ops-domain-bar`、`.ops-domain-btn`
- [数据表格 Table](design-system/components/table.html) — `.coverage`、`.board`、`.sm`、`#pr-table`
- [欢迎幕布 Curtain](design-system/components/curtain.html) — `#welcome-curtain` 同色系逐字模糊浮现入场序列
