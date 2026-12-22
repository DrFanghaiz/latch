# Security Policy

## 安全设计原则

Latch 的核心定位是透明、克制、用户态运行的桌面工具：

1. **零管理员权限**：所有写入严格限定在当前用户注册表（`HKCU`）与应用本地目录（`%LOCALAPPDATA%\Latch`）。
2. **不绕过系统保护**：绝不禁用、修改或注入 Windows `UCPD.sys` 内核驱动；仅通过白名单校验的 `ms-settings:` 协议引导用户至系统设置。
3. **零网络与零遥测**：主程序不发起任何外部网络连接，不收集或上传用户 SID、MachineId、文件路径或已安装程序列表。
4. **安全回滚**：执行写入前保留原状态，写入失败时不清理已存在的有效关联，也不产生无效快照残留。

## 报告安全漏洞

如果你发现 Latch 存在安全隐患（例如命令注入、任意协议跳转、越权文件写入等），请**不要**在公开 Issue 中直接披露利用细节：

- 请优先通过 GitHub 仓库的 **Security → Report a vulnerability**（Private Vulnerability Reporting）私密提交，或联系维护者 `@DrFanghaiz`。
- 收到报告后我们会在核实问题后尽快提供修复版本并在发布说明中致谢。
