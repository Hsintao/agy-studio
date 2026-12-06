# Topbar Verify & Land, Collision Radar & Evidence Receipts

Before merging parallel worktree branches back to `main`, Studio moves verification, collision detection, and atomic landing directly into the conversation topbar worktree menu (`#agy-wt-menu`), plus a turn-settle capsule nudge governed by `fleetVerifyMode`.

*(Note: Previous desktop full-screen `Decision Inbox` and `Receipt Drawer` overlays were retired in favor of the topbar workflow; mobile/browser users still have read-only Inbox & Receipt views in Remote PWA.)*

![Topbar Verify and Land catching a masked rc=1 test failure and cross-worktree conflict before enabling merge](/images/demo-verify-land-v2.webp)

---

## How Evidence Receipts Verify Real Test Runs

Rather than trusting a model's prose summary ("all tests passed"), `receipt-service.mjs` and `receipt-transcript.mjs` scan the local `transcript_full.jsonl` for the bound worktree and evaluate real execution outcomes:

1. **Unmasking hidden failures**: inspects `run_command` exit codes and flags masked shell patterns such as `npm test || true`, `cmd; echo ok`, or piped commands where a failing test stage was swallowed.
2. **4 deterministic states**:
   - **Verified (`passed`)**: latest test command exited `0` after the last file mutation.
   - **Failed (`failed`)**: test command exited non-zero or failed inside a pipeline/chain.
   - **Unverified after edit (`unverified_after_edit`)**: source files changed after the last green test run.
   - **No test runs (`no_tests`)**: no matching test execution was found for the worktree.
3. **Test anti-cheat checks (`test-anticheat.mjs`)**: inspects git test diffs for deleted test cases, newly skipped/xfailed assertions (JS `skip`/`todo` and Python `pytest`/`unittest` `skip`/`xfail`), or weakened assertions, and marks independent reviewer provenance (`Cross-Model ✓`).
4. **PR Markdown export**: copy a compact receipt + test summary directly into clipboard for GitHub PR descriptions.

---

## Cross-Worktree Collision Radar & Safe Landing

Inside `#agy-wt-menu`:

- **Collision Radar**: compares active sibling worktrees using `git merge-base` fork-point diffs, identical-blob filtering (eliminating cherry-pick/stacked false positives), and non-mutating in-memory `git merge-tree --write-tree` conflict detection. Colliding branches are surfaced as `Live Edit` or `Merge Conflict` alerts before you land.
- **Atomic Landing (`landWorktreeFromReceipt`)**:
  - Verifies the target branch matches its 40-char `HEAD` SHA (optimistic lock).
  - Refuses to merge worktrees with live active conversations or dirty working trees (`worktree_dirty`).
  - Supports **Merge (`--no-ff`)** and **Squash**, respects repository git hooks, and rolls back atomically on pre-commit or merge error without disturbing unrelated workspace files.
  - **Explicit push toggle**: `pushOrigin` defaults to `false`; Studio never runs `git push` unless you explicitly check the push toggle.

---

## Turn-Settle Verify Nudge (`fleetVerifyMode`)

When a linked worktree conversation transitions from active generation to idle at the composer, `verify-land-signal.mjs` checks live topbar verification state inside the single-slot **Autonomy** capsule:
- `off` (default in `solo` preset): quiet; inspect `#agy-wt-menu` manually.
- `semi` (default in `guarded` preset): shows a compact verify/land reminder pill when the worktree has unlanded changes.
- `auto` (default in `fleet` preset): proactively opens or highlights landing readiness on clean settled turns.
