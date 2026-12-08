# Parallel Subagents and `/boost` Escalation

The default `maga-fleet` plugin provides clean-context subagents for research, implementation, run-and-fix loops, and independent verification.

---

## Background Parallel Subagents (`maga-fleet`)

`maga-fleet` is a default zero-hook managed plugin that bundles four `max_depth=1` custom subagents tuned for clean parent context and parallel safety:

| Subagent | Default Model | Concurrency | Role & Boundaries |
| :--- | :--- | :--- | :--- |
| `scout` | `flash` | Up to 5 | Read-only codebase/log/dependency explorer; returns concise `<= 150`-word evidence receipts (`250`w hard cap) citing exact `file:line`. |
| `runner` | `pro` | One loop per task | Owns iterative build, test, or environment troubleshooting within a bounded edit scope and reports the passing command and diff. |
| `worker` | `pro` | 3 soft (5 disjoint) | Bounded implementation edits inside a linked feature worktree on strictly disjoint `Owned files`; runs targeted unit tests only (never full `npm test` or `git` commits). |
| `verifier` | `pro` | 1–2 | Read-only independent auditor checking `git diff --name-only` against owned scope, edge cases, and full test runs after workers finish. |

All subagent metric capsules live in the **side-panel** composer (`50/50` split view supported) so the main composer remains uncluttered.

---

## Two-Step Failure Escalation & `/boost`

To break infinite debug loops without burning high-tier tokens prematurely, `maga-opus-gate` pairs `transcript.jsonl` command exit-code tracking with a two-rung ladder (`escalation.mjs`):

1. **Rung 1 (`3×` same-signature command failure)**: injects a one-shot `PreInvocation` hint nudging the agent to delegate clean-context failure tracing to `scout` or `verifier` (ignoring benign read-only `ls`/`git status` calls in between).
2. **Rung 2 (`+2` additional failures after Rung 1)**: on turn stop, surfaces a user-confirmed **`⚡ Try /boost`** capsule state in `#agy-autonomy-pill` when Antigravity's native `/boost` command is available, pre-building an editable handoff brief combining the Lineage Charter and failure signature.
