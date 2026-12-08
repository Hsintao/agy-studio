<!-- BEGIN maga-opus-gate-rule -->
## MAGA Review Gate

- **2-Reviewer Model**: Default **`Claude Opus 5.5 (High)` (`review-opus`)** via `swarm` for architecture, plan, and global checkpoints; optional **`Codex` (`codex_review`)** when selected (`opusGateModel: 'codex'`) or explicitly requested for backend audits.
- **No Auto-Substitution**: If Claude Opus hits its quota floor, pause automatic triggers and surface the manual dock pill — **never auto-substitute Opus with Carbon or Codex**.
- **On-Demand / Explicit Request**: When the user asks for an Opus or Codex review, load `opus-gate` and run directly without quota gating (`claude-opus-5-5-high` for Opus, `codex_review` for Codex; skip on trivial Q&A or when already on Opus).
- **Auto Hook / Guard**: Only invoke `swarm` (`review-opus`) on explicit user request, active `/swarm`, an `[MAGA Review Gate]` auto-mode hook trigger, or `--preflight` returning `"run_swarm"`. Semi-auto mode surfaces a non-blocking dock pill.
- **Plan Review Gate**: If `exit_plan_mode` is denied by `[MAGA Review Gate · plan]`, load `opus-gate`, run the read-only review on the saved plan file, revise the plan, and re-call `exit_plan_mode`.
<!-- END maga-opus-gate-rule -->
