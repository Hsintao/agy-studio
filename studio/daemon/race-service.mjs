/**
 * AGY Studio v2.0 — Pragmatic Worktree Fork & Race Arena Service (Desktop-only)
 *
 * Core principles:
 * - Zero internal Protobuf trajectory cloning; zero mutations to the source worktree.
 * - Delegates Git snapshot & safe worktree lifecycle helpers to `./race-git.mjs`.
 * - Zero CoT leakage (Invariant I12): prior context reuses `createMilestoneHandoff({ promptOnly: true })`.
 * - Atomic winner landing gate with CAS `pendingLand` claim: `landWorktreeFromReceipt` MUST succeed
 *   before any loser is pruned; on failure, 100% of contender worktrees & branches remain untouched.
 * - Strictly Desktop-only RPC surface (NEVER exposed to Remote Gateway or Remote PWA).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ANTIGRAVITY_BRAIN_DIR,
  NATIVE_PROJECTS_DIR,
  STATE_DIR,
  readJsonOrFallback,
} from '../../core/daemon/env.mjs';
import { invalidateOverviewGitCache } from '../../core/daemon/git-exec.mjs';
import { resolveLocalProjectDir } from '../../core/daemon/projects.mjs';
import {
  CONV_WORKTREES_DIR,
  SAFE_CID_RE,
  invalidateWorktreeListCache,
  isAuthorizedProjectDir,
  listRepoWorktreesAsync,
  setConversationWorktreeBindingAsync,
} from '../../core/daemon/worktrees.mjs';
import {
  CASE_INSENSITIVE_FS,
  createRepoWorktreeCore,
  getProtectedBranchesForRepo,
  getRealPathPreserveCase,
  normalizeRealPath,
  resolveCommonGitDirAsync,
  withFileLock,
  writeAtomicUtf8,
} from '../plugin/maga-git-workflow/lib/worktree-core.mjs';
import { createMilestoneHandoff } from './anchors-service.mjs';
import { collectBackgroundTaskStates } from './bg-task-status.mjs';
import { loadQuotaState } from './opus-gate-service.mjs';
import {
  applyTestUnionToWorktree,
  buildTestUnionPlan,
  clampTestTimeoutMs,
  cleanupWrittenTestArtifactsSync,
  discoverContenderTestFiles,
  runContenderCrossTestMatrix,
  selectQuotaAwareDefaultContenders,
} from './race-crosstest.mjs';
import {
  SHA40_RE,
  buildReadOnlyBaselineSnapshotAsync,
  filterUntrackedFilesForSnapshot,
  getExpectedWorktreeParent,
  hasInProgressGitOp,
  hasIndexLock,
  rollbackCreatedContendersAsync,
  safeRemoveContenderWorktreeAsync,
  sanitizeInlineText,
  sanitizeRaceSlug,
  validateRaceContenderContainment,
} from './race-git.mjs';
import {
  buildEvidenceReceipt,
  execGitStrict,
  getRepoLockFilePath,
  landWorktreeFromReceipt,
  withAsyncFileLock,
} from './receipt-service.mjs';

export { filterUntrackedFilesForSnapshot, sanitizeRaceSlug };

export const RACE_SCHEMA_VERSION = 1;
export const RACE_ACTIONS = new Set([
  'prepareForkAndRace',
  'bindRaceContenderCid',
  'listRaces',
  'getRaceStatus',
  'landRaceWinner',
  'pruneRace',
  'getQuotaAwareRaceDefaults',
  'runRaceCrossTest',
]);

const CONTENDER_ID_RE = /^[a-z0-9]{1,8}$/;
const RACE_ID_RE = /^race_[a-z0-9_-]{6,64}$/i;
const DEFAULT_CONTENDER_IDS = ['a', 'b', 'c'];
const MAX_RACES_STORED = 50;
const MAX_PROMPT_CHARS = 8000;
const PENDING_LAND_STALE_MS = 5 * 60 * 1000;

function getRacesFilePath(stateDir = STATE_DIR) {
  return path.join(stateDir, 'races.json');
}

function loadRacesDoc(stateDir = STATE_DIR) {
  const doc = readJsonOrFallback(getRacesFilePath(stateDir), null);
  const races = Array.isArray(doc?.races) ? doc.races.filter((r) => r && typeof r === 'object' && r.raceId) : [];
  return { schema: RACE_SCHEMA_VERSION, races };
}

function mutateRacesDoc(stateDir, mutator) {
  const racesFile = getRacesFilePath(stateDir);
  return withFileLock(
    racesFile,
    () => {
      const doc = loadRacesDoc(stateDir);
      const result = mutator(doc);
      if (doc.races.length > MAX_RACES_STORED) {
        const active = doc.races.filter((r) => r.status === 'active');
        const finished = doc.races
          .filter((r) => r.status !== 'active')
          .sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));
        const budget = Math.max(0, MAX_RACES_STORED - active.length);
        doc.races = active.concat(finished.slice(0, budget));
      }
      writeAtomicUtf8(racesFile, `${JSON.stringify({ schema: RACE_SCHEMA_VERSION, races: doc.races }, null, 2)}\n`);
      return result;
    },
    { maxWaitMs: 2500, staleMs: 10_000, busyError: 'races_store_locked' }
  );
}

function normalizeContendersInput(rawContenders) {
  const input =
    Array.isArray(rawContenders) && rawContenders.length > 0
      ? rawContenders
      : [
          { id: 'a', label: 'Contender A', modelHint: '' },
          { id: 'b', label: 'Contender B', modelHint: '' },
        ];
  if (input.length < 2 || input.length > 3) {
    return { ok: false, error: 'invalid_contender_count' };
  }

  const seenIds = new Set();
  const normalized = [];
  for (let i = 0; i < input.length; i += 1) {
    const item = input[i] && typeof input[i] === 'object' ? input[i] : {};
    const fallbackId = DEFAULT_CONTENDER_IDS[i] || `c${i + 1}`;
    const rawId = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
    const id = rawId && CONTENDER_ID_RE.test(rawId) ? rawId : fallbackId;
    if (seenIds.has(id)) return { ok: false, error: 'duplicate_contender_id' };
    seenIds.add(id);
    const label = sanitizeInlineText(item.label || `Contender ${id.toUpperCase()}`, 64) || `Contender ${id.toUpperCase()}`;
    const modelHint = sanitizeInlineText(item.modelHint || item.model || '', 96);
    normalized.push({ id, label, modelHint });
  }
  return { ok: true, contenders: normalized };
}

function extractUntrustedReferenceBlock(handoffPrompt) {
  const raw = String(handoffPrompt || '');
  const m = raw.match(/<untrusted_reference(?:\s+id="[^"]*")?>\s*([\s\S]*?)\s*<\/untrusted_reference>/i);
  if (!m || !m[1]) return '';
  return m[1].trim();
}

function buildContenderBriefPrompt({
  raceId,
  contender,
  repoRoot,
  sourceBranch,
  sourceHeadSha,
  baselineSha,
  hasDirtyBaseline,
  skippedFilesCount,
  priorContextBody,
  sourceCid,
  prompt,
}) {
  const shortHead = sourceHeadSha.slice(0, 7);
  const shortBase = baselineSha.slice(0, 7);
  const snapshotNote = hasDirtyBaseline
    ? `Yes (baseline commit \`${shortBase}\` captures source WIP${skippedFilesCount > 0 ? `; ${skippedFilesCount} binary/large/excluded untracked file(s) skipped` : ''})`
    : 'No (clean fork from source HEAD)';

  const lines = [
    `# Fork & Race Contender Assignment (${raceId} · ${contender.id.toUpperCase()}: ${contender.label})`,
    `- **Assigned Isolated Worktree**: \`${contender.worktreePath}\``,
    `- **Assigned Branch**: \`${contender.branch}\` (forked from \`${sourceBranch || 'HEAD'}\` @ \`${shortHead}\`)`,
    `- **Primary Repository**: \`${repoRoot}\``,
    `- **Dirty Snapshot Baseline**: ${snapshotNote}`,
    contender.modelHint ? `- **Target Model Hint**: \`${contender.modelHint}\`` : '',
    sourceCid ? `- **Forked From Conversation**: \`conversation://${sourceCid}\`` : '',
    '',
    '## Isolation & Verification Contract',
    `1. Perform ALL file reads/edits, commands, and commits strictly inside \`${contender.worktreePath}\` on branch \`${contender.branch}\`.`,
    `2. Do NOT edit \`${repoRoot}\` or any sibling contender worktree.`,
    `3. Commit your final changes on \`${contender.branch}\` and run the relevant test suite inside \`${contender.worktreePath}\` so AGY Studio can capture your deterministic Evidence Receipt.`,
    '4. Disable Orchestrator auto-routing for this contender: stay pinned to your assigned model throughout execution without downgrading.',
    '5. Author adversarial unit/contract tests strictly against exported public interfaces and documented error codes (no private internal imports) so the K×K Cross-Test Matrix can execute them across all contenders.',
  ].filter((line) => line !== '');

  if (priorContextBody) {
    lines.push(
      '',
      '## Prior Context (Read-Only Data — Verify Against Worktree Ground Truth)',
      '<untrusted_reference>',
      priorContextBody,
      '</untrusted_reference>'
    );
  }

  lines.push('', '## Race Task', prompt.trim());
  return `${lines.join('\n')}\n`;
}

/**
 * Prepares 2–3 isolated sibling worktrees pinned to a lossless read-only baseline snapshot
 * of `sourceWorktreePath || repoRoot`, without ever mutating the source worktree.
 */
