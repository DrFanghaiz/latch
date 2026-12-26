# Security Policy

## 安全设计原则

Latch 的核心定位是透明、克制、用户态运行的桌面工具：

1. **按当前用户管理**。默认应用和打开方式的修改面向当前用户。数据默认保存在 `%LOCALAPPDATA%\Latch`，也可选择自定义目录或便携模式。
2. **不绕过系统保护**：绝不禁用、修改或注入 Windows `UCPD.sys` 内核驱动；仅通过白名单校验的 `ms-settings:` 协议引导用户至系统设置。
3. **本地处理与手动检查更新**。管理默认应用无需联网。点击「检查更新」会请求 [GitHub 最新发布信息](https://api.github.com/repos/DrFanghaiz/latch/releases/latest)，不会附带配置、设备标识或已安装程序列表。
4. **核对与还原**。按配置修改默认应用前会备份原状态。撤销清理需要有效的原始备份，遇到已存在的打开方式记录会跳过。分享日志或备份前，请隐去用户名和本机路径。

## 报告安全漏洞

如果你发现 Latch 存在安全隐患（例如命令注入、任意协议跳转、越权文件写入等），请**不要**在公开 Issue 中直接披露利用细节：

- 请优先通过 GitHub 仓库的 **Security → Report a vulnerability**（Private Vulnerability Reporting）私密提交，或联系维护者 `@DrFanghaiz`。
- 收到报告后我们会在核实问题后尽快提供修复版本并在发布说明中致谢。
