/**
 * Pure Governance Self-Evolution Engine & Sticky Dismissal State for AGY Studio.
 * Self-contained inside `studio/plugin/maga-git-workflow/lib/` (Node built-ins + sibling libs only).
 * All inputs are injectable for hermetic testing (I8) and Windows/macOS path normalization (I13).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withFileLock, writeAtomicUtf8 } from './worktree-core.mjs';

export const EVOLUTION_STATE_FILENAME = 'governance-evolution-state.json';

export const HARD_FLOOR_DENY_RULES = new Set([
  't0_force_push_protected',
  't0_push_tags',
  't0_secret_scan',
  't0_guardrail_tamper',
  't0_gov_cli_tamper',
  't0_destructive',
]);

export const RELAXABLE_WORKFLOW_RULES = new Set([
  'worktree_primary_write',
  'protect_main_write',
  'protected_branch_push',
]);

const MODE_TIER_RANK = Object.freeze({ observe: 0, 'protect-main': 1, 'worktree-only': 2 });
const REVIEW_GATE_RANK = Object.freeze({ off: 0, inherit: 1, semi: 1, auto: 2 });
const DISMISS_MAX_PER_REPO = 30;
const LOCK_STALE_MS = 5000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function buildEvolutionSuggestedGates(currentEntry, recommendation, recReview, recShellLocks) {
  const curGates = currentEntry?.gates;
  const remoteKillPart = curGates?.remoteKill ? { remoteKill: curGates.remoteKill } : {};
  if (curGates?.reviewSource === 'user' && curGates.review) {
    return {
      review: curGates.review,
      reviewSource: 'user',
      shellLocks: recShellLocks,
      ...remoteKillPart,
    };
  }
  const targetReview = recommendation?.gates?.review || recReview;
  if (targetReview === 'off') {
    return {
      review: 'off',
      reviewSource: 'auto',
      shellLocks: recShellLocks,
      ...remoteKillPart,
    };
  }
  return {
    review: 'inherit',
    reviewSource: 'auto',
    shellLocks: recShellLocks,
    ...remoteKillPart,
  };
}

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

/**
 * Normalize repo path / commonDirKey consistently across POSIX and Windows (8.3 / case-insensitive).
 */
export function normalizeEvolutionRepoKey(keyOrDir, { platform = process.platform } = {}) {
  const raw = String(keyOrDir || '').trim();
  if (!raw) return '';
  let resolved = raw;
  const looksLikeWindowsPath = /^[A-Za-z]:[\\/]/.test(raw) || platform === 'win32';
  const realpathNative = fs.realpathSync.native || fs.realpathSync;
  try {
    if (fs.existsSync(raw)) {
      resolved = realpathNative(raw);
    } else if (!looksLikeWindowsPath) {
      resolved = path.resolve(raw);
    }
  } catch {
    if (!looksLikeWindowsPath) resolved = path.resolve(raw);
  }
  const slashNorm = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  if (platform === 'win32' || platform === 'darwin' || looksLikeWindowsPath) {
    return slashNorm.toLowerCase();
  }
  return slashNorm;
}

/**
 * Deterministic classifier mapping historical or unlabelled guard deny reasons to stable rule codes.
 */
export function inferGuardDenyRuleCode(reason, mode = 'observe') {
  const text = String(reason || '');
  const effMode = String(mode || 'observe').trim().toLowerCase();

  if (/force-?pushing to protected branch|force push to protected/i.test(text)) {
    return 't0_force_push_protected';
  }
  if (/git push --tags|blockPushTags|pushing tags/i.test(text)) {
    return 't0_push_tags';
  }
  if (/Git Secret Guard|detected private credentials|credentials or cluster-specific PII|secret/i.test(text)) {
    return 't0_secret_scan';
  }
  if (/gov\.mjs|ANTI_CLAUDE_STATE_DIR/i.test(text)) {
    return 't0_gov_cli_tamper';
  }
  if (
    /git-workflow-policy\.json|user-governance-profile\.json|governance-snapshots\.json|governance-evolution-state\.json|installed maga-git-workflow plugin|\.agents[\\/](?:hooks|locks\.json)|Lock Guard/i.test(
      text
    )
  ) {
    return 't0_guardrail_tamper';
  }
  if (/never pass '--no-verify'|rm\s+-rf|reset\s+--hard|destructive|T0\b/i.test(text)) {
    return 't0_destructive';
  }

  if (
    /Worktree Policy|\[AGY Studio Git Workflow \(worktree-only\)\]|Primary checkout .* stays on/i.test(text) ||
    (effMode === 'worktree-only' && /Route (?:commits|edits)|Linked worktree .* protected branch/i.test(text))
  ) {
    return 'worktree_primary_write';
  }
  if (
    /\[AGY Studio Git Workflow \(protect-main\)\]/i.test(text) ||
    /Route (?:commits|edits) off protected branch/i.test(text)
  ) {
    return 'protect_main_write';
  }
  if (/push.*protected branch|protected branch.*push/i.test(text)) {
    return 'protected_branch_push';
  }
  return 'other_guard_deny';
}

