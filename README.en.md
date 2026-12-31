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
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.9.0/Latch_0.9.0_x64-setup.exe"><strong>Download the Windows installer</strong></a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.9.0/Latch-v0.9.0-x64-portable.exe">Portable EXE</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.9.0/Latch_0.9.0_x64_en-US.msi">MSI</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/tag/v0.9.0">What’s new in v0.9.0</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark-en.png" />
    <img src="docs/screenshots/defaults-light-en.png" width="960" alt="Compare defaults by app and restore DOCX and PPTX together from the WPS Office group" />
  </picture>
  <p><sub>Screenshots use sample data. The apps you see depend on what is installed.</sub></p>
</div>

## Start with a file

Did a Word document open in WPS Office? Drop the document into Latch, or press `Ctrl+K`, type `.docx` and press Enter. Choose Word. **You can change a default without creating a profile.** If Windows asks you to confirm, follow the prompt in Settings, return to Latch and press `F5` to check the result.

- **Several defaults changed.** Choose **Check**, select the formats and apps you want, then **Review profile**. **Save only** keeps the active profile and Windows defaults intact. To apply the changes now, check the count and choose **Save, activate & apply**.
- **Your defaults are already right.** Choose **Save defaults…** and select formats to update your active profile or save a new one. **Skip changes** keeps existing choices where the defaults differ. New profiles created this way start in notification mode.
- **You want one app for several formats.** Filter by category or app and choose **Batch**. Pick an app and review the formats it supports. If you opt to update your profile too, only verified changes are synced.

<p align="center">
  <img src="docs/screenshots/check-light-en.png" width="648" alt="Review DOCX and MP4 while leaving PPTX unchanged" /><br />
  <sub>Suggestions come from apps on your PC. A difference alone cannot tell you what caused the change.</sub>
</p>

## Change Windows or update the profile?

Suppose your profile uses **PotPlayer** for `.mp4` files, but Windows now opens them in **QQ Music**.

| Goal | Action | Result |
| --- | --- | --- |
| Go back to PotPlayer | **Use PotPlayer** | Windows uses the saved app. The profile stays the same. |
| Keep QQ Music | **Save current** | Latch updates the profile. Windows stays as it is. |
| Try a player temporarily | Open `.mp4` → **Pause for 15 min**, then change apps | The rule stays in your profile. Other formats remain protected. |
| Restore a few formats | Filter and choose **Restore…** or **Apply to group…** | Review the selection and confirm just the formats you want. |
| Undo a recent edit | Press **Ctrl+Z** in the main window | Review the last undoable change in this window, or open History if none is available. |
| Return to an earlier state | **History → Snapshots → Compare & restore…** | Pick a dated backup and restore only the formats you select. |

<p align="center"><img src="docs/screenshots/restore-light-en.png" width="560" alt="Restore MP4 from a dated backup while leaving PNG unchecked" /></p>

If you updated your profile along with Windows, the preview identifies rules that can be restored too. Latch restores a linked rule only if the original profile is still active, the rule hasn't changed since, and Windows confirms the restore. Undo history for edits to rules alone lasts only for the current window.

> When a pause ends, Latch checks the saved rule again. An auto-restore rule may switch the app back. Switching profiles or quitting Latch clears individual pauses.

## A file stopped opening after you uninstalled an app

- **Windows points to a missing program.** Choose **Missing apps** in the sidebar. Click an extension to change it, or click the app name to replace it for several formats.
- **A saved app is missing.** Choose **Replace missing** in the differences list and review which profile rules to update.
- **An old app still appears in Open with.** In **Settings → Storage & tools**, scan for broken entries. Latch backs them up before removal. Use **History → Cleanup** to undo a removal.

Latch lists a missing program only when it can confirm its file is gone. An unset default or an unverifiable path does not count.

## Everyday use

- **Protection.** Manage background protection under **Settings → Protection & alerts**. Open any format to choose **Notify**, **Auto-restore** or **Log only**. Some changes require confirmation in Windows.
- **Profiles and portable apps.** Click the profile name in the upper left to manage rules, choose a preset, import or merge JSON, check profile health or add a portable app. You can also drop an `.exe` onto Latch.
- **History.** Pin important backups, preview cleanup and filter the change log by format or app. The log shows what was running at the time. It cannot tell you which program caused a change.
- **Appearance.** Glass is the default unless you already saved a preference. To follow Windows transparency settings, choose **System** under **Settings → General → Appearance**. **Solid** is also available.

<details>
<summary>See profile management, health checks and the change log</summary>

<p><img src="docs/screenshots/profile-light-en.png" width="540" alt="Manage saved formats by app and protection mode or export a profile" /></p>
<p><img src="docs/screenshots/health-light-en.png" width="540" alt="Check damaged files, sync conflicts, broken portable paths and missing apps" /></p>
<p><img src="docs/screenshots/records-light-en.png" width="472" alt="Detection time and program details for a change to the PPTX default" /></p>

</details>

## Download and upgrade

Latch runs on Windows 10 and 11 on x64. The **EXE installer** linked above installs for the current user. Run the portable EXE directly or choose the MSI for Windows Installer deployments.

- Check for updates in **Settings → Updates**. In v0.8.0, use **Settings → About & Updates**. Automatic checks are off by default. When enabled, they run at most once every 24 hours and skip silent tray startup at sign-in.
- The EXE installer and portable edition support in-app updates with SHA-256 verification. MSI users can download the new installer from Releases. Before upgrading manually, quit Latch from the tray. Keep the portable edition’s `data` folder.

This release is unsigned. Download it from [GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest). To check your download, run this command in PowerShell from the download folder and compare the result with the matching line in [SHA256SUMS.txt](https://github.com/DrFanghaiz/latch/releases/download/v0.9.0/SHA256SUMS.txt).

```powershell
Get-FileHash .\Latch_0.9.0_x64-setup.exe -Algorithm SHA256
```

### Where does Latch store my data?

- The default location is `%LOCALAPPDATA%\Latch`. For portable storage, create a `data` folder next to the executable before starting Latch.
- Export profiles as JSON and preview differences before merging or saving a separate profile on another PC. Switching data folders copies only missing profiles. History and backups stay in the original folder.
- Managing defaults and watching for changes work completely offline. Latch only contacts GitHub when you click **Check for updates** in Settings or explicitly enable **Automatic update checks**.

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
