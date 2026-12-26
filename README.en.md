<div align="center">
  <img src="src/assets/app-icon.svg" alt="" width="72" height="72" />
  <h1>Latch</h1>
  <p><strong>Manage Windows default apps and put your own choices back when they change.</strong></p>
  <p><a href="README.md">简体中文</a> · <strong>English</strong></p>
  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/latest"><img src="https://img.shields.io/github/v/release/DrFanghaiz/latch?display_name=tag&amp;style=flat-square&amp;color=245bdb&amp;label=Release" alt="Latest release" /></a>
    <a href="https://github.com/DrFanghaiz/latch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DrFanghaiz/latch/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20%C2%B7%20x64-0078d6?style=flat-square" alt="Windows 10 / 11 x64" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-156a4d?style=flat-square" alt="GPLv3" /></a>
  </p>
  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64-setup.exe"><strong>Download the Windows installer</strong></a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch-v0.6.0-x64-portable.exe">Portable EXE</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64_en-US.msi">MSI</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/tag/v0.6.0">What’s new in v0.6.0</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark-en.png" />
    <img src="docs/screenshots/defaults-light-en.png" width="960" alt="Compare the current Windows apps for MP4, PNG and PPTX with the apps saved in a profile" />
  </picture>
  <p><sub>Screenshots use sample data. The apps you see depend on what is installed.</sub></p>
</div>

## Start with the defaults you want

1. **Already opening in the wrong app?** Drop a file onto Latch, or search for an extension such as `.docx` or `.mp4`. Click the format to choose an app. You can also change several formats by app or category.
2. **Happy with your defaults?** Choose **Save defaults** and select the formats to keep. **Presets** offers Daily Office, Developer, and Media & Reading based on the apps on your PC. Saving a preset creates notification rules and leaves Windows defaults alone.
3. **Choose what should happen next time.** Activate your profile and check **Settings → Protection & alerts → Background protection**. Each format can notify you, automatically switch back, or just log changes. Start with notifications if you want to review each change.

## Which action should I use?

Suppose your profile says **PotPlayer** for `.mp4` files, but Windows now opens them in **QQ Music**.

| What you want | Action | What changes |
| --- | --- | --- |
| Go back to PotPlayer | **Use saved app** | Windows uses your saved choice for `.mp4`. The profile stays the same. |
| Keep QQ Music from now on | **Save current to profile** | Latch saves QQ Music in your profile. Windows stays as it is. |
| Fix several defaults | **Apply profile…** in the main window | Review the differences and select the formats you want to change. |
| Go back to a specific point in time | **History → Snapshots → Compare & restore…** | Pick a dated backup and restore selected formats. Your profile stays the same. |

<p align="center"><img src="docs/screenshots/restore-light-en.png" width="560" alt="Only MP4 is selected for restoration. PNG needs review." /></p>

If some changes are still pending, open **Pending**. You can retry failed items, choose a replacement for a missing app, or finish a change in Windows Settings. Return to Latch to check the result. Latch leaves Windows protection in place.

> Check your auto-restore rules before restoring a backup. If a rule conflicts with the backup, it may switch the app back again. Pause protection first if needed.

## Two more changes in v0.6.0

- **Undo cleanup.** Go to **History → Cleanup** and choose **Undo cleanup**. Latch restores removed *Open with* entries for the current user and skips entries that already exist. This does not reinstall apps. Older summary-only records lack the original data needed to undo a cleanup.
- **Inspect a change.** In **History → Log**, filter by app or format and expand **Evidence**. Check when and how the change was detected and which program was in use. A matching process name or recent file modification alone cannot tell you who changed a default.

<details>
<summary>See an example from the change log</summary>

<p><img src="docs/screenshots/records-light-en.png" width="472" alt="Detection time and program details for a change to the PPTX default" /></p>

</details>

## Download and upgrade

For Windows 10 and 11 on x64. The [EXE installer](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64-setup.exe) installs for the current user. You can also run the [portable EXE](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch-v0.6.0-x64-portable.exe) directly or download the [MSI](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64_en-US.msi) for Windows Installer. Quit Latch from the system tray before upgrading. If you use the portable edition, replace the executable and keep your `data` folder.

This release is unsigned. Download it from [GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest). To check your download, run this command in PowerShell from the download folder and compare the result with the matching line in [SHA256SUMS.txt](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/SHA256SUMS.txt).

```powershell
Get-FileHash .\Latch_0.6.0_x64-setup.exe -Algorithm SHA256
```

### Where does Latch store my data?

- The default location is `%LOCALAPPDATA%\Latch`. For portable storage, create a `data` folder next to the executable before starting Latch.
- Export profiles as JSON and preview differences before merging or saving a separate profile on another PC. Switching data folders copies only missing profiles. History and backups stay in the original folder.
- Managing defaults and watching for changes work offline. Clicking **Check** in Settings queries GitHub for the latest release.

## Development

The interface uses React and TypeScript. The desktop app uses Tauri 2 and Rust. On Windows, install Node.js 20+, pnpm 9+, stable Rust, Visual Studio C++ Build Tools and WebView2.

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev     # Run the development build
pnpm verify        # UI checks, frontend build and Rust tests
pnpm build:exe     # Standalone executable with embedded frontend
pnpm tauri build   # EXE and MSI installers
```

Find the executable at `target/release/latch.exe` and the installers under `target/release/bundle/`. Use an isolated data directory for testing to keep your everyday settings intact.

[Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md) · [Architecture and verification](docs/HEALTH_CHECK.md) · [Issues](https://github.com/DrFanghaiz/latch/issues) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## License and acknowledgments

Latch is licensed under [GNU GPLv3](LICENSE). Contact the maintainer for separate commercial licensing. Thanks to [cssxn/UserChoiceLatestHash](https://github.com/cssxn/UserChoiceLatestHash) (MIT) for the technical reference.
