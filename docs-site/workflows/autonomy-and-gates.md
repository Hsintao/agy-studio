# Autonomy Profiles, Auto-Compact & Cross-Model Review Gates

The single `#agy-autonomy-pill` beside the composer manages three unattended workflow safeguards under one quiet control (`Solo`, `Guarded`, or `Fleet`), holding non-urgent prompts until the agent finishes and waits at the composer (`isConversationBusy`).

| Preset | Review Gate (`opusGateMode`) | Auto-Compact (`autoCompactMode`) | Settle Verify (`fleetVerifyMode`) | Best For |
| :--- | :--- | :--- | :--- | :--- |
| `solo` | `off` | `semi` | `off` | Quick scripts, exploration, zero interruption |
| `guarded` *(default)* | `semi` | `semi` | `semi` | Daily engineering with non-blocking guardrails |
| `fleet` | `semi` (upgradeable) | `auto` | `auto` | Multi-repo parallel workflows & unattended runs |

---

## Silent Resume on Dropped Runs

If Antigravity disconnects mid-stream or hits a transient tool stall, `resume-detector.mjs` reads local SQLite conversation state and flags `interrupted` runs (while explicitly ignoring clean completed bare `/compact` checkpoints) so one click or auto-resume continues safely without polluting your prompt with system boilerplate.

---

## Warm-Cache Background Auto-Compact

Antigravity prompt caches expire after short idle windows. `auto-compact-runner.mjs` monitors `Stop` hook snapshots and dispatches `/compact` in the background while the cache is still warm—**but only when `classifyQuietBoundary()` returns quiet**:
- **Allowed**: normal turn-end pauses above threshold, daemon background servers (`isDaemon: true`), and unconditional long timers/crons (`>= autoCompactMinWaitSec`, default `300s`).
- **Blocked (fail-closed)**: active foreground shell commands, running subagents/workflows, pending tool/plan/question approvals, short or conditioned timers (`TimerCondition`), or active child conversations.

Unconfirmed requests automatically roll back after a 60s verification check without corrupting cooldown counters.

---

## Cross-Model & Plan-Mode Review Gates

`maga-opus-gate` provides read-only architectural and safety checkpoints via `swarm` across four semantic gates (`plan`, `risk`, `debug`, `stop`):

- **Plan-Mode Gate (`exit_plan_mode`)**: automatically audits complex structured plans once per execution episode when `opusGateMode === 'auto'`, snapshots the plan file, and surfaces non-blocking review pills in `semi` or quota-fallback states.
- **Quota Breaker & Carbon High Fallback**: when `opusGateModel` is `opus` (`claude-opus-5-5-high`) and Claude 5h/weekly headroom drops below configured thresholds (`opus-budget.mjs`), Studio surfaces **`Review with Carbon High`** (`gemini-4-carbon-high`) or switches automatically if `opusGateCarbonFallback` is enabled.
- **Warm Cache Reuse**: keeps a `waiting` reviewer worker alive across multi-stage checkpoints (`0` idle tokens) and sends diff deltas incrementally before killing the worker with `--clear`.
