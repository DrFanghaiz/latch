# 参与贡献 / Contributing to Latch

感谢你对 **Latch** 的关注！欢迎提交问题反馈、兼容性报告或代码改进。

## 提交 Issue

- **Bug 反馈**：请在报告中附上「设置 → 关于与环境」显示的 Windows 版本号、文件关联版本和 Windows 保护状态，以及涉及的具体扩展名与目标应用。
- **兼容性线索**：不同 Windows 11 更新与第三方软件（如办公套件、播放器、看图与网盘客户端）对注册表的写法差异较大，欢迎提供复现环境帮助完善识别规则。

## 本地开发环境

前置工具：
- Windows 10 / 11
- Node.js 20+ 与 `pnpm` 9+
- Rust `stable`（项目根目录的 `rust-toolchain.toml` 会由 `rustup` 自动切换）

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```

## 提交 PR 前检查

请确保在本地通过以下全部检查：

```powershell
pnpm verify
cargo check -p latch --features custom-protocol
pnpm build:exe
```

`pnpm verify` 会检查界面规则、构建前端并运行 Rust 测试。测试桌面程序时请使用隔离的临时目录和专用测试后缀，保留日常配置与系统默认应用。

## 设计与安全底线

- **严禁绕过或禁用 `UCPD.sys`**：所有受系统保护的扩展名均走保守降级引导至系统设置，不接受关闭内核驱动或篡改系统受保护键的 PR。
- **严禁引入联网遥测**。管理默认应用可离线完成，检查新版本只由用户手动触发。
- **开源协议**：向本仓库提交的代码贡献默认按 [GNU GPLv3](LICENSE) 协议发布。
