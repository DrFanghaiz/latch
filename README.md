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
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.11.1/Latch_0.11.1_x64-setup.exe"><strong>下载 Windows 安装包</strong></a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.11.1/Latch-v0.11.1-x64-portable.exe">免安装版</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/download/v0.11.1/Latch_0.11.1_x64_en-US.msi">MSI</a> ·
    <a href="https://github.com/DrFanghaiz/latch/releases/tag/v0.11.1">v0.11.1 更新说明</a>
  </p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark.png" />
    <img src="docs/screenshots/defaults-light.png" width="960" alt="Latch 按文件类型列出默认应用，可将 DOCX 改回 Word，也可一起更换 XLS 和 XLSX 的打开方式" />
  </picture>
  <p><sub>截图使用演示数据。实际可选的应用取决于你电脑上安装的软件。</sub></p>
</div>

## 双击文档，却打开了别的软件？

把文档拖进 Latch，或按 `Ctrl+K` 搜索 `.docx`。右侧会显示 Windows 当前用的应用，以及你在配置中保存的应用。

- **想改回 Word**　如果配置里保存的是 Word，点「改回 Word」或按 `Enter`。
- **想选别的应用**　点「更换应用…」，或把光标放在搜索词末尾，按 `→`。没有配置也能更换。

<p align="center"><img src="docs/screenshots/quick-light.png" width="674" alt="快速查找中选中 DOCX，对比当前的 WPS Office 和配置中的 Word" /></p>

如果 Windows 要求确认，按提示在系统设置里完成。切回 Latch 会自动核对变化，按 `F5` 可完整刷新。

## 一次管理多个格式

在「按分类」中，使用同一应用的同类格式会合并显示。比如 `.xls` 和 `.xlsx` 在同一行，点右侧应用名可以一起更换。只想改一个，就点对应的后缀。

**想让 `.doc` 和 `.docx` 都用 Word 打开？** 点「批量修改 → 文档」。下图中，`.doc` 已经用 Word 打开。左边选 Microsoft Word，右边只勾选 `.docx`，再点「设为默认应用 (1)」。如果选择同时更新配置，Latch 只保存已确认生效的更改。

<p align="center">
  <img src="docs/screenshots/batch-light.png" width="600" alt="修改前，文档列表显示 .doc 用 Word 打开，.docx 用 WPS Office 打开" />
</p>

- **第一次设置**　点「体检」，勾选要管理的格式，选择本机可用的应用，再点「预览配置」。选「仅保存配置」不会切换配置或修改 Windows。要立即应用，核对数量后选「保存、启用并更改」。
- **想记住现在的打开方式**　点「保存打开方式…」，勾选格式后更新当前配置或另存。选「跳过差异」可保留原先保存的应用。新建配置默认仅提醒。
- **还有几项没确认**　切换分类或搜索不会重置整批进度。退出后重新打开，点「继续上次处理」核对剩余项，包括已生效但还没存入配置的更改。点「不再提醒」只清除进度，不更改默认应用。

<p align="center">
  <img src="docs/screenshots/check-light.png" width="648" alt="体检中选中 DOCX 和 MP4，保留 PPTX 当前打开方式" /><br />
  <sub>建议来自本机安装的应用。与建议不同，不能说明打开方式被篡改。</sub>
</p>

## 安装新软件前，先备份打开方式

1. 打开左下角配置菜单，点 **安装软件前备份**。也可以在 **历史 → 历史备份** 点 **备份当前打开方式**。无需启用配置。Latch 会备份常用格式，以及你在 Windows 中指定了默认应用的其他后缀和协议，不受当前筛选限制。
2. 安装后回到 **历史 → 历史备份**，找到对应时间的「安装前备份」，点 **查看变化…**。
3. 左边是当前应用，右边是备份中的应用。勾选想改回的格式，点 **从备份还原所选项**。还原只更改 Windows 默认应用，原有保护规则仍然生效。

<p align="center">
  <img src="docs/screenshots/install-compare-light.png" width="560" alt="将 DOCX 和 XLSX 从 WPS Office 改回 Word 和 Excel，PPTX 不勾选" /><br />
  <sub>只改回文档和表格，演示文稿继续用 WPS Office 打开。</sub>
</p>

## 改回默认应用，还是更新配置？

打开左侧的 **打开方式变化**。左边是 Windows 现在使用的应用，右边是配置中保存的应用。默认会勾选可以改回的格式，操作前请核对选中数量。

<p align="center">
  <img src="docs/screenshots/changes-light.png" width="832" alt="三项变化中只选中 DOCX 和 PDF，MP4 未选中" /><br />
  <sub>点「按配置改回 2 项」会把 DOCX 改回 Word、PDF 改回 Acrobat，视频继续用媒体播放器打开。</sub>
</p>

| 想做什么 | 点哪里 | 会发生什么 |
| --- | --- | --- |
| 只把视频改回 PotPlayer | `.mp4` 这一行的 **改回** | 更改 Windows 的默认应用，保留配置 |
| 以后就用媒体播放器 | 只勾选 `.mp4`，点 **保留当前应用…** | 更新配置，Windows 保持原样 |
| 暂时试用其他播放器 | 点开 `.mp4` → **暂停 15 分钟**，再更换应用 | 保留原规则，其他格式继续受保护 |
| 撤销刚才的操作 | 主界面按 **Ctrl+Z** | 预览本窗口最近一次可撤销的修改。没有记录时打开历史 |
| 回到某次修改之前 | **历史 → 历史备份 → 对比并还原…** | 按日期和格式选择备份，核对后只还原勾选项 |

