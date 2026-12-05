/**
 * Synchronous, zero-dependency Antigravity Lifecycle Hook Sentinel, Semantic Preflight & Clear Gate.
 * - Appends file touches atomically (`<cid>.touched.log`) to prevent parallel PostToolUse lost updates.
 * - Computes strict per-conversation attribution (`touched ∩ gitChanged`), no-spawn worktree root,
 *   set-based `risk` dedup & delta-based `stop` dedup with `GIT_OPTIONAL_LOCKS=0`.
 * - Writes isolated per-conversation proposals (`opus-gate-proposals/<cid>.json`), eliminating shared-file RMW races.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let DatabaseSync = null;
try {
  const req = createRequire(import.meta.url);
  ({ DatabaseSync } = req('node:sqlite'));
} catch {}
import {
  HIGH_RISK_PATH_RE,
  clampInt,
  detectLandingAction,
  findGitRootSync,
  getGitCommonDirNoSpawn,
  inspectGitSummary,
  isComplexPlanText,
  normFsPathKey,
  normalizeRelPath,
  pruneDirFiles,
  readJsonSafe,
  realpathSafe,
  resolveAbsPath,
  resolveEffectiveGateMode,
  resolveEffectiveGitRoot,
  resolveLandingGitRoot,
  sanitizePathDisplay,
  sanitizePromptText,
  sha1Short,
} from './lib/git-landing.mjs';

import {
  clearEscalationState,
  consumePreInvocationEscalationHint,
  ensureEscalationState,
  getActiveRung2Escalation,
  recordCommandFailure,
  recordCommandSuccess,
  syncEscalationFromTranscript,
} from './lib/escalation.mjs';

export { detectLandingAction, isComplexPlanText, resolveEffectiveGateMode };

const PLAN_PATH_RE =
  /(?:^|[\\/])(?:implementation_plan|plan|design|architecture|rfc|spec)(?:[._-][^\\/]*)?\.md$/i;
const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const VALID_KINDS = new Set(['plan', 'risk', 'debug', 'stop', 'review']);
const FILE_EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

export const GATE_DEFAULT_PREFS = Object.freeze({
  opusGateMode: 'semi',
  opusGateModel: 'opus',
  opusGateCarbonFallback: false,
  opusGateMinQuota5hPct: 20,
  opusGateMinQuotaWeeklyPct: 15,
  opusGateMaxAutoPerSession: 2,
  opusGateCheckpoints: Object.freeze({ plan: true, risk: true, debug: true, stop: true }),
});
const DEFAULT_PREFS = GATE_DEFAULT_PREFS;

const REVIEWER_MODELS = Object.freeze({
  opus: Object.freeze({
    key: 'opus',
    modelId: 'claude-opus-5-5-high',
    workerName: 'review-opus',
    label: 'Claude Opus 5.5 (High)',
    pool: 'claude',
  }),
  carbon: Object.freeze({
    key: 'carbon',
    modelId: 'gemini-4-carbon-high',
    workerName: 'review-carbon',
    label: 'Gemini 4 Carbon (High)',
    pool: 'gemini',
  }),
});

export function resolveReviewerSpec(rawModel) {
  const s = typeof rawModel === 'string' ? rawModel.trim().toLowerCase() : '';
  return s === 'carbon' ? REVIEWER_MODELS.carbon : REVIEWER_MODELS.opus;
}

export function isSelfOrHigherModel(reviewerKey, currentModelName) {
  const m = String(currentModelName || '').trim();
  if (!m) return false;
  if (resolveReviewerSpec(reviewerKey).key === 'carbon') {
    return /carbon|opus/i.test(m);
  }
  return /opus/i.test(m);
}

const GATE_RETRY_SLEEP_BUF =
  typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function writeAtomicJson(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    if (process.platform === 'win32') {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          fs.renameSync(tmp, filePath);
          break;
        } catch (err) {
          const code = err?.code;
          if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || attempt === 5) throw err;
          if (GATE_RETRY_SLEEP_BUF) {
            try {
              Atomics.wait(GATE_RETRY_SLEEP_BUF, 0, 0, 20);
            } catch {}
          }
        }
      }
    } else {
      fs.renameSync(tmp, filePath);
    }
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

function loadPrefs(prefsPath) {
  const raw = readJsonSafe(prefsPath, {}) || {};
  const cpRaw = raw.opusGateCheckpoints && typeof raw.opusGateCheckpoints === 'object' ? raw.opusGateCheckpoints : {};
  let opusGateMode = ['off', 'semi', 'auto'].includes(raw.opusGateMode) ? raw.opusGateMode : DEFAULT_PREFS.opusGateMode;
  if (Number(raw.schema || 1) < 2 && raw.autonomyProfile === 'fleet' && opusGateMode === 'auto') {
    opusGateMode = 'semi';
  }
  return {
    opusGateMode,
    opusGateModel: ['carbon', 'opus'].includes(raw.opusGateModel)
      ? raw.opusGateModel
      : DEFAULT_PREFS.opusGateModel,
    opusGateCarbonFallback:
      typeof raw.opusGateCarbonFallback === 'boolean'
        ? raw.opusGateCarbonFallback
        : Boolean(DEFAULT_PREFS.opusGateCarbonFallback),
    opusGateMinQuota5hPct: clampInt(raw.opusGateMinQuota5hPct, 5, 80, DEFAULT_PREFS.opusGateMinQuota5hPct),
    opusGateMinQuotaWeeklyPct: clampInt(raw.opusGateMinQuotaWeeklyPct, 5, 60, DEFAULT_PREFS.opusGateMinQuotaWeeklyPct),
    opusGateMaxAutoPerSession: clampInt(raw.opusGateMaxAutoPerSession, 1, 5, DEFAULT_PREFS.opusGateMaxAutoPerSession),
    opusGateCheckpoints: {
      plan: typeof cpRaw.plan === 'boolean' ? cpRaw.plan : true,
      risk: typeof cpRaw.risk === 'boolean' ? cpRaw.risk : true,
      debug: typeof cpRaw.debug === 'boolean' ? cpRaw.debug : true,
      stop: typeof cpRaw.stop === 'boolean' ? cpRaw.stop : true,
    },
  };
}

function resolveQuotaSnapshot(quotaPath) {
  const raw = readJsonSafe(quotaPath, null);
  const claude = raw && typeof raw.claude === 'object' ? raw.claude : {};
  const gemini = raw && typeof raw.gemini === 'object' ? raw.gemini : {};
  const toPct = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  };
  return {
    claude5hPct: toPct(claude.fiveHourRemainingPct),
    claudeWeeklyPct: toPct(claude.weeklyRemainingPct),
    gemini5hPct: toPct(gemini.fiveHourRemainingPct),
    geminiWeeklyPct: toPct(gemini.weeklyRemainingPct),
  };
}

function evaluateQuotaPolicy(prefs, quota, evalOpts = {}) {
  const spec = resolveReviewerSpec(prefs.opusGateModel);
  const isPoolHealthy = (poolKey) => {
    const p5h = poolKey === 'gemini' ? quota.gemini5hPct : quota.claude5hPct;
    const pWk = poolKey === 'gemini' ? quota.geminiWeeklyPct : quota.claudeWeeklyPct;
    return (
      (p5h === null || p5h >= prefs.opusGateMinQuota5hPct) &&
      (pWk === null || pWk >= prefs.opusGateMinQuotaWeeklyPct)
    );
  };
  const pool5hPct = spec.pool === 'gemini' ? quota.gemini5hPct : quota.claude5hPct;
  const poolWeeklyPct = spec.pool === 'gemini' ? quota.geminiWeeklyPct : quota.claudeWeeklyPct;
  const primaryHealthy = isPoolHealthy(spec.pool);
  const geminiHealthy = isPoolHealthy('gemini');
  const currentModelName = typeof evalOpts === 'object' && evalOpts ? String(evalOpts.currentModelName || '') : '';
  const carbonSelfBlocked = isSelfOrHigherModel('carbon', currentModelName);
  const fallbackAvailable = spec.key === 'opus' && !primaryHealthy && geminiHealthy && !carbonSelfBlocked;
  const shouldAutoFallback = Boolean(prefs.opusGateCarbonFallback) && fallbackAvailable;

  if (shouldAutoFallback) {
    const cSpec = REVIEWER_MODELS.carbon;
    return {
      healthy: true,
      recommendedTier: 'high',
      reviewerModel: cSpec.key,
      recommendedModelId: cSpec.modelId,
      workerName: cSpec.workerName,
      label: cSpec.label,
      quotaPool: cSpec.pool,
      pool5hPct: quota.gemini5hPct,
      poolWeeklyPct: quota.geminiWeeklyPct,
      carbonSelfBlocked,
      fallbackAvailable: true,
      fallbackFrom: 'opus',
      fallbackReason: 'claude_quota_floor',
      fallbackModel: cSpec.key,
      fallbackModelId: cSpec.modelId,
      fallbackWorkerName: cSpec.workerName,
    };
  }
  return {
    healthy: primaryHealthy,
    recommendedTier: 'high',
    reviewerModel: spec.key,
    recommendedModelId: spec.modelId,
    workerName: spec.workerName,
    label: spec.label,
    quotaPool: spec.pool,
    pool5hPct,
    poolWeeklyPct,
    carbonSelfBlocked,
    fallbackAvailable,
    fallbackFrom: '',
    fallbackReason: '',
    fallbackModel: fallbackAvailable ? REVIEWER_MODELS.carbon.key : '',
    fallbackModelId: fallbackAvailable ? REVIEWER_MODELS.carbon.modelId : '',
    fallbackWorkerName: fallbackAvailable ? REVIEWER_MODELS.carbon.workerName : '',
  };
}

function resolvePaths(opts = {}) {
  const stateDir =
    opts.stateDir ||
    process.env.ANTI_CLAUDE_STATE_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude');
  const conversationsDir =
    opts.conversationsDir ||
    process.env.ANTI_CLAUDE_CONVERSATIONS_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');
  return {
    stateDir,
    conversationsDir,
    prefsFile: opts.studioPrefsFile || path.join(stateDir, 'studio-prefs.json'),
    quotaFile: opts.quotaStateFile || path.join(stateDir, 'quota-state.json'),
    proposalsDir: opts.proposalsDir || path.join(stateDir, 'opus-gate-proposals'),
    pluginDataDir: opts.pluginDataDir || process.env.PLUGIN_DATA || path.join(stateDir, 'opus-gate-data'),
  };
}

function getSafeCid(raw) {
  const cid = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(cid) ? path.basename(cid) : '';
}

function parseProtoFields(buf) {
  const out = new Map();
  if (!buf) return out;
  const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf);
  let pos = 0;
  const len = bytes.length;
  const readVarint = () => {
    let result = 0;
    let shift = 0;
    while (pos < len) {
      const b = bytes[pos++];
      result += (b & 0x7f) * Math.pow(2, shift);
      if ((b & 0x80) === 0) return result;
      shift += 7;
      if (shift > 53) {
        while (pos < len && (bytes[pos++] & 0x80) !== 0) {}
        return result;
      }
    }
    return result;
  };
  while (pos < len) {
    const tag = readVarint();
    if (!tag) break;
    const fieldNo = Math.floor(tag / 8);
    const wireType = tag & 7;
    if (wireType === 0) {
      out.set(fieldNo, readVarint());
    } else if (wireType === 1) {
      if (pos + 8 > len) break;
      pos += 8;
    } else if (wireType === 2) {
      const subLen = readVarint();
      if (subLen < 0 || pos + subLen > len) break;
      out.set(fieldNo, bytes.subarray(pos, pos + subLen));
      pos += subLen;
    } else if (wireType === 5) {
      if (pos + 4 > len) break;
      pos += 4;
    } else {
      break;
    }
  }
  return out;
}

export function isChildConversation(cid, payload = null, opts = {}) {
  const safeCid = getSafeCid(cid);
  if (!safeCid) return false;
  if (payload && typeof payload === 'object') {
    if (payload.isSubagent === true) return true;
    const rawParent = String(payload.parentConversationId || payload.parent_conversation_id || '').trim();
    if (rawParent && rawParent !== safeCid) return true;
  }
  if (!DatabaseSync) return false;
  const { conversationsDir } = resolvePaths(opts);
  const dbPath = path.join(conversationsDir, `${safeCid}.db`);
  if (!fs.existsSync(dbPath)) return false;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 30 });
    const row = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
    if (!row?.data) return false;
    const meta = parseProtoFields(row.data);
    const parentVal = meta.get(5);
    const rootVal = meta.get(6);
    const parentId = parentVal instanceof Uint8Array ? Buffer.from(parentVal).toString('utf8').trim() : '';
    const rootId = rootVal instanceof Uint8Array ? Buffer.from(rootVal).toString('utf8').trim() : '';
    return Boolean(parentId || (rootId && rootId !== safeCid));
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function defaultConvState() {
  return {
    consecutiveErrors: 0,
    lastErrorSig: '',
    touchedAbsFiles: [],
    planFiles: [],
    pendingPlanHash: '',
    pendingPlanReason: '',
    lastAuditedPlanHash: '',
    lastSuggestedPlanHash: '',
    blockingPlanHash: '',
    acknowledgedPlanHash: '',
    lastAuditedRiskHash: '',
    lastSuggestedRiskHash: '',
    lastAuditedStopFiles: 0,
    lastAuditedStopLines: 0,
    lastSuggestedStopFiles: 0,
    lastSuggestedStopLines: 0,
    blockingLandingHash: '',
    acknowledgedLandingHash: '',
    lastAuditedLandingHash: '',
    activeReviewWorker: '',
    autoCalls: 0,
    execEpoch: 0,
    planGateDeniedEpoch: -1,
    exitPlanCalls: 0,
    lastPlanFile: '',
    lastAutoSemanticHash: '',
    lastSuggestedSemanticHash: '',
    escalation: { errorCounts: {}, pendingHintSig: '', lastClearedAt: 0 },
  };
}

function loadConvState(pluginDataDir, cid) {
  if (!cid) {
    return { convFile: '', touchLogFile: '', conv: defaultConvState(), hadLog: false };
  }
  const convFile = path.join(pluginDataDir, `${cid}.json`);
  const touchLogFile = path.join(pluginDataDir, `${cid}.touched.log`);
  const conv = { ...defaultConvState(), ...(readJsonSafe(convFile, null) || {}) };
  if (!Array.isArray(conv.touchedAbsFiles)) conv.touchedAbsFiles = [];
  if (!Array.isArray(conv.planFiles)) conv.planFiles = [];
  if (!Number.isFinite(conv.execEpoch)) conv.execEpoch = 0;
  if (!Number.isFinite(conv.planGateDeniedEpoch)) conv.planGateDeniedEpoch = -1;
  if (!Number.isFinite(conv.exitPlanCalls)) conv.exitPlanCalls = 0;
  ensureEscalationState(conv);
  const hadLog = foldTouchLog(conv, touchLogFile);
  return { convFile, touchLogFile, conv, hadLog };
}

function foldTouchLog(conv, touchLogFile) {
  if (!touchLogFile || !fs.existsSync(touchLogFile)) return false;
  let raw = '';
  try {
    raw = fs.readFileSync(touchLogFile, 'utf8');
  } catch {
    return false;
  }
  if (!raw) return false;
  let dirty = false;
  const seen = new Set(conv.touchedAbsFiles);
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed);
      if (typeof rec.abs === 'string' && rec.abs) {
        if (!seen.has(rec.abs)) {
          seen.add(rec.abs);
          conv.touchedAbsFiles.push(rec.abs);
        }
        dirty = true;
      }
      if (rec.isPlan && rec.planHash) {
        if (rec.abs && !conv.planFiles.includes(rec.abs)) {
          conv.planFiles = conv.planFiles.concat(rec.abs).slice(-10);
        }
        conv.pendingPlanHash = rec.planHash;
        if (rec.planReason) conv.pendingPlanReason = rec.planReason;
        if (rec.suggestedPlanHash) conv.lastSuggestedPlanHash = rec.suggestedPlanHash;
        dirty = true;
      }
      if (rec.hasCodeEdit === true && conv.execEpoch <= conv.planGateDeniedEpoch) {
        conv.execEpoch = conv.planGateDeniedEpoch + 1;
        dirty = true;
      }
    } catch {}
  }
  if (conv.touchedAbsFiles.length > 120) {
    conv.touchedAbsFiles = conv.touchedAbsFiles.slice(-120);
  }
  return dirty;
}

function clearTouchLog(touchLogFile) {
  if (!touchLogFile) return;
  try {
    fs.rmSync(touchLogFile, { force: true });
  } catch {}
}

function getProposalPath(proposalsDir, cid) {
  return path.join(proposalsDir, `${path.basename(cid)}.json`);
}

function writeProposalFile(proposalsDir, cid, proposalObj, pruneOpts = {}) {
  if (!cid || !proposalsDir) return;
  writeAtomicJson(getProposalPath(proposalsDir, cid), proposalObj);
  pruneDirFiles(proposalsDir, pruneOpts);
}

function removeProposalFile(proposalsDir, cid) {
  if (!cid || !proposalsDir) return;
  try {
    fs.rmSync(getProposalPath(proposalsDir, cid), { force: true });
  } catch {}
}

function publishProposal(proposalsDir, cid, opts) {
  writeProposalFile(proposalsDir, cid, buildProposalRecord(opts));
}

function dismissProposalIfActive(proposalsDir, cid, predicate) {
  if (!cid || !proposalsDir) return false;
  const cur = readJsonSafe(getProposalPath(proposalsDir, cid), null);
  if (!cur || cur.dismissed === true) return false;
  if (typeof predicate === 'function' && !predicate(cur)) return false;
  writeProposalFile(proposalsDir, cid, {
    ...cur,
    dismissed: true,
    dismissedDiffHash: cur.diffHash || cur.dismissedDiffHash || '',
  });
  return true;
}

function persistConvState(convFile, conv, touchLogFile, pluginDataDir, pruneOpts = {}) {
  if (!convFile) return;
  writeAtomicJson(convFile, conv);
  clearTouchLog(touchLogFile);
  pruneDirFiles(pluginDataDir, pruneOpts);
}

export function computeAttributionHash(attr) {
  return sha1Short(
    JSON.stringify({
      files: Array.isArray(attr?.attributedRel) ? attr.attributedRel.slice().sort() : [],
      lines: Number(attr?.stopLines || 0),
      risk: Array.isArray(attr?.highRiskRel) ? attr.highRiskRel.slice().sort() : [],
    })
  );
}

function computeAttribution(conv, git, { injectedSummary = false } = {}) {
  const root = git.gitRoot || '';
  if (Array.isArray(git.changedAbsFiles)) {
    const gitMap = new Map(
      git.changedAbsFiles.map((p) => {
        const r = realpathSafe(p);
        return [normFsPathKey(r), r];
      })
    );
    const gitCommonDir = normFsPathKey(root ? getGitCommonDirNoSpawn(root) : '');
    const changedRelMap = new Map();
    for (const abs of git.changedAbsFiles) {
      const rAbs = realpathSafe(abs);
      const rawRel =
        (git.changedRelByAbs && (git.changedRelByAbs[abs] || git.changedRelByAbs[rAbs])) ||
        normalizeRelPath(rAbs, root);
      if (rawRel) changedRelMap.set(rawRel.split(path.sep).join('/'), rAbs);
    }

    const attributedAbs = [];
    const attributedRel = [];
    const highRiskRel = [];
    const seenRel = new Set();
    let stopLines = 0;

    for (const rawAbs of conv.touchedAbsFiles) {
      const abs = realpathSafe(rawAbs);
      let matchedAbs = gitMap.get(normFsPathKey(abs)) || '';
      let rel = '';
      if (matchedAbs) {
        rel = sanitizePathDisplay(
          (git.changedRelByAbs && (git.changedRelByAbs[rawAbs] || git.changedRelByAbs[matchedAbs])) ||
            normalizeRelPath(matchedAbs, root) ||
            matchedAbs
        );
      } else {
        const touchedRoot = findGitRootSync(abs) || root;
        const touchedRel = normalizeRelPath(abs, touchedRoot);
        if (touchedRel && changedRelMap.has(touchedRel)) {
          const touchedCommon = normFsPathKey(getGitCommonDirNoSpawn(touchedRoot));
          if (!gitCommonDir || !touchedCommon || gitCommonDir === touchedCommon) {
            matchedAbs = changedRelMap.get(touchedRel);
            rel = sanitizePathDisplay(touchedRel);
          }
        }
      }
      if (!matchedAbs) continue;
      if (rel && seenRel.has(rel)) continue;
      if (rel) seenRel.add(rel);
      attributedAbs.push(matchedAbs);
      attributedRel.push(rel);
      stopLines += Number(git.perFileLines?.[matchedAbs] || git.perFileLines?.[abs] || 0);
      if (HIGH_RISK_PATH_RE.test(rel) && !highRiskRel.includes(rel)) {
        highRiskRel.push(rel);
      }
    }
    return {
      stopFiles: attributedAbs.length,
      stopLines,
      highRiskRel,
      attributedRel,
    };
  }

  // Legacy injected unit-test summary fallback without changedAbsFiles:
  // still enforce strict conversation attribution (0 touched files -> never fires risk/stop).
  if (!injectedSummary || conv.touchedAbsFiles.length === 0) {
    return { stopFiles: 0, stopLines: 0, highRiskRel: [], attributedRel: [] };
  }
  const touchedRel = conv.touchedAbsFiles.map((abs) =>
    sanitizePathDisplay(normalizeRelPath(abs, root) || path.basename(abs))
  );
  const gitHigh = Array.isArray(git.gitHighRisk) ? git.gitHighRisk.map((p) => sanitizePathDisplay(p)) : [];
  const highRiskSet = new Set([...touchedRel.filter((p) => HIGH_RISK_PATH_RE.test(p)), ...gitHigh]);
  return {
    stopFiles: Number(git.changedFiles || 0),
    stopLines: Number(git.changedLines || 0),
    highRiskRel: Array.from(highRiskSet).slice(0, 12),
    attributedRel: touchedRel,
  };
}

function buildProposalRecord({
  kind,
  source = 'hook',
  reason,
  diffHash = '',
  changedFiles = 0,
  changedLines = 0,
  highRiskFiles = [],
  planFiles = [],
  worktreeRoot = '',
  escalationRung = 0,
  recommendBoost = false,
  errorSig = '',
  errorSigCount = 0,
  conv,
  quota,
  quotaPolicy,
  now,
}) {
  return {
    kind,
    source,
    reason: sanitizePromptText(reason, 220),
    diffHash,
    changedFiles,
    changedLines,
    highRiskFiles: highRiskFiles.map((f) => sanitizePathDisplay(f)).filter(Boolean),
    planFiles: planFiles.map((f) => sanitizePathDisplay(f)).filter(Boolean),
    worktreeRoot: worktreeRoot ? sanitizePathDisplay(worktreeRoot) : '',
    consecutiveErrors: conv.consecutiveErrors,
    lastErrorSig: sanitizePromptText(errorSig || conv.lastErrorSig, 160),
    ...(escalationRung > 0 ? { escalationRung, recommendBoost: Boolean(recommendBoost), errorSig: sanitizePromptText(errorSig || conv.lastErrorSig, 160), errorSigCount: Number(errorSigCount) || 0 } : {}),
    reviewerModel: quotaPolicy.reviewerModel,
    recommendedModelId: quotaPolicy.recommendedModelId,
    workerName: quotaPolicy.workerName,
    quotaPool: quotaPolicy.quotaPool,
    pool5hPct: quotaPolicy.pool5hPct,
    poolWeeklyPct: quotaPolicy.poolWeeklyPct,
    recommendedTier: 'high',
    quotaBlocked: !quotaPolicy.healthy,
    carbonSelfBlocked: Boolean(quotaPolicy.carbonSelfBlocked),
    fallbackAvailable: Boolean(quotaPolicy.fallbackAvailable),
    fallbackModel: quotaPolicy.fallbackModel || '',
    fallbackModelId: quotaPolicy.fallbackModelId || '',
    fallbackWorkerName: quotaPolicy.fallbackWorkerName || '',
    fallbackFrom: quotaPolicy.fallbackFrom || '',
    fallbackReason: quotaPolicy.fallbackReason || '',
    claude5hPct: quota.claude5hPct,
    claudeWeeklyPct: quota.claudeWeeklyPct,
    gemini5hPct: quota.gemini5hPct,
    geminiWeeklyPct: quota.geminiWeeklyPct,
    ts: now,
    dismissed: false,
  };
}

function applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr) {
  removeProposalFile(proposalsDir, cid);
  if (conv.pendingPlanHash) {
    conv.lastAuditedPlanHash = conv.pendingPlanHash;
    conv.lastSuggestedPlanHash = conv.pendingPlanHash;
    conv.acknowledgedPlanHash = conv.pendingPlanHash;
    conv.pendingPlanHash = '';
    conv.pendingPlanReason = '';
  }
  conv.blockingPlanHash = '';
  conv.blockingLandingHash = '';
  conv.planGateDeniedEpoch = conv.execEpoch;
  clearEscalationState(conv);
  if (git && attr) {
    if (attr.highRiskRel.length > 0) {
      const riskHash = sha1Short(attr.highRiskRel.slice().sort().join('\n'));
      conv.lastAuditedRiskHash = riskHash;
      conv.lastSuggestedRiskHash = riskHash;
    }
    conv.lastAuditedStopFiles = Math.max(conv.lastAuditedStopFiles, attr.stopFiles);
    conv.lastAuditedStopLines = Math.max(conv.lastAuditedStopLines, attr.stopLines);
    conv.lastSuggestedStopFiles = Math.max(conv.lastSuggestedStopFiles, attr.stopFiles);
    conv.lastSuggestedStopLines = Math.max(conv.lastSuggestedStopLines, attr.stopLines);
    if (attr.stopFiles > 0) {
      conv.lastAuditedLandingHash = computeAttributionHash(attr);
    }
  }
  persistConvState(convFile, conv, touchLogFile, pluginDataDir);
}

function detectDiscussPendingMarker(stateDir, cid, conv) {
  const lineage = stateDir ? readJsonSafe(path.join(stateDir, 'handoff-lineage.json'), null) : null;
  const edges = Array.isArray(lineage?.edges) ? lineage.edges : [];
  const match = edges.find((e) => e && (e.toCid === cid || e.fromCid === cid));
  const rootCid = getSafeCid(match?.rootCid || match?.fromCid || '') || cid;
  const charter = rootCid && stateDir ? readJsonSafe(path.join(stateDir, 'lineage-charter', `${rootCid}.json`), null) : null;
  if (match?.phase === 'DISCUSS_PENDING' || charter?.phaseOverride === 'DISCUSS_PENDING' || charter?.phase === 'DISCUSS_PENDING') {
    const rev = charter?.revision ?? match?.ts ?? 1;
    return { hash: sha1Short(`discuss:charter:${rootCid}:${rev}`), reason: 'DISCUSS_PENDING marker in Lineage Charter awaiting confirmation' };
  }
  const latestPlan = conv.lastPlanFile || conv.planFiles?.[conv.planFiles.length - 1] || '';
  if (latestPlan && fs.existsSync(latestPlan)) {
    try {
      const txt = fs.readFileSync(latestPlan, 'utf8').slice(0, 8000);
      if (/\bDISCUSS_PENDING\b/.test(txt)) return { hash: sha1Short(`discuss:plan:${txt}`), reason: 'Plan artifact marked DISCUSS_PENDING awaiting confirmation' };
    } catch {}
  }
  return null;
}

/**
 * Evaluate a single Antigravity lifecycle hook payload synchronously.
 * Accepts optional path/clock overrides via `opts` for isolated unit tests.
 */
