<div align="center">
  <img src="src/assets/app-icon.svg" alt="Latch Logo" width="76" height="76" />
  <h1>Latch</h1>
  <p><strong>Keep your Windows default apps latched where you want them.</strong></p>
  <p>A lightweight, zero-admin Windows 10 / 11 default file association manager &amp; tamper guardian built with Rust and Tauri v2.</p>

  <p>
    <a href="README.md">简体中文</a> · <strong>English</strong>
  </p>

  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/latest"><img src="https://img.shields.io/github/v/release/DrFanghaiz/latch?display_name=tag&style=flat-square&color=245BDB&label=Release" alt="Release" /></a>
    <a href="https://github.com/DrFanghaiz/latch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DrFanghaiz/latch/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6?style=flat-square" alt="Windows 10 / 11" />
    <img src="https://img.shields.io/badge/Built%20with-Rust%20%2B%20Tauri%20v2-1f6feb?style=flat-square" alt="Rust + Tauri v2" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/DrFanghaiz/latch?style=flat-square&color=156a4d" alt="GPLv3 License" /></a>
  </p>
</div>

<br />

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/defaults-light.png" />
    <img src="docs/screenshots/defaults-light.png" alt="Latch Single-Canvas Workbench — App-grouped defaults and tamper restore" width="920" />
  </picture>
  <p><sub>Single-canvas app-grouped workbench with live tamper alerts, dry-run selective restore, and adaptive Light / Dark themes</sub></p>
</div>

---

## Why Latch?

On Windows, third-party installers and silent updates frequently hijack file associations like `.pptx`, `.mp4`, `.png`, or `.zip` without asking. Fixing them through Windows Settings means hunting through extensions one by one, while older utilities either break on Windows 11 24H2+'s `UserChoiceLatest` hash rotation or recklessly disable OS security drivers.

**Latch** takes a clean, conservative, user-space approach:
- **Clarity at a glance**: Extensions are grouped by app in a clean single-canvas ledger, with drag-and-drop file inspection and arbitrary custom extension / URI protocol lookup.
- **Fast recovery**: Single-extension switching, per-app bulk replace / category takeover, dry-run selective restore preview, and tray-menu profile switching.
- **Unobtrusive guard**: Zero-polling registry monitoring, a compact `284×56px` Windows 11 Acrylic floating alert pill, step-by-step UCPD confirmation wizard, and hijack culprit analytics with live process/update clues.

---

## Key Features

| Feature | Details |
| :--- | :--- |
| **Dual-Generation Hash Engine** | Native support for both legacy `UserChoice` (V0) and Windows 11 24H2+ `UserChoiceLatest` (V1) hashes with read-back verification and zero administrator privileges. |
| **Frosted Floating Alert Pill** | Compact `284×56px` native Windows 11 Acrylic bottom-right HUD pill when tampering is detected — one-click **Restore** or **Keep** without relying on unreliable portable-mode system toasts. |
| **UCPD Continuous Confirmation Wizard** | Guides you through multiple OS-protected formats (`X / N completed`), jumping straight to each app's `ms-settings:defaultapps` page and auto-advancing as soon as Windows applies the change. |
| **Hijack Culprit Stats & Source Clues** | Logs structured before/after apps plus lightweight user-mode running-process and binary-update clues, with a clickable culprit leaderboard that filters the audit timeline. |
| **Drag & Drop + Custom Extensions** | Drop any file onto Latch to inspect and switch its extension immediately, drop an `.exe` to prefill portable registration, or search any unlisted extension / protocol (`.toml`, `.epub`, `.dwg`, etc.). |
| **Per-App Bulk Replace, Takeover & Guard** | Click any app to migrate all of its extensions to another app, claim an entire category, or apply one-click app-level tamper protection; review checkboxes before full restore, backed by automatic snapshots. |
| **Profile Diff-Merge, Presets & Sync** | Preview New / Replaced / Unchanged diffs before merging imported JSON profiles; includes 3 local-app-aware presets (Office, Developer, Media & Reading), hot-switchable OneDrive sync folder, portable `data/` mode, and a missing-app replacement wizard. |
| **Stale Open-With Cleanup (`HKCU`)** | Pure user-mode scanner finds dead "Open With" and `Applications` entries left by uninstalled apps (safely skipping active defaults, unplugged drives, and UNC paths) with automatic JSON backup before removal. |
| **Bilingual UI & Ultra-Light Tray** | Built-in **English / 简体中文** switching (auto-detect or manual toggle in Settings); closing the window frees frontend memory while keeping only the pure-Rust tray & watcher alive, with right-click profile switching. |

