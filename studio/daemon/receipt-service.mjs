/**
 * AGY Studio v2.0 — Deterministic Evidence Receipts & Headless Worktree Landing Service
 *
 * Core principles:
 * - Zero LLM tokens, zero brittle CDP, zero NLP prose matching.
 * - Strict Invariant I12 (CoT privacy): never reads, stores, displays, or transmits `thinking` / `rawThinking`.
 * - Fail-closed Git execution (`execGitStrict`) with hook-sized timeouts & `index.lock` checks.
 * - SHA-pinned CAS landing (`merge-tree --write-tree` + SHA-pinned `merge --no-ff` / `merge --squash`
 *   + atomic `update-ref -d` branch cleanup) without ever bypassing repo hooks or running `git push`.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ANTIGRAVITY_BRAIN_DIR,
  HOME,
  NATIVE_PROJECTS_DIR,
  OPUS_GATE_PROPOSALS_DIR,
  STATE_DIR,
  UUID_RE,
  readJsonOrFallback,
} from '../../core/daemon/env.mjs';
import {
  hasInProgressGitOp,
  hasIndexLock,
  invalidateOverviewGitCache,
  parseNumstatPerFile,
  parseNumstatZ,
  parsePorcelainDirtyFiles,
} from '../../core/daemon/git-exec.mjs';
import { parseConversationMetrics } from '../../core/daemon/metrics-db.mjs';
import { resolveLocalProjectDir } from '../../core/daemon/projects.mjs';
import { readConversationListFromDisk } from '../../core/daemon/remote/disk-fallback.mjs';
import { isSensitiveRepoPath } from '../../core/daemon/remote/git-bridge.mjs';
import {
  CONV_WORKTREES_DIR,
  SAFE_CID_RE,
  collectAuthorizedWorktreeRootsAsync,
  invalidateWorktreeListCache,
  isAuthorizedProjectDir,
  listRepoWorktreesAsync,
  loadConversationWorktreeMap,
  removeRepoWorktreeAsync,
} from '../../core/daemon/worktrees.mjs';
import {
  ACTIVE_CID_TTL_MS,
  ensureNodeModulesExcludedIfNeededAsync,
  getProtectedBranchesForRepo,
  getRealPathPreserveCase,
  normalizePolicyKey,
  normalizeRealPath,
  resolveCommonGitDirAsync,
} from '../plugin/maga-git-workflow/lib/worktree-core.mjs';
import { auditTestDiffAntiCheat } from './test-anticheat.mjs';
import {
  MAX_RECEIPT_COMMANDS,
  analyzeShellCommand,
  escapeMdCell,
  evaluateVerificationState,
  formatRemoteSafePath,
  parseTranscriptEvidence,
  redactCommandText,
  sanitizeInline,
} from './receipt-transcript.mjs';

export { analyzeShellCommand, parseTranscriptEvidence, redactCommandText };

export const RECEIPT_SCHEMA_VERSION = 1;
export const RECEIPT_ACTIONS = new Set([
  'getEvidenceReceipt',
  'exportReceiptMarkdown',
  'landWorktreeFromReceipt',
]);

const SHA40_RE = /^[0-9a-f]{40}$/i;
const MAX_DIFF_FILES = 40;
const MAX_DIRTY_FILES = 60;
const READ_GIT_TIMEOUT_MS = 8_000;
const READ_GIT_MAX_BUFFER = 2 * 1024 * 1024;
const LAND_GIT_TIMEOUT_MS = 120_000;
const LAND_GIT_MAX_BUFFER = 4 * 1024 * 1024;
const OPUS_PROPOSAL_TTL_MS = 30 * 60 * 1000;

/**
 * Strict fail-closed Git execution returning exit code, stdout, stderr, and timeout flag.
 * Never silently swallows non-zero exit codes or buffer overflows.
 */
export function execGitStrict(
  absDir,
  args,
  {
    timeoutMs = READ_GIT_TIMEOUT_MS,
    maxBuffer = READ_GIT_MAX_BUFFER,
    optionalLocks = true,
    disableFsMonitor = true,
  } = {}
) {
  return new Promise((resolve) => {
    const gitArgs = ['-C', absDir];
    if (disableFsMonitor) gitArgs.push('-c', 'core.fsmonitor=false');
    gitArgs.push(...args);
    const env = optionalLocks ? { ...process.env, GIT_OPTIONAL_LOCKS: '0' } : { ...process.env };
    execFile(
      'git',
      gitArgs,
      {
        timeout: timeoutMs,
        maxBuffer,
        encoding: 'utf8',
        windowsHide: true,
        env,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({
            ok: true,
            code: 0,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
            timedOut: false,
            signal: null,
            bufferOverflow: false,
          });
          return;
        }
        const timedOut = Boolean(err.killed && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL'));
        const bufferOverflow = err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
        const code = typeof err.code === 'number' ? err.code : -1;
        resolve({
          ok: false,
          code,
          stdout: String(stdout || ''),
          stderr: String(stderr || err.message || ''),
          timedOut,
          signal: err.signal || null,
          bufferOverflow,
        });
      }
    );
  });
}

function readOpusReviewStamp(cid, transcript, { stateDir = STATE_DIR, proposalsDir, pluginDataDir, now = Date.now() } = {}) {
  const swarmReviews = Array.isArray(transcript?.swarmReviews) ? transcript.swarmReviews : [];
  const buildReviewHistory = (convState, fallbackEntry = null) => {
    const items = [];
    const seen = new Set();
    for (const sr of swarmReviews) {
      const reviewerName = sanitizeInline(sr?.model || sr?.workerName || '', 64);
      const ts = Number(sr?.ts || 0) || null;
      const key = `swarm:${reviewerName}:${sr?.stepIndex || 0}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push({
          kind: 'swarm',
          reviewer: reviewerName,
          workerName: sanitizeInline(sr?.workerName || '', 32),
          stepIndex: Number(sr?.stepIndex || 0),
          ts,
        });
      }
    }
    if (Array.isArray(convState?.reviewHistory)) {
      for (const h of convState.reviewHistory) {
        if (!h || typeof h !== 'object') continue;
        const kind = sanitizeInline(h.kind || 'review', 32);
        const reviewerName = sanitizeInline(h.reviewer || '', 64);
        const ts = Number(h.ts || h.auditedAt || 0) || null;
        const key = `${kind}:${reviewerName}:${ts || ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          items.push({
            kind,
            reviewer: reviewerName,
            verdict: sanitizeInline(h.verdict || h.status || '', 24),
            ts,
          });
        }
      }
    }
    if (items.length === 0 && fallbackEntry) {
      items.push(fallbackEntry);
    }
    return items.slice(-12);
  };

  const empty = {
    status: 'none',
    reviewer: '',
    kind: '',
    auditedAt: null,
    staleAfterEdit: false,
    pendingProposal: null,
    detail: '',
    history: [],
  };
  const cleanCid = typeof cid === 'string' ? cid.trim() : '';
  if (!cleanCid || !SAFE_CID_RE.test(cleanCid)) return empty;

  const pDir = proposalsDir || path.join(stateDir, 'opus-gate-proposals') || OPUS_GATE_PROPOSALS_DIR;
  const dDir = pluginDataDir || path.join(stateDir, 'opus-gate-data');
  const propFile = path.join(pDir, `${path.basename(cleanCid)}.json`);
  const convFile = path.join(dDir, `${path.basename(cleanCid)}.json`);

  const rawProp = readJsonOrFallback(propFile, null);
  const activeProp =
    rawProp &&
    typeof rawProp === 'object' &&
    rawProp.dismissed !== true &&
    now - Number(rawProp.ts || 0) < OPUS_PROPOSAL_TTL_MS
      ? rawProp
      : null;

  const convState = readJsonOrFallback(convFile, null);
  let convMtimeMs = 0;
  try {
    const st = fs.statSync(convFile, { throwIfNoEntry: false });
    if (st?.isFile()) convMtimeMs = Math.floor(st.mtimeMs);
  } catch {}

  const lastSwarm = swarmReviews.length > 0 ? swarmReviews[swarmReviews.length - 1] : null;
  const lastEdit =
    Array.isArray(transcript?.edits) && transcript.edits.length > 0
      ? transcript.edits[transcript.edits.length - 1]
      : null;

  const hasAuditedBaseline = Boolean(
    convState &&
      typeof convState === 'object' &&
      (convState.lastAuditedLandingHash ||
        Number(convState.lastAuditedStopFiles || 0) > 0 ||
        convState.lastAuditedRiskHash ||
        convState.lastAuditedPlanHash)
  );

  const auditedAt = hasAuditedBaseline
    ? Number(convState?.lastAuditedAt || lastSwarm?.ts || convMtimeMs || 0) || null
    : lastSwarm?.ts || null;

  const reviewer = String(
    activeProp?.recommendedModelId ||
      convState?.lastReviewerModel ||
      lastSwarm?.model ||
      (hasAuditedBaseline ? 'opus-gate' : '')
  );

  const pendingProposal = activeProp
    ? {
        kind: sanitizeInline(activeProp.kind || 'review', 32),
        reason: sanitizeInline(activeProp.reason || '', 180),
        ts: Number(activeProp.ts || 0),
      }
    : null;

  if (pendingProposal) {
    return {
      status: 'pending',
      reviewer,
      kind: pendingProposal.kind,
      auditedAt,
      staleAfterEdit: true,
      pendingProposal,
      detail: pendingProposal.reason || `Pending ${pendingProposal.kind} review`,
      history: buildReviewHistory(convState),
    };
  }

  if (hasAuditedBaseline || lastSwarm) {
    const rawVerdict = String(convState?.lastVerdict || '').trim().toUpperCase();
    let status = 'audited';
    if (rawVerdict === 'APPROVE' || rawVerdict === 'APPROVED') status = 'approved';
    else if (rawVerdict === 'REVISE' || rawVerdict === 'REVISED') status = 'revised';
    else if (rawVerdict === 'HOLD') status = 'hold';

    const staleAfterEdit = Boolean(
      lastEdit &&
        ((lastSwarm && lastEdit.stepIndex > lastSwarm.stepIndex) ||
          (auditedAt && lastEdit.ts > auditedAt + 1500))
    );
    const kind =
      convState?.lastAuditedLandingHash || Number(convState?.lastAuditedStopFiles || 0) > 0
        ? 'stop'
        : convState?.lastAuditedRiskHash
          ? 'risk'
          : convState?.lastAuditedPlanHash
            ? 'plan'
            : 'review';
    return {
      status,
      reviewer,
      kind,
      auditedAt,
      staleAfterEdit,
      pendingProposal: null,
      detail: hasAuditedBaseline ? `Audited (${kind})` : `Reviewed by ${reviewer}`,
      history: buildReviewHistory(convState, { kind, reviewer, verdict: status, ts: auditedAt }),
    };
  }

  return { ...empty, history: buildReviewHistory(convState) };
}

