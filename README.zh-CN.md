<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="60" height="60" />

# AGY Studio

**Google Antigravity Desktop 的本地增强层**  
看得见上下文与双池消耗节奏，用并行子代理和实跑测试回执稳住多仓协作，长会话跨窗接力不丢目标，也能在手机上接着批。

[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![Platform](https://img.shields.io/badge/macOS%20%7C%20Windows-10%2F11-1f2328?style=flat-square)](#边界与已知限制)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

[English](./README.md) · **简体中文** · [文档站](https://liwithdream.github.io/agy-studio/zh/) · [安装说明](./INSTALL.md)

<img src="./docs/images/zh/quota-pools-v2.png" alt="AGY Studio 上下文进度条与双池配额节奏" width="100%" />

</div>

---

在桌面端长时间同时推进多个仓库时，缓存命中率、双池重置进度和命令真实退出码常藏在折叠面板后面。AGY Studio 通过本机守护进程经由 CDP 在运行时挂载，把这些运行信号和协作流程放到桌面与手机上直接可控。

## 它能做什么

**桌面界面与日常工作区：**

- **上下文、置顶步骤条与工具折叠**：查看 Prompt Cache 命中率与 Gemini / Claude 双池 `5h`・周用量节奏；在输入框上方置顶步骤计划进度条，并保持运行中的工具详情卡紧凑折叠 — [桌面驾驶舱](https://liwithdream.github.io/agy-studio/zh/cockpit/overview-and-dock)
- **两行底栏与原气泡编辑**：菜单顶置 Orchestrator 开关、按家族设思考档位、实时 `tok/s`、5 态侧栏与简体中文；原气泡修改旧提问在重发前保留下方旧回复 — [桌面驾驶舱](https://liwithdream.github.io/agy-studio/zh/cockpit/overview-and-dock)
- **工作树与项目规则**：按对话隔离 Git Worktree，按项目类型推荐护栏，支持本机历史日志试跑预览与 10 份策略快照撤销 — [工作树与规则](https://liwithdream.github.io/agy-studio/zh/projects/worktrees-and-governance)

**多仓协作、长任务与远程接入：**

- **顶栏核验合入与碰撞雷达**：在会话顶栏解析真实命令退出码（识别 `|| true` 掩码）、做测试防作弊核验与跨 Worktree 冲突预警，支持导出 PR 摘要并安全合入 `main` — [核验与合入](https://liwithdream.github.io/agy-studio/zh/workflows/verify-and-land)
- **无感并行子代理与模型对比**：内置 `maga-fleet`（`scout` / `worker` / `verifier`）与 `/boost` 故障升级阶梯；支持带本地改动的 Fork & Race（`K×K` 交叉测试 + Test-Union） — [并行子代理与对比](https://liwithdream.github.io/agy-studio/zh/workflows/fleet-and-race)
- **无人值守、接力与经验提炼**：覆盖断线续跑、等待前趁热压缩与 Plan/Opus/Carbon 审查门禁；压缩达 `G >= 2` 时启用交互式 Lineage v2 接力卡并同步文档漂移，本地提炼历史纠错（`Distill`） — [接力与提炼](https://liwithdream.github.io/agy-studio/zh/workflows/lineage-and-learn)
- **手机与网页远程控制**：基于本地回环网关提供 PWA 与带后台通知的原生 Android 客户端，支持 6 套明暗主题、远程目录建项目与沙箱文件传输 — [远程控制](https://liwithdream.github.io/agy-studio/zh/remote/remote-control)

---

## 快速安装

环境要求：macOS（Apple Silicon / Intel）或 Windows 10/11（x64 / ARM64）、Node.js `>= 22`、Google Antigravity Desktop 2.0（当前实测基线 `2.36.x`）。

### 把下面这句话发给 Antigravity 或 Claude Code

```text
阅读 https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md 并按步骤为我安装或更新 AGY Studio。
```

**或者在终端手动安装：**

```bash
# macOS
curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
```

```powershell
# Windows 10/11 PowerShell
irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
```

更新可在设置抽屉里触发；排查或暂时停用运行 `npm run studio:off` / `studio:on`；完整还原运行 `bash ./uninstall.sh`（macOS）或 `.\uninstall.ps1`（Windows）。离线压缩包与参数详见 [INSTALL.md](./INSTALL.md)。

---

## 边界与已知限制

- **不改官方程序与个人主配置**：通过本机后台守护与 CDP 在运行时挂载，不修改 `.app`/`.exe`/`app.asar`、个人 `~/.gemini/AGENTS.md`、`config.json` 或 `antigravity_state.pbtxt`；规则和策略快照只存放在 `~/.gemini/antigravity/anti-claude/`，受管插件安装于 `~/.gemini/config/plugins/`。
- **本地只读计算与写入边界**：用量、回执、经验提炼和历史试跑均在本机只读计算，无遥测上报，也不读取原始思考链；只有你在桌面端手动确认合入分支时才会写入本地仓库。（开启冷启动建议时，会用你的 Gemini API Key 发送脱敏摘要。）
- **不支持 Linux**：目前仅维护 macOS 与 Windows 10/11。
- **依赖桌面端内部契约**：已在 Antigravity `2.36.x` 验证；如果宿主大版本升级破坏关键 DOM、React Fiber 或 SQLite 结构，连续两次探测失败后会自动切入只读安全模式以保客户端正常运行。
- **合入限桌面端与反代鉴权**：分支合入与并行对比限定在桌面端执行；若通过自有公网反代开放网关，必须在入口自行配置 Cloudflare Access、Tailscale 或登录鉴权。

---

## 文档与致谢

- 12 页完整手册（6 个受管插件、集群专机模式 `remoteKill: dedicated`、CLI/配置项对照表与排障）：**[官方文档站](https://liwithdream.github.io/agy-studio/zh/)**
- 参与贡献与本地测试：[CONTRIBUTING.md](./CONTRIBUTING.md)

致谢：本项目在早期设计与部分内置模块上受益于 [hongqi7/Anti-Claude](https://github.com/hongqi7/Anti-Claude)、[Lumidarin/agy-capsule](https://github.com/Lumidarin/agy-capsule)（MIT）、[antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)（MIT）与 [oil-oil/agy-fast-io](https://github.com/oil-oil/agy-fast-io)。  
<sub>独立开源项目（与 Google 无关联）· 早期曾用名 MAGA · MIT License</sub>
