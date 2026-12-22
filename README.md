<div align="center">
  <img src="src/assets/app-icon.svg" alt="Latch Logo" width="76" height="76" />
  <h1>Latch</h1>
  <p><strong>把 Windows 默认打开方式稳稳扣在你选的应用上。</strong></p>
  <p>轻量、克制、免管理员权限的 Windows 10 / 11 文件关联管理与防篡改守护工具。</p>

  <p>
    <strong>简体中文</strong> · <a href="README.en.md">English</a>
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
    <img src="docs/screenshots/defaults-light.png" alt="Latch 主界面 — 默认应用按程序聚合与篡改警示" width="920" />
  </picture>
  <p><sub>默认应用页：按程序双列聚合展示扩展名，篡改项自动标红并支持一键恢复（支持浅色 / 深色 / 跟随系统）</sub></p>
</div>

---

## 为什么做 Latch？

在 Windows 上，刚装完或更新完某款办公、影音或网盘软件，`.pptx`、`.mp4`、`.png`、`.zip` 的默认打开方式往往在不知情时就被悄悄改掉。系统自带的「默认应用」设置需要逐个扩展名翻找，而不少老工具要么已经失效于 Windows 11 24H2+ 的 `UserChoiceLatest` 新哈希机制，要么粗暴关闭系统内核保护驱动。

**Latch** 用纯用户态 Rust 引擎与极简桌面工作台解决这件事：
- **看得清**：按应用聚合所有常见扩展名，谁接管了什么格式一眼明了；
- **改得快**：单选即时切换、按分类一键批量设置，常规后缀免管理员生效；
- **守得住**：后台零轮询监听篡改，提供「提醒 / 自动恢复 / 仅记录」策略与一键恢复整套配置。

---

## 核心特性

| 能力 | 说明 |
| :--- | :--- |
| **双代 Hash 原生读写** | 完整支持 Windows 10/11 传统 `UserChoice`（V0）与 Windows 11 24H2+ `UserChoiceLatest`（V1）哈希计算、免管理员直写与 Shell 回读校验。 |
| **配置守护与内置推荐** | 支持保存/更新个人配置档案（JSON / 微软 DISM XML），内置按本机已安装程序智能生成的「日常办公」推荐模板；检测到变更或关联被清空时置顶标红、一键恢复。 |
| **按分类一键批量设置** | 按文档、图片、视频、音频、压缩、代码、网页聚合可选程序，自动为每个扩展名匹配对应 ProgId，一次切换同类型全部格式。 |
| **便携软件免安装注册** | 免管理员在 `HKCU\Software\Classes` 注册绿色便携 `.exe`（统一命名空间 `Latch.Custom.*`），支持添加后直接设为默认，移除时彻底清理注册表残留。 |
| **自动还原点与审计日志** | 每次单项切换、批量设置或配置恢复前自动创建还原快照（含原本未设置项的清空还原），全过程可审计、随时可回滚。 |
| **超轻后台托盘守护** | 基于 Win32 `RegNotifyChangeKeyValue` 零轮询监听；关闭窗口后释放 WebView2 进程，仅留纯 Rust 托盘与守护线程；支持单实例唤起、开机自检、临时暂停 15 分钟与自动恢复防拉锯熔断。 |

---

## 界面预览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/profiles-light.png" alt="配置守护与规则编辑" />
      <p align="center"><sub><strong>配置与防篡改守护</strong>：异常项自动置顶，点击后缀即可调整策略、接受变更或移除规则</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/batch-light.png" alt="按分类批量设置" />
      <p align="center"><sub><strong>按分类批量设置</strong>：按程序智能聚合同类扩展名，一键批量切换并同步更新守护配置</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/defaults-dark.png" alt="深色模式" width="820" />
      <p align="center"><sub><strong>深色外观</strong>：统一冷调钴蓝主色与克制语义色阶，支持浅色 / 深色 / 跟随系统无缝切换</sub></p>
    </td>
  </tr>
</table>

---

## 下载与安装

前往 **[GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest)** 下载适用于 Windows 10 / 11 (x64) 的构建产物：

| 版本类型 | 文件名示例 | 特点与适用场景 |
| :--- | :--- | :--- |
| **便携单文件（免安装）** | `Latch-v0.1.0-x64-portable.exe` | 约 8 MB 单文件，双击即用、随身携带（便携模式下 Windows 11 通知中心偶尔会静默忽略系统 Toast，应用内提醒不受影响）。 |
| **NSIS 安装包（推荐日常）** | `Latch_0.1.0_x64-setup.exe` | 默认当前用户安装（无需管理员权限），自动适配中/英文向导，带开始菜单快捷方式、系统 Toast 通知与干净卸载。 |
| **MSI 安装包** | `Latch_0.1.0_x64_en-US.msi` | 标准 Windows Installer 封装，便于批量分发。 |

