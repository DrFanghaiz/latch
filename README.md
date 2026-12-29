<div align="center">
  <img src="src/assets/app-icon.svg" alt="" width="72" height="72" />
  <h1>Latch</h1>
  <p><strong>管理 Windows 默认应用。保存常用的打开方式，变了就按配置改回。</strong></p>
  <p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/latest"><img src="https://img.shields.io/github/v/release/DrFanghaiz/latch?display_name=tag&amp;style=flat-square&amp;color=245bdb&amp;label=Release" alt="Latest release" /></a>
    <a href="https://github.com/DrFanghaiz/latch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DrFanghaiz/latch/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20%C2%B7%20x64-0078d6?style=flat-square" alt="Windows 10 / 11 x64" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-156a4d?style=flat-square" alt="GPLv3" /></a>
  </p>
  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/Latch_0.7.0_x64-setup.exe"><strong>下载 Windows 安装包</strong></a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/Latch-v0.7.0-x64-portable.exe">免安装版</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/Latch_0.7.0_x64_en-US.msi">MSI</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/tag/v0.7.0">v0.7.0 更新说明</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark.png" />
    <img src="docs/screenshots/defaults-light.png" width="960" alt="Latch 按当前应用分组显示差异，可单独恢复 WPS Office 组中的 DOCX 和 PPTX" />
  </picture>
  <p><sub>截图使用演示数据。实际可选的应用取决于你电脑上安装的软件。</sub></p>
</div>

## 第一次用，从这里开始

- **还没有配置，打开方式已经变了。** 点「默认应用体检」，逐项核对常用格式和本机可用的应用。只勾选你想管理的格式，点「保存并启用」。新配置默认只提醒。要修改 Windows 默认应用，还需要在下一步确认。
- **现在的打开方式正合适。** 点「保存当前打开方式」，勾选要保留的格式。也可以从「推荐配置」选择日常办公、开发者极简或影音与阅读。
- **只想改一个格式。** 把文件拖进窗口，或搜索 `.docx`、`.mp4` 等扩展名，点开格式选择应用。点应用名或「批量修改」可以一起处理多个格式。

<p align="center">
  <img src="docs/screenshots/check-light.png" width="648" alt="默认应用体检中只勾选 DOCX 和 MP4，PPTX 保持原样" /><br />
  <sub>体检建议来自本机可用的软件。与建议不同，不代表打开方式被篡改。</sub>
</p>

## 打开方式变了，该点哪个？

假设你保存了用 **PotPlayer** 播放 `.mp4` 的配置，Windows 现在却用 **QQ 音乐** 打开视频。

| 你想做的事 | 在 Latch 中操作 | 结果 |
| --- | --- | --- |
| 改回 PotPlayer | **按配置改回** | 修改 Windows 的默认应用，配置保持原样 |
| 以后就用 QQ 音乐 | **用当前应用更新配置** | 将 QQ 音乐记入配置，Windows 保持原样 |
| 临时换一个播放器 | 点开 `.mp4` → **仅暂停 .mp4 的保护 15 分钟**，再切换应用 | 保留原规则，其他格式继续受保护 |
| 只改一部分格式 | 搜索或筛选后点 **按配置恢复…**，或点 **仅恢复这组…** | 只预选范围内可恢复的差异，确认前可以再取消勾选 |
| 撤销最近一次修改 | 在主界面按 **Ctrl+Z**，或点 **历史 → 撤销上次修改…** | 先核对最近的备份，再确认还原哪些格式 |
| 回到更早的状态 | **历史 → 历史备份**，按格式搜索，选中日期后点 **对比并还原…** | 只还原勾选的格式，配置保持原样 |

<p align="center"><img src="docs/screenshots/restore-light.png" width="560" alt="从指定时间的备份还原，只选中 MP4，PNG 留待核对" /></p>

> 暂停结束后，Latch 会按原规则检查该格式。设为「自动改回」的格式可能再次切换应用。切换配置或退出 Latch 会清除单项暂停。