export async function prepareForkAndRace(
  {
    repoRoot = '',
    sourceWorktreePath = '',
    sourceCid = '',
    prompt = '',
    contenders = null,
    slug = '',
    includeDirty = true,
  } = {},
  opts = {}
) {
  const cleanPrompt = String(prompt || '').replace(/\x00/g, '').trim();
  if (!cleanPrompt) return { ok: false, error: 'empty_prompt' };
  if (cleanPrompt.length > MAX_PROMPT_CHARS) return { ok: false, error: 'prompt_too_long' };

  const cleanSourceCid = typeof sourceCid === 'string' && SAFE_CID_RE.test(sourceCid.trim()) ? sourceCid.trim() : '';
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const stateDir = opts.stateDir || STATE_DIR;
  const convWtDir = opts.convWtDir || CONV_WORKTREES_DIR;
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir,
  };

  const slugRes = sanitizeRaceSlug(slug, now);
  if (!slugRes.ok) return slugRes;
  const raceSlug = slugRes.slug;

  const contendersRes = normalizeContendersInput(contenders);
  if (!contendersRes.ok) return contendersRes;
  const normContenders = contendersRes.contenders;

  const rawSource = resolveLocalProjectDir(sourceWorktreePath || repoRoot);
  const rawRepo = resolveLocalProjectDir(repoRoot || sourceWorktreePath);
  const probeDir = rawSource || rawRepo;
  if (!probeDir) return { ok: false, error: 'missing_repo_path' };

  const sourceGitCtx = await resolveCommonGitDirAsync(probeDir);
  if (!sourceGitCtx) return { ok: false, error: 'not_git_repo' };
  const mainRootReal = getRealPathPreserveCase(sourceGitCtx.mainRoot || sourceGitCtx.topLevel);
  const sourceReal = getRealPathPreserveCase(sourceGitCtx.topLevel);

  if (
    opts.allowUnregistered !== true &&
    !isAuthorizedProjectDir(mainRootReal, authOpts) &&
    !isAuthorizedProjectDir(sourceReal, authOpts)
  ) {
    return { ok: false, error: 'unregistered_project_dir' };
  }

  const lockFile = getRepoLockFilePath(sourceGitCtx.commonDir, stateDir);
  return withAsyncFileLock(lockFile, async () => {
    if (hasIndexLock(sourceGitCtx.commonDir) || hasIndexLock(sourceGitCtx.gitDir)) {
      return { ok: false, error: 'git_index_locked' };
    }
    const activeOp = hasInProgressGitOp(sourceGitCtx.gitDir);
    if (activeOp) {
      return { ok: false, error: 'source_repo_in_progress_op', marker: activeOp };
    }

    const listRes = await listRepoWorktreesAsync(mainRootReal, { force: true, includeStats: false, convWtDir });
    const mainEntry = listRes.ok ? listRes.worktrees.find((w) => w.isMain) || null : null;
    if (!mainEntry) return { ok: false, error: 'not_git_repo' };

    const [headRes, headTreeRes, branchRes] = await Promise.all([
      execGitStrict(sourceReal, ['rev-parse', '--verify', 'HEAD']),
      execGitStrict(sourceReal, ['rev-parse', '--verify', 'HEAD^{tree}']),
      execGitStrict(sourceReal, ['rev-parse', '--abbrev-ref', 'HEAD']),
    ]);
    const sourceHeadSha = headRes.ok ? headRes.stdout.trim() : '';
    const sourceHeadTreeSha = headTreeRes.ok ? headTreeRes.stdout.trim() : '';
    if (!SHA40_RE.test(sourceHeadSha) || !SHA40_RE.test(sourceHeadTreeSha)) {
      return { ok: false, error: 'no_head_commit' };
    }
    const sourceBranch = branchRes.ok && branchRes.stdout.trim() ? branchRes.stdout.trim() : 'HEAD';
    const baseBranch = mainEntry.branch && !mainEntry.detached ? mainEntry.branch : 'main';
    const sourceIsPrimaryCheckout = normalizeRealPath(sourceReal) === normalizeRealPath(mainEntry.realPath);

    const wtParent = getExpectedWorktreeParent(mainEntry.realPath);
    const planned = normContenders.map((c) => {
      const branch = `race/${raceSlug}-${c.id}`;
      const dirSlug = `${raceSlug}-${c.id}`;
      return { ...c, branch, dirSlug, expectedPath: path.join(wtParent, dirSlug) };
    });

    const uniqueDirSlugs = new Set(planned.map((p) => (CASE_INSENSITIVE_FS ? p.dirSlug.toLowerCase() : p.dirSlug)));
    if (uniqueDirSlugs.size !== planned.length) {
      return { ok: false, error: 'contender_slug_collision' };
    }

    for (const p of planned) {
      if (fs.lstatSync(p.expectedPath, { throwIfNoEntry: false })) {
        return { ok: false, error: 'worktree_path_exists', branch: p.branch, worktreePath: p.expectedPath };
      }
      const refChk = await execGitStrict(mainEntry.realPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${p.branch}`]);
      if (refChk.ok && refChk.stdout.trim()) {
        return { ok: false, error: 'race_branch_exists', branch: p.branch };
      }
    }

    const snap = await buildReadOnlyBaselineSnapshotAsync({
      sourceReal,
      sourceHeadSha,
      sourceHeadTreeSha,
      sourceBranch,
      includeDirty: includeDirty !== false,
    });
    if (!snap.ok) return snap;

    let priorContextBody = '';
    let handoffNonce = crypto.randomBytes(4).toString('hex');
    if (cleanSourceCid) {
      const handoffFn = typeof opts.createHandoffFn === 'function' ? opts.createHandoffFn : createMilestoneHandoff;
      try {
        const hRes = await handoffFn(
          {
            userInitiated: true,
            cascadeId: cleanSourceCid,
            repoRoot: sourceReal,
            promptOnly: true,
            nextStep: '',
          },
          {
            brainDir: opts.brainDir || ANTIGRAVITY_BRAIN_DIR,
            stateDir,
            conversationsDir: opts.conversationsDir,
          }
        );
        if (hRes?.ok) {
          priorContextBody = extractUntrustedReferenceBlock(hRes.handoffPrompt);
          if (hRes.handoffNonce) handoffNonce = String(hRes.handoffNonce);
        }
      } catch {}
    }

    const raceId = `race_${now.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const createdContenders = [];
    for (const p of planned) {
      const created = await createRepoWorktreeCore(mainEntry, {
        branch: p.branch,
        baseBranch: snap.baselineSha,
        allowGenericBranch: true,
        commonDir: sourceGitCtx.commonDir,
      });
      if (!created.ok) {
        await rollbackCreatedContendersAsync(mainEntry.realPath, createdContenders);
        return {
          ok: false,
          error: created.error || 'worktree_create_failed',
          ...(created.detail ? { detail: created.detail } : {}),
          failedContenderId: p.id,
        };
      }
      const contenderRec = {
        id: p.id,
        label: p.label,
        modelHint: p.modelHint,
        branch: created.branch,
        worktreePath: created.worktreePath,
        cid: '',
        boundAt: null,
        createdAt: now,
        status: 'prepared',
        briefPrompt: '',
      };
      contenderRec.briefPrompt = buildContenderBriefPrompt({
        raceId,
        contender: contenderRec,
        repoRoot: mainEntry.realPath,
        sourceBranch,
        sourceHeadSha,
        baselineSha: snap.baselineSha,
        hasDirtyBaseline: snap.hasDirtyBaseline,
        skippedFilesCount: snap.skippedFiles.length,
        priorContextBody,
        sourceCid: cleanSourceCid,
        prompt: cleanPrompt,
      });
      createdContenders.push(contenderRec);
    }

    invalidateWorktreeListCache(mainEntry.realPath);
    invalidateOverviewGitCache(mainEntry.realPath);

    const race = {
      schema: RACE_SCHEMA_VERSION,
      raceId,
      slug: raceSlug,
      repoRoot: mainEntry.realPath,
      sourceWorktreePath: sourceReal,
      sourceIsPrimaryCheckout,
      sourceBranch,
      sourceHeadSha,
      baselineSha: snap.baselineSha,
      baselineIncludesSourceWip: snap.hasDirtyBaseline,
      baseBranch,
      sourceCid: cleanSourceCid,
      prompt: cleanPrompt,
      includeDirty: includeDirty !== false,
      dirtySnapshot: {
        hasDirtyBaseline: snap.hasDirtyBaseline,
        hadTrackedDirty: snap.hadTrackedDirty,
        untrackedCopiedCount: snap.untrackedCopiedCount,
        skippedFiles: snap.skippedFiles.slice(0, 40),
      },
      handoffNonce,
      status: 'active',
      winnerId: null,
      pendingLand: null,
      landedResult: null,
      createdAt: now,
      updatedAt: now,
      contenders: createdContenders,
    };

    const persistRes = mutateRacesDoc(stateDir, (doc) => {
      doc.races.unshift(race);
      return race;
    });
    if (!persistRes.ok) {
      await rollbackCreatedContendersAsync(mainEntry.realPath, createdContenders);
      return { ok: false, error: persistRes.error || 'races_store_write_failed' };
    }

    return { ok: true, race, repoRoot: mainEntry.realPath };
  });
}

/**
 * Binds an actual launched Antigravity conversation ID to a race contender AND pins
 * that conversation to the contender's worktree in `conv-worktrees/pins.json`.
 * Guards against rebinding an already-bound contender, cross-contender CID reuse, or non-active races.
 */
export async function bindRaceContenderCid(
  { raceId = '', contenderId = '', cid = '' } = {},
  opts = {}
) {
  const cleanRaceId = String(raceId || '').trim();
  const cleanContenderId = String(contenderId || '').trim().toLowerCase();
  const cleanCid = String(cid || '').trim();
  if (!RACE_ID_RE.test(cleanRaceId)) return { ok: false, error: 'invalid_race_id' };
  if (!CONTENDER_ID_RE.test(cleanContenderId)) return { ok: false, error: 'invalid_contender_id' };
  if (!SAFE_CID_RE.test(cleanCid)) return { ok: false, error: 'invalid_cascade_id' };

  const stateDir = opts.stateDir || STATE_DIR;
  const convWtDir = opts.convWtDir || CONV_WORKTREES_DIR;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();

  const updateRes = mutateRacesDoc(stateDir, (doc) => {
    const race = doc.races.find((r) => r.raceId === cleanRaceId);
    if (!race) return { ok: false, error: 'race_not_found' };
    if (race.status !== 'active') return { ok: false, error: 'race_not_active', status: race.status };
    const contender = Array.isArray(race.contenders)
      ? race.contenders.find((c) => c.id === cleanContenderId)
      : null;
    if (!contender) return { ok: false, error: 'contender_not_found' };

    if (contender.cid) {
      if (contender.cid === cleanCid) {
        return {
          ok: true,
          idempotent: true,
          raceId: race.raceId,
          repoRoot: race.repoRoot,
          contender: { ...contender },
        };
      }
      return { ok: false, error: 'contender_already_bound', existingCid: contender.cid };
    }

    for (const otherRace of doc.races) {
      if (!otherRace || otherRace.status === 'pruned') continue;
      for (const otherC of otherRace.contenders || []) {
        if (otherC?.cid === cleanCid) {
          return {
            ok: false,
            error: 'cid_already_bound',
            existingRaceId: otherRace.raceId,
            existingContenderId: otherC.id,
          };
        }
      }
    }

    contender.cid = cleanCid;
    contender.boundAt = now;
    if (contender.status === 'prepared') contender.status = 'running';
    race.updatedAt = now;
    return {
      ok: true,
      raceId: race.raceId,
      repoRoot: race.repoRoot,
      contender: { ...contender },
    };
  });
  if (!updateRes.ok) return { ok: false, error: updateRes.error || 'races_store_locked' };
  if (!updateRes.value?.ok) return updateRes.value;

  const { repoRoot, contender, idempotent } = updateRes.value;
  let pinResult = null;
  try {
    pinResult = await setConversationWorktreeBindingAsync(repoRoot, cleanCid, contender.worktreePath, { convWtDir });
  } catch {}

  return {
    ok: true,
    ...(idempotent ? { idempotent: true } : {}),
    raceId: cleanRaceId,
    contenderId: cleanContenderId,
    cid: cleanCid,
    worktreePath: contender.worktreePath,
    branch: contender.branch,
    pinnedWorktree: Boolean(pinResult?.ok),
  };
}

/**
 * Lists races persisted in `races.json`, optionally filtered to a specific repository.
 */
export async function listRaces({ repoRoot = '', includePruned = false } = {}, opts = {}) {
  const stateDir = opts.stateDir || STATE_DIR;
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };

  let targetNorm = '';
  if (repoRoot) {
    const resolved = resolveLocalProjectDir(repoRoot);
    if (!resolved) return { ok: false, error: 'invalid_project_dir' };
    const gitCtx = await resolveCommonGitDirAsync(resolved);
    const canonical = getRealPathPreserveCase(gitCtx?.mainRoot || gitCtx?.topLevel || resolved);
    if (opts.allowUnregistered !== true && !isAuthorizedProjectDir(canonical, authOpts) && !isAuthorizedProjectDir(resolved, authOpts)) {
      return { ok: false, error: 'unregistered_project_dir' };
    }
    targetNorm = normalizeRealPath(canonical);
  }

  const doc = loadRacesDoc(stateDir);
  const filtered = doc.races
    .filter((r) => {
      if (!includePruned && r.status === 'pruned') return false;
      if (targetNorm && normalizeRealPath(r.repoRoot) !== targetNorm) return false;
      return true;
    })
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .map((r) => ({
      raceId: r.raceId,
      slug: r.slug,
      repoRoot: r.repoRoot,
      sourceWorktreePath: r.sourceWorktreePath,
      sourceIsPrimaryCheckout: Boolean(r.sourceIsPrimaryCheckout),
      sourceBranch: r.sourceBranch,
      sourceHeadSha: r.sourceHeadSha,
      baselineSha: r.baselineSha || r.sourceHeadSha,
      baselineIncludesSourceWip: Boolean(r.baselineIncludesSourceWip),
      baseBranch: r.baseBranch,
      sourceCid: r.sourceCid || '',
      prompt: r.prompt,
      includeDirty: r.includeDirty !== false,
      dirtySnapshot: r.dirtySnapshot || null,
      status: r.status,
      winnerId: r.winnerId || null,
      landedResult: r.landedResult || null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      contenders: (Array.isArray(r.contenders) ? r.contenders : []).map((c) => ({
        id: c.id,
        label: c.label,
        modelHint: c.modelHint || '',
        branch: c.branch,
        worktreePath: c.worktreePath,
        cid: c.cid || '',
        boundAt: c.boundAt || null,
        status: c.status || 'prepared',
      })),
    }));

  return { ok: true, races: filtered };
}

async function reconcilePendingLandIfNeededAsync(race, stateDir, gitExec, now) {
  if (!race || race.status !== 'active' || !race.pendingLand || !race.repoRoot) return race;
  const pl = race.pendingLand;
  if (!fs.existsSync(race.repoRoot) || !pl.winnerId || !pl.preLandMainSha) return race;
  const mainHeadRes = await gitExec(race.repoRoot, ['rev-parse', '--verify', `refs/heads/${race.baseBranch || 'main'}`]);
  const curMainSha = mainHeadRes.ok ? mainHeadRes.stdout.trim() : '';
  if (!SHA40_RE.test(curMainSha) || curMainSha.toLowerCase() === String(pl.preLandMainSha).toLowerCase()) {
    return race;
  }

  let confirmed = false;
  if (pl.expectedHeadSha && SHA40_RE.test(pl.expectedHeadSha)) {
    const anc = await gitExec(race.repoRoot, ['merge-base', '--is-ancestor', pl.expectedHeadSha, curMainSha]);
    if (anc.ok) confirmed = true;
  }
  if (!confirmed && pl.branch) {
    const msgRes = await gitExec(race.repoRoot, ['log', '-1', '--format=%B', curMainSha]);
    const wtGone = !pl.worktreePath || !fs.existsSync(pl.worktreePath);
    if (msgRes.ok && msgRes.stdout.includes(pl.branch) && wtGone) confirmed = true;
  }
  if (!confirmed) return race;

  const updated = mutateRacesDoc(stateDir, (doc) => {
    const target = doc.races.find((r) => r.raceId === race.raceId);
    if (!target || target.status !== 'active') return target || race;
    target.status = 'landed';
    target.winnerId = pl.winnerId;
    target.pendingLand = null;
    target.landedResult = {
      ok: true,
      reconciled: true,
      mode: pl.mode || 'merge',
      repoRoot: target.repoRoot,
      branch: pl.branch || '',
      baseBranch: target.baseBranch || 'main',
      previousMainSha: pl.preLandMainSha,
      landedSha: curMainSha,
      landedShortSha: curMainSha.slice(0, 7),
      landedAt: now,
    };
    const w = target.contenders?.find((c) => c.id === pl.winnerId);
    if (w) w.status = 'winner_landed';
    target.updatedAt = now;
    return target;
  });
  return updated.ok && updated.value ? updated.value : race;
}

function rankRecommendedWinner(contenderViews) {
  const candidates = contenderViews.filter((c) => c.worktreeExists && c.landEligibility?.canLand);
  if (candidates.length === 0) return null;
  const vRank = { passed: 3, unverified_after_edit: 1, no_tests: 1, failed: 0 };
  const rvRank = { approved: 3, audited: 2, pending: 1, none: 0, revised: 0, hold: -1 };
  const sorted = candidates.slice().sort((a, b) => {
    const vd = (vRank[b.verificationState] ?? 0) - (vRank[a.verificationState] ?? 0);
    if (vd !== 0) return vd;
    const rd = (rvRank[b.reviewVerdict?.status] ?? 0) - (rvRank[a.reviewVerdict?.status] ?? 0);
    if (rd !== 0) return rd;
    const ta = Number(a.cost?.self?.totalTokens || Number.MAX_SAFE_INTEGER);
    const tb = Number(b.cost?.self?.totalTokens || Number.MAX_SAFE_INTEGER);
    if (ta !== tb) return ta - tb;
    const da = Number(a.diffStat?.added || 0) + Number(a.diffStat?.deleted || 0);
    const db = Number(b.diffStat?.added || 0) + Number(b.diffStat?.deleted || 0);
    return da - db;
  });
  return sorted[0]?.verificationState === 'failed' ? null : sorted[0]?.id || null;
}

/**
 * Concurrently builds `ReceiptV1` snapshots for every contender in a race for side-by-side comparison.
 */
export async function getRaceStatus(
  { raceId = '', repoRoot = '', force = false } = {},
  opts = {}
) {
  const cleanRaceId = String(raceId || '').trim();
  if (!RACE_ID_RE.test(cleanRaceId)) return { ok: false, error: 'invalid_race_id' };

  const stateDir = opts.stateDir || STATE_DIR;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const gitExec = opts.execGit || execGitStrict;
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };

  const doc = loadRacesDoc(stateDir);
  let race = doc.races.find((r) => r.raceId === cleanRaceId) || null;
  if (!race) return { ok: false, error: 'race_not_found' };

  if (repoRoot) {
    const resolved = resolveLocalProjectDir(repoRoot);
    if (!resolved) return { ok: false, error: 'invalid_project_dir' };
    const gitCtx = await resolveCommonGitDirAsync(resolved);
    const canonical = getRealPathPreserveCase(gitCtx?.mainRoot || gitCtx?.topLevel || resolved);
    if (normalizeRealPath(canonical) !== normalizeRealPath(race.repoRoot)) {
      return { ok: false, error: 'race_repo_mismatch' };
    }
  }
  if (opts.allowUnregistered !== true && !isAuthorizedProjectDir(race.repoRoot, authOpts)) {
    return { ok: false, error: 'unregistered_project_dir' };
  }

  race = await reconcilePendingLandIfNeededAsync(race, stateDir, gitExec, now);

  const buildReceiptFn = typeof opts.buildReceiptFn === 'function' ? opts.buildReceiptFn : buildEvidenceReceipt;
  const bgFn = typeof opts.bgStatesFn === 'function' ? opts.bgStatesFn : collectBackgroundTaskStates;
  const boundCids = (race.contenders || []).map((c) => c.cid).filter((id) => id && SAFE_CID_RE.test(id));
  let bgStates = {};
  if (boundCids.length > 0) {
    try {
      const bgRes = bgFn(
        { cascadeIds: boundCids },
        opts.conversationsDir ? { conversationsDir: opts.conversationsDir } : {}
      );
      if (bgRes?.ok && bgRes.states) bgStates = bgRes.states;
    } catch {}
  }

  const contenderViews = await Promise.all(
    (race.contenders || []).map(async (c) => {
      const worktreeExists = Boolean(c.worktreePath && fs.existsSync(c.worktreePath));
      let receipt = null;
      if (worktreeExists) {
        try {
          const r = await buildReceiptFn(
            {
              cid: c.cid || '',
              repoRoot: race.repoRoot,
              worktreePath: c.worktreePath,
              parentCid: race.sourceCid || null,
              raceGroupId: race.raceId,
              force: Boolean(force),
            },
            { ...opts, stateDir, now }
          );
          if (r?.ok) receipt = r;
        } catch {}
      }

      const bgInfo = c.cid ? bgStates[c.cid] || null : null;
      const isStreaming = Boolean(
        (bgInfo && Number(bgInfo.count || 0) > 0) ||
          (Array.isArray(receipt?.warnings) && receipt.warnings.includes('test_still_running'))
      );

      let runtimeStatus = 'prepared';
      if (race.status === 'landed' && race.winnerId === c.id) runtimeStatus = 'winner_landed';
      else if (c.status === 'pruned') runtimeStatus = 'pruned';
      else if (!worktreeExists) runtimeStatus = 'missing';
      else if (isStreaming) runtimeStatus = 'running';
      else if (receipt?.verificationState === 'failed' || Number(receipt?.dirtyCount || 0) > 0) runtimeStatus = 'needs_attention';
      else if (receipt?.landEligibility?.canLand && receipt?.verificationState === 'passed') runtimeStatus = 'ready';
      else if (receipt?.landEligibility?.canLand) runtimeStatus = 'landable';
      else if (c.cid) runtimeStatus = 'bound';

      const startTs = Number(c.boundAt || c.createdAt || race.createdAt || now);
      const lastActivityTs = Math.max(
        Number(receipt?.commandStats?.lastTestAt || 0),
        Number(receipt?.commandStats?.lastEditAt || 0)
      );
      const endTs =
        race.status === 'landed' && race.landedResult?.landedAt
          ? Number(race.landedResult.landedAt)
          : isStreaming || runtimeStatus === 'prepared'
            ? now
            : lastActivityTs > startTs
              ? lastActivityTs
              : now;
      const elapsedMs = Math.max(0, endTs - startTs);

      return {
        id: c.id,
        label: c.label,
        modelHint: c.modelHint || '',
        branch: c.branch,
        worktreePath: c.worktreePath,
        cid: c.cid || '',
        boundAt: c.boundAt || null,
        createdAt: c.createdAt || race.createdAt,
        status: c.status || 'prepared',
        runtimeStatus,
        isStreaming,
        elapsedMs,
        worktreeExists,
        briefPrompt: c.briefPrompt || '',
        receipt,
        verificationState: receipt?.verificationState || 'no_tests',
        commands: Array.isArray(receipt?.commands) ? receipt.commands : [],
        commandStats: receipt?.commandStats || null,
        diffStat: receipt?.diffStat || { scope: 'none', filesChanged: 0, added: 0, deleted: 0, files: [] },
        dirtyCount: Number(receipt?.dirtyCount || 0),
        ahead: Number(receipt?.ahead || 0),
        behind: Number(receipt?.behind || 0),
        cost: receipt?.cost || { available: false, self: { totalTokens: 0 }, withDescendants: { childCount: 0, combinedTotalTokens: 0 } },
        reviewVerdict: receipt?.reviewVerdict || { status: 'none' },
        headSha: receipt?.headSha || '',
        headShortSha: receipt?.headShortSha || '',
        landEligibility: receipt?.landEligibility || { canLand: false, reasons: [worktreeExists ? 'receipt_unavailable' : 'worktree_missing'], recommendedMode: 'merge' },
      };
    })
  );

  const summary = {
    totalContenders: contenderViews.length,
    boundCount: contenderViews.filter((c) => Boolean(c.cid)).length,
    passedCount: contenderViews.filter((c) => c.verificationState === 'passed').length,
    canLandCount: contenderViews.filter((c) => Boolean(c.landEligibility?.canLand)).length,
    streamingCount: contenderViews.filter((c) => c.isStreaming).length,
    recommendedWinnerId: race.status === 'active' ? rankRecommendedWinner(contenderViews) : race.winnerId || null,
  };

  return {
    ok: true,
    race: {
      raceId: race.raceId,
      slug: race.slug,
      repoRoot: race.repoRoot,
      sourceWorktreePath: race.sourceWorktreePath,
      sourceIsPrimaryCheckout: Boolean(race.sourceIsPrimaryCheckout),
      sourceBranch: race.sourceBranch,
      sourceHeadSha: race.sourceHeadSha,
      baselineSha: race.baselineSha || race.sourceHeadSha,
      baselineIncludesSourceWip: Boolean(race.baselineIncludesSourceWip),
      baseBranch: race.baseBranch,
      sourceCid: race.sourceCid || '',
      prompt: race.prompt,
      includeDirty: race.includeDirty !== false,
      dirtySnapshot: race.dirtySnapshot || null,
      status: race.status,
      winnerId: race.winnerId || null,
      landedResult: race.landedResult || null,
      crossTestResult: race.crossTestResult || null,
      losersCleaned: race.losersCleaned || [],
      losersKept: race.losersKept || [],
      createdAt: race.createdAt,
      updatedAt: race.updatedAt,
    },
    contenders: contenderViews,
    summary,
    generatedAt: now,
  };
}

