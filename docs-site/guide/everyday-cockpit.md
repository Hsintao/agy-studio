<script setup>
import { withBase } from 'vitepress';
</script>

# Everyday Cockpit

Before scaling up to multi-repo orchestration, AGY Studio turns Antigravity's daily single-session surfaces — right Overview, bottom dock, sidebar, and conversation stream — into a transparent cockpit.

## Context & Dual-Pool Quota {#context-dual-pool-quota}

Vanilla Antigravity leaves roughly **75% of its right Overview panel blank** while keeping context usage, cache efficiency, and quota burn pace hidden. AGY Studio populates that panel with live local telemetry:

- **3-segment context bar & 1-click Compact**: Track cached tokens, fresh input tokens, and remaining headroom alongside Prompt Cache hit rate and cumulative thinking/text output. Color tints escalate at `60%` and `75%`, with a one-click `/compact` button right beside the counter.
- **Dual-pool `5h / Weekly` quotas with elapsed-time cursors**: Monitor **Gemini** and **Claude / GPT** pools side-by-side with reset countdowns and a **live time-window progress marker** across every bar. Whenever spend outpaces the clock cursor, you can see immediately that you will hit a rate limit before reset.
- **Workspace card & click-linked spend breakdown**: Inspect the active branch, open or edit global and project `AGENTS.md`, jump to your file manager, and **click any Day / Week / Month bar** to inspect its exact per-model token spend underneath.

<div class="agy-media-pair">
  <figure>
    <img :src="withBase('/images/quota-pools-v2.png')" alt="3-segment context bar and dual-pool 5h / Weekly quotas with live elapsed-time cursors" />
    <figcaption>3-segment context bar, Prompt Cache hit rate, and dual-pool 5h / Weekly quotas with elapsed-time cursors</figcaption>
  </figure>
  <figure>
    <img :src="withBase('/images/demo-overview-usage-v2.webp')" alt="Interactive usage chart linked to per-model token breakdown" />
    <figcaption>Click any Day / Week / Month bar to link its per-model token breakdown</figcaption>
  </figure>
</div>

---

## Bottom Dock & Model Routing {#bottom-dock-model-routing}

Vanilla Antigravity spreads variants across 15+ flat `Model (Low / Medium / High)` rows and nests routing three levels deep (`Router → Primary → Executor + Effort`). AGY Studio gathers every frequent control into one calm **two-row bottom dock**:

![AGY Studio 2.0 two-row bottom dock tour](/images/demo-dock-tour-v2.webp)

<p class="agy-caption"><em>Four-stop tour of the two-row dock: Autonomy &amp; Inbox capsule → Effort slider &amp; 1-click Orchestrator toggle → Context/quota popover &amp; live <code>tok/s</code> → 1-click <code>50/50</code> Subagent Split.</em></p>

- **1-click Master Orchestrator & persistent executor**: Replace the three-level routing cascade with a top-level Orchestrator toggle inside the model picker. Your chosen lightweight executor model persists across restarts, and new chats expose an inline **Custom Agent selector** at the top of the menu.
- **Family-grouped effort slider & decluttered list**: Group flat effort rows into model families paired with a direct effort slider. Hide models you never use, strip `New / Leaving Soon` promotional badges, and assign a default effort tier per family (motion themes can be reduced or turned off).
- **Live speed telemetry & 4-tier narrow-pane compression**: Display live **`tok/s · TTFT`** next to the context ring while adapting cleanly across 4 compression tiers on narrow windows so controls never wrap or clip.
- **1-click `50/50` Subagent Split**: Whenever background subagents run, click the dock subagent capsule once to tuck the sidebar into a symmetric `50/50` split and monitor both panes side-by-side; click again to restore.

<details>
<summary>Compare before/after: Vanilla 3-level nested routing → AGY Studio 1-click Orchestrator</summary>

![Before-and-after model menu comparison](/images/demo-model-menu-v2.webp)

</details>

---

## Animated 5-State Sidebar, Topbar & Settings {#sidebar-and-settings}

AGY Studio turns the sidebar and conversation header into high-signal operational navigation across busy multi-repo sessions:

<div class="agy-media-pair">
  <figure>
    <img :src="withBase('/images/sidebar-states-v2.png')" alt="Animated 5-state semantic sidebar icons and persistent topbar" />
    <figcaption>Animated 5-state semantic activity icons, bubbled subagent alerts, and persistent topbar</figcaption>
  </figure>
  <figure>
    <img :src="withBase('/images/settings-live-v2.png')" alt="AGY Studio Settings drawer with fair 4/8 cap, Simplified Chinese 95% CJK calibration, JSON export/import, and 1-click self-update" />
    <figcaption>Settings drawer: 4/8 fair cap, project sorting, Simplified Chinese with 95% CJK optical scale, JSON export &amp; self-update</figcaption>
  </figure>
</div>

- **Animated 5-state semantic activity icons**: Lightweight GPU-composited micro-motion separates five live states at a glance — primary reasoning (`orbit`), subagent/`/swarm` (`subagent`), background shell command (`command`), scheduled timer/cron (`timer`), and background wait (`bg-wait`) — alongside lock/approval indicators. Motion strictly respects `prefers-reduced-motion` and Studio's motion toggle.
- **Bubbled child-subagent alerts**: When a background subagent pauses for a tool approval or question, the alert bubbles straight onto the parent chat row and into the `⌘J` Decision Inbox.
- **Fair sidebar cap (`4/8`) & flexible sorting**: Caps visible chats per workspace and overall while keeping active and pending threads pinned so one heavy repository never floods the sidebar. Sort workspaces by `Fixed`, `Name`, `Usage`, or `Recent`, or switch to a single chronological Recents view.
- **Persistent project/branch topbar & drag-to-`@` context**: Switch projects, check the active Git branch/worktree and governance badge, or launch a fresh chat from any conversation header. Drag any sidebar chat or local file into the composer to attach it as `@` context.
- **Built-in Simplified Chinese & Extensions manager**: Zero-ASAR **Simplified Chinese** UI with **95% CJK optical font-height calibration**, `Skills / Plugins / MCP / Agents` filter tabs with in-app Create / Import local Skill, JSON settings export/import, and one-click in-app self-updates with automatic rollback.

---

## Conversation Stream & Non-Destructive In-Bubble Edit {#stream-and-edit}

Two defaults in vanilla Antigravity routinely interrupt flow: finished turns fold into a single `Worked for Xs` summary, and editing an earlier message immediately wipes all downstream replies.

- **3 Step Stream modes & Thought toggle**: Choose between **`Inline Briefs` (default)**, **`Compact`**, and **`Verbose`** (previewed live inside Settings). `Inline Briefs` keeps the model's milestone notes readable while collapsing pure tool chatter into quiet single-line rows. Toggle verbose English Thought blocks on or off anytime; code blocks longer than 40 lines fold cleanly with a sticky language & copy header.
- **In-bubble editing with downstream replies preserved**: Click any earlier user prompt to edit right inside its bubble. All downstream replies stay visible on screen for reference until you click **Resend**, paired with an independent **Revert files** toggle and `Esc` to cancel cleanly.

![Step stream modes and non-destructive in-bubble prompt editing](/images/demo-stream-edit-v2.webp)
