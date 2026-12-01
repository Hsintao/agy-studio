---
layout: home

hero:
  name: AGY Studio
  text: Transparent cockpit and deterministic control plane for Antigravity 2.0.
  tagline: Turn hidden context, dual-pool quotas, nested model routing, cross-repo approvals, and parallel Git worktrees into one calm local engineering suite — without modifying a single byte of the official client.
  image:
    src: /images/icons/hero-emblem.png
    alt: AGY Studio Emblem
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Explore Control Plane
      link: /guide/control-plane
    - theme: alt
      text: View on GitHub
      link: https://github.com/LiWithDream/agy-studio

features:
  - title: Context & Dual-Pool Quota Cockpit
    details: Replace the blank right Overview panel with a 3-segment context bar, Prompt Cache hit rate, 5h / Weekly Gemini & Claude/GPT pools with live elapsed-time cursors, and click-linked per-model spend.
    link: /guide/everyday-cockpit#context-dual-pool-quota
    linkText: Everyday Cockpit
  - title: Calm Two-Row Dock & Readable Stream
    details: One-click Master Orchestrator routing, family-grouped effort slider, live tok/s & TTFT telemetry, 1-click 50/50 subagent split, animated 5-state sidebar icons, and non-destructive in-bubble editing.
    link: /guide/everyday-cockpit#bottom-dock-model-routing
    linkText: Interface Tour
  - title: Decision Inbox, Receipts & Race Arena
    details: Press ⌘J / Ctrl+J for zero-token cross-repo triage, verify real test exit codes instead of prose claims, race 2–3 models in isolated worktrees, and land cleanly with conflict pre-checks.
    link: /guide/control-plane
    linkText: Control Plane
  - title: Worktrees & Adaptive Governance
    details: Isolate parallel chats by Git worktree, detect App / Infra / Exploration / Prototype / Docs project shapes, preview guardrail impact against local history, and roll back any change across 10 snapshots.
    link: /guide/project-governance
    linkText: Project Governance
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/compare-vanilla-vs-studio-v2.webp')" alt="Full-window before-and-after comparison from Vanilla Antigravity Desktop 2.0 to AGY Studio 2.0" />
    <p class="agy-showcase-caption">
      <strong>Vanilla Antigravity → AGY Studio 2.0 at a glance</strong>: ~75% blank right Overview becomes a live Context / Dual-Pool Quota / Usage cockpit, footer becomes a calm 2-row dock with 1-click Orchestrator routing, static topbar turns into interactive project &amp; branch chips, and the sidebar adds animated 5-state activity icons, fair caps &amp; Simplified Chinese UI (demo fixtures).
    </p>
  </div>
</div>

<div class="agy-home-band">
<div class="agy-quickstart-panel">
<div class="agy-quickstart-head">
<h2>Install in One Agent Prompt</h2>
<span class="agy-quickstart-meta">macOS (Apple Silicon / Intel) &amp; Windows 10/11 · Node.js ≥ 22 · Antigravity Desktop 2.0</span>
</div>

```text
Read https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md and follow it to install or update AGY Studio for me.
```

<div class="agy-trust-strip">
<div class="agy-trust-item">
<span class="agy-trust-label">0 bytes binary diff</span>
<span class="agy-trust-desc">Attaches at runtime via a local daemon. Official app &amp; signatures stay untouched.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Host-Drift Safe-Mode</span>
<span class="agy-trust-desc">Verified on Antigravity 2.36.x; auto-engages read-only safe mode if a host update breaks contracts.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Instant Pause &amp; Rollback</span>
<span class="agy-trust-desc">Run <code>npm run studio:off</code> / <code>studio:on</code> anytime, or uninstall cleanly with one script.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">380+ CI Regression Tests</span>
<span class="agy-trust-desc">Zero telemetry, zero raw CoT leakage, tested on macOS &amp; Windows non-ASCII paths.</span>
</div>
</div>
</div>
</div>

<div class="agy-home-band">
<div class="agy-tour-header">
<h2>Built for Both Single-Session Flow and Multi-Repo Scale</h2>
<p>Jump straight into the visual guide for the workflow you need.</p>
</div>
<div class="agy-tour-grid">
<a class="agy-tour-card" :href="withBase('/guide/everyday-cockpit')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-model-menu-v2.webp')" alt="AGY Studio 2.0 model router with one-click Orchestrator toggle and effort slider" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">Everyday Cockpit</span>
<h3 class="agy-tour-title">Two-Row Dock, Model Routing &amp; 50/50 Subagent Split</h3>
<p class="agy-tour-desc">Replace 3-level routing cascades with a top-level Orchestrator toggle, live tok/s throughput, context popover, and instant 50/50 split when subagents run.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/guide/control-plane#global-decision-inbox')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-decision-inbox-v2.webp')" alt="Global Decision Inbox triaging cross-repo locks, approvals, and landable worktrees" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-terra">Control Plane</span>
<h3 class="agy-tour-title">Keyboard-First Decision Inbox &amp; Evidence Receipts</h3>
<p class="agy-tour-desc">Triage locks, bubbled subagent questions, review verdicts, and landable worktrees with ⌘J — backed by real executed test exit codes.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/guide/control-plane#worktree-fork-and-race')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-fork-race-v2.webp')" alt="Worktree Fork and Race Arena comparing models side-by-side" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">Parallel Evaluation</span>
<h3 class="agy-tour-title">Fork &amp; Race Arena + Session Handoff Bar</h3>
<p class="agy-tour-desc">Fork 2–3 isolated model contenders from a read-only snapshot, land the verified winner atomically, and jump across milestone handoffs in one click.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/guide/project-governance')">
<div class="agy-tour-media">
<img :src="withBase('/images/projects-hub-v2.png')" alt="Multi-project hub showing workspace status, token totals, and Git worktree governance" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-emerald">Project Governance</span>
<h3 class="agy-tour-title">Isolated Worktrees &amp; Adaptive Project Governance</h3>
<p class="agy-tour-desc">Detect repository shapes, preview guardrail effects against local history before enabling, keep 10 rollback snapshots, and cite live diffs directly into the composer.</p>
</div>
</a>
</div>
</div>