export function evaluateHookEvent(payload = {}, opts = {}) {
  const event = String(payload?.hookEventName || '');
  const emptyResult = event === 'PreToolUse' ? { decision: 'allow' } : {};
  if (!payload || typeof payload !== 'object') return emptyResult;

  const { stateDir, conversationsDir, prefsFile, quotaFile, proposalsDir, pluginDataDir } = resolvePaths(opts);
  const basePrefs = loadPrefs(prefsFile);
  if (basePrefs.opusGateMode === 'off') return emptyResult;
  if (isSelfOrHigherModel(basePrefs.opusGateModel, payload.modelName)) return emptyResult;

  // Per-project review gate (`off` | user-pinned `semi`/`auto` | inherit global), falling back to research-cluster silence
  // (on-demand `/swarm` remains available whenever explicitly requested).
  const effectiveGate = resolveEffectiveGateMode(basePrefs, payload.cwd || '', stateDir);
  if (effectiveGate.mode === 'off') {
    return emptyResult;
  }
  const prefs = effectiveGate.mode !== basePrefs.opusGateMode ? { ...basePrefs, opusGateMode: effectiveGate.mode } : basePrefs;

  const cid = getSafeCid(payload.conversationId);
  if (!cid) return emptyResult;

  // Subagent / child conversations only communicate with their parent coordinator and must
  // never publish standalone review proposals or trigger nested auto-review swarms.
  if (isChildConversation(cid, payload, { conversationsDir })) {
    return emptyResult;
  }

  const { convFile, touchLogFile, conv, hadLog } = loadConvState(pluginDataDir, cid);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const quota = resolveQuotaSnapshot(quotaFile);

  if (event === 'PreToolUse') {
    const toolName = String(payload.toolCall?.name || '').trim();
    const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};

    if (toolName === 'exit_plan_mode') {
      const rawPlan = typeof args.plan === 'string' ? args.plan : '';
      if (!prefs.opusGateCheckpoints.plan || !rawPlan.trim()) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      const planHash = sha1Short(`exit_plan_mode:${rawPlan.slice(0, 8000)}`);
      if (
        conv.planGateDeniedEpoch === conv.execEpoch ||
        conv.lastAuditedPlanHash === planHash ||
        conv.acknowledgedPlanHash === planHash
      ) {
        conv.blockingPlanHash = '';
        conv.acknowledgedPlanHash = planHash;
        if (conv.planGateDeniedEpoch === conv.execEpoch && conv.pendingPlanHash) {
          conv.lastAuditedPlanHash = conv.pendingPlanHash;
          conv.pendingPlanHash = '';
          conv.pendingPlanReason = '';
        }
        conv.exitPlanCalls += 1;
        dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'plan');
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      if (!isComplexPlanText(rawPlan, conv.exitPlanCalls)) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      let planFilePath = '';
      try {
        fs.mkdirSync(pluginDataDir, { recursive: true });
        const candidatePath = path.join(pluginDataDir, `${cid}.plan-${planHash}.md`);
        fs.writeFileSync(candidatePath, rawPlan, 'utf8');
        planFilePath = candidatePath;
        conv.lastPlanFile = planFilePath;
        if (!conv.planFiles.includes(planFilePath)) {
          conv.planFiles = conv.planFiles.concat(planFilePath).slice(-10);
        }
      } catch {}

      const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
      if (prefs.opusGateMode === 'auto' && quotaPolicy.healthy && conv.autoCalls < prefs.opusGateMaxAutoPerSession) {
        conv.autoCalls += 1;
        conv.exitPlanCalls += 1;
        conv.planGateDeniedEpoch = conv.execEpoch;
        conv.pendingPlanHash = planHash;
        conv.pendingPlanReason = 'Plan finalized via exit_plan_mode';
        conv.blockingPlanHash = planHash;
        removeProposalFile(proposalsDir, cid);
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        const fallbackNote = quotaPolicy.fallbackFrom ? ' [Quota Fallback: Opus -> Carbon High]' : '';
        return {
          decision: 'deny',
          reason:
            `[MAGA Review Gate · plan] Complex plan detected before execution.${fallbackNote}` +
            (planFilePath ? ` Plan saved to: ${sanitizePathDisplay(planFilePath)}.` : '') +
            ` Load the \`opus-gate\` skill and invoke \`swarm\` with one read-only ${quotaPolicy.label} worker \`${quotaPolicy.workerName}\` (\`model: "${quotaPolicy.recommendedModelId}"\`) to review this plan before implementing. Omit fork.` +
            ` After applying review feedback (or to proceed without review), re-call \`exit_plan_mode\` — it will be allowed through.`,
        };
      }

      conv.exitPlanCalls += 1;
      conv.pendingPlanHash = planHash;
      conv.pendingPlanReason = 'Plan finalized via exit_plan_mode';
      if (prefs.opusGateMode === 'auto') {
        conv.acknowledgedPlanHash = planHash;
      }
      const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
      if (
        conv.lastSuggestedPlanHash !== planHash &&
        !(curProp?.dismissed === true && curProp?.dismissedDiffHash === planHash)
      ) {
        const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
        publishProposal(proposalsDir, cid, {
          kind: 'plan', source: 'hook', reason: 'Plan finalized via exit_plan_mode',
          diffHash: planHash, changedFiles: conv.touchedAbsFiles.length,
          planFiles: planFilePath ? [planFilePath] : [], worktreeRoot: effectiveGitRoot,
          conv, quota, quotaPolicy, now,
        });
        conv.lastSuggestedPlanHash = planHash;
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return emptyResult;
    }

    if (FILE_EDIT_TOOLS.has(toolName)) {
      const rawFile = args.Path || args.path || args.TargetFile || args.AbsolutePath || '';
      const absPath = resolveAbsPath(rawFile, payload.cwd || '');
      const isPlanTarget = Boolean(args.ArtifactMetadata?.RequestFeedback) || (absPath ? PLAN_PATH_RE.test(absPath) : false);
      if (!prefs.opusGateCheckpoints.plan || !conv.pendingPlanHash) {
        if (!isPlanTarget) dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'plan');
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      if (isPlanTarget) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      // PreToolUse NEVER blocks coding after a plan write with `decision: 'deny'` in ANY mode.
      // Surface the non-blocking dock pill once if unacknowledged, then allow execution seamlessly.
      const planHash = conv.pendingPlanHash;
      const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
      if (
        prefs.opusGateMode === 'auto' &&
        conv.lastAuditedPlanHash !== planHash &&
        conv.acknowledgedPlanHash !== planHash &&
        !(curProp?.dismissed === true && curProp?.dismissedDiffHash === planHash)
      ) {
        const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
        const planDisplayList = conv.planFiles
          .map((p) => sanitizePathDisplay(normalizeRelPath(p, effectiveGitRoot) || p))
          .filter(Boolean)
          .slice(-5);
        const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
        const planNames = planDisplayList.length ? planDisplayList.join(', ') : 'plan artifact';
        publishProposal(proposalsDir, cid, {
          kind: 'plan', source: 'hook',
          reason: `Plan artifact ready for optional review (${sanitizePromptText(planNames, 120)})`,
          diffHash: planHash, changedFiles: conv.touchedAbsFiles.length,
          planFiles: planDisplayList, worktreeRoot: effectiveGitRoot,
          conv, quota, quotaPolicy, now,
        });
      } else {
        dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'plan');
      }
      conv.acknowledgedPlanHash = planHash;
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return emptyResult;
    }

    if (toolName === 'run_command') {
      const commandLine = String(args.CommandLine || args.command || '');
      const landing = detectLandingAction(commandLine, payload.cwd || '');
      if (!landing) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      // PreToolUse NEVER blocks reversible local `git merge`, `git push`, or `deploy` with `deny` in ANY mode.
      // In `auto` mode, optionally publish a non-blocking dock suggestion pill for unreviewed high-risk diffs.
      if (prefs.opusGateMode === 'auto' && (conv.touchedAbsFiles.length > 0 || opts.gitSummary)) {
        const effectiveGitRoot = resolveLandingGitRoot(conv.touchedAbsFiles, landing.repoDir, payload.cwd || '');
        const git =
          opts.gitSummary ||
          inspectGitSummary(effectiveGitRoot, {
            includeBranchDiff: true,
            mergeRepoDir: landing.repoDir,
            mergeSourceRef: landing.sourceRef,
            includeUpstreamOnMain: landing.action === 'push' || landing.action === 'deploy',
          });
        if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
        const attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
        const riskHit = prefs.opusGateCheckpoints.risk && attr.stopFiles > 0 && attr.highRiskRel.length > 0;
        const landingHash = riskHit ? computeAttributionHash(attr) : '';
        const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
        if (
          riskHit &&
          conv.lastAuditedLandingHash !== landingHash &&
          conv.acknowledgedLandingHash !== landingHash &&
          !(curProp?.dismissed === true && curProp?.dismissedDiffHash === landingHash)
        ) {
          const reason = `Optional pre-${landing.action} high-risk review (${attr.highRiskRel.slice(0, 3).join(', ')})`;
          const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
          publishProposal(proposalsDir, cid, {
            kind: 'risk', source: 'hook', reason, diffHash: landingHash,
            changedFiles: attr.stopFiles, changedLines: attr.stopLines,
            highRiskFiles: attr.highRiskRel, worktreeRoot: effectiveGitRoot,
            conv, quota, quotaPolicy, now,
          });
          conv.acknowledgedLandingHash = landingHash;
          persistConvState(convFile, conv, touchLogFile, pluginDataDir);
          return emptyResult;
        }
      }
      dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'risk' || p.kind === 'stop');
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return emptyResult;
    }

    if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return emptyResult;
  }

  const handleRung2Proposal = (escRes) => {
    if (!prefs.opusGateCheckpoints.debug || !escRes?.emitProposal) return;
    const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
    if (curProp?.dismissed === true && curProp?.dismissedDiffHash === escRes.diffHash) return;
    const qp = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
    const gitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
    publishProposal(proposalsDir, cid, {
      kind: 'debug', source: 'hook', diffHash: escRes.diffHash,
      reason: `Repeated command failures (${escRes.count}x: ${escRes.sigLabel.slice(0, 80)})`,
      changedFiles: conv.touchedAbsFiles.length,
      highRiskFiles: conv.touchedAbsFiles.map((p) => normalizeRelPath(p, gitRoot) || p).filter((r) => HIGH_RISK_PATH_RE.test(r)).slice(0, 10),
      worktreeRoot: gitRoot, escalationRung: 2, recommendBoost: true, errorSig: escRes.sigLabel, errorSigCount: escRes.count,
      conv, quota, quotaPolicy: qp, now,
    });
  };
  const syncTranscriptEscalation = () => {
    const res = syncEscalationFromTranscript(conv, payload.transcriptPath, { now });
    if (res.shouldDismissDebug && res.rung2Events.length === 0) dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'debug');
    for (const r2 of res.rung2Events) handleRung2Proposal(r2);
    return res;
  };

  if (event === 'PreInvocation') {
    const syncRes = syncTranscriptEscalation();
    const hint = prefs.opusGateCheckpoints.debug ? consumePreInvocationEscalationHint(conv) : null;
    if (syncRes.processed > 0 || hint || hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return hint || {};
  }

  if (event === 'PostToolUse') {
    const toolName = String(payload.toolCall?.name || '').trim();
    if (toolName === 'run_command') {
      const errText = typeof payload.error === 'string' ? payload.error.trim() : '';
      const cmdLine = String(payload.toolCall?.args?.CommandLine || payload.toolCall?.args?.command || '');
      if (errText) {
        if (payload.transcriptPath && fs.existsSync(payload.transcriptPath)) syncTranscriptEscalation();
        handleRung2Proposal(recordCommandFailure(conv, { errText, cmdLine, now }));
        if (Number.isInteger(payload.stepIdx) && payload.stepIdx > conv.escalation.lastTranscriptStepIdx) {
          conv.escalation.lastTranscriptStepIdx = payload.stepIdx;
        }
      } else if (payload.transcriptPath && fs.existsSync(payload.transcriptPath)) {
        syncTranscriptEscalation();
      } else {
        const okRes = recordCommandSuccess(conv, { cmdLine, now });
        if (okRes.shouldDismissDebug) dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'debug');
      }
      if (detectLandingAction(cmdLine, payload.cwd || '')) dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'risk' || p.kind === 'stop');
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    if (toolName === 'swarm') {
      const errText = typeof payload.error === 'string' ? payload.error.trim() : '';
      if (errText) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return {};
      }
      const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
      const action = String(args.action || '').trim().toLowerCase();
      const name = String(args.name || '').trim();
      const isReviewName = /(?:^|[-_])(?:opus|carbon|review)(?:[-_]|$)/i.test(name);
      const isReviewAdd = action === 'add' && isReviewName;
      const isReviewKill =
        action === 'kill' && ((Boolean(conv.activeReviewWorker) && conv.activeReviewWorker === name) || isReviewName);

      if (!isReviewAdd && !isReviewKill) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return {};
      }

      if (isReviewAdd) {
        conv.activeReviewWorker = name;
        conv.planGateDeniedEpoch = conv.execEpoch;
        removeProposalFile(proposalsDir, cid);
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return {};
      }

      conv.activeReviewWorker = '';
      const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
      const git = opts.gitSummary || (effectiveGitRoot ? inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true }) : null);
      if (git && !git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
      const attr = git ? computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) }) : null;
      applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr);
      return {};
    }

    if (FILE_EDIT_TOOLS.has(toolName)) {
      const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
      const rawFile = args.Path || args.path || args.TargetFile || args.AbsolutePath || '';
      const absPath = resolveAbsPath(rawFile, payload.cwd || '');
      const isPlan = Boolean(args.ArtifactMetadata?.RequestFeedback) || (absPath ? PLAN_PATH_RE.test(absPath) : false);
      if (!absPath && !isPlan) return {};

      const planBody = isPlan
        ? String(
            args.Content ??
              args.CodeContent ??
              args.Replacement ??
              args.ReplacementContent ??
              (Array.isArray(args.ReplacementChunks) ? JSON.stringify(args.ReplacementChunks) : '')
          ).slice(0, 4000)
        : '';
      const planHash = isPlan ? sha1Short(`${absPath || 'plan'}:${planBody}`) : '';
      const planReason = isPlan
        ? absPath
          ? `Plan artifact updated (${sanitizePathDisplay(path.basename(absPath))})`
          : 'Plan artifact ready for review'
        : '';

      let suggestedPlanHash = '';
      if (isPlan && prefs.opusGateCheckpoints.plan && prefs.opusGateMode === 'semi') {
        const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
        if (curProp?.diffHash !== planHash && conv.lastSuggestedPlanHash !== planHash) {
          const qp = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
          const gitRoot = findGitRootSync(absPath || payload.cwd || '');
          const dispPlan = absPath ? normalizeRelPath(absPath, gitRoot) || absPath : '';
          const planList = Array.from(
            new Set([
              ...conv.planFiles.map((p) => normalizeRelPath(p, gitRoot) || p),
              ...(dispPlan ? [dispPlan] : []),
            ])
          ).slice(-5);
          publishProposal(proposalsDir, cid, {
            kind: 'plan', source: 'hook', reason: planReason, diffHash: planHash,
            changedFiles: conv.touchedAbsFiles.length, planFiles: planList, worktreeRoot: gitRoot,
            conv, quota, quotaPolicy: qp, now,
          });
          suggestedPlanHash = planHash;
        }
      }
      fs.mkdirSync(pluginDataDir, { recursive: true });
      fs.appendFileSync(
        touchLogFile,
        `${JSON.stringify({ abs: absPath, isPlan, hasCodeEdit: !isPlan, planHash, planReason, suggestedPlanHash })}\n`,
        'utf8'
      );
      return {};
    }
    return {};
  }

  if (event === 'Stop') {
    if (payload.terminationReason !== 'NO_TOOL_CALL' || payload.continuationActive === true) {
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    let justPausedLanding = false;
    let justPausedPlan = false;
    if (conv.blockingLandingHash) {
      conv.acknowledgedLandingHash = conv.blockingLandingHash;
      conv.blockingLandingHash = '';
      justPausedLanding = true;
    }
    if (conv.blockingPlanHash) {
      conv.acknowledgedPlanHash = conv.blockingPlanHash;
      conv.blockingPlanHash = '';
      if (prefs.opusGateMode === 'semi') {
        conv.lastSuggestedPlanHash = conv.acknowledgedPlanHash;
      }
      justPausedPlan = true;
    }
    if (conv.pendingPlanHash) {
      conv.acknowledgedPlanHash = conv.pendingPlanHash;
    }

    const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
    const git = opts.gitSummary || inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true });
    if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;

    const attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
    const riskHash = attr.highRiskRel.length ? sha1Short(attr.highRiskRel.slice().sort().join('\n')) : '';

    if (justPausedLanding || justPausedPlan) {
      if (justPausedLanding) {
        if (riskHash) conv.lastSuggestedRiskHash = riskHash;
        conv.lastSuggestedStopFiles = Math.max(conv.lastSuggestedStopFiles, attr.stopFiles);
        conv.lastSuggestedStopLines = Math.max(conv.lastSuggestedStopLines, attr.stopLines);
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    const discussMarker = prefs.opusGateCheckpoints.plan ? detectDiscussPendingMarker(stateDir, cid, conv) : null;
    if (discussMarker && !conv.pendingPlanHash) {
      conv.pendingPlanHash = discussMarker.hash;
      conv.pendingPlanReason = discussMarker.reason;
    }

    const planPending = Boolean(conv.pendingPlanHash);
    const existingSemiPlan =
      prefs.opusGateMode === 'semi' ? readJsonSafe(getProposalPath(proposalsDir, cid), null) : null;
    const planEligible =
      prefs.opusGateCheckpoints.plan &&
      planPending &&
      ((prefs.opusGateMode === 'auto' && conv.lastAuditedPlanHash !== conv.pendingPlanHash) ||
        (prefs.opusGateMode === 'semi' &&
          conv.lastSuggestedPlanHash !== conv.pendingPlanHash &&
          existingSemiPlan?.diffHash !== conv.pendingPlanHash));

    const riskNotSeen =
      prefs.opusGateMode === 'auto'
        ? conv.lastAuditedRiskHash !== riskHash
        : conv.lastSuggestedRiskHash !== riskHash;
    const riskEligible =
      prefs.opusGateCheckpoints.risk && attr.stopFiles > 0 && attr.highRiskRel.length > 0 && riskNotSeen;

    // Mechanical line-count stop trigger retired; use semantic plan/DISCUSS_PENDING, high-risk, or >=3 error loop triggers.
    const stopEligible = false;

    syncTranscriptEscalation();
    const rung2Debug = prefs.opusGateCheckpoints.debug ? getActiveRung2Escalation(conv) : null;
    const curStopProp = rung2Debug ? readJsonSafe(getProposalPath(proposalsDir, cid), null) : null;
    const debugNotDismissed = Boolean(rung2Debug && !(curStopProp?.dismissed === true && curStopProp?.dismissedDiffHash === rung2Debug.rung2DiffHash));
    let kind = '';
    let reason = '';
    if (debugNotDismissed) {
      kind = 'debug';
      reason = `Repeated command failures (${rung2Debug.count}x: ${String(rung2Debug.sigLabel || '').slice(0, 80)})`;
    } else if (planEligible) {
      kind = 'plan';
      reason = conv.pendingPlanReason || 'Plan artifact ready for review';
    } else if (riskEligible) {
      kind = 'risk';
      reason = `High-risk file changes (${attr.highRiskRel.slice(0, 3).join(', ')})`;
    } else if (stopEligible) {
      kind = 'stop';
      reason = `Substantial workspace diff (${attr.stopFiles} files, ${attr.stopLines} lines)`;
    }

    if (!kind) {
      dismissProposalIfActive(proposalsDir, cid, (p) => {
        if (p.source !== 'hook') return false;
        if (p.kind === 'risk' || p.kind === 'stop') return true;
        if (p.kind === 'debug') return !rung2Debug;
        if (p.kind === 'plan') return !hadLog;
        return false;
      });
      if (hadLog || conv.pendingPlanHash) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
    const canAutoContinue =
      prefs.opusGateMode === 'auto' &&
      quotaPolicy.healthy &&
      conv.autoCalls < prefs.opusGateMaxAutoPerSession;

    const planDisplayList = conv.planFiles
      .map((p) => sanitizePathDisplay(normalizeRelPath(p, effectiveGitRoot) || p))
      .filter(Boolean)
      .slice(-5);

    if (canAutoContinue) {
      conv.autoCalls += 1;
      if (kind === 'plan') {
        conv.lastAuditedPlanHash = conv.pendingPlanHash;
        conv.pendingPlanHash = '';
        conv.pendingPlanReason = '';
      } else {
        if (riskHash) conv.lastAuditedRiskHash = riskHash;
        conv.lastAuditedStopFiles = Math.max(conv.lastAuditedStopFiles, attr.stopFiles);
        conv.lastAuditedStopLines = Math.max(conv.lastAuditedStopLines, attr.stopLines);
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      removeProposalFile(proposalsDir, cid);

      const safeReason = sanitizePromptText(reason, 200);
      const wtNote = effectiveGitRoot ? ` Worktree: ${sanitizePathDisplay(effectiveGitRoot)}.` : '';
      const planNote = kind === 'plan' && planDisplayList.length ? ` Plan artifacts: ${planDisplayList.join(', ')}.` : '';
      const riskNote =
        kind !== 'plan' && attr.highRiskRel.length ? ` High-risk files: ${attr.highRiskRel.slice(0, 5).join(', ')}.` : '';
      const fallbackNote = quotaPolicy.fallbackFrom
        ? ' [Quota Fallback: Opus -> Carbon High]'
        : '';
      const forkNote =
        kind === 'debug' ? ' You may use fork: "coordinator" if warm error context is needed.' : ' Omit fork to keep context compact.';
      return {
        decision: 'continue',
        reason:
          `[MAGA Review Gate · ${kind}] ${safeReason}.${fallbackNote}${wtNote}${planNote}${riskNote} ` +
          `Load the \`opus-gate\` skill and invoke \`swarm\` with one read-only ${quotaPolicy.label} worker \`${quotaPolicy.workerName}\` (\`model: "${quotaPolicy.recommendedModelId}"\`).${forkNote} ` +
          `Instruct it to post \`@coordinator [done]\` with Verdict (APPROVE/REVISE/HOLD) and P0/P1/P2 findings.`,
      };
    }

    const landingHash = attr.stopFiles > 0 ? computeAttributionHash(attr) : '';
    const diffHash = kind === 'plan' ? conv.pendingPlanHash : kind === 'debug' ? (rung2Debug?.rung2DiffHash || '') : landingHash || riskHash || git.diffHash || '';
    publishProposal(proposalsDir, cid, {
      kind, source: 'hook', reason, diffHash,
      changedFiles: attr.stopFiles, changedLines: attr.stopLines,
      highRiskFiles: attr.highRiskRel, planFiles: kind === 'plan' ? planDisplayList : [],
      worktreeRoot: effectiveGitRoot,
      ...(kind === 'debug' && rung2Debug ? { escalationRung: 2, recommendBoost: true, errorSig: rung2Debug.sigLabel, errorSigCount: rung2Debug.count } : {}),
      conv, quota, quotaPolicy, now,
    });

    if (kind === 'plan') {
      conv.lastSuggestedPlanHash = conv.pendingPlanHash;
    } else {
      if (riskHash) conv.lastSuggestedRiskHash = riskHash;
      conv.lastSuggestedStopFiles = Math.max(conv.lastSuggestedStopFiles, attr.stopFiles);
      conv.lastSuggestedStopLines = Math.max(conv.lastSuggestedStopLines, attr.stopLines);
      if (landingHash) conv.acknowledgedLandingHash = landingHash;
    }
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return {};
  }

  return {};
}

/**
 * Evaluate a model-initiated semantic checkpoint request before calling `swarm`.
 * Enforces user mode (`off`/`semi`/`auto`), checkpoint switches, quota thresholds & per-session auto cap.
 */
export function evaluatePreflight(params = {}, opts = {}) {
  const rawKind = String(params?.kind || '').trim().toLowerCase();
  const kind = VALID_KINDS.has(rawKind) ? rawKind : 'review';

  const { stateDir, conversationsDir, prefsFile, quotaFile, proposalsDir, pluginDataDir } = resolvePaths(opts);
  const basePrefs = loadPrefs(prefsFile);
  if (basePrefs.opusGateMode === 'off') {
    return { action: 'skip', reason: 'mode_off', mode: 'off' };
  }
  const effectiveCwd = params?.cwd || opts?.cwd || '';
  const effectiveGate = resolveEffectiveGateMode(basePrefs, effectiveCwd, stateDir);
  if (effectiveGate.mode === 'off') {
    return {
      action: 'skip',
      reason: effectiveGate.source === 'project' ? 'project_mode_off' : 'mode_off',
      mode: 'off',
    };
  }
  const prefs =
    effectiveGate.mode !== basePrefs.opusGateMode ? { ...basePrefs, opusGateMode: effectiveGate.mode } : basePrefs;
  if (isSelfOrHigherModel(prefs.opusGateModel, params?.model)) {
    return { action: 'skip', reason: 'already_self_or_higher', reviewerModel: prefs.opusGateModel };
  }

  const cpEnabled =
    kind === 'review' ? prefs.opusGateCheckpoints.stop !== false : prefs.opusGateCheckpoints[kind] !== false;
  if (!cpEnabled) {
    return { action: 'skip', reason: 'checkpoint_disabled', kind, mode: prefs.opusGateMode };
  }

  const cid = getSafeCid(params?.cid);
  if (cid && isChildConversation(cid, params, { conversationsDir })) {
    return { action: 'skip', reason: 'subagent_conversation', kind, mode: prefs.opusGateMode };
  }
  const { convFile, touchLogFile, conv, hadLog } = loadConvState(pluginDataDir, cid);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const quota = resolveQuotaSnapshot(quotaFile);
  const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: params?.model });

  const reasonText = sanitizePromptText(params?.reason || '', 220) || `Semantic ${kind} checkpoint`;
  const fileList = (Array.isArray(params?.files) ? params.files : String(params?.files || '').split(','))
    .map((s) => sanitizePathDisplay(s))
    .filter(Boolean)
    .slice(0, 10);
  const semanticHash = sha1Short(`${kind}|${reasonText}|${fileList.join(',')}`);
  const recommendedModelId = quotaPolicy.recommendedModelId;
  const proposalPublished = Boolean(cid);
  const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, effectiveCwd);

  const writeSemanticProposal = () => {
    if (!cid) return;
    writeProposalFile(
      proposalsDir,
      cid,
      buildProposalRecord({
        kind,
        source: 'semantic',
        reason: reasonText,
        diffHash: semanticHash,
        changedFiles: conv.touchedAbsFiles.length,
        highRiskFiles: kind === 'plan' ? [] : fileList,
        planFiles: kind === 'plan' ? fileList : [],
        worktreeRoot: effectiveGitRoot,
        conv,
        quota,
        quotaPolicy,
        now,
      })
    );
  };

  const preflightBase = () => ({
    kind,
    reviewerModel: quotaPolicy.reviewerModel,
    workerName: quotaPolicy.workerName,
    quotaPool: quotaPolicy.quotaPool,
    recommendedTier: 'high',
    recommendedModelId,
    fallbackAvailable: Boolean(quotaPolicy.fallbackAvailable),
    fallbackModel: quotaPolicy.fallbackModel || '',
    fallbackModelId: quotaPolicy.fallbackModelId || '',
    pool5hPct: quotaPolicy.pool5hPct,
    poolWeeklyPct: quotaPolicy.poolWeeklyPct,
    claude5hPct: quota.claude5hPct,
    claudeWeeklyPct: quota.claudeWeeklyPct,
    gemini5hPct: quota.gemini5hPct,
    geminiWeeklyPct: quota.geminiWeeklyPct,
  });

  if (prefs.opusGateMode === 'auto') {
    if (cid && conv.lastAutoSemanticHash === semanticHash) {
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return { action: 'skip', reason: 'already_audited', mode: 'auto', kind };
    }
    if (quotaPolicy.healthy && conv.autoCalls < prefs.opusGateMaxAutoPerSession) {
      conv.autoCalls += 1;
      conv.lastAutoSemanticHash = semanticHash;
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      if (cid) removeProposalFile(proposalsDir, cid);
      return {
        action: 'run_swarm',
        mode: 'auto',
        ...preflightBase(),
        fallbackFrom: quotaPolicy.fallbackFrom || '',
        fallbackReason: quotaPolicy.fallbackReason || '',
        autoCallsUsed: conv.autoCalls,
        autoCallsMax: prefs.opusGateMaxAutoPerSession,
      };
    }

    const downgradedReason = !quotaPolicy.healthy ? 'quota_blocked' : 'auto_cap_reached';
    writeSemanticProposal();
    conv.lastSuggestedSemanticHash = semanticHash;
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return {
      action: 'propose',
      mode: 'auto',
      downgradedReason,
      ...preflightBase(),
      quotaBlocked: !quotaPolicy.healthy,
      proposalPublished,
    };
  }

  if (cid && conv.lastSuggestedSemanticHash !== semanticHash) {
    writeSemanticProposal();
    conv.lastSuggestedSemanticHash = semanticHash;
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
  } else if (hadLog) {
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
  }
  return {
    action: 'propose',
    mode: 'semi',
    ...preflightBase(),
    quotaBlocked: !quotaPolicy.healthy,
    proposalPublished,
  };
}

