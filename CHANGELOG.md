# Changelog

All notable changes to **Latch** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0](https://github.com/DrFanghaiz/latch/releases/tag/v0.6.0) - 2026-12-26

### 新增

- 历史备份可按时间对比，勾选需要还原的格式。还原前会重新核对当前应用，并备份本次要改的项目。
- 新版清理备份可用于撤销当前用户的「打开方式」清理。已存在的记录会跳过，只有摘要的旧备份仍可查看。
- 分开显示需要重试、需要 Windows 确认和缺少软件的项目。重试时只提交仍需重试的格式。
- 变更日志支持按格式和应用筛选。展开记录可看发现时间、检查方式和当时线索。

### 改进与修复

- 主界面、批量操作和通知明确区分按配置修改 Windows、把当前应用记入配置，以及按时间还原备份。
- 修正部分批量操作的范围与结果统计，从系统设置返回后重新核对实际生效的打开方式。
- 修复配置保存失败、目录切换和后台保护状态更新时可能出现的错误提示或显示不同步问题。
- 改进窄窗口下的中英文布局，修正抽屉遮挡与长文本显示。

[与 v0.5.0 比较](https://github.com/DrFanghaiz/latch/compare/v0.5.0...v0.6.0) · [架构与验证记录](docs/HEALTH_CHECK.md)

## [0.5.0](https://github.com/DrFanghaiz/latch/releases/tag/v0.5.0) - 2026-12-23

- 按应用分组显示默认打开方式，支持拖入文件、按分类或应用批量修改，以及托盘切换配置。
- 新增内置推荐配置、JSON 导入对比与合并、自定义数据目录、便携模式和缺失应用替换。
- 支持桌面提醒、Windows 设置确认引导、变更日志、失效打开方式清理、中英双语界面和手动检查更新。
- 提供 Windows x64 的 EXE 安装包、MSI、免安装程序及 SHA-256 校验文件。

## [0.1.0] - 2026-12-22

首个公开预览版本，完整实现 Windows 10 / 11 默认打开方式管理与实时防篡改守护闭环。

### Added
- **双代 Hash 读写核心（`das-core`）**：支持 Windows 10/11 传统 `UserChoice`（V0）与 Windows 11 24H2+ `UserChoiceLatest`（V1）哈希计算、免管理员写入与 Shell 回读校验。
- **双列按应用聚合工作台**：默认应用页与配置页均采用按程序聚合的双列紧凑布局，支持浅色 / 深色 / 跟随系统主题与快捷键搜索（`/`、`Ctrl+K`）。
- **内置「日常办公」推荐配置**：按本机实际已注册应用自动生成 Office、PDF、图片、影音与压缩包推荐方案，支持按应用勾选预览后再创建。
- **按分类一键批量设置**：自动按可执行文件与 UWP 包族聚合同类扩展名，一键批量切换并同步更新守护配置。
- **配置档案与防篡改守护**：
  - 支持从当前系统捕获、合并更新、重命名、导入/导出 JSON 与微软标准 DISM XML；
  - 支持逐条或批量设置守护策略（`提醒` / `自动恢复` / `仅记录`），内置自动恢复防拉锯熔断与 15 分钟临时暂停；
  - 基于 Win32 `RegNotifyChangeKeyValue` 零轮询后台监控，支持开机静默进托盘、启动自检、单实例唤起，关闭窗口自动释放 WebView2 进程。
- **自动还原点与审计日志**：每次变更前自动生成还原快照（支持还原原本未设置的后缀），并展示每份还原点的具体明细预览。
- **便携软件注册**：免管理员在 `HKCU\Software\Classes\Latch.Custom.*` 注册绿色 `.exe`，支持添加后直接设为默认，移除时完整清理 `OpenWithProgids`。
- **保守 UCPD 策略**：遇 `UCPD.sys` 拦截时不破坏原有注册表状态，并精准跳转对应应用 Windows 设置页（兼容被 WPS 改名为 `.ksobak` 的 Office ProgId）。
- **命令行工具（`das-cli`）**：提供扫描、候选查询、配置捕获/比对/应用、回滚、DISM XML 导出及无害端到端自测。