function readCostSnapshot(cid, { conversationsDir, parseMetricsFn = parseConversationMetrics } = {}) {
  const empty = {
    available: false,
    self: {
      turns: 0,
      calls: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      sessionCacheRate: 0,
    },
    withDescendants: {
      childCount: 0,
      childCalls: 0,
      childTotalTokens: 0,
      combinedTotalTokens: 0,
    },
    compactionCount: 0,
  };
  const cleanCid = typeof cid === 'string' ? cid.trim() : '';
  if (!cleanCid || !UUID_RE.test(cleanCid)) return empty;
  const convDir = conversationsDir || path.join(HOME, '.gemini', 'antigravity', 'conversations');
  try {
    const res = parseMetricsFn(cleanCid, convDir);
    if (!res || !res.hasData || !res.metrics) return empty;
    const m = res.metrics;
    const s = res.stats || {};
    const inputTokens = Number(m.totalIn || 0);
    const cacheReadTokens = Number(m.totalCache || 0);
    const outputTokens = Number(m.totalOut || 0);
    const selfTotal = inputTokens + cacheReadTokens + outputTokens;
    const childTotal = Number(m.childIn || 0) + Number(m.childCache || 0) + Number(m.childOut || 0);
    return {
      available: true,
      self: {
        turns: Number(s.turns || 0),
        calls: Number(s.calls || 0),
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalTokens: selfTotal,
        sessionCacheRate: Number(m.sessionCacheRate || 0),
      },
      withDescendants: {
        childCount: Number(m.childCount || 0),
        childCalls: Number(m.childCalls || 0),
        childTotalTokens: childTotal,
        combinedTotalTokens: selfTotal + childTotal,
      },
      compactionCount: Number(m.compactionCount || s.compactions || 0),
    };
  } catch {
    return empty;
  }
}

async function detectProtectedMainPreCommitHookAsync(mainReal, commonDir, gitExec) {
  try {
    const cfg = await gitExec(mainReal, ['config', '--get', 'core.hooksPath'], { timeoutMs: 2000 });
    const hooksDir =
      cfg.ok && cfg.stdout.trim()
        ? path.resolve(mainReal, cfg.stdout.trim())
        : path.join(commonDir || path.join(mainReal, '.git'), 'hooks');
    const preCommitPath = path.join(hooksDir, 'pre-commit');
    if (!fs.existsSync(preCommitPath)) return false;
    const body = fs.readFileSync(preCommitPath, 'utf8').slice(0, 8192);
    return body.includes('MERGE_HEAD') && /\bmain\|master\b|\bmain\b/.test(body);
  } catch {
    return false;
  }
}

async function resolveTargetRepoAndWorktreeAsync(
  { cid = '', repoRoot = '', worktreePath = '', dirPath = '' } = {},
  opts = {}
) {
  const allowUnregistered = opts.allowUnregistered === true;
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };

  let candRepo = resolveLocalProjectDir(repoRoot || dirPath);
  let candWt = resolveLocalProjectDir(worktreePath);

  if (!candRepo && !candWt && cid && SAFE_CID_RE.test(cid)) {
    const convMap = loadConversationWorktreeMap({ convWtDir: authOpts.convWtDir });
    const rec = convMap.entries?.[cid] || null;
    if (rec) {
      if (rec.worktreePath) candWt = resolveLocalProjectDir(rec.worktreePath);
      if (rec.repoRoot) candRepo = resolveLocalProjectDir(rec.repoRoot);
    }
  }

  const probeDir = candWt || candRepo;
  if (!probeDir) return { ok: true, hasRepo: false };

  const gitCtx = await resolveCommonGitDirAsync(probeDir);
  if (!gitCtx) return { ok: true, hasRepo: false };

  const mainRootReal = getRealPathPreserveCase(gitCtx.mainRoot || gitCtx.topLevel);
  if (!allowUnregistered) {
    let authorized =
      isAuthorizedProjectDir(mainRootReal, authOpts) || isAuthorizedProjectDir(gitCtx.topLevel, authOpts);
    if (!authorized) {
      const wtRoots = Array.isArray(opts.authorizedWorktreeRoots)
        ? opts.authorizedWorktreeRoots
        : await collectAuthorizedWorktreeRootsAsync('', authOpts);
      const normTop = normalizeRealPath(gitCtx.topLevel);
      authorized = wtRoots.some((r) => normalizeRealPath(r) === normTop);
    }
    if (!authorized) return { ok: false, error: 'unregistered_project_dir' };
  }

  const listRes = await listRepoWorktreesAsync(mainRootReal, {
    force: Boolean(opts.force),
    includeStats: false,
    convWtDir: authOpts.convWtDir,
  });
  if (!listRes.ok || !Array.isArray(listRes.worktrees) || listRes.worktrees.length === 0) {
    return { ok: true, hasRepo: false };
  }

  const mainEntry = listRes.worktrees.find((w) => w.isMain) || listRes.worktrees[0];
  const targetNorm = normalizeRealPath(candWt || gitCtx.topLevel);
  const targetEntry =
    listRes.worktrees.find((w) => !w.prunable && normalizeRealPath(w.realPath) === targetNorm) || mainEntry;

  return {
    ok: true,
    hasRepo: true,
    mainEntry,
    targetEntry,
    worktrees: listRes.worktrees,
    baseBranch: listRes.baseBranch || mainEntry.branch || 'main',
    commonDir: gitCtx.commonDir,
  };
}

