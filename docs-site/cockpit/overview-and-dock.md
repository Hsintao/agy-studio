# Desktop Cockpit: Overview, Dock, Step Plan & Sidebar

The Desktop Cockpit turns local read-only SQLite telemetry, composer state, and sidebar metadata into transparent controls while preserving Antigravity's native layout.

## Overview Panel & Dual-Pool Quotas

The right-hand Overview panel replaces empty space with two live views:

- **Context & Prompt Cache card**: displays active context fill (`cacheRead + uncached` vs. model window limit), three-segment visual ratio, Prompt Cache hit rate (`%` + session average), and a manual **Compact** trigger with urgency colors at `60%` / `75%` (`autoCompactThresholdPct`).
- **Dual-pool quota pacing**: splits **Gemini** and **Claude / GPT** into independent **5-hour** and **Weekly** bars. Each bar overlays a vertical **elapsed-time tick** so you see immediately whether your current consumption pace is ahead of or behind the reset window.
- **Usage breakdown**: click any daily, weekly, or monthly chart column to inspect per-model token spend underneath.

![Context headroom and dual-pool quota pace](/images/quota-pools-v2.png)

---

## Streamlined Two-Row Dock & Model Routing

The bottom composer bar collapses deep routing menus into fast controls:

- **Unified Orchestrator switch**: toggle Orchestrator mode directly at the top of the model menu, pick custom sub-agents on new threads, and keep lightweight executor selections persistent across restarts.
- **Family-grouped effort defaults**: fold unused model families, hide unused models or promotional labels, and pin default reasoning effort per family (e.g. `Gemini 4 Neon` defaults to `high`).
- **Live throughput & narrow-pane tiers**: shows live `tok/s` and `TTFT` on an interactive capsule and progressively trims labels across 4 width tiers without wrapping.
- **Side-panel subagent split**: when subagents run in the side panel, 3 compact metric capsules appear in the side composer; clicking opens a clean `50/50` split pane between parent and subagent without crowding the main composer.

![Model router with Orchestrator toggle and effort controls](/images/demo-model-menu-v2.webp)

---

## Pinned Step Plan Bar & Tool Auto-Collapse

The **Pinned Step Plan Progress Bar (`#agy-step-plan-bar`)** extracts the latest `update_steps` checklist from the conversation database and docks a compact progress bar above the main composer (`done/total` badge, pulsing active headline, expandable task checklist, and dismiss button on completion; controlled by `stepPlanDockEnabled`).

**Active Tool Auto-Collapse** intercepts Antigravity's auto-expansion on `tool-group-collapsible` rows while tools run, keeping the stream readable as single-line rows while keeping `WAITING` / approval cards open and honoring manual clicks (`collapseToolDetails`).

---

## Conversation Stream, Sidebar & Windows Lite Mode

The stream keeps phase summaries inside `Worked for` sections, folds code blocks over 40 lines, and supports **non-destructive in-bubble prompt edits** that preserve downstream replies until you confirm **Resend**.

Sidebar rows distinguish primary reasoning (`orbit`), active subagents (`subagent`), running commands (`command`), waiting timers (`timer`), background waits (`bg-wait`), and bubbled approval locks. Visibility enforces `4/8` per-project/total caps across 4 sort modes (`recent`, `fixed`, `name`, `usage`) with reorder cooldown.

Built-in Simplified Chinese includes 95% CJK optical scaling. On Windows (`win32`), Studio sets `data-agy-perf="lite"`, pausing inner-SVG loops, hidden animations, and full-screen backdrop blurs under a single root `MagaKernel` observer with zero CSS pseudo-has rules.
