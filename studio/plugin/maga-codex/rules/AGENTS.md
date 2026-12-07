<!-- BEGIN maga-codex-rule -->
## MAGA Codex Review (`maga-codex`)

- **Strictly Opt-In**: Call `codex_review` ONLY when explicitly requested by the user or selected in Review Gate. NEVER hijack routine `maga-fleet` tasks (`scout`/`runner`/`worker`/`verifier`) or default reviews.
- **Policy & Evidence**: Load `codex-review` skill first; respect relay repo allowlist (`codexRelayAllowedRepos`) and always verify findings against actual source/tests.
<!-- END maga-codex-rule -->
