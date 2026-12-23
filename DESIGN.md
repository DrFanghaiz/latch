---
name: Latch
description: Pure neutral & single slate-cobalt Windows desktop utility for managing default apps and restoring hijacked associations with one click.
colors:
  neutral-canvas: "#f5f6f8"
  pure-surface: "#ffffff"
  neutral-subtle: "#eef0f4"
  seg-track-light: "#eceef2"
  ink-primary: "#111318"
  ink-secondary: "#4b5260"
  ink-muted: "#5f6776"
  slate-cobalt: "#245bdb"
  slate-cobalt-hover: "#1d4ec4"
  slate-cobalt-soft: "#edf2fe"
  slate-cobalt-surface: "#f6f9ff"
  slate-cobalt-ink: "#1e4ec0"
  crimson-alert: "#c62828"
  crimson-dot: "#dc2626"
  crimson-wash: "#fef2f2"
  dark-canvas: "#111214"
  dark-topbar: "#16171a"
  dark-surface: "#191b1f"
  dark-subtle: "#22252b"
  dark-elevated: "#202228"
  seg-track-dark: "#101114"
  seg-thumb-dark: "#2a2d35"
  dark-ink-primary: "#f3f4f6"
  dark-ink-secondary: "#a0a6b2"
  dark-ink-muted: "#9097a5"
  slate-cobalt-dark: "#2f65d8"
  slate-cobalt-dark-soft: "#1a263e"
  slate-cobalt-dark-ink: "#8eb6ff"
  crimson-dark: "#f87171"
  crimson-dark-wash: "#2a1a1d"
typography:
  topbar-title:
    fontFamily: "Segoe UI Variable Text, Segoe UI, PingFang SC, Microsoft YaHei UI, system-ui, -apple-system, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "-0.015em"
  section-heading:
    fontFamily: "Segoe UI Variable Text, Segoe UI, PingFang SC, Microsoft YaHei UI, system-ui, -apple-system, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "-0.005em"
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, PingFang SC, Microsoft YaHei UI, system-ui, -apple-system, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Segoe UI Variable Text, Segoe UI, PingFang SC, Microsoft YaHei UI, system-ui, -apple-system, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
  format-key:
    fontFamily: "Cascadia Mono, Consolas, ui-monospace, SFMono-Regular, monospace"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1
rounded:
  xs: "5px"
  sm: "6px"
  control: "7px"
  md: "8px"
  lg: "11px"
  xl: "14px"
  full: "999px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "14px"
  lg: "20px"
  xl: "28px"
components:
  button-primary:
    backgroundColor: "{colors.slate-cobalt}"
    textColor: "{colors.pure-surface}"
    rounded: "{rounded.md}"
    height: "31px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.slate-cobalt-hover}"
  button-secondary:
    backgroundColor: "{colors.pure-surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.md}"
    height: "31px"
    padding: "0 12px"
  format-key-protected:
    backgroundColor: "{colors.pure-surface}"
    textColor: "{colors.ink-primary}"
    typography: "{typography.format-key}"
    rounded: "{rounded.sm}"
    height: "27px"
    padding: "0 8px"
  format-key-modified:
    backgroundColor: "{colors.crimson-wash}"
    textColor: "{colors.crimson-alert}"
    typography: "{typography.format-key}"
    rounded: "{rounded.sm}"
    height: "27px"
    padding: "0 8px"
  recovery-panel:
    backgroundColor: "{colors.pure-surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.lg}"
    padding: "11px 16px"
  inspector-sheet:
    backgroundColor: "{colors.pure-surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.xl}"
    width: "440px"
---

# Design System: Latch

## Overview

**Creative North Star: "Pure Neutral & Single Slate-Cobalt Precision"**

Latch is a lightweight Windows 10/11 desktop utility for managing default file associations and restoring them with one click whenever another installer silently hijacks them. Because real Windows application icons already carry saturated colors across every row, the UI chrome itself stays pure, calm, and cohesive: crisp cool-neutral surfaces (`#f5f6f8` / `#ffffff`) in light mode, pure Apple/Grok-style charcoal-black surfaces (`#111214` / `#191b1f`) in dark mode, and one master Slate-Cobalt accent (`#245bdb` / `#2f65d8`) deriving every primary CTA, active tab, hover state, onboarding wash, and protected indicator.

**Key Characteristics:**
- Single-canvas desktop shell with a `54px` crisp command bar where every tool (`批量修改`, `历史`, `便携软件`, `设置`) carries a clear plain-Chinese label.
- Zero private jargon: plain user terms (`我的配置`, `一键恢复全部`, `保留当前`, `默认打开方式`, `防篡改保护`) replace opaque metaphors.
- First-time two-step onboarding card (`① 点击扩展名改默认 → ② 保存当前配置`) gives immediate guidance on cold start without cluttering daily use.
- Pure neutral recovery card (no glaring pink/brown alert walls) with fixed column tracks aligning extensions, modified apps, arrows, owners, and action buttons.
- Right-side inspector leads with the user's primary intent—**Default App Switcher first**, **Anti-Tamper Protection second**.

## Colors

Pure neutral surfaces eliminate warm yellowing and muddy dark tints, letting a single Slate-Cobalt hue unify the entire workspace while reserving restrained crimson strictly for modified items.

