<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="68" height="68" />

# AGY Studio

<h3>每一步看得见，每个项目互不干扰，长任务跑得完。</h3>

<sub>Google Antigravity Desktop 的零侵入工程增强层</sub>

<br /><br />

[English](./README.md) · **简体中文**

[![GitHub Stars](https://img.shields.io/github/stars/LiWithDream/agy-studio?style=flat-square&logo=github)](https://github.com/LiWithDream/agy-studio/stargazers)
[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![macOS & Windows](https://img.shields.io/badge/支持平台-macOS%20%7C%20Windows-1f2328?style=flat-square&logo=apple&logoColor=white)](#platforms)
[![Antigravity](https://img.shields.io/badge/Antigravity-Desktop%202.0-4285F4?style=flat-square)](#interface-and-usage)
[![内置中文界面](https://img.shields.io/badge/界面语言-内置简体中文-10B981?style=flat-square)](#interface-and-usage)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

复制一段提示词交给 Agent 即可自动安装 → **[快速开始](#quick-start)**

<table>
  <tr>
    <td align="center" width="216" valign="top">
      <a href="#interface-and-usage"><img src="./docs/images/icons/section-craft.png" width="36" height="36" alt="" /></a><br />
      <a href="#interface-and-usage"><b>界面与用量</b></a><br />
      <sub>过程看得见 · 额度算得清</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#parallel-projects"><img src="./docs/images/icons/pillar-parallel.png" width="36" height="36" alt="" /></a><br />
      <a href="#parallel-projects"><b>多项目并行</b></a><br />
      <sub>一个对话 · 一个工作树</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#review-gate"><img src="./docs/images/icons/pillar-review.png" width="36" height="36" alt="" /></a><br />
      <a href="#review-gate"><b>跨模型复核</b></a><br />
      <sub>关键一步 · 换个视角审</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#long-runs"><img src="./docs/images/icons/pillar-autopilot.png" width="36" height="36" alt="" /></a><br />
      <a href="#long-runs"><b>长任务续航</b></a><br />
      <sub>压缩不失忆 · 断流能续跑</sub>
    </td>
  </tr>
</table>

<img src="./docs/images/demo-cockpit-v2.webp" alt="AGY Studio 全流程界面演示：透明工作区与用量看板、独立 Worktree 与 @file 引用、Review Gate 跨模型把关及 G3 交接新对话" width="100%" />

<sub><i>透明对话流与实时用量 → 切入独立 Worktree 引用未提交改动 → 关键节点唤起高阶模型复核 → 带上进展交接至新对话（画面内指标为演示数据）。</i></sub>

</div>

---

原版 Antigravity 的模型底座足够强，但日常交互多少隔着一层黑箱：回合一结束中间过程全被收起，几场后台对话挂着同一种转圈，双池额度还剩多少、花在了哪个项目也无从得知。一旦同时推进多个代码库或连续跑上几小时，目录共用串分支与多轮压缩失忆便会频繁打断节奏。

**AGY Studio** 先把每天盯上八小时的界面做透、改顺，再在底层补齐支撑多线与长程研发的三套核心机制。

---

<a id="interface-and-usage"></a>

## <img src="./docs/images/icons/section-craft.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;每天都在用的界面：过程透明，操控顺手，额度可见

### 对话主屏：留住推理脉络，原气泡里直接改提问

回合结束后不再把所有过程塞进一个 `Worked for Xs` 黑盒——模型写给你的阶段性思路会自动展开保留，纯工具读写在旁侧透出一行改动摘要，超长代码块自动收起预览。想改之前的某句提问时，点击即可**直接在原消息气泡内展开编辑**：确认「重发」前下方回复完好留在屏幕上供你对照，还可独立开关「同步撤回文件」或按 `Esc` 随时取消。

<img src="./docs/images/demo-stream-edit-v2.webp" alt="自动保留阶段思路说明、长代码折叠与原气泡内就地修改提问演示" width="100%" />

### 底部操控台：滑动调思考深度，子代理一键对半分屏

不用在冗长的模型变体列表里翻找，点开底栏胶囊即可拖动滑轨调节思考档位，切换 `Neon`、`Carbon`、`Opus` 等不同家族时配有专属流体光带主题，不常用的模型也可一键隐藏。后台派发子代理时底栏自动浮现状态胶囊，**点一下自动收起侧栏切入 `50/50` 对称分屏**并排查看进展，再点一下恢复单窗。

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-effort-ribbon-v2.webp" alt="不同模型家族的流体光带思考强度滑轨交互演示" width="100%" />
      <br /><sub><i>拖动滑轨调节思考档位，光带随模型家族实时切换（设置内实时预览）</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-subagent-split-v2.webp" alt="点击底栏子代理胶囊一键展开与收起 50/50 对称分屏" width="100%" />
      <br /><sub><i>点击底栏胶囊一键展开 / 收起 50/50 子代理对称分屏</i></sub>
    </td>
  </tr>
</table>

### 配额与用量看板：双池余量同屏透视，点一根柱子拆清开销

不再等撞上限流墙才被动停工。右侧 Overview 面板与底栏上下文圆环实时展示 Gemini 与 Claude/GPT 两套配额池各自的 `5h / 周` 剩余百分比、重置倒计时与 Prompt Cache 命中率；**直接点击日 / 周 / 月柱状图上的任意一根时间柱**，即可查看悬浮明细并在下方联动拆解该时段的各模型 Token 开销。

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/quota-pools-v2.png" alt="双池 5h 与周额度余量、重置倒计时及 Prompt Cache 命中率透视" width="74%" />
      <br /><sub><i>双池 5h / 周剩余额度、倒计时与缓存命中率同屏透视</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-overview-usage-v2.webp" alt="点击时间柱查看悬浮明细并联动拆解各模型开销演示" width="74%" />
      <br /><sub><i>点击日 / 周 / 月任意时间柱，联动拆解该时段各模型开销</i></sub>
    </td>
  </tr>
</table>

### 侧栏状态与中文界面：一眼分清谁在忙、卡在哪

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/sidebar-states-v2.png" alt="左侧栏多态运行与待确认细分图标、子代理冒泡提醒及顶栏项目分支导航" width="100%" />
      <br /><sub><i>多态运行图标、子代理待处理冒泡提醒与顶栏项目条</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/settings-live-v2.png" alt="支持简体中文切换的 AGY Studio 设置抽屉与一键版本自更新" width="100%" />
      <br /><sub><i>语言切换（内置简体中文）、外观调校与一键版本自更新</i></sub>
    </td>
  </tr>
</table>

- **按真实状态区分的侧栏图标**：主模型推理（双星环绕）、等待子代理或 `/swarm`（紫色机器人）、跑后台长命令（青色终端）、等定时唤醒（琥珀闹钟）各自独立显示；停下等你处理时也细分为放行命令、文件授权与回答问题三种图标——哪怕是后台子代理卡在权限确认，**提醒图标也会自动穿透冒泡到父对话行**，不会默默卡死在后台。
- **顶栏常驻项目条、扩展分类与设置抽屉**：对话顶部随时切项目或开同项目新对话，侧栏对话与文件可直接拖入输入框变 `@` 引用。内置免拆包**简体中文**，为扩展页补齐 `Skills / Plugins / MCP / Agents` 分类标签与新建本地 Skill 弹窗，所有功能均可在设置抽屉中单独开关。

---

<a id="engineering-core"></a>

## 复杂任务背后的三套机制

界面解决的是“看得清、用得顺”；当你同时推进多个代码库、改动越过安全边界，或者让一场任务连续跑上几个小时，决定交付上限的是底下这三件事。

---

<a id="parallel-projects"></a>

### <img src="./docs/images/icons/pillar-parallel.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;1. 多项目并行：一个对话，一个独立工作树

同一仓库开多场对话如果共用一个本地目录，前脚切了分支，后脚改动就会写串。AGY Studio 从目录底层把多条开发线物理切开，并把 Git 上下文直接送到输入框手边：

<img src="./docs/images/demo-git-worktree-v2.webp" alt="切换独立 Worktree、一键将未提交改动插入为 @limiter.ts 并查看近期 Commit 差异演示" width="100%" />

- **对话级 Git Worktree 与分支护栏**：在项目页或对话顶栏直接为当前任务新建、切换独立 Worktree，按仓库开启主干保护与防强推拦截——策略保存在本机用户目录，不写入业务仓库，并与内置终端 `wt` 命令同步生效。
- **未提交改动一键变 `@` 上下文**：无需切去外部终端敲 `git diff`，在项目页直接展开未提交改动与近期 Commit 差异，点一下 `+` 或直接拖拽即可放进输入框发起审查或起草提交说明。
- **全局 Projects 项目中心**：一屏汇总手头所有仓库的分支状态、`AGENTS.md` 规范与近期对话，还可结合提交记录生成下一步接力建议。

<details>
<summary><b>查看全局 Projects 项目墙总览</b></summary>
<br />
<p align="center">
  <img src="./docs/images/projects-hub-v2.png" alt="AGY Studio 全局 Projects 项目墙总览" width="96%" />
</p>
</details>

---

<a id="review-gate"></a>

### <img src="./docs/images/icons/pillar-review.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;2. 跨模型复核（Review Gate）：关键一步，换双眼睛把关

同一个模型在同一条上下文里“自己写、自己查”，很容易顺着最初的假设盲区一路滑过去。**主力模型负责推进，另一视角的强模型负责质疑**——在最容易埋雷的四处，拉起独立上下文的高阶模型专门挑刺：

<p align="center">
  <img src="./docs/images/opus-gate-v2.png" alt="底栏 Review 胶囊与支持切换 Carbon High / Opus High 的最新审查关卡特写" width="84%" />
</p>

| 把关关口 | 介入时机 | 重点挑什么刺 |
| :--- | :--- | :--- |
| **`plan`** | 跨模块改造定方案、正式动工前 | 架构耦合、边界遗漏、前提假设有没有硬伤 |
| **`risk`** | 改动触及核心调度、后台服务、构建或安全路径 | 并发竞态、权限漏洞与隐蔽的状态退化 |
| **`debug`** | 命令连续报错仍未定位根因 | 跳出当前排查死胡同，独立给出根因判断 |
| **`stop`** | 大规模多步改动收尾、准备合并前 | 合并前做最后一道只读 Diff 终审，拦住遗留问题 |

- **双高阶模型随手切，默认零阻断按需复核**：浮层内可直接切换 **`Opus High`**（Claude）或 **`Carbon High`**（Gemini）；默认**半自动模式零命令阻断**——只在底栏温和亮灯，点一下即可按需复核、不点也不打断正常合并部署；也可按需切到实验性自动模式，在关键节点按配额触发 `/swarm` 只读审查把关。
- **自带配额熔断保护**：后台实时盯着所选审查模型的 `5h / 周` 剩余配额，低于安全水位自动回退为底栏静默提示，不用担心几次复核悄悄烧空订阅额度。

---

<a id="long-runs"></a>

### <img src="./docs/images/icons/pillar-autopilot.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;3. 长任务续航：顺着缓存与记忆规律，跑再久也少跑偏

长对话最怕三件事：长等待后缓存过期重算、多轮有损压缩后忘掉早期要求、中途意外中断停摆。AGY Studio 针对这三处分别做了兜底：

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-handoff-v2.webp" alt="底栏 G3 压缩代数提醒与一键打包进展开启新对话演示" width="100%" />
      <br /><sub><i>G3 高压缩代数下一键打包 Git 快照与关键进展换新对话，无缝接力</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-silent-resume-v2.webp" alt="异常中断后点击底栏 Resume 胶囊静默续跑并生成极简 Resumed 分割线" width="100%" />
      <br /><sub><i>异常断流一键静默续跑，时间线仅留极简 <code>▸ Resumed</code> 分割线</i></sub>
    </td>
  </tr>
</table>

- **趁缓存尚热自动压缩（`Auto-Compact`）**：即将进入长定时等待或上下文偏满时，赶在 Prompt Cache 失效前默认在底栏温和提醒（也可切为全自动）执行 `/compact` 为窗口瘦身，省下重算开销并保护未发送草稿。
- **压缩代数换窗 + 确定性锁**：底栏实时追踪压缩代数（如 `G3`），达到高压缩代数后可一键打包当前 Git 改动快照与关键进展开启新对话无缝接力；仓库配置 `.agents/locks.json` 时自动开启关键文件与实验参数的修改前确认（无文件零打扰；自动捞取纠偏锚点提案默认关闭，可在设置中按需开启 Experimental 开关）。
- **异常中断底层静默续跑（`Resume`）**：识别报错、中途打断或步数上限等意外中断（自动排除子代理、定时等待与正常提问），点一下底栏 `Resume` 直接从断点接续执行，不在聊天框里刷出多余的催促提示词。

---

<a id="quick-start"></a>

## 快速开始

**环境要求**：macOS（Apple Silicon / Intel）或 Windows 10/11（x64 / ARM64）· Node.js `>= 22` · Google Antigravity Desktop 2.0

### 推荐方式：直接把下面这段话发给 Antigravity 或 Claude Code

```text
先检查 Node.js >= 22（`node -v`）。按稳定版通道安装或更新 AGY Studio（不要手动执行 `git pull --ff-only`，稳定通道会自动检出最新 Release 标签）：
- macOS：若 ~/Developer/agy-studio/.git 或 ~/.local/share/agy-studio/.git 已存在，进入该目录运行 `bash ./install.sh --channel stable`；否则直接运行 `curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash`。
- Windows 10/11（PowerShell）：若 %LOCALAPPDATA%\agy-studio\.git 已存在，进入该目录运行 `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Channel stable`；否则直接运行 `irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex`。
安装后先阅读 docs/INSTALL_AGENT.md，并运行 `node studio/cli.mjs doctor` 验证。不要修改客户端二进制，不要删除现有对话和配置，也不要在当前 Antigravity 对话内部退出或重启客户端（若 doctor 返回 pending_restart，请提示我手动重启一次 Antigravity）。
```

> **省心维护与无痕卸载**：自 `v1.7.0` 起可在 **AGY Studio 设置抽屉** 内一键检查版本并完成更新，失败自动回滚（`v1.6.0` 及更早版本先用上方提示词升级一次即可启用）。全程不修改官方客户端文件，随时执行 `bash ./uninstall.sh`（macOS）或 `.\uninstall.ps1`（Windows）即可完整还原。

<details>
<summary><b>其他安装方式（预编译压缩包 / 源码安装 / 健康诊断）</b></summary>

#### 方式二：预编译 Release 压缩包（无需 `npm install`）

前往 [Releases](https://github.com/LiWithDream/agy-studio/releases) 下载对应平台压缩包（macOS：`agy-studio-v*-macos.tar.gz`，Windows：`agy-studio-v*-windows.zip`），解压后运行安装脚本：

```bash
# macOS
tar -xzf agy-studio-v*-macos.tar.gz && cd agy-studio-v*-macos && bash ./install.sh
```

```powershell
# Windows (PowerShell)
Expand-Archive .\agy-studio-v*-windows.zip -DestinationPath .
cd .\agy-studio-v*-windows; powershell -ExecutionPolicy Bypass -File .\install.ps1
```

#### 方式三：从源码安装（默认 `stable` 稳定版，可选 `edge` 主干版）

```bash
# macOS（尝鲜 main 主干可附加 --channel edge；跳过终端提效规则可附加 --no-rules）
curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
```

```powershell
# Windows (PowerShell，尝鲜 main 可附加 -Channel edge；跳过规则可附加 -NoRules)
irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
```

#### 诊断与卸载命令

| 命令 | 作用 |
| :--- | :--- |
| `node studio/cli.mjs doctor` | 一键检查后台服务、客户端连接、插件状态与网络代理环境 |
| `bash ./uninstall.sh` / `.\uninstall.ps1` | 干净移除增强层与后台服务，完整保留所有历史对话与个人设置 |

</details>

---

<a id="safe-fast"></a>

## <img src="./docs/images/icons/section-shield.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;安全与流畅底座

- **官方客户端 `0 bytes` 改动**：通过单个本地后台服务与 CDP 在运行时挂载，不碰 `/Applications/Antigravity.app` 与 `Antigravity.exe` / `app.asar`，官方签名与自动升级完好无损。
- **数据纯本地只读**：配额与用量仅只读解析本机状态库，无远程埋点或云端中转；可选的 AI 历史建议仅在检测到本机配置的 Gemini API Key 时直连 Google AI Studio，可在设置中随时关闭。
- **高速流式输出不掉帧**：核心增强模块统一收归单一根调度器批量读写，速率刷新仅更新纯文本节点，自动化测试严格拦截全局 `:has()` 选择器（**`290+`** 项回归与架构守卫测试全部通过，已在 **Antigravity Desktop `2.36.x`** 实机验证）。

---

<a id="platforms"></a>

## 平台支持、兼容性与进阶扩展

- **平台支持**：原生支持 **macOS**（`LaunchAgent` 守护，支持代理环境变量透传）与 **Windows 10/11**（无黑框计划任务守护 + 开始菜单快捷方式引导）。
- **同类插件共存说明**：可与 `INK-Q/agy-fast` 直接共存；因已内置整合 `Lumidarin/agy-capsule`（MIT）与精简版 `fast-io` 规则，请勿与独立版 `agy-capsule` 或 `WhiteBr1ck/agy-powertools` 同时启用。

<details>
<summary><b>网络代理排查与常见报错（<code>Error Loading Models</code> / <code>EOF</code>）</b></summary>
<br />
该报错来自 Antigravity 原生后端连接 Google 服务时代理或 TLS 中断：建议在代理客户端开启 <b>系统代理</b> 或 <b>TUN 模式</b>，并可运行 <code>node studio/cli.mjs doctor</code> 查看代理环境诊断结果。
</details>

<details>
<summary><b>进阶扩展：自托管远程控制（面向自备域名与组网环境的用户）</b></summary>
<br />
内置一套默认关闭的本地回环远程网关（仅监听 <code>127.0.0.1:18791</code>）及桌面/移动端响应式 PWA 与 Android 客户端，支持在外查看对话、审批工具与查看 Git Diff。需自行配置 <b>Cloudflare Access</b> 或 <b>Tailscale 私有组网</b>进行边界认证，<b>严禁通过无认证内网穿透直接暴露公网</b>。
</details>

<details>
<summary><b>贡献指南</b></summary>
<br />
欢迎提交 Issue 或 Pull Request，外部贡献流程详见 <b><a href="./CONTRIBUTING.md">CONTRIBUTING.md</a></b>（本地运行 <code>npm run build:remote &amp;&amp; npm test</code> 通过即可）。
</details>

---

## 致谢

AGY Studio 的诞生得益于以下优秀开源项目的设计启发与 MIT 核心代码：

- [**hongqi7/Anti-Claude**](https://github.com/hongqi7/Anti-Claude) — 提供了零侵入挂载 Antigravity 的本地 CDP 守护进程底座、Claude 风格明暗视觉基础与 Overview 面板框架。
- [**Lumidarin/agy-capsule**](https://github.com/Lumidarin/agy-capsule)（MIT 协议）— 内置整合于 `vendor/agy-capsule/`，提供了模型与思考强度选择器、多家族滑轨动效与本地 SQLite 用量解析核心。
- [**LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider**](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)（MIT 协议）— 随 `agy-capsule` 引入，贡献了分模型家族的动态滑轨设计与直写模型档位思路。
- [**oil-oil/agy-fast-io**](https://github.com/oil-oil/agy-fast-io) — 贡献了先检索定位后批量读取的终端提效思路，精炼整合于可选规则中。

<sub><i>社区独立开源项目（非 Google 官方产品）· 早期曾用名 MAGA · MIT License — 如果 AGY Studio 对你的日常开发有帮助，欢迎点一颗 ⭐。</i></sub>
