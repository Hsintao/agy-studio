<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="68" height="68" />

# AGY Studio

<h3>Every step visible, every repo isolated, long runs that stay on track.</h3>

<sub>A zero-invasive engineering layer for Google Antigravity Desktop</sub>

<br /><br />

**English** · [简体中文](./README.zh-CN.md)

[![GitHub Stars](https://img.shields.io/github/stars/LiWithDream/agy-studio?style=flat-square&logo=github)](https://github.com/LiWithDream/agy-studio/stargazers)
[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![macOS & Windows](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-1f2328?style=flat-square&logo=apple&logoColor=white)](#platforms)
[![Antigravity](https://img.shields.io/badge/Antigravity-Desktop%202.0-4285F4?style=flat-square)](#interface-and-usage)
[![Chinese UI](https://img.shields.io/badge/UI-English%20%7C%20简体中文-10B981?style=flat-square)](#interface-and-usage)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

Paste one prompt into your agent to install automatically → **[Quick Start](#quick-start)**

<table>
  <tr>
    <td align="center" width="216" valign="top">
      <a href="#interface-and-usage"><img src="./docs/images/icons/section-craft.png" width="36" height="36" alt="" /></a><br />
      <a href="#interface-and-usage"><b>Interface &amp; Usage</b></a><br />
      <sub>Visible steps · Clear spend</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#parallel-projects"><img src="./docs/images/icons/pillar-parallel.png" width="36" height="36" alt="" /></a><br />
      <a href="#parallel-projects"><b>Parallel Projects</b></a><br />
      <sub>One chat · One worktree</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#review-gate"><img src="./docs/images/icons/pillar-review.png" width="36" height="36" alt="" /></a><br />
      <a href="#review-gate"><b>Review Gate</b></a><br />
      <sub>Critical steps · Second eyes</sub>
    </td>
    <td align="center" width="216" valign="top">
      <a href="#long-runs"><img src="./docs/images/icons/pillar-autopilot.png" width="36" height="36" alt="" /></a><br />
      <a href="#long-runs"><b>Long-Run Continuity</b></a><br />
      <sub>Hot compact · Clean resume</sub>
    </td>
  </tr>
</table>

<img src="./docs/images/demo-cockpit-v2.webp" alt="AGY Studio walkthrough: transparent conversation stream and live usage, isolated Git worktrees with @file context, Review Gate cross-model check, and G3 milestone handoff" width="100%" />

<sub><i>Transparent stream &amp; live usage → isolate in a Git worktree and cite uncommitted diffs → invoke a cross-model Review Gate → hand off progress to a fresh chat (metrics in screenshots are demo fixtures).</i></sub>

</div>

---

Vanilla Antigravity ships strong models, yet day-to-day work often feels tucked behind a black box: finished turns collapse every intermediate step away, background chats spin the same generic indicator, and dual-pool quota headroom or per-project token spend stays out of sight. Once you run multiple repositories in parallel or push a session past several hours, shared working directories and multi-compaction drift start breaking your flow.

**AGY Studio** first opens up and refines the interface you stare at eight hours a day, then adds three core mechanisms underneath for parallel repos and long-running tasks.

---

<a id="interface-and-usage"></a>

## <img src="./docs/images/icons/section-craft.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;The Everyday Interface: Transparent Steps, Fluid Controls, Visible Quota

### Conversation Stream: Keep the Reasoning Trail, Edit Prompts In-Bubble

Finished turns no longer fold everything into a single `Worked for Xs` black box — milestone notes written to you stay expanded automatically, pure file/tool steps surface a one-line inline summary, and long code blocks fold cleanly with copy headers. Need to refine an earlier prompt? Click to **edit directly inside the original message bubble**: downstream replies remain visible on screen for reference until you hit **Resend**, with an independent **Revert files** toggle and `Esc` to cancel at any time.

<img src="./docs/images/demo-stream-edit-v2.webp" alt="Preserved reasoning notes, folded long code blocks, and in-bubble prompt editing demo" width="100%" />

### Bottom Dock: Slide Reasoning Effort, Split Subagents 50/50 in One Click

Skip hunting through long model variant menus — open the dock capsule to drag the reasoning effort slider directly, complete with family-specific fluid motion ribbons across `Neon`, `Carbon`, and `Opus` (and hide models you never use). When background subagents launch, a live status capsule appears in the dock: **click once to tuck the sidebar and enter a symmetric `50/50` split view** side by side; click again to restore a single pane.

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-effort-ribbon-v2.webp" alt="Fluid motion ribbon effort slider across model families" width="100%" />
      <br /><sub><i>Drag to adjust reasoning tier with family-reactive fluid ribbons (live preview in Settings)</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-subagent-split-v2.webp" alt="One-click 50/50 symmetric subagent split from the bottom dock" width="100%" />
      <br /><sub><i>One-click 50/50 symmetric subagent split and single-pane restore</i></sub>
    </td>
  </tr>
</table>

### Quota & Token Analytics: Dual-Pool Headroom and Click-Linked Spend

Stop discovering rate limits by hitting a wall mid-task. The Overview panel and dock context ring display live `5h / Weekly` remaining percentages, reset countdowns, and prompt cache hit rates across both Gemini and Claude/GPT pools; **click any Day / Week / Month bar** to inspect its hover breakdown and link per-model token spend directly underneath.

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/quota-pools-v2.png" alt="Dual-pool 5h and weekly quota headroom, reset timers, and prompt cache hit rate" width="74%" />
      <br /><sub><i>Gemini &amp; Claude/GPT 5h / weekly headroom, timers, and cache hit rate</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-overview-usage-v2.webp" alt="Click any bar to inspect details and link per-model token breakdown" width="74%" />
      <br /><sub><i>Click any Day / Week / Month bar to link its per-model spend breakdown</i></sub>
    </td>
  </tr>
</table>

### Sidebar States & Localization: Tell Who Is Busy and Where It Paused at a Glance

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/sidebar-states-v2.png" alt="Multi-state sidebar activity icons, bubbled subagent approval alerts, and topbar project breadcrumb" width="100%" />
      <br /><sub><i>Distinct activity glyphs, bubbled subagent alerts, and topbar project bar</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/settings-live-v2.png" alt="AGY Studio Settings drawer with built-in Simplified Chinese toggle and one-click self-update" width="100%" />
      <br /><sub><i>Language switch (built-in Simplified Chinese), appearance tuning, and one-click updates</i></sub>
    </td>
  </tr>
</table>

- **State-specific sidebar icons**: Primary reasoning (orbiting stars), waiting on subagents or `/swarm` (purple bot), long shell commands (cyan terminal), and scheduled timers (amber clock) each carry their own icon; paused approvals distinguish command execution, file permissions, and user questions — and if a child subagent blocks on an approval, **its alert automatically bubbles up to the parent row** so nothing stalls silently out of sight.
- **Persistent project topbar, Customizations tabs & Settings drawer**: Switch projects or start a scoped new chat from the conversation header, and drag chats or files straight into the input box as `@` mentions. Includes zero-ASAR **Simplified Chinese** UI localization, `Skills / Plugins / MCP / Agents` filter tabs with a local Skill creator, and per-feature toggles in Settings.

---

<a id="engineering-core"></a>

## Three Mechanisms Behind Complex Work

A clean interface helps you see clearly and move fast; when you juggle multiple repositories at once, touch sensitive code paths, or let a session run for hours, delivery depends on the three mechanisms below.

---

<a id="parallel-projects"></a>

### <img src="./docs/images/icons/pillar-parallel.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;1. Parallel Projects: One Chat, One Isolated Worktree

Running multiple chats against a single local checkout means switching branches in one tab silently mutates files under another. AGY Studio isolates parallel tracks at the filesystem level and puts live Git context right next to your prompt box:

<img src="./docs/images/demo-git-worktree-v2.webp" alt="Isolate in a dedicated Git worktree, insert uncommitted @limiter.ts in one click, and inspect recent commit diffs" width="100%" />

- **Per-chat Git Worktrees & branch guardrails**: Create or switch dedicated worktrees from the Project view or conversation topbar, and enforce main-branch and force-push protection per repository — policies live in your local user directory without touching tracked repo files, synced with the built-in `wt` CLI.
- **One-click `@` context from uncommitted diffs**: Expand uncommitted files and recent commit diffs right inside the Project page without switching to an external terminal; click `+` or drag into the composer to review changes or draft commit messages.
- **Global Projects hub**: Survey branch state, `AGENTS.md` instructions, and recent chats across every repository on one screen, with optional commit-grounded next-step starter prompts.

<details>
<summary><b>View the global Projects hub overview</b></summary>
<br />
<p align="center">
  <img src="./docs/images/projects-hub-v2.png" alt="AGY Studio global Projects hub overview" width="96%" />
</p>
</details>

---

<a id="review-gate"></a>

### <img src="./docs/images/icons/pillar-review.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;2. Cross-Model Review Gate: Fresh Eyes at Critical Checkpoints

When the same model writes and self-reviews inside a single context window, it easily slides past its own initial blind spots. **Your primary model drives momentum; a strong reviewer model from another angle challenges assumptions** — spinning up an independent high-tier check at the four moments where mistakes cost the most:

<p align="center">
  <img src="./docs/images/opus-gate-v2.png" alt="Review Gate dock capsule and popover with Carbon High / Opus High switcher and live quota headroom" width="84%" />
</p>

| Checkpoint | When It Engages | What It Audits |
| :--- | :--- | :--- |
| **`plan`** | Finalizing a multi-module design before implementation | Hidden coupling, missing edge cases, flawed architectural premises |
| **`risk`** | Diffs touching core scheduling, daemons, build, or security paths | Concurrency races, permission gaps, subtle state regressions |
| **`debug`** | Repeated command or test failures without a clear root cause | Fresh root-cause diagnosis outside the active debugging tunnel |
| **`stop`** | Wrapping up a large multi-step change before merging | Final read-only pre-merge diff audit to catch lingering defects |

- **Dual high-tier reviewers, zero-friction by default**: Switch directly between **`Opus High`** (Claude) and **`Carbon High`** (Gemini) inside the popover; defaults to a **non-blocking Semi-auto dock pill** (never stalls merges or deploys unless you click review), with an optional experimental **Auto** mode that can pause at key checkpoints to dispatch read-only reviews via `/swarm`.
- **Built-in quota circuit breaker**: Tracks `5h / Weekly` remaining quota for the selected reviewer and falls back gracefully to the dock pill below your safety floor so reviews never unexpectedly drain your subscription.

---

<a id="long-runs"></a>

### <img src="./docs/images/icons/pillar-autopilot.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;3. Long-Run Continuity: Work With Cache and Memory Limits, Drift Less

Long sessions usually break in three places: cold-cache recomputation after long waits, early constraints forgotten across lossy compactions, and mid-stream drops. AGY Studio backs up each stage:

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-handoff-v2.webp" alt="G3 compaction badge and one-click milestone handoff demo" width="100%" />
      <br /><sub><i>Package Git snapshot &amp; progress into a fresh chat with one click at G3</i></sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="./docs/images/demo-silent-resume-v2.webp" alt="One-click silent Resume after abnormal interruption leaving a minimal Resumed divider" width="100%" />
      <br /><sub><i>Silent one-click recovery leaving only a subtle <code>▸ Resumed</code> hairline</i></sub>
    </td>
  </tr>
</table>

- **Compact while prompt cache is hot (`Auto-Compact`)**: Before long scheduled waits or when context fills up, prompts gently in the dock by default (or runs automatically) to execute `/compact` before your prompt cache expires — saving recomputation while protecting unsent drafts.
- **Compaction Handoff + Deterministic Locks**: Tracks compaction generation (`G3`) in the dock and packages your Git snapshot and key progress into a fresh chat with one click; when a repository opts into `.agents/locks.json`, pre-edit confirmation guards critical files and experiment parameters (zero noise when absent; heuristic anchor proposals remain off by default under Experimental Settings).
- **Silent breakpoint recovery (`Resume`)**: Distinguishes genuine abnormal drops (errors, aborts, step caps) from normal subagent, timer, or question waits — click `Resume` in the dock to continue cleanly without cluttering the chat with synthetic nudge prompts.

---

<a id="quick-start"></a>

## Quick Start

**Requirements**: macOS (Apple Silicon / Intel) or Windows 10/11 (x64 / ARM64) · Node.js `>= 22` · Google Antigravity Desktop 2.0

### Recommended: Paste This Prompt into Antigravity or Claude Code

```text
Check Node.js >= 22 (`node -v`). Install or update AGY Studio on the stable release channel (do NOT run `git pull --ff-only` manually — stable channel checks out the latest Release tag):
- macOS: if ~/Developer/agy-studio/.git or ~/.local/share/agy-studio/.git exists, cd there and run `bash ./install.sh --channel stable`; otherwise run `curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash`.
- Windows 10/11 (PowerShell): if %LOCALAPPDATA%\agy-studio\.git exists, cd there and run `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Channel stable`; otherwise run `irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex`.
After install, read docs/INSTALL_AGENT.md and run `node studio/cli.mjs doctor` to verify. Do NOT modify app binaries, delete existing chats or settings, or quit/relaunch Antigravity from inside an active Antigravity session (if doctor reports pending_restart, ask me to restart Antigravity manually).
```

> **One-click updates & clean uninstall**: Starting with `v1.7.0`, check and install future updates directly inside the **AGY Studio Settings drawer** with automatic rollback on failure (upgrading from `v1.6.0` or earlier uses the Quick Start prompt above once). Official client binaries stay untouched; run `bash ./uninstall.sh` (macOS) or `.\uninstall.ps1` (Windows) anytime to restore completely.

<details>
<summary><b>Alternative install methods (Prebuilt archives / From source / Diagnostics)</b></summary>

#### Option 2: Prebuilt Release Archive (No `npm install` Required)

Download `agy-studio-v*-macos.tar.gz` (macOS) or `agy-studio-v*-windows.zip` (Windows) from [Releases](https://github.com/LiWithDream/agy-studio/releases) and run the installer:

```bash
# macOS
tar -xzf agy-studio-v*-macos.tar.gz && cd agy-studio-v*-macos && bash ./install.sh
```

```powershell
# Windows (PowerShell)
Expand-Archive .\agy-studio-v*-windows.zip -DestinationPath .
cd .\agy-studio-v*-windows; powershell -ExecutionPolicy Bypass -File .\install.ps1
```

#### Option 3: Install from Source (`stable` Default, `edge` Optional)

```bash
# macOS (append --channel edge for bleeding-edge main; --no-rules to skip terminal fast-io rules)
curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
```

```powershell
# Windows (PowerShell — append -Channel edge for main; -NoRules to skip rules)
irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
```

#### Diagnostics & Uninstall

| Command | Purpose |
| :--- | :--- |
| `node studio/cli.mjs doctor` | Verify daemon health, client attachment, plugin sync, and proxy environment |
| `bash ./uninstall.sh` / `.\uninstall.ps1` | Cleanly remove the runtime layer and daemon while preserving all chats & personal settings |

</details>

---

<a id="safe-fast"></a>

## <img src="./docs/images/icons/section-shield.png" width="24" height="24" align="absmiddle" alt="" /> &nbsp;Safe & Fast Foundation

- **`0 bytes` modified in official app binaries**: Attaches at runtime via a single local daemon and CDP without touching `/Applications/Antigravity.app` or `Antigravity.exe` / `app.asar`, keeping code signatures and official auto-updates intact.
- **Read-only local telemetry**: Quota and usage views read local state databases strictly read-only with zero remote telemetry or cloud relays; optional AI starter suggestions connect directly to Google AI Studio only when a local Gemini API key is configured, and can be disabled anytime in Settings.
- **Smooth high-speed streaming**: Core Studio modules batch reads and writes through a single root scheduler, live throughput updates mutate leaf text nodes only, and automated guards enforce zero global `:has()` selectors (**`290+`** regression and invariant tests passing, verified live on **Antigravity Desktop `2.36.x`**).

---

<a id="platforms"></a>

## Platform Support, Compatibility & Extensions

- **Platforms**: Native support for **macOS** (`LaunchAgent` supervision with shell proxy environment forwarding) and **Windows 10/11** (headless Task Scheduler supervision + Start Menu launcher bootstrap).
- **Plugin coexistence**: Runs cleanly alongside `INK-Q/agy-fast`; because AGY Studio vendors `Lumidarin/agy-capsule` (MIT) and distilled `fast-io` rules directly, avoid enabling standalone `agy-capsule` or `WhiteBr1ck/agy-powertools` simultaneously.

<details>
<summary><b>Proxy troubleshooting (<code>Error Loading Models</code> / <code>EOF</code>)</b></summary>
<br />
This error originates from Antigravity's native backend when its proxy or TLS connection to Google services drops: enable <b>System Proxy</b> or <b>TUN mode</b> in your proxy client, and run <code>node studio/cli.mjs doctor</code> to inspect proxy diagnostics.
</details>

<details>
<summary><b>Advanced extension: Self-hosted Remote Control (for users with private domains / mesh networks)</b></summary>
<br />
Includes an off-by-default loopback gateway (bound strictly to <code>127.0.0.1:18791</code>) with responsive desktop/mobile PWA and Android clients for remote session viewing, tool approvals, and Git diff inspection. Requires <b>Cloudflare Access</b> or a private <b>Tailscale</b> tailnet for edge authentication — <b>never expose it through unauthenticated public tunnels</b>.
</details>

<details>
<summary><b>Contributing</b></summary>
<br />
Issues and Pull Requests are welcome — see <b><a href="./CONTRIBUTING.md">CONTRIBUTING.md</a></b> for contributor workflow (run <code>npm run build:remote &amp;&amp; npm test</code> locally).
</details>

---

## Acknowledgements

AGY Studio builds on design inspiration and MIT-licensed core code from these open-source projects:

- [**hongqi7/Anti-Claude**](https://github.com/hongqi7/Anti-Claude) — Provided the zero-invasive local CDP daemon foundation, Claude-inspired light/dark visual tokens, and Overview panel framework.
- [**Lumidarin/agy-capsule**](https://github.com/Lumidarin/agy-capsule) (MIT License) — Vendored in `vendor/agy-capsule/`, providing the model & effort picker, multi-family slider animations, and local SQLite usage parser.
- [**LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider**](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider) (MIT License) — Introduced via `agy-capsule`, contributing family-specific animated slider tracks and direct tier commits.
- [**oil-oil/agy-fast-io**](https://github.com/oil-oil/agy-fast-io) — Contributed the search-first batched terminal reading workflow distilled into optional rules.

<sub><i>Independent community open-source project (not affiliated with Google) · Previously published as MAGA · MIT License — if AGY Studio helps your daily workflow, consider leaving a ⭐.</i></sub>
