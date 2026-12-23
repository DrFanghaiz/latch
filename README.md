<div align="center">
  <img src="src/assets/app-icon.svg" alt="Latch Logo" width="76" height="76" />
  <h1>Latch</h1>
  <p><strong>把 Windows 默认打开方式稳稳扣在你选的应用上。</strong></p>
  <p>轻量、克制、免管理员权限的 Windows 10 / 11 文件关联管理与防篡改守护工具。</p>

  <p>
    <strong>简体中文</strong> · <a href="README.en.md">English</a>
  </p>

  <p>
    <a href="https://github.com/DrFanghaiz/latch/releases/latest"><img src="https://img.shields.io/github/v/release/DrFanghaiz/latch?display_name=tag&style=flat-square&color=245BDB&label=Release" alt="Release" /></a>
    <a href="https://github.com/DrFanghaiz/latch/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DrFanghaiz/latch/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011-0078D6?style=flat-square" alt="Windows 10 / 11" />
    <img src="https://img.shields.io/badge/Built%20with-Rust%20%2B%20Tauri%20v2-1f6feb?style=flat-square" alt="Rust + Tauri v2" />
    <a href="LICENSE"><img src="https://img.shields.io/github/license/DrFanghaiz/latch?style=flat-square&color=156a4d" alt="GPLv3 License" /></a>
  </p>
</div>

<br />

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/defaults-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/defaults-light.png" />
    <img src="docs/screenshots/defaults-light.png" alt="Latch 主界面 — 单画布按应用聚合与一键防篡改恢复" width="920" />
  </picture>
  <p><sub>单画布主界面：按应用聚合展示文件类型，被修改项置顶标红、勾选预览后一键恢复（支持浅色 / 深色 / 跟随系统）</sub></p>
</div>

---

## 为什么做 Latch？

在 Windows 上，刚装完或更新完某款办公、影音或网盘软件，`.pptx`、`.mp4`、`.png`、`.zip` 的默认打开方式往往在不知情时就被悄悄改掉。系统自带的「默认应用」设置需要逐个扩展名翻找，而不少老工具要么已经失效于 Windows 11 24H2+ 的 `UserChoiceLatest` 新哈希机制，要么粗暴关闭系统内核保护驱动。

**Latch** 用纯用户态 Rust 引擎与极简单画布桌面工作台解决这件事：
- **看得清**：按应用聚合所有常见扩展名，支持搜索任意自定义后缀或 URI 协议，拖入任意文件直达改默认；
- **改得快**：单选即时切换、按软件视角批量替换/接管同类格式、应用配置前勾选预览（Dry-Run），常规后缀免管理员生效；
- **守得住**：后台零轮询监听篡改，提供 Windows 11 原生透明磨砂右下角恢复浮窗、UCPD 系统保护连续确认向导、变更来源线索与高频改写统计。

---

## 核心特性