> **关于 Windows SmartScreen 提示**：早期开源版本暂未购买商业 EV 代码签名证书，首次运行可能触发 SmartScreen 蓝屏提示，点击「更多信息 → 仍要运行」即可。每个 Release 均附带 `SHA256SUMS.txt` 以便校验文件完整性，且所有安装包均由本仓库 [GitHub Actions](.github/workflows/release.yml) 透明自动构建。

---

## 安全原则与 UCPD 保守策略

修改文件关联的工具最重要的前提是**透明与克制**。Latch 严格遵守以下边界：

| 场景 | Latch 的处理方式 |
| :--- | :--- |
| **常规文件后缀**（如 `.mp4`、`.png`、`.zip`、`.txt`、`.csv`、代码文件等） | 在 `HKCU` 下计算合法 V0 / V1 哈希直写并回读校验，全程免管理员权限。 |
| **受 Windows `UCPD.sys` 保护项**（如 `.pdf`、`http`/`https` 及部分 Win11 版本的 Office 格式） | **绝不禁用、修改或绕过内核驱动**；实写遇系统拦截时自动停止写入且不破坏原有配置，并通过精准 `ms-settings:defaultapps` DeepLink 一键直达对应应用系统设置页（兼容 WPS `.ksobak` 改名后的 Office 还原）。 |
| **数据与隐私** | 100% 本地运行，**零联网请求、零遥测上报**；配置文件、快照与审计日志均以明文 JSON 存储在 `%LOCALAPPDATA%\Latch`，完全可读可备份。 |

---

## 项目结构

```text
latch/
├── crates/
│   ├── das-core/     # 核心 Rust 引擎：V0/V1 Hash、注册表扫描、PE 友好名与图标提取、DeepLink、配置/快照、零轮询 Watcher
│   ├── das-cli/      # 命令行工具：扫描、候选查询、配置捕获/比对/应用、回滚、DISM XML 导出、无害自测
│   └── das-poc/      # 系统环境探针与只读哈希校验工具
├── src-tauri/        # Tauri v2 桌面壳：系统托盘、单实例守护、后台监控与 IPC 命令
├── src/              # React + TypeScript 轻量前端工作台
└── docs/screenshots/ # README 界面预览图
```

---

## 本地开发与 CLI

前置环境：Windows 10 / 11、Node.js 20+、`pnpm` 9+、Rust `stable`（通过 `rust-toolchain.toml` 自动管理）。

```bash
# 安装前端依赖
pnpm install

# 启动开发热重载
pnpm tauri dev

# 前端类型检查与打包
pnpm build

# 运行 Rust 工作区单元测试
cargo test --workspace

# 运行端到端无害自测（仅使用临时合成后缀并自动清理，不改动真实关联）
cargo run -p das-cli -- self-test

# 构建独立单文件 latch.exe（内嵌前端资源）
pnpm build:exe

# 构建完整 Windows 安装包（NSIS / MSI）
pnpm tauri build
```

`das-cli` 常用命令示例：

```bash
# 扫描当前文档类默认应用
cargo run -p das-cli -- scan --category documents

# 查看 .docx 的所有可选程序与系统设置跳转 URI
cargo run -p das-cli -- candidates .docx

# 捕获当前配置并导出标准微软 DISM XML
cargo run -p das-cli -- profile capture my-profile.json --name "日常办公"
cargo run -p das-cli -- export-xml my-profile.json DefaultAssociations.xml
```

---

## 路线图

- [x] Win10 / Win11（含 24H2+ `UserChoiceLatest` V1）双代 Hash 读写与回读校验
- [x] 双列按应用聚合视图（默认应用页 + 配置页）与浅色 / 深色 / 跟随系统主题
- [x] 内置「日常办公」推荐配置、按分类批量设置、`.exe` PE 友好名识别与幽灵候选过滤
- [x] 配置档案、偏离比对、自动还原点（含清空回滚）、DISM XML 导出
- [x] 便携 `.exe` 免管理员注册、零轮询托盘守护、开机自检、临时暂停与单实例防多开
- [x] `v0.1.0` 正式版与自动构建安装包发布
- [ ] 多语言界面（English / 简体中文）与更多场景预设模板
- [ ] 配置差异导入合并与高级定时巡检
- [ ] 官方代码签名安装包与 Microsoft Store 分发

---

## 参与贡献与协议

欢迎通过 [Issues](https://github.com/DrFanghaiz/latch/issues) 反馈兼容性问题（特别是不同 Windows 版本与国产软件的关联特征）或提交 Pull Request，详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

- **开源协议**：本项目基于 **[GNU General Public License v3.0 (GPLv3)](LICENSE)** 开源。个人与开源项目可按 GPLv3 条款自由使用、修改与分发。
- **商业授权**：如需闭源商业集成、企业定制或独立商业授权，请联系作者另行获取许可。
- **技术参考**：Windows 11 `UserChoiceLatest`（V1）哈希算法参考自公开开源研究 [`cssxn/UserChoiceLatestHash`](https://github.com/cssxn/UserChoiceLatestHash)（MIT License）。
