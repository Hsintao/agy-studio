# Worktrees, Project Guardrails & Locks

## Per-Chat Git Worktrees

Use the worktree menu in the conversation top bar to create, switch, verify, or land a linked worktree. Each conversation can bind to a separate checkout. You can also manage worktrees with the global `maga-git-workflow/bin/wt.mjs` helper or the AGY Studio repo’s `npm run wt:new -- <type>/<slug>` command.

## Git Workflow Policy

Choose a repository override in **Settings → Git Workflow**. Clear the override to return to the default policy.

| Mode | Behavior |
| --- | --- |
| `observe` | Allows routine edits in the current checkout. Irreversible-operation and secret guards still apply. |
| `protect-main` | Routes changes off protected branches. |
| `worktree-only` | Routes changes into linked worktrees and keeps the primary checkout stable. |

Project gates control whether review follows the global setting, how shell locks are enforced, and whether remote process cleanup uses shared-host or dedicated-host rules. Policies live in the Studio user directory under `~/.gemini/antigravity/anti-claude/`.

## File and Parameter Locks

Add `.agents/locks.json` at the repository root to protect selected files or command parameters. `maga-anchors` checks file edits and shell commands locally and asks for confirmation when they match a lock.

## Projects Hub

The **Projects** view shows active conversations, background tasks, and linked worktrees. Open Project Detail to inspect diffs, edit project guidance, or use **Distill** to gather lessons from recent sessions.

![Projects Hub overview](/images/projects-hub-v2.png)
