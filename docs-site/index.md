---
layout: home

hero:
  name: AGY Studio
  text: Multi-repo worktrees, verified merges, and mobile approvals for Antigravity Desktop.
  tagline: Isolate parallel chats in Git worktrees, verify real command exit codes in the topbar, coordinate subagents and long-thread handoffs, and approve from your phone.
  image:
    src: /images/icons/hero-emblem.png
    alt: AGY Studio Emblem
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Verify & Land
      link: /workflows/verify-and-land
    - theme: alt
      text: GitHub Repository
      link: https://github.com/LiWithDream/agy-studio

features:
  - title: Topbar Verify & Land + Worktree Rules
    details: Check real command exit codes and test edits in the topbar, flag cross-worktree collisions, isolate chats by Git worktree, and replay guardrails against local history.
    link: /workflows/verify-and-land
    linkText: Verify & Land
  - title: maga-fleet Subagents & Fork/Race
    details: Dispatch read-only scouts and disjoint-file workers across active worktrees, escalate stuck loops to /boost, and compare 2–3 models with K×K cross-tests.
    link: /workflows/fleet-and-race
    linkText: Fleet & Race
  - title: Autonomy, Lineage v2 & Rule Distillation
    details: Silent drop resume, warm-cache compaction, Plan-Mode / Opus / Carbon review gates, G >= 2 interactive Lineage Charters, and cross-session Learn distillation.
    link: /workflows/lineage-and-learn
    linkText: Lineage & Learn
  - title: Mobile Remote & Desktop Cockpit
    details: Loopback PWA + Android watcher notifications, composer-top Step Plan bar, auto-collapsed running tools, streamlined 2-row dock, and context/usage overview.
    link: /remote/remote-control
    linkText: Remote Control
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/projects-hub-v2.png')" alt="AGY Studio multi-repo Projects Hub showing active Git worktrees, running subagents, background commands, approval locks, and sidebar status" />
    <p class="agy-showcase-caption">
      <strong>Multi-Repo Workspace Hub</strong>: track active Git worktrees, running subagents, background commands, approval locks, and per-project activity from one calm overview (demo dataset).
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
<a class="agy-tour-card" :href="withBase('/workflows/verify-and-land')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-git-worktree-v2.webp')" alt="Per-chat Git worktree switching and Topbar Verify &amp; Land controls" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">Worktrees &amp; Landing</span>
<h3 class="agy-tour-title">Per-Chat Worktrees, Verify &amp; Land &amp; Collision Radar</h3>
<p class="agy-tour-desc">Isolate branches per thread, verify real shell exit codes from transcripts, catch file collisions, and merge cleanly to <code>main</code>.</p>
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
<a class="agy-tour-card" :href="withBase('/cockpit/overview-and-dock')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-model-menu-v2.webp')" alt="Streamlined model router with Orchestrator toggle, step dock, and context overview" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">Desktop Cockpit</span>
<h3 class="agy-tour-title">Two-Row Dock, Step Plan Bar &amp; Context Overview</h3>
<p class="agy-tour-desc">Unified Orchestrator switch, pinned step checklist, collapsed running tools, live tok/s, and dual-pool usage pace.</p>
</div>
</a>
</div>
</div>
