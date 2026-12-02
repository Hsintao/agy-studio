# 架构设计与安全边界

AGY Studio 在架构上围绕“零侵入、可审计、可随时暂停与完整还原”构建每一层边界。

## 1. 官方客户端 `0 bytes` 改动

AGY Studio 绝不修改、解包或替换任何 Google Antigravity Desktop 官方二进制文件：

- macOS：`/Applications/Antigravity.app` —— **零改动（`0 bytes`）**
- Windows：`Antigravity.exe` 与 `app.asar` —— **零改动（`0 bytes`）**
- 代码签名、macOS 公证与官方自动更新机制全部保持完整。

全部增强仅在运行时通过单个用户级本地守护进程（macOS `com.antigravity.anti-claude.daemon`；Windows `AGYStudioDaemon`）经本地 Chrome DevTools Protocol（CDP）挂载。

---

## 2. 宿主配置文件严格只读

AGY Studio 的全部状态与配置隔离在 `~/.gemini/antigravity/anti-claude/` 及 `~/.gemini/config/plugins/` 下，下列宿主文件严格保持**只读**：

| 文件路径 | 边界保证 |
| :--- | :--- |
| `~/.gemini/config/config.json` | 严格只读（由 CI 静态无写入守卫测试强制校验） |
| `~/.gemini/antigravity/antigravity_state.pbtxt` | 严格只读 |
| `~/.gemini/AGENTS.md` | 全新安装绝不触碰；可选 `fast-io` 规则独立打包为 `maga-fast-io` 插件 |
| `~/.gemini/antigravity/conversations/*.db` | 仅本地只读统计（用量、配额与实时状态） |

随时可零写入预览完整受管边界：

```bash
node studio/cli.mjs plan
```

---

## 3. 零遥测与零原始思维链（CoT）外泄

- **100% 本地计算**：上下文占比、双池配额、决策收件箱、交付回执与自适应治理历史试跑预览全部在本机完成，**无任何远程遥测上报**。
- **严格隔离原始思维链**：`handoff-transcript.mjs`、`receipt-transcript.mjs` 与 `governance-replay.mjs` 显式跳过 `thinking`、`rawThinking`、`thought` 及原始工具 stdout 正文，仅提取脱敏命令、退出码、文件路径、用户提问与显式检查点。
- **永不静默推送远端**：无头合入（`receipt-service.mjs`、`race-service.mjs`、`decision-inbox.mjs`）强制校验 40 位 `HEAD` SHA 乐观锁、先跑 `git merge-tree --write-tree` 冲突预检、严格遵守仓库原有 Git 钩子、失败自动原子回滚，且**绝不自动执行 `git push`**。

---

## 4. 前端流畅度与工程守卫

高频流式输出下，注入脚本一旦滥用 DOM 监听或重选择器就会拖慢整窗。AGY Studio 通过自动化 CI 回归（`test/studio.test.mjs`）机械化守住以下底线：

- **单一根观察者（`MagaKernel`）**：全部 UI 模块共享 `studio/core/kernel.mjs` 统一调度，禁止各自创建独立 `MutationObserver` 循环。
- **零全局 CSS `:has()`**：所有样式表禁用全局 `:has()` 选择器，改由 `studio/core/dom-flags.mjs` 维护轻量状态标记。
- **纯叶子文本更新**：实时 `tok/s` 与 TTFT 指标仅更新文本叶子节点，不触发子树重建。
- **克制动效**：侧栏 5 态动效仅使用 GPU 合成的 `transform`/`opacity` 关键帧，并自动响应系统减弱动效与插件动效开关。
- **模块体积上限**：全部受控源码严格控制在 `< 2,000` 行以内（`test/size-baseline.json` `oversizeRatchet: {}`）。

---

## 5. 双系统原生适配（macOS 与 Windows 10/11）

- **macOS（`darwin`）**：使用用户级 `LaunchAgent` 守护并自动透传终端代理环境变量。
- **Windows 10/11（`win32`）**：采用无黑框计划任务守护（`conhost.exe --headless`，受限组策略环境回退 Startup `.vbs`）、原生 8.3 短路径规范化（`realpathSync.native`）、Named Pipe IPC 与 Unicode 安全解压，并在 CI 中持续运行中文 + 空格 + 括号路径回归矩阵。
- **回归测试基线**：**`430+`** 项隔离跨平台单元测试与架构守卫在 `macos-latest` 与 `windows-latest` 双端 CI 全部通过。