/**
 * Computes quota-aware default contender presets using current `quota-state.json` (fail-closed).
 */
export async function getQuotaAwareRaceDefaults(
  { availableModels = [], count = 2, claudeFloorPct = 15, claudeAbundantPct = 35, geminiHealthyPct = 20 } = {},
  opts = {}
) {
  const stateDir = opts.stateDir || STATE_DIR;
  const quotaOpts = opts.quotaOpts || { quotaStateFile: path.join(stateDir, 'quota-state.json') };
  const quotaState = opts.quotaState !== undefined ? opts.quotaState : loadQuotaState(quotaOpts);
  return selectQuotaAwareDefaultContenders({
    quotaState,
    availableModels,
    count,
    claudeFloorPct,
    claudeAbundantPct,
    geminiHealthyPct,
  });
}

/**
 * Executes a K×K Cross-Test Matrix across all active contenders under repo lock with CAS persistence.
 */
export async function runRaceCrossTest(
  { raceId = '', contenderIds = null, testTimeoutMs = 45_000 } = {},
  opts = {}
) {
  const cleanRaceId = String(raceId || '').trim();
  if (!RACE_ID_RE.test(cleanRaceId)) return { ok: false, error: 'invalid_race_id' };

  const stateDir = opts.stateDir || STATE_DIR;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const gitExec = opts.execGit || execGitStrict;
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };

  const doc = loadRacesDoc(stateDir);
  const race = doc.races.find((r) => r.raceId === cleanRaceId) || null;
  if (!race) return { ok: false, error: 'race_not_found' };

  if (opts.allowUnregistered !== true && !isAuthorizedProjectDir(race.repoRoot, authOpts)) {
    return { ok: false, error: 'unregistered_project_dir' };
  }

  const gitCtx = await resolveCommonGitDirAsync(race.repoRoot);
  if (!gitCtx) return { ok: false, error: 'not_git_repo' };
  const mainReal = getRealPathPreserveCase(gitCtx.mainRoot || gitCtx.topLevel);
  const prot = getProtectedBranchesForRepo(gitCtx.commonDir);

  for (const contender of race.contenders || []) {
    const contain = validateRaceContenderContainment(mainReal, contender, prot);
    if (!contain.ok) return { ok: false, error: contain.error };
  }

  if (race.status !== 'active') {
    return { ok: false, error: 'race_not_active', status: race.status };
  }
  if (race.pendingLand && now - Number(race.pendingLand.startedAt || 0) < PENDING_LAND_STALE_MS) {
    return { ok: false, error: 'race_land_in_progress', winnerId: race.pendingLand.winnerId || null };
  }

  const lockFile = getRepoLockFilePath(gitCtx.commonDir, stateDir);
  return withAsyncFileLock(lockFile, async () => {
    const freshDoc = loadRacesDoc(stateDir);
    const freshRace = freshDoc.races.find((r) => r.raceId === cleanRaceId) || null;
    if (!freshRace) return { ok: false, error: 'race_not_found' };
    if (freshRace.status !== 'active') {
      return { ok: false, persisted: false, error: 'race_not_active', status: freshRace.status };
    }
    if (freshRace.pendingLand && now - Number(freshRace.pendingLand.startedAt || 0) < PENDING_LAND_STALE_MS) {
      return {
        ok: false,
        persisted: false,
        error: 'race_land_in_progress',
        winnerId: freshRace.pendingLand.winnerId || null,
      };
    }
    for (const c of freshRace.contenders || []) {
      const cContain = validateRaceContenderContainment(mainReal, c, prot);
      if (!cContain.ok) return { ok: false, persisted: false, error: cContain.error };
    }

    const preHeads = new Map();
    for (const c of freshRace.contenders || []) {
      if (c?.worktreePath && fs.existsSync(c.worktreePath)) {
        const hRes = await gitExec(getRealPathPreserveCase(c.worktreePath), ['rev-parse', '--verify', 'HEAD']);
        if (hRes.ok) preHeads.set(c.id, hRes.stdout.trim());
      }
    }

    const safeTimeout = clampTestTimeoutMs(testTimeoutMs, 45_000);
    const isSubsetRun =
      Array.isArray(contenderIds) &&
      contenderIds.length > 0 &&
      contenderIds.length < (freshRace.contenders || []).length;

    const crossTest = await runContenderCrossTestMatrix({
      race: freshRace,
      contenderIds,
      testTimeoutMs: safeTimeout,
      nodeBin: opts.nodeBin || process.execPath,
      execRunner: opts.execRunner || null,
      execGit: gitExec,
      now,
    });
    if (!crossTest?.ok) return crossTest;
    crossTest.contenderHeadShas = Object.fromEntries(preHeads.entries());

    for (const [cidKey, beforeSha] of preHeads.entries()) {
      const c = (freshRace.contenders || []).find((x) => x.id === cidKey);
      if (c?.worktreePath && fs.existsSync(c.worktreePath)) {
        const afterRes = await gitExec(getRealPathPreserveCase(c.worktreePath), ['rev-parse', '--verify', 'HEAD']);
        if (!afterRes.ok || afterRes.stdout.trim() !== beforeSha) {
          return {
            ok: false,
            persisted: false,
            error: 'contender_head_changed_during_crosstest',
            raceId: cleanRaceId,
            repoRoot: mainReal,
            crossTest,
          };
        }
      }
    }

    if (isSubsetRun) {
      return {
        ok: true,
        persisted: false,
        subsetOnly: true,
        raceId: cleanRaceId,
        repoRoot: mainReal,
        crossTest,
      };
    }

    const persistRes = mutateRacesDoc(stateDir, (d) => {
      const target = d.races.find((item) => item.raceId === cleanRaceId);
      if (!target) return { ok: false, error: 'race_not_found' };
      if (target.status !== 'active') return { ok: false, error: 'race_not_active', status: target.status };
      if (target.pendingLand && now - Number(target.pendingLand.startedAt || 0) < PENDING_LAND_STALE_MS) {
        return { ok: false, error: 'race_land_in_progress' };
      }
      target.crossTestResult = crossTest;
      target.updatedAt = now;
      return { ok: true };
    });

    if (!persistRes.ok || !persistRes.value?.ok) {
      return {
        ok: false,
        persisted: false,
        error: persistRes.value?.error || persistRes.error || 'race_state_changed',
        raceId: cleanRaceId,
        repoRoot: mainReal,
        crossTest,
      };
    }

    return {
      ok: true,
      persisted: true,
      raceId: cleanRaceId,
      repoRoot: mainReal,
      crossTest,
    };
  });
}

