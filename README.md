<div align="center">
  <img src="src/assets/app-icon.svg" alt="" width="72" height="72" />
  <h1>Latch</h1>
  <p><strong>管理 Windows 默认打开方式。双击文件打开了错误的应用？按你保存的配置改回来。</strong></p>
  <p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>
  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/latest"><img src="https://img.shields.io/github/v/release/DrFanghaiz/latch?display_name=tag&amp;style=flat-square&amp;color=245bdb&amp;label=Release" alt="Latest release" /></a>
    <a href="https://github.com/DrFanghaiz/latch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DrFanghaiz/latch/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20%C2%B7%20x64-0078d6?style=flat-square" alt="Windows 10 / 11 x64" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-156a4d?style=flat-square" alt="GPLv3" /></a>
  </p>
  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64-setup.exe"><strong>下载 Windows 安装包</strong></a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch-v0.6.0-x64-portable.exe">免安装版</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64_en-US.msi">MSI</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/tag/v0.6.0">v0.6.0 更新说明</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark.png" />
    <img src="docs/screenshots/defaults-light.png" width="960" alt="Latch 对比 MP4、PNG、PPTX 的当前默认应用和配置中的应用" />
  </picture>
  <p><sub>截图使用演示数据。实际可选的应用取决于你电脑上安装的软件。</sub></p>
</div>

## 第一次用，先看现在的打开方式对不对

1. **如果已经被改了**，把文件拖到 Latch，或搜索 `.docx`、`.mp4` 等扩展名。点开格式，选回你想用的软件。多个格式可以按应用或分类批量修改。
2. **如果现在正合适**，点「保存当前打开方式」，勾选想保留的格式。也可以从「推荐配置」选择日常办公、开发者极简或影音与阅读。推荐配置根据本机软件生成，保存时只建立提醒规则，Windows 默认应用保持不变。
3. **决定下次怎么处理**。启用配置后，在「设置 → 保护与通知」检查后台保护。每种格式可选「仅提醒」「自动改回」或「仅记录」。第一次使用建议先选「仅提醒」。

## 打开方式变了，该点哪个？

假设你保存了用 **PotPlayer** 播放 `.mp4` 的配置，Windows 现在却用 **QQ 音乐** 打开视频。

| 你想做的事 | 操作 | 结果 |
| --- | --- | --- |
| 改回 PotPlayer | **按配置改回** | 修改 Windows 的 `.mp4` 默认应用，配置保持原样 |
| 以后就用 QQ 音乐 | **用当前应用更新配置** | 将 QQ 音乐记入配置，Windows 保持原样 |
| 一起处理多种格式 | 主界面点 **按配置恢复…** | 先对比，再勾选要按配置改回的格式 |
| 回到某次操作之前 | **历史 → 历史备份 → 对比并还原…** | 按备份时间选择记录，只还原勾选的格式，配置保持原样 |

<p align="center"><img src="docs/screenshots/restore-light.png" width="560" alt="从指定时间的备份还原，只选中 MP4，PNG 留待核对" /></p>

如果只改好了一部分，打开「待处理」查看原因。失败的可以单独重试，缺少软件时可以另选应用。遇到 Windows 要求确认的格式，请按引导到系统设置操作，返回后再核对结果。Latch 不会关闭 Windows 的保护机制。

> 还原备份前请看一眼当前配置。如果某种格式设为「自动改回」，它可能会再次按配置更改。遇到冲突，可以先暂停保护。

## v0.6.0 的另外两处变化

- **清理后可以撤销**。在「历史 → 清理备份」选中对应记录，点「撤销清理」。这只会找回当前用户的「打开方式」菜单记录，已有项会跳过。不会重装软件。旧版备份如果只有摘要，就无法自动撤销。
- **查到更具体的变更线索**。在「历史 → 变更日志」按格式或应用筛选，展开「查看线索」。你可以看到发现时间、检查方式和当时的程序信息。同名进程运行过或文件最近改过，都不足以判定是谁更改了默认应用。

<details>
<summary>查看变更线索与桌面提醒示例</summary>

<p><img src="docs/screenshots/records-light.png" width="472" alt="PPTX 变更记录中的检查结果和当时线索" /></p>
<p><img src="docs/screenshots/alert-light.png" width="284" alt="桌面提醒显示 MP4 当前使用 QQ 音乐，配置中使用 PotPlayer" /></p>

</details>

## 下载与升级

Windows 10 / 11，64 位。通常选择 [EXE 安装包](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64-setup.exe)，只为当前用户安装。[免安装版](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch-v0.6.0-x64-portable.exe) 下载后可直接运行，需要 Windows Installer 的用户可以选 [MSI](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/Latch_0.6.0_x64_en-US.msi)。升级前请先从系统托盘退出旧版，免安装版只替换程序文件，保留原来的 `data` 文件夹。

本版没有代码签名。请从 [GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest) 下载。可在下载目录运行以下 PowerShell 命令，对照 [SHA256SUMS.txt](https://github.com/DrFanghaiz/latch/releases/download/v0.6.0/SHA256SUMS.txt) 中同名文件的校验值。

```powershell
Get-FileHash .\Latch_0.6.0_x64-setup.exe -Algorithm SHA256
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
