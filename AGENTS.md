# Latch 项目工程守则与防复发约束

> 本文档持久化记录本仓库已发生过的真实问题、根本原因及永久性工程约束。任何 Agent（Antigravity / Codex / Claude）在本仓库开发、修改或发版前必须遵守以下规则。

---

## 1. 核心构建与运行红线

1. **禁止用裸 `cargo build --release` 交付 `latch.exe`**
   - **历史根因**：裸 `cargo build --release -p latch` 默认不开启 Tauri v2 `custom-protocol` 特性，会导致产出的 `latch.exe` 尝试连接开发服 `http://localhost:1420` 报错白屏。
   - **永久约束**：构建单文件桌面程序必须统一使用 `pnpm build:exe`（即 `tauri build --no-bundle`），并确认 `src-tauri/Cargo.toml` 保留 `custom-protocol` 特性。
2. **禁止在开发测试中修改宿主真实文件关联或正式用户数据**
   - 任何注册表写入自测必须只操作无害测试后缀并清理；界面实机测试必须使用独立临时 `LOCALAPPDATA` 目录或 `dist/` 无头浏览器预览。
3. **不绕过 Windows `UCPD.sys`**
   - 严禁修改、停用内核驱动或注册表保护策略；遇 `ERROR_ACCESS_DENIED` 一律走白名单 `ms-settings:` 深链引导用户到系统设置确认。
4. **Rust COM 结构体字段顺序红线（防 `0xc0000005` 崩溃）**
   - **历史根因**：Rust 结构体字段按声明顺序从上到下 `Drop`。`AssocQuerySession` 曾把 `_com: ComGuard` 写在 `reg: IApplicationAssociationRegistration` 之前，导致在新线程上先调用 `CoUninitialize()` 再释放 COM 接口触发 `STATUS_ACCESS_VIOLATION`。
   - **永久约束**：任何持有 COM 接口与 `ComGuard` 的结构体，必须把所有 COM 接口字段声明在 `_com: ComGuard` **之前**，并保留 `das-core` 独立新线程 `AssocQuerySession` 创建/释放回归测试。

---

## 2. UI 视觉、配色与上手体验铁律

每次新增或改动任何前端功能，只要改变了界面元素，**必须同步微调对应区域的布局、间距、配色与文案**，并遵守以下已确认原则（详见 [DESIGN.md](./DESIGN.md)）：

1. **纯净中性表面 + 单一主色系**
   - 浅色：纯净微冷中性灰白（画布 `#f5f6f8`、顶栏与内容面 `#ffffff`），禁止发黄/偏绿暖底。
   - 深色：纯粹中性深灰黑（画布 `#111214`、顶栏 `#16171a`、内容面 `#191b1f`），禁止发闷偏棕底。
   - 主色：全站统一使用深钴蓝（`#245bdb` / `#2f65d8`）衍生主按钮、激活下划线、悬停反馈与已保护微点。
   - 异常色：红色严格仅用于被修改项的小圆点/扩展名提示与删除确认，**禁止大面积粉色或红棕色报警背景墙**，禁止在普通列表项上堆砌红/绿/蓝/黄多色圆点或橙色盾牌。
2. **深色模式控件物理层级不得倒置**
   - **历史根因**：深色模式下直接复用 `--bg-surface` 作为分段滑块、复用更亮的 `--bg-subtle` 作为轨道，导致选中滑块比背景槽更暗、视觉凹陷。
   - **永久约束**：分段选择器与策略条必须使用独立变量 `--seg-track`（深色更暗 `#101114`）与 `--seg-thumb`（深色更亮 `#2a2d35`），由 `pnpm check:ui` 自动校验相对亮度。
3. **浮层菜单必须完全不透明**
   - **历史根因**：`--bg-elevated` 使用 `rgba(..., 0.96)` 时，底层文字与红点会穿透菜单造成重影。
   - **永久约束**：`--bg-elevated` 必须保持纯色不透明 Hex，由 `pnpm check:ui` 自动校验。
4. **Windows 中英混排字重统一**
   - **历史根因**：`font-weight: 550` 在 Windows 上仅对拉丁可变字体生效，微软雅黑回退为 `400`，导致中英文应用名粗细割裂。
   - **永久约束**：禁止使用 `font-weight: 550` 等非标准字重，统一使用 `400 / 500 / 600`，由 `pnpm check:ui` 自动校验。
