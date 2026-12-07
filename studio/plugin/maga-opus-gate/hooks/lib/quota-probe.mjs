/**
 * Preferences, Dual-Pool Quota Policy, Path Resolution, Atomic JSON Writes
 * and Immutable-Aware Read-Only SQLite Helpers for `maga-opus-gate`.
 * Standalone hook helper (Node built-ins + `./git-landing.mjs` only; zero external imports).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { clampInt, readJsonSafe } from './git-landing.mjs';

let DatabaseSync = null;
try {
  const req = createRequire(import.meta.url);
  ({ DatabaseSync } = req('node:sqlite'));
} catch {}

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
  codex: Object.freeze({
    key: 'codex',
    modelId: 'codex-cli',
    workerName: 'codex_review',
    label: 'Codex CLI (Read-Only)',
    pool: 'codex',
  }),
});

export function resolveReviewerSpec(rawModel) {
  const s = typeof rawModel === 'string' ? rawModel.trim().toLowerCase() : '';
  if (s === 'carbon') return REVIEWER_MODELS.carbon;
  if (s === 'codex') return REVIEWER_MODELS.codex;
  return REVIEWER_MODELS.opus;
}

export function isSelfOrHigherModel(reviewerKey, currentModelName) {
  const key = resolveReviewerSpec(reviewerKey).key;
  if (key === 'codex') return false;
  const m = String(currentModelName || '').trim();
  if (!m) return false;
  if (key === 'carbon') {
    return /carbon|opus/i.test(m);
  }
  return /opus/i.test(m);
}

const GATE_RETRY_SLEEP_BUF =
  typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

export function writeAtomicJson(filePath, obj) {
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

export function loadPrefs(prefsPath) {
  const raw = readJsonSafe(prefsPath, {}) || {};
  const cpRaw = raw.opusGateCheckpoints && typeof raw.opusGateCheckpoints === 'object' ? raw.opusGateCheckpoints : {};
  let opusGateMode = ['off', 'semi', 'auto'].includes(raw.opusGateMode) ? raw.opusGateMode : DEFAULT_PREFS.opusGateMode;
  if (Number(raw.schema || 1) < 2 && raw.autonomyProfile === 'fleet' && opusGateMode === 'auto') {
    opusGateMode = 'semi';
  }
  return {
    opusGateMode,
    opusGateModel: ['carbon', 'opus', 'codex'].includes(raw.opusGateModel)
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

export function resolveQuotaSnapshot(quotaPath) {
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

export function evaluateQuotaPolicy(prefs, quota, evalOpts = {}) {
  const spec = resolveReviewerSpec(prefs.opusGateModel);
  if (spec.key === 'codex') {
    return {
      healthy: true,
      recommendedTier: 'high',
      reviewerModel: spec.key,
      recommendedModelId: spec.modelId,
      workerName: spec.workerName,
      label: spec.label,
      quotaPool: 'codex',
      pool5hPct: null,
      poolWeeklyPct: null,
      carbonSelfBlocked: false,
      fallbackAvailable: false,
      fallbackFrom: '',
      fallbackReason: '',
      fallbackModel: '',
      fallbackModelId: '',
      fallbackWorkerName: '',
    };
  }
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

export function resolvePaths(opts = {}) {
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

/**
 * Execute a read-only callback against a SQLite database without leaving `-wal`/`-shm`
 * sidecar files on idle DBs (uses `?immutable=1` when neither sidecar exists).
 */
export function withReadOnlySqliteImmutable(dbPath, fn, { timeout = 30 } = {}) {
  if (!DatabaseSync || !dbPath || !fs.existsSync(dbPath)) return undefined;
  const hasSidecar =
    fs.existsSync(`${dbPath}-wal`) ||
    fs.existsSync(`${dbPath}-shm`) ||
    fs.existsSync(`${dbPath}-journal`);
  const runOnce = (location) => {
    let db = null;
    try {
      db = new DatabaseSync(location, { readOnly: true, timeout });
      return fn(db);
    } finally {
      try {
        db?.close();
      } catch {}
    }
  };
  if (!hasSidecar) {
    const immLoc = pathToFileURL(dbPath);
    immLoc.searchParams.set('immutable', '1');
    try {
      return runOnce(immLoc);
    } catch {
      return runOnce(dbPath);
    }
  }
  return runOnce(dbPath);
}
