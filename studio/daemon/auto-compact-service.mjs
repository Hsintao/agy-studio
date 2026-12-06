/**
 * Daemon-side Auto-Compact Service:
 * - Reads, claims (30s CAS lease), commits, releases & dismisses per-conversation
 *   auto-compact requests (`auto-compact-requests/<cid>.json`)
 * - Idempotently syncs/removes the native `maga-auto-compact` Antigravity plugin
 * - Verifies SQLite `step_type = 132` schedule decoder compatibility for `doctor`
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AUTO_COMPACT_REQUESTS_DIR,
  DB_FILE_RE,
  DatabaseSync,
  STUDIO_PREFS_FILE,
  readJsonOrFallback,
  writeAtomicUtf8,
} from '../../core/daemon/env.mjs';
import { extractToolCallFromStep } from './bg-task-status.mjs';
import { parseProtoFieldsLast as parseProtoMap, readUtf8 } from './lib/proto-wire.mjs';
import {
  computeMinEffectiveWaitSec,
  estimateCronIntervalSec,
  normalizeScheduleArgs,
  resolveScheduleRemainingSec,
} from '../plugin/maga-auto-compact/hooks/compact-check.mjs';
import {
  buildPinnedHooksJsonForPlugin,
  extractPluginHookNodeBin,
  getPluginTargetDir as resolveManagedPluginTargetDir,
  isPluginInstalled,
  syncManagedPlugin,
  verifyPluginHookNodeRuntime,
} from './plugin-sync.mjs';

const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
export const AUTO_COMPACT_REQUEST_TTL_MS = 5 * 60 * 1000;
export const AUTO_COMPACT_LEASE_TTL_MS = 30 * 1000;
export const AUTO_COMPACT_SETTLE_GRACE_MS = 3500;
export const AUTO_COMPACT_VERIFY_TIMEOUT_MS = 60 * 1000;
export const AUTO_COMPACT_COOLDOWN_MS = 120 * 1000;
export const AUTO_COMPACT_MAX_AUTO_PER_SESSION = 12;
export const AUTO_COMPACT_UNCONFIRMED_BACKOFF_MS = 120 * 1000;
const LOCK_STALE_MS = 5000;
const SLEEP_BUF = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;
const MAX_REQUEST_FILES = 32;
const MAX_REQUEST_AGE_MS = 24 * 60 * 60 * 1000;
const PLUGIN_NAME = 'maga-auto-compact';
const PLUGIN_FILES = [
  'plugin.json',
  'hooks.json',
  'rules/AGENTS.md',
  'skills/auto-compact/SKILL.md',
  'hooks/compact-check.mjs',
];
const REQUIRED_PLUGIN_FILES = ['plugin.json', 'hooks.json', 'hooks/compact-check.mjs'];
const EXECUTABLE_PLUGIN_FILES = new Set(['hooks/compact-check.mjs']);

export const AUTO_COMPACT_ACTIONS = new Set([
  'getAutoCompactStatus',
  'claimAutoCompactRequest',
  'commitAutoCompactRequest',
  'releaseAutoCompactRequest',
  'dismissAutoCompactRequest',
  'syncAutoCompactPlugin',
]);

export function withRequestLock(reqFile, fn, { now = Date.now(), maxWaitMs = 200 } = {}) {
  if (!reqFile) return fn();
  const lockPath = `${reqFile}.lock`;
  fs.mkdirSync(path.dirname(reqFile), { recursive: true });
  let acquired = false;
  const deadline = Date.now() + maxWaitMs;
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, `${process.pid}:${now}\n`);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') break;
      try {
        const st = fs.statSync(lockPath, { throwIfNoEntry: false });
        if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.rmSync(lockPath, { force: true });
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) break;
      if (SLEEP_BUF) {
        try {
          Atomics.wait(SLEEP_BUF, 0, 0, 8);
        } catch {}
      }
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {}
    }
  }
}

function getRequestsDir(opts = {}) {
  return opts.requestsDir || (opts.stateDir ? path.join(opts.stateDir, 'auto-compact-requests') : AUTO_COMPACT_REQUESTS_DIR);
}

function getRequestFilePath(cid, opts = {}) {
  const safe = typeof cid === 'string' ? cid.trim() : '';
  if (!SAFE_CID_RE.test(safe)) return '';
  return path.join(getRequestsDir(opts), `${path.basename(safe)}.json`);
}

function pruneRequestsDir(dir, now = Date.now()) {
  try {
    if (!dir || !fs.existsSync(dir)) return;
    const alive = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const full = path.join(dir, ent.name);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > MAX_REQUEST_AGE_MS) {
          fs.rmSync(full, { force: true });
        } else {
          alive.push({ full, mtimeMs: st.mtimeMs });
        }
      } catch {}
    }
    if (alive.length > MAX_REQUEST_FILES) {
      alive.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of alive.slice(0, alive.length - MAX_REQUEST_FILES)) {
        try {
          fs.rmSync(item.full, { force: true });
        } catch {}
      }
    }
  } catch {}
}

export function readAutoCompactRequest(cid, opts = {}) {
  const filePath = getRequestFilePath(cid, opts);
  if (!filePath) return null;
  const raw = readJsonOrFallback(filePath, null);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

export function writeAutoCompactRequest(cid, reqObj, opts = {}) {
  const filePath = getRequestFilePath(cid, opts);
  if (!filePath || !reqObj || typeof reqObj !== 'object') return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeAtomicUtf8(filePath, `${JSON.stringify(reqObj, null, 2)}\n`);
  pruneRequestsDir(path.dirname(filePath), Number(opts.now) > 0 ? Number(opts.now) : Date.now());
  return true;
}

function isRequestActive(entry, now) {
  if (!entry || entry.consumed === true || entry.dismissed === true) return false;
  const ts = Number(entry.ts || 0);
  if (!ts || now - ts >= AUTO_COMPACT_REQUEST_TTL_MS) return false;
  if (Number(entry.claimExpiresAt || 0) > now) return false;
  return true;
}

function getPluginTargetDir(opts = {}) {
  return resolveManagedPluginTargetDir(PLUGIN_NAME, opts);
}

export function isAutoCompactPluginInstalled(opts = {}) {
  return isPluginInstalled(PLUGIN_NAME, REQUIRED_PLUGIN_FILES, opts);
}

export function buildPinnedHooksJson(rawText, nodeBin = process.execPath) {
  return buildPinnedHooksJsonForPlugin(PLUGIN_NAME, rawText, nodeBin);
}

export function extractHookNodeBin(hooksObj) {
  return extractPluginHookNodeBin(PLUGIN_NAME, hooksObj);
}

export function syncAutoCompactPlugin({ remove = false } = {}, opts = {}) {
  return syncManagedPlugin(
    {
      pluginName: PLUGIN_NAME,
      pluginFiles: PLUGIN_FILES,
      requiredFiles: REQUIRED_PLUGIN_FILES,
      executableFiles: EXECUTABLE_PLUGIN_FILES,
      remove,
    },
    opts
  );
}

export function verifyInstalledHookNodeRuntime(opts = {}) {
  return verifyPluginHookNodeRuntime(PLUGIN_NAME, { requireSqlite: true }, opts);
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function loadStudioPrefsForQuiet(opts = {}) {
  if (opts.prefs && typeof opts.prefs === 'object') return opts.prefs;
  const prefsFile =
    opts.studioPrefsFile ||
    (opts.stateDir ? path.join(opts.stateDir, 'studio-prefs.json') : STUDIO_PREFS_FILE);
  return readJsonOrFallback(prefsFile, {}) || {};
}

function resolveConversationsDir(opts = {}) {
  return (
    opts.conversationsDir ||
    process.env.ANTI_CLAUDE_CONVERSATIONS_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'conversations')
  );
}

function statStampPart(st) {
  return st && st.isFile() ? `${st.mtimeMs}:${st.size}` : 'missing';
}

function inspectSqliteFiles(dbPath) {
  const st = fs.statSync(dbPath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  const walSt = fs.statSync(`${dbPath}-wal`, { throwIfNoEntry: false });
  const shmSt = fs.statSync(`${dbPath}-shm`, { throwIfNoEntry: false });
  const hasActiveWal = Boolean((walSt && walSt.size > 0) || (shmSt && shmSt.size > 0));
  const stamp = `${statStampPart(st)}|${statStampPart(walSt)}|${statStampPart(shmSt)}`;
  return { hasActiveWal, stamp };
}

function withReadOnlySqlite(dbPath, meta, fn) {
  const run = (useImmutable) => {
    let db = null;
    try {
      let location = dbPath;
      if (useImmutable) {
        location = pathToFileURL(dbPath);
        location.searchParams.set('immutable', '1');
      }
      db = new DatabaseSync(location, { readOnly: true, timeout: 150 });
      if (!useImmutable) db.exec('PRAGMA busy_timeout = 150');
      return fn(db);
    } finally {
      try {
        db?.close();
      } catch {}
    }
  };
  if (meta.hasActiveWal) return run(false);
  try {
    return run(true);
  } catch {
    return run(false);
  }
}

function cleanQuotedString(v) {
  if (v === undefined || v === null) return '';
  let s = String(v).trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      s = JSON.parse(s);
    } catch {
      s = s.slice(1, -1);
    }
  }
  return String(s || '').trim();
}

function getArgIgnoreCase(argsObj, keyLower) {
  if (!argsObj || typeof argsObj !== 'object' || Array.isArray(argsObj)) return undefined;
  for (const [k, v] of Object.entries(argsObj)) {
    if (String(k || '').toLowerCase() === keyLower) return v;
  }
  return undefined;
}

function parseScheduleDetailsFromArgs(argsObj) {
  return normalizeScheduleArgs(argsObj);
}

/**
 * Reads valid (`status > 0 && status <= 3`) checkpoint count (`step_type = 23`) from `<cid>.db`.
 * Returns `null` when DB or `steps` table is absent (e.g., synthetic tests), `-1` on read error.
 */