async function readGitEvidenceSnapshotAsync(resolved, gitExec) {
  const mainReal = getRealPathPreserveCase(resolved.mainEntry.realPath);
  const targetReal = getRealPathPreserveCase(resolved.targetEntry.realPath);
  const isLinkedWorktree = normalizeRealPath(mainReal) !== normalizeRealPath(targetReal);
  const baseBranch = resolved.baseBranch || 'main';
  const branch = resolved.targetEntry.branch || (resolved.targetEntry.detached ? 'HEAD' : '');
  const detached = Boolean(resolved.targetEntry.detached || !resolved.targetEntry.branch);

  const [headRes, headTsRes, porcelainRes, headNumstatRes, mainPorcelainRes, hasPreCommitMainGuard] = await Promise.all([
    gitExec(targetReal, ['rev-parse', 'HEAD']),
    gitExec(targetReal, ['show', '-s', '--format=%ct', 'HEAD']),
    gitExec(targetReal, ['status', '--porcelain=v1', '-z']),
    gitExec(targetReal, ['diff', 'HEAD', '--numstat', '-z']),
    isLinkedWorktree ? gitExec(mainReal, ['status', '--porcelain=v1', '-z']) : Promise.resolve(null),
    detectProtectedMainPreCommitHookAsync(mainReal, resolved.commonDir, gitExec),
  ]);

  const headSha = headRes.ok && SHA40_RE.test(headRes.stdout.trim()) ? headRes.stdout.trim() : '';
  const headShortSha = headSha ? headSha.slice(0, 7) : '';
  const rawHeadEpoch = headTsRes?.ok ? Number.parseInt(headTsRes.stdout.trim(), 10) : 0;
  const headCommitTs = Number.isFinite(rawHeadEpoch) && rawHeadEpoch > 0 ? rawHeadEpoch * 1000 : 0;

  const statusFailed = !porcelainRes.ok;
  let dirtyFiles = [];
  let dirtyCount = 0;
  if (!statusFailed) {
    dirtyCount = porcelainRes.stdout.split('\0').filter(Boolean).length;
    const numstatMap = headNumstatRes.ok ? parseNumstatPerFile(headNumstatRes.stdout) : new Map();
    dirtyFiles = parsePorcelainDirtyFiles(porcelainRes.stdout, numstatMap)
      .slice(0, MAX_DIRTY_FILES)
      .map((f) => ({
        path: f.path,
        status: f.status,
        added: Number(f.added || 0),
        deleted: Number(f.deleted || 0),
        ...(isSensitiveRepoPath(f.path) ? { sensitive: true } : {}),
      }));
  }

  let mainDirtyCount = 0;
  let mainStatusFailed = false;
  if (isLinkedWorktree) {
    if (!mainPorcelainRes || !mainPorcelainRes.ok) mainStatusFailed = true;
    else mainDirtyCount = mainPorcelainRes.stdout.split('\0').filter(Boolean).length;
  } else {
    mainDirtyCount = dirtyCount;
    mainStatusFailed = statusFailed;
  }

  let ahead = 0;
  let behind = 0;
  let committedEntries = [];
  let combinedEntries = [];
  let mergeBaseSha = '';

  const baseRef = `refs/heads/${baseBranch}`;
  const baseValidRes = await gitExec(targetReal, ['rev-parse', '--verify', '--quiet', baseRef]);
  if (headSha && baseValidRes.ok && SHA40_RE.test(baseValidRes.stdout.trim())) {
    const baseSha = baseValidRes.stdout.trim();
    const [abRes, mbRes] = await Promise.all([
      gitExec(targetReal, ['rev-list', '--left-right', '--count', `${baseSha}...${headSha}`]),
      gitExec(targetReal, ['merge-base', baseSha, headSha]),
    ]);
    if (abRes.ok) {
      const parts = abRes.stdout.trim().split(/\s+/);
      const b = Number.parseInt(parts[0], 10);
      const a = Number.parseInt(parts[1], 10);
      if (Number.isFinite(b)) behind = b;
      if (Number.isFinite(a)) ahead = a;
    }
    if (mbRes.ok && SHA40_RE.test(mbRes.stdout.trim())) mergeBaseSha = mbRes.stdout.trim();

    if (ahead > 0 && mergeBaseSha) {
      const committedRes = await gitExec(targetReal, ['diff', '--numstat', '-z', mergeBaseSha, headSha]);
      if (committedRes.ok) committedEntries = parseNumstatZ(committedRes.stdout);
    }
    if (mergeBaseSha && (ahead > 0 || dirtyCount > 0)) {
      const totalRes = await gitExec(targetReal, ['diff', '--numstat', '-z', mergeBaseSha]);
      if (totalRes.ok) combinedEntries = parseNumstatZ(totalRes.stdout);
    }
  } else if (headNumstatRes.ok) {
    combinedEntries = parseNumstatZ(headNumstatRes.stdout);
  }

  const byPath = new Map();
  for (const e of combinedEntries) {
    byPath.set(e.path, {
      path: e.path,
      added: Number(e.added || 0),
      deleted: Number(e.deleted || 0),
      ...(isSensitiveRepoPath(e.path) ? { sensitive: true } : {}),
    });
  }
  for (const d of dirtyFiles) {
    if (!byPath.has(d.path)) {
      byPath.set(d.path, {
        path: d.path,
        added: Number(d.added || 0),
        deleted: Number(d.deleted || 0),
        ...(d.sensitive ? { sensitive: true } : {}),
      });
    }
  }

  const allDiffFiles = Array.from(byPath.values());
  let added = 0;
  let deleted = 0;
  for (const f of allDiffFiles) {
    added += f.added;
    deleted += f.deleted;
  }
  let committedAdded = 0;
  let committedDeleted = 0;
  for (const f of committedEntries) {
    committedAdded += Number(f.added || 0);
    committedDeleted += Number(f.deleted || 0);
  }

  const scope =
    ahead > 0 && dirtyCount > 0
      ? 'branch_and_worktree'
      : ahead > 0
        ? 'branch_only'
        : dirtyCount > 0
          ? 'worktree_only'
          : 'none';

  const landReasons = [];
  if (!isLinkedWorktree) landReasons.push('not_linked_worktree');
  if (detached) landReasons.push('detached_head');
  if (resolved.targetEntry.isProtected) landReasons.push('protected_branch');
  if (!detached && branch === baseBranch) landReasons.push('same_branch');
  if (statusFailed) landReasons.push('git_status_failed');
  else if (dirtyCount > 0) landReasons.push('worktree_dirty');
  if (mainStatusFailed) landReasons.push('main_git_status_failed');
  else if (isLinkedWorktree && mainDirtyCount > 0) landReasons.push('main_worktree_dirty');
  if (ahead <= 0) landReasons.push('nothing_to_land');
  if (resolved.mainEntry.detached || !resolved.mainEntry.branch) landReasons.push('main_detached_head');

  let antiCheat = {
    available: false,
    passed: true,
    testFilesTouched: 0,
    assertionsAdded: 0,
    assertionsRemoved: 0,
    violations: [],
  };
  if (allDiffFiles.length > 0 && (mergeBaseSha || dirtyCount > 0)) {
    const diffBase = mergeBaseSha || 'HEAD';
    const acRes = await gitExec(
      targetReal,
      ['-c', 'core.quotePath=false', 'diff', '--unified=1', '--no-color', '-M', diffBase],
      { timeoutMs: 4_000, maxBuffer: 2 * 1024 * 1024 }
    );
    if (acRes?.ok && !acRes.timedOut && !acRes.bufferOverflow) {
      const ac = auditTestDiffAntiCheat(acRes.stdout);
      antiCheat = {
        available: true,
        passed: ac.passed,
        testFilesTouched: Number(ac.stats?.testFilesTouched || 0),
        assertionsAdded: Number(ac.stats?.assertionsAdded || 0),
        assertionsRemoved: Number(ac.stats?.assertionsRemoved || 0),
        violations: (Array.isArray(ac.violations) ? ac.violations : []).slice(0, 8).map((v) => ({
          code: String(v.code || ''),
          file: sanitizeInline(v.file || '', 180),
          detail: sanitizeInline(v.detail || '', 220),
        })),
      };
    }
  }

  return {
    repoRoot: mainReal,
    worktreePath: targetReal,
    isLinkedWorktree,
    branch,
    detached,
    baseBranch,
    headSha,
    headShortSha,
    headCommitTs,
    ahead,
    behind,
    dirtyFiles,
    dirtyCount,
    statusFailed,
    diffStat: {
      scope,
      filesChanged: allDiffFiles.length,
      added,
      deleted,
      files: allDiffFiles.slice(0, MAX_DIFF_FILES),
      committedFilesChanged: committedEntries.length,
      committedAdded,
      committedDeleted,
    },
    antiCheat,
    landEligibility: {
      canLand: landReasons.length === 0,
      reasons: landReasons,
      recommendedMode: hasPreCommitMainGuard ? 'merge' : 'squash',
      hasPreCommitMainGuard,
    },
  };
}

function computeReceiptFingerprint(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex').slice(0, 16);
}

/**
 * Builds a canonical `ReceiptV1` object strictly from deterministic local ground truth.
 */
