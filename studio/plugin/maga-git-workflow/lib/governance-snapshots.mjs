/**
 * Shared Snapshot Persistence & Rollback Engine for Adaptive Project Governance.
 * Self-contained inside `studio/plugin/maga-git-workflow/lib/` (Node built-ins + sibling libs only).
 * Used identically by `bin/gov.mjs` and `studio/daemon/git-workflow-service.mjs`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isValidProjectArchetype,
  resolveEffectiveProfileForEntry,
  sanitizeExcludeList,
  sanitizeGovernanceSnapshots,
  sanitizeLocalOnlyPaths,
  sanitizeProjectGates,
  sanitizeProjectTraits,
} from './repo-profile.mjs';
import {
  normalizePolicyKey,
  withFileLock,
  writeAtomicUtf8,
} from './worktree-core.mjs';

const VALID_WORKFLOW_MODES = new Set(['observe', 'protect-main', 'worktree-only']);
const LOCK_STALE_MS = 5000;

function resolveStateDir(explicit = '') {
  return path.resolve(
    explicit || process.env.ANTI_CLAUDE_STATE_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
  );
}

function readJsonOrFallback(filePath, fallback) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function getSnapshotsFilePath(stateDir = '') {
  return path.join(resolveStateDir(stateDir), 'governance-snapshots.json');
}

/**
 * Validate and reconstruct a snapshotted policy entry before restoring it.
 * Returns `null` when the stored snapshot payload is malformed or corrupt.
 */
export function sanitizeRestoredPolicyEntry(rawEntry, fallbackGitCtx = {}) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) return null;
  const mode = typeof rawEntry.mode === 'string' && VALID_WORKFLOW_MODES.has(rawEntry.mode.trim())
    ? rawEntry.mode.trim()
    : '';
  if (!mode) return null;

  const fallbackKey = fallbackGitCtx?.commonDirKey || '';
  const profile = resolveEffectiveProfileForEntry({ mode, profile: rawEntry.profile }, mode);
  const archetype =
    typeof rawEntry.archetype === 'string' && isValidProjectArchetype(rawEntry.archetype)
      ? rawEntry.archetype.trim()
      : '';
  const traits = sanitizeProjectTraits(rawEntry.traits);
  const gates = sanitizeProjectGates(rawEntry.gates);
  const localOnly = sanitizeLocalOnlyPaths(rawEntry.localOnlyPaths) || [];
  const sanitizeExclude = sanitizeExcludeList(rawEntry.sanitizeExclude);
  const overrideReason =
    typeof rawEntry.overrideReason === 'string' && rawEntry.overrideReason.trim()
      ? rawEntry.overrideReason.trim().slice(0, 200)
      : '';

  return {
    mode,
    profile,
    ...(archetype ? { archetype } : {}),
    ...(traits ? { traits } : {}),
    ...(gates ? { gates } : {}),
    displayRoot:
      typeof rawEntry.displayRoot === 'string' && rawEntry.displayRoot.trim()
        ? rawEntry.displayRoot.trim()
        : fallbackGitCtx?.mainRoot || '',
    commonDir:
      typeof rawEntry.commonDir === 'string' && rawEntry.commonDir.trim()
        ? rawEntry.commonDir.trim()
        : fallbackGitCtx?.commonDir || fallbackKey,
    ...(Array.isArray(rawEntry.protectedBranches)
      ? { protectedBranches: rawEntry.protectedBranches.filter((b) => typeof b === 'string' && b.trim()) }
      : {}),
    ...(typeof rawEntry.blockPushTags === 'boolean' ? { blockPushTags: rawEntry.blockPushTags } : {}),
    ...(localOnly.length > 0 ? { localOnlyPaths: localOnly } : {}),
    ...(sanitizeExclude.length > 0 ? { sanitizeExclude } : {}),
    ...(overrideReason ? { overrideReason } : {}),
    updatedAt: Number(rawEntry.updatedAt) > 0 ? Math.floor(Number(rawEntry.updatedAt)) : Date.now(),
  };
}

function findSnapshotKey(byRepo, commonDirKey) {
  if (!byRepo || typeof byRepo !== 'object' || !commonDirKey) return '';
  if (Object.prototype.hasOwnProperty.call(byRepo, commonDirKey)) return commonDirKey;
  const targetNorm = normalizePolicyKey(commonDirKey);
  for (const k of Object.keys(byRepo)) {
    if (normalizePolicyKey(k) === targetNorm) return k;
  }
  return '';
}

/**
 * Read read-only snapshot metadata for a repository (`count`, `latestTs`, `latestReason`).
 */
export function readRepoSnapshotMeta(commonDirKey, { stateDir = '', snapshotsFile = '' } = {}) {
  const empty = { count: 0, latestTs: 0, latestReason: '' };
  if (!commonDirKey) return empty;
  const file = snapshotsFile || getSnapshotsFilePath(stateDir);
  const doc = readJsonOrFallback(file, null);
  const byRepo = doc?.byRepo && typeof doc.byRepo === 'object' ? doc.byRepo : null;
  const matchedKey = findSnapshotKey(byRepo, commonDirKey);
  if (!matchedKey) return empty;
  const list = sanitizeGovernanceSnapshots(byRepo[matchedKey]);
  if (list.length === 0) return empty;
  const latest = list[list.length - 1];
  return {
    count: list.length,
    latestTs: Number(latest.ts || 0),
    latestReason: String(latest.reason || ''),
  };
}

/**
 * Append a rollback snapshot entry while the caller already holds the `git-workflow-policy.json` lock
 * (avoids nested lock ordering conflicts).
 */