export function readValidCheckpointCount(cid, opts = {}) {
  const safeCid = typeof cid === 'string' ? cid.trim() : '';
  if (!SAFE_CID_RE.test(safeCid) || !DatabaseSync) return null;
  const dbPath = path.join(resolveConversationsDir(opts), `${path.basename(safeCid)}.db`);
  const meta = inspectSqliteFiles(dbPath);
  if (!meta) return null;
  try {
    return withReadOnlySqlite(dbPath, meta, (db) => {
      const hasSteps = Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps' LIMIT 1").get()
      );
      if (!hasSteps) return null;
      const row = db
        .prepare('SELECT SUM(CASE WHEN step_type = 23 AND status > 0 AND status <= 3 THEN 1 ELSE 0 END) AS cnt FROM steps')
        .get();
      return Number(row?.cnt || 0);
    });
  } catch {
    return -1;
  }
}

const SUBAGENT_BLOCK_TOOLS = new Set(['invoke_subagent', 'run_workflow', 'swarm_wait', 'swarm']);
const QUIET_BOUNDARY_CACHE_MAX = 120;
const quietBoundaryCache = new Map(); // cacheKey -> { stamp, result }

function setQuietBoundaryCache(cacheKey, stamp, result) {
  if (quietBoundaryCache.has(cacheKey)) quietBoundaryCache.delete(cacheKey);
  if (quietBoundaryCache.size >= QUIET_BOUNDARY_CACHE_MAX) {
    const oldest = quietBoundaryCache.keys().next().value;
    if (oldest !== undefined) quietBoundaryCache.delete(oldest);
  }
  quietBoundaryCache.set(cacheKey, { stamp, result });
}

