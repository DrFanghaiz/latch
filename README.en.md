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
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch_0.8.0_x64-setup.exe"><strong>Download the Windows installer</strong></a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch-v0.8.0-x64-portable.exe">Portable EXE</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch_0.8.0_x64_en-US.msi">MSI</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/tag/v0.8.0">What’s new in v0.8.0</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark-en.png" />
    <img src="docs/screenshots/defaults-light-en.png" width="960" alt="Compare defaults by app and restore DOCX and PPTX together from the WPS Office group" />
  </picture>
  <p><sub>Screenshots use sample data. The apps you see depend on what is installed.</sub></p>
</div>

## Get started

- **Your defaults changed before you saved a profile.** Choose **Check defaults**. Review the available apps on your PC, select the formats you want to manage, then choose **Save & activate**. Your new profile starts in notification mode. You get a separate review before Latch changes any Windows defaults.
- **Your defaults are already right.** Choose **Save defaults** to save all scanned formats or the selected category. **Presets** also offers Daily Office, Developer, and Media & Reading.
- **You want to change one format.** Drop a file into Latch or search for an extension such as `.docx` or `.mp4`. Click the format to choose an app. Click an app name or **Batch** to handle several formats at once.

<p align="center">
  <img src="docs/screenshots/check-light-en.png" width="648" alt="Default app check with DOCX and MP4 selected and PPTX left unchecked" /><br />
  <sub>Suggestions depend on installed apps. A difference alone cannot tell you whether another program changed your defaults.</sub>
</p>

## Which action should I use?

Suppose your profile says **PotPlayer** for `.mp4` files, but Windows now opens them in **QQ Music**.

| What you want | Action | What changes |
| --- | --- | --- |
| Go back to PotPlayer | **Use saved app** | Windows uses the saved app. Your profile stays the same. |
| Keep QQ Music from now on | **Save current to profile** | Latch saves QQ Music in the profile. Windows stays as it is. |
| Try a different player temporarily | Open `.mp4` → **Pause protection for .mp4 for 15 min**, then switch apps | The original rule stays in your profile. Other formats remain protected. |
| Fix a group of defaults | Search or filter, then choose **Apply profile…** or **Apply to group…** | Only eligible differences within that selection are preselected. Review them before applying. |
| Undo the last change | Press **Ctrl+Z** in the main window or choose **History → Undo last change…** | Review the latest backup and confirm which formats to restore. |
| Return to an earlier state | In **History → Snapshots**, search by format, choose a date and click **Compare & restore…** | Only checked formats are restored. Your profile stays the same. |

<p align="center"><img src="docs/screenshots/restore-light-en.png" width="560" alt="Only MP4 is selected for restoration. PNG needs review." /></p>

> When a pause ends, Latch checks that format against its saved rule. An auto-restore rule may switch the app back. Switching profiles or quitting Latch clears individual pauses.

Open **Pending** to retry failed changes or choose a replacement for a missing app. If Windows requires confirmation, follow the prompts in Windows Settings, then return to Latch to check the result.

## Background protection, backups and config health

- Manage **Background protection** or pause it for 15 minutes in **Settings → Protection & alerts**. Each format can notify you, switch back automatically or just log changes. When started at sign-in, Latch goes straight to the tray; minimizing releases icon caches and suspends the renderer after 20 seconds, and closing to tray destroys the UI process completely.
- Quick alerts let you restore the saved app or update your profile. To register a portable app, open the profile menu in the upper left, choose **Portable apps** under **More**, or drop an `.exe` onto Latch.
- Under **History → Snapshots**, review storage usage, pin backups to protect them from cleanup, or choose a retention policy with dry-run preview before pruning. Under **History → Log**, filter by format or expand **View by app**. Choose **History → Cleanup → Undo cleanup** to put back removed *Open with* entries.
- Open **Settings → Data & Maintenance → Inspect** to check for corrupted JSON files, cloud-sync conflict copies, broken portable `.exe` paths, and missing target apps across all profiles. Quarantined files are moved to a `quarantine` folder rather than permanently deleted.

<details>
<summary>See examples of config health and the change log</summary>

<p><img src="docs/screenshots/health-light-en.png" width="520" alt="Config health check listing corrupted files, sync conflict copies, broken portable paths and missing profile apps" /></p>
<p><img src="docs/screenshots/records-light-en.png" width="472" alt="Detection time and program details for a change to the PPTX default" /></p>

</details>

## Download and upgrade

For Windows 10 and 11 on x64. The [EXE installer](https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch_0.8.0_x64-setup.exe) installs for the current user. You can also run the [portable EXE](https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch-v0.8.0-x64-portable.exe) directly or download the [MSI](https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/Latch_0.8.0_x64_en-US.msi) for Windows Installer.

Starting with v0.8.0, you can check for updates in **Settings → About & Updates** and optionally enable automatic checks (off by default, at most once every 24 hours, and skipped on minimized sign-in startup). The EXE installer and portable edition support SHA-256 verified one-click upgrades; MSI installations guide you to download manually from Releases. When upgrading manually from older versions, quit Latch from the system tray first, and keep your `data` folder for the portable edition.

This release is unsigned. Download it from [GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest). To check your download, run this command in PowerShell from the download folder and compare the result with the matching line in [SHA256SUMS.txt](https://github.com/DrFanghaiz/latch/releases/download/v0.8.0/SHA256SUMS.txt).

```powershell
Get-FileHash .\Latch_0.8.0_x64-setup.exe -Algorithm SHA256
```

### Where does Latch store my data?

- The default location is `%LOCALAPPDATA%\Latch`. For portable storage, create a `data` folder next to the executable before starting Latch.
- Export profiles as JSON and preview differences before merging or saving a separate profile on another PC. Switching data folders copies only missing profiles. History and backups stay in the original folder.
- Managing defaults and watching for changes work completely offline. Latch only contacts GitHub when you click **Check** in Settings or explicitly enable **Automatic update checks**.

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
