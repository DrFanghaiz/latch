# PRODUCT.md — Latch

## Product Truth
- **What it is**: A lightweight, zero-admin Windows 10/11 desktop utility that manages default file associations and guards them against silent hijacking by third-party installers and updates.
- **Core metaphor**: **Latch (锁扣)** — pin a file format onto your chosen application; see immediately when an intruder unlatches it; snap it back with one click.
- **Target user & context**: Windows 10/11 desktop users working in daylight or dark environments who just discovered a third-party app (e.g., WPS, music player, cloud drive) hijacked `.pptx`, `.mp4`, `.png`, etc., or who want quiet background tamper protection without disabling Windows `UCPD.sys`.
- **Mode**: Operate (desktop task utility).
- **Non-negotiable constraints**:
  - Preserve every existing backend capability (V0/V1 hash write, UCPD conservative fallback + deep links, built-in "日常办公" preset, multi-profile capture/merge/rename/import/export JSON & DISM XML, batch category apply, rollback snapshots + audit log, portable `.exe` registration, watchdog snooze/autostart/tray).
  - Zero SaaS sidebar template, zero nested-card pill soup, zero persistent theme chrome in primary workspace.
  - Native Windows clarity (`Segoe UI Variable` / `Cascadia Mono`), light & dark themes, responsive down to `880×580`.
