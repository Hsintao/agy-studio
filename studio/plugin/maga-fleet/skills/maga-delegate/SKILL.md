---
name: maga-delegate
description: Seamless Codex-style parallel subagent playbook (scout, worker, verifier) with clean-context scoped briefs, shared-worktree safety boundaries, and <=150-word evidence receipts.
---

# MAGA Seamless Subagent Delegation (`maga-delegate`)

Delegate bounded sidecar work automatically via `invoke_subagent` while keeping the main conversation context clean and responsive. Reserve `swarm` strictly for `opus-gate` checkpoints or explicit user `/swarm`.

## 1. Role Selection & Concurrency Caps

| Role | Model | Max Concurrent | Purpose |
| :--- | :--- | :--- | :--- |
| `scout` | `flash` | `5` | Read-only codebase/log/dependency exploration and root-cause tracing. |
| `worker` | `pro` | `3` soft (`5` if strictly disjoint) | Bounded code/test edits in an active linked feature worktree. |
| `verifier` | `pro` | `1–2` | Read-only diff scope check (`git diff --name-only <= owned`) + full suite verification after workers return. |

**Hard total concurrency ceiling**: at most `5` active subagents per turn. Never use `fork` or dump full chat history; pass a self-contained scoped brief instead.

## 2. Critical-Path Local + Sidecar Parallel Heuristic

1. Identify the **immediate blocking next step** and execute it locally in the main rollout so you never sit idle waiting on a trivial blocker.
2. Fan out **non-blocking sidecars** immediately in parallel (`scout`s for distinct research questions; disjoint `worker`s for independent modules/tests).
3. Skip delegation for small `< 5 min` changes or tightly coupled single-file edits.
4. Trust authoritative `scout` receipts (`file:line` citations) without duplicating their reads; reuse idle subagents via `send_message` for related follow-ups.

## 3. Shared-Worktree 4-Rule Safety Boundary (Mandatory for `worker`)

Before spawning any `worker`:
1. **Linked Feature Worktree Required**: Confirm the parent session is already working inside a linked feature worktree (NEVER `main`).
2. **Disjoint Write Sets**: Assign each `worker` an explicit `Owned files` list and `Do NOT touch` boundary; zero overlapping files between parallel workers or the parent.
3. **Isolated Checks Only**: Instruct every `worker` to run targeted unit checks ONLY on its owned files — NEVER run `git` write/commit/checkout/reset commands, repo-wide bundle builds, or full `npm test`.
4. **Parent Owns Serialization & Verification**: Parent alone runs builds, full `npm test`, and `git commit`; spawn `verifier` after all workers return to audit `git diff --name-only` stays within owned scope.

## 4. Scoped Brief & <= 150-Word Receipt Template

Every brief MUST include:
- Exact active worktree absolute path.
- Explicit `Owned files` / scope and `Do NOT touch` boundaries.
- `"You are not alone in this worktree; never revert edits made by others."`
- Never ask `scout` for long prose reports that override its receipt ceiling (`<= 150`w focused, `<= 250`w hard max); split broad audits across narrower scouts if more detail is needed.
- Required `<= 150`-word structured Receipt:
  - `Conclusion`: concise outcome
  - `Evidence / Changes`: exact `file:line` or modified paths
  - `Checks`: exact commands run and pass/fail counts
  - `Risks`: open edge cases or `none`

## 5. Escalation Handoff

- On Rung 1 (`[MAGA Escalation · Rung 1]` from `gate-check`), immediately delegate clean-context failure tracing to `scout` or `verifier` with the exact error signature and candidate paths before attempting more inline edits.
- Reserve `/boost` for genuinely hard problems surfaced by the user-confirmed `⚡ Boost` pill.