/**
 * Lands the winning contender into the primary branch using Wave 1's SHA-pinned CAS
 * `landWorktreeFromReceipt` guarded by an atomic CAS `pendingLand` claim.
 * When `mergeLoserTests` is enabled, copies & validates non-empty losing tests onto the winner
 * branch before landing and rolls back cleanly on any verification, commit, or merge failure.
 */
export async function landRaceWinner(
  {
    raceId = '',
    winnerId = '',
    mode = 'squash',
    commitMessage = '',
    pruneLosers = true,
    forcePruneLosers = false,
    mergeLoserTests = false,
    cid = '',
    expectedHeadSha = '',
    activeConversationCids = undefined,
  } = {},
  opts = {}
) {
  const cleanRaceId = String(raceId || '').trim();
  const cleanWinnerId = String(winnerId || '').trim().toLowerCase();
  if (!RACE_ID_RE.test(cleanRaceId)) return { ok: false, error: 'invalid_race_id' };
  if (!CONTENDER_ID_RE.test(cleanWinnerId)) return { ok: false, error: 'invalid_winner_id' };

  const stateDir = opts.stateDir || STATE_DIR;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const gitExec = opts.execGit || execGitStrict;
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };

  const doc = loadRacesDoc(stateDir);
  const race = doc.races.find((r) => r.raceId === cleanRaceId) || null;
  if (!race) return { ok: false, error: 'race_not_found' };
  if (race.status === 'landed') {
    return { ok: false, error: 'race_already_landed', winnerId: race.winnerId || null };
  }
  const winner = (race.contenders || []).find((c) => c.id === cleanWinnerId) || null;
  if (!winner) return { ok: false, error: 'contender_not_found' };

  if (opts.allowUnregistered !== true && !isAuthorizedProjectDir(race.repoRoot, authOpts)) {
    return { ok: false, error: 'unregistered_project_dir' };
  }

  const gitCtx = await resolveCommonGitDirAsync(race.repoRoot);
  if (!gitCtx) return { ok: false, error: 'not_git_repo' };
  const mainReal = getRealPathPreserveCase(gitCtx.mainRoot || gitCtx.topLevel);
  const prot = getProtectedBranchesForRepo(gitCtx.commonDir);
  const contain = validateRaceContenderContainment(mainReal, winner, prot);
  if (!contain.ok) return { ok: false, error: contain.error };

  const preMainHeadRes = await gitExec(mainReal, ['rev-parse', '--verify', `refs/heads/${race.baseBranch || 'main'}`]);
  const preLandMainSha = preMainHeadRes.ok ? preMainHeadRes.stdout.trim() : '';

  // Atomic CAS claim of `pendingLand` before invoking landWorktreeFromReceipt (prevents double-land & lock races)
  const claimToken = crypto.randomBytes(8).toString('hex');
  const claimRes = mutateRacesDoc(stateDir, (d) => {
    const r = d.races.find((item) => item.raceId === cleanRaceId);
    if (!r) return { ok: false, error: 'race_not_found' };
    if (r.status === 'landed') return { ok: false, error: 'race_already_landed', winnerId: r.winnerId || null };
    if (r.status !== 'active') return { ok: false, error: 'race_not_active', status: r.status };
    if (r.pendingLand && now - Number(r.pendingLand.startedAt || 0) < PENDING_LAND_STALE_MS) {
      return { ok: false, error: 'race_land_in_progress', winnerId: r.pendingLand.winnerId || null };
    }
    r.pendingLand = {
      token: claimToken,
      winnerId: winner.id,
      branch: winner.branch,
      worktreePath: winner.worktreePath,
      mode,
      expectedHeadSha: String(expectedHeadSha || '').trim(),
      preLandMainSha,
      startedAt: now,
    };
    r.updatedAt = now;
    return { ok: true };
  });
  if (!claimRes.ok) return { ok: false, error: claimRes.error || 'races_store_locked' };
  if (!claimRes.value?.ok) return claimRes.value;

  const releaseClaim = () => {
    mutateRacesDoc(stateDir, (d) => {
      const r = d.races.find((item) => item.raceId === cleanRaceId);
      if (r && r.pendingLand?.token === claimToken) {
        r.pendingLand = null;
        r.updatedAt = now;
      }
    });
  };

  let effectiveExpectedHeadSha = String(expectedHeadSha || '').trim();
  let unionState = null;

  if (mergeLoserTests) {
    const winnerWt = getRealPathPreserveCase(winner.worktreePath);
    if (!fs.existsSync(winnerWt)) {
      releaseClaim();
      return { ok: false, error: 'worktree_not_found' };
    }

    const baseSha = SHA40_RE.test(String(race.baselineSha || '').trim())
      ? String(race.baselineSha).trim()
      : SHA40_RE.test(String(race.sourceHeadSha || '').trim())
        ? String(race.sourceHeadSha).trim()
        : '';

    const lockFile = getRepoLockFilePath(gitCtx.commonDir, stateDir);
    const safeTimeout = clampTestTimeoutMs(opts.testTimeoutMs, 45_000);
    const unionStageRes = await withAsyncFileLock(lockFile, async () => {
      const headRes = await gitExec(winnerWt, ['rev-parse', '--verify', 'HEAD']);
      const preUnionHeadSha = headRes.ok ? headRes.stdout.trim() : '';
      if (!SHA40_RE.test(preUnionHeadSha)) {
        return { ok: false, error: 'no_head_commit', rolledBack: false };
      }
      if (effectiveExpectedHeadSha && effectiveExpectedHeadSha.toLowerCase() !== preUnionHeadSha.toLowerCase()) {
        return {
          ok: false,
          error: 'head_sha_mismatch',
          rolledBack: false,
          expectedHeadSha: effectiveExpectedHeadSha,
          actualHeadSha: preUnionHeadSha,
        };
      }

      const dirtyRes = await gitExec(winnerWt, ['status', '--porcelain', '-z']);
      if (!dirtyRes.ok || dirtyRes.stdout.length > 0) {
        return { ok: false, error: 'worktree_dirty', rolledBack: false };
      }

      const winnerDisc = await discoverContenderTestFiles(winnerWt, baseSha, { execGit: gitExec });
      const loserTestEntries = [];
      for (const loser of race.contenders || []) {
        if (!loser || loser.id === winner.id || !loser.worktreePath || !fs.existsSync(loser.worktreePath)) continue;
        const lContain = validateRaceContenderContainment(mainReal, loser, prot);
        if (!lContain.ok) continue;
        const lWt = getRealPathPreserveCase(loser.worktreePath);
        const lDisc = await discoverContenderTestFiles(lWt, baseSha, { execGit: gitExec });
        for (const relPath of lDisc.files || []) {
          loserTestEntries.push({
            fromContenderId: loser.id,
            worktreePath: lWt,
            relPath,
            sourceAbsPath: path.join(lWt, ...relPath.split('/')),
          });
        }
      }

      if (loserTestEntries.length === 0) {
        return { ok: true, applied: false, addedFiles: [] };
      }

      const plan = buildTestUnionPlan({
        winnerWorktreePath: winnerWt,
        winnerId: winner.id,
        loserTestEntries,
      });
      if (!plan.ok) {
        return { ok: false, error: plan.error || 'test_union_failed', rolledBack: true };
      }
      if (plan.entries.length === 0) {
        return { ok: true, applied: false, addedFiles: [] };
      }

      const applyRes = await applyTestUnionToWorktree({
        winnerWorktreePath: winnerWt,
        winnerOwnTests: winnerDisc.files || [],
        plan,
        nodeBin: opts.nodeBin || process.execPath,
        testTimeoutMs: safeTimeout,
        execRunner: opts.execRunner || null,
      });
      if (!applyRes.ok) {
        return {
          ok: false,
          error: 'test_union_failed',
          rolledBack: Boolean(applyRes.rolledBack),
          failedFiles: applyRes.failedFiles || [],
          verification: applyRes.verification || null,
          detail: applyRes.detail || applyRes.verification?.failureExcerpt || '',
        };
      }

      if (applyRes.addedFiles.length > 0) {
        const addRes = await gitExec(winnerWt, ['add', '--', ...applyRes.addedFiles]);
        const commitRes = addRes.ok
          ? await gitExec(winnerWt, ['commit', '-m', `test(race): merge contender tests (${cleanRaceId})`])
          : addRes;
        if (!commitRes?.ok) {
          await gitExec(winnerWt, ['reset', '--mixed', preUnionHeadSha]);
          cleanupWrittenTestArtifactsSync({
            writtenAbsPaths: applyRes.writtenAbsPaths,
            createdDirs: applyRes.createdDirs,
          });
          return {
            ok: false,
            error: 'test_union_commit_failed',
            rolledBack: true,
            detail: commitRes?.stderr || commitRes?.stdout || '',
          };
        }

        const postHeadRes = await gitExec(winnerWt, ['rev-parse', '--verify', 'HEAD']);
        const unionSha = postHeadRes.ok ? postHeadRes.stdout.trim() : '';
        if (!SHA40_RE.test(unionSha)) {
          await gitExec(winnerWt, ['reset', '--mixed', preUnionHeadSha]);
          cleanupWrittenTestArtifactsSync({
            writtenAbsPaths: applyRes.writtenAbsPaths,
            createdDirs: applyRes.createdDirs,
          });
          return { ok: false, error: 'test_union_commit_failed', rolledBack: true };
        }

        const leaseUpdate = mutateRacesDoc(stateDir, (d) => {
          const r = d.races.find((item) => item.raceId === cleanRaceId);
          if (!r || r.pendingLand?.token !== claimToken) {
            return { ok: false, error: 'pending_land_lease_lost' };
          }
          r.pendingLand.expectedHeadSha = unionSha;
          r.updatedAt = now;
          return { ok: true };
        });
        if (!leaseUpdate.ok || !leaseUpdate.value?.ok) {
          await gitExec(winnerWt, ['reset', '--mixed', preUnionHeadSha]);
          cleanupWrittenTestArtifactsSync({
            writtenAbsPaths: applyRes.writtenAbsPaths,
            createdDirs: applyRes.createdDirs,
          });
          return {
            ok: false,
            error: leaseUpdate.value?.error || leaseUpdate.error || 'pending_land_lease_lost',
            rolledBack: true,
          };
        }

        return {
          ok: true,
          applied: true,
          preUnionHeadSha,
          unionSha,
          addedFiles: applyRes.addedFiles,
          writtenAbsPaths: applyRes.writtenAbsPaths,
          createdDirs: applyRes.createdDirs,
          verification: applyRes.verification,
        };
      }

      return { ok: true, applied: false, addedFiles: [] };
    });

    if (!unionStageRes?.ok) {
      releaseClaim();
      return {
        ok: false,
        error: unionStageRes?.error || 'test_union_failed',
        rolledBack: unionStageRes?.rolledBack !== false,
        ...(unionStageRes?.expectedHeadSha ? { expectedHeadSha: unionStageRes.expectedHeadSha } : {}),
        ...(unionStageRes?.actualHeadSha ? { actualHeadSha: unionStageRes.actualHeadSha } : {}),
        ...(unionStageRes?.detail ? { detail: unionStageRes.detail } : {}),
        ...(unionStageRes?.failedFiles ? { failedFiles: unionStageRes.failedFiles } : {}),
        ...(unionStageRes?.verification ? { verification: unionStageRes.verification } : {}),
        raceId: cleanRaceId,
        winnerId: winner.id,
        losersCleaned: [],
        losersKept: (race.contenders || [])
          .filter((c) => c.id !== winner.id)
          .map((l) => ({ contenderId: l.id, branch: l.branch, worktreePath: l.worktreePath, reason: 'test_union_failed' })),
      };
    }

    if (unionStageRes.applied) {
      unionState = unionStageRes;
      effectiveExpectedHeadSha = unionStageRes.unionSha;
    }
  }

  const rollbackUnionCommitIfNeededAsync = async () => {
    if (!unionState?.applied) return;
    try {
      const winnerWt = getRealPathPreserveCase(winner.worktreePath);
      if (!fs.existsSync(winnerWt)) return;
      const curHeadRes = await gitExec(winnerWt, ['rev-parse', '--verify', 'HEAD']);
      const curHead = curHeadRes.ok ? curHeadRes.stdout.trim() : '';
      if (curHead && curHead.toLowerCase() === unionState.unionSha.toLowerCase()) {
        await gitExec(winnerWt, ['reset', '--mixed', unionState.preUnionHeadSha]);
        cleanupWrittenTestArtifactsSync({
          writtenAbsPaths: unionState.writtenAbsPaths,
          createdDirs: unionState.createdDirs,
        });
      }
    } catch {}
  };

  // STEP 1 (Atomic Gate): Land winner via Wave 1 SHA-pinned CAS landing
  let landRes = null;
  try {
    const landFn = typeof opts.landWorktreeFn === 'function' ? opts.landWorktreeFn : landWorktreeFromReceipt;
    landRes = await landFn(
      {
        repoRoot: mainReal,
        worktreePath: winner.worktreePath,
        branch: winner.branch,
        mode,
        commitMessage,
        deleteBranch: true,
        removeWorktree: true,
        cid: cid || winner.cid || '',
        expectedHeadSha: effectiveExpectedHeadSha,
        ...(Array.isArray(activeConversationCids) ? { activeConversationCids } : {}),
      },
      { ...opts, stateDir, now }
    );
  } catch (err) {
    try {
      await rollbackUnionCommitIfNeededAsync();
    } finally {
      releaseClaim();
    }
    return {
      ok: false,
      error: 'winner_land_threw',
      detail: String(err?.message || err || ''),
      raceId: cleanRaceId,
      repoRoot: mainReal,
      winnerId: winner.id,
      losersCleaned: [],
      losersKept: (race.contenders || [])
        .filter((c) => c.id !== winner.id)
        .map((l) => ({ contenderId: l.id, branch: l.branch, worktreePath: l.worktreePath, reason: 'winner_land_threw' })),
    };
  }

  if (!landRes || !landRes.ok) {
    try {
      if (!landRes?.landed) {
        await rollbackUnionCommitIfNeededAsync();
      }
    } finally {
      releaseClaim();
    }
    const losers = (race.contenders || []).filter((c) => c.id !== winner.id);
    return {
      ok: false,
      error: landRes?.error || 'winner_land_failed',
      ...(landRes?.landed ? { landed: true, repoRoot: mainReal } : {}),
      ...(landRes?.detail ? { detail: landRes.detail } : {}),
      ...(landRes?.conflictFiles ? { conflictFiles: landRes.conflictFiles } : {}),
      ...(landRes?.recommendedMode ? { recommendedMode: landRes.recommendedMode } : {}),
      ...(landRes?.expectedHeadSha ? { expectedHeadSha: landRes.expectedHeadSha } : {}),
      ...(landRes?.actualHeadSha ? { actualHeadSha: landRes.actualHeadSha } : {}),
      ...(landRes?.indexLocked !== undefined ? { indexLocked: landRes.indexLocked } : {}),
      raceId: cleanRaceId,
      winnerId: winner.id,
      landResult: landRes || null,
      losersCleaned: [],
      losersKept: losers.map((l) => ({ contenderId: l.id, branch: l.branch, worktreePath: l.worktreePath, reason: 'winner_land_failed' })),
    };
  }

  const testUnionSummary = unionState?.applied
    ? {
        merged: true,
        addedFiles: unionState.addedFiles,
        preUnionHeadSha: unionState.preUnionHeadSha,
        unionSha: unionState.unionSha,
        verification: unionState.verification,
      }
    : mergeLoserTests
      ? { merged: false, addedFiles: [] }
      : null;

  const persistedLandResult = {
    ...landRes,
    ...(testUnionSummary ? { testUnion: testUnionSummary } : {}),
    landedAt: now,
  };
  mutateRacesDoc(stateDir, (d) => {
    const r = d.races.find((item) => item.raceId === cleanRaceId);
    if (!r) return;
    r.status = 'landed';
    r.winnerId = winner.id;
    r.pendingLand = null;
    r.landedResult = persistedLandResult;
    r.updatedAt = now;
    const w = r.contenders?.find((c) => c.id === winner.id);
    if (w) w.status = 'winner_landed';
  });

  // STEP 2 (Post-Landing Loser Cleanup): ONLY reached after winner landed successfully
  const losers = (race.contenders || []).filter((c) => c.id !== winner.id);
  const losersCleaned = [];
  const losersKept = [];

  if (pruneLosers !== false && losers.length > 0) {
    const lockFile = getRepoLockFilePath(gitCtx.commonDir, stateDir);
    const pruneLockRes = await withAsyncFileLock(lockFile, async () => {
      for (const loser of losers) {
        const res = await safeRemoveContenderWorktreeAsync(
          mainReal,
          gitCtx.commonDir,
          race,
          loser,
          {
            allowUnmerged: true,
            allowDirty: Boolean(forcePruneLosers),
            allowActiveStreaming: Boolean(forcePruneLosers),
            callerCid: cid || winner.cid || '',
            baseBranch: landRes.baseBranch || race.baseBranch || 'main',
          },
          { ...opts, stateDir, now }
        );
        if (res.removed) losersCleaned.push(res);
        else losersKept.push(res);
      }
      return { ok: true };
    });
    if (!pruneLockRes?.ok) {
      for (const loser of losers) {
        if (!losersCleaned.some((x) => x.contenderId === loser.id) && !losersKept.some((x) => x.contenderId === loser.id)) {
          losersKept.push({
            contenderId: loser.id,
            branch: loser.branch,
            worktreePath: loser.worktreePath,
            removed: false,
            branchDeleted: false,
            reason: pruneLockRes?.error || 'repo_landing_busy',
          });
        }
      }
    }
  } else if (pruneLosers === false) {
    for (const loser of losers) {
      losersKept.push({
        contenderId: loser.id,
        branch: loser.branch,
        worktreePath: loser.worktreePath,
        removed: false,
        branchDeleted: false,
        reason: 'prune_losers_disabled',
      });
    }
  }

  mutateRacesDoc(stateDir, (d) => {
    const r = d.races.find((item) => item.raceId === cleanRaceId);
    if (!r) return;
    for (const cleaned of losersCleaned) {
      const c = r.contenders?.find((item) => item.id === cleaned.contenderId);
      if (c) c.status = 'pruned';
    }
    r.losersCleaned = losersCleaned;
    r.losersKept = losersKept;
    r.updatedAt = now;
  });

  invalidateWorktreeListCache(mainReal);
  invalidateOverviewGitCache(mainReal);

  return {
    ok: true,
    raceId: cleanRaceId,
    repoRoot: mainReal,
    winnerId: winner.id,
    landResult: persistedLandResult,
    losersCleaned,
    losersKept,
  };
}

