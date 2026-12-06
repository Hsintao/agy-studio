---
layout: home

hero:
  name: AGY Studio
  text: Spawning parallel agents is easy. Trusting what they merge is not.
  tagline: Git worktree isolation, real exit-code merge verification, multi-model races on dirty edits, and local-loopback phone approvals for Google Antigravity Desktop.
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
  - title: Real Exit-Code Merge Verification
    details: Unmask npm test || true failures from local transcripts, catch deleted or skipped tests, scan cross-worktree merge conflicts before landing, and copy PR summaries.
    link: /workflows/verify-and-land
    linkText: Verify & Land
  - title: Isolated Worktrees & Dry-Run Rules
    details: Bind each chat to its own Git worktree, match guardrails to repo type, replay stricter rules against local history first, and roll back across 10 snapshots.
    link: /projects/worktrees-and-governance
    linkText: Worktrees & Rules
  - title: Multi-Model Races & Parallel Subagents
    details: Fork dirty local edits to race 2–3 models with cross-model test suites, or dispatch read-only scouts, disjoint-file workers, and independent verifiers.
    link: /workflows/fleet-and-race
    linkText: Fleet & Race
  - title: Continuity & Mobile Approvals
    details: Resume dropped runs, compact on a warm prompt cache, pin goals across compactions, and approve blocked prompts from a loopback PWA or Android app.
    link: /remote/remote-control
    linkText: Remote Control
---

<script setup>
import { withBase } from 'vitepress';
</script>

<div class="agy-home-band">
  <div class="agy-showcase-card">
    <img :src="withBase('/images/demo-verify-land-v2.webp')" alt="AGY Studio topbar Verify and Land catching a masked npm test || true failure and cross-worktree conflict before enabling merge" />
    <p class="agy-showcase-caption">
      <strong>Worktrees solve file conflicts. AGY Studio solves trust.</strong> Catch masked <code>|| true</code> test failures and cross-worktree merge conflicts right in the topbar before unlocking <code>Land → main</code> (demo dataset).
    </p>
  </div>
</div>

<div class="agy-home-band">
<div class="agy-quickstart-panel">
<div class="agy-quickstart-head">
<h2>Install in One Agent Prompt</h2>
<span class="agy-quickstart-meta">macOS &amp; Windows 10/11 · Node.js ≥ 22 · Antigravity Desktop 2.0 (2.36.x baseline · live-verified macOS 2.38.0)</span>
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
<span class="agy-trust-desc">Contract baseline 2.36.x (live-verified on macOS 2.38.0); engages read-only safe mode after two failed host contract probes.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Reversible Toggle &amp; Uninstall</span>
<span class="agy-trust-desc">Pause anytime via <code>npm run studio:off</code> / <code>studio:on</code> or remove cleanly with one script.</span>
</div>
<div class="agy-trust-item">
<span class="agy-trust-label">Local-Only &amp; CoT-Private</span>
<span class="agy-trust-desc">Zero telemetry upload, raw chain-of-thought stripped from Remote, branch merges desktop-only.</span>
</div>
</div>
</div>
</div>

<div class="agy-home-band">
<div class="agy-tour-header">
<h2>Fork → Race → Verify → Land</h2>
<p>Jump straight to the workflow reference you need.</p>
</div>
<div class="agy-tour-grid">
<a class="agy-tour-card" :href="withBase('/projects/worktrees-and-governance')">
<div class="agy-tour-media">
<img :src="withBase('/images/projects-hub-v2.png')" alt="Multi-repo Projects Hub tracking active Git worktrees, subagents, background commands, and approval locks" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-rose">Worktrees &amp; Hub</span>
<h3 class="agy-tour-title">Multi-Repo Worktrees &amp; Dry-Run Guardrails</h3>
<p class="agy-tour-desc">Isolate chats per Git worktree, replay stricter rules against local history first, and track every active repo from one calm hub.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/workflows/fleet-and-race')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-fork-race-v2.webp')" alt="Fork &amp; Race parallel model comparison across isolated Git worktrees" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag is-terra">Parallel Agents</span>
<h3 class="agy-tour-title">Fork Dirty Edits &amp; Race 2–3 Models</h3>
<p class="agy-tour-desc">Compare models in isolated worktrees using cross-model test suites, or coordinate read-only scouts and disjoint-file workers.</p>
</div>
</a>
<a class="agy-tour-card" :href="withBase('/remote/remote-control')">
<div class="agy-tour-media">
<img :src="withBase('/images/demo-remote-phone-v2.png')" alt="AGY Studio Remote PWA side-by-side mobile approval inbox and live thread confirmation" />
</div>
<div class="agy-tour-body">
<span class="agy-tour-tag">Mobile &amp; Continuity</span>
<h3 class="agy-tour-title">Step Away &amp; Approve from Phone</h3>
<p class="agy-tour-desc">Pin constraints across compactions and unblock shell or file-lock approvals over a loopback PWA or Android client.</p>
</div>
</a>
</div>
</div>
