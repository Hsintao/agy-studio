---
layout: home

hero:
  name: AGY Studio
  text: 给 Antigravity Desktop 装上多仓协作与核验合入层。
  tagline: 按对话隔离 Git Worktree、在顶栏按真实退出码核验合入、协调并行子代理与长会话接力，并在手机上完成远程审批。
  image:
    src: /images/icons/hero-emblem.png
    alt: AGY Studio 徽标
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/guide/getting-started
    - theme: alt
      text: 核验与合入
      link: /zh/workflows/verify-and-land
    - theme: alt
      text: GitHub 仓库
      link: https://github.com/LiWithDream/agy-studio

features:
  - title: 顶栏核验合入与 Worktree 隔离
    details: 按真实退出码校验测试与防作弊检查、提前扫描多 Worktree 文件碰撞、支持 5 类项目自适应护栏与离线历史试跑。
    link: /zh/workflows/verify-and-land
    linkText: 核验与合入
  - title: maga-fleet 子代理与 Fork/Race
    details: 分派只读 Scout 与不相交写集 Worker 并行推进，连续同错引导至 /boost，或拉起 2–3 路模型跑 K×K 交叉测试。
    link: /zh/workflows/fleet-and-race
    linkText: 并行协同
  - title: 自治兜底、长会话接力与经验提炼
    details: 支持断线无痕续跑、等待前趁热压缩与 Plan/Opus/Carbon 审查门禁；G >= 2 启用交互式 Lineage v2 接力卡并提炼历史经验。
    link: /zh/workflows/lineage-and-learn
    linkText: 接力与提炼
  - title: 手机远程审批与桌面驾驶舱
    details: 回环 PWA 与原生 Android 后台通知审批，配合置顶步骤计划条、运行中工具自动折叠、两行底栏与上下文用量概览。
    link: /zh/remote/remote-control
    linkText: 远程控制
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/zh/projects-hub-v2.png')" alt="AGY Studio 多仓库工作区中心：展示活跃 Git Worktree 分支、运行中子代理、后台命令、审批锁与侧栏状态" />
    <p class="agy-showcase-caption">
      <strong>多仓库工作区中心</strong>：在一页内总览活跃 Git Worktree 分支、运行中子代理、后台命令、待确认锁状态与项目用量占比（画面为演示数据）。
    </p>
  </div>
</div>

<div class="agy-home-band">
<div class="agy-quickstart-panel">
<div class="agy-quickstart-head">
<h2>一行提示词交给 Agent 自动安装</h2>
<span class="agy-quickstart-meta">macOS &amp; Windows 10/11 · Node.js ≥ 22 · Antigravity Desktop 2.0 (2.36.x)</span>
</div>

```text
阅读 https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md 并按步骤为我安装或更新 AGY Studio。
```

<div class="agy-trust-strip">
<div class="agy-trust-item">
<span class="agy-trust-label">不改官方安装包</span>
<span class="agy-trust-desc">通过本机守护进程与 CDP 运行时挂载，<code>Antigravity.app</code> 与 <code>Antigravity.exe</code> 保持原样。</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">宿主漂移安全模式</span>
<span class="agy-trust-desc">已在 2.36.x 验证；若宿主升级破坏关键契约，连续两次探测失败即退回只读安全模式。</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">随时暂停与还原</span>
<span class="agy-trust-desc">运行 <code>npm run studio:off</code> / <code>studio:on</code> 停启，或用卸载脚本完整清理受管块。</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">本地只读计算</span>
<span class="agy-trust-desc">无遥测上报、不读取原始思考链，双端 CI 覆盖 macOS 与 Windows 非 ASCII 路径。</span>
</div>
</div>
</div>
</div>

<div class="agy-home-band">
<div class="agy-tour-header">
<h2>覆盖桌面单会话与多仓并行的完整手册</h2>
<p>按工作流场景进入对应的操作说明与边界参考。</p>
</div>
<div class="agy-tour-grid">
<a class="agy-tour-card" :href="withBase('/zh/workflows/verify-and-land')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-git-worktree-v2.webp')" alt="对话级 Git Worktree 切换与顶栏 Verify &amp; Land 核验合入" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">隔离与合入</span>
<h3 class="agy-tour-title">对话级 Worktree、Verify &amp; Land 与碰撞雷达</h3>
<p class="agy-tour-desc">按对话隔离分支，读取真实命令退出码与防作弊状态，预警跨分支冲突后再安全合入 <code>main</code>。</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/zh/workflows/fleet-and-race')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-fork-race-v2.webp')" alt="Worktree Fork &amp; Race 多模型隔离对比" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-terra">并行协同</span>
<h3 class="agy-tour-title">maga-fleet 子代理与 Fork/Race 对比</h3>
<p class="agy-tour-desc">只读 Scout 与不相交文件 Worker 并行推进，连续报错引导 /boost，或拉起 2–3 路模型跑 K×K 交叉测试。</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/zh/cockpit/overview-and-dock')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-model-menu-v2.webp')" alt="精简两行底栏、置顶步骤条与上下文配额概览" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">桌面驾驶舱</span>
<h3 class="agy-tour-title">两行底栏、置顶步骤条与上下文概览</h3>
<p class="agy-tour-desc">顶置 Orchestrator 开关、输入框置顶步骤条、折叠运行中工具卡，以及右侧上下文与双池消耗刻度。</p>
</div>
</a>
</div>
</div>
