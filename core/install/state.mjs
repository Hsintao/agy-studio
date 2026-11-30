/**
 * Installer ownership manifest (`install-state.json`) persistence, disk recovery,
 * and legacy `v1` / `claude-ux` / `theme-patch` migration helpers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { copyPathRecursiveSync, renameWithWinRetry } from '../daemon/env.mjs';
import {
  AGY_CLI_STATUSLINE_NAME,
  AGY_DIR,
  AGENTS_MD,
  AUTOSYNC_PLIST,
  BACKUP_DIR,
  BASE_DIR,
  HOME,
  LEGACY_AG2_SYNC_SCRIPT,
  LEGACY_AUTOSYNC_PLIST,
  LEGACY_BACKUP_DIR,
  LEGACY_DAEMON_WRAPPER_FILE,
  LEGACY_RULE_BEGIN,
  LEGACY_SYNC_STATE_FILE,
  LEGACY_THEME_DAEMON_PLIST,
  LEGACY_THEME_PATCH_DIR,
  LEGACY_THEME_USER_DIR,
  LEGACY_V2_STATE_DIR,
  LEGACY_V2_STATE_FILE,
  NO_LAUNCHD,
  REPO_ROOT,
  RULE_BEGIN,
  SELF_REPO,
  STATE_DIR,
  STATE_FILE,
  STATE_SCHEMA,
  STUB_CONTENT,
  USER_DIR,
  USER_LAYER_FILES,
  isMatchingDaemonPid,
  readJsonSafe,
  readTextSafe,
  removeDirIfEmpty,
  sha256File,
  sha256Text,
  writeFileAtomic,
  writeJsonAtomic,
} from './paths.mjs';

export function newState() {
  return {
    schema: STATE_SCHEMA,
    installedAt: Date.now(),
    repoUrl: SELF_REPO,
    options: { desktop: true, cli: false, cliStatusLine: true, stepUnlock: false, agentsRule: true, autoUpdate: true },
    files: {},
    cli: {},
    settings: {},
    agentsRule: { inserted: false },
    sync: {}
  };
}

export function migrateLegacyState() {
  const hasLegacyBackup = fs.existsSync(LEGACY_BACKUP_DIR);
  const legacySync = readJsonSafe(LEGACY_SYNC_STATE_FILE, null);
  if (!hasLegacyBackup && !legacySync) return null;
  const state = newState();
  state.migratedFrom = 'v1';
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.mkdirSync(BASE_DIR, { recursive: true });
  fs.mkdirSync(USER_DIR, { recursive: true });
  for (const f of USER_LAYER_FILES) {
    const legacyBak = path.join(LEGACY_BACKUP_DIR, f);
    const live = path.join(LEGACY_THEME_USER_DIR, f);
    const hasBak = hasLegacyBackup && fs.existsSync(legacyBak);
    if (hasBak) fs.copyFileSync(legacyBak, path.join(BACKUP_DIR, f));
    if (fs.existsSync(live)) {
      const liveText = readTextSafe(live);
      const srcText = readTextSafe(path.join(REPO_ROOT, 'user', f));
      fs.copyFileSync(live, path.join(USER_DIR, f));
      /* Only establish a base snapshot when the v1 file matches a verifiable template/stub;
         otherwise leave base unset so modified v1 CSS/JS is preserved and new template is saved to incoming/ */
      if (liveText !== null && srcText !== null && liveText === srcText) {
        writeFileAtomic(path.join(BASE_DIR, f), srcText);
        state.files[f] = { existedBefore: false, deployedSha: sha256Text(srcText) };
      } else if (liveText !== null && STUB_CONTENT[f] && liveText === STUB_CONTENT[f]) {
        writeFileAtomic(path.join(BASE_DIR, f), STUB_CONTENT[f]);
        state.files[f] = { existedBefore: false, deployedSha: sha256Text(STUB_CONTENT[f]) };
      } else if (f.endsWith('.json')) {
        const emptyJson = '{}\n';
        writeFileAtomic(path.join(BASE_DIR, f), emptyJson);
        state.files[f] = { existedBefore: false, deployedSha: sha256Text(emptyJson) };
      } else {
        state.files[f] = { existedBefore: false, deployedSha: '' };
      }
    }
  }
  state.settings = { legacyUnknown: true };
  if (legacySync) {
    state.installedAt = Number(legacySync.lastSyncAt) || state.installedAt;
    state.sync = {
      appVersion: legacySync.appVersion,
      appSig: legacySync.appSig,
      lastAppliedAt: legacySync.lastSyncAt,
      lastRemoteCheckAt: 0
    };
  }
  const agentsRaw = readTextSafe(AGENTS_MD) || '';
  state.agentsRule.inserted = agentsRaw.includes(RULE_BEGIN) || agentsRaw.includes(LEGACY_RULE_BEGIN);
  state.options.autoUpdate = fs.existsSync(AUTOSYNC_PLIST) || fs.existsSync(LEGACY_AUTOSYNC_PLIST);
  saveState(state);
  fs.rmSync(LEGACY_BACKUP_DIR, { recursive: true, force: true });
  fs.rmSync(LEGACY_SYNC_STATE_FILE, { force: true });
  return state;
}

