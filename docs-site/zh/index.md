---
layout: home

hero:
  name: AGY Studio
  text: 给 Antigravity Desktop 装上透明仪表盘与多仓协作层。
  tagline: 看清上下文缓存与双池配额消耗节奏，用并行子代理与实跑测试回执把住合入质量，长会话跨窗接力不丢目标，并在手机上随时审批。
  image:
    src: /images/icons/hero-emblem.png
    alt: AGY Studio 徽标
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/guide/getting-started
    - theme: alt
      text: 桌面驾驶舱
      link: /zh/cockpit/overview-and-dock
    - theme: alt
      text: GitHub 仓库
      link: https://github.com/LiWithDream/agy-studio

features:
  - title: 概览看板、置顶步骤条与工具折叠
    details: 右侧概览展示 3 段上下文、Prompt Cache 命中与双池 5h/周时间窗刻度；输入框上方置顶步骤计划条，默认折叠运行中的工具详情。
    link: /zh/cockpit/overview-and-dock
    linkText: 桌面驾驶舱
  - title: 顶栏核验合入与并行对比
    details: 在会话顶栏按真实退出码核验测试、防作弊检查与多 Worktree 碰撞预警；配合 maga-fleet 子代理与 Fork & Race K×K 交叉测试安全合入。
    link: /zh/workflows/verify-and-land
    linkText: 核验与合入
  - title: 自治兜底、长会话接力与经验提炼
    details: 支持断线无痕续跑、等待前趁热压缩与 Plan/Opus/Carbon 审查门禁；G >= 2 启用交互式 Lineage v2 接力卡并支持本地历史经验提炼。
    link: /zh/workflows/lineage-and-learn
    linkText: 接力与提炼
  - title: 项目隔离规则与移动端远程控制
    details: 对话级 Worktree、5 类项目自适应护栏与离线历史试跑、10 份策略快照、专机集群模式；以及 PWA + Android 原生后台通知控制。
    link: /zh/remote/remote-control
    linkText: 远程控制
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/zh/quota-pools-v2.png')" alt="AGY Studio 上下文占用条、Prompt Cache 命中率与双池额度进度" />
    <p class="agy-showcase-caption">
      <strong>上下文与双池额度可视化</strong>：实时呈现缓存命中率、三段上下文占比，以及 Gemini 与 Claude/GPT 双池 5 小时 / 每周消耗与重置刻度（画面数字为演示数据）。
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
<a class="agy-tour-card" :href="withBase('/zh/cockpit/overview-and-dock')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-model-menu-v2.webp')" alt="精简模型路由、一键总开关与思考档位" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">桌面驾驶舱</span>
<h3 class="agy-tour-title">两行底栏、置顶步骤条与工具折叠</h3>
<p class="agy-tour-desc">顶置 Orchestrator 总开关、实时 tok/s 指标、输入框上方步骤进度条与自动折叠运行中工具卡片。</p>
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
<a class="agy-tour-card" :href="withBase('/zh/projects/worktrees-and-governance')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/projects-hub-v2.png')" alt="Projects 中心墙与多仓库用量与活跃状态汇总" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">项目与规则</span>
<h3 class="agy-tour-title">Worktree 隔离、历史试跑与专机模式</h3>
<p class="agy-tour-desc">调严规则前先用本机日志离线试跑，留存 10 份策略快照回滚，支持 <code>.agents/locks.json</code> 与专机 <code>remoteKill</code>。</p>
</div>
</a>
</div>
</div>