5. **面向普通用户的零黑话文案与交互顺序**
   - **历史根因**：过度使用内部隐喻词（`锁扣`、`脱扣`、`扣回`）或无字图标、以及在详情抽屉里把“保护策略”放在“更换软件”前面，导致新用户不知如何下手。
   - **永久约束**：
     - 界面一律使用大白话（`我的配置`、`默认打开方式`、`防篡改保护`、`一键恢复全部`、`保留当前`、`历史`、`便携软件`、`设置`），禁止在主工作区出现 `锁扣 / 脱扣 / 扣回 / WebView2 / RegNotifyChangeKeyValue`（由 `pnpm check:ui` 自动拦检）。
     - 顶栏高频入口必须带清晰中文标签（仅刷新图标除外），且 `880×580` 最小窗口不得折行或遮挡。
     - 扩展名检视器保持「先展示默认打开方式供切换，再展示防篡改保护」。
6. **右下角独立通知浮窗必须保持极轻透明磨砂通知胶囊形态**
   - **历史根因**：初版浮窗套用了弹窗的“顶栏 + 表格体 + 底栏三段式”与 `384×220px` 尺寸；后续版本虽缩小至 `304×68px`，但未调用 `DwmExtendFrameIntoClientArea(-1)` 且在 Win11 Acrylic 之上叠加高不透明度 CSS（`0.56`）与厚重红色盾牌方块，导致通透感与轻量感不足。
   - **永久约束**：独立通知窗口必须为 `≤296×64px`（当前 `284×56px`，由 `latch` 单元测试 `test_alert_window_stays_compact_lightweight` 固化）的极简水平双行布局 + Win11 原生透明磨砂（`transparent(true)` + `Effect::Acrylic` + `DwmExtendFrameIntoClientArea(-1)` + `DWMWCP_ROUND` + `DWMWA_USE_IMMERSIVE_DARK_MODE`），原生 Acrylic 态下前端叠加底色不透明度保持在 `≤0.14`，采用无边框轻柔半透胶囊按钮（禁止厚重盾牌图标框与三段式分隔条），并支持悬停暂停的自动消失。
7. **可滚动抽屉子块严禁被 Flexbox 纵向压缩截断**
   - **历史根因**：`.das-sheet-body` 使用 `display: flex; flex-direction: column; overflow-y: auto;`，当直接子块（如 `.lt-culprit-box`）带 `overflow: hidden` 且未声明 `flex-shrink: 0` 时，浏览器会压缩子块高度而非触发抽屉滚动，导致卡片文字被拦腰裁切。
   - **永久约束**：`.das-sheet-body > *` 必须保留 `flex-shrink: 0;`，由 `pnpm check:ui` 自动拦检。

---

## 3. 每次提交与发版前的必跑自动检查

在任何涉及前端或后端的改动完成后，按顺序执行以下验证，全部零错误方可交付：

1. `pnpm check:ui` — 运行 [scripts/check-ui-guardrails.mjs](./scripts/check-ui-guardrails.mjs)，自动校验：
   - Light / Dark 全部核心前景背景组合的 WCAG AA 对比度（≥ `4.5:1`）
   - 深色分段滑块亮度 > 轨道亮度
   - 浮层背景为纯不透明色值
   - 零 `font-weight: 550`
   - 零禁用黑话字符串出现在用户界面组件中
   - `package.json` 与 `src-tauri/Cargo.toml` 独立 exe 构建配置完整
2. `pnpm build` — TypeScript 严格类型检查（`tsc --noEmit`）+ Vite 生产打包
3. `cargo test --workspace` — Rust 核心与桌面端单元测试全部通过
4. **视觉核查（涉及 UI 改动时）**：使用无头 Chromium 在 `1120×740`（浅色/深色、含无配置冷启动态与启用配置态、以及新增抽屉/弹窗）与 `880×580`（最小窄窗）下抓取 2× 截图并目视检查无溢出、无截断、无异常大片空白、无控制台报错。
5. `pnpm build:exe` — 打包内嵌前端资源的独立发布版 `target/release/latch.exe`。
