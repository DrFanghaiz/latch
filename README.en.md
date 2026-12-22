<div align="center">
  <img src="src/assets/app-icon.svg" alt="Latch Logo" width="76" height="76" />
  <h1>Latch</h1>
  <p><strong>Keep your Windows default apps latched where you want them.</strong></p>
  <p>A lightweight, zero-admin Windows 10 / 11 default file association manager &amp; tamper guardian built with Rust and Tauri v2.</p>

  <p>
    <a href="README.md">简体中文</a> · <strong>English</strong>
  </p>

  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/latest"><img src="https://img.shields.io/github/v/release/DrFanghaiz/latch?display_name=tag&style=flat-square&color=2A62C8&label=Release" alt="Release" /></a>
    <a href="https://github.com/DrFanghaiz/latch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DrFanghaiz/latch/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6?style=flat-square" alt="Windows 10 / 11" />
    <img src="https://img.shields.io/badge/Built%20with-Rust%20%2B%20Tauri%20v2-1f6feb?style=flat-square" alt="Rust + Tauri v2" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/DrFanghaiz/latch?style=flat-square&color=176e50" alt="GPLv3 License" /></a>
  </p>
</div>

<br />

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/defaults-light.png" />
    <img src="docs/screenshots/defaults-light.png" alt="Latch Main Workbench — App-grouped defaults and tamper banner" width="920" />
  </picture>
  <p><sub>Compact app-grouped workbench with live tamper alerts, one-click restore, and adaptive Light / Dark themes</sub></p>
</div>

---

## Why Latch?

On Windows, third-party installers and updates frequently hijack file associations like `.pptx`, `.mp4`, `.png`, or `.zip` without asking. Fixing them through Windows Settings means hunting through extensions one by one, while older utilities either break on Windows 11 24H2+'s `UserChoiceLatest` hash rotation or disable OS security drivers.

**Latch** takes a clean, conservative, user-space approach:
- **Clarity at a glance**: Extensions are grouped by application in a compact 2-column layout.
- **Fast recovery**: Single-extension switching, category-level batch switching, and one-click full profile restore.
- **Always-on guard**: Zero-polling registry monitoring with per-rule `Notify`, `Auto Restore` (with anti-ping-pong circuit breaker), or `Record Only` policies.

---

## Key Features

| Feature | Details |
| :--- | :--- |
| **Dual-Generation Hash Engine** | Native support for both legacy `UserChoice` (V0) and Windows 11 24H2+ `UserChoiceLatest` (V1) hashes with read-back verification and zero administrator privileges. |
| **Profiles & Built-in Preset** | Capture, merge-update, import/export JSON profiles or standard Microsoft DISM XML; includes a smart local-app-aware Office preset for quick onboarding. |
| **Category Batch Switching** | Aggregates handlers by executable / UWP package family across Documents, Images, Video, Audio, Archives, Code, and Web, mapping each extension to its exact ProgId. |
| **Portable `.exe` Registration** | Register standalone green apps under `HKCU\Software\Classes\Latch.Custom.*` without admin rights, apply immediately, and cleanly remove all `OpenWithProgids` entries on unregister. |
| **Automatic Rollback Snapshots** | Saves pre-change state before every single switch, batch apply, or profile restore—including cleanly reverting extensions that were previously unset. |
| **Ultra-Light Tray Guardian** | Uses Win32 `RegNotifyChangeKeyValue` (zero CPU polling). Closing the window destroys the WebView2 process, keeping only the pure-Rust tray & watcher alive, with single-instance focus, startup check, and 15-minute snooze. |

---

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/profiles-light.png" alt="Profiles and Tamper Guard" />
      <p align="center"><sub><strong>Profile Guard &amp; Diff</strong>: Drifted rules float to the top with inline restore and per-extension rule editing</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/batch-light.png" alt="Category Batch Apply" />
      <p align="center"><sub><strong>Category Batch Switch</strong>: Switch an entire category to one app while keeping profile expectations in sync</sub></p>
    </td>
  </tr>
</table>

---

## Download & Install

Grab the latest Windows 10 / 11 (x64) release from **[GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest)**:

| Package | Example Filename | Best For |
| :--- | :--- | :--- |
| **Portable `.exe`** | `Latch-v0.1.0-x64-portable.exe` | ~8 MB single binary, zero installation, drop anywhere and run. |
| **NSIS Installer (Recommended)** | `Latch_0.1.0_x64-setup.exe` | Per-user install (no UAC prompt), Start Menu shortcut, reliable Windows 11 Toast notifications, clean uninstall. |
| **MSI Installer** | `Latch_0.1.0_x64_en-US.msi` | Standard Windows Installer package for scripted or enterprise rollout. |

> **SmartScreen Note**: Early open-source releases are not yet Authenticode-signed. Every release includes `SHA256SUMS.txt` and is built transparently via [GitHub Actions](.github/workflows/release.yml).

---

## Security & Conservative UCPD Policy

- **No UCPD bypass**: Latch never disables, tampers with, or bypasses Microsoft's `UCPD.sys` kernel driver. Standard extensions write directly in `HKCU`; UCPD-protected targets (such as `.pdf`, `http`/`https`, and protected Office formats on recent Win11 builds) gracefully fall back to targeted `ms-settings:defaultapps` deep links without corrupting existing registry state.
- **Zero admin required**: All registry writes, portable registrations, and autostart entries live strictly in `HKCU`.
- **100% local & zero telemetry**: No network calls, no analytics. Profiles, snapshots, and audit logs are stored as plain JSON in `%LOCALAPPDATA%\Latch`.

---

## Development & CLI

Requirements: Windows 10 / 11, Node.js 20+, `pnpm` 9+, Rust `stable` (managed automatically via `rust-toolchain.toml`).

```bash
pnpm install
pnpm tauri dev          # Hot-reload desktop dev mode
pnpm build              # Typecheck & bundle frontend
cargo test --workspace  # Run Rust unit tests
cargo run -p das-cli -- self-test  # Harmless synthetic E2E verification
pnpm build:exe          # Build standalone portable latch.exe
pnpm tauri build        # Build NSIS & MSI installers
```

---

## License & Acknowledgments

- Licensed under the **[GNU General Public License v3.0 (GPLv3)](LICENSE)**.
- For closed-source commercial integration or separate commercial licensing, please contact the author.
- Windows 11 `UserChoiceLatest` (V1) hash implementation references the open-source research in [`cssxn/UserChoiceLatestHash`](https://github.com/cssxn/UserChoiceLatestHash) (MIT License).