<p align="center"><img src="docs/screenshots/restore-light.png" width="560" alt="从指定时间的备份还原 MP4，PNG 留待核对" /></p>

如果更改默认应用时也更新了配置，还原预览会标出能一起还原的规则。只有原配置仍在使用、规则没有再改过，且 Windows 已确认还原成功时，Latch 才会同步还原对应规则。单独修改保护规则的撤销记录只保留在本窗口。

### 刚才是我自己换的，怎么撤销自动改回？

假设你刚把 `.mp4` 改用 VLC，Latch 又按配置改回 PotPlayer。在主界面的提醒里，选 **撤销并暂停保护 15 分钟** 可临时改用 VLC，其他格式不受影响。选 **以后使用 VLC** 可同时更新配置。若 Windows 要求手动确认，先在系统设置选 VLC，再回到 Latch 点开 `.mp4`，选「将当前应用存入配置」。

暂停结束后会重新检查，自动改回规则可能再次生效。切换配置或退出 Latch 会清除单项暂停和快捷操作。要核对更早的自动改回，可在「历史」中查找对应备份。

如果同一格式在一分钟内已尝试自动改回三次，再次触发时 Latch 会暂缓重试。可点「查看记录」或「调整保护」。

## 卸载软件后，文件打不开了？

- **当前默认程序已找不到**　打开左侧「失效关联」，按原程序查看受影响的格式。点后缀单独更换，或点程序名为多个格式选替代应用。
- **配置中保存的软件找不到**　在「打开方式变化」中点「替换…」，核对要更新的规则。
- **右键菜单还残留旧软件**　在「设置 → 数据与维护」扫描失效的「打开方式」记录。清理前会备份，可到「历史 → 清理备份」撤销。

失效关联只列出能确认程序文件缺失的项目。未设置默认应用、无法核实的路径不会被当作已卸载。

## 日常使用

- **保护与提醒**　在「设置 → 保护与通知」管理后台保护。点开格式，选择「仅提醒」「自动改回」或「仅记录」。需要 Windows 确认的更改仍由你完成。
- **配置和便携软件**　点击左下角配置名，可管理当前配置、选择推荐配置、导入或合并 JSON、检查配置健康，也可以添加便携软件。直接拖入 `.exe` 也能添加。
- **变更日志**　同一配置下，一分钟内多种格式改用同一应用时，「历史 → 变更日志」会合并显示。展开查看每项变化，仍与记录相符的差异可勾选后按配置改回或保留当前应用。日志无法认定修改来源。
- **历史备份**　安装前备份也遵循备份保留设置。可锁定重要备份，并在清理前预览将删除的项目。
- **窗口和筛选**　点标题左侧的按钮可收起或展开侧栏。侧栏展开时按 `/` 筛选格式或应用。窗口较矮时，可以单独滚动分类列表。左下角的「全部后缀」和配置菜单保持原位。Windows 11 开启贴靠布局后，可将鼠标停在最大化按钮上选择布局。
- **界面材质**　未选过材质时默认使用玻璃效果，已保存的选择会保留。想让透明效果遵循 Windows 设置，在「设置 → 常规 → 界面材质」选「跟随系统」，也可选「纯色」。

<details>
<summary>查看配置管理、健康检查、变更日志和提醒</summary>

<p><img src="docs/screenshots/profile-light.png" width="540" alt="按应用和保护方式管理当前配置，批量调整保护或导出配置" /></p>
<p><img src="docs/screenshots/health-light.png" width="540" alt="检查损坏文件、同步冲突副本、便携软件路径和缺失应用" /></p>
<p><img src="docs/screenshots/records-light.png" width="540" alt="展开同一批变更，查看 DOCX、XLSX 和 PPTX 改用 WPS Office 后的差异" /></p>
<p><img src="docs/screenshots/alert-light.png" width="284" alt="右下角提醒可更新配置或按配置改回" /></p>

</details>

## 下载与升级

支持 Windows 10 / 11 x64。通常选择顶部的 **EXE 安装包**，只为当前用户安装。免安装版下载后可直接运行，使用 Windows Installer 部署时可选 MSI。

- 从 v0.9.0 至 v0.11.0 升级，打开 **设置 → 更新 → 检查更新**。v0.8.0 的入口是「设置 → 关于与更新」。自动检查默认关闭，开启后最多每 24 小时一次，登录时静默启动到托盘不会触发检查。
- EXE 安装版和免安装版支持应用内下载、校验 SHA-256 并更新。MSI 用户请手动下载安装。手动升级前先从托盘退出，免安装版请保留原有 `data` 文件夹。

本版没有代码签名。请从 [GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest) 下载。可在下载目录运行以下 PowerShell 命令，对照 [SHA256SUMS.txt](https://github.com/DrFanghaiz/latch/releases/download/v0.11.1/SHA256SUMS.txt) 中同名文件的校验值。

```powershell
Get-FileHash .\Latch_0.11.1_x64-setup.exe -Algorithm SHA256
```

### 配置和备份放在哪里？

- 默认保存在 `%LOCALAPPDATA%\Latch`。使用免安装版时，在程序旁新建 `data` 文件夹，再启动即可使用便携模式。
- 启动时可能先显示上次的常用格式，核对完成后才能操作。未完成的进度仅保存在本机，需使用同一数据目录和配置才能继续，重启不会自动执行上次未完成的修改。
- 可以导出 JSON 配置，换电脑后先对比，再合并或另存。切换数据目录时，只复制目标目录缺少的配置，历史和备份留在原目录。
- 管理默认应用和后台保护完全可以离线使用。仅在手动点击「检查更新」，或在设置中主动开启「自动检查更新」时，Latch 才会向 GitHub 查询最新版本。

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
