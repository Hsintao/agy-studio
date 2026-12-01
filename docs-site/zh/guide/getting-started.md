# 安装、暂停与卸载

AGY Studio 通过一个轻量本地后台守护进程与受管运行时插件挂载到 **Google Antigravity Desktop 2.0**，不改动官方客户端任何一字节。

## 环境要求

- **操作系统**：macOS（Apple Silicon / Intel）或 Windows 10/11（x64 / ARM64）。*暂不支持 Linux。*
- **运行环境**：Node.js `>= 22`（运行 `node -v` 检查）。
  - macOS：`brew install node`（或使用 `nvm` / `fnm`）
  - Windows：`winget install OpenJS.NodeJS.LTS`
- **宿主客户端**：Google Antigravity Desktop 2.0（已在 `2.36.x` 实机验证）。

---

## 方式一：让 Agent 自动安装（推荐）

直接把下面这句话发给 **Antigravity** 或 **Claude Code**：

```text
阅读 https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md 并按步骤为我安装或更新 AGY Studio。
```

Agent 会严格按照 `INSTALL.md` 的三级回退策略执行（标准稳定版 → 预编译 Release 压缩包 → 终端命令交接），不会在运行中途自行杀掉当前 Antigravity 会话，并在完成后自动运行 `doctor` 核验。

---

## 方式二：手动在终端安装

默认安装并跟踪最新 `stable` 稳定版 Release 标签：

::: code-group

```bash [macOS Terminal]
# 默认安装最新稳定版（想先看变动清单可下载后加 --plan）
curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
```

```powershell [Windows 10/11 PowerShell]
# 默认安装最新稳定版（本地执行 .\install.ps1 可加 -Plan 预览）
irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
```

:::

::: tip 写入磁盘前先预览清单（`--plan`）
运行 `node studio/cli.mjs plan`（或在安装脚本附加 `--plan` / `-Plan`），可零写入打印全部受管路径与绝不触碰的宿主文件清单。
:::

---

## 方式三：预编译 Release 压缩包（免 `git` 与 `npm`）

在代理受限或未装 `git` 的环境下，可直接从 [GitHub Releases](https://github.com/LiWithDream/agy-studio/releases) 下载对应平台的预编译包：

- **macOS**：下载 `agy-studio-v*-macos.tar.gz`，解压后执行 `bash ./install.sh`
- **Windows**：下载 `agy-studio-v*-windows.zip`，解压后执行 `powershell -ExecutionPolicy Bypass -File .\install.ps1`

压缩包已内置打包好的 `user/custom.js` 与 `studio/prebuilt/studio-entry.js`，安装脚本会自动跳过 `npm`。

---

## 常用安装参数

| 参数（macOS / Windows） | 作用 |
| :--- | :--- |
| `--plan` / `-Plan` | 零写入预览受管路径与未改动宿主文件清单 |
| `--with-rules` / `-WithRules` | 启用可选的 `maga-fast-io` 规则插件（绝不改写 `~/.gemini/AGENTS.md`） |
| `--no-auto-relaunch` / `-NoAutoRelaunch` | 持久化关闭冷启动自动拉起，仅在手动带 CDP 启动（如 Windows 开始菜单快捷方式）时挂载；随时用 `--auto-relaunch` / `-AutoRelaunch` 恢复 |
| `-NoShortcut` *（仅 Windows）* | 跳过创建 **Antigravity (AGY Studio)** 开始菜单快捷方式 |
| `--channel edge` / `-Channel edge` | 跟踪 `main` 最新开发提交而非稳定版 Release 标签 |

---

## 验收与健康检查（`doctor`）

进入安装目录（macOS 默认 `~/.local/share/agy-studio` 或 `~/Developer/agy-studio`；Windows 默认 `$env:LOCALAPPDATA\agy-studio`）运行诊断：

```bash
cd ~/.local/share/agy-studio && node studio/cli.mjs doctor
```

确认关键字段：
- `ok: true`
- `daemonPointsToStudio: true`
- `studioBundle.jsInjected: true`

若 `cdpStatus` 为 `"pending_restart"`，手动退出并重新打开一次 Antigravity Desktop 即可；挂载后日常界面更新自动热生效。

---

## 一键更新、秒级暂停与干净卸载

### 应用内一键自更新
打开 Antigravity 内的 **AGY Studio 设置抽屉**，点击检查更新即可一键升级，校验失败自动回滚。

### 不卸载临时暂停与恢复（`studio:off` / `studio:on`）
排障或对比原版表现时，可一行命令暂停注入，所有偏好、用量历史与仓库治理策略均原样保留：

```bash
# 暂停所有运行时界面注入与后台 Auto-Compact 派发
npm run studio:off

# 随时一键恢复
npm run studio:on
```

后台服务会在约 2.5 秒内感知切换并干净卸除注入界面。

### 干净卸载
完整移除运行时注入、受管插件与用户级守护进程，保留你的全部对话与个人配置：

::: code-group

```bash [macOS]
cd ~/.local/share/agy-studio && bash ./uninstall.sh
```

```powershell [Windows PowerShell]
Set-Location "$env:LOCALAPPDATA\agy-studio"; .\uninstall.ps1
```

:::

## 触碰与绝不触碰的边界清单

- **仅管理**：
  - `~/.gemini/antigravity/anti-claude/`（运行时产物、偏好、本机项目治理策略与快照）
  - 用户级后台守护（macOS `~/Library/LaunchAgents/com.antigravity.anti-claude.daemon.plist`；Windows 无黑框计划任务 `AGYStudioDaemon`）
  - `~/.gemini/config/plugins/` 下 4 个默认受管插件（`maga-opus-gate`、`maga-auto-compact`、`maga-git-workflow`、`maga-anchors`）及可选 `maga-fast-io`
- **绝不修改**：
  - 官方二进制（`/Applications/Antigravity.app`、`Antigravity.exe`、`app.asar` —— `0 bytes` 改动）
  - `~/.gemini/config/config.json`（严格只读）
  - `~/.gemini/antigravity/antigravity_state.pbtxt`（严格只读）
  - `~/.gemini/AGENTS.md`（全新安装完全不碰）
  - 对话 SQLite 数据库（仅本地只读统计）
