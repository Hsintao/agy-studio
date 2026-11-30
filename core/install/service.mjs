/**
 * Cross-platform Core Daemon & macOS Auto-Update LaunchAgent service lifecycle
 * helpers extracted from `install.mjs`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import {
  disableWinCoreDaemon,
  ensureWinCoreDaemon,
  getWinShortcutPath,
  getWinStartupVbsPath,
  inspectWinCoreDaemon,
} from '../daemon/win-service.mjs';
import {
  AUTOSYNC_LABEL,
  AUTOSYNC_PLIST,
  CORE_DAEMON_SCRIPT,
  DAEMON_LABEL,
  DAEMON_LOG_FILE,
  DAEMON_PLIST,
  HOME,
  LAUNCHD_LOG_FILE,
  LEGACY_AUTOSYNC_PLIST,
  NO_LAUNCHD,
  PID_FILE,
  REPO_ROOT,
  STATE_DIR,
  USER_DIR,
  WIN_DAEMON_META_FILE,
  WIN_STOP_SIGNAL_FILE,
  isMatchingDaemonPid,
  readJsonSafe,
  readTextSafe,
  sleepSync,
  stableNodePath,
  writeFileAtomic,
  xmlEscape,
} from './paths.mjs';

export function getWinStartupVbsFile() {
  return getWinStartupVbsPath(HOME, process.env);
}

export function getLinuxSystemdUnitPath() {
  return path.join(HOME, '.config', 'systemd', 'user', 'anti-claude-daemon.service');
}

export function waitForActiveRelaunchWindow(maxWaitMs = 5000) {
  const intentFile = path.join(STATE_DIR, 'relaunch-intent.json');
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const intent = readJsonSafe(intentFile, null);
    if (!intent || typeof intent.startedAt !== 'number' || Date.now() - intent.startedAt > 15000) {
      return;
    }
    sleepSync(200);
  }
}

export function spawnDetachedDaemon(nodePath) {
  let logFd = null;
  let stdio = 'ignore';
  try {
    fs.mkdirSync(path.dirname(DAEMON_LOG_FILE), { recursive: true });
    logFd = fs.openSync(DAEMON_LOG_FILE, 'a');
    stdio = ['ignore', logFd, logFd];
  } catch {}
  try {
    const child = spawn(nodePath, [CORE_DAEMON_SCRIPT, '--user-dir', USER_DIR], {
      detached: true,
      windowsHide: true,
      stdio
    });
    child.unref();
    return child.pid;
  } finally {
    if (logFd !== null) {
      try {
        fs.closeSync(logFd);
      } catch {}
    }
  }
}

export function ensureCoreDaemon({ createShortcut = true } = {}) {
  if (NO_LAUNCHD) return { ok: true, skipped: 'launchd_disabled' };
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.mkdirSync(USER_DIR, { recursive: true });
  const nodePath = stableNodePath();

  if (process.platform === 'darwin') {
    const tmpRoot = fs.realpathSync(os.tmpdir());
    if (fs.realpathSync(REPO_ROOT).startsWith(tmpRoot)) {
      const pid = spawnDetachedDaemon(nodePath);
      return { ok: true, mode: 'detached_temp', pid };
    }
    fs.mkdirSync(path.dirname(DAEMON_PLIST), { recursive: true });
    const envPath = Array.from(
      new Set(['/opt/homebrew/bin', '/usr/local/bin', path.dirname(nodePath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])
    ).join(':');
    const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodePath)}</string>
    <string>${xmlEscape(CORE_DAEMON_SCRIPT)}</string>
    <string>--user-dir</string>
    <string>${xmlEscape(USER_DIR)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(envPath)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(DAEMON_LOG_FILE)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(DAEMON_LOG_FILE)}</string>
</dict>
</plist>
`;
    writeFileAtomic(DAEMON_PLIST, plistXml);
    waitForActiveRelaunchWindow(5000);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const serviceTarget = `gui/${uid}/${DAEMON_LABEL}`;
    let hadLoaded = false;
    try {
      execFileSync('launchctl', ['print', serviceTarget], { stdio: 'ignore', timeout: 2000 });
      hadLoaded = true;
    } catch {}
    if (hadLoaded) {
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}`, DAEMON_PLIST], { stdio: 'ignore', timeout: 4000 });
      } catch {}
      /* Wait for launchd teardown to complete before calling bootstrap (prevents race -> Bootstrap failed: 5) */
      const teardownDeadline = Date.now() + 1800;
      while (Date.now() < teardownDeadline) {
        try {
          execFileSync('launchctl', ['print', serviceTarget], { stdio: 'ignore', timeout: 1000 });
          sleepSync(120);
        } catch {
          break;
        }
      }
    }
    try {
      execFileSync('launchctl', ['enable', serviceTarget], { stdio: 'ignore', timeout: 2000 });
    } catch {}
    let bootErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        execFileSync('launchctl', ['bootstrap', `gui/${uid}`, DAEMON_PLIST], { stdio: 'pipe', timeout: 5000 });
        bootErr = null;
        break;
      } catch (err) {
        bootErr = err;
        const msg = String(err?.stderr || err?.message || '');
        if (/already loaded|already bootstrapped/i.test(msg)) {
          try {
            execFileSync('launchctl', ['kickstart', '-k', serviceTarget], { stdio: 'ignore', timeout: 4000 });
            bootErr = null;
            break;
          } catch (kErr) {
            bootErr = kErr;
          }
        }
        if (attempt < 2) sleepSync(250 * (attempt + 1));
      }
    }
    if (bootErr) {
      const pid = spawnDetachedDaemon(nodePath);
      if (pid) {
        return {
          ok: true,
          label: DAEMON_LABEL,
          plist: DAEMON_PLIST,
          node: nodePath,
          pid,
          fallbackDetached: true,
          launchctlNote: String(bootErr?.stderr || bootErr?.message).trim()
        };
      }
      return { ok: false, reason: `launchctl_bootstrap_failed: ${String(bootErr?.stderr || bootErr?.message).trim()}`, plist: DAEMON_PLIST };
    }
    /* plist sets RunAtLoad=true + KeepAlive=true, so successful bootstrap already starts the daemon once */
    return { ok: true, label: DAEMON_LABEL, plist: DAEMON_PLIST, node: nodePath };
  }

  if (process.platform === 'win32') {
    return ensureWinCoreDaemon({
      nodePath,
      daemonScript: CORE_DAEMON_SCRIPT,
      userDir: USER_DIR,
      stateDir: STATE_DIR,
      pidFile: PID_FILE,
      stopFile: WIN_STOP_SIGNAL_FILE,
      metaFile: WIN_DAEMON_META_FILE,
      vbsPath: getWinStartupVbsFile(),
      shortcutPath: getWinShortcutPath(HOME, process.env),
      createShortcut,
      noLaunchd: NO_LAUNCHD,
      spawnDetachedFn: spawnDetachedDaemon,
      isMatchingPidFn: isMatchingDaemonPid,
    });
  }

  const unitPath = getLinuxSystemdUnitPath();
  const unit = `[Unit]\nDescription=Anti-Claude CDP Daemon\nAfter=default.target\n\n[Service]\nExecStart="${nodePath}" "${CORE_DAEMON_SCRIPT}" --user-dir "${USER_DIR}"\nRestart=always\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n`;
  try {
    writeFileAtomic(unitPath, unit);
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore', timeout: 4000 });
    execFileSync('systemctl', ['--user', 'enable', '--now', 'anti-claude-daemon.service'], { stdio: 'ignore', timeout: 5000 });
    execFileSync('systemctl', ['--user', 'restart', 'anti-claude-daemon.service'], { stdio: 'ignore', timeout: 5000 });
    return { ok: true, systemdUnit: unitPath };
  } catch {
    const pid = spawnDetachedDaemon(nodePath);
    return { ok: true, mode: 'detached', pid };
  }
}