export async function buildEvidenceReceipt(
  { cid = '', repoRoot = '', worktreePath = '', dirPath = '', parentCid = null, raceGroupId = null, force = false } = {},
  opts = {}
) {
  const cleanCid = typeof cid === 'string' ? cid.trim() : '';
  if (cleanCid && !SAFE_CID_RE.test(cleanCid)) {
    return { ok: false, error: 'invalid_cascade_id' };
  }

  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const gitExec = opts.execGit || execGitStrict;
  const resolved = await resolveTargetRepoAndWorktreeAsync(
    { cid: cleanCid, repoRoot, worktreePath, dirPath },
    { ...opts, force }
  );
  if (!resolved.ok) {
    return { ok: false, error: resolved.error || 'unregistered_project_dir' };
  }

  const gitSnap = resolved.hasRepo
    ? await readGitEvidenceSnapshotAsync(resolved, gitExec)
    : {
        repoRoot: '',
        worktreePath: '',
        isLinkedWorktree: false,
        branch: '',
        detached: false,
        baseBranch: '',
        headSha: '',
        headShortSha: '',
        ahead: 0,
        behind: 0,
        dirtyFiles: [],
        dirtyCount: 0,
        statusFailed: false,
        diffStat: {
          scope: 'none',
          filesChanged: 0,
          added: 0,
          deleted: 0,
          files: [],
          committedFilesChanged: 0,
          committedAdded: 0,
          committedDeleted: 0,
        },
        landEligibility: {
          canLand: false,
          reasons: ['no_git_repo'],
          recommendedMode: 'merge',
          hasPreCommitMainGuard: false,
        },
        antiCheat: {
          available: false,
          passed: true,
          testFilesTouched: 0,
          assertionsAdded: 0,
          assertionsRemoved: 0,
          violations: [],
        },
      };

  const transcript = parseTranscriptEvidence(cleanCid, {
    brainDir: opts.brainDir || ANTIGRAVITY_BRAIN_DIR,
    worktreePath: gitSnap.worktreePath,
    repoRoot: gitSnap.repoRoot,
    homeDir: opts.homeDir || HOME,
    platform: opts.platform || process.platform,
  });

  const verification = evaluateVerificationState(transcript, {
    worktreePath: gitSnap.worktreePath,
    dirtyFiles: gitSnap.dirtyFiles,
    checkDiskMtime: opts.checkDiskMtime !== false,
  });

  const costSnap = readCostSnapshot(cleanCid, {
    conversationsDir: opts.conversationsDir,
    parseMetricsFn: opts.parseConversationMetrics || parseConversationMetrics,
  });

  const reviewVerdict = readOpusReviewStamp(cleanCid, transcript, {
    stateDir: opts.stateDir || STATE_DIR,
    proposalsDir: opts.proposalsDir,
    pluginDataDir: opts.pluginDataDir,
    now,
  });

  const antiCheat = gitSnap.antiCheat || {
    available: false,
    passed: true,
    testFilesTouched: 0,
    assertionsAdded: 0,
    assertionsRemoved: 0,
    violations: [],
  };
  const warnings = Array.isArray(verification.warnings) ? [...verification.warnings] : [];
  if (antiCheat.available && !antiCheat.passed && !warnings.includes('anti_cheat_violations')) {
    warnings.push('anti_cheat_violations');
  }

  const compactionGen = Math.max(Number(costSnap.compactionCount || 0), Number(transcript.checkpointCount || 0));
  const cost = { available: costSnap.available, self: costSnap.self, withDescendants: costSnap.withDescendants };

  const fingerprint = computeReceiptFingerprint({
    schema: RECEIPT_SCHEMA_VERSION,
    cid: cleanCid,
    headSha: gitSnap.headSha,
    branch: gitSnap.branch,
    baseBranch: gitSnap.baseBranch,
    ahead: gitSnap.ahead,
    behind: gitSnap.behind,
    dirty: gitSnap.dirtyFiles.map((f) => `${f.status}:${f.path}:${f.added}:${f.deleted}`).sort(),
    verificationState: verification.verificationState,
    lastTestStepIndex: verification.commandStats.lastTestStepIndex,
    lastEditStepIndex: verification.commandStats.lastEditStepIndex,
    transcriptBytes: transcript.transcriptBytes,
    reviewStatus: reviewVerdict.status,
    antiCheatPassed: antiCheat.available ? antiCheat.passed : null,
    compactionGen,
  });

  const summary = {
    branch: gitSnap.branch,
    baseBranch: gitSnap.baseBranch,
    headShortSha: gitSnap.headShortSha,
    ahead: gitSnap.ahead,
    behind: gitSnap.behind,
    dirtyCount: gitSnap.dirtyCount,
    filesChanged: gitSnap.diffStat.filesChanged,
    added: gitSnap.diffStat.added,
    deleted: gitSnap.diffStat.deleted,
    verificationState: verification.verificationState,
    editedAfterLastTest: verification.editedAfterLastTest,
    reviewStatus: reviewVerdict.status,
    antiCheatPassed: antiCheat.available ? antiCheat.passed : null,
    compactionGen,
    totalTokens: cost.self.totalTokens,
    canLand: gitSnap.landEligibility.canLand,
  };

  return {
    ok: true,
    schema: RECEIPT_SCHEMA_VERSION,
    fingerprint,
    cid: cleanCid,
    parentCid: typeof parentCid === 'string' && SAFE_CID_RE.test(parentCid.trim()) ? parentCid.trim() : null,
    raceGroupId: typeof raceGroupId === 'string' && raceGroupId.trim() ? sanitizeInline(raceGroupId, 64) : null,
    repoRoot: gitSnap.repoRoot,
    worktreePath: gitSnap.worktreePath,
    isLinkedWorktree: gitSnap.isLinkedWorktree,
    branch: gitSnap.branch,
    detached: gitSnap.detached,
    baseBranch: gitSnap.baseBranch,
    headSha: gitSnap.headSha,
    headShortSha: gitSnap.headShortSha,
    headCommitTs: Number(gitSnap.headCommitTs || 0),
    ahead: gitSnap.ahead,
    behind: gitSnap.behind,
    dirtyFiles: gitSnap.dirtyFiles,
    dirtyCount: gitSnap.dirtyCount,
    diffStat: gitSnap.diffStat,
    commands: verification.commands,
    commandStats: verification.commandStats,
    verificationState: verification.verificationState,
    editedAfterLastTest: verification.editedAfterLastTest,
    verificationReasons: verification.verificationReasons,
    warnings,
    antiCheat,
    ...(verification.diskMtimeWarningFiles.length > 0
      ? { diskMtimeWarningFiles: verification.diskMtimeWarningFiles }
      : {}),
    cost,
    executionModel: sanitizeInline(transcript?.executionModel || '', 96),
    reviewVerdict,
    compactionGen,
    landEligibility: gitSnap.landEligibility,
    summary,
    generatedAt: now,
  };
}

/**
 * Strips absolute host filesystem paths and enforces strict read-only sanitization for Remote clients.
 * Zero thinking/CoT fields can ever pass through this explicit allowlist projection.
 */
export function sanitizeReceiptForRemote(receipt, { homeDir = HOME } = {}) {
  if (!receipt || typeof receipt !== 'object' || receipt.ok !== true) {
    return { ok: false, error: receipt?.error || 'receipt_unavailable' };
  }
  const repoName = receipt.repoRoot ? path.basename(receipt.repoRoot.replace(/\\/g, '/')) : '';
  const worktreeName = receipt.worktreePath
    ? receipt.isLinkedWorktree
      ? path.basename(receipt.worktreePath.replace(/\\/g, '/'))
      : 'main'
    : '';

  const redactFileEntry = (f) => {
    const sensitive = Boolean(f?.sensitive || isSensitiveRepoPath(f?.path || ''));
    return {
      path: sensitive ? `[sensitive:${path.basename(String(f?.path || ''))}]` : String(f?.path || ''),
      ...(f?.status ? { status: String(f.status) } : {}),
      added: Number(f?.added || 0),
      deleted: Number(f?.deleted || 0),
      ...(sensitive ? { sensitive: true } : {}),
    };
  };

  return {
    ok: true,
    schema: RECEIPT_SCHEMA_VERSION,
    fingerprint: String(receipt.fingerprint || ''),
    cid: String(receipt.cid || ''),
    parentCid: receipt.parentCid || null,
    raceGroupId: receipt.raceGroupId || null,
    repoName,
    worktreeName,
    repoRoot: formatRemoteSafePath(receipt.repoRoot, homeDir),
    worktreePath: formatRemoteSafePath(receipt.worktreePath, homeDir),
    isLinkedWorktree: Boolean(receipt.isLinkedWorktree),
    branch: String(receipt.branch || ''),
    detached: Boolean(receipt.detached),
    baseBranch: String(receipt.baseBranch || ''),
    headSha: String(receipt.headSha || ''),
    headShortSha: String(receipt.headShortSha || ''),
    ahead: Number(receipt.ahead || 0),
    behind: Number(receipt.behind || 0),
    dirtyCount: Number(receipt.dirtyCount || 0),
    dirtyFiles: (Array.isArray(receipt.dirtyFiles) ? receipt.dirtyFiles : []).slice(0, MAX_DIRTY_FILES).map(redactFileEntry),
    diffStat: {
      scope: String(receipt.diffStat?.scope || 'none'),
      filesChanged: Number(receipt.diffStat?.filesChanged || 0),
      added: Number(receipt.diffStat?.added || 0),
      deleted: Number(receipt.diffStat?.deleted || 0),
      committedFilesChanged: Number(receipt.diffStat?.committedFilesChanged || 0),
      committedAdded: Number(receipt.diffStat?.committedAdded || 0),
      committedDeleted: Number(receipt.diffStat?.committedDeleted || 0),
      files: (Array.isArray(receipt.diffStat?.files) ? receipt.diffStat.files : []).slice(0, MAX_DIFF_FILES).map(redactFileEntry),
    },
    commands: (Array.isArray(receipt.commands) ? receipt.commands : []).slice(-MAX_RECEIPT_COMMANDS).map((c) => ({
      stepIndex: Number(c.stepIndex || 0),
      command: redactCommandText(c.command, 200),
      exitCode: c.exitCode === null || c.exitCode === undefined ? null : Number(c.exitCode),
      status: String(c.status || 'unknown'),
      isTestCommand: Boolean(c.isTestCommand),
      scopedToWorktree: c.scopedToWorktree !== false,
      ...(c.maskedExitCode ? { maskedExitCode: true, maskedReason: String(c.maskedReason || '') } : {}),
      startedAt: Number(c.startedAt || 0),
      completedAt: Number(c.completedAt || 0),
      durationMs: c.durationMs === null || c.durationMs === undefined ? null : Number(c.durationMs),
    })),
    commandStats: {
      total: Number(receipt.commandStats?.total || 0),
      testRuns: Number(receipt.commandStats?.testRuns || 0),
      passedTests: Number(receipt.commandStats?.passedTests || 0),
      failedTests: Number(receipt.commandStats?.failedTests || 0),
      lastTestStepIndex: receipt.commandStats?.lastTestStepIndex ?? null,
      lastTestAt: receipt.commandStats?.lastTestAt ?? null,
      lastTestCommand: redactCommandText(receipt.commandStats?.lastTestCommand || '', 160),
      lastPassedTestStepIndex: receipt.commandStats?.lastPassedTestStepIndex ?? null,
      lastPassedTestAt: receipt.commandStats?.lastPassedTestAt ?? null,
      lastEditStepIndex: receipt.commandStats?.lastEditStepIndex ?? null,
      lastEditAt: receipt.commandStats?.lastEditAt ?? null,
      lastEditPath: isSensitiveRepoPath(receipt.commandStats?.lastEditPath || '')
        ? '[sensitive]'
        : sanitizeInline(receipt.commandStats?.lastEditPath || '', 180),
    },
    verificationState: String(receipt.verificationState || 'no_tests'),
    editedAfterLastTest: Boolean(receipt.editedAfterLastTest),
    verificationReasons: Array.isArray(receipt.verificationReasons) ? receipt.verificationReasons.map(String) : [],
    warnings: Array.isArray(receipt.warnings) ? receipt.warnings.map(String) : [],
    antiCheat: {
      available: Boolean(receipt.antiCheat?.available),
      passed: receipt.antiCheat?.passed !== false,
      testFilesTouched: Number(receipt.antiCheat?.testFilesTouched || 0),
      assertionsAdded: Number(receipt.antiCheat?.assertionsAdded || 0),
      assertionsRemoved: Number(receipt.antiCheat?.assertionsRemoved || 0),
      violations: (Array.isArray(receipt.antiCheat?.violations) ? receipt.antiCheat.violations : []).slice(0, 8).map((v) => {
        const sensitive = Boolean(v?.file && isSensitiveRepoPath(v.file));
        const safeFile = sensitive ? `[sensitive:${path.basename(String(v.file || ''))}]` : sanitizeInline(v?.file || '', 180);
        const safeDetail = sensitive
          ? sanitizeInline(`${String(v?.code || 'violation')} in ${safeFile}`, 220)
          : sanitizeInline(v?.detail || '', 220);
        return {
          code: String(v?.code || ''),
          file: safeFile,
          detail: safeDetail,
        };
      }),
    },
    cost: {
      available: Boolean(receipt.cost?.available),
      self: {
        turns: Number(receipt.cost?.self?.turns || 0),
        calls: Number(receipt.cost?.self?.calls || 0),
        inputTokens: Number(receipt.cost?.self?.inputTokens || 0),
        cacheReadTokens: Number(receipt.cost?.self?.cacheReadTokens || 0),
        outputTokens: Number(receipt.cost?.self?.outputTokens || 0),
        totalTokens: Number(receipt.cost?.self?.totalTokens || 0),
        sessionCacheRate: Number(receipt.cost?.self?.sessionCacheRate || 0),
      },
      withDescendants: {
        childCount: Number(receipt.cost?.withDescendants?.childCount || 0),
        childCalls: Number(receipt.cost?.withDescendants?.childCalls || 0),
        childTotalTokens: Number(receipt.cost?.withDescendants?.childTotalTokens || 0),
        combinedTotalTokens: Number(receipt.cost?.withDescendants?.combinedTotalTokens || 0),
      },
    },
    executionModel: sanitizeInline(receipt.executionModel || '', 96),
    reviewVerdict: {
      status: String(receipt.reviewVerdict?.status || 'none'),
      reviewer: sanitizeInline(receipt.reviewVerdict?.reviewer || '', 64),
      kind: sanitizeInline(receipt.reviewVerdict?.kind || '', 32),
      auditedAt: receipt.reviewVerdict?.auditedAt ?? null,
      staleAfterEdit: Boolean(receipt.reviewVerdict?.staleAfterEdit),
      pendingProposal: receipt.reviewVerdict?.pendingProposal
        ? {
            kind: sanitizeInline(receipt.reviewVerdict.pendingProposal.kind || '', 32),
            reason: sanitizeInline(receipt.reviewVerdict.pendingProposal.reason || '', 160),
            ts: Number(receipt.reviewVerdict.pendingProposal.ts || 0),
          }
        : null,
      detail: sanitizeInline(receipt.reviewVerdict?.detail || '', 160),
      history: Array.isArray(receipt.reviewVerdict?.history)
        ? receipt.reviewVerdict.history.slice(-12).map((h) => ({
            kind: sanitizeInline(h?.kind || '', 32),
            reviewer: sanitizeInline(h?.reviewer || '', 64),
            ...(h?.workerName ? { workerName: sanitizeInline(h.workerName, 32) } : {}),
            ...(h?.verdict ? { verdict: sanitizeInline(h.verdict, 24) } : {}),
            ...(Number.isFinite(Number(h?.stepIndex)) ? { stepIndex: Number(h.stepIndex) } : {}),
            ts: h?.ts ?? null,
          }))
        : [],
    },
    compactionGen: Number(receipt.compactionGen || 0),
    landEligibility: {
      canLand: Boolean(receipt.landEligibility?.canLand),
      reasons: Array.isArray(receipt.landEligibility?.reasons) ? receipt.landEligibility.reasons.map(String) : [],
      recommendedMode: receipt.landEligibility?.recommendedMode === 'squash' ? 'squash' : 'merge',
      desktopOnly: true,
    },
    summary: receipt.summary ? { ...receipt.summary } : null,
    generatedAt: Number(receipt.generatedAt || 0),
  };
}

