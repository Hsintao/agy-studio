<div align="center">

<img src="./docs/images/icons/hero-emblem.png" alt="AGY Studio" width="60" height="60" />

# AGY Studio

**A local companion layer for Google Antigravity Desktop**  
Monitor context and dual-pool quotas, coordinate parallel subagents and worktrees with verified test receipts, relay long threads without losing goals, and approve from your phone.

[![Latest Release](https://img.shields.io/github/v/release/LiWithDream/agy-studio?style=flat-square&color=4285F4)](https://github.com/LiWithDream/agy-studio/releases)
[![Platform](https://img.shields.io/badge/macOS%20%7C%20Windows-10%2F11-1f2328?style=flat-square)](#boundaries-and-known-limitations)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

**English** · [简体中文](./README.zh-CN.md) · [Documentation](https://liwithdream.github.io/agy-studio/) · [Install Guide](./INSTALL.md)

<img src="./docs/images/quota-pools-v2.png" alt="AGY Studio context bar and dual-pool quota pace" width="100%" />

</div>

---

When running coding agents across multiple repositories or long threads, cache hit rates, dual-pool reset pacing, and real command exit codes sit behind collapsed views. AGY Studio attaches via a local background daemon over CDP to surface those signals on desktop and mobile.

## What It Covers

**Desktop workspace:**

- **Context, step dock & tool collapse**: Live Prompt Cache ratio, 5h/weekly Gemini and Claude/GPT quota pace, a pinned composer step-plan bar, and auto-collapsed running tool drawers — [Overview & dock](https://liwithdream.github.io/agy-studio/cockpit/overview-and-dock)
- **Focused bottom bar & editing**: Unified Orchestrator toggle, per-family effort defaults, live `tok/s`, 5-state sidebar status, Chinese UI, and non-destructive prompt edits — [Overview & dock](https://liwithdream.github.io/agy-studio/cockpit/overview-and-dock)
- **Worktrees & per-repo rules**: Per-chat Git worktrees, project-aware rule recommendations, offline history replay before tightening rules, and 10 rollback snapshots — [Worktrees & rules](https://liwithdream.github.io/agy-studio/projects/worktrees-and-governance)

**Multi-repo workflows, long threads & mobile:**

- **Verify & Land in the topbar**: Parses executed command exit codes (catching masked `|| true` failures), checks test edits, flags multi-worktree collisions, and merges to `main` after conflict pre-checks — [Verify & Land](https://liwithdream.github.io/agy-studio/workflows/verify-and-land)
- **Parallel subagents & model races**: Ships `maga-fleet` (`scout` / `worker` / `verifier`), two-step failure escalation to `/boost`, and Fork & Race (`K×K` cross-tests + Test-Union) — [Fleet & Race](https://liwithdream.github.io/agy-studio/workflows/fleet-and-race)
- **Unattended autonomy, handoffs & distillation**: Dropped-run resume, warm-cache compaction, Plan-Mode / Opus / Carbon review gates, `G >= 2` interactive Lineage Charters, and local rule distillation (`Distill`) — [Lineage & Learn](https://liwithdream.github.io/agy-studio/workflows/lineage-and-learn)
- **Phone & browser access**: Loopback-bound PWA and Android client with background WebSocket notifications, 6 themes, remote project creation, and sandboxed file transfer — [Remote access](https://liwithdream.github.io/agy-studio/remote/remote-control)

---

## Install

Requires macOS (Apple Silicon / Intel) or Windows 10/11 (x64 / ARM64), Node.js `>= 22`, and Google Antigravity Desktop 2.0 (verified on `2.36.x`).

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

Update from Settings, toggle pause with `npm run studio:off` / `studio:on`, or remove cleanly via `bash ./uninstall.sh` (macOS) / `.\uninstall.ps1` (Windows). Prebuilt offline archives and CLI flags live in [INSTALL.md](./INSTALL.md).

---

## Boundaries and Known Limitations

- **Host binaries and configs stay untouched**: Attaches over local CDP without altering `.app`/`.exe`/`app.asar`, `~/.gemini/AGENTS.md`, `config.json`, or `antigravity_state.pbtxt`. Policies and snapshots live under `~/.gemini/antigravity/anti-claude/` alongside 6 managed plugins under `~/.gemini/config/plugins/`.
- **Local-only computation**: Quotas, receipts, policy replay, and rule distillation read local files without telemetry upload or raw chain-of-thought extraction; local Git repos are modified only when you confirm a merge. (Optional starter suggestions send compact summaries using your own Gemini API key.)
- **No Linux support**: Maintained for macOS and Windows 10/11 only.
- **Coupled to desktop internals**: Verified on Antigravity `2.36.x`. If a host update breaks expected DOM, React Fiber, or SQLite structures across two probes, Studio drops into read-only safe mode so the official client keeps working.
- **Desktop-only merges & reverse proxy auth**: Branch merges and model races stay desktop-only. If you expose the remote gateway through a reverse proxy, put Cloudflare Access, Tailscale, or your own auth in front of it.

---

## Docs & Acknowledgments

- Full 12-page handbook (6 managed plugins, cluster `remoteKill: dedicated` mode, CLI/prefs schema, troubleshooting): **[Documentation](https://liwithdream.github.io/agy-studio/)**
- Contributing & test suite: [CONTRIBUTING.md](./CONTRIBUTING.md)

Built with ideas and MIT-licensed components from [hongqi7/Anti-Claude](https://github.com/hongqi7/Anti-Claude), [Lumidarin/agy-capsule](https://github.com/Lumidarin/agy-capsule), [antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider), and [oil-oil/agy-fast-io](https://github.com/oil-oil/agy-fast-io).  
<sub>Independent open-source project (not affiliated with Google) · Formerly MAGA · MIT License</sub>
