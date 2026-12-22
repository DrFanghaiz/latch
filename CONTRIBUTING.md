# 参与贡献 / Contributing to Latch

感谢你对 **Latch** 的关注！欢迎提交问题反馈、兼容性报告或代码改进。

## 提交 Issue

- **Bug 反馈**：请在报告中附上「设置 → 系统」页显示的 Windows 版本号、写入模式（V0/V1）和 UCPD 状态，以及涉及的具体扩展名与目标应用。
- **兼容性线索**：不同 Windows 11 更新与第三方软件（如办公套件、播放器、看图与网盘客户端）对注册表的写法差异较大，欢迎提供复现环境帮助完善识别规则。

## 本地开发环境

前置工具：
- Windows 10 / 11
- Node.js 20+ 与 `pnpm` 9+
- Rust `stable`（项目根目录的 `rust-toolchain.toml` 会由 `rustup` 自动切换）

```bash
pnpm install
pnpm tauri dev
```

## 提交 PR 前检查

请确保在本地通过以下全部检查：

```bash
pnpm build
cargo test --workspace
cargo run -p das-cli -- self-test
cargo check -p latch --features custom-protocol
```

## 设计与安全底线

- **严禁绕过或禁用 `UCPD.sys`**：所有受系统保护的扩展名均走保守降级引导至系统设置，不接受关闭内核驱动或篡改系统受保护键的 PR。
- **严禁引入联网遥测**：Latch 保持 100% 本地离线运行。
- **开源协议**：向本仓库提交的代码贡献默认按 [GNU GPLv3](LICENSE) 协议发布。