打开「待处理」可以重试失败项，或为找不到的软件选择替代应用。遇到需要 Windows 确认的格式，请按引导在系统设置里完成，返回后再核对结果。

## 后台保护与历史记录

- 在「设置 → 保护与通知」开启后台保护。每种格式可选「仅提醒」「自动改回」或「仅记录」。登录时可直接进入托盘，首次打开主界面时再加载窗口。
- 右下角提醒可直接按配置改回，或将当前应用保存到配置。要管理免安装软件，打开左上角配置菜单，在「更多」下选择「便携软件」，也可以直接拖入 `.exe`。
- 在「历史 → 变更日志」按格式筛选，或展开「按应用查看」。线索可以帮助判断何时发生了变化，但无法确认是谁改的。
- 在「历史 → 清理备份」可撤销清理，找回移除的「打开方式」菜单项。已有项会跳过，旧版仅有摘要的记录无法自动撤销。

<details>
<summary>查看变更线索与桌面提醒示例</summary>

<p><img src="docs/screenshots/records-light.png" width="472" alt="PPTX 变更记录中的检查结果和当时线索" /></p>
<p><img src="docs/screenshots/alert-light.png" width="284" alt="右下角提醒预览，提供更新配置和按配置改回两种操作" /></p>

</details>

## 下载与升级

Windows 10 / 11，64 位。通常选择 [EXE 安装包](https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/Latch_0.7.0_x64-setup.exe)，只为当前用户安装。[免安装版](https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/Latch-v0.7.0-x64-portable.exe) 下载后可直接运行，需要 Windows Installer 的用户可以选 [MSI](https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/Latch_0.7.0_x64_en-US.msi)。升级前请先从系统托盘退出旧版，免安装版只替换程序文件，保留原来的 `data` 文件夹。

本版没有代码签名。请从 [GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest) 下载。可在下载目录运行以下 PowerShell 命令，对照 [SHA256SUMS.txt](https://github.com/DrFanghaiz/latch/releases/download/v0.7.0/SHA256SUMS.txt) 中同名文件的校验值。

```powershell
Get-FileHash .\Latch_0.7.0_x64-setup.exe -Algorithm SHA256
```

### 配置和备份放在哪里？

- 默认保存在 `%LOCALAPPDATA%\Latch`。使用免安装版时，在程序旁新建 `data` 文件夹，再启动即可使用便携模式。
- 可以导出 JSON 配置，换电脑后先对比，再合并或另存。切换数据目录时，只复制目标目录缺少的配置，历史和备份留在原目录。
- 管理默认应用和后台保护都可以离线使用。手动点「检查更新」时，Latch 会向 GitHub 查询最新版本。

## 本地开发

前端使用 React 和 TypeScript，桌面端使用 Tauri 2 和 Rust。在 Windows 上准备 Node.js 20+、pnpm 9+、Rust stable、Visual Studio C++ 构建工具和 WebView2。

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev     # 启动开发版
pnpm verify        # 界面规则、前端构建与 Rust 测试
pnpm build:exe     # 内嵌前端资源的独立程序
pnpm tauri build   # 生成 EXE 和 MSI 安装包
```

独立程序位于 `target/release/latch.exe`，安装包位于 `target/release/bundle/`。请使用隔离目录测试，避免影响自己正在使用的配置。

[更新记录](CHANGELOG.md) · [路线图](ROADMAP.md) · [架构与验证记录](docs/HEALTH_CHECK.md) · [反馈问题](https://github.com/DrFanghaiz/latch/issues) · [参与贡献](CONTRIBUTING.md) · [安全反馈](SECURITY.md)

## 许可与致谢

Latch 按 [GNU GPLv3](LICENSE) 开源。如需单独的商业授权，请联系维护者。感谢 [cssxn/UserChoiceLatestHash](https://github.com/cssxn/UserChoiceLatestHash)（MIT）提供的技术参考。