export function migrateLegacyV2State() {
  const legacyState = readJsonSafe(LEGACY_V2_STATE_FILE, null);
  if (!legacyState || legacyState.schema !== STATE_SCHEMA) return null;
  if (!fs.existsSync(STATE_DIR)) {
    fs.mkdirSync(path.dirname(STATE_DIR), { recursive: true });
    try {
      renameWithWinRetry(LEGACY_V2_STATE_DIR, STATE_DIR);
    } catch {
      copyPathRecursiveSync(LEGACY_V2_STATE_DIR, STATE_DIR);
      fs.rmSync(LEGACY_V2_STATE_DIR, { recursive: true, force: true });
    }
  } else {
    copyPathRecursiveSync(LEGACY_V2_STATE_DIR, STATE_DIR, { force: false });
    fs.rmSync(LEGACY_V2_STATE_DIR, { recursive: true, force: true });
  }
  legacyState.migratedFrom = legacyState.migratedFrom || 'claude-ux';
  legacyState.repoUrl = SELF_REPO;
  saveState(legacyState);
  return legacyState;
}

/**
 * Migrate live user customizations from legacy `~/.gemini/antigravity/theme-patch/user/`
 * into `~/.gemini/antigravity/anti-claude/user/`, preserve a recoverable backup whenever
 * retiring an independent `theme-patch` install or unmigrated custom files, then retire
 * the external `theme-patch` daemon, wrapper scripts, and directory.
 */
