<!-- BEGIN maga-opus-gate-rule -->
## MAGA Review Gate

- **On-Demand / Explicit Request**: When the user asks for an Opus or Carbon review/discussion, load `opus-gate` and run directly without quota gating (prefer named model, or `claude-opus-5-5-high` for Opus). Skip on trivial Q&A or when already running on the target reviewer.
- **Auto Hook / Guard**: Only invoke `swarm` on explicit user request, active `/swarm`, an `[MAGA Review Gate]` auto-mode hook trigger, or via `opus-gate` `--preflight` returning `"run_swarm"`. Semi-auto mode surfaces an optional dock pill without pausing commands.
- **Plan Review Gate**: If `exit_plan_mode` is denied by `[MAGA Review Gate · plan]`, load `opus-gate`, run the read-only review on the saved plan file, revise the plan, and re-call `exit_plan_mode`.
<!-- END maga-opus-gate-rule -->