---

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/records-light.png" alt="Hijack culprit stats and source clues" />
      <p align="center"><sub><strong>Hijack Leaderboard &amp; Source Clues</strong>: Spot repeat offenders at a glance with running-process / update clues and one-click filtering</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/alert-light.png" alt="Compact Windows 11 Acrylic floating alert pill" />
      <p align="center"><sub><strong>Compact Acrylic Alert Pill (284×56px)</strong>: Native Win11 translucent frosted glass for 1-second restore or keep</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/defaults-dark.png" alt="Dark mode single-canvas workbench" width="840" />
      <p align="center"><sub><strong>Dark Mode</strong>: Pure neutral charcoal surfaces paired with a single cobalt accent, CI-verified against WCAG AA contrast guardrails</sub></p>
    </td>
  </tr>
</table>

---

## Download & Install

Grab the latest Windows 10 / 11 (x64) release from **[GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest)**:

| Package | Example Filename | Best For |
| :--- | :--- | :--- |
| **Portable `.exe`** | `Latch-v0.5.0-x64-portable.exe` | ~8.9 MB single binary, zero installation; create a `data/` folder beside it for full portable storage mode and native floating alerts. |
| **NSIS Installer (Recommended)** | `Latch_0.5.0_x64-setup.exe` | Per-user install (no UAC prompt), Start Menu shortcut, bilingual wizard, clean uninstall. |
| **MSI Installer** | `Latch_0.5.0_x64_en-US.msi` | Standard Windows Installer package for scripted or enterprise rollout. |

> **SmartScreen Note**: Open-source releases are not yet Authenticode-signed. Every release includes `SHA256SUMS.txt` and is built transparently via [GitHub Actions](.github/workflows/release.yml).

---

## Security & Conservative UCPD Policy

- **No UCPD bypass**: Latch never disables, tampers with, or bypasses Microsoft's `UCPD.sys` kernel driver. Standard extensions write directly in `HKCU`; UCPD-protected targets gracefully guide you through targeted `ms-settings:defaultapps` deep links without corrupting existing registry state.
- **Zero admin required**: All registry writes, portable registrations, and autostart entries live strictly in `HKCU`.
- **Offline by default & zero telemetry**: No background network calls or analytics. Profiles, snapshots, and audit logs are stored as plain JSON in `%LOCALAPPDATA%\Latch` (or your custom sync / portable `data/` directory). The Settings "Check for Updates" button is strictly manual and read-only.

---

## Development & CLI

Requirements: Windows 10 / 11, Node.js 20+, `pnpm` 9+, Rust `stable` (managed automatically via `rust-toolchain.toml`).

```bash
pnpm install
pnpm tauri dev                    # Hot-reload desktop dev mode
pnpm verify                       # UI guardrails + tsc + Vite build + Rust unit tests
cargo run -p das-cli -- self-test # Harmless synthetic E2E verification
pnpm build:exe                    # Build standalone portable latch.exe
pnpm tauri build                  # Build NSIS & MSI installers
```

---

## License & Acknowledgments

- Licensed under the **[GNU General Public License v3.0 (GPLv3)](LICENSE)**.
- For closed-source commercial integration or separate commercial licensing, please contact the author.
- Windows 11 `UserChoiceLatest` (V1) hash implementation references the open-source research in [`cssxn/UserChoiceLatestHash`](https://github.com/cssxn/UserChoiceLatestHash) (MIT License).
