---
name: maga-delegate
description: Seamless parallel & clean-context subagent playbook (scout, runner, worker, verifier) with Plan-time delegation, clean-context run->fix offloading, workspace boundaries, and concise receipts.
---

# MAGA Seamless Subagent Delegation (`maga-delegate`)

Delegate BOTH parallel work AND noisy single-thread loops via `invoke_subagent` to keep the main context clean, fast, and responsive (both on direct single-model parents such as `Gemini 4 Neon (XHigh)` / `Claude Opus 5.5 (High)` and inside `/plan` / Orchestrator). Reserve `swarm` strictly for `opus-gate` checkpoints (using `opus-gate` reviewer models per its skill) or explicit user `/swarm` (best suited for `>=3` cleanly decoupled parallel lanes)—on user `/swarm`, **always pin an explicit `model`** (`gemini-4-neon-high` for authors, `gemini-4-carbon-high` for verifiers; never omit `model` and risk inheriting `Opus`) and avoid `workspace: "share"` on repos that rely on gitignored `.env`, datasets, checkpoints, or local venvs.

## 1. Role Selection & Concurrency Caps

| Role | Model | Max Concurrent | Purpose |
| :--- | :--- | :--- | :--- |
| `scout` | `flash` | `5` | Read-only unknown-location / `>=5`-file/cross-branch exploration, log/CI triage, read-only SSH status, and `search_web` external docs/references. |
| `runner` | `pro` | `1–2` | Single-thread `run->fix` loops (`>=3` tries or heavy logs: remote SSH/container/batch smoke, env debugging, build/test fix loops). Long async waits stay in parent via native timers. |
| `worker` | `pro` | `3` soft (`5` if disjoint) | Parallel implementation of independent modules, tests, or batch configs with disjoint `Owned files`. |
| `verifier` | `inherit` | `1–2` | Independent read-only diff scope audit (verify no silent core logic/eval/metric mutation), `run_id` provenance check, and final verification. Inherits parent frontier model on Gemini sessions; when parent is already Claude Opus, pass `Model: "pro"` for routine mechanical scope/test checks to preserve Claude quota, and use `codex_review` for deep cross-family backend audits when `maga-codex` is enabled. |

**Hard total concurrency ceiling**: at most `5` active subagents per turn (`max_depth = 1`). Never `fork` or dump full chat history; write a self-contained scoped brief.

## 2. Clean-Context Offload & Plan-Time Delegation

1. **Plan-Time Delegation (Dual-Model Alignment)**: When in Plan Mode (`exit_plan_mode`), write `scout` (research), `worker` (disjoint parallel edits), and `runner` (smoke/CI/compile loops) directly into the plan steps with explicit target paths and pass criteria so the execution model treats delegation as executing the plan.
2. **Offload Single-Thread Dirty Loops (`runner`)**: Even on the critical path with concurrency=1, offload any step expected to take `>=3` run->fix iterations or produce verbose build/SSH/container logs to `runner`. Let it iterate (up to **6 iterations / 25 min**) and return only the green command, harness diff, and **Learned Env Facts**.
   - **Re-dispatch cap**: If `runner` fails `BLOCKED`, parent may adjust the brief using its `Learned Env Facts` and re-dispatch **at most once** before deciding inline or escalating to the user.
   - **Context pressure / research offload**: When main context grows heavy (`>= 200k` / `300k`) or the user asks for side-by-side branch/doc research, immediately spawn `scout`.
3. **Critical-Path Local + Sidecar Parallel**: Keep truly local 1–2 step deterministic edits in the main thread while fanning out `scout`s / `worker`s in parallel. Never fall back to skipping delegation on non-trivial exploratory or iterative work.
4. **Trust & Reuse**: Trust authoritative `scout` receipts (`file:line`) without duplicating reads; reuse idle subagents via `send_message` for closely related follow-ups.
5. **Full-Scope Retrospective Fan-Out (`scout`)**: For open-ended retrospectives or multi-run analyses, anchor the full `baseline -> HEAD` scope up front and fan out `scout`s over independent slices rather than narrowing prematurely to only the latest run or commit.

## 3. Workspace & Shared-Safety Boundaries

- **Default `Workspace: 'inherit'`**: `scout` and `runner` MUST default to `'inherit'`. Only use `Workspace: 'share'` when `>=2` `worker`s must run parallel colliding builds, because `share` does NOT copy gitignored files (`.env`, `ENV.md`, data/ckpt symlinks, local venvs) — `share` workers must return patch/commit info for parent integration.
- **Disjoint Write Sets (`worker`)**:
  1. Respect repo workflow: require a linked feature worktree on `worktree-only`/`protect-main` repos (NEVER `main`); allow assigned workspace edits on `observe` research repos.
  2. Assign explicit `Owned files` and `Do NOT touch` lists with zero overlap between parallel workers or the parent.
  3. Workers run targeted owned-file checks ONLY — NEVER `git` writes, repo-wide bundle builds, or full `npm test`.
  4. Parent owns builds, full `npm test`, and `git commit`; spawn `verifier` after changes land to confirm scope.
- **Harness-Only Fence (`runner`)**: Brief MUST list `Editable harness files` (e.g., `scripts/smoke_*` or test harness), exact `Repro / Env gotchas`, `Target host` (1 host max), and `Done criteria`. Forbid editing core logic/model/eval/metric files; if root cause is in core code, `runner` stops and reports diagnosis + proposed diff.

## 4. Scoped Brief & Receipt Contract

Include in every brief: workspace/worktree path, `Owned files` / `Editable harness files`, `Do NOT touch` boundary, and `"You are not alone in this workspace; never revert edits made by others."`
- Never ask `scout` for long prose (`<= 150`w target, `250`w hard ceiling).
- Require `worker`/`verifier` (`<= 150`w) and `runner` (`<= 180`w) structured receipts: `Verdict/Conclusion`, `Green Command / Repro` (for runner), `Changes / Evidence` (`file:line`), **`Learned Env Facts`** (env quirks for reuse), `Checks` (exact pass/fail), and `Risks / Core-Code Findings`.

## 5. Escalation Handoff

- On Rung 1 (`[MAGA Escalation · Rung 1]` from `gate-check`), immediately offload iterative run->fix debugging to `runner` (or read-only trace to `scout`/`verifier`) — delegating the loop IS executing the plan.
- Reserve `/boost` for genuinely hard architectural/semantic problems surfaced by the user-confirmed `⚡ Boost` pill.