| 能力 | 说明 |
| :--- | :--- |
| **双代 Hash 原生读写** | 完整支持 Windows 10/11 传统 `UserChoice`（V0）与 Windows 11 24H2+ `UserChoiceLatest`（V1）哈希计算、免管理员直写与 Shell 回读校验。 |
| **无感防篡改与磨砂恢复浮窗** | 基于 Win32 零轮询监听；发现修改时在右下角弹出 `284×56px` Windows 11 原生 Acrylic 磨砂浮窗，直接点「恢复」或「保留」1 秒处理完毕，不打断当前工作。 |
| **系统保护连续确认向导** | 遇到受 Windows `UCPD.sys` 保护的多项格式时，提供连续进度条（`已完成 X / N`），逐项直达系统设置页并在监听到完成修改后自动勾绿跳转下一项。 |
| **变更来源线索与抢占统计** | 变更日志自动记录修改前后软件与运行中进程/更新线索，生成「高频改写统计」榜单并支持按软件点击筛选时间轴，快速揪出反复篡改默认关联的程序。 |
| **拖放直达与自定义后缀** | 拖入任意文件直接打开对应扩展名面板，拖入 `.exe` 自动预填便携软件注册；搜索框支持直接输入未收录后缀（如 `.toml` / `.epub` / `.dwg`）或协议查看并管理。 |
| **按软件批量替换、接管与设防** | 点击任意软件可将其占用的全部格式一键替换为其他软件、接管同类全部格式，或一键为该软件名下全部格式设置防篡改策略；「一键恢复全部」前提供对照勾选预览与自动快照。 |
| **配置对比合并与跨机同步** | 导入 JSON 配置时先展示「新增 / 覆盖 / 一致」差异预览并支持勾选合并；内置 3 套按本机软件动态生成的推荐模板；支持自定义同步目录（OneDrive）、程序旁 `data/` 便携模式与缺失软件替换向导。 |
| **失效打开方式体检与清理** | 纯 `HKCU` 用户态扫描已卸载软件在右键「打开方式」与 `Applications` 留下的失效路径（自动跳过当前默认、未挂载移动盘与网络路径），清理前自动备份。 |
| **中英双语与超轻托盘守护** | 内置简体中文 / English 双语界面（支持自动跟随系统或设置页实时切换）；关闭窗口后释放前端内存仅留纯 Rust 托盘与守护线程，右键菜单可直接切换配置。 |

---

## 界面预览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/records-light.png" alt="高频改写统计与变更来源线索时间轴" />
      <p align="center"><sub><strong>高频改写统计与来源线索</strong>：统计反复篡改默认关联的软件，附带进程与更新来源线索及一键筛选</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/alert-light.png" alt="右下角独立透明磨砂恢复浮窗" />
      <p align="center"><sub><strong>右下角磨砂恢复浮窗（284×56px）</strong>：Windows 11 原生 Acrylic 透明磨砂，单手 1 秒恢复或保留</sub></p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/defaults-dark.png" alt="深色模式单画布界面" width="840" />
      <p align="center"><sub><strong>深色外观</strong>：纯净中性深灰黑画布与单一钴蓝主色体系，全站通过 WCAG AA 对比度自动护栏校验</sub></p>
    </td>
  </tr>
</table>

---

## 下载与安装