export function retireLegacyThemePatch(state) {
  const out = { migratedFiles: [], retiredDaemon: false, removedDir: false, backupDir: null };
  const hadLegacyPatchDir = fs.existsSync(LEGACY_THEME_PATCH_DIR);
  const hadLegacyUserDir = fs.existsSync(LEGACY_THEME_USER_DIR);
  const hadExistingState = Boolean(state && Object.keys(state.files || {}).length > 0);
  const isKnownAntiClaudeLegacy = Boolean(
    hadExistingState ||
      state?.migratedFrom ||
      fs.existsSync(LEGACY_DAEMON_WRAPPER_FILE) ||
      fs.existsSync(LEGACY_SYNC_STATE_FILE) ||
      fs.existsSync(LEGACY_BACKUP_DIR)
  );

  let hasUnmigratedContent = !isKnownAntiClaudeLegacy && hadLegacyPatchDir;
  let copyVerified = true;

  if (hadLegacyUserDir) {
    fs.mkdirSync(USER_DIR, { recursive: true });
    for (const f of USER_LAYER_FILES) {
      const legacyLive = path.join(LEGACY_THEME_USER_DIR, f);
      const newLive = path.join(USER_DIR, f);
      if (fs.existsSync(legacyLive)) {
        if (!fs.existsSync(newLive)) {
          fs.copyFileSync(legacyLive, newLive);
          if (sha256File(newLive) !== sha256File(legacyLive)) {
            copyVerified = false;
          } else {
            out.migratedFiles.push(f);
          }
        } else if (sha256File(newLive) !== sha256File(legacyLive)) {
          hasUnmigratedContent = true;
        }
      }
      /* Legacy backups from Anti-Claude <= v2.3.9 were stock upstream theme-patch files;
         for standalone theme-patch (!isKnownAntiClaudeLegacy), installUserLayer backs up newLive into BACKUP_DIR */
      if (isKnownAntiClaudeLegacy && state?.files?.[f] && !state.retiredThemePatch) {
        state.files[f].existedBefore = false;
        fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
      }
    }

    const ignoredLegacyUserNames = new Set([
      ...USER_LAYER_FILES,
      '.DS_Store',
      '.backup-before-claude-ux',
      '.claude-ux-sync-state.json',
      'auto-sync.log'
    ]);
    try {
      for (const name of fs.readdirSync(LEGACY_THEME_USER_DIR)) {
        if (!ignoredLegacyUserNames.has(name)) {
          hasUnmigratedContent = true;
          break;
        }
      }
    } catch {}
    if (state) state.retiredThemePatch = true;
  }

  /* Stop legacy com.antigravity.theme LaunchAgent / Windows VBS / PID if present */
  if (process.platform === 'darwin' && fs.existsSync(LEGACY_THEME_DAEMON_PLIST)) {
    if (!NO_LAUNCHD) {
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}`, LEGACY_THEME_DAEMON_PLIST], { stdio: 'ignore' });
      } catch {}
    }
    fs.rmSync(LEGACY_THEME_DAEMON_PLIST, { force: true });
    out.retiredDaemon = true;
  } else if (process.platform === 'win32' && !NO_LAUNCHD) {
    const appData = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
    const legacyVbs = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'AntigravityThemeDaemon.vbs');
    if (fs.existsSync(legacyVbs)) {
      fs.rmSync(legacyVbs, { force: true });
      out.retiredDaemon = true;
    }
  }

  const legacyPidFile = path.join(AGY_DIR, 'theme-daemon.pid');
  if (fs.existsSync(legacyPidFile)) {
    const pid = parseInt(readTextSafe(legacyPidFile) || '0', 10);
    if (
      pid > 0 &&
      !NO_LAUNCHD &&
      isMatchingDaemonPid(pid, /theme-patch|antigravity-font-daemon|theme.*daemon/i)
    ) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    fs.rmSync(legacyPidFile, { force: true });
    out.retiredDaemon = true;
  }

  for (const oldScript of [LEGACY_DAEMON_WRAPPER_FILE, LEGACY_AG2_SYNC_SCRIPT]) {
    if (fs.existsSync(oldScript)) {
      fs.rmSync(oldScript, { force: true });
    }
  }
  removeDirIfEmpty(path.join(AGY_DIR, 'scripts'));

  if (hadLegacyPatchDir && copyVerified) {
    if (hasUnmigratedContent) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const archiveDir = path.join(AGY_DIR, `theme-patch-backup-${ts}`);
      copyPathRecursiveSync(LEGACY_THEME_PATCH_DIR, archiveDir);
      if (!fs.existsSync(archiveDir)) {
        return out;
      }
      out.backupDir = archiveDir;
    }
    fs.rmSync(LEGACY_THEME_PATCH_DIR, { recursive: true, force: true });
    out.removedDir = true;
  }
  return out;
}

export function recoverStateFromDisk() {
  const hasBase = fs.existsSync(BASE_DIR);
  const hasBackup = fs.existsSync(BACKUP_DIR);
  if (!hasBase && !hasBackup) return null;
  const recovered = newState();
  let foundAny = false;
  for (const f of USER_LAYER_FILES) {
    const baseFile = path.join(BASE_DIR, f);
    const bakFile = path.join(BACKUP_DIR, f);
    const hasBaseFile = fs.existsSync(baseFile);
    const hasBakFile = fs.existsSync(bakFile);
    if (!hasBaseFile && !hasBakFile) continue;
    foundAny = true;
    recovered.files[f] = {
      existedBefore: hasBakFile,
      deployedSha: hasBaseFile ? sha256File(baseFile) : ''
    };
  }
  const cliBase = path.join(BASE_DIR, AGY_CLI_STATUSLINE_NAME);
  const cliBak = path.join(BACKUP_DIR, AGY_CLI_STATUSLINE_NAME);
  if (fs.existsSync(cliBase) || fs.existsSync(cliBak)) {
    foundAny = true;
    recovered.cli.statusLineScript = {
      existedBefore: fs.existsSync(cliBak),
      deployedSha: fs.existsSync(cliBase) ? sha256File(cliBase) : ''
    };
  }
  return foundAny ? recovered : null;
}

export function loadState() {
  const raw = readTextSafe(STATE_FILE);
  if (raw !== null) {
    const st = readJsonSafe(STATE_FILE, null);
    if (st && st.schema === STATE_SCHEMA) return st;
    /* Preserve corrupt or incompatible state file instead of silently treating as fresh install */
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(STATE_DIR, `install-state.corrupt-${ts}.json`), raw, 'utf8');
    } catch {}
    return migrateLegacyV2State() || migrateLegacyState() || recoverStateFromDisk();
  }
  return migrateLegacyV2State() || migrateLegacyState();
}

export function saveState(state) {
  writeJsonAtomic(STATE_FILE, state);
}
