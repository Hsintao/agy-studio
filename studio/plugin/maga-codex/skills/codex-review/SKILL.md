---
name: codex-review
description: Optional read-only cross-family backend code review via local OpenAI Codex CLI (`codex_review`) with relay repo allowlist and orphan-proof cleanup.
---

# MAGA Codex Review (`codex-review`)

Run an independent, read-only cross-family backend code review via the `maga-codex` MCP tools (`codex_status`, `codex_review`, `codex_cancel`).

## When to Use (Strictly Opt-In)
- Only invoke `codex_review` when the user explicitly asks for a Codex / OpenAI review, or when Codex is selected as the Review Gate reviewer.
- Use for backend logic, concurrency/state-machine audits, security/boundary checks, or conserving Claude Opus quota on cross-family verification.
- **NEVER** substitute `codex_review` for routine `maga-fleet` delegation (`scout`, `runner`, `worker`, `verifier`).

## Author != Reviewer & Verification Rule
- Treat Codex findings as an external peer review, never as ground truth.
- Always read the cited `file:line` source and run relevant local tests to verify each finding before adopting or fixing it.
- Codex runs under `--sandbox read-only` (`--ephemeral` by default) and cannot edit workspace files.
- **Residual read risk**: `--sandbox read-only` blocks writes only (it can still read files outside `cwd` at the OS level), so the relay repo allowlist and cwd-contained `files` scoping remain essential.

## Workflow
1. **Preflight (`codex_status`)**:
   - Call `codex_status` with `{ cwd }` to check `codex` CLI availability, auth configuration (`configured`), active provider transport (`isThirdPartyRelay`), and `repo_access`.
   - If `isThirdPartyRelay` is `true` and `repo_access.allowed` is `false` (`relay_repo_not_allowlisted`), stop and surface the exact denied repo path and active relay to the user: add that repo path to `codexRelayAllowedRepos` in AGY Studio Settings (or `AGY_CODEX_ALLOWED_REPOS`), or switch `~/.codex/config.toml` to an official OpenAI direct endpoint.
   - **Never** expect unlisted repos or `~/Research/**` to be auto-allowed on third-party relays.
2. **Dispatch (`codex_review`)**:
   - Provide `cwd` (exact worktree/repo root), focused `prompt` (diff scope, invariants, suspected risks — never secrets), optional `files` list, optional `mode`, and optional `model` / `reasoning_effort` (`low` | `medium` | `high` | `xhigh`) / `timeout_sec`.
   - **Modes**:
     - `mode: "code_review"` (default): adversarial code audit returning `verdict` (`APPROVE` | `REVISE` | `HOLD`), `summary`, `findings` (`P0`–`P2` with `line_range`, `failure_scenario`, `minimal_fix`), observed+reported `commands_run`, `git_stat`, `usage`, and `estimated_cost_usd`.
     - `mode: "analysis"`: architecture, design, or experiment evaluation returning `verdict` (`ALIGN` | `CHALLENGE` | `REVISE`), `summary`, `verified_evidence` (`[{ claim, source, finding }]`), `recommendations`, `open_risks`, observed+reported `commands_run`, `git_stat`, `usage`, and `estimated_cost_usd`.
   - **Optional Read-Only Session Continuity**:
     - New calls pass `--ephemeral` by default (`ephemeral: true`). When planning a multi-turn audit or analysis, pass `ephemeral: false` on Turn 1 to receive a server-bound `session_id`.
     - On Turn 2+, pass that `session_id` with the matching `cwd`, `mode`, and provider to continue strictly under `--sandbox read-only`. Resuming fails closed on unknown IDs, cross-mode (`exec` / `code_review` / `analysis`), cross-cwd, or cross-provider mismatches.
   - Returned `commands_run` is authoritative from redacted CLI-observed executions (separating any unobserved model self-reports into `commands_reported_unobserved`, and falling back to redacted self-reports only when no CLI commands were observed).
3. **Abort (`codex_cancel`)**:
   - Call `codex_cancel` (`{ job_id }` or `{ job_id: "all" }`) if a review becomes obsolete or hangs; process groups are terminated cleanly.