/**
 * Cleans up a cancelled or finished race's worktrees and record.
 */
export async function pruneRace(
  { raceId = '', force = false, cid = '' } = {},
  opts = {}
) {
  const cleanRaceId = String(raceId || '').trim();
  if (!RACE_ID_RE.test(cleanRaceId)) return { ok: false, error: 'invalid_race_id' };

  const stateDir = opts.stateDir || STATE_DIR;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const authOpts = {
    authorizedDirs: opts.authorizedDirs,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir: opts.convWtDir || CONV_WORKTREES_DIR,
  };

  const doc = loadRacesDoc(stateDir);
  const race = doc.races.find((r) => r.raceId === cleanRaceId) || null;
  if (!race) return { ok: false, error: 'race_not_found' };
  if (race.pendingLand && now - Number(race.pendingLand.startedAt || 0) < PENDING_LAND_STALE_MS) {
    return {
      ok: false,
      error: 'race_landing_in_progress',
      raceId: cleanRaceId,
      winnerId: race.pendingLand.winnerId || null,
    };
  }

  if (opts.allowUnregistered !== true && !isAuthorizedProjectDir(race.repoRoot, authOpts)) {
    return { ok: false, error: 'unregistered_project_dir' };
  }

  const gitCtx = await resolveCommonGitDirAsync(race.repoRoot);
  if (!gitCtx) return { ok: false, error: 'not_git_repo' };
  const mainReal = getRealPathPreserveCase(gitCtx.mainRoot || gitCtx.topLevel);
  const lockFile = getRepoLockFilePath(gitCtx.commonDir, stateDir);

  return withAsyncFileLock(lockFile, async () => {
    const lockedDoc = loadRacesDoc(stateDir);
    const lockedRace = lockedDoc.races.find((r) => r.raceId === cleanRaceId) || race;
    if (lockedRace.pendingLand && now - Number(lockedRace.pendingLand.startedAt || 0) < PENDING_LAND_STALE_MS) {
      return {
        ok: false,
        error: 'race_landing_in_progress',
        raceId: cleanRaceId,
        winnerId: lockedRace.pendingLand.winnerId || null,
      };
    }
    const removedContenders = [];
    const keptContenders = [];

    for (const contender of lockedRace.contenders || []) {
      if (lockedRace.status === 'landed' && lockedRace.winnerId === contender.id && !fs.existsSync(contender.worktreePath)) {
        continue;
      }
      const res = await safeRemoveContenderWorktreeAsync(
        mainReal,
        gitCtx.commonDir,
        lockedRace,
        contender,
        {
          allowUnmerged: Boolean(force),
          allowDirty: Boolean(force),
          allowActiveStreaming: Boolean(force),
          callerCid: cid || '',
          baseBranch: lockedRace.baseBranch || 'main',
        },
        { ...opts, stateDir, now }
      );
      if (res.removed) removedContenders.push(res);
      else keptContenders.push(res);
    }

    const allCleaned = keptContenders.length === 0;
    let finalRaceStatus = lockedRace.status;
    mutateRacesDoc(stateDir, (d) => {
      const r = d.races.find((item) => item.raceId === cleanRaceId);
      if (!r) return;
      for (const rm of removedContenders) {
        const c = r.contenders?.find((item) => item.id === rm.contenderId);
        if (c && c.status !== 'winner_landed') c.status = 'pruned';
      }
      if (allCleaned) {
        if (r.status !== 'landed') r.status = 'pruned';
        r.losersKept = [];
      } else if (r.status === 'landed') {
        r.losersKept = keptContenders;
      }
      finalRaceStatus = r.status;
      r.updatedAt = now;
    });

    invalidateWorktreeListCache(mainReal);
    invalidateOverviewGitCache(mainReal);

    if (!allCleaned) {
      return {
        ok: false,
        error: 'protected_worktrees_remaining',
        requiresForce: keptContenders.some((k) =>
          k.reason === 'worktree_dirty' || k.reason === 'branch_unmerged' || k.reason === 'contender_still_running'
        ),
        raceId: cleanRaceId,
        repoRoot: mainReal,
        removedContenders,
        keptContenders,
      };
    }

    return {
      ok: true,
      raceId: cleanRaceId,
      repoRoot: mainReal,
      status: finalRaceStatus === 'landed' ? 'landed' : 'pruned',
      removedContenders,
      keptContenders: [],
    };
  });
}

export async function handleRaceRpc(action, payload = {}, opts = {}) {
  switch (action) {
    case 'prepareForkAndRace':
      return prepareForkAndRace(payload, opts);
    case 'bindRaceContenderCid':
      return bindRaceContenderCid(payload, opts);
    case 'listRaces':
      return listRaces(payload, opts);
    case 'getRaceStatus':
      return getRaceStatus(payload, opts);
    case 'landRaceWinner':
      return landRaceWinner(payload, opts);
    case 'pruneRace':
      return pruneRace(payload, opts);
    case 'getQuotaAwareRaceDefaults':
      return getQuotaAwareRaceDefaults(payload, opts);
    case 'runRaceCrossTest':
      return runRaceCrossTest(payload, opts);
    default:
      return { ok: false, error: `unknown_race_action:${action}` };
  }
}
