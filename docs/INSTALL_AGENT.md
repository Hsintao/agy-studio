# External Terminal Agent Installation Guide (`INSTALL_AGENT.md`)

Use this guide when a user asks an **external terminal coding agent** (such as **Claude Code**, **Codex**, or **`agy` CLI** running in a system shell) to install, upgrade, or diagnose **AGY Studio (`agy-studio`, formerly MAGA)** on **macOS** or **Windows 10/11**.

## Rule #0 — Running Inside Antigravity Desktop Built-In Agent

If you are executing **inside Antigravity Desktop's built-in chat agent**, **STOP and do NOT attempt to execute `install.sh` or `install.ps1`**.
- Antigravity's built-in agent boundary intentionally forbids managing the host desktop client's CDP debugging flags or process lifecycle.
- Instead, print the matching system Terminal / PowerShell one-liner below for the user to run directly outside Antigravity, mention `--plan` / `-Plan` if they want a dry-run manifest first, and stop:
  - **macOS Terminal**: `curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash`
  - **Windows PowerShell**: `irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex`

## Safety & Prerequisites (External Terminal Agents)

1. **Check OS**: Supports **macOS** (`uname -s == Darwin`) and **Windows 10/11** (`$env:OS == Windows_NT`). Do **not** run `bash ./install.sh` on Windows, and do not attempt on Linux (tracked on GitHub Issues).
2. **Check Node.js**: Requires Node.js `>= 22` (`node -v`).
   - macOS: if missing or `< 22`, ask the user to install via `brew install node` (or switch via `nvm` / `fnm`).
   - Windows: if missing or `< 22`, ask the user to install via `winget install OpenJS.NodeJS.LTS`.
3. **Never Force-Kill Active Antigravity Sessions**:
   - Do **not** `kill -9` or `taskkill /F` `Antigravity` mid-session.
   - Finish installation, run `node studio/cli.mjs doctor`, and if `cdpStatus` is `"pending_restart"`, ask the user to manually quit and reopen Antigravity once.
4. **Preserve Host & User State**:
   - AGY Studio **never modifies** `/Applications/Antigravity.app` (macOS), `Antigravity.exe` / `app.asar` (Windows), `~/.gemini/config/config.json` (read-only), `~/.gemini/antigravity/antigravity_state.pbtxt` (read-only), or `~/.gemini/AGENTS.md` on fresh installs.
   - Do **not** delete existing Antigravity chats, plugins, or `~/.gemini/antigravity/anti-claude/studio-prefs.json`.
   - To inspect every touched and untouched path before modifying anything, run `install.sh --plan` (macOS), `install.ps1 -Plan` (Windows), or `node studio/cli.mjs plan`.

## Preferred Install Flow (macOS — Idempotent & Channel-Safe)

1. Choose an install folder (for example `~/.local/share/agy-studio` or `~/Developer/agy-studio`). **Do not run `git pull --ff-only` directly** — stable installs check out detached Release tags (`vX.Y.Z`). Delegate channel sync to `install.sh` (`--channel stable` is the default; pass `--channel edge` only if the user explicitly asks for `main`):
   ```bash
   if [ -d ~/Developer/agy-studio/.git ]; then
     cd ~/Developer/agy-studio && bash ./install.sh --channel stable
   elif [ -d ~/.local/share/agy-studio/.git ]; then
     cd ~/.local/share/agy-studio && bash ./install.sh --channel stable
   else
     curl -fsSL https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.sh | bash
   fi
   ```
   - Optional flags: `--plan` (preview surface without modifying files), `--with-rules` (opt in to optional `maga-fast-io` rules plugin), `--no-auto-relaunch` (persistently disable daemon cold-boot relaunch).
   - *(Prebuilt Release tarball fallback: if `npm ci` / `npm install` fails due to proxy or firewall restrictions downloading `esbuild`, download `agy-studio-v*-macos.tar.gz` from GitHub Releases and extract it — `install.sh` detects `user/custom.js` + `studio/prebuilt/studio-entry.js` and skips `npm` automatically.)*