export function getEvolutionStateFilePath(stateDir = '') {
  return path.join(resolveStateDir(stateDir), EVOLUTION_STATE_FILENAME);
}

export function readEvolutionState({ stateDir = '', stateFile = '' } = {}) {
  const target = stateFile || getEvolutionStateFilePath(stateDir);
  const raw = readJsonOrFallback(target, null);
  const byRepo = raw?.byRepo && typeof raw.byRepo === 'object' && !Array.isArray(raw.byRepo) ? raw.byRepo : {};
  return { schema: 1, byRepo };
}

export function getDismissedFingerprintsForRepo(repoKey, state, { platform = process.platform } = {}) {
  const out = new Set();
  const normKey = normalizeEvolutionRepoKey(repoKey, { platform });
  if (!normKey || !state?.byRepo) return out;
  for (const [k, entry] of Object.entries(state.byRepo)) {
    if (normalizeEvolutionRepoKey(k, { platform }) !== normKey) continue;
    const list = Array.isArray(entry?.dismissed) ? entry.dismissed : [];
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        out.add(item.trim());
      } else if (item && typeof item.fingerprint === 'string' && item.fingerprint.trim()) {
        out.add(item.fingerprint.trim());
      }
    }
  }
  return out;
}

export function dismissEvolutionFingerprint(
  repoKey,
  { fingerprint, direction = '', reason = '' } = {},
  { stateDir = '', stateFile = '', platform = process.platform, lockMaxWaitMs = 400 } = {}
) {
  const fp = String(fingerprint || '').trim().slice(0, 180);
  const normKey = normalizeEvolutionRepoKey(repoKey, { platform });
  if (!fp || !normKey) {
    return { ok: false, error: 'invalid_dismiss_target' };
  }
  const targetFile = stateFile ? path.resolve(stateFile) : getEvolutionStateFilePath(stateDir);
  const lockRes = withFileLock(
    targetFile,
    () => {
      const current = readEvolutionState({ stateFile: targetFile });
      const byRepo = { ...current.byRepo };
      let matchedKey = '';
      for (const k of Object.keys(byRepo)) {
        if (normalizeEvolutionRepoKey(k, { platform }) === normKey) {
          matchedKey = k;
          break;
        }
      }
      const writeKey = matchedKey || normKey;
      const prevEntry = byRepo[writeKey] && typeof byRepo[writeKey] === 'object' ? byRepo[writeKey] : {};
      const existingList = Array.isArray(prevEntry.dismissed) ? prevEntry.dismissed : [];
      const deduped = existingList.filter(
        (item) => item && typeof item === 'object' && String(item.fingerprint || '').trim() !== fp
      );
      deduped.push({
        fingerprint: fp,
        direction: String(direction || '').trim().slice(0, 16),
        reason: String(reason || '').trim().slice(0, 160),
        ts: Date.now(),
      });
      byRepo[writeKey] = {
        dismissed: deduped.slice(-DISMISS_MAX_PER_REPO),
        updatedAt: Date.now(),
      };
      const nextDoc = { schema: 1, byRepo };
      writeAtomicUtf8(targetFile, `${JSON.stringify(nextDoc, null, 2)}\n`);
      return { repoKey: writeKey, fingerprint: fp, count: byRepo[writeKey].dismissed.length };
    },
    { maxWaitMs: lockMaxWaitMs, staleMs: LOCK_STALE_MS, busyError: 'evolution_state_locked' }
  );

  if (!lockRes?.ok) {
    return { ok: false, error: lockRes?.error || 'evolution_state_locked', retryable: lockRes?.retryable !== false };
  }
  return { ok: true, ...lockRes.value };
}

function isNonStructuralSignal(sig) {
  const s = String(sig || '').trim();
  if (!s) return true;
  return /^(?:intent:|sibling:|name:|hint:|intent\s+|sibling\s+project\s+|empty\s+directory|new\s+directory\s+path)/i.test(s);
}

