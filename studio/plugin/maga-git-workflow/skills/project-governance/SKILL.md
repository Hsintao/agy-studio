---
name: project-governance
description: Configure AGY Studio Git workflow and project gates when starting a project or onboarding an existing repository.
---

# AGY Studio Project Governance

Choose a workflow mode for the repository and adjust individual gates to match the work. Use **Settings → Git Workflow** to set or clear a project override. Studio integrations can read policy with `getGitWorkflowPolicy`, update it with `setGitWorkflowPolicy`, or initialize a new repository with `initProjectGit`.

| Mode | Git workflow |
| --- | --- |
| `observe` | Allow routine edits in the current checkout. Irreversible-operation guards and secret scanning still apply. |
| `protect-main` | Route changes off protected branches. |
| `worktree-only` | Route changes into linked worktrees and keep the primary checkout stable. Use this mode when it runs a live daemon. |

| Gate | Values |
| --- | --- |
| `review` | `inherit` follows the global Opus Gate setting. `off`, `semi`, and `auto` select the project review mode. |
| `shellLocks` | `hook` enforces shell locks in the hook. `launcher` delegates shell locks to the project launcher. |
| `remoteKill` | `guarded` applies the shared-host cleanup guard. `dedicated` permits broader cleanup on a dedicated host. |

New project entries default to `review: off` and `shellLocks: launcher` in `observe` mode, or `review: inherit` and `shellLocks: hook` in the other modes. The remote cleanup default is `guarded`.

To update a single gate, pass `dirPath` and a `gatesPatch` object such as `{ "review": "semi" }` to `setGitWorkflowPolicy`. To clear the project override, pass `mode: 'default'`. Use `localOnlyPaths` to list project-relative scratch files or directories that can be edited locally.