/**
 * Clear pending proposals & snapshot current risk/stop baseline after an Opus review completes.
 * Prevents immediate post-review coordinator fix-ups from re-triggering stale pills.
 */
export function clearGateState(params = {}, opts = {}) {
  const cid = getSafeCid(params?.cid);
  if (!cid) return { ok: false, error: 'invalid_cid' };

  const { proposalsDir, pluginDataDir } = resolvePaths(opts);
  const { convFile, touchLogFile, conv } = loadConvState(pluginDataDir, cid);
  conv.activeReviewWorker = '';

  const effectiveGitRoot = findGitRootSync(params?.dir || '') || resolveEffectiveGitRoot(conv.touchedAbsFiles, '');
  const git =
    opts.gitSummary || (effectiveGitRoot ? inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true }) : null);
  let attr = null;
  if (git) {
    if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
    attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
  }
  applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr);
  pruneDirFiles(proposalsDir);
  return {
    ok: true,
    cid,
    clearedProposal: true,
    worktreeRoot: effectiveGitRoot || '',
  };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = String(argv[i] || '');
    if (!tok.startsWith('--') || tok === '--preflight' || tok === '--clear') continue;
    const eq = tok.indexOf('=');
    let key = '';
    let val = '';
    if (eq !== -1) {
      key = tok.slice(2, eq).trim();
      val = tok.slice(eq + 1);
    } else {
      key = tok.slice(2).trim();
      if (i + 1 < argv.length && !String(argv[i + 1] || '').startsWith('--')) {
        val = argv[++i];
      }
    }
    if (key) out[key] = val;
  }
  return out;
}

