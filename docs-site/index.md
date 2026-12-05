---
layout: home

hero:
  name: AGY Studio
  text: Transparent workspace and multi-repo workflows for Antigravity Desktop.
  tagline: Surface live context cache and dual-pool quota pace, run parallel subagent and worktree workflows with verified test receipts, relay long threads cleanly, and approve from your phone.
  image:
    src: /images/icons/hero-emblem.png
    alt: AGY Studio Emblem
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Desktop Cockpit
      link: /cockpit/overview-and-dock
    - theme: alt
      text: GitHub Repository
      link: https://github.com/LiWithDream/agy-studio

features:
  - title: Overview, Step Dock & Tool Collapse
    details: Replace the blank Overview pane with 3-segment context, Prompt Cache rate, 5h/weekly pool pace markers, a pinned composer step bar, and auto-collapsed running tool details.
    link: /cockpit/overview-and-dock
    linkText: Desktop Cockpit
  - title: Topbar Verify & Land + Fleet Races
    details: Check executed command exit codes and test edits in the topbar, flag cross-worktree collisions, orchestrate maga-fleet subagents, and compare 2–3 models with K×K cross-tests.
    link: /workflows/verify-and-land
    linkText: Verify & Land
  - title: Autonomy, Lineage v2 & Rule Distillation
    details: Silent drop resume, warm-cache compaction, Plan-Mode / Opus / Carbon review gates, G >= 2 interactive continuation charters, and cross-session Learn distillation.
    link: /workflows/lineage-and-learn
    linkText: Lineage & Learn
  - title: Worktrees, Governance & Mobile Remote
    details: Per-chat Git worktrees, project-aware rule suggestions with offline history replay, cluster-mode locks, and loopback-bound PWA + Android notifications.
    link: /remote/remote-control
    linkText: Remote Control
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/quota-pools-v2.png')" alt="AGY Studio context headroom bar, Prompt Cache ratio, and dual-pool quota pace" />
    <p class="agy-showcase-caption">
      <strong>Context &amp; Dual-Pool Quota Telemetry</strong>: live cache hit rate, 3-segment context usage, and 5h / weekly quota pacing across Gemini and Claude/GPT pools (demo dataset).
    </p>
  </div>
</div>

<div class="agy-home-band">
<div class="agy-quickstart-panel">
<div class="agy-quickstart-head">
<h2>Install in One Agent Prompt</h2>
<span class="agy-quickstart-meta">macOS &amp; Windows 10/11 · Node.js ≥ 22 · Antigravity Desktop 2.0 (2.36.x)</span>
</div>

```text
Read https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md and follow it to install or update AGY Studio for me.
```

<div class="agy-trust-strip">
<div class="agy-trust-item">
<span class="agy-trust-label">Official Binary Untouched</span>
<span class="agy-trust-desc">Attaches over local CDP via a user-space daemon; <code>Antigravity.app</code> / <code>Antigravity.exe</code> stay intact.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Host-Drift Safe-Mode</span>
<span class="agy-trust-desc">Verified on Antigravity 2.36.x; engages read-only safe mode after two failed host contract probes.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Reversible Toggle &amp; Uninstall</span>
<span class="agy-trust-desc">Pause anytime via <code>npm run studio:off</code> / <code>studio:on</code> or remove cleanly with one script.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Local-Only Analysis</span>
<span class="agy-trust-desc">No telemetry upload, no raw chain-of-thought extraction, tested on macOS and Windows paths.</span>
</div>
</div>
</div>
</div>

<div class="agy-home-band">
<div class="agy-tour-header">
<h2>Core Workflows Across Desktop and Mobile</h2>
<p>Jump straight to the workflow reference you need.</p>
</div>
<div class="agy-tour-grid">
<a class="agy-tour-card" :href="withBase('/cockpit/overview-and-dock')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-model-menu-v2.webp')" alt="Streamlined model router with Orchestrator toggle and per-family effort controls" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">Desktop Cockpit</span>
<h3 class="agy-tour-title">Two-Row Dock, Step Plan Bar &amp; Tool Auto-Collapse</h3>
<p class="agy-tour-desc">Unified Orchestrator switch, live tok/s &amp; TTFT, pinned composer checklist, and compact running tool rows.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/workflows/fleet-and-race')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-fork-race-v2.webp')" alt="Fork &amp; Race parallel model comparison across isolated Git worktrees" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-terra">Parallel Agents</span>
<h3 class="agy-tour-title">maga-fleet Subagents &amp; Fork/Race K×K Cross-Tests</h3>
<p class="agy-tour-desc">Dispatch read-only scouts and disjoint-file workers, escalate stuck loops to /boost, or race 2–3 models side-by-side.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/projects/worktrees-and-governance')">
<div class="agy-tour-media">
<img :src="withBase('/images/projects-hub-v2.png')" alt="Projects Hub overview with active status badges and token breakdowns" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">Projects &amp; Rules</span>
<h3 class="agy-tour-title">Worktree Isolation, Adaptive Rules &amp; Cluster Mode</h3>
<p class="agy-tour-desc">Offline transcript replay before tightening policies, 10 rollback snapshots, <code>.agents/locks.json</code>, and <code>remoteKill: dedicated</code>.</p>
</div>
</a>
</div>
</div>
