/**
 * Host-Drift Tripwire & One-Switch Pause/Safe-Mode Persistence (`studio/daemon/host-tripwire.mjs`).
 *
 * Persists `paused` and `safeMode` state in `daemon-options.json` (preserving `autoRelaunch`
 * and all existing keys) so AGY Studio can be paused/resumed cleanly without uninstalling,
 * and automatically drops into read-only safe mode if a newer unverified Antigravity Desktop
 * build breaks a critical DOM, React-Fiber, or SQLite contract.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DAEMON_OPTIONS_FILE, REPO_ROOT, readJsonOrFallback, writeAtomicUtf8 } from '../../core/daemon/env.mjs';
import { VERIFIED_HOST_BASELINES, isHostVersionAboveBaseline } from '../host/contracts.mjs';

function readOptionsObj(optionsFile) {
  const raw = readJsonOrFallback(optionsFile, null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
}

function writeOptionsObj(optionsFile, next) {
  fs.mkdirSync(path.dirname(optionsFile), { recursive: true });
  writeAtomicUtf8(optionsFile, `${JSON.stringify(next, null, 2)}\n`);
}

export function readDaemonControlState(optionsFile = DAEMON_OPTIONS_FILE) {
  const d = readOptionsObj(optionsFile);
  return {
    paused: d.paused === true,
    safeMode: d.safeMode && typeof d.safeMode === 'object' && d.safeMode.active === true ? d.safeMode : null,
    lastVerifiedHostCheck:
      d.lastVerifiedHostCheck && typeof d.lastVerifiedHostCheck === 'object' ? d.lastVerifiedHostCheck : null,
  };
}

export function setPausedState(
  paused,
  { optionsFile = DAEMON_OPTIONS_FILE, clearSafeMode = !paused, now = Date.now() } = {}
) {
  const next = readOptionsObj(optionsFile);
  next.paused = Boolean(paused);
  if (clearSafeMode) {
    next.safeMode = null;
  }
  next.updatedAt = now;
  writeOptionsObj(optionsFile, next);
  return {
    ok: true,
    paused: next.paused,
    safeMode: next.safeMode && typeof next.safeMode === 'object' ? next.safeMode : null,
    path: optionsFile,
  };
}

export function setSafeModeState(safeMode, { optionsFile = DAEMON_OPTIONS_FILE, now = Date.now() } = {}) {
  const next = readOptionsObj(optionsFile);
  if (safeMode && typeof safeMode === 'object') {
    next.safeMode = {
      active: true,
      reason: String(safeMode.reason || 'host_contract_drift'),
      hostVersion: String(safeMode.hostVersion || 'unknown'),
      baselineVersion: String(safeMode.baselineVersion || VERIFIED_HOST_BASELINES.latestVerifiedVersion),
      failedContracts: Array.isArray(safeMode.failedContracts) ? safeMode.failedContracts.map(String) : [],
      triggeredAt: Number(safeMode.triggeredAt) > 0 ? Number(safeMode.triggeredAt) : now,
    };
  } else {
    next.safeMode = null;
  }
  next.updatedAt = now;
  writeOptionsObj(optionsFile, next);
  return { ok: true, safeMode: next.safeMode, path: optionsFile };
}

async function defaultDetectHostVersion() {
  try {
    const inst = await import(pathToFileURL(path.join(REPO_ROOT, 'install.mjs')).href);
    const fp = typeof inst?.getAntigravityAppFingerprint === 'function' ? inst.getAntigravityAppFingerprint() : null;
    return fp?.version || 'unknown';
  } catch {
    return 'unknown';
  }
}

async function defaultProbeHost() {
  const mod = await import(pathToFileURL(path.join(REPO_ROOT, 'studio', 'probe-host.mjs')).href);
  return mod.runHostContractProbe({ timeoutMs: 4000 });
}

/**
 * Checks whether the installed Antigravity version exceeds `latestVerified`.
 * When newer and not yet checked for this version, runs the read-only host probe
 * and engages read-only safe mode if any critical contract is broken.
 */
export async function runHostDriftTripwire({
  detectHostVersionFn = defaultDetectHostVersion,
  probeFn = defaultProbeHost,
  optionsFile = DAEMON_OPTIONS_FILE,
  baselineVersion = VERIFIED_HOST_BASELINES.latestVerifiedVersion,
  now = Date.now(),
} = {}) {
  const hostVersion = String((await detectHostVersionFn()) || 'unknown');
  if (!isHostVersionAboveBaseline(hostVersion, baselineVersion)) {
    return { ok: true, action: 'within_baseline', hostVersion, baselineVersion };
  }

  const ctrl = readDaemonControlState(optionsFile);
  if (ctrl.safeMode?.active && ctrl.safeMode.hostVersion === hostVersion) {
    return { ok: true, action: 'safe_mode_already_active', hostVersion, safeMode: ctrl.safeMode };
  }
  if (
    ctrl.lastVerifiedHostCheck?.hostVersion === hostVersion &&
    ctrl.lastVerifiedHostCheck?.status &&
    ctrl.lastVerifiedHostCheck.status !== 'broken'
  ) {
    return { ok: true, action: 'already_verified', hostVersion, status: ctrl.lastVerifiedHostCheck.status };
  }

  let probe = null;
  try {
    probe = await probeFn();
  } catch (err) {
    return { ok: true, action: 'probe_error_deferred', hostVersion, error: String(err?.message || err) };
  }

  const effectiveVersion =
    probe?.hostVersion && probe.hostVersion !== 'unknown' ? String(probe.hostVersion) : hostVersion;
  const authoritativeFailure =
    probe?.ok === false && (probe.cdpStatus === 'connected' || probe.summary?.sqliteStatus === 'fail');

  if (authoritativeFailure) {
    const failedContracts = (Array.isArray(probe.results) ? probe.results : [])
      .filter((r) => r.status === 'fail' || r.status === 'invalid_spec')
      .map((r) => r.id);
    const safeMode = {
      active: true,
      reason: 'host_contract_drift',
      hostVersion: effectiveVersion,
      baselineVersion,
      failedContracts,
      triggeredAt: now,
    };
    setSafeModeState(safeMode, { optionsFile, now });
    return { ok: false, action: 'safe_mode_engaged', hostVersion: effectiveVersion, baselineVersion, failedContracts };
  }

  if (probe?.ok === true && (probe.cdpStatus === 'connected' || probe.summary?.sqliteStatus === 'pass')) {
    const next = readOptionsObj(optionsFile);
    next.lastVerifiedHostCheck = {
      hostVersion: effectiveVersion,
      status: probe.status || 'verified',
      checkedAt: now,
    };
    next.updatedAt = now;
    writeOptionsObj(optionsFile, next);
    return { ok: true, action: 'verified_newer_host', hostVersion: effectiveVersion, status: next.lastVerifiedHostCheck.status };
  }

  return { ok: true, action: 'deferred_host_offline', hostVersion: effectiveVersion };
}
