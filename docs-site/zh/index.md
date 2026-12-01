---
layout: home

hero:
  name: AGY Studio
  text: 给 Google Antigravity 装上透明仪表盘与确定性工程控制面。
  tagline: 把黑箱上下文、双池配额消耗、三级模型路由、跨仓审批与多 Worktree 协作收进一套冷静的本地运行时套件——全程不改官方客户端一字节。
  image:
    src: /images/icons/hero-emblem.png
    alt: AGY Studio 徽标
  actions:
    - theme: brand
      text: 快速开始
      link: /zh/guide/getting-started
    - theme: alt
      text: 探索工程控制面
      link: /zh/guide/control-plane
    - theme: alt
      text: GitHub 仓库
      link: https://github.com/LiWithDream/agy-studio

features:
  - title: 上下文与双池配额驾驶舱
    details: 把右侧约 75% 空白面板升级为 3 段上下文条、Prompt Cache 命中率、带时间窗进度游标的 Gemini & Claude/GPT 双池 5h/周配额，以及可点击拆解的模型用量图。
    link: /zh/guide/everyday-cockpit#上下文与双池配额
    linkText: 日常驾驶舱
  - title: 两行底部操控台与透明对话流
    details: 菜单顶置一键 Orchestrator 总路由、按家族分组的思考强度滑轨、实时 tok/s 速率、子代理一键 50/50 分屏、5 态微动效侧栏与原气泡非破坏编辑。
    link: /zh/guide/everyday-cockpit#底部操控台与模型路由
    linkText: 界面详解
  - title: 决策收件箱、交付回执与赛马竞技场
    details: 任意处按 ⌘J / Ctrl+J 零 Token 巡航跨仓待办，用实跑命令退出码取代口头“测试通过”，多模型独立 Worktree 同题竞速并安全合入胜者。
    link: /zh/guide/control-plane
    linkText: 工程控制面
  - title: 并行工作树与自适应项目治理
    details: 对话级物理隔离 Git Worktree；识别应用/运维/实验/原型/文档 5 类目录形态，先用本机历史试跑预览护栏影响，保留最近 10 份快照一键撤销。
    link: /zh/guide/project-governance
    linkText: 自适应治理
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/zh/compare-vanilla-vs-studio-v2.webp')" alt="原版 Antigravity Desktop 2.0 与 AGY Studio 2.0 整窗前后对比" />
    <p class="agy-showcase-caption">
      <strong>原版 Antigravity → AGY Studio 2.0 整窗一览</strong>：右侧 ~75% 空白面板升级为上下文 / 双池配额 / 用量舱，底栏升级为两行操控台并亮出带思考滑轨与一键 Orchestrator 的模型菜单，静态顶栏变为可交互项目与分支芯片，左侧栏补齐 5 态语义微动效、公平上限与内置简体中文（画面指标为演示数据）。
    </p>
  </div>
</div>

<div class="agy-home-band">
<div class="agy-quickstart-panel">
<div class="agy-quickstart-head">
<h2>一行提示词交给 Agent 自动安装</h2>
<span class="agy-quickstart-meta">macOS（Apple Silicon / Intel）与 Windows 10/11 · Node.js ≥ 22 · Antigravity Desktop 2.0</span>
</div>

```text
阅读 https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md 并按步骤为我安装或更新 AGY Studio。
```

<div class="agy-trust-strip">
<div class="agy-trust-item">
<span class="agy-trust-label">官方客户端 0 bytes 改动</span>
<span class="agy-trust-desc">仅通过本地后台服务运行时挂载，不修改官方安装包与签名。</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">宿主漂移只读安全模式</span>
<span class="agy-trust-desc">已验证 Antigravity 2.36.x 基线；未来宿主升级破坏关键契约时自动熔断停用注入。</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">秒停秒启 &amp; 干净卸载</span>
<span class="agy-trust-desc">随时 <code>npm run studio:off</code> / <code>studio:on</code> 暂停恢复，或运行卸载脚本完整还原。</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">380+ 项双端 CI 回归</span>
<span class="agy-trust-desc">纯本地只读统计、零遥测、零思维链外泄，完整覆盖 macOS 与 Windows 中文路径。</span>
</div>
</div>
</div>
</div>

<div class="agy-home-band">
<div class="agy-tour-header">
<h2>从单会话透明顺手，到多仓库并行可控</h2>
<p>按你的工作场景直达对应的图文指南与操作说明。</p>
</div>
<div class="agy-tour-grid">
<a class="agy-tour-card" :href="withBase('/zh/guide/everyday-cockpit')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-dock-tour-v2.webp')" alt="AGY Studio 2.0 底部两行操控台巡游演示" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">日常透明驾驶舱</span>
<h3 class="agy-tour-title">两行操控台、一键总路由与 50/50 子代理分屏</h3>
<p class="agy-tour-desc">取代三级嵌套路由，常驻实时 tok/s 速率、上下文与双池配额弹窗，子代理运行时点一下切入 50/50 对称分屏。</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/zh/guide/control-plane#全局决策与合入收件箱')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-cockpit-v2.webp')" alt="全局决策收件箱与安全合入全流程演示" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-terra">工程控制面</span>
<h3 class="agy-tour-title">纯键盘跨仓决策收件箱与确定性交付回执</h3>
<p class="agy-tour-desc">按 ⌘J 聚合锁确认、子代理冒泡审批、审查结论与可合入分支，核验实跑测试退出码后安全落盘主干。</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/zh/guide/control-plane#worktree-fork-race-赛马竞技场')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-fork-race-v2.webp')" alt="Worktree Fork & Race 多模型赛马竞技场演示" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">并行评测与交接</span>
<h3 class="agy-tour-title">多模型赛马竞技场 &amp; Lineage Rose 延续换窗</h3>
<p class="agy-tour-desc">从不改源工作区的只读快照分叉 2–3 路独立模型竞速并原子合入胜者；长对话交接后旧窗顶置玫瑰红直达条。</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/zh/guide/project-governance')">
<div class="agy-tour-media">
<img :src="withBase('/images/zh/demo-git-worktree-v2.webp')" alt="项目详情页 Worktree 隔离、实时 Diff 引用与治理控制演示" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-emerald">自适应项目治理</span>
<h3 class="agy-tour-title">对话级工作树隔离、历史试跑预览与快照回滚</h3>
<p class="agy-tour-desc">识别目录形态推荐分级护栏，调严前先用本机历史日志离线试跑预览，保留 10 份策略快照随时一键退回。</p>
</div>
</a>
</div>
</div>