export function appendRepoGovernanceSnapshotUnlocked(
  snapshotsFile,
  commonDirKey,
  { prevEntry = null, reason = '' } = {}
) {
  if (!snapshotsFile || !commonDirKey) {
    return { ok: false, error: 'invalid_snapshot_target', snapshotCount: 0 };
  }
  const snapshotsDoc = readJsonOrFallback(snapshotsFile, { schema: 1, byRepo: {} });
  const byRepo = snapshotsDoc.byRepo && typeof snapshotsDoc.byRepo === 'object' ? { ...snapshotsDoc.byRepo } : {};
  const existingKey = findSnapshotKey(byRepo, commonDirKey);
  const targetKey = existingKey || commonDirKey;
  const repoList = Array.isArray(byRepo[targetKey]) ? [...byRepo[targetKey]] : [];
  const cleanReason = String(reason || '').trim().slice(0, 200);
  const snapPrev =
    prevEntry && typeof prevEntry === 'object' && !Array.isArray(prevEntry)
      ? { ...prevEntry }
      : null;
  repoList.push({ ts: Date.now(), reason: cleanReason, prevEntry: snapPrev });
  const capped = sanitizeGovernanceSnapshots(repoList);
  byRepo[targetKey] = capped;
  writeAtomicUtf8(snapshotsFile, `${JSON.stringify({ schema: 1, byRepo }, null, 2)}\n`);
  return { ok: true, snapshotCount: capped.length };
}

/**
 * Atomically restore the latest governance snapshot for `gitCtx`:
 * writes `git-workflow-policy.json` FIRST, then pops `governance-snapshots.json` SECOND.
 * Rejects corrupt snapshots cleanly without popping or mutating policy.
 */
export function rollbackRepoGovernancePolicy(
  gitCtx,
  { stateDir = '', policyFile = '', snapshotsFile = '', maxWaitMs = 400 } = {}
) {
  if (!gitCtx || !gitCtx.commonDirKey) {
    return { ok: false, error: 'not_git_repo' };
  }
  const effectiveStateDir = stateDir
    ? resolveStateDir(stateDir)
    : policyFile
      ? path.dirname(path.resolve(policyFile))
      : resolveStateDir('');
  const targetPolicyFile = policyFile ? path.resolve(policyFile) : path.join(effectiveStateDir, 'git-workflow-policy.json');
  const targetSnapshotsFile = snapshotsFile
    ? path.resolve(snapshotsFile)
    : path.join(effectiveStateDir, 'governance-snapshots.json');

  const lockRes = withFileLock(
    targetPolicyFile,
    () => {
      const snapshotsDoc = readJsonOrFallback(targetSnapshotsFile, { schema: 1, byRepo: {} });
      const byRepo = snapshotsDoc.byRepo && typeof snapshotsDoc.byRepo === 'object' ? { ...snapshotsDoc.byRepo } : {};
      const matchedKey = findSnapshotKey(byRepo, gitCtx.commonDirKey) || gitCtx.commonDirKey;
      const repoList = sanitizeGovernanceSnapshots(byRepo[matchedKey]);
      if (repoList.length === 0) {
        return { ok: false, error: 'no_snapshot_available', commonDirKey: gitCtx.commonDirKey };
      }

      const popped = repoList.pop();
      let restoredEntry = null;
      if (popped.prevEntry !== null) {
        restoredEntry = sanitizeRestoredPolicyEntry(popped.prevEntry, gitCtx);
        if (!restoredEntry) {
          return { ok: false, error: 'corrupt_snapshot_entry', commonDirKey: gitCtx.commonDirKey };
        }
      }

      const rawPolicy = readJsonOrFallback(targetPolicyFile, {
        schema: 1,
        defaultMode: 'observe',
        blockForcePushProtected: true,
        blockPushTags: false,
        projects: {},
      });
      const projects = rawPolicy.projects && typeof rawPolicy.projects === 'object' ? { ...rawPolicy.projects } : {};
      if (restoredEntry) {
        projects[gitCtx.commonDirKey] = restoredEntry;
      } else {
        delete projects[gitCtx.commonDirKey];
      }
      const finalDoc = {
        schema: 1,
        defaultMode: VALID_WORKFLOW_MODES.has(rawPolicy.defaultMode) ? rawPolicy.defaultMode : 'observe',
        blockForcePushProtected: rawPolicy.blockForcePushProtected !== false,
        blockPushTags: rawPolicy.blockPushTags === true,
        projects,
      };
      // Write policy FIRST before popping snapshot so rollback never loses recovery state on write failure
      writeAtomicUtf8(targetPolicyFile, `${JSON.stringify(finalDoc, null, 2)}\n`);

      if (repoList.length > 0) {
        byRepo[matchedKey] = repoList;
      } else {
        delete byRepo[matchedKey];
      }
      writeAtomicUtf8(targetSnapshotsFile, `${JSON.stringify({ schema: 1, byRepo }, null, 2)}\n`);

      const snapReason = popped.reason || '';
      return {
        ok: true,
        commonDirKey: gitCtx.commonDirKey,
        restoredEntry,
        snapshotReason: snapReason,
        rolledBackReason: snapReason,
        remainingSnapshots: repoList.length,
      };
    },
    { maxWaitMs, staleMs: LOCK_STALE_MS, busyError: 'policy_locked' }
  );

  if (!lockRes?.ok) {
    return {
      ok: false,
      error: lockRes?.error || 'policy_locked',
      retryable: lockRes?.retryable !== false,
    };
  }
  return lockRes.value;
}
