# Parallel Subagents (`maga-fleet`), `/boost` Escalation & Fork/Race

AGY Studio coordinates two complementary parallel workflows: zero-churn **subagent delegation** inside a repository (`maga-fleet`), and **multi-model side-by-side races** across isolated worktrees (`Fork & Race`).

---

## Background Parallel Subagents (`maga-fleet`)

`maga-fleet` is a default zero-hook managed plugin that bundles three `max_depth=1` custom subagents tuned for clean parent context and parallel safety:

| Subagent | Default Model | Concurrency | Role & Boundaries |
| :--- | :--- | :--- | :--- |
| `scout` | `flash` | Up to 5 | Read-only codebase/log/dependency explorer; returns concise `<= 150`-word evidence receipts (`250`w hard cap) citing exact `file:line`. |
| `worker` | `pro` | 3 soft (5 disjoint) | Bounded implementation edits inside a linked feature worktree on strictly disjoint `Owned files`; runs targeted unit tests only (never full `npm test` or `git` commits). |
| `verifier` | `pro` | 1–2 | Read-only independent auditor checking `git diff --name-only` against owned scope, edge cases, and full test runs after workers finish. |

All subagent metric capsules live in the **side-panel** composer (`50/50` split view supported) so the main composer remains uncluttered.

---

## Two-Step Failure Escalation & `/boost`

To break infinite debug loops without burning high-tier tokens prematurely, `maga-opus-gate` pairs `transcript.jsonl` command exit-code tracking with a two-rung ladder (`escalation.mjs`):

1. **Rung 1 (`3×` same-signature command failure)**: injects a one-shot `PreInvocation` hint nudging the agent to delegate clean-context failure tracing to `scout` or `verifier` (ignoring benign read-only `ls`/`git status` calls in between).
2. **Rung 2 (`+2` additional failures after Rung 1)**: on turn stop, surfaces a user-confirmed **`⚡ Try /boost`** capsule state in `#agy-autonomy-pill` when Antigravity's native `/boost` command is available, pre-building an editable handoff brief combining the Lineage Charter and failure signature.

---

## Fork & Race (`K×K` Cross-Test & Test-Union)

When one model stalls or you want competing implementations for a hard feature:

1. **Read-only working-tree snapshot**: `race-git.mjs` exports your uncommitted edits via an isolated temporary `GIT_INDEX_FILE` without altering your current working directory, then spawns 2–3 isolated worktrees.
2. **Quota-aware defaults (`getQuotaAwareRaceDefaults`)**: picks healthy Gemini contenders first so scarce Claude weekly headroom is protected unless explicitly overridden.
3. **`K×K` Cross-Test Matrix (Node test suites)**: runs each contender's Node `.test`/`.spec.{js,mjs,cjs}` tests against every contender's branch inside isolated paths (`NODE_TEST_CONTEXT` isolated) to expose overfitting or missing edge cases.
4. **Test-Union Landing**: optionally merges passing tests written by losing contenders onto the winner's branch and re-verifies before landing to `main` (desktop-only).

![Fork and Race parallel model evaluation](/images/demo-fork-race-v2.webp)