export function disableCoreDaemon() {
  if (process.platform === 'win32') {
    return disableWinCoreDaemon({
      pidFile: PID_FILE,
      stopFile: WIN_STOP_SIGNAL_FILE,
      metaFile: WIN_DAEMON_META_FILE,
      vbsPath: getWinStartupVbsFile(),
      shortcutPath: getWinShortcutPath(HOME, process.env),
      noLaunchd: NO_LAUNCHD,
      isMatchingPidFn: isMatchingDaemonPid,
    });
  }
  let stopped = false;
  if (process.platform === 'darwin' && fs.existsSync(DAEMON_PLIST)) {
    if (!NO_LAUNCHD) {
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}`, DAEMON_PLIST], { stdio: 'ignore' });
      } catch {}
    }
    fs.rmSync(DAEMON_PLIST, { force: true });
    stopped = true;
  } else {
    const unitPath = getLinuxSystemdUnitPath();
    if (fs.existsSync(unitPath)) {
      if (!NO_LAUNCHD) {
        try {
          execFileSync('systemctl', ['--user', 'disable', '--now', 'anti-claude-daemon.service'], { stdio: 'ignore', timeout: 4000 });
        } catch {}
      }
      fs.rmSync(unitPath, { force: true });
      stopped = true;
    }
  }

  if (fs.existsSync(PID_FILE)) {
    const pid = parseInt(readTextSafe(PID_FILE) || '0', 10);
    if (pid > 0 && !NO_LAUNCHD && isMatchingDaemonPid(pid)) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    fs.rmSync(PID_FILE, { force: true });
    stopped = true;
  }
  return { stopped };
}

export function inspectCoreDaemon() {
  if (process.platform === 'win32') {
    return inspectWinCoreDaemon({
      pidFile: PID_FILE,
      metaFile: WIN_DAEMON_META_FILE,
      vbsPath: getWinStartupVbsFile(),
      isMatchingPidFn: isMatchingDaemonPid,
    });
  }
  let pidAlive = false;
  let pid = null;
  if (fs.existsSync(PID_FILE)) {
    const parsed = parseInt(readTextSafe(PID_FILE) || '0', 10);
    if (parsed > 0) {
      pid = parsed;
      pidAlive = isMatchingDaemonPid(parsed);
    }
  }
  if (process.platform === 'darwin') {
    const xml = fs.existsSync(DAEMON_PLIST) ? readTextSafe(DAEMON_PLIST) : null;
    if (!xml) return { installed: false, running: pidAlive, pid };
    const m = xml.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>\s*<string>([^<]+)<\/string>/);
    const nodePath = m ? m[1].replace(/&amp;/g, '&') : null;
    const scriptPath = m ? m[2].replace(/&amp;/g, '&') : null;
    return {
      installed: true,
      running: pidAlive,
      pid,
      label: DAEMON_LABEL,
      nodePath,
      nodeExists: Boolean(nodePath && fs.existsSync(nodePath)),
      scriptPath,
      scriptExists: Boolean(scriptPath && fs.existsSync(scriptPath))
    };
  }
  const unitPath = getLinuxSystemdUnitPath();
  return { installed: fs.existsSync(unitPath), running: pidAlive, pid, systemdUnit: unitPath };
}

export function enableMacAutoUpdateAgent() {
  if (process.platform !== 'darwin') return { ok: false, reason: 'macos_launchd_only' };
  if (NO_LAUNCHD) return { ok: false, reason: 'launchd_disabled' };
  const tmpRoot = fs.realpathSync(os.tmpdir());
  if (fs.realpathSync(REPO_ROOT).startsWith(tmpRoot)) {
    return { ok: false, reason: 'repo_in_temp_dir: clone to a permanent path (e.g. ~/Developer) before enabling auto-update' };
  }
  fs.mkdirSync(path.dirname(AUTOSYNC_PLIST), { recursive: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const nodePath = stableNodePath();
  const envPath = Array.from(
    new Set(['/opt/homebrew/bin', '/usr/local/bin', path.dirname(nodePath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'])
  ).join(':');
  const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AUTOSYNC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodePath)}</string>
    <string>${xmlEscape(path.join(REPO_ROOT, 'install.mjs'))}</string>
    <string>sync-upgrade</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(envPath)}</string>
  </dict>
  <key>WatchPaths</key>
  <array>
    <string>/Applications/Antigravity.app/Contents/Info.plist</string>
    <string>/Applications/Antigravity.app/Contents/Resources/app.asar</string>
  </array>
  <key>StartInterval</key>
  <integer>43200</integer>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(LAUNCHD_LOG_FILE)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(LAUNCHD_LOG_FILE)}</string>
</dict>
</plist>
`;
  writeFileAtomic(AUTOSYNC_PLIST, plistXml);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  if (fs.existsSync(LEGACY_AUTOSYNC_PLIST)) {
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}`, LEGACY_AUTOSYNC_PLIST], { stdio: 'ignore' });
    } catch {}
    fs.rmSync(LEGACY_AUTOSYNC_PLIST, { force: true });
  }
  try {
    execFileSync('launchctl', ['bootout', `gui/${uid}`, AUTOSYNC_PLIST], { stdio: 'ignore' });
  } catch {}
  try {
    execFileSync('launchctl', ['enable', `gui/${uid}/${AUTOSYNC_LABEL}`], { stdio: 'ignore' });
  } catch {}
  try {
    execFileSync('launchctl', ['bootstrap', `gui/${uid}`, AUTOSYNC_PLIST], { stdio: 'pipe' });
  } catch (err) {
    return { ok: false, reason: `launchctl_bootstrap_failed: ${String(err?.stderr || err?.message).trim()}`, plist: AUTOSYNC_PLIST };
  }
  return { ok: true, label: AUTOSYNC_LABEL, plist: AUTOSYNC_PLIST, node: nodePath };
}

export function disableMacAutoUpdateAgent() {
  if (process.platform !== 'darwin') return { removed: false };
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  let removed = false;
  for (const plist of [AUTOSYNC_PLIST, LEGACY_AUTOSYNC_PLIST]) {
    if (!fs.existsSync(plist)) continue;
    if (!NO_LAUNCHD) {
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}`, plist], { stdio: 'ignore' });
      } catch {}
    }
    fs.rmSync(plist, { force: true });
    removed = true;
  }
  return removed ? { removed: true, label: AUTOSYNC_LABEL } : { removed: false };
}

export function inspectAutoUpdateAgent() {
  const activePlist = fs.existsSync(AUTOSYNC_PLIST) ? AUTOSYNC_PLIST : fs.existsSync(LEGACY_AUTOSYNC_PLIST) ? LEGACY_AUTOSYNC_PLIST : null;
  const xml = activePlist ? readTextSafe(activePlist) : null;
  if (!xml) return { installed: false };
  const m = xml.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>\s*<string>([^<]+)<\/string>/);
  const nodePath = m ? m[1].replace(/&amp;/g, '&') : null;
  const scriptPath = m ? m[2].replace(/&amp;/g, '&') : null;
  return {
    installed: true,
    legacyPlist: activePlist === LEGACY_AUTOSYNC_PLIST,
    nodePath,
    nodeExists: Boolean(nodePath && fs.existsSync(nodePath)),
    nodeVersionPinned: Boolean(nodePath && /\/Cellar\/|\/\.nvm\/versions\//.test(nodePath)),
    scriptPath,
    scriptExists: Boolean(scriptPath && fs.existsSync(scriptPath))
  };
}
