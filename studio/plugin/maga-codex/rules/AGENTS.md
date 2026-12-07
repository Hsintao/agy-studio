<!-- BEGIN maga-codex-rule -->
## MAGA Codex (`maga-codex`)

- **Strictly Opt-In**: Use `codex_review` or `codex_exec`/`codex_resume` ONLY on explicit user request or Review Gate selection. NEVER hijack routine `maga-fleet` tasks (`scout`/`runner`/`worker`/`verifier`).
- **Isolation & Verification**: Load `codex-review`/`codex-exec` skill first; enforce `codexRelayAllowedRepos`, `codexExecEnabled`, and linked-worktree isolation; verify all diffs/tests locally.
<!-- END maga-codex-rule -->