### Primary (Master Accent Family)
- **Slate Cobalt** (`#245bdb` light / `#2f65d8` dark, hover `#1d4ec4` / `#3b72e6`): Primary actions (`一键恢复全部`, `保存当前配置`), active tab underline, focused rings, and protected format micro-dots.
- **Cobalt Soft & Surface** (`#edf2fe` / `#f6f9ff` / `#1e4ec0` light; `#1a263e` / `#161f31` / `#8eb6ff` dark): Hover keycaps, active candidate rows, soft `恢复` buttons, and the cold-start 2-step guide card.

### Restrained Alert
- **Crimson Modified** (`#c62828` light / `#f87171` dark; wash `#fef2f2` / `#2a1a1d`): Appears exclusively on modified format keycaps, the small status dot in the recovery card header, and destructive delete actions—never as a full-panel pink/maroon background wall.

### Neutral
- **Light Mode**: `#f5f6f8` canvas, `#ffffff` topbar/ledger/sheets, `#eef0f4` subtle fills, `#eceef2` recessed segmented track, `#111318` / `#4b5260` / `#5f6776` ink.
- **Dark Mode**: `#111214` canvas, `#16171a` topbar, `#191b1f` ledger/sheets, `#22252b` subtle fills, `#202228` opaque popovers, `#101114` recessed segmented track, `#2a2d35` raised segmented thumb, `#f3f4f6` / `#a0a6b2` / `#9097a5` ink.

### Named Rules
**The Single-Hue Calm Ledger Rule.** Normal protected formats share one quiet Slate-Cobalt `4.5px` dot rather than multi-color green/blue/amber dot-and-shield noise, keeping real app icons visually legible.

**The Pure Surface Recovery Rule.** Modified-item recovery panels sit on pure white (`#ffffff`) or neutral charcoal (`#191b1f`) surfaces with crisp borders—never full-bleed pink or muddy brown alert washes.

## Typography

**UI Sans:** `"Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif` — strictly standard `400 / 500 / 600` weights so Windows CJK (`Microsoft YaHei UI`) and Latin (`Segoe UI Variable`) maintain identical visual weight.
**Format Mono:** `"Cascadia Mono", "Consolas", ui-monospace, SFMono-Regular, monospace` — used strictly for extensions, executable filenames, timestamps, and tabular counts.

## Layout

Full-viewport vertical shell (`100vh × 100vw`) with a `54px` command bar (all interactive controls unified at `30px` height) and an independently scrolling workspace centered at `max-width: 1080px` (`28px` horizontal padding; `18px` at `<=960px`; `16px` at `<=820px`). Optical negative margins align the profile switcher, recovery/onboarding panel, category tabs, and ledger headings onto one straight left edge. Minimum supported window: `880 × 580`.

## Elevation & Depth

Primary content relies on crisp surface stepping (`#f5f6f8` → `#ffffff` / `#111214` → `#191b1f`), `1px` hairlines, and a whisper-quiet ledger shadow (`0 1px 2px`). Segmented controls use recessed tracks (`#eceef2` / `#101114`) with lifted thumbs (`#ffffff` / `#2a2d35`) in both themes. Floating popovers are 100% opaque (`#ffffff` / `#202228`).

## Shapes

Controlled radii: `6px` format keycaps and segmented thumbs, `7px` topbar controls, `8px` standard buttons and inputs, `11px` ledger containers/panels/popovers, `14px` floating sheets and modals.

## Components

- **Top Command Bar (`.lt-topbar`)**: Left cluster (`我的配置` switcher + status); right cluster (`搜索` + `批量修改` | `历史` `便携软件` `设置` | `刷新`).
- **2-Step Onboarding Card (`.lt-guide`)**: Cobalt-tinted cold-start card pairing numbered steps with `套用「日常办公」推荐` and `保存当前配置`.
- **Recovery Panel (`.lt-stage`)**: Collapsible pure-surface card with aligned columns (`extension | intruder | → | expected owner | 恢复 / 保留当前`) and Cobalt `一键恢复全部`.
- **App × Format Ledger (`.lt-ledger` + `.lt-key`)**: 2-column flat grid (`168px` app column) with `27px` monospace keycaps lighting up in Cobalt Soft on hover.
- **Unified Format Inspector (`LatchInspector`)**: Floating `440px` sheet ordered by user priority: optional recovery banner → **Zone 1: 默认打开方式** → **Zone 2: 防篡改保护**.

## Do's and Don'ts

### Do:
- **Do** keep all surfaces pure neutral (`#f5f6f8`/`#ffffff` light, `#111214`/`#191b1f` dark) and unify interactive accents under one Slate-Cobalt family.
- **Do** give toolbar buttons explicit plain-Chinese labels and lead the inspector with the Default App Switcher.
- **Do** verify every foreground/background pair mathematically against WCAG AA (all 28 core pairs ≥ 4.99:1).

### Don't:
- **Don't** paint warm beige backgrounds, full-bleed pink/maroon alert boxes, or rainbow green/blue/amber indicator clutter across normal rows.
- **Don't** expose internal metaphors (`锁扣`, `脱扣`, `扣回`) or driver acronyms (`UCPD`) in primary user workflows.
