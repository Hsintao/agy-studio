# Long-Session Relay (`Lineage Charter v2`) & Rule Distillation

Long threads degrade after multiple compactions, while repeated command failures across short sessions signal missing project rules. Studio pairs compact multi-hop handoffs with zero-LLM local friction harvesting.

---

## Interactive Live Lineage Charter v2 (`G >= 2`)

Once a conversation reaches compaction generation `G >= 2` (or already carries a handoff lineage), Studio replaces raw 36–40 KB transcript dumps with a persistent `lineage-charter/<rootCid>.json` capped at **`<= 5–6K` tokens**:

- **Structured Semantic Distillation (`charter-distill.mjs`)**: filters status-poll loops and patrol timestamps, extracting the Hop-0 root goal, confirmed decisions, execution milestones, active guardrails, falsified dead-ends, and chain-wide `brain/` artifacts via `gemini-3.8-flash` (with clean deterministic fallback). Strictly strips all raw chain-of-thought (`thinking`/`rawThinking`).
- **Composer-Top Interactive Charter Bar (`#agy-handoff-lineage-bar`)**: expand the bar above the composer in either the old or continuation window to edit the Hop-0 goal inline, cycle milestone states (`○ -> ▶ -> ✓`), or permanently dismiss obsolete guardrails/tombstones (`dismissedIds`).
- **Zero-Waste `PreInvocation` Sync**: `maga-anchors` injects compact charter updates once per user revision (`revision`) without touching the prompt cache on unedited turns.
- **Continuity & Safety**:
  - Inherits parent **Model + Effort** and linked sub-worktree automatically.
  - Enforces **`DISCUSS_PENDING`** gating on tool writes/commands until you confirm the first step in a continuation window.
  - Auto-archives the parent window by default, preserves bidirectional jump bars, warns on active parent schedules, and offers 1-click SHA-256 CAS **`Doc-Drift`** patching to sync drifted doc values.

---

## Cross-Session Rule Distillation (`Learn Evidence Pack`)

Stop writing `AGENTS.md` or skills by guesswork. Studio harvests real cross-session friction strictly locally—**zero LLM calls and zero raw CoT reads**:

- **What it captures (`learn-harvest.mjs`)**: zero-edit same-family command **Pivot Pairs** (filtering normal TDD red-green edits and benign `grep`/`diff` exit `1`), `3×` consecutive failure loop recoveries, and explicit mid-session user corrections, protected by dual self-echo suppression.
- **How to run it**: click **Distill** inside any **Project Detail** page (superseding static `Refine AGENTS.md` buttons) or run:
  ```bash
  node studio/cli.mjs learn
  ```
- **What it produces (`learn-prompt.mjs`)**: a sanitized `<= 8,000`-character evidence bundle wrapped in `<untrusted_historical_evidence>` fences plus a 4-tier escalation prompt recommending whether each pattern belongs in a **Skill**, **Hook**, **Rule** (annotated `local-only` vs. `git-tracked` via `git check-ignore`), or **Script**.
