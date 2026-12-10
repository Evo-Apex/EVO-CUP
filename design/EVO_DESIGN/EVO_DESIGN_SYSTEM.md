---
name: "Evo Tracker — Tri-Plane Flat & 0.571 Cut Architecture"
description: "Unified design system for Evo Tracker across Official Marketing (evotracker.cn), Community Asset Pool (pool.evotracker.cn), and Unified Backstage (evo.akare.space). Built on alternating #0A0B0D / #FFFFFF / #0F47C4 solid planes, strict 0px radius, zero drop shadows, and the 0.571 (64/112) diagonal cut motif."
---

> Chinese Mirror: [中文版](EVO_DESIGN_SYSTEM.zh-CN.md)

## Overview

Evo Tracker unifies three distinct product surfaces under a single **Tri-Plane Flat & 0.571 Cut Architecture** anchored in Pure Obsidian (`#0A0B0D`), Paper White (`#FFFFFF`), and Evo Cobalt (`#0F47C4`, darkened from `#005CF9` on 2026-11-26 for WCAG AA+ contrast), paired with Luminous Cobalt (`#6B98F2`) for dark-plane highlights.

- **Brand Personality:** Precision, high-contrast, zero-bloat, broadcast-ready.
- **Color Restraint Iron Rule:** **Blue is reserved strictly for what you click and what you remember**—primary CTAs, active selections, focus rings, key metrics, top-3 leaderboard ranks, and gap-urgency heatmaps.
- **The `0.571` Cut Motif:** Derived from the right-end bevel slope (`64 / 112 = 0.571`, ~`29.74°`) of the three horizontal bars in the Evo `E` icon (`viewBox="256 240 512 544"`).
- **Zero Ornamentation:** Strict `0px` border-radius, zero drop shadows, and zero generic gradients across all surfaces, with one controlled exception for `.ops-team-plate`.

## Surface Matrix

| Surface | Domain | Max Width | Header Height | Base Scale | Plane & Theme Strategy | Runtime & Motion |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Official Marketing** | `evotracker.cn` | `1200px` | `64px` | `16px / 1.75` | Alternating `.k` / `.w` / `.b` full-bleed solid planes; `136px` section rhythm | Zero JS (`script-src 'none'`); CSS scroll-driven animations |
| **Community Asset Pool** | `pool.evotracker.cn` | `1200px` | `64px` | `16px / 1.75` | Alternating `.k` / `.w` + `--k2` / `--w2` sub-planes; 4-tier blue gap & heat scale | Self-hosted `Chakra Petch` WOFF2; `script-src 'self'` |
| **Unified Backstage** | `evo.akare.space` | `1840px` | `60px` (`46px` mobile) | `13.5px / 1.55` | Dual-theme parity (`official` hybrid vs `dark` `#0A0B0D`); Plan A 4-domain two-tier bar | WCAG AA+ semantic tokens, `.ops-team-plate`, `#welcome-curtain` |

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

Self-hosted **Chakra Petch** (`500`, `600`, `700` WOFF2 with `font-variant-numeric: tabular-nums`) handles all Latin headings, brand marks, indices, and counters. System CJK sans-serif (`Microsoft YaHei UI`, `Microsoft YaHei`, `PingFang SC`, `Noto Sans CJK SC`, `system-ui`, `sans-serif`) renders Chinese copy, paired with `Cascadia Mono` / `Consolas` for monospace tokens.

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

Marketing and Pool surfaces use a `1200px` centered container with generous vertical section cadence (`136px` on Official Marketing, `96px` on Pool). Unified Backstage expands to `1840px` (`24px` side padding) with a sticky `60px` header (`46px` single-row merged on mobile) and a `40px` primary domain bar (`ops-domain-bar`).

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