function fmtCompactTokens(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

export function formatReceiptMarkdown(receipt, { lang = 'en' } = {}) {
  if (!receipt || typeof receipt !== 'object') return '';
  const zh = /^zh/i.test(String(lang || ''));

  const vLabels = {
    passed: zh ? '✅ 已通过测试验证 (`passed`)' : '✅ Verified (`passed`)',
    failed: zh ? '❌ 最近测试失败 (`failed`)' : '❌ Tests Failed (`failed`)',
    unverified_after_edit: zh ? '⚠️ 改后未复测 (`unverified_after_edit`)' : '⚠️ Unverified After Edit (`unverified_after_edit`)',
    no_tests: zh ? '⚪ 未检测到有效测试运行 (`no_tests`)' : '⚪ No Verified Test Runs (`no_tests`)',
  };
  const vText = vLabels[receipt.verificationState] || vLabels.no_tests;

  const lines = [zh ? '## 交付回执 (Evidence Receipt)' : '## Evidence Receipt', ''];
  const branchLine = receipt.branch
    ? `\`${escapeMdCell(receipt.branch, 120)}\`${receipt.baseBranch ? ` → \`${escapeMdCell(receipt.baseBranch, 80)}\`` : ''}${
        receipt.headShortSha ? ` @ \`${receipt.headShortSha}\`` : ''
      }${receipt.ahead > 0 ? ` (+${receipt.ahead} commits)` : ''}`
    : zh
      ? '无绑定 Git 仓库'
      : 'No Git repository bound';

  lines.push(`- **${zh ? '验证状态' : 'Verification'}**: ${vText}`);
  lines.push(`- **${zh ? '分支与提交' : 'Branch / HEAD'}**: ${branchLine}`);
  if (receipt.diffStat && receipt.diffStat.scope !== 'none') {
    lines.push(
      `- **${zh ? '改动统计' : 'Diff Stat'}**: \`+${receipt.diffStat.added} / -${receipt.diffStat.deleted}\` (${receipt.diffStat.filesChanged} ${zh ? '个文件' : 'files'}${
        receipt.dirtyCount > 0 ? `, ${receipt.dirtyCount} ${zh ? '未提交' : 'dirty'}` : zh ? ', 工作区干净' : ', clean tree'
      })`
    );
  }

  const rv = receipt.reviewVerdict || {};
  const rvText =
    rv.status && rv.status !== 'none'
      ? `\`${rv.status}\`${rv.reviewer ? ` (${escapeMdCell(rv.reviewer, 64)})` : ''}${rv.staleAfterEdit ? (zh ? ' · 改后待复审' : ' · stale after edit') : ''}`
      : zh
        ? '未记录 (`none`)'
        : 'None (`none`)';
  lines.push(`- **${zh ? '审查印章' : 'Review Gate'}**: ${rvText} · **G${Number(receipt.compactionGen || 0)}**`);
  if (receipt.executionModel) {
    lines.push(`- **${zh ? '执行模型' : 'Execution Model'}**: \`${escapeMdCell(receipt.executionModel, 96)}\``);
  }
  if (receipt.antiCheat?.available) {
    const ac = receipt.antiCheat;
    const acText = ac.passed
      ? zh
        ? `✅ 通过 (+${ac.assertionsAdded}/-${ac.assertionsRemoved} 断言)`
        : `✅ Passed (+${ac.assertionsAdded}/-${ac.assertionsRemoved} assertions)`
      : zh
        ? `❌ 发现 ${ac.violations?.length || 0} 项告警 (${ac.violations.map((v) => v.code).join(', ')})`
        : `❌ ${ac.violations?.length || 0} alert(s) (${ac.violations.map((v) => v.code).join(', ')})`;
    lines.push(`- **${zh ? '测试防作弊' : 'Test Anti-Cheat'}**: ${acText}`);
  }

  if (receipt.cost?.available) {
    const selfCost = receipt.cost.self || {};
    const descCost = receipt.cost.withDescendants || {};
    const childNote =
      descCost.childCount > 0 ? ` (+${descCost.childCount} sub: ${fmtCompactTokens(descCost.childTotalTokens)})` : '';
    lines.push(
      `- **${zh ? 'Token 开销' : 'Token Cost'}**: ${fmtCompactTokens(selfCost.totalTokens)} (in ${fmtCompactTokens(selfCost.inputTokens)} / cache ${fmtCompactTokens(selfCost.cacheReadTokens)} [${selfCost.sessionCacheRate || 0}%] / out ${fmtCompactTokens(selfCost.outputTokens)})${childNote}`
    );
  }
  if (receipt.cid) {
    lines.push(
      `- **${zh ? '会话 ID / 指纹' : 'Conversation / Fingerprint'}**: \`${escapeMdCell(receipt.cid, 64)}\` · \`${escapeMdCell(receipt.fingerprint || '', 24)}\``
    );
  }

  const cmds = Array.isArray(receipt.commands) ? receipt.commands : [];
  const testCmds = cmds.filter((c) => c.isTestCommand && c.scopedToWorktree !== false);
  const displayCmds = (testCmds.length > 0 ? testCmds : cmds).slice(-8);
  if (displayCmds.length > 0) {
    lines.push('', zh ? '### 实跑命令证据' : '### Executed Commands', '');
    lines.push(zh ? '| 状态 | 退出码 | 命令 |' : '| Status | Exit | Command |');
    lines.push('| --- | --- | --- |');
    for (const c of displayCmds) {
      const st = c.status === 'passed' ? 'PASS' : c.status === 'failed' ? 'FAIL' : c.status.toUpperCase();
      const rc = c.exitCode === null || c.exitCode === undefined ? '—' : String(c.exitCode);
      lines.push(`| ${st} | \`${rc}\` | \`${escapeMdCell(c.command, 140)}\` |`);
    }
  }

  const diffFiles = Array.isArray(receipt.diffStat?.files) ? receipt.diffStat.files : [];
  if (diffFiles.length > 0) {
    lines.push('', zh ? '### 变更文件摘要' : '### Changed Files', '');
    for (const f of diffFiles.slice(0, 12)) {
      lines.push(`- \`${escapeMdCell(f.path, 180)}\` (\`+${f.added} / -${f.deleted}\`)`);
    }
    if (receipt.diffStat.filesChanged > 12) {
      lines.push(`- ... (+${receipt.diffStat.filesChanged - 12} ${zh ? '个文件' : 'more files'})`);
    }
  }

  lines.push('');
  return `${lines.join('\n')}\n`;
}