/**
 * Strict fail-closed quiet-boundary classifier for Auto-Compact.
 * Allows compaction ONLY when every active step (`status IN (1, 2, 8)`) is either:
 *   1. `run_command` with `IsDaemon: true`, OR
 *   2. `schedule` with `waitSec >= minWaitSec` and unconditional `timerCondition` (`''` or `'never'`)
 * AND neither the conversation nor any non-killed child conversation is currently running/busy.
 */
export function classifyQuietBoundary(cid, prefs = {}, opts = {}) {
  const safeCid = typeof cid === 'string' ? cid.trim() : '';
  if (!SAFE_CID_RE.test(safeCid)) {
    return { quiet: false, reason: 'invalid_cid', activeCount: 0, checkpointCount: 0 };
  }
  const conversationsDir = resolveConversationsDir(opts);
  const dbPath = path.resolve(conversationsDir, `${path.basename(safeCid)}.db`);
  const meta = inspectSqliteFiles(dbPath);
  if (!meta) {
    if (opts.requireDb) {
      return { quiet: false, reason: 'db_missing', activeCount: 0, checkpointCount: 0 };
    }
    return { quiet: true, reason: 'no_db', activeCount: 0, checkpointCount: 0 };
  }
  if (!DatabaseSync) {
    if (opts.requireDb) {
      return { quiet: false, reason: 'sqlite_unavailable', activeCount: 0, checkpointCount: 0 };
    }
    return { quiet: true, reason: 'sqlite_unavailable', activeCount: 0, checkpointCount: 0 };
  }

  const nowMs = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const timeBucket = Math.floor(nowMs / 15_000);
  const minWaitSec = clampInt(prefs?.autoCompactMinWaitSec, 60, 3600, 300);
  const sumDbPath = path.resolve(opts.summariesDbPath || path.join(path.dirname(conversationsDir), 'conversation_summaries.db'));
  const sumMeta = inspectSqliteFiles(sumDbPath);
  const cacheKey = `${dbPath}|${sumDbPath}|${opts.requireDb ? 1 : 0}|${minWaitSec}`;
  const stamp = `${meta.stamp}||${sumMeta ? sumMeta.stamp : 'missing|missing|missing'}||${timeBucket}`;

  const cached = quietBoundaryCache.get(cacheKey);
  if (cached && cached.stamp === stamp) {
    quietBoundaryCache.delete(cacheKey);
    quietBoundaryCache.set(cacheKey, cached);
    return { ...cached.result };
  }

  let checkpointCount = 0;
  let activeCount = 0;

  try {
    const dbOutcome = withReadOnlySqlite(dbPath, meta, (db) => {
      const hasSteps = Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps' LIMIT 1").get()
      );
      if (!hasSteps) {
        return { quiet: false, reason: 'db_unreadable', activeCount: 0, checkpointCount: 0 };
      }
      const cols = new Set(db.prepare('PRAGMA table_info(steps)').all().map((c) => c.name));
      if (!cols.has('idx') || !cols.has('step_type') || !cols.has('status')) {
        return { quiet: false, reason: 'db_unreadable', activeCount: 0, checkpointCount: 0 };
      }

      const stat = db
        .prepare(
          `SELECT
             MAX(CASE WHEN step_type = 23 AND status > 0 AND status <= 3 THEN idx END) AS lastValidCpIdx,
             MAX(CASE WHEN step_type = 15 THEN idx END) AS lastPlannerIdx,
             SUM(CASE WHEN step_type = 23 AND status > 0 AND status <= 3 THEN 1 ELSE 0 END) AS checkpointCount
           FROM steps`
        )
        .get();
      checkpointCount = Number(stat?.checkpointCount || 0);
      if (
        stat?.lastValidCpIdx !== null &&
        stat?.lastValidCpIdx !== undefined &&
        Number(stat.lastValidCpIdx) > Number(stat?.lastPlannerIdx ?? -1)
      ) {
        return { quiet: false, reason: 'already_compacted', activeCount: 0, checkpointCount };
      }

      const selectCols = [
        'idx',
        'step_type',
        'status',
        cols.has('metadata') ? 'metadata' : 'NULL AS metadata',
        cols.has('step_payload') ? 'step_payload' : 'NULL AS step_payload',
      ].join(', ');
      const rows = db
        .prepare(`SELECT ${selectCols} FROM steps WHERE status IN (1, 2, 8) ORDER BY idx DESC`)
        .all();
      activeCount = rows.length;
      const sysCache = { loaded: false, rows: [] };
      const hasMetadataCol = cols.has('metadata');

      for (const row of rows) {
        const status = Number(row.status ?? 0);
        if (status === 8) {
          return { quiet: false, reason: 'waiting_approval', blockingStepIdx: row.idx, activeCount, checkpointCount };
        }
        const stepType = Number(row.step_type ?? 0);
        const { toolName, argsObj } = extractToolCallFromStep(row.metadata, row.step_payload);
        const toolLower = String(toolName || '').trim().toLowerCase();

        if (toolLower === 'run_command') {
          const rawDaemon = getArgIgnoreCase(argsObj, 'isdaemon');
          const isDaemon = rawDaemon === true || cleanQuotedString(rawDaemon).toLowerCase() === 'true';
          if (isDaemon) continue;
          return { quiet: false, reason: 'running_command', blockingStepIdx: row.idx, activeCount, checkpointCount };
        }

        if (toolLower === 'schedule') {
          const sched = parseScheduleDetailsFromArgs(argsObj);
          if (!sched) {
            return { quiet: false, reason: 'active_unknown_step', blockingStepIdx: row.idx, activeCount, checkpointCount };
          }
          if (sched.timerCondition && sched.timerCondition !== 'never') {
            return { quiet: false, reason: 'conditioned_timer', blockingStepIdx: row.idx, activeCount, checkpointCount };
          }
          if (sched.waitSec < minWaitSec) {
            return { quiet: false, reason: 'short_timer', blockingStepIdx: row.idx, activeCount, checkpointCount };
          }
          const remainingSec = resolveScheduleRemainingSec({
            db,
            hasMetadataCol,
            stepIdx: row.idx,
            metadata: row.metadata,
            sched,
            cid: safeCid,
            nowMs,
            sysCache,
          });
          const minRem = computeMinEffectiveWaitSec(sched.waitSec, minWaitSec);
          if (remainingSec < minRem) {
            return {
              quiet: false,
              reason: sched.kind === 'cron' ? 'cron_imminent' : 'short_timer',
              blockingStepIdx: row.idx,
              activeCount,
              checkpointCount,
            };
          }
          continue;
        }

        if (stepType === 15) {
          return { quiet: false, reason: 'planner_running', blockingStepIdx: row.idx, activeCount, checkpointCount };
        }
        if (stepType === 127 || SUBAGENT_BLOCK_TOOLS.has(toolLower)) {
          return { quiet: false, reason: 'active_subagent', blockingStepIdx: row.idx, activeCount, checkpointCount };
        }
        if (toolLower === 'ask_question') {
          return { quiet: false, reason: 'waiting_question', blockingStepIdx: row.idx, activeCount, checkpointCount };
        }
        if (toolLower === 'exit_plan_mode') {
          return { quiet: false, reason: 'waiting_plan_approval', blockingStepIdx: row.idx, activeCount, checkpointCount };
        }
        return { quiet: false, reason: 'active_unknown_step', blockingStepIdx: row.idx, activeCount, checkpointCount };
      }

      return null;
    });

    if (dbOutcome) {
      if (dbOutcome.reason !== 'db_unreadable') {
        setQuietBoundaryCache(cacheKey, stamp, dbOutcome);
      }
      return { ...dbOutcome };
    }
  } catch {
    return { quiet: false, reason: 'db_unreadable', activeCount: 0, checkpointCount: 0 };
  }

  if (sumMeta) {
    try {
      const sumOutcome = withReadOnlySqlite(sumDbPath, sumMeta, (db) => {
        const hasTbl = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_summaries' LIMIT 1").get()
        );
        if (!hasTbl) return null;
        const cols = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map((c) => c.name));
        if (!cols.has('conversation_id') || !cols.has('status')) return null;

        const ownSelect = [
          'status',
          cols.has('killed') ? 'killed' : '0 AS killed',
        ].join(', ');
        const ownRow = db
          .prepare(`SELECT ${ownSelect} FROM conversation_summaries WHERE conversation_id = ?`)
          .get(safeCid);
        if (
          ownRow &&
          !Number(ownRow.killed || 0) &&
          ['CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING'].includes(
            String(ownRow.status || '')
          )
        ) {
          return { quiet: false, reason: 'cascade_running', activeCount, checkpointCount };
        }

        if (cols.has('parent_conversation_id')) {
          const killedClause = cols.has('killed') ? 'killed = 0 AND ' : '';
          const childRow = db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM conversation_summaries WHERE parent_conversation_id = ? AND ${killedClause}status IN ('CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_CANCELING')`
            )
            .get(safeCid);
          const runningChildren = Number(childRow?.cnt || 0);
          if (runningChildren > 0) {
            return {
              quiet: false,
              reason: 'active_child_conversation',
              runningChildren,
              activeCount,
              checkpointCount,
            };
          }
        }
        return null;
      });
      if (sumOutcome) {
        setQuietBoundaryCache(cacheKey, stamp, sumOutcome);
        return { ...sumOutcome };
      }
    } catch {
      return { quiet: false, reason: 'summaries_db_unreadable', activeCount, checkpointCount };
    }
  }

  const quietRes = { quiet: true, reason: 'quiet', activeCount, checkpointCount };
  setQuietBoundaryCache(cacheKey, stamp, quietRes);
  return { ...quietRes };
}

export function getAutoCompactStatus(payload = {}, opts = {}) {
  const cid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const pluginDir = getPluginTargetDir(opts);
  const pluginInstalled = isAutoCompactPluginInstalled(opts);
  let request = null;
  let blocked = false;
  let blockedReason = '';
  let pendingRequestId = '';
  if (cid && SAFE_CID_RE.test(cid)) {
    const raw = readAutoCompactRequest(cid, opts);
    if (isRequestActive(raw, now)) {
      if (opts.skipQuietCheck !== true) {
        const prefs = loadStudioPrefsForQuiet(opts);
        const qb = classifyQuietBoundary(cid, prefs, {
          conversationsDir: opts.conversationsDir,
          summariesDbPath: opts.summariesDbPath,
          requireDb: false,
          now,
        });
        if (!qb.quiet) {
          blocked = true;
          blockedReason = qb.reason;
          pendingRequestId = raw.id || '';
          if (qb.reason === 'already_compacted') {
            dismissAutoCompactRequest({ cascadeId: cid, requestId: raw.id || '' }, { ...opts, now });
          }
        } else {
          request = raw;
        }
      } else {
        request = raw;
      }
    }
  }
  return {
    ok: true,
    pluginInstalled,
    pluginDir,
    request,
    ...(blocked ? { blocked: true, blockedReason, pendingRequestId } : {}),
  };
}

export function claimAutoCompactRequest(payload = {}, opts = {}) {
  const cid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
  if (!cid || !SAFE_CID_RE.test(cid)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  return withRequestLock(getRequestFilePath(cid, opts), () => {
    const cur = readAutoCompactRequest(cid, opts);
    if (!cur || !isRequestActive(cur, now)) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (requestId && cur.id && cur.id !== requestId) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (opts.skipQuietCheck !== true) {
      const prefs = loadStudioPrefsForQuiet(opts);
      const qb = classifyQuietBoundary(cid, prefs, {
        conversationsDir: opts.conversationsDir,
        summariesDbPath: opts.summariesDbPath,
        requireDb: Boolean(opts.requireDb),
        now,
      });
      if (!qb.quiet) {
        if (qb.reason === 'already_compacted') {
          writeAutoCompactRequest(cid, { ...cur, dismissed: true, dismissedAt: now }, opts);
        } else if (String(cur.blockedReason || '') !== qb.reason) {
          writeAutoCompactRequest(cid, { ...cur, blockedReason: qb.reason }, opts);
        }
        return { ok: true, cascadeId: cid, matched: false, blocked: true, blockedReason: qb.reason };
      }
    }
    const claimToken = crypto.randomBytes(12).toString('hex');
    writeAutoCompactRequest(
      cid,
      {
        ...cur,
        claimToken,
        claimedAt: now,
        claimExpiresAt: now + AUTO_COMPACT_LEASE_TTL_MS,
      },
      opts
    );
    return { ok: true, cascadeId: cid, matched: true, claimToken };
  }, { now });
}

export function commitAutoCompactRequest(payload = {}, opts = {}) {
  const cid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
  const claimToken = typeof payload?.claimToken === 'string' ? payload.claimToken.trim() : '';
  if (!cid || !SAFE_CID_RE.test(cid)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  return withRequestLock(getRequestFilePath(cid, opts), () => {
    const cur = readAutoCompactRequest(cid, opts);
    if (!cur || cur.consumed === true || cur.dismissed === true) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (requestId && cur.id && cur.id !== requestId) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (!claimToken || !cur.claimToken || cur.claimToken !== claimToken) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    const cpCount = readValidCheckpointCount(cid, opts);
    const hasDbCp = cpCount !== null && cpCount >= 0;
    const nextAutoCount = Number(cur.autoCount || 0) + 1;
    const next = {
      ...cur,
      consumed: true,
      consumedAt: now,
      lastCommittedAt: now,
      prevCommittedGenIdx: Number(cur.lastCommittedGenIdx || 0),
      lastCommittedGenIdx: Number(cur.genIdx || 0),
      autoCount: nextAutoCount,
      preCommitCpCount: hasDbCp ? cpCount : Number(cur.preCommitCpCount || 0),
      verified: hasDbCp ? false : true,
      verifyDeadlineAt: hasDbCp ? now + AUTO_COMPACT_VERIFY_TIMEOUT_MS : 0,
      blockedReason: '',
    };
    delete next.claimToken;
    delete next.claimedAt;
    delete next.claimExpiresAt;
    writeAutoCompactRequest(cid, next, opts);
    return { ok: true, cascadeId: cid, matched: true, autoCount: nextAutoCount };
  }, { now });
}

/**
 * Verifies that a dispatched/committed compaction actually produced a new `step_type = 23`
 * checkpoint in `<cid>.db` within `AUTO_COMPACT_VERIFY_TIMEOUT_MS`. Rolls back `autoCount`
 * and applies `backoffUntil` when unconfirmed.
 */
export function verifyCommittedCompaction(cid, opts = {}) {
  const safeCid = typeof cid === 'string' ? cid.trim() : '';
  if (!SAFE_CID_RE.test(safeCid)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  return withRequestLock(getRequestFilePath(safeCid, opts), () => {
    const cur = readAutoCompactRequest(safeCid, opts);
    if (!cur || cur.consumed !== true || cur.verified !== false) {
      return { ok: true, cascadeId: safeCid, status: 'skipped' };
    }
    const nowCpCount = readValidCheckpointCount(safeCid, opts);
    if (nowCpCount !== null && nowCpCount >= 0 && nowCpCount > Number(cur.preCommitCpCount || 0)) {
      const next = { ...cur, verified: true, verifiedAt: now };
      writeAutoCompactRequest(safeCid, next, opts);
      return { ok: true, cascadeId: safeCid, status: 'verified', checkpointCount: nowCpCount };
    }
    if (Number(cur.verifyDeadlineAt || 0) > 0 && now >= Number(cur.verifyDeadlineAt)) {
      const rolledBack = Math.max(0, Number(cur.autoCount || 1) - 1);
      const next = {
        ...cur,
        autoCount: rolledBack,
        verified: 'unconfirmed',
        verifiedAt: now,
        lastCommittedGenIdx: Number(cur.prevCommittedGenIdx || 0),
        backoffUntil: now + AUTO_COMPACT_UNCONFIRMED_BACKOFF_MS,
      };
      writeAutoCompactRequest(safeCid, next, opts);
      return { ok: true, cascadeId: safeCid, status: 'unconfirmed', autoCount: rolledBack };
    }
    return { ok: true, cascadeId: safeCid, status: 'pending' };
  }, { now });
}

/** Updates `blockedReason` on an unconsumed/undismissed request only when changed. */
export function updateAutoCompactBlockedReason(cid, requestId, blockedReason, opts = {}) {
  const safeCid = typeof cid === 'string' ? cid.trim() : '';
  if (!SAFE_CID_RE.test(safeCid)) return false;
  const nextReason = String(blockedReason || '').trim();
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  return withRequestLock(getRequestFilePath(safeCid, opts), () => {
    const cur = readAutoCompactRequest(safeCid, opts);
    if (!cur || cur.consumed === true || cur.dismissed === true) return false;
    if (requestId && cur.id && cur.id !== requestId) return false;
    if (String(cur.blockedReason || '') === nextReason) return false;
    writeAutoCompactRequest(safeCid, { ...cur, blockedReason: nextReason }, opts);
    return true;
  }, { now });
}

/** Lists active pending requests AND recently committed requests awaiting checkpoint verification. */
export function listPendingAutoCompactRequests(opts = {}) {
  const dir = getRequestsDir(opts);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const pending = [];
  const unverified = [];
  try {
    if (!dir || !fs.existsSync(dir)) return { pending, unverified };
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const cid = ent.name.slice(0, -'.json'.length);
      if (!SAFE_CID_RE.test(cid)) continue;
      const entry = readAutoCompactRequest(cid, opts);
      if (!entry) continue;
      if (isRequestActive(entry, now)) {
        pending.push(entry);
      } else if (entry.consumed === true && entry.verified === false) {
        unverified.push(entry);
      }
    }
  } catch {}
  pending.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
  return { pending, unverified };
}

export function releaseAutoCompactRequest(payload = {}, opts = {}) {
  const cid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
  const claimToken = typeof payload?.claimToken === 'string' ? payload.claimToken.trim() : '';
  if (!cid || !SAFE_CID_RE.test(cid)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }
  return withRequestLock(getRequestFilePath(cid, opts), () => {
    const cur = readAutoCompactRequest(cid, opts);
    if (!cur || cur.consumed === true || cur.dismissed === true) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (requestId && cur.id && cur.id !== requestId) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (!claimToken || !cur.claimToken || cur.claimToken !== claimToken) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    const next = { ...cur };
    delete next.claimToken;
    delete next.claimedAt;
    delete next.claimExpiresAt;
    writeAutoCompactRequest(cid, next, opts);
    return { ok: true, cascadeId: cid, matched: true };
  });
}

export function dismissAutoCompactRequest(payload = {}, opts = {}) {
  const cid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
  if (!cid || !SAFE_CID_RE.test(cid)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  return withRequestLock(getRequestFilePath(cid, opts), () => {
    const cur = readAutoCompactRequest(cid, opts);
    if (!cur) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    if (requestId && cur.id && cur.id !== requestId) {
      return { ok: true, cascadeId: cid, matched: false };
    }
    const next = {
      ...cur,
      dismissed: true,
      dismissedAt: now,
    };
    delete next.claimToken;
    delete next.claimedAt;
    delete next.claimExpiresAt;
    writeAutoCompactRequest(cid, next, opts);
    return { ok: true, cascadeId: cid, matched: true };
  }, { now });
}

function decodeToolNameFromStepPayload(buf) {
  try {
    const top = parseProtoMap(buf);
    const body = top.get(5);
    if (!(body instanceof Uint8Array)) return '';
    const f5 = parseProtoMap(body);
    const tool = f5.get(4);
    if (!(tool instanceof Uint8Array)) return '';
    const f4 = parseProtoMap(tool);
    return readUtf8(f4.get(2)).trim();
  } catch {
    return '';
  }
}

/**
 * Verifies against recent local conversation DBs that `step_type = 132` rows
 * still carry a decodable tool name in protobuf field `5 -> 4 -> 2`.
 */
export function verifyLiveScheduleStepDecoder(
  conversationsDir = path.join(os.homedir(), '.gemini', 'antigravity', 'conversations')
) {
  if (!DatabaseSync || !conversationsDir || !fs.existsSync(conversationsDir)) {
    return { status: 'no_samples', checkedRows: 0, decodedOk: 0, scheduleRows: 0 };
  }
  let candidates = [];
  try {
    candidates = fs
      .readdirSync(conversationsDir)
      .filter((name) => DB_FILE_RE.test(name))
      .map((name) => {
        const full = path.join(conversationsDir, name);
        const st = fs.statSync(full, { throwIfNoEntry: false });
        return st ? { full, mtimeMs: st.mtimeMs } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 5);
  } catch {
    return { status: 'no_samples', checkedRows: 0, decodedOk: 0, scheduleRows: 0 };
  }

  let checkedRows = 0;
  let decodedOk = 0;
  let scheduleRows = 0;
  for (const item of candidates) {
    if (checkedRows >= 10) break;
    let db = null;
    try {
      db = new DatabaseSync(item.full, { readOnly: true, timeout: 30 });
      const rows = db
        .prepare('SELECT step_payload FROM steps WHERE step_type = 132 AND step_payload IS NOT NULL ORDER BY idx DESC LIMIT 5')
        .all();
      for (const r of rows) {
        if (checkedRows >= 10) break;
        checkedRows += 1;
        const name = decodeToolNameFromStepPayload(r.step_payload);
        if (/^[a-z][a-z0-9_]{1,64}$/i.test(name)) {
          decodedOk += 1;
          if (name === 'schedule') scheduleRows += 1;
        }
      }
    } catch {
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }

  const status = checkedRows === 0 ? 'no_samples' : decodedOk > 0 ? 'verified' : 'unverified';
  return { status, checkedRows, decodedOk, scheduleRows };
}

export async function handleAutoCompactRpc(action, payload = {}, opts = {}) {
  switch (action) {
    case 'getAutoCompactStatus':
      return getAutoCompactStatus(payload, opts);
    case 'claimAutoCompactRequest':
      return claimAutoCompactRequest(payload, opts);
    case 'commitAutoCompactRequest':
      return commitAutoCompactRequest(payload, opts);
    case 'releaseAutoCompactRequest':
      return releaseAutoCompactRequest(payload, opts);
    case 'dismissAutoCompactRequest':
      return dismissAutoCompactRequest(payload, opts);
    case 'syncAutoCompactPlugin':
      return syncAutoCompactPlugin(payload, opts);
    default:
      return { ok: false, error: 'unknown_auto_compact_action' };
  }
}
