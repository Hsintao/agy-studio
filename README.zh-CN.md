<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="60" height="60" />

# AGY Studio

**Google Antigravity Desktop 的本地增强层**  
用按对话隔离的 Git Worktree、实跑测试退出码核验、并行子代理协同、长会话接力与手机远程审批，补齐多仓库并发工程工作流。

[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![Platform](https://img.shields.io/badge/macOS%20%7C%20Windows-10%2F11-1f2328?style=flat-square)](#边界与已知限制)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

[English](./README.md) · **简体中文** · [文档站](https://liwithdream.github.io/agy-studio/zh/) · [安装说明](./INSTALL.md)

<img src="./docs/images/zh/projects-hub-v2.png" alt="AGY Studio 多仓库工作区中心：展示活跃 Git Worktree 分支、运行中子代理、后台命令、审批锁与侧栏状态" width="100%" />

</div>

---

在桌面端同时推进多个 Git 仓库和长任务时，共用工作区容易相互覆盖，Shell 管道会掩盖非零失败退出码，长对话压缩几次后也容易丢失初始边界，离桌时还会卡在审批阻塞上。AGY Studio 通过本机后台守护进程经由 CDP 运行时挂载，在不改动官方程序文件的前提下补齐这些工程链路。

## 它能做什么

**多仓协作、并行协同与远程接入：**

- **顶栏核验合入与碰撞雷达**：在会话顶栏解析真实命令退出码（识别 `|| true` 掩码）、做测试防作弊核验与跨 Worktree 冲突预警，支持导出 PR 摘要并安全合入 `main` — [核验与合入](https://liwithdream.github.io/agy-studio/zh/workflows/verify-and-land)
- **工作树隔离与项目规则**：按对话隔离 Git Worktree，按项目类型推荐护栏，支持本机历史日志离线试跑、10 份策略快照撤销、`.agents/locks.json` 与专机 `remoteKill: dedicated` 模式 — [工作树与规则](https://liwithdream.github.io/agy-studio/zh/projects/worktrees-and-governance)
- **无感并行子代理与模型对比**：内置 `maga-fleet`（`scout` / `worker` / `verifier`）与 `/boost` 故障升级阶梯；支持带本地改动的 Fork & Race（`K×K` 交叉测试 + Test-Union） — [并行子代理与对比](https://liwithdream.github.io/agy-studio/zh/workflows/fleet-and-race)
- **无人值守、长会话接力与手机审批**：覆盖断线续跑、趁热压缩与 Plan/Opus/Carbon 审查门禁；压缩达 `G >= 2` 时启用交互式 Lineage v2 接力卡并本地提炼经验（`Distill`），配合本地回环 PWA 与原生 Android 后台通知完成远程审批和传文件 — [接力与提炼](https://liwithdream.github.io/agy-studio/zh/workflows/lineage-and-learn) · [远程控制](https://liwithdream.github.io/agy-studio/zh/remote/remote-control)

**桌面驾驶舱与日常体验：**

- **置顶步骤条与工具详情自动折叠**：将 `update_steps` 执行计划固定在输入框上方，并保持运行中的工具详情卡紧凑折叠（保留审批展开与手动点开） — [桌面驾驶舱](https://liwithdream.github.io/agy-studio/zh/cockpit/overview-and-dock)
- **两行底栏与原气泡编辑**：菜单顶置 Orchestrator 开关、按家族设思考档位、实时 `tok/s`、5 态侧栏与简体中文；原气泡修改旧提问在重发前保留下方旧回复 — [桌面驾驶舱](https://liwithdream.github.io/agy-studio/zh/cockpit/overview-and-dock)
- **上下文与双池消耗概览**：在右侧概览看板查看 Prompt Cache 命中率与 Gemini / Claude 双池 `5h`・周用量节奏刻度 — [桌面驾驶舱](https://liwithdream.github.io/agy-studio/zh/cockpit/overview-and-dock)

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
