<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="68" height="68" />

# AGY Studio

<h3>给 Google Antigravity 装上透明仪表盘与确定性工程控制面。</h3>

<sub>Google Antigravity Desktop 2.0 的零侵入运行时工程套件</sub>

<br /><br />

[English](./README.md) · **简体中文**

[![GitHub Stars](https://img.shields.io/github/stars/LiWithDream/agy-studio?style=flat-square&logo=github)](https://github.com/LiWithDream/agy-studio/stargazers)
[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![macOS & Windows](https://img.shields.io/badge/支持平台-macOS%20%7C%20Windows-1f2328?style=flat-square&logo=apple&logoColor=white)](#platforms)
[![Antigravity](https://img.shields.io/badge/Antigravity-Desktop%202.0-4285F4?style=flat-square)](#everyday-interface)
[![内置中文界面](https://img.shields.io/badge/界面语言-内置简体中文-10B981?style=flat-square)](#everyday-sidebar)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

复制一段提示词交给 Agent 即可自动安装 → **[快速开始](#quick-start)**

<table>
  <tr>
    <td align="center" width="216" valign="top">
      <a href="#everyday-context"><img src="./docs/images/icons/pillar-quota.png" width="36" height="36" alt="" /></a><br />
      <a href="#everyday-context"><b>配额与上下文透明</b></a><br />
      <sub>缓存命中 · 双池时序游标</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#everyday-routing"><img src="./docs/images/icons/section-craft.png" width="36" height="36" alt="" /></a><br />
      <a href="#everyday-routing"><b>模型路由与高效对话</b></a><br />
      <sub>一键总路由 · 原地编辑</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#decision-inbox"><img src="./docs/images/icons/pillar-review.png" width="36" height="36" alt="" /></a><br />
      <a href="#decision-inbox"><b>⌘J 收件箱与回执</b></a><br />
      <sub>跨仓审批 · 实跑退出码</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#fork-and-race"><img src="./docs/images/icons/pillar-parallel.png" width="36" height="36" alt="" /></a><br />
      <a href="#fork-and-race"><b>赛马并行与自治兜底</b></a><br />
      <sub>多模型对比 · 崩溃续跑</sub>
    </td>
  </tr>
</table>

<img src="./docs/images/zh/compare-vanilla-vs-studio-v2.webp" alt="原版 Antigravity Desktop 2.0 与 AGY Studio v2.0 整窗前后对比：右侧空白面板升级为上下文与双池配额用量舱，底栏升级为两行操控台并默认展开带物理本征思考条与 3D Orchestrator 开关的模型菜单，顶栏补齐项目分支芯片，左侧栏补齐 5 态语义图标与公平上限" width="100%" />

<sub><i><b>原版 Antigravity → AGY Studio v2.0 整窗一览</b>：右侧 ~75% 空白面板升级为上下文 / 双池配额 / 用量舱，底栏升级为两行操控台并亮出带物理本征思考条与 3D Orchestrator 的模型菜单，静态顶栏变为可交互项目与分支芯片，左侧栏补齐 5 态语义图标、公平上限与原生中文（画面指标为演示数据）。</i></sub>

</div>

---

原版 Antigravity 的模型底座足够强，但日常重度使用依然像在“盲飞”——上下文窗口占了多少、Prompt Cache 命中了没、双池 `5h / 周` 额度按当前消耗速度会不会提前撞墙、每天 Token 花在哪个模型，全被藏在黑箱后面；模型切换还要钻进三级菜单，长任务中途崩溃要手动催“继续”，反复压缩几次就开始失忆。一旦进入多仓并行，后台子代理卡审批找不到、模型改完代码却声称“测试通过”、对比方案手动折腾 Worktree 等痛点更会集中爆发。

**AGY Studio v2.0** 先把每天都在用的界面与最痛的上下文、配额、模型路由彻底打通，再在底层补齐一套零侵入的 **Agent 工程控制面**——全局键盘决策收件箱、确定性交付回执、多模型 Worktree 赛马与三档自治兜底，全程不改官方客户端一字节。

---

<a id="everyday-interface"></a>

## <img src="./docs/images/icons/section-craft.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;每天都在用的界面：把原版黑箱变成顺手驾驶舱

<a id="everyday-context"></a>

### 1. 上下文、双池配额与右侧概览：会不会在重置前撞墙，一眼看出

原版 Antigravity 右侧 Overview 面板约 **75% 是空白**，既看不到上下文占用和缓存命中，也看不到额度还撑不撑得到重置。AGY Studio 把它改造成一目了然的实时驾驶舱：

- **上下文三段条 + 缓存命中率 + 一键压缩**：右侧面板与底栏圆环同步显示当前上下文占用（区分缓存命中 / 新增输入 / 剩余空间）、Prompt Cache 命中率与累计思考/文本输出，超过 `60% / 75%` 自动变色预警，随手一键 `/compact`。
- **双池 `5h / 周` 额度 + 时间窗进度游标**：同屏对比 **Gemini** 与 **Claude / GPT** 两套配额池的 `5h` 与每周消耗比例、重置倒计时，并在进度条上标出**当前时间窗已过刻度**——已耗进度超过时间刻度，一眼就知道照这速度会提前撞限流墙。
- **工作区环境卡 & 可交互用量柱状图**：顶置当前分支、一键查看/编辑全局与项目 `AGENTS.md`、直达文件管理器与活跃子对话；**直接点击日 / 周 / 月柱状图上的任意一根时间柱**，下方立刻联动拆解该时段各模型的 Token 开销。

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/zh/quota-pools-v2.png" alt="工作区 AGENTS.md 环境卡、3 段上下文条、双池 5h / 周额度时间窗进度游标与底栏 tok/s · TTFT 透视" width="100%" />
      <br /><sub><i>AGENTS.md 环境卡、3 段上下文条与带时间窗进度游标的双池 5h / 周额度</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/zh/demo-overview-usage-v2.webp" alt="点击时间柱联动拆解各模型开销演示" width="100%" />
      <br /><sub><i>点击日 / 周 / 月任意时间柱，联动拆解该时段各模型 Token 开销</i></sub>
    </td>
  </tr>
</table>

<a id="everyday-routing"></a>

### 2. 模型路由菜单与底部操控台：一枚两行底栏，直达全部高频操控

原版切换模型与路由不仅要在一长串 `Model (Low / Medium / High)` 里翻找，开启路由还要层层点进「路由 → 主模型 → 执行模型 + 思考度」三级菜单；窗口一窄底栏按钮还会挤在一起。AGY Studio 把高频操控收进一枚冷静的**两行底部操控台**：

<img src="./docs/images/zh/demo-dock-tour-v2.webp" alt="AGY Studio v2.0 底部操控台 4 站 Zoom-In 巡游演示：依次聚焦护航/舰队自治策略与 Cmd+J 收件箱、Gemini 4 物理本征思考条与 3D Orchestrator 开关、182.9k/512k G2 上下文与双池配额弹窗及实时 tok/s 速率，以及子代理一键 50/50 对称分屏" width="100%" />

<p align="center"><sub><i>底部两行操控台一镜巡游：<code>护航 / 舰队 3</code> 自治与收件箱 → <code>Gemini 4</code> 物理本征思考条与 3D 总路由 → <code>182.9k/512k G2</code> 上下文/双池配额弹窗与 <code>tok/s</code> → <code>子代理 2</code> 一键 50/50 分屏。</i></sub></p>

- **总路由一键开关、持久执行模型与新对话 Agent 选择**：模型菜单顶部内置 **Orchestrator 总路由一键开关**，直接取代原版繁琐的三级路由嵌套；所选轻量执行模型**跨重启持久化保留**，新建对话时菜单顶部还直接内置**自定义 Agent 选择器**。
- **模型家族折叠、隐藏不用模型与默认档位**：把十余行平铺的 `Low / Medium / High` 收纳为干净的模型家族 + 顶部连续思考强度滑轨；支持**一键隐藏不常用模型**、清除 `New / Leaving Soon` 营销角标，并可**按模型家族自定义默认思考档位**（如切到 Neon 自动落在 High；动效主题可精简或关闭）。
- **实时速率条、窄窗防裁切与子代理 `50/50` 一键分屏**：底栏常驻实时 **`tok/s · TTFT`** 生成速率与上下文圆环，窗口拉窄时自动按 **4 档渐进压缩**绝不换行或截断；后台运行子代理时底栏亮起状态胶囊，**点一下自动收起侧栏切入 `50/50` 对称分屏**并排盯进度，再点恢复单窗。

<details>
<summary><b>展开对比：原版三级路由嵌套与 15+ 平铺列表 → AGY Studio 一键总路由与自定义 Agent</b></summary>
<br />
<p align="center">
  <img src="./docs/images/zh/demo-model-menu-v2.webp" alt="对比原版三级路由嵌套与平铺列表，AGY Studio 总路由一键开关、持久执行模型、干净模型家族分组（已隐藏不用模型与营销角标）及新对话自定义 Agent 选择器演示" width="76%" />
</p>
</details>

<a id="everyday-sidebar"></a>

### 3. 侧边栏、顶栏与日常效率增强：一眼分清谁在跑、谁卡住、谁等你批

原版侧栏里所有活跃会话都只有一个相同的转圈图标，一旦展开某个大项目还会把其他仓库的对话全挤出屏幕，后台刷新时列表顺序还容易乱跳导致点错。

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/zh/sidebar-states-v2.png" alt="左侧栏 5 态语义图标、子代理待处理冒泡提醒及顶栏项目分支导航" width="100%" />
      <br /><sub><i>5 态语义运行图标、子代理审批冒泡提醒与顶栏项目导航条</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/zh/settings-live-v2.png" alt="AGY Studio v2.0 设置抽屉：侧栏 4/8 公平上限、防跳动冷却排序、隐藏模型与 >40 行折叠、内置简体中文 + 95% 字高校准与 JSON 导入导出及一键自更新" width="100%" />
      <br /><sub><i>侧栏 4/8 上限、防跳动排序、内置中文 95% 字高校准与 JSON 导入导出 / 自更新</i></sub>
    </td>
  </tr>
</table>

- **5 态语义状态图标 + 子代理审批冒泡**：不再靠同一个转圈猜状态——主模型推理、子代理/`/swarm`、后台长命令、定时等待与锁/审批暂停各自独立标识；后台子代理卡在审批时自动冒泡到父对话行与 `⌘J` 收件箱，不再漏批。
- **防侧栏淹没（公平 `4/8` 上限）与防跳动排序**：用公平分配算法限制单项目与项目区总展示条数，同时强制置顶保护运行中与待审批对话；支持**固定顺序 / 按名称 / 按用量 / 最近活跃冷却锁定（1m / 5m / 仅手动刷新）**，杜绝后台刷新导致点错对话，也可一键切为统一「最近对话」时间流。
- **常驻项目/分支顶栏与拖拽 `@` 引用**：任意对话顶部常驻项目切换、当前分支/Worktree 标识与新建对话入口；侧栏任意历史对话或本地文件直接拖进输入框即转为 `@` 上下文引用。
- **内置简体中文、扩展增强与顺手配置管理**：零拆包内置**简体中文**界面并带 **95% 中文字体字高校准**；扩展页补齐 `Skills / Plugins / MCP / Agents` 分类标签，支持**应用内新建与导入本地 Skill**；提供配置 JSON 一键导入导出，以及设置内一键版本自更新（失败自动回滚）。

<a id="everyday-stream"></a>

### 4. 对话主屏：不再塞进黑盒，原地修改提问不丢下方回复

原版有两个非常打断心流的细节：回合一结束就把所有过程折进一个 `Worked for Xs` 黑盒，以及**一旦点击编辑/撤回某条旧提问，下方所有回复会被瞬间抹掉**，想对照旧答案微调措辞几乎不可能。

- **三种步骤流模式 + Thought 正文开关 + 长代码吸顶复制**：提供 **`保留简报`（默认）/ `紧凑折叠` / `全量详细`** 三种模式（设置内带实时样例预览），默认保留模型写给你的阶段性说明、将纯工具读写压成安静单行摘要；支持一键隐藏冗长英文 Thought 正文（需要看推理细节随时再开）；超过 40 行的代码块自动折叠预览，并保持语言标签与复制按钮吸顶。
- **原气泡就地编辑，确认前完好保留对照**：点击旧消息即可直接在原气泡内修改提问，**在你点下「重发」前下方所有回复完好留在屏幕上供你参考**，可独立开关「同步撤回文件改动」，按 `Esc` 随时无损取消。

<img src="./docs/images/zh/demo-stream-edit-v2.webp" alt="自动保留阶段思路说明、长代码折叠与原气泡内就地修改提问演示" width="100%" />

---

<a id="control-plane"></a>

## <img src="./docs/images/icons/pillar-review.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;v2.0 工程控制面：从单会话顺手，进阶到多仓并行可控

当日常单会话已经透明顺手，进入**多仓库、多子代理、多方案并行**时，真正的瓶颈会变成「漏看审批、模型口头报通过、手动折腾 Worktree、长任务断线失忆」。AGY Studio v2.0 在同一套桌面界面之上，补齐四大零侵入工程控制面能力：

<img src="./docs/images/zh/demo-cockpit-v2.webp" alt="AGY Studio v2.0 工程控制面全流程演示：按下 Cmd+J 呼出全局决策收件箱，键盘定位到可合入分支，核验实跑测试退出码与审查结论并一键安全合入主干" width="100%" />

<p align="center"><sub><i>任意界面按 <code>⌘J</code> 呼出全局决策队列 → 跨仓巡检锁确认、子代理审批与可合入分支 → 核对实跑测试退出码与审查结论 → 冲突预检后一键安全合入 <code>main</code>（绝不自动 push）。</i></sub></p>

<a id="decision-inbox"></a>

### 1. `⌘J` 全局决策与合入收件箱：手不离键盘，掌控全部仓库

不用再在左侧文件夹里逐个翻找“哪个子代理卡住了、哪个分支能合并”。在任意界面按下 **`⌘J`**（Windows 为 `Ctrl+J`），即可呼出由本地后台实时聚合的跨仓决策队列——**零 Token 消耗、无需 LLM 参与**：

<img src="./docs/images/zh/demo-decision-inbox-v2.webp" alt="Cmd+J 全局决策与合入收件箱键盘流演示：j/k 浏览锁确认、子代理冒泡审批、待办审查与可合入工作树，按 m 展开内联安全合入确认" width="100%" />

- **六类关键事项同屏聚合**：统一汇总参数锁确认（`.agents/locks.json`）、原生工具审批、后台子代理冒泡提问、多 Worktree 文件改动碰撞告警、待办跨模型复核与干净可合入分支，支持按 `全部 / 阻塞决策 / 告警与审查 / 可合入` 一键筛选。
- **纯键盘高频巡航，绝不误操作**：`j/k` 上下切换、`Enter`/`a` 直达并挂载原生审批卡（绝不盲点隐藏按钮）、`r` 打开完整交付回执、`m` 直接在弹窗内完成冲突预检并安全合入主干（合入前校验分支最新提交，失败自动回滚）。
- **桌面与远程双端联动**：待处理计数实时同步到底栏胶囊，并在远程控制 PWA 中提供严格只读队列视图（合入等写操作严格限定桌面端）。

---

<a id="evidence-receipts"></a>

### 2. 确定性交付回执（Evidence Receipts）与后台安全合入

模型嘴上说“测试全过”不能当验收依据。AGY Studio 直接从实际执行过的命令退出码、Git 差异状态、跨模型审查结论与本地 Token 台账中生成客观的**确定性交付回执**，杜绝口头幻觉：

<img src="./docs/images/zh/demo-evidence-receipt-v2.webp" alt="确定性交付回执抽屉演示：对比改后未复测琥珀告警与实跑 rc=0 测试通过证明、Diff 统计、审查结论、一键复制 PR 回执与后台安全合入确认" width="100%" />

- **用实跑退出码揪出“假通过”**：明确区分 `✓ 已通过测试验证`、`✕ 测试失败`、`⚠ 改后未复测`（精准揪出测试跑完后又顺手改代码的情况）与 `○ 未运行测试`；同时识破管道 / `||` / `;` 把真实报错掩码成 `0` 的伪成功，并严格按当前 Worktree 路径隔离统计。
- **一键复制 PR 验收单 + 后台安全合入**：一键导出结构化 Markdown 验收报告直接贴进 PR；确认无误后在后台先做无副作用冲突预检，再按仓库原有 Git 钩子执行 `Merge (--no-ff)` 或 `Squash` 合入主干，失败自动原子回滚并可选清理 Worktree（绝不自动 `git push`）。

---

<a id="fork-and-race"></a>

### 3. Worktree Fork & Race 赛马竞技场：多模型同题并行，用回执决出胜者

遇到架构选型纠结或棘手 Bug，不必赌单一模型一次写对，也不用手动 `git stash` 和建分支。AGY Studio 会连同你**尚未提交的本地改动**一起拍下只读无损快照（绝不污染当前工作区），一键分叉出 **2–3 个独立 Worktree** 分配不同模型同题竞速，在竞技场里直接拿实跑回执分高下：

<img src="./docs/images/zh/demo-fork-race-v2.webp" alt="Worktree Fork & Race 赛马竞技场演示：并排对照 Claude Opus 5.5 测试通过方案与 Gemini 4 Neon 改后未复测方案，一键合入胜者并自动清理败者工作树" width="100%" />

- **分支、上下文与模型完全隔离**：自动生成干净的交接简报，依次在各独立 Worktree 中切换并校验各自指定模型，避免各路方案互相串改文件或串用模型。
- **客观回执记分牌**：同屏并排对照各方案的实跑测试结论、代码 Diff 体量、审查印章、耗时、Token 开销与缓存命中率，告别凭感觉挑方案。
- **原子化「合入胜者并清理其余」**：仅在胜者通过冲突与分支校验、干净落盘 `main` 之后，才自动清理败者 Worktree 与临时分支（纯桌面端能力，绝不暴露给远程网关）。

---

<a id="autonomy-profiles"></a>

### 4. 三档自治兜底（`Solo` / `Guarded` / `Fleet`）：崩溃续跑、趁热压缩与换窗防失忆

长线 AI 开发里最消耗精力的四个隐性故障——**任务中途断掉、缓存过期重付全额 Token、反复压缩后上下文失忆、关键改动缺少第二双眼睛把关**——现在全部由底栏一枚安静胶囊统一兜底，并收敛为三档一键切换的自治策略：

<img src="./docs/images/zh/demo-autonomy-capsule-v2.webp" alt="三档自治兜底底栏胶囊演示：一键切换 Solo / Guarded / Fleet 策略、切换 Carbon High / Opus High 审查模型并查看实时配额，以及 G3 无损里程碑换窗" width="100%" />

- **崩溃 / 超时一键无痕续跑（`Resume`）**：检测到对话因网络波动、超时或异常意外中断时，底栏自动亮起一键续跑——点一下即在后台静默提交续跑指令，无需手打“继续”，也不在对话流里留冗余气泡，仅留极简 `▸ Resumed` 分割线。
- **长等待前趁热压缩（`Auto-Compact`）**：当任务设了 `≥ 5 分钟` 定时等待且上下文已偏高时，在当前回合结束瞬间、Prompt Cache 尚未过期前趁热触发 `/compact`（`Solo / Guarded` 默认在底栏一键确认，`Fleet` 在空闲无草稿时自动执行），省掉醒来后冷缓存全量重读的巨额消耗，亦支持纯高水位线保护。
- **治多次压缩失忆（`G >= 3` 无损换窗）**：自动追踪会话已经历的压缩代数 `G`；一旦超过 3 代出现上下文退化前兆，直接在底栏提供一键**无损里程碑交接**，带着结构化进度开启干净新会话。
- **带配额熔断的跨模型把关与参数锁**：在方案定型、高风险改动、连续报错排障与收尾终审 4 个关口，可按需或受控自动唤起 **`Opus High` / `Carbon High`** 做只读审查（低于所选模型 `5h / 周` 额度水位时自动熔断停发，保护额度）；修改 `.agents/locks.json` 锁定的关键实验或工程参数时自动弹窗强制确认。

| 自治档位 | 适用场景 | 一键策略组合 |
| :--- | :--- | :--- |
| **`Solo · 专注`** | 单线深度编码 | 最小化底栏打扰；保留异常一键无痕续跑、`G >= 3` 无损换窗与半自动趁热压缩 |
| **`Guarded · 护航`** *(默认)* | 日常多任务开发 | 非阻断底栏轻提示：跨模型复核建议、趁热压缩建议、无损换窗与参数锁守护 |
| **`Fleet · 舰队`** | 多仓重度并行 | 配额健康时通过 `/swarm` 自动派发 `Opus High` / `Carbon High` 复核 + 80% 水位自动热压缩 |

---

<a id="parallel-projects"></a>

## <img src="./docs/images/icons/pillar-parallel.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;多项目并行工作树与全局 Projects 中心

同一仓库开多场对话如果共用一个本地目录，前脚切了分支，后脚改动就会写串。AGY Studio 从目录底层物理隔离并行工作线，并把 Git 改动、交付回执、赛马入口与冷启动建议直接送到输入框手边：

<img src="./docs/images/zh/demo-git-worktree-v2.webp" alt="项目详情页独立 Worktree、Race 与 Receipt 触发入口、未提交改动一键插入 @limiter.ts 及内联 Commit 差异查看演示" width="100%" />

- **对话级 Git Worktree 与零污染分级护栏**：在项目页或顶栏随时新建、切换独立 Worktree；按仓库自由设定 `observe` / `protect-main` / `worktree-only` 三级保护，自带禁止强推受保护主干、可选禁全量 `git push --tags` 与 24 小时拦截日志——所有策略仅存本机用户目录，不污染业务仓库。
- **AI 历史对话冷启动建议（不耗 Antigravity 主额度）**：在项目详情页基于最近对话与分支状态自动生成 3 条续接建议，点一下即可自动切换对应 Worktree 并预填精炼交接上下文（使用你自己的 Gemini API Key，如 Google AI Studio 免费额度或 Google AI Ultra 月度 API 赠金，仅发送脱水摘要，不占用桌面主额度）。
- **未提交改动一键变 `@` 上下文 & 全局 Projects 中心**：无需切终端敲 `git diff`，在项目页直接展开未提交改动与近期 Commit 差异，点 `+` 或拖拽即可放入输入框；全局 Projects 墙一屏总览所有仓库的分支状态、`AGENTS.md` 弹窗编辑、工作树数、运行状态与 30 天 Token 用量。

<details>
<summary><b>查看全局 Projects 项目墙总览</b></summary>
<br />
<p align="center">
  <img src="./docs/images/zh/projects-hub-v2.png" alt="AGY Studio 全局 Projects 项目墙总览：6 个仓库、实时状态徽章与 30 天用量热力条" width="96%" />
</p>
</details>

---

<a id="quick-start"></a>

## 快速开始

**环境要求**：macOS（Apple Silicon / Intel）或 Windows 10/11（x64 / ARM64）· Node.js `>= 22` · Google Antigravity Desktop 2.0

### 推荐方式：在系统终端（macOS Terminal / Windows PowerShell）运行一行命令

```bash
# macOS（默认安装最新稳定版 Release；先查看改动清单可加 --plan）
curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
```

```powershell
# Windows 10/11（PowerShell，默认最新稳定版 Release；先查看改动清单可先下载脚本运行 -Plan）
irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
```

> **为什么不在 Antigravity 对话框内让 Agent 代装？**
> Antigravity 内置 Agent 的安全边界按设计禁止在会话内操作宿主客户端生命周期或附加本地 CDP，因此在 Antigravity 对话内贴安装指令被拒属**预期行为**（且安装后本就需要重启一次客户端）。请直接在系统 **Terminal / PowerShell** 或外部终端代理（如 Claude Code / Codex / `agy` CLI）中运行上述命令。安装完成后重启一次 Antigravity 即可生效。

> **安装透明边界（改什么 / 绝不改什么）**：运行 `node studio/cli.mjs plan`（或 `install.sh --plan` / `install.ps1 -Plan`）可零改动预览完整清单：
> - **仅管理**：`~/.gemini/antigravity/anti-claude/` 运行时层、用户级本地守护（macOS `~/Library/LaunchAgents/com.antigravity.anti-claude.daemon.plist` / Windows 计划任务 `AGYStudioDaemon`）、4 个托管插件（`~/.gemini/config/plugins/` 下的 `maga-opus-gate`、`maga-auto-compact`、`maga-git-workflow`、`maga-anchors`），以及 Windows 可选开始菜单快捷方式 `Antigravity (AGY Studio)`。
> - **绝不改写**：官方二进制（`/Applications/Antigravity.app`、`Antigravity.exe`、`app.asar`，`0 bytes` 改动）、`~/.gemini/config/config.json`（严格只读）、`~/.gemini/antigravity/antigravity_state.pbtxt`（严格只读）、个人 `~/.gemini/AGENTS.md`（全新安装绝不写入；可选 `fast-io` 规则已迁为独立插件 `maga-fast-io`，需显式 `--with-rules` / `-WithRules` 开启，老版本旧标记会在升级时自动原子迁移清除）及聊天记录数据库。
> - **可选保守模式**：附加 `--no-auto-relaunch`（macOS）/ `-NoAutoRelaunch`（Windows）可持久化关闭后台冷启动自动重启，仅在你主动以 `--remote-debugging-port=0`（或 Windows 开始菜单快捷方式）启动时挂载。
> - **省心维护与无痕卸载**：安装后可在 **AGY Studio 设置抽屉** 内一键检查版本并完成更新（失败自动回滚）；随时执行 `bash ./uninstall.sh`（macOS）或 `.\uninstall.ps1`（Windows）即可完整还原。

<details>
<summary><b>其他安装方式（预编译压缩包 / 外部终端代理提示词 / 常用参数与健康诊断）</b></summary>

#### 方式二：预编译 Release 压缩包（无需 `npm install`）

前往 [Releases](https://github.com/LiWithDream/agy-studio/releases) 下载对应平台压缩包（macOS：`agy-studio-v*-macos.tar.gz`，Windows：`agy-studio-v*-windows.zip`），解压后运行安装脚本：

```bash
# macOS（先预览可加 --plan；开启 fast-io 插件加 --with-rules；禁自动重启加 --no-auto-relaunch）
tar -xzf agy-studio-v*-macos.tar.gz && cd agy-studio-v*-macos && bash ./install.sh
```

```powershell
# Windows PowerShell（先预览加 -Plan；开启 fast-io 插件加 -WithRules；禁自动重启加 -NoAutoRelaunch）
Expand-Archive .\agy-studio-v*-windows.zip -DestinationPath .
cd .\agy-studio-v*-windows; powershell -ExecutionPolicy Bypass -File .\install.ps1
```

#### 方式三：交给外部终端代理（Claude Code / Codex / `agy` CLI，非 Antigravity 桌面对话框）

```text
先检查 Node.js >= 22（`node -v`），并先阅读 docs/INSTALL_AGENT.md（若在 Antigravity Desktop 内置对话中运行，请直接输出下方终端命令并停止，不要自装）。按稳定版通道安装或更新 AGY Studio：
- macOS：若 ~/Developer/agy-studio/.git 或 ~/.local/share/agy-studio/.git 已存在，进入该目录运行 `bash ./install.sh --channel stable`；否则直接运行 `curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash`。
- Windows 10/11（PowerShell）：若 %LOCALAPPDATA%\agy-studio\.git 已存在，进入该目录运行 `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Channel stable`；否则直接运行 `irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex`。
安装后运行 `node studio/cli.mjs doctor` 验证（不要修改客户端二进制或 ~/.gemini/config/config.json；若 doctor 返回 pending_restart，提示我手动重启一次 Antigravity）。
```

#### 常用选项、诊断与卸载

| 命令 / 选项 | 作用 |
| :--- | :--- |
| `node studio/cli.mjs plan` / `--plan` / `-Plan` | 零改动输出安装将管理与绝不触碰的完整路径清单 |
| `--with-rules` / `-WithRules` | 按需启用可选托管插件 `maga-fast-io`（不改写 `~/.gemini/AGENTS.md`） |
| `--no-auto-relaunch` / `-NoAutoRelaunch` | 持久化关闭冷启动自动重启（Windows 可用开始菜单快捷方式手动启动） |
| `--channel edge` / `-Channel edge` | 跟踪 `main` 主干尝鲜版（默认为最新稳定 Release 标签） |
| `node studio/cli.mjs doctor` | 一键检查后台服务、客户端连接、插件状态与网络代理环境 |
| `bash ./uninstall.sh` / `.\uninstall.ps1` | 干净移除增强层、托管插件与后台服务，完整保留所有历史对话与个人设置 |

</details>

---

<a id="safe-fast"></a>

## <img src="./docs/images/icons/section-shield.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;安全与流畅底座

- **官方客户端 `0 bytes` 改动**：通过单个本地后台服务在运行时挂载，不修改任何官方安装包与可执行文件，代码签名与官方自动更新完好无损。
- **纯本地只读统计，零遥测、零思维链外泄**：交付回执、决策队列、配额与 Token 用量全部基于本机只读数据计算，无任何远程上报，且严格禁止原始思维链（CoT）写入规则、交接简报或远程控制端。
- **高速流式输出不掉帧**：全量增强共享单一轻量调度循环与最小化 DOM 更新，长输出与多仓并行下界面依旧跟手；**`320+`** 项跨平台回归与架构守卫测试在 macOS & Windows CI 全部通过，已在 **Antigravity Desktop `2.36.x`** 实机验证。

<details>
<summary><b>查看底层工程保障与安全机制（面向架构审阅）</b></summary>
<br />
<ul>
  <li><b>确定性回执与无头合入</b>：直接解析 <code>transcript_full.jsonl</code> 中的真实命令退出码与掩码模式；无头合入采用无副作用 <code>git merge-tree --write-tree</code> 冲突预检、SHA-40 乐观锁（CAS）、原生仓库钩子校验与失败原子回滚，且永远不执行 <code>git push</code>。</li>
  <li><b>无损赛马快照与模型隔离</b>：通过独立临时 <code>GIT_INDEX_FILE</code> 捕获未提交改动，不污染源工作区；各赛道串行带排他锁拉起并经新鲜 React Fiber 切换回读校验目标模型。</li>
  <li><b>前端性能守卫</b>：核心模块统一收归单一 <code>MagaKernel</code> 根观察者，速率更新仅改写纯文本叶子节点，CI 自动化测试严格拦截全局 <code>:has()</code> 选择器与自变更抖动循环。</li>
  <li><b>双系统原生适配</b>：macOS 使用 <code>LaunchAgent</code> 守护并透传代理环境变量；Windows 10/11 使用无黑框计划任务守护、原生短路径规范化与 Named Pipe IPC，完整兼容中文用户名与含空格路径。</li>
</ul>
</details>

---

<a id="platforms"></a>

## 平台支持、兼容性与进阶扩展

- **平台支持**：原生支持 **macOS** 与 **Windows 10/11**（无黑框后台守护、中文用户名与含空格路径开箱即装、自动代理环境识别与快捷启动引导）。
- **同类插件共存说明**：可与 `INK-Q/agy-fast` 直接共存；因已内置整合 `Lumidarin/agy-capsule`（MIT）与精简版 `fast-io` 规则，请勿与独立版 `agy-capsule` 或 `WhiteBr1ck/agy-powertools` 同时启用。

<details>
<summary><b>网络代理排查与常见报错（<code>Error Loading Models</code> / <code>EOF</code>）</b></summary>
<br />
该报错来自 Antigravity 原生后端连接 Google 服务时代理或 TLS 中断：建议在代理客户端开启 <b>系统代理</b> 或 <b>TUN 模式</b>，并可运行 <code>node studio/cli.mjs doctor</code> 查看代理环境诊断结果。
</details>

<details>
<summary><b>进阶扩展：自托管远程控制（面向自备域名与组网环境的用户）</b></summary>
<br />
内置一套默认关闭的本地回环远程网关（仅监听 <code>127.0.0.1:18791</code>）及桌面/移动端响应式 PWA 与 Android 客户端，支持在外查看对话、审批工具、查看 Git Diff，以及只读查看全局决策收件箱与交付回执（分支合入与 Fork &amp; Race 严格限定桌面端）。需自行配置 <b>Cloudflare Access</b> 或 <b>Tailscale 私有组网</b>进行边界认证，<b>严禁通过无认证内网穿透直接暴露公网</b>。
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
- [**Lumidarin/agy-capsule**](https://github.com/Lumidarin/agy-capsule)（MIT 协议）— 内置整合于 `vendor/agy-capsule/`，提供了模型与路由选择器、思考强度滑轨与本地 SQLite 用量解析核心。
- [**LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider**](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)（MIT 协议）— 随 `agy-capsule` 引入，贡献了分模型家族的直写档位滑轨与视觉主题思路。
- [**oil-oil/agy-fast-io**](https://github.com/oil-oil/agy-fast-io) — 贡献了先检索定位后批量读取的终端提效思路，精炼整合于可选规则中。

<sub><i>社区独立开源项目（非 Google 官方产品）· 早期曾用名 MAGA · MIT License — 如果 AGY Studio 对你的日常开发有帮助，欢迎点一颗 ⭐。</i></sub>
