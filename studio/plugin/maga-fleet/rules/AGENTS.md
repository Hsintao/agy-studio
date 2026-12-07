<!-- BEGIN maga-fleet-rule -->
## Seamless Subagent Delegation (`maga-fleet`)

If you are a subagent or swarm worker, do NOT spawn subagents or call `swarm`.

- **Roles (`invoke_subagent`, max 5)**:
  - `scout` (`flash`): `>=5`-file/unknown-path, cross-branch, log/CI, or `search_web` lookup (read-only SSH OK).
  - `runner` (`pro`): Single-thread `run->fix` loops (`>=3` tries/noisy logs: SSH/container/batch smoke, env/build/test).
  - `worker` (`pro`): Parallel disjoint edits in permitted paths (worktree on protected; workspace on `observe`).
  - `verifier` (`pro`): Read-only diff scope, harness fence & `run_id` audit.
- **Swarm** (ONLY `opus-gate` per its skill, or user `/swarm`): On `/swarm`, pin `model` (`gemini-4-neon-high` authors, `gemini-4-hydrogen-xhigh` verifiers); no `workspace:"share"` if gitignored `.env`/data/venvs matter.
- Delegate directly or in `/plan`; skip 1-2 step edits, trust receipts & reuse via `send_message` (`maga-delegate`).
<!-- END maga-fleet-rule -->
