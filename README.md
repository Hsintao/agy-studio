<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="60" height="60" />

# AGY Studio

**Spawning parallel agents is easy. Trusting what they merge is not.**  
Git worktree isolation, exit-code merge verification, multi-model races, and phone approvals for **Google Antigravity Desktop** — macOS & Windows, zero changes to official binaries.

[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![Platform](https://img.shields.io/badge/macOS%20%7C%20Windows-10%2F11-1f2328?style=flat-square)](#safe-by-construction)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

**English** · [简体中文](./README.zh-CN.md) · [Documentation](https://liwithdream.github.io/agy-studio/) · [Install Guide](./INSTALL.md)

**Install in one prompt:** paste `"Read https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md and follow it to install AGY Studio for me."` into Antigravity · [terminal & Windows ↓](#install)

<br />

<img src="./docs/images/demo-verify-land-v2.webp" alt="AGY Studio topbar Verify and Land catching a masked npm test || true failure and cross-worktree conflict, disabling Land until rebased and verified with real rc=0" width="100%" />

</div>

---

## The Second Half of Parallel Agents

Worktrees solve file conflicts. **AGY Studio solves trust.**

Antigravity Desktop is already fast at writing code. What breaks down at multi-repo scale is everything around the merge: shared checkouts collide, `npm test || true` gets reported as passing, long threads forget original constraints after two compactions, and blocking shell approvals freeze while you step away.

> **`Fork`** into isolated branches → **`Race`** models on your dirty edits → **`Verify`** real exit codes & collisions → **`Land`** cleanly to `main`

### Your agent says the tests passed. We check the exit code.

Before anything merges back to `main`, the topbar worktree menu parses the real shell execution log instead of trusting the model's summary:

- **Unmasks false greens**: catches `npm test || true`, `cmd; echo ok`, and piped commands where a failing test stage was swallowed, and marks tests stale the moment files change afterward.
- **Test-integrity check**: flags deleted test cases, newly skipped assertions (JS/TS and Python), or weakened checks before you approve.
- **Cross-worktree collision radar**: runs a non-mutating in-memory `git merge-tree` against sibling worktrees to catch overlapping files and merge conflicts before unlocking **Land → `main`** — with opt-in `push` (off by default) and one-click Markdown PR summaries.

[Verify, collision radar & safe landing →](https://liwithdream.github.io/agy-studio/workflows/verify-and-land)

---

### 1. Run parallel agents in one repo without stepping on each other

Every conversation binds to its own Git worktree while your primary `main` checkout stays clean. Per-repo rules automatically match the repo's workflow (`observe`, `protect-main`, or `worktree-only`), can be dry-run against your local history before you tighten them, and keep 10 instant rollback snapshots.

<img src="./docs/images/demo-git-worktree-v2.webp" alt="Per-chat Git worktrees, dirty diff inspection, and per-repo workflow guardrails inside AGY Studio" width="100%" />

[Worktrees & project guardrails →](https://liwithdream.github.io/agy-studio/projects/worktrees-and-governance)

---

### 2. Stuck on a hard bug? Race 2–3 models on your actual dirty edits.

Skip copy-pasting prompts into throwaway branches. Fork your current uncommitted edits into isolated worktrees, let 2–3 models tackle the exact same problem in parallel, and **cross-test each model's solution against the other models' test suites** before merging only the winner.

For everyday multi-file work, Studio also coordinates read-only research subagents, parallel disjoint-file workers, and independent diff verifiers — and nudges an escalation path when a single thread stalls on the same error.

<img src="./docs/images/demo-fork-race-v2.webp" alt="Fork and Race Arena comparing two models side-by-side in isolated Git worktrees with real test receipts" width="100%" />

[Parallel subagents & Fork/Race →](https://liwithdream.github.io/agy-studio/workflows/fleet-and-race)

---

### 3. Step away without coming back to a frozen prompt.

Long sessions keep moving even when you leave your desk: dropped streams resume cleanly, context compacts while your prompt cache is still warm, and multi-compaction threads pin your original goals and file locks into a live handoff card so constraints don't drift.

When an agent hits a blocking shell prompt or locked file, approve it from your phone over a **local-loopback PWA or native Android client** — with raw chain-of-thought stripped and branch merges strictly locked to desktop.

<img src="./docs/images/demo-remote-phone-v2.png" alt="AGY Studio Remote PWA side-by-side mobile approval inbox and live thread confirmation with local loopback security boundaries" width="100%" />

[Long-thread continuity & handoffs →](https://liwithdream.github.io/agy-studio/workflows/lineage-and-learn) · [Mobile remote access →](https://liwithdream.github.io/agy-studio/remote/remote-control)

---

## How It Fits Together

| Parallel Worktree Lifecycle | Antigravity Desktop | Typical Worktree Mode | Antigravity + AGY Studio |
| :--- | :---: | :---: | :---: |
| Isolated Git worktree per chat | —¹ | ✓ | ✓ |
| Real exit-code verification (unmasks `\|\| true`) | — | — | ✓ |
| Test-integrity check (deleted / skipped tests) | — | — | ✓ |
| Cross-worktree merge-conflict radar before landing | — | — | ✓ |
| Fork dirty local edits to race 2–3 models + cross-tests | — | — | ✓ |

<sub>¹ As of Google Antigravity Desktop 2.38.0.</sub>

<details>
<summary><strong>See Multi-Repo Hub, Before vs. After &amp; Everyday Cockpit Polish</strong></summary>

<br />

AGY Studio also brings every active repository into one calm hub and trims daily friction inside the chat pane:

- **Multi-Repo Workspace Hub**: track active Git worktrees, running subagents, background commands, and pending locks across repositories at a glance.
- **Pinned step checklist & quiet tool rows**: keep active step plans anchored above the composer while leaving running tool drawers collapsed into compact single-line rows (always honoring manual opens and approvals).
- **Streamlined two-row dock & inline edits**: unified Orchestrator toggle, per-family thinking-effort defaults, live `tok/s`, cache hit rate, 5h/weekly pace markers, and non-destructive in-place prompt editing.

<img src="./docs/images/projects-hub-v2.png" alt="AGY Studio multi-repo workspace hub showing active worktrees, subagents, background commands, and locks" width="100%" />

<br />

<img src="./docs/images/compare-vanilla-vs-studio-v2.webp" alt="Side-by-side comparison of vanilla Antigravity Desktop and AGY Studio" width="100%" />

<br />

<img src="./docs/images/demo-model-menu-v2.webp" alt="Unified Orchestrator switch, model picker, and per-family thinking effort bar" width="100%" />

[Full desktop cockpit reference →](https://liwithdream.github.io/agy-studio/cockpit/overview-and-dock)

</details>

---

## Install

Requires **macOS** (Apple Silicon / Intel) or **Windows 10/11** (x64 / ARM64), **Node.js `>= 22`**, and **Google Antigravity Desktop 2.0** (contract baseline `2.36.x`; live-verified on macOS `2.38.0`).

### Paste This into Antigravity or Claude Code

```text
Read https://raw.githubusercontent.com/LiWithDream/agy-studio/main/INSTALL.md and follow it to install or update AGY Studio for me.
```

**Or run the installer from your terminal:**

```bash
# macOS
curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
```

```powershell
# Windows 10/11 PowerShell
irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
```

Pause anytime with `npm run studio:off` / `npm run studio:on`, update from Settings, or uninstall cleanly with `bash ./uninstall.sh` (macOS) / `.\uninstall.ps1` (Windows). Offline archives and CLI flags live in [INSTALL.md](./INSTALL.md).

---

## Safe by Construction

| Boundary | Guarantee |
| :--- | :--- |
| **Official app & configs untouched** | Attaches at runtime over local CDP without altering `Antigravity.app`, `Antigravity.exe`, `app.asar`, `~/.gemini/AGENTS.md`, `config.json`, or `antigravity_state.pbtxt`. |
| **Local-only & CoT-private** | Verification, collision checks, and rule distillation run locally with zero telemetry and never stream raw chain-of-thought to Remote. *(Optional starter suggestions use your own Gemini API key.)* |
| **Safe-mode on host updates** | If an Antigravity release changes internal DOM, React Fiber, or SQLite contracts across two probes, Studio drops into read-only safe mode so the official client keeps working. |
| **Explicit writes & access scope** | Branch merges and model races stay desktop-only (`git push` defaults off). Remote binds `127.0.0.1:18791` and is off by default; place Cloudflare Access, Tailscale, or your own auth in front of any reverse proxy. macOS & Windows 10/11 only (no Linux). |

---

## FAQ

- **Will this break official Antigravity auto-updates?**  
  No. AGY Studio never patches application files on disk. You can disable it in one command (`npm run studio:off`) or remove it completely without reinstalling Antigravity.
- **Can my phone accidentally merge broken code to `main`?**  
  No. Mobile Remote lets you read diffs, inspect receipts, and approve/deny blocked steps, while branch merges and `git push` are strictly enforced as desktop-only actions.
- **Does it force strict worktree rules on every quick scratch repo?**  
  No. Guardrails adapt per project (`observe`, `protect-main`, or `worktree-only`), can be replayed offline against your past transcripts before turning them on, and support one-click rollback across 10 snapshots.

---

## Docs & Acknowledgments

- Full 12-page handbook (plugins, cluster policies, CLI/prefs schema, troubleshooting): **[Documentation](https://liwithdream.github.io/agy-studio/)**
- Contributing & local test suite: [CONTRIBUTING.md](./CONTRIBUTING.md)

Built with ideas and MIT-licensed components from [hongqi7/Anti-Claude](https://github.com/hongqi7/Anti-Claude), [Lumidarin/agy-capsule](https://github.com/Lumidarin/agy-capsule), [antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider), and [oil-oil/agy-fast-io](https://github.com/oil-oil/agy-fast-io).  
<sub>Independent open-source project (not affiliated with Google) · Formerly MAGA · MIT License</sub>