前往 **[GitHub Releases](https://github.com/DrFanghaiz/latch/releases/latest)** 下载适用于 Windows 10 / 11 (x64) 的构建产物：

| 版本类型 | 文件名示例 | 特点与适用场景 |
| :--- | :--- | :--- |
| **便携单文件（免安装）** | `Latch-v0.5.0-x64-portable.exe` | 约 8.9 MB 单文件，双击即用；同目录新建 `data/` 文件夹自动切换便携存储模式，配套独立右下角磨砂恢复浮窗，不依赖系统 Toast。 |
| **NSIS 安装包（推荐日常）** | `Latch_0.5.0_x64-setup.exe` | 默认当前用户安装（无需管理员权限），自动适配中/英文向导，带开始菜单快捷方式与干净卸载。 |
| **MSI 安装包** | `Latch_0.5.0_x64_en-US.msi` | 标准 Windows Installer 封装，便于批量分发。 |

> **关于 Windows SmartScreen 提示**：开源版本暂未购买商业 EV 代码签名证书，首次运行可能触发 SmartScreen 提示，点击「更多信息 → 仍要运行」即可。每个 Release 均附带 `SHA256SUMS.txt` 以便校验完整性，所有构建产物均由本仓库 [GitHub Actions](.github/workflows/release.yml) 透明自动产出。

---

## 安全原则与 UCPD 保守策略

修改文件关联的工具最重要的前提是**透明与克制**。Latch 严格遵守以下边界：

| 场景 | Latch 的处理方式 |
| :--- | :--- |
| **常规文件后缀**（如 `.mp4`、`.png`、`.zip`、`.txt`、`.csv`、代码文件等） | 在 `HKCU` 下计算合法 V0 / V1 哈希直写并回读校验，全程免管理员权限。 |
| **受 Windows `UCPD.sys` 保护项**（如 `.pdf`、`http`/`https` 及部分 Win11 版本的 Office 格式） | **绝不禁用、修改或绕过内核驱动**；实写遇系统拦截时自动停止写入且不破坏原有配置，并通过精准 `ms-settings:defaultapps` DeepLink 引导连续确认。 |
| **数据与隐私** | 日常 **100% 本地离线、零遥测上报**；配置文件、还原点与审计日志以明文 JSON 存储在 `%LOCALAPPDATA%\Latch`（或用户指定的同步目录 / 便携 `data/`）。设置页「检查更新」为纯手动只读查询，仅在你点击按钮时访问 GitHub Releases。 |

---

## 项目结构

```text
latch/
├── crates/
│   ├── das-core/     # 核心 Rust 引擎：V0/V1 Hash、注册表扫描、PE 友好名与图标提取、DeepLink、配置/快照、零轮询 Watcher
│   ├── das-cli/      # 命令行工具：扫描、候选查询、配置捕获/比对/应用、回滚、DISM XML 导出、无害自测
│   └── das-poc/      # 系统环境探针与只读哈希校验工具
├── src-tauri/        # Tauri v2 桌面壳：系统托盘、单实例守护、Win11 Acrylic 恢复浮窗、进程线索采样与 IPC 命令
├── src/              # React + TypeScript 极简单画布工作台
├── scripts/          # 自动化 UI 对比度 / 文案 / 版本与打包护栏检查
└── docs/screenshots/ # README 2× 高清预览图
```

---

## 本地开发与 CLI

前置环境：Windows 10 / 11、Node.js 20+、`pnpm` 9+、Rust `stable`（通过 `rust-toolchain.toml` 自动管理）。

```bash
# 安装前端依赖
pnpm install

# 启动开发热重载
pnpm tauri dev

# 全量自动验证（UI 护栏 + TypeScript 类型检查 + Vite 打包 + Rust 工作区单测）
pnpm verify

# 运行端到端无害自测（仅使用临时合成后缀并自动清理，不改动真实关联）
cargo run -p das-cli -- self-test

# 构建独立单文件 latch.exe（内嵌前端资源）
pnpm build:exe

# 构建完整 Windows 安装包（NSIS / MSI）
pnpm tauri build
```

---

## 迭代路线图

完整开发与验证记录详见 [ROADMAP.md](ROADMAP.md) 与 [AGENTS.md](AGENTS.md)：

- [x] `v0.1.0` — Win10 / Win11 双代 Hash 引擎、配置比对、还原点回滚、便携 `.exe` 注册与托盘守护
- [x] `v0.2.0` — 单画布与纯净中性/钴蓝视觉体系、拖放直达、自定义后缀、按软件批量替换、Dry-Run 预览、托盘切换配置
- [x] `v0.3.0` — Win11 原生磨砂右下角恢复浮窗、UCPD 连续确认向导、OneDrive 目录同步与便携模式、跨机缺失软件替换、3 套智能模板
- [x] `v0.4.0` — 变更来源线索与高频改写统计榜单、设置页手动只读更新检查、CI 自动护栏接入与双语文档刷新
- [x] `v0.5.0` — 配置对比与合并导入、账本软件级一键防篡改保护、纯 HKCU 失效打开方式体检与安全清理、中英双语界面切换（自动 / 中文 / EN）

---

## 参与贡献与协议

欢迎通过 [Issues](https://github.com/DrFanghaiz/latch/issues) 反馈兼容性问题（特别是不同 Windows 版本与国产软件的关联特征）或提交 Pull Request，详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

- **开源协议**：本项目基于 **[GNU General Public License v3.0 (GPLv3)](LICENSE)** 开源。个人与开源项目可按 GPLv3 条款自由使用、修改与分发。
- **商业授权**：如需闭源商业集成、企业定制或独立商业授权，请联系作者另行获取许可。
- **技术参考**：Windows 11 `UserChoiceLatest`（V1）哈希算法参考自公开开源研究 [`cssxn/UserChoiceLatestHash`](https://github.com/cssxn/UserChoiceLatestHash)（MIT License）。
