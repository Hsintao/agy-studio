# Worktrees, Project Governance, Locks & Cluster Mode

Different repositories need different safety levels. A background daemon repo should block direct `main` commits, whereas a personal prototype or docs directory should stay completely quiet.

## Per-Chat Git Worktrees

The top project/branch bar (`#agy-conv-project-bar`) binds each conversation to a physical Git worktree so parallel agents never overwrite each other's working tree:

- Open `#agy-wt-menu` at the top of any chat to create, switch, reset to `Auto`, or verify and land linked worktrees (`maga-git-workflow/bin/wt.mjs` or `npm run wt:new -- <type>/<slug>`).
- Uninitialized folders show a quiet inline Cockpit governance card offering one-click `git init -b main` or `/grill-me` rule customization.

---

## Pure-FS Adaptive Governance (`observe | protect-main | worktree-only`)

`maga-git-workflow` detects repository state directly via pure-FS checks (`inspectGitMarkerNoSpawn` with `$HOME/.git` ceiling) and classifies 5 archetypes (`app`, `infra`, `exploration`, `prototype`, `docs`) plus operational traits (`liveCheckout`, `shared`, `remoteBlast`):

- **Zero repo pollution**: Policies and the 10-entry rollback history live strictly in `~/.gemini/antigravity/anti-claude/`—never committed into your project unless you add files yourself.
- **Offline Replay Check**: Before tightening rules, click **Replay Check** in the Project Cockpit (or run `gov.mjs replay`) to dry-run the proposed policy against your recent local command history and see exact flag/relax deltas.
- **10-Snapshot Rollback**: Every policy change creates a validated snapshot (`rollbackProjectGovernance` or `gov.mjs rollback`).

---

## Deterministic File Locks (`.agents/locks.json`)

For sensitive configs, migrations, or experiment hyperparameters, create `.agents/locks.json` in your repository. `maga-anchors` inspects every file edit and `run_command` locally (zero LLM) and triggers `force_ask` confirmation whenever a locked path or parameter override (`LR=...`) is touched, including over heredoc/SSH scripts.

---

## Dedicated Cluster Mode (`remoteKill: dedicated`)

On single-tenant GPU/NPU training servers, standard `t0-guards.mjs` rules prompt before broad process kills. Inside **AGY Studio Settings** or `gov.mjs`, switch per-project `gates.remoteKill` to `dedicated`:

- **Allowed without prompts**: scoped training/serving runtime cleanups (`pkill -f swift/cli/sft.py`, `fuser -k /dev/davinci*`, `kill "$PID"`, `torchrun` patterns, read-only `kill -0`).
- **Always guarded**: catastrophic `rm -rf`, cluster-wide `scancel` / `kubectl delete`, system daemons, and broadcast `kill -9 -1`.

---

## Projects Hub

The full-page **Projects** wall shows live active/pending/running badges, worktree counts, inline `AGENTS.md` editing, 30-day token heat bars, one-click `@` diff insertion inside Project Detail, and **Distill** for cross-session rule harvesting.

![Projects Hub overview](/images/projects-hub-v2.png)