export function getRepoLockFilePath(commonDir, stateDir = STATE_DIR) {
  const key = normalizePolicyKey(commonDir || 'repo');
  const hash = crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 20);
  return path.join(stateDir, 'receipt-locks', `${hash}.lock`);
}

function parseMergeTreeConflicts(stdout, stderr) {
  const files = new Set();
  const combined = `${stdout || ''}\n${stderr || ''}`;
  for (const line of combined.split(/\r?\n/)) {
    const m = line.match(
      /^CONFLICT\s*\([^)]*\):\s*(?:Merge conflict in|Rename\/delete|Modify\/delete|Add\/add|.*?\bin)\s+(.+?)(?:\s+deleted in|\s+left in|$)/i
    );
    if (m && m[1]) {
      files.add(m[1].trim().replace(/^["']|["']$/g, ''));
      continue;
    }
    const modeLine = line.match(/^\d{6}\s+[0-9a-f]{40}\s+[123]\t(.+)$/i);
    if (modeLine && modeLine[1]) files.add(modeLine[1].trim());
  }
  return Array.from(files).slice(0, 20);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export async function withAsyncFileLock(lockFile, fn, opts = {}) {
  const lockPath = lockFile.endsWith('.lock') ? lockFile : `${lockFile}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const staleMs = Number(opts.staleMs) > 0 ? Number(opts.staleMs) : Math.max(2 * LAND_GIT_TIMEOUT_MS + 60_000, 300_000);
  const token = crypto.randomBytes(12).toString('hex');
  const payload = `${process.pid}:${Date.now()}:${token}\n`;
  let acquired = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, payload);
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') return { ok: false, error: `lock_error:${err?.code || 'unknown'}` };
      try {
        const st = fs.statSync(lockPath, { throwIfNoEntry: false });
        if (st) {
          let raw = '';
          let holderPid = 0;
          try {
            raw = fs.readFileSync(lockPath, 'utf8').trim();
            holderPid = Number.parseInt(raw.split(':')[0] || '', 10);
          } catch {}
          const deadPid = Number.isInteger(holderPid) && holderPid > 0 && !isPidAlive(holderPid);
          const expired = Date.now() - st.mtimeMs > staleMs && holderPid !== process.pid;
          if (deadPid || expired) {
            const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
            try {
              fs.renameSync(lockPath, staleTmp);
              try {
                const movedRaw = fs.readFileSync(staleTmp, 'utf8').trim();
                if (movedRaw && movedRaw !== raw) {
                  // Another claimant replaced the lock concurrently; restore if still absent
                  if (!fs.existsSync(lockPath)) {
                    try {
                      fs.renameSync(staleTmp, lockPath);
                    } catch {}
                  }
                }
              } finally {
                fs.rmSync(staleTmp, { force: true });
              }
            } catch {}
            continue;
          }
        }
      } catch {}
      return { ok: false, error: 'repo_landing_busy' };
    }
  }
  if (!acquired) return { ok: false, error: 'repo_landing_busy' };
  try {
    return await fn();
  } finally {
    try {
      const cur = fs.readFileSync(lockPath, 'utf8');
      if (cur === payload) {
        fs.rmSync(lockPath, { force: true });
      }
    } catch {}
  }
}

/**
 * Headless, deterministic, fail-closed worktree landing (Desktop-only — NEVER exposed to Remote).
 */
export async function landWorktreeFromReceipt(
  {
    repoRoot = '',
    dirPath = '',
    worktreePath = '',
    branch = '',
    mode = 'merge',
    commitMessage = '',
    deleteBranch = true,
    removeWorktree = true,
    pushOrigin = false,
    cid = '',
    expectedHeadSha = '',
    activeConversationCids = undefined,
    force = false,
  } = {},
  opts = {}
) {
  const cleanMode = String(mode || 'merge').trim().toLowerCase();
  if (cleanMode !== 'squash' && cleanMode !== 'merge') {
    return { ok: false, error: 'invalid_land_mode' };
  }

  const rawRepo = resolveLocalProjectDir(repoRoot || dirPath);
  const rawWt = resolveLocalProjectDir(worktreePath);
  if (!rawRepo || !rawWt) return { ok: false, error: 'missing_repo_or_worktree_path' };

  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };
  if (opts.allowUnregistered !== true && !isAuthorizedProjectDir(rawRepo, authOpts)) {
    return { ok: false, error: 'unregistered_project_dir' };
  }

  const gitExec = opts.execGit || execGitStrict;
  const landTimeoutMs = Number(opts.landTimeoutMs) > 0 ? Number(opts.landTimeoutMs) : LAND_GIT_TIMEOUT_MS;
  const stateDir = opts.stateDir || STATE_DIR;

  const gitCtx = await resolveCommonGitDirAsync(rawRepo);
  if (!gitCtx) return { ok: false, error: 'not_git_repo' };
  const lockFile = getRepoLockFilePath(gitCtx.commonDir, stateDir);

  const lockStaleMs = Math.max(2 * landTimeoutMs + 60_000, 300_000);
  return withAsyncFileLock(lockFile, async () => {
    const listRes = await listRepoWorktreesAsync(rawRepo, { force: true, includeStats: false, convWtDir: authOpts.convWtDir });
    if (!listRes.ok || !Array.isArray(listRes.worktrees)) return { ok: false, error: 'not_git_repo' };
    const mainEntry = listRes.worktrees.find((w) => w.isMain) || null;
    if (!mainEntry) return { ok: false, error: 'not_git_repo' };

    const targetNorm = normalizeRealPath(rawWt);
    const targetEntry = listRes.worktrees.find(
      (w) => !w.prunable && (normalizeRealPath(w.realPath) === targetNorm || normalizeRealPath(w.path) === targetNorm)
    );
    if (!targetEntry) return { ok: false, error: 'worktree_not_found' };
    if (targetEntry.isMain) return { ok: false, error: 'cannot_land_main_worktree' };
    if (targetEntry.locked) return { ok: false, error: 'worktree_locked' };
    if (targetEntry.detached || !targetEntry.branch) return { ok: false, error: 'detached_head' };
    if (mainEntry.detached || !mainEntry.branch) return { ok: false, error: 'main_detached_head' };

    const mainReal = getRealPathPreserveCase(mainEntry.realPath);
    const targetReal = getRealPathPreserveCase(targetEntry.realPath);
    const baseBranch = mainEntry.branch;
    const targetBranch = targetEntry.branch;

    if (branch && String(branch).trim() !== targetBranch) {
      return { ok: false, error: 'branch_mismatch', actualBranch: targetBranch };
    }
    if (targetBranch.startsWith('-') || baseBranch.startsWith('-')) return { ok: false, error: 'invalid_branch_name' };

    const [refChkTarget, refChkBase] = await Promise.all([
      gitExec(mainReal, ['check-ref-format', '--branch', targetBranch]),
      gitExec(mainReal, ['check-ref-format', '--branch', baseBranch]),
    ]);
    if (!refChkTarget.ok || !refChkBase.ok) return { ok: false, error: 'invalid_branch_name' };

    const prot = getProtectedBranchesForRepo(gitCtx.commonDir);
    if (targetEntry.isProtected || prot.has(targetBranch)) return { ok: false, error: 'protected_branch_forbidden' };
    if (targetBranch === baseBranch) return { ok: false, error: 'same_branch' };

    // Active-conversation server-side guard: refuse landing/removing a worktree while ANY bound chat or subagent is RUNNING/WAITING
    const boundCidSet = new Set();
    if (Array.isArray(targetEntry.boundCids)) {
      for (const b of targetEntry.boundCids) {
        const bc = typeof b?.cid === 'string' ? b.cid.trim() : '';
        if (bc && SAFE_CID_RE.test(bc)) boundCidSet.add(bc);
      }
    }
    const convWtMap = loadConversationWorktreeMap({ convWtDir: authOpts.convWtDir });
    if (convWtMap?.entries && typeof convWtMap.entries === 'object') {
      for (const [entryCid, rec] of Object.entries(convWtMap.entries)) {
        if (!SAFE_CID_RE.test(entryCid) || !rec || typeof rec !== 'object') continue;
        if (normalizeRealPath(rec.worktreePath || '') === targetNorm) boundCidSet.add(entryCid);
      }
    }
    const cleanCallerCid = SAFE_CID_RE.test(String(cid || '').trim()) ? String(cid).trim() : '';
    if (cleanCallerCid) {
      const callerRec = convWtMap?.entries?.[cleanCallerCid];
      const callerBoundElsewhere = Boolean(
        callerRec?.worktreePath && normalizeRealPath(callerRec.worktreePath) !== targetNorm
      );
      if (!callerBoundElsewhere) boundCidSet.add(cleanCallerCid);
    }

    if (boundCidSet.size > 0 && opts.checkActiveConversations !== false) {
      const activeSet = new Set();
      for (const rawId of Array.isArray(activeConversationCids) ? activeConversationCids : []) {
        const cleanId = typeof rawId === 'string' ? rawId.trim() : '';
        if (cleanId && SAFE_CID_RE.test(cleanId)) activeSet.add(cleanId);
      }
      let diskReadFailed = false;
      let diskDegraded = false;
      try {
        const diskFn = opts.readConversationListFromDisk || readConversationListFromDisk;
        const diskRes = diskFn({
          includeSubagents: true,
          ...(opts.antigravityDir ? { antigravityDir: opts.antigravityDir } : {}),
          ...(opts.conversationsDir ? { conversationsDir: opts.conversationsDir } : {}),
        });
        if (diskRes?.degraded) diskDegraded = true;
        const convList = Array.isArray(diskRes?.conversations) ? diskRes.conversations : [];
        const parentByCid = new Map();
        for (const c of convList) {
          if (c?.id && c?.parentConversationId) parentByCid.set(c.id, c.parentConversationId);
        }
        for (const c of convList) {
          if (!c?.id || !SAFE_CID_RE.test(c.id)) continue;
          const st = String(c.status || '').trim().toUpperCase();
          const isRunning =
            st === 'RUNNING' ||
            st === 'WAITING' ||
            Boolean(c.notFullyIdle) ||
            Number(c.backgroundTaskCount || 0) > 0 ||
            Boolean(c.hasRunningSubagents) ||
            Boolean(c.hasActiveChildren) ||
            (Array.isArray(c.waitingSteps) && c.waitingSteps.length > 0) ||
            (Array.isArray(c.waitingSubagents) && c.waitingSubagents.length > 0);
          if (!isRunning) continue;
          let cur = c.id;
          const visited = new Set();
          while (cur && !visited.has(cur)) {
            visited.add(cur);
            activeSet.add(cur);
            cur = parentByCid.get(cur) || '';
          }
        }
      } catch {
        diskReadFailed = true;
      }

      const activeBoundCids = Array.from(boundCidSet).filter((bc) => activeSet.has(bc));
      if (activeBoundCids.length > 0) {
        return {
          ok: false,
          error: 'worktree_conversation_active',
          activeCids: activeBoundCids,
          detail: 'Bound conversation or subagent is still running in this worktree; wait for completion before landing.',
        };
      }
      if ((diskReadFailed || diskDegraded) && !Array.isArray(activeConversationCids) && !force) {
        return {
          ok: false,
          error: 'active_state_check_failed',
          detail: 'Unable to verify whether bound conversations are idle before landing.',
        };
      }
    }

    const targetGitCtx = await resolveCommonGitDirAsync(targetReal);
    if (hasIndexLock(gitCtx.commonDir) || hasIndexLock(targetGitCtx?.gitDir)) {
      return { ok: false, error: 'git_index_locked' };
    }
    const activeOp = hasInProgressGitOp(gitCtx.commonDir);
    if (activeOp) return { ok: false, error: 'main_repo_in_progress_op', marker: activeOp };

    await ensureNodeModulesExcludedIfNeededAsync(mainReal, targetReal);

    const [targetStatus, mainStatus] = await Promise.all([
      gitExec(targetReal, ['status', '--porcelain=v1', '-z'], { optionalLocks: false }),
      gitExec(mainReal, ['status', '--porcelain=v1', '-z'], { optionalLocks: false }),
    ]);
    if (!targetStatus.ok) return { ok: false, error: 'git_status_failed', detail: targetStatus.stderr.trim() };
    const targetDirtyCount = targetStatus.stdout.split('\0').filter(Boolean).length;
    if (targetDirtyCount > 0) return { ok: false, error: 'worktree_dirty', dirtyCount: targetDirtyCount };
    if (!mainStatus.ok) return { ok: false, error: 'main_git_status_failed', detail: mainStatus.stderr.trim() };
    const mainDirtyCount = mainStatus.stdout.split('\0').filter(Boolean).length;
    if (mainDirtyCount > 0) return { ok: false, error: 'main_worktree_dirty', dirtyCount: mainDirtyCount };

    // Pre-flight check: refuse squash BEFORE touching primary checkout if a protected-main pre-commit hook will block it
    if (cleanMode === 'squash') {
      const hasMainGuard = await detectProtectedMainPreCommitHookAsync(mainReal, gitCtx.commonDir, gitExec);
      if (hasMainGuard) {
        return {
          ok: false,
          error: 'git_commit_blocked_by_hook',
          recommendedMode: 'merge',
          detail: 'Protected-main pre-commit hook detected; refusing to mutate primary checkout for squash commit. Use merge (--no-ff) instead.',
        };
      }
    }

    const [mainHeadRes, targetHeadRes] = await Promise.all([
      gitExec(mainReal, ['rev-parse', '--verify', `refs/heads/${baseBranch}`], { optionalLocks: false }),
      gitExec(targetReal, ['rev-parse', '--verify', `refs/heads/${targetBranch}`], { optionalLocks: false }),
    ]);
    const mainHeadSha = mainHeadRes.ok ? mainHeadRes.stdout.trim() : '';
    const targetHeadSha = targetHeadRes.ok ? targetHeadRes.stdout.trim() : '';
    if (!SHA40_RE.test(mainHeadSha) || !SHA40_RE.test(targetHeadSha)) return { ok: false, error: 'invalid_head_sha' };

    const expSha = String(expectedHeadSha || '').trim();
    if (expSha && expSha.toLowerCase() !== targetHeadSha.toLowerCase()) {
      return { ok: false, error: 'head_sha_mismatch', expectedHeadSha: expSha, actualHeadSha: targetHeadSha };
    }

    const aheadRes = await gitExec(mainReal, ['rev-list', '--count', `${mainHeadSha}..${targetHeadSha}`], {
      optionalLocks: false,
    });
    const aheadCount = aheadRes.ok ? Number.parseInt(aheadRes.stdout.trim(), 10) : -1;
    if (!aheadRes.ok || !Number.isFinite(aheadCount)) {
      return { ok: false, error: 'git_rev_list_failed', detail: aheadRes.stderr.trim() };
    }
    if (aheadCount <= 0) return { ok: false, error: 'nothing_to_land' };

    const mtRes = await gitExec(mainReal, ['merge-tree', '--write-tree', mainHeadSha, targetHeadSha], {
      timeoutMs: 30_000,
      optionalLocks: false,
    });
    if (!mtRes.ok) {
      if (mtRes.code === 1) {
        return {
          ok: false,
          error: 'merge_conflict',
          conflictFiles: parseMergeTreeConflicts(mtRes.stdout, mtRes.stderr),
          detail: mtRes.stderr.trim() || mtRes.stdout.trim().slice(0, 400),
        };
      }
      if (mtRes.code === 129 || /unknown option.*write-tree|usage: git merge-tree/i.test(mtRes.stderr)) {
        return {
          ok: false,
          error: 'git_too_old',
          detail: 'Git >= 2.38 is required for non-mutating conflict verification (git merge-tree --write-tree).',
        };
      }
      return { ok: false, error: 'merge_check_failed', detail: mtRes.stderr.trim() || `git merge-tree exited ${mtRes.code}` };
    }

    const predictedTreeSha = mtRes.stdout.trim().split(/\r?\n/)[0]?.trim() || '';

    let finalMsg = String(commitMessage || '').replace(/\u0000/g, '').trim();
    if (!finalMsg) {
      if (cleanMode === 'squash') {
        const subjRes = await gitExec(targetReal, ['log', '-1', '--format=%s', targetHeadSha], { optionalLocks: false });
        const lastSubj = subjRes.ok ? subjRes.stdout.trim() : '';
        finalMsg = lastSubj
          ? `${lastSubj} (squashed from ${targetBranch})`
          : `Merge branch '${targetBranch}' into ${baseBranch} (squashed)`;
      } else {
        finalMsg = `Merge branch '${targetBranch}' into ${baseBranch}`;
      }
    }

    const rollbackMain = async () => {
      const abortRes = await gitExec(mainReal, ['merge', '--abort'], { timeoutMs: 15_000, optionalLocks: false });
      if (!abortRes.ok) {
        await gitExec(mainReal, ['reset', '--merge', mainHeadSha], { timeoutMs: 15_000, optionalLocks: false });
      }
      try {
        fs.rmSync(path.join(gitCtx.commonDir, 'SQUASH_MSG'), { force: true });
      } catch {}
    };

    if (cleanMode === 'squash') {
      const sqRes = await gitExec(mainReal, ['merge', '--squash', targetHeadSha], {
        timeoutMs: landTimeoutMs,
        maxBuffer: LAND_GIT_MAX_BUFFER,
        optionalLocks: false,
      });
      if (!sqRes.ok) {
        if (!sqRes.timedOut) await rollbackMain();
        return {
          ok: false,
          error: sqRes.timedOut ? 'git_timeout_check_index_lock' : 'merge_conflict',
          detail: sqRes.stderr.trim() || sqRes.stdout.trim().slice(0, 400),
          indexLocked: hasIndexLock(gitCtx.commonDir),
        };
      }

      const commitRes = await gitExec(mainReal, ['commit', '-m', finalMsg], {
        timeoutMs: landTimeoutMs,
        maxBuffer: LAND_GIT_MAX_BUFFER,
        optionalLocks: false,
      });
      if (!commitRes.ok) {
        if (!commitRes.timedOut) await rollbackMain();
        const combinedErr = `${commitRes.stderr}\n${commitRes.stdout}`;
        const blockedByMainGuard = /Direct commits on protected branch|pre-commit|MAGA pre-commit/i.test(combinedErr);
        return {
          ok: false,
          error: commitRes.timedOut
            ? 'git_timeout_check_index_lock'
            : blockedByMainGuard
              ? 'git_commit_blocked_by_hook'
              : 'git_commit_failed',
          ...(blockedByMainGuard ? { recommendedMode: 'merge' } : {}),
          detail: commitRes.stderr.trim() || commitRes.stdout.trim().slice(0, 400),
          indexLocked: hasIndexLock(gitCtx.commonDir),
        };
      }
    } else {
      const mergeRes = await gitExec(mainReal, ['merge', '--no-ff', '-m', finalMsg, targetHeadSha], {
        timeoutMs: landTimeoutMs,
        maxBuffer: LAND_GIT_MAX_BUFFER,
        optionalLocks: false,
      });
      if (!mergeRes.ok) {
        if (!mergeRes.timedOut) await rollbackMain();
        return {
          ok: false,
          error: mergeRes.timedOut ? 'git_timeout_check_index_lock' : 'merge_failed',
          detail: mergeRes.stderr.trim() || mergeRes.stdout.trim().slice(0, 400),
          indexLocked: hasIndexLock(gitCtx.commonDir),
        };
      }
    }

    const [landedHeadRes, firstParentRes, landedTreeRes] = await Promise.all([
      gitExec(mainReal, ['rev-parse', '--verify', 'HEAD'], { optionalLocks: false }),
      gitExec(mainReal, ['rev-parse', '--verify', 'HEAD^1'], { optionalLocks: false }),
      gitExec(mainReal, ['rev-parse', '--verify', 'HEAD^{tree}'], { optionalLocks: false }),
    ]);
    const landedSha = landedHeadRes.ok ? landedHeadRes.stdout.trim() : '';
    const firstParentSha = firstParentRes.ok ? firstParentRes.stdout.trim() : '';
    const landedTreeSha = landedTreeRes.ok ? landedTreeRes.stdout.trim() : '';
    if (!SHA40_RE.test(landedSha) || landedSha === mainHeadSha || firstParentSha !== mainHeadSha) {
      const didLand = Boolean(SHA40_RE.test(landedSha) && landedSha !== mainHeadSha);
      return {
        ok: false,
        error: 'land_postcondition_failed',
        landed: didLand,
        landedSha,
        ...(didLand ? { landedShortSha: landedSha.slice(0, 7) } : {}),
        expectedParentSha: mainHeadSha,
        actualParentSha: firstParentSha,
      };
    }

    let worktreeRemoved = false;
    let branchDeleted = false;
    const hookModifiedTree = Boolean(
      SHA40_RE.test(predictedTreeSha) && SHA40_RE.test(landedTreeSha) && predictedTreeSha !== landedTreeSha
    );
    let cleanupWarning = hookModifiedTree ? 'hook_modified_tree' : '';
    const cleanCid = SAFE_CID_RE.test(String(cid || '').trim()) ? String(cid).trim() : '';

    if (removeWorktree !== false) {
      const freshList = await listRepoWorktreesAsync(mainReal, { force: true, includeStats: false, convWtDir: authOpts.convWtDir });
      const freshTarget = freshList.worktrees?.find((w) => normalizeRealPath(w.realPath) === targetNorm) || null;
      const nowMs = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
      const foreignActiveBounds = Array.isArray(freshTarget?.boundCids)
        ? freshTarget.boundCids.filter(
            (b) =>
              b &&
              b.updatedAt > 0 &&
              nowMs - b.updatedAt <= ACTIVE_CID_TTL_MS &&
              (!cleanCid || String(b.cid || '').trim() !== cleanCid)
          )
        : [];

      if (foreignActiveBounds.length > 0) {
        cleanupWarning = 'worktree_active_in_other_conversation';
      } else {
        const rmRes = await removeRepoWorktreeAsync(mainReal, {
          worktreePath: targetReal,
          deleteBranch: false,
          forceActive: true,
          callerCid: cleanCid,
          allowUnregistered: opts.allowUnregistered === true,
          authorizedDirs: authOpts.authorizedDirs,
          nativeProjectsDir: authOpts.nativeProjectsDir,
          convWtDir: authOpts.convWtDir,
        });
        if (rmRes.ok) {
          worktreeRemoved = true;
        } else {
          cleanupWarning = rmRes.error || 'worktree_remove_failed';
          await gitExec(mainReal, ['worktree', 'prune'], { timeoutMs: 8000, optionalLocks: false });
        }
      }

      if (worktreeRemoved && deleteBranch === true && !prot.has(targetBranch)) {
        let canDeleteRef = !(cleanMode === 'squash' && hookModifiedTree);
        if (canDeleteRef && cleanMode === 'merge') {
          const ancRes = await gitExec(mainReal, ['merge-base', '--is-ancestor', targetHeadSha, landedSha], {
            optionalLocks: false,
          });
          canDeleteRef = ancRes.ok;
        }
        if (canDeleteRef) {
          const refDelRes = await gitExec(mainReal, ['update-ref', '-d', `refs/heads/${targetBranch}`, targetHeadSha], {
            optionalLocks: false,
          });
          if (refDelRes.ok) branchDeleted = true;
          else cleanupWarning = cleanupWarning || 'branch_ref_moved_during_land';
        }
      }
    }

    let pushed = false;
    let pushError = '';
    if (pushOrigin === true) {
      const pushRes = await gitExec(mainReal, ['push', 'origin', baseBranch], {
        timeoutMs: landTimeoutMs,
        optionalLocks: false,
      });
      if (pushRes.ok) {
        pushed = true;
      } else {
        pushError = (pushRes.stderr || pushRes.stdout || '').trim().slice(0, 400) || 'git_push_failed';
      }
    }

    invalidateWorktreeListCache(mainReal);
    invalidateOverviewGitCache(mainReal);
    invalidateOverviewGitCache(targetReal);

    return {
      ok: true,
      mode: cleanMode,
      repoRoot: mainReal,
      worktreePath: targetReal,
      branch: targetBranch,
      baseBranch,
      previousMainSha: mainHeadSha,
      mergedSha: targetHeadSha,
      landedSha,
      landedShortSha: landedSha.slice(0, 7),
      worktreeRemoved,
      branchDeleted,
      pushed,
      ...(pushError ? { pushError } : {}),
      ...(cleanupWarning ? { cleanupWarning } : {}),
      indexLocked: hasIndexLock(gitCtx.commonDir),
    };
  }, { staleMs: lockStaleMs });
}

export async function handleReceiptRpc(action, payload = {}, opts = {}) {
  if (action === 'getEvidenceReceipt') {
    return buildEvidenceReceipt(
      {
        cid: payload?.cid || payload?.cascadeId || '',
        repoRoot: payload?.repoRoot || '',
        worktreePath: payload?.worktreePath || '',
        dirPath: payload?.dirPath || '',
        parentCid: payload?.parentCid || null,
        raceGroupId: payload?.raceGroupId || null,
        force: Boolean(payload?.force),
      },
      opts
    );
  }
  if (action === 'exportReceiptMarkdown') {
    const receipt = await buildEvidenceReceipt(
      {
        cid: payload?.cid || payload?.cascadeId || '',
        repoRoot: payload?.repoRoot || '',
        worktreePath: payload?.worktreePath || '',
        dirPath: payload?.dirPath || '',
        force: Boolean(payload?.force),
      },
      opts
    );
    if (!receipt.ok) return receipt;
    return { ok: true, markdown: formatReceiptMarkdown(receipt, { lang: payload?.lang || 'en' }), receipt };
  }
  if (action === 'landWorktreeFromReceipt') {
    return landWorktreeFromReceipt(
      {
        repoRoot: payload?.repoRoot || '',
        dirPath: payload?.dirPath || '',
        worktreePath: payload?.worktreePath || '',
        branch: payload?.branch || '',
        mode: payload?.mode || 'merge',
        commitMessage: payload?.commitMessage || '',
        deleteBranch: payload?.deleteBranch !== false,
        removeWorktree: payload?.removeWorktree !== false,
        pushOrigin: payload?.pushOrigin === true,
        cid: payload?.cid || payload?.cascadeId || '',
        expectedHeadSha: payload?.expectedHeadSha || '',
        activeConversationCids: Array.isArray(payload?.activeConversationCids) ? payload.activeConversationCids : undefined,
        force: Boolean(payload?.force),
      },
      opts
    );
  }
  return { ok: false, error: `unknown_receipt_action:${action}` };
}