- **Zero Drop Shadow:** Global `box-shadow: none`. Spatial hierarchy relies exclusively on alternating plane contrast (`.k` / `.w` / `--plane` / `--plane-hi`), `1px` hairline borders (`--line`, `--line-strong`), and `3px` left accent bars (`border-left: 3px solid var(--blue)`).
- **Sticky Header Signal:** `.top` uses CSS `container-type: scroll-state` (`@container evo-topbar scroll-state(stuck: top)`) to shift its bottom hairline from `--line` to `--blue-hi` when pinned.
- **Controlled Exception — `.ops-team-plate`:** The broadcast-grade esports team crest plate is the **only** component permitted to use `linear-gradient` masks, dark scrims, and `text-shadow` legibility halos. Its surface is permanently locked to `#10141E` (dark) or `#141926` (light) with `#FFFFFF` foreground text so white-ink team crests (e.g., DreamFire, Team Liquid) remain crisp in both `official` and `dark` themes.

## Shapes

Strict `0px` corner radius across all interactive and structural primitives (`button`, `input`, `select`, `textarea`, cards, badges, modals, drawers, and tables). Angular identity is expressed solely through the `0.571` (`64 / 112`) diagonal cut.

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

Primary interactions use `--ease: cubic-bezier(0.22, 1, 0.36, 1)` for crisp deceleration. The `#welcome-curtain` defaults elements to their settled visible state, opts into asymmetric entrance (`cubic-bezier(0.16, 1, 0.3, 1)` with `blur(5px) → 0`) and exit (`cubic-bezier(0.7, 0, 0.84, 0)`) inside `@media (prefers-reduced-motion: no-preference)` with `animation-fill-mode: both` so delayed letters never snap back during phase switches, and waits for the last letter exit to finish before fading the backdrop.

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

- **Tone:** Direct, factual, zero-fluff engineering and tournament operations language.
- **Numeric Discipline:** All counts, ranks, and timestamps render in `Chakra Petch` with `tabular-nums` and explicit units.
- **Chinese Copy Hygiene:** Strictly avoid nested parentheses in Chinese UI strings and documentation; separate qualifiers with commas or dashes.

## Architectural Guardrails

1. **Zero External CDN Dependencies:** `Chakra Petch` must be served as self-hosted WOFF2 (`500`/`600`/`700`). `evotracker.cn` enforces `script-src 'none'`; `pool.evotracker.cn` enforces `script-src 'self'`.
2. **Zero Radius & Shadow Drift:** Never introduce `border-radius > 0` or general `box-shadow` elevations on cards, pills, drawers, or modals.
3. **Zero Undeclared Gradients:** Only `.ops-team-plate` may use `linear-gradient` masks and dark scrims; all other planes remain solid flat fills.
4. **No Transparent Overlays Across Themes:** `.ops-shell`, `.ops-drawer-backdrop`, `.ops-modal-backdrop`, and `.ops-mobile-drawer-backdrop` must explicitly declare surface tokens for both `official` and `dark` themes so `body`-mounted overlays never bleed through.
5. **No Pixel Regression on PR Kanban:** Backstage PR Kanban columns and table rules must preserve crisp `0px` geometry and `--blue` / `--blue-hi` borders.
6. **No Nested Parentheses in Chinese Copy:** Never write `（...（...））` in Chinese labels, tooltips, or specs.
7. **Role-Gated PR Board Switcher:** Pure tournament-ops roles must never see or mount the PR Kanban board switcher.

## Components

- [Component Gallery Index](design-system/components/index.html) — Interactive reference across `.k` and `.w` planes
- [Button](design-system/components/button.html) — `.btn-primary`, `.btn-ghost`, `.btn-sm`, `.icon-btn`
- [Card](design-system/components/card.html) — `.need`, `.ecard.need`, `.ops-team-plate-card`, `.shot`
- [Chip](design-system/components/chip.html) — `.tag`, `.pill`, `.badge`, `.chip`, `.plat-*`, `.ops-team-plate-chip`
- [Tabs](design-system/components/tabs.html) — `.nav`, `.ops-domain-bar`, `.ops-domain-btn`
- [Table](design-system/components/table.html) — `.coverage`, `.board`, `.sm`, `#pr-table`
- [Curtain](design-system/components/curtain.html) — `#welcome-curtain` per-letter blur-reveal welcome sequence
