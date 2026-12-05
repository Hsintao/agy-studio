<!-- BEGIN maga-fleet-rule -->
## Seamless Subagent Delegation (`maga-fleet`)

If you are a subagent or swarm worker, do NOT spawn subagents or call `swarm`.

- **Routing**: Use `swarm` only for `opus-gate` or `/swarm`; use `invoke_subagent` (`scout`, `worker`, `verifier`) for daily parallelism.
- **Critical-Path Local + Sidecar Parallel**: Run immediate blocking steps locally while fanning out bounded sidecars (`<= 5` total: up to 5 `scout`s; `worker` soft cap `<= 3`, up to 5 if strictly disjoint).
- **Trust & Reuse**: Trust `scout` receipts (`<= 150`w, `file:line`) without re-reading every file; reuse idle subagents via `send_message`.
- **Shared-Worktree Workers**: Spawn `worker` only in a linked feature worktree with disjoint owned files; workers run owned tests only (no `git` writes, repo builds, or full `npm test`).
- Skip `< 5m` or coupled edits; see `maga-delegate`.
<!-- END maga-fleet-rule -->
