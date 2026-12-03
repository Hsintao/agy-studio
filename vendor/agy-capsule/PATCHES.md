# Local Patches on `vendor/agy-capsule`

Base upstream commit recorded in `VERSION.json`: `0aa1ba4` (never alter `VERSION.json` for local patches).

## 1. Windows / High-Refresh-Rate (144Hz–300Hz) Idle rAF Suppression
- **Files**: `effort_bar.mjs`, `effort_upstream.mjs`
- **Issue**: When the effort slider or 3D orchestrator toggle is open and idle, `tick` / `stepClaudeCanvas` previously re-requested `requestAnimationFrame` on every monitor VSync (up to 300Hz on Windows) only to discard frames until `minInterval` elapsed.
- **Change**: Once spring transitions settle (`!isTransitioning`), schedule the next paint after `minInterval` via `setTimeout` → `requestAnimationFrame` (`scheduleIdleTick` / `scheduleClaudeIdleTick`), and clear pending timers on hide/close/destroy.
- **CSS**: Removed layout-property `will-change: width, background` and `will-change: left` in `effort_upstream.mjs` (lines ~2209, ~2307).