2. What `install.sh` performs automatically: resolves the latest GitHub Release tag (on `stable`), installs dependencies cleanly (`npm ci` when `package-lock.json` is present, or skips `npm` in prebuilt tarballs), registers the local LaunchAgent daemon (`com.antigravity.anti-claude.daemon`), deploys the UI runtime into `~/.gemini/antigravity/anti-claude/user/`, and syncs the 4 default managed plugins under `~/.gemini/config/plugins/` (leaving `~/.gemini/config/config.json` and `~/.gemini/AGENTS.md` untouched on fresh installs; any legacy `agy-fast-io-pruned` block in `~/.gemini/AGENTS.md` is atomically migrated to plugin `maga-fast-io`).
3. Verify health from the installed directory before reporting back:
   ```bash
   node studio/cli.mjs doctor
   ```

## Preferred Install Flow (Windows PowerShell — Idempotent & Channel-Safe)

1. Choose a permanent folder (for example `%LOCALAPPDATA%\agy-studio`). **Do not run `git pull --ff-only` directly** — stable installs check out detached Release tags (`vX.Y.Z`). Delegate channel sync to `install.ps1` (`-Channel stable` is the default; pass `-Channel edge` only if the user explicitly asks for `main`):
   ```powershell
   $dest = "$env:LOCALAPPDATA\agy-studio"
   if (Test-Path (Join-Path $dest '.git')) {
     Set-Location $dest
     powershell -ExecutionPolicy Bypass -File .\install.ps1 -Channel stable
   } else {
     irm https://raw.githubusercontent.com/LiWithDream/agy-studio/main/install.ps1 | iex
   }
   ```
   - Optional flags: `-Plan` (preview surface without modifying files), `-WithRules` (opt in to optional `maga-fast-io` rules plugin), `-NoAutoRelaunch` (persistently disable daemon cold-boot relaunch; attach via Start Menu shortcut), `-NoShortcut` (skip creating the Start Menu shortcut).
   - *(Prebuilt Release zip fallback: if `npm ci` / `npm install` fails due to proxy or firewall restrictions downloading `esbuild`, download `agy-studio-v*-windows.zip` from GitHub Releases and extract it — `install.ps1` detects `user\custom.js` + `studio\prebuilt\studio-entry.js` and skips `npm` automatically.)*
2. What `install.ps1` performs automatically (using `-ExecutionPolicy Bypass` on PowerShell 5.1): resolves the latest GitHub Release tag (on `stable`), installs dependencies cleanly (`npm ci` when `package-lock.json` is present, or skips `npm` in prebuilt zips), registers the user-level Scheduled Task `AGYStudioDaemon` (running headlessly via `conhost.exe --headless`, with automatic Startup `.vbs` fallback on restricted GPOs), creates the optional Start Menu launcher `Antigravity (AGY Studio)` (`--remote-debugging-port=0`), deploys the UI runtime into `%USERPROFILE%\.gemini\antigravity\anti-claude\user\`, and syncs the 4 default managed plugins under `%USERPROFILE%\.gemini\config\plugins\` (leaving `config.json` and `AGENTS.md` untouched on fresh installs; any legacy `agy-fast-io-pruned` block is atomically migrated to plugin `maga-fast-io`).
3. Verify health from the installed directory before reporting back:
   ```powershell
   node studio/cli.mjs doctor
   ```

## Reporting to the User

Confirm `ok: true`, `daemonPointsToStudio: true`, and `studioBundle.jsInjected: true`, and summarize:
- Installed directory path and Node version used.
- `doctor` output (`ok`, `cdpStatus`, `autoRelaunchEnabled`, `usageSummary.daysCount`, `antigravityAppExe` on Windows, any `proxyDiagnostics.hint`).
- If `cdpStatus` is `"pending_restart"` (or `restartRequired: true`), tell the user clearly to manually quit and reopen Antigravity once (on Windows — especially with `-NoAutoRelaunch` — they can launch from the **Antigravity (AGY Studio)** Start Menu shortcut) so the background daemon can attach via CDP; otherwise note that UI changes hot-reload automatically.
