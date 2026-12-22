# Latch

轻量的 Windows 默认应用管理与防篡改工具。  
A lightweight Windows default file association manager & tamper guardian built with Rust and Tauri v2.

> 当前处于持续打磨阶段，暂未发布正式版本。

## 核心特性

- **快速管理与切换**：按分类浏览或搜索常见文件类型与协议，常规后缀免管理员权限即时生效（兼容 Windows 10 / 11 `UserChoice` V0 与 `UserChoiceLatest` V1 双代 Hash）。
- **配置档案与一键恢复**：将当前默认打开方式保存为配置档案（JSON / 微软 DISM XML），当第三方软件悄悄篡改关联时一目了然并一键恢复。
- **自动还原快照**：每次切换或批量恢复前自动保存修改前状态，随时可撤销回滚。
- **便携软件支持**：免管理员在当前用户空间（`HKCU`）为免安装 `.exe` 注册关联。
- **超轻后台守护**：基于 Win32 `RegNotifyChangeKeyValue` 零轮询监听；关闭窗口释放 WebView2 进程，仅保留纯 Rust 托盘与守护线程，支持单实例唤起。

## 安全与保守策略

- **不关闭系统保护**：不禁用、不绕过 Windows `UCPD.sys` 内核驱动。常规格式直写恢复，受 UCPD 保护的高敏感项（如 `.pdf`、`http`/`https`、Office）自动降级为一键跳转对应应用系统设置页。
- **免管理员权限**：全部配置与写入均在当前用户空间完成。
- **本地运行、零遥测**：无任何联网上报或后台收集行为，完整 Hash 与注册表逻辑完全公开可审计。

## 本地开发

前置环境：Windows 10 / 11、Node.js 20+、`pnpm`、Rust `stable`（通过 `rust-toolchain.toml` 自动管理）。

```bash
# 安装前端依赖
pnpm install

# 开发热重载
pnpm tauri dev

# 运行核心引擎单元测试
cargo test --workspace

# 构建独立单文件 latch.exe（内嵌前端资源）
pnpm build:exe

# 构建完整 Windows 安装包（NSIS / MSI）
pnpm tauri build
```

## 路线图

- [x] Win10 / Win11（含 24H2+ `UserChoiceLatest` V1）双代 Hash 读写与回读校验
- [x] 配置档案、偏离比对、自动快照回滚、DISM XML 导出
- [x] 便携 `.exe` 免管理员注册、零轮询托盘守护、单实例防多开
- [x] 浅色 / 深色 / 跟随系统主题
- [ ] 按分类一键批量设置默认应用
- [ ] 读取 `.exe` 产品元数据以优化无友好名程序的展示
- [ ] 正式安装包发布与签名分发

## 开源协议

本项目基于 **[GNU General Public License v3.0 (GPLv3)](LICENSE)** 开源。

- 个人与开源项目可按 GPLv3 条款自由使用、修改与分发。
- 如需闭源商业集成或独立商业授权，请联系作者获取另行授权。