function isDirectCli() {
  if (!process.argv[1]) return false;
  const realpathNative = fs.realpathSync.native || fs.realpathSync;
  const norm = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
  const canon = (p) => {
    try {
      return norm(realpathNative(p));
    } catch {
      return norm(path.resolve(p));
    }
  };
  try {
    return canon(fileURLToPath(import.meta.url)) === canon(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isDirectCli()) {
  const isClear = process.argv.includes('--clear');
  const isPreflight = process.argv.includes('--preflight');
  let rawStdin = '';
  let result = {};
  try {
    if (isClear) {
      const args = parseCliArgs(process.argv.slice(2));
      result = clearGateState({ cid: args.cid, dir: args.dir });
    } else if (isPreflight) {
      const args = parseCliArgs(process.argv.slice(2));
      result = evaluatePreflight({
        kind: args.kind,
        reason: args.reason,
        cid: args.cid,
        files: args.files,
        model: args.model,
        cwd: args.cwd || process.cwd(),
      });
    } else {
      let payload = {};
      try {
        rawStdin = fs.readFileSync(0, 'utf8').trim();
        if (rawStdin) payload = JSON.parse(rawStdin);
      } catch {}
      result = evaluateHookEvent(payload);
    }
  } catch {
    result = isClear
      ? { ok: false, error: 'error' }
      : isPreflight
        ? { action: 'skip', reason: 'error' }
        : rawStdin.includes('PreToolUse')
          ? { decision: 'allow' }
          : {};
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
