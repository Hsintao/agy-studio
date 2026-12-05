<!-- BEGIN maga-fleet-rule -->
## Seamless Subagent Delegation (`maga-fleet`)

If you are a subagent or swarm worker, do NOT spawn subagents or call `swarm`.

- **Roles (`invoke_subagent`, max 5; `swarm` only for `opus-gate`/`/swarm`)**:
  - `scout` (`flash`): Unknown-location / `>=5`-file, cross-branch, log/CI, or `search_web` docs research (read-only SSH OK).
  - `runner` (`pro`): Single-thread `run->fix` loops (`>=3` tries/heavy logs: SSH/container/batch smoke, env debug, build/test fix).
  - `worker` (`pro`): Parallel disjoint edits in repo-permitted paths (worktree on protected; workspace on `observe`).
  - `verifier` (`pro`): Read-only diff scope, harness fence & `run_id` audit.
- **Plan & Execute**: Put `scout`/`runner`/`worker` steps directly in `exit_plan_mode` plans. Trust receipts; reuse idle subagents via `send_message`.
- Skip only 1-2 step deterministic edits; see `maga-delegate`.
<!-- END maga-fleet-rule -->
