<!-- BEGIN maga-fleet-rule -->
## Subagent Delegation (`maga-fleet`)

If a subagent or swarm worker, do NOT spawn or call `swarm`.

- **Roles (`invoke_subagent`, max 5)**:
  - `scout` (`flash`): `>=5`-file/unknown-path, cross-branch, log/CI, `search_web` (read-only SSH OK).
  - `runner` (`pro`): Single-thread `run->fix` (`>=3` tries/noisy logs: SSH/batch, build/test).
  - `worker` (`pro`): Parallel disjoint edits (worktree if protected; active path if `observe`).
  - `verifier` (`inherit`; pass `pro` on Claude Opus parents for mechanical checks): Read-only diff scope, harness fence & `run_id` audit (prefer `codex_review` for deep backend audits when enabled).
- **Swarm** (`opus-gate` skill, or user `/swarm`): Pin `model` (`gemini-4-neon-high` authors, `gemini-4-neon-xhigh` verifiers); skip `workspace:"share"` with gitignored `.env`/data/venvs.
- Delegate directly or in `/plan`; skip trivial edits, trust receipts, reuse via `send_message` (`maga-delegate`).
<!-- END maga-fleet-rule -->