export function extractStructuralSignals(signals) {
  if (!Array.isArray(signals)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of signals) {
    const clean = String(raw || '').trim();
    if (!clean || isNonStructuralSignal(clean)) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out.sort();
}

export function buildInitialRecommendationFingerprint(rec, probe) {
  const gitTag = probe?.hasGit === false ? 'nogit' : 'git';
  const mode = String(rec?.mode || 'observe');
  const sigs = extractStructuralSignals(probe?.signals).slice(0, 6).join(',');
  return `init:${gitTag}:${mode}:${sigs}`;
}

function eventMatchesRepo(ev, entryKeys, platform) {
  const evCommon = normalizeEvolutionRepoKey(ev?.commonDir || '', { platform });
  const evRepo = normalizeEvolutionRepoKey(ev?.repo || '', { platform });
  if (evCommon && entryKeys.commonKeys.has(evCommon)) return true;
  if (evRepo && entryKeys.rootKeys.has(evRepo)) return true;
  return false;
}

function collectEntryKeys(currentEntry, probe, platform) {
  const commonKeys = new Set();
  const rootKeys = new Set();
  for (const c of [currentEntry?.commonDir, probe?.commonDirKey]) {
    const norm = normalizeEvolutionRepoKey(c, { platform });
    if (norm) commonKeys.add(norm);
  }
  for (const r of [currentEntry?.displayRoot, probe?.mainRoot, probe?.probeRoot]) {
    const norm = normalizeEvolutionRepoKey(r, { platform });
    if (norm) {
      rootKeys.add(norm);
      commonKeys.add(normalizeEvolutionRepoKey(`${norm}/.git`, { platform }));
    }
  }
  return { commonKeys, rootKeys };
}

/**
 * Pure evaluation of upward structural drift and downward friction relaxation.
 * Returns `null` if nothing high-signal needs surfacing or the proposal was already dismissed.
 */
export function evaluateGovernanceEvolution({
  currentEntry,
  probe,
  recommendation,
  guardEvents = [],
  now = Date.now(),
  dismissedFingerprints = new Set(),
  platform = process.platform,
  enableUpwardEvolution = false,
} = {}) {
  if (!currentEntry || typeof currentEntry !== 'object') return null;

  const dismissedSet =
    dismissedFingerprints instanceof Set
      ? dismissedFingerprints
      : new Set(Array.isArray(dismissedFingerprints) ? dismissedFingerprints : []);

  const curMode = MODE_TIER_RANK[currentEntry.mode] !== undefined ? currentEntry.mode : 'observe';
  const curReview = currentEntry.gates?.review || 'off';
  const curShellLocks = currentEntry.gates?.shellLocks || 'hook';

  // 1) Upward Structural Drift (opt-in only; requires explicit baseline traits & structural FS signals)
  if (enableUpwardEvolution && probe && recommendation) {
    const structuralSignals = extractStructuralSignals(probe.signals);
    const highEnoughConfidence = probe.confidence === 'high' || probe.confidence === 'medium';
    const hasBaselineTraits = Boolean(currentEntry.traits && typeof currentEntry.traits === 'object');
    const newTraits = hasBaselineTraits
      ? ['liveCheckout', 'shared', 'remoteBlast'].filter(
          (t) => Boolean(probe.traits?.[t]) && !Boolean(currentEntry.traits?.[t])
        )
      : [];

    const recMode = MODE_TIER_RANK[recommendation.mode] !== undefined ? recommendation.mode : curMode;
    const recReview = recommendation.gates?.review || curReview;
    const recShellLocks = recommendation.gates?.shellLocks || curShellLocks;

    const raisesMode = (MODE_TIER_RANK[recMode] ?? 0) > (MODE_TIER_RANK[curMode] ?? 0);
    const raisesReview = (REVIEW_GATE_RANK[recReview] ?? 0) > (REVIEW_GATE_RANK[curReview] ?? 0);
    const raisesShellLocks = recShellLocks === 'launcher' && curShellLocks !== 'launcher';

    if (
      structuralSignals.length > 0 &&
      highEnoughConfidence &&
      newTraits.length > 0 &&
      (raisesMode || raisesReview || raisesShellLocks)
    ) {
      const sortedTraits = newTraits.slice().sort().join(',');
      const fp = `up:${recMode}:${sortedTraits}:${structuralSignals.slice(0, 6).join(',')}`;
      if (!dismissedSet.has(fp)) {
        const mergedTraits = {
          liveCheckout: Boolean(currentEntry.traits?.liveCheckout || probe.traits?.liveCheckout),
          shared: Boolean(currentEntry.traits?.shared || probe.traits?.shared),
          remoteBlast: Boolean(currentEntry.traits?.remoteBlast || probe.traits?.remoteBlast),
        };
        return {
          direction: 'up',
          fingerprint: fp,
          currentMode: curMode,
          suggestedMode: recMode,
          suggestedArchetype: recommendation.archetype || currentEntry.archetype || 'unclassified',
          suggestedTraits: mergedTraits,
          suggestedGates: buildEvolutionSuggestedGates(currentEntry, recommendation, recReview, recShellLocks),
          suggestedLocalOnlyPaths: Array.isArray(recommendation.suggestedLocalOnlyPaths)
            ? recommendation.suggestedLocalOnlyPaths
            : [],
          newTraits,
          reasons: (Array.isArray(recommendation.evidence) ? recommendation.evidence : structuralSignals).slice(0, 2),
          plainLanguageMode: Boolean(recommendation.plainLanguageMode),
        };
      }
    }
  }

  // 2) Downward Friction Relaxation (never relaxes `observe`, `liveCheckout`, or T0 rules)
  if (
    curMode === 'observe' ||
    currentEntry.traits?.liveCheckout === true ||
    probe?.traits?.liveCheckout === true
  ) {
    return null;
  }

  const cutoff = Number(now) - SEVEN_DAYS_MS;
  const policyUpdatedAt = Number(currentEntry.updatedAt || 0);
  const sinceTs = Math.max(cutoff, policyUpdatedAt);
  const entryKeys = collectEntryKeys(currentEntry, probe, platform);

  const byRule = new Map();
  for (const ev of Array.isArray(guardEvents) ? guardEvents : []) {
    if (!ev || typeof ev !== 'object') continue;
    const evTs = Number(ev.ts || 0);
    if (!Number.isFinite(evTs) || evTs <= sinceTs) continue;
    if (!eventMatchesRepo(ev, entryKeys, platform)) continue;

    const rule = String(ev.rule || inferGuardDenyRuleCode(ev.reason, ev.mode || curMode)).trim();
    if (!rule || HARD_FLOOR_DENY_RULES.has(rule) || !RELAXABLE_WORKFLOW_RULES.has(rule)) continue;

    let bucket = byRule.get(rule);
    if (!bucket) {
      bucket = { rule, hitCount: 0, distinctCids: new Set() };
      byRule.set(rule, bucket);
    }
    bucket.hitCount += 1;
    const cid = String(ev.cid || '').trim();
    if (cid) bucket.distinctCids.add(cid);
  }

  const eligible = [];
  for (const stat of byRule.values()) {
    if (stat.hitCount < 5 || stat.distinctCids.size < 3) continue;
    let suggestedMode = '';
    if (curMode === 'worktree-only' && stat.rule === 'worktree_primary_write') {
      suggestedMode = 'protect-main';
    } else if (
      curMode === 'protect-main' &&
      (stat.rule === 'protect_main_write' || stat.rule === 'protected_branch_push')
    ) {
      suggestedMode = 'observe';
    }
    if (!suggestedMode) continue;
    eligible.push({ ...stat, suggestedMode });
  }

  if (eligible.length === 0) return null;
  eligible.sort((a, b) => b.hitCount - a.hitCount || b.distinctCids.size - a.distinctCids.size || a.rule.localeCompare(b.rule));
  const top = eligible[0];
  const countBucket = top.hitCount >= 50 ? 50 : top.hitCount >= 20 ? 20 : 5;
  const fp = `down:${top.suggestedMode}:${top.rule}:b${countBucket}`;
  if (dismissedSet.has(fp)) return null;

  const plain = Boolean(recommendation?.plainLanguageMode);
  const reasonLine = plain
    ? `Past 7d: blocked ${top.hitCount} edits across ${top.distinctCids.size} conversations (${top.rule})`
    : `7d friction: ${top.hitCount} denies (${top.rule}) across ${top.distinctCids.size} sessions`;

  return {
    direction: 'down',
    fingerprint: fp,
    currentMode: curMode,
    suggestedMode: top.suggestedMode,
    suggestedArchetype: currentEntry.archetype || probe?.archetype || 'unclassified',
    suggestedTraits: currentEntry.traits || probe?.traits || { liveCheckout: false, shared: false, remoteBlast: false },
    suggestedGates: buildEvolutionSuggestedGates(currentEntry, recommendation, curReview, curShellLocks),
    rule: top.rule,
    hitCount: top.hitCount,
    sessionCount: top.distinctCids.size,
    reasons: [reasonLine],
    plainLanguageMode: plain,
  };
}
