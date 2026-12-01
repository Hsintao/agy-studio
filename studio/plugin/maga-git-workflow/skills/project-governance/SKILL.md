---
name: project-governance
description: Initialize and tailor AGY Studio governance (Git workflow tier, review gates, shell locks, and fenced AGENTS.md rules) across any domain (Web/App, Infra/Ops, Exploration, Prototype, Docs) when creating a new project, onboarding an existing repo, or running `/grill-me`.
---

# AGY Studio Adaptive Project Governance (`project-governance`)

Tailor project guardrails to both the **project's operational risk** and the **user's working style** without问卷 fatigue or silent rule changes.

```bash
GOV="$HOME/.gemini/config/plugins/maga-git-workflow/bin/gov.mjs"
```

## Core Principles
1. **Never interrogate first**: Always understand *what* the user wants to build before proposing workflow guardrails.
2. **Evidence before questions**: Silently run `node "$GOV" probe --dir "<target>" --intent "<user intent>" --json` (and `replay` on brownfield repos with history) before asking anything.
3. **Safety floor vs. experience**:
   - Runtime traits set the safety floor (`liveCheckout` → `worktree-only`, `shared` → `protect-main`, else `observe`).
   - If `gitExperience === "lightweight"` on a guarded repo, keep the safety floor intact, handle branches/worktrees seamlessly (`wt.mjs`), and communicate in plain language without Git jargon.
4. **Universal 5 Archetypes**: `app` | `infra` | `exploration` | `prototype` | `docs` — orthogonal to user preferences (`lightweight` / `standard` / `advanced`, `high-autonomy` / `balanced` / `cautious`).

## Workflow

### Step 1: Probe & Optional Replay
```bash
node "$GOV" probe --dir "<targetDir>" --intent "<concise summary>" --json
```
- If `!isGreenfield` (existing project with prior work), optionally check counterfactual impact:
  ```bash
  node "$GOV" replay --dir "<targetDir>" --mode "<recMode>" --json
  ```

### Step 2: Scenario Discovery (Never Ask Self-Rating Questions)
- **If `personaExists === false`** (ask once globally, *"只问这一次，以后记住"*), weave **at most 2 scenario questions** via `ask_question` right after requirements alignment or at the end of `/grill-me`:
  - **Q1 (Code Isolation Style)**:
    - A: Edit directly in the current folder so I see changes immediately (`lightweight`)
    - B: Isolate tasks on feature branches and let me review/merge (`standard`)
    - C: Run parallel tasks in isolated worktrees (`advanced`)
  - **Q2 (Confirmation Boundary)**:
    - A: Only pause for truly irreversible/catastrophic operations (`high-autonomy`, `review: off`)
    - B: Confirm architectural changes or external side effects (`balanced`, `review: semi`)
    - C: Have me review most meaningful changes (`cautious`, `review: auto`)
- **If `personaExists === true`** (returning user): present **1 evidence-backed hypothesis card** via `ask_question`:
  - Show the recommended `archetype`, `mode`, `gates`, and 2–3 concrete signals (plus replay stats if available).
  - Choices:
    1. Adopt recommended setup (`(Recommended)`)
    2. Customize with `/grill-me` (protect specific files/params/verify command)
    3. Keep default (`observe`)

### Step 3: Dry-Run Plan & User-Approved Apply
1. Preview exact changes (writes nothing):
   ```bash
   node "$GOV" plan --dir "<targetDir>" --mode "<mode>" --archetype "<archetype>" --traits '<json>' --gates '<json>' --json
   ```
2. Show a concise summary of what will change, then invoke standalone `apply` (which pauses cleanly for user `force_ask` approval):
   ```bash
   node "$GOV" apply --dir "<targetDir>" --mode "<mode>" --archetype "<archetype>" --traits '<json>' --gates '<json>' --reason "<short rationale>" --json
   ```
3. On first-time persona setup, persist the user profile via standalone command:
   ```bash
   node "$GOV" persona --set '{"gitExperience":"...","autonomyPosture":"...","reviewGatePref":"..."}' --json
   ```
4. **Optional artifacts (ONLY when helpful & confirmed)**:
   - New repo or missing governance section: write or update **only** the `<!-- BEGIN agy-governance --> ... <!-- END agy-governance -->` fenced block in `AGENTS.md` (never overwrite hand-written rules!).
   - Team repo (`shared: true`) with `localOnlyPaths`: mention `.git/info/exclude`.
   - Protected assets (migrations, prod configs, published sections, locked hyperparams): create `.agents/locks.json` **only** if the user explicitly named sacred assets/rules.
5. Mention instant reversibility: `node "$GOV" rollback --dir "<targetDir>"`.
