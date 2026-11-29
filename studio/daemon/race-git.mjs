/**
 * AGY Studio v2.0 — Pure Git Snapshot & Safe Race Worktree Leaf Helpers (`studio/daemon/race-git.mjs`)
 *
 * Acyclic leaf module imported by `studio/daemon/race-service.mjs`:
 * - Read-only lossless dirty baseline snapshot (`git stash create` + isolated temp `GIT_INDEX_FILE`
 *   + filtered untracked regular files + `commit-tree -p sourceHeadSha`, zero mutation to source).
 * - Tamper-proof `race/*` branch & `<main>-wt/` path containment guards.
 * - Safe contender worktree & CAS branch removal respecting foreign active CIDs, active streaming
 *   conversations, modified governance files, and Windows `node_modules` junctions.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NATIVE_PROJECTS_DIR, readJsonOrFallback } from '../../core/daemon/env.mjs';
import {
  CONV_WORKTREES_DIR,
  SAFE_CID_RE,
  SAFE_SLUG_RE,
  listRepoWorktreesAsync,
  removeRepoWorktreeAsync,
} from '../../core/daemon/worktrees.mjs';
import {
  ACTIVE_CID_TTL_MS,
  ensureNodeModulesExcludedIfNeededAsync,
  getProtectedBranchesForRepo,
  isAllowedLocalGovernanceFileRel,
  normalizeRealPath,
  writeAtomicUtf8,
} from '../plugin/maga-git-workflow/lib/worktree-core.mjs';
import { collectBackgroundTaskStates } from './bg-task-status.mjs';
import { execGitStrict } from './receipt-service.mjs';

export const SHA40_RE = /^[0-9a-f]{40}$/i;
export const MAX_RACE_SLUG_LEN = 40;

const MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_UNTRACKED_FILES = 200;
const BINARY_SNIFF_BYTES = 8192;
const SNAPSHOT_GIT_TIMEOUT_MS = 30_000;
const SNAPSHOT_GIT_MAX_BUFFER = 8 * 1024 * 1024;

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.psd',
  '.pdf', '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar',
  '.dmg', '.pkg', '.exe', '.msi', '.dll', '.so', '.dylib', '.bin', '.wasm',
  '.o', '.a', '.obj', '.lib', '.class', '.jar', '.war', '.pyc', '.pyo',
  '.sqlite', '.sqlite3', '.db', '.db-wal', '.db-shm',
  '.mp3', '.mp4', '.mov', '.avi', '.mkv', '.wav', '.flac', '.ogg', '.webm',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.parquet', '.arrow', '.feather', '.h5', '.hdf5', '.onnx', '.safetensors', '.ckpt', '.pt', '.pth',
]);

export function sanitizeInlineText(raw, maxLen = 160) {
  return String(raw || '')
    .replace(/[\r\n\t\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function execGitWithInput(
  absDir,
  args,
  {
    timeoutMs = SNAPSHOT_GIT_TIMEOUT_MS,
    maxBuffer = SNAPSHOT_GIT_MAX_BUFFER,
    optionalLocks = true,
    extraEnv = null,
    input = undefined,
  } = {}
) {
  return new Promise((resolve) => {
    const gitArgs = ['-C', absDir, '-c', 'core.fsmonitor=false', ...args];
    const env = {
      ...process.env,
      ...(optionalLocks ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
      ...(extraEnv || {}),
    };
    const child = execFile(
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
          });
          return;
        }
        resolve({
          ok: false,
          code: typeof err.code === 'number' ? err.code : -1,
          stdout: String(stdout || ''),
          stderr: String(stderr || err.message || ''),
          timedOut: Boolean(err.killed && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL')),
        });
      }
    );
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

export function hasIndexLock(gitDir) {
  if (!gitDir) return false;
  try {
    return fs.existsSync(path.join(gitDir, 'index.lock'));
  } catch {
    return false;
  }
}

export function hasInProgressGitOp(gitDir) {
  if (!gitDir) return '';
  for (const marker of ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'BISECT_LOG', 'SQUASH_MSG']) {
    try {
      if (fs.existsSync(path.join(gitDir, marker))) return marker;
    } catch {}
  }
  return '';
}

export function isPathStrictlyInsideDir(parentDir, candidatePath) {
  if (!parentDir || !candidatePath) return false;
  const parentNorm = normalizeRealPath(parentDir).replace(/[\\/]+$/, '');
  const candNorm = normalizeRealPath(candidatePath).replace(/[\\/]+$/, '');
  if (!parentNorm || !candNorm || candNorm === parentNorm) return false;
  const sep = parentNorm.includes('\\') && !parentNorm.includes('/') ? '\\' : path.sep;
  return candNorm.startsWith(`${parentNorm}${sep}`);
}

export function getExpectedWorktreeParent(mainReal) {
  return path.join(path.dirname(mainReal), `${path.basename(mainReal)}-wt`);
}

export function sanitizeRaceSlug(rawSlug, now = Date.now()) {
  const raw = typeof rawSlug === 'string' ? rawSlug.trim() : '';
  if (!raw) {
    const d = new Date(now);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const suffix = crypto.randomBytes(2).toString('hex');
    return { ok: true, slug: `r-${mm}${dd}-${suffix}` };
  }
  if (raw.includes('..') || raw.includes('/') || raw.includes('\\') || raw.startsWith('-')) {
    return { ok: false, error: 'invalid_race_slug' };
  }
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, MAX_RACE_SLUG_LEN)
    .replace(/[.-]+$/g, '');
  if (
    !normalized ||
    normalized.length > MAX_RACE_SLUG_LEN ||
    !SAFE_SLUG_RE.test(normalized) ||
    normalized.includes('..') ||
    normalized.endsWith('.lock')
  ) {
    return { ok: false, error: 'invalid_race_slug' };
  }
  return { ok: true, slug: normalized };
}

function isLikelyBinaryFile(absPath, relPath) {
  const ext = path.extname(relPath).toLowerCase();
  if (ext && BINARY_EXTENSIONS.has(ext)) return true;
  let fd = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const buf = Buffer.allocUnsafe(BINARY_SNIFF_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, BINARY_SNIFF_BYTES, 0);
    if (bytesRead <= 0) return false;
    return buf.subarray(0, bytesRead).includes(0);
  } catch {
    return true;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

export function filterUntrackedFilesForSnapshot(sourceReal, rawRelPaths) {
  const accepted = [];
  const skipped = [];
  let totalBytes = 0;

  for (const raw of Array.isArray(rawRelPaths) ? rawRelPaths : []) {
    if (!raw || typeof raw !== 'string') continue;
    const rel = raw.replace(/\\/g, '/').trim();
    if (!rel) continue;

    const segs = rel.split('/');
    const hasUnsafeSeg =
      rel.startsWith('/') ||
      /^[a-zA-Z]:/.test(rel) ||
      /[\x00-\x1F\x7F]/.test(rel) ||
      segs.some((s) => !s || s === '.' || s === '..');
    if (hasUnsafeSeg) {
      skipped.push({ path: sanitizeInlineText(rel, 160), reason: 'unsafe_path', bytes: 0 });
      continue;
    }
    if (segs.some((s) => s.toLowerCase() === '.git' || s.toLowerCase() === 'node_modules')) {
      skipped.push({ path: rel, reason: 'excluded_directory', bytes: 0 });
      continue;
    }
    if (isAllowedLocalGovernanceFileRel(rel)) {
      continue;
    }

    const absPath = path.join(sourceReal, ...segs);
    const lst = fs.lstatSync(absPath, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) {
      skipped.push({ path: rel, reason: 'symlink_or_non_file', bytes: 0 });
      continue;
    }
    if (!isPathStrictlyInsideDir(sourceReal, absPath)) {
      skipped.push({ path: rel, reason: 'path_outside_source', bytes: 0 });
      continue;
    }
    if (lst.size > MAX_UNTRACKED_FILE_BYTES) {
      skipped.push({ path: rel, reason: 'file_too_large', bytes: lst.size });
      continue;
    }
    if (isLikelyBinaryFile(absPath, rel)) {
      skipped.push({ path: rel, reason: 'binary_file', bytes: lst.size });
      continue;
    }
    if (accepted.length >= MAX_UNTRACKED_FILES) {
      skipped.push({ path: rel, reason: 'file_count_limit', bytes: lst.size });
      continue;
    }
    if (totalBytes + lst.size > MAX_UNTRACKED_TOTAL_BYTES) {
      skipped.push({ path: rel, reason: 'total_size_budget_exceeded', bytes: lst.size });
      continue;
    }

    totalBytes += lst.size;
    accepted.push({ rel, absPath, bytes: lst.size });
  }

  return { accepted, skipped, totalBytes };
}

async function resolveCommitAuthorFallbackEnvAsync(cwd) {
  const [nameRes, emailRes] = await Promise.all([
    execGitStrict(cwd, ['config', '--get', 'user.name'], { timeoutMs: 2000 }),
    execGitStrict(cwd, ['config', '--get', 'user.email'], { timeoutMs: 2000 }),
  ]);
  const extra = {};
  if (!nameRes.ok || !nameRes.stdout.trim()) {
    extra.GIT_AUTHOR_NAME = 'AGY Studio Race Snapshot';
    extra.GIT_COMMITTER_NAME = 'AGY Studio Race Snapshot';
  }
  if (!emailRes.ok || !emailRes.stdout.trim()) {
    extra.GIT_AUTHOR_EMAIL = 'race@agy-studio.local';
    extra.GIT_COMMITTER_EMAIL = 'race@agy-studio.local';
  }
  return extra;
}

/**
 * Builds a deterministic, read-only baseline snapshot commit without mutating `sourceReal`'s
 * working tree, index, HEAD, or `refs/stash`.
 */
export async function buildReadOnlyBaselineSnapshotAsync({
  sourceReal,
  sourceHeadSha,
  sourceHeadTreeSha,
  sourceBranch,
  includeDirty,
}) {
  if (!includeDirty) {
    return {
      ok: true,
      baselineSha: sourceHeadSha,
      hasDirtyBaseline: false,
      hadTrackedDirty: false,
      untrackedCopiedCount: 0,
      skippedFiles: [],
    };
  }

  const unmergedRes = await execGitStrict(sourceReal, ['ls-files', '-u'], { timeoutMs: 5000 });
  if (!unmergedRes.ok) {
    return { ok: false, error: 'source_git_inspect_failed', detail: unmergedRes.stderr.trim() };
  }
  if (unmergedRes.stdout.trim()) {
    return { ok: false, error: 'source_index_unmerged' };
  }

  const [stashRes, untrackedRes] = await Promise.all([
    execGitWithInput(sourceReal, ['stash', 'create'], { timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS, optionalLocks: true }),
    execGitWithInput(sourceReal, ['ls-files', '--others', '--exclude-standard', '-z'], {
      timeoutMs: 10_000,
      optionalLocks: true,
    }),
  ]);
  if (!stashRes.ok) {
    return { ok: false, error: 'stash_create_failed', detail: stashRes.stderr.trim() };
  }
  if (!untrackedRes.ok) {
    return { ok: false, error: 'untracked_list_failed', detail: untrackedRes.stderr.trim() };
  }

  const stashSha = stashRes.stdout.trim();
  let baseTreeSha = sourceHeadTreeSha;
  let hadTrackedDirty = false;
  if (stashSha) {
    if (!SHA40_RE.test(stashSha)) {
      return { ok: false, error: 'invalid_stash_sha' };
    }
    const [parentRes, treeRes] = await Promise.all([
      execGitStrict(sourceReal, ['rev-parse', '--verify', `${stashSha}^1`]),
      execGitStrict(sourceReal, ['rev-parse', '--verify', `${stashSha}^{tree}`]),
    ]);
    if (!parentRes.ok || parentRes.stdout.trim().toLowerCase() !== sourceHeadSha.toLowerCase()) {
      return { ok: false, error: 'source_head_changed_during_snapshot' };
    }
    if (!treeRes.ok || !SHA40_RE.test(treeRes.stdout.trim())) {
      return { ok: false, error: 'invalid_stash_tree' };
    }
    baseTreeSha = treeRes.stdout.trim();
    hadTrackedDirty = true;
  }

  const rawUntracked = untrackedRes.stdout ? untrackedRes.stdout.split('\0').filter(Boolean) : [];
  const { accepted, skipped } = filterUntrackedFilesForSnapshot(sourceReal, rawUntracked);

  if (!hadTrackedDirty && accepted.length === 0) {
    return {
      ok: true,
      baselineSha: sourceHeadSha,
      hasDirtyBaseline: false,
      hadTrackedDirty: false,
      untrackedCopiedCount: 0,
      skippedFiles: skipped,
    };
  }

  const tmpIdxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-race-idx-'));
  const tmpIndexFile = path.join(tmpIdxDir, 'index');
  try {
    const idxEnv = { GIT_INDEX_FILE: tmpIndexFile };
    const readTreeRes = await execGitWithInput(sourceReal, ['read-tree', baseTreeSha], {
      extraEnv: idxEnv,
      optionalLocks: true,
    });
    if (!readTreeRes.ok) {
      return { ok: false, error: 'snapshot_read_tree_failed', detail: readTreeRes.stderr.trim() };
    }

    if (accepted.length > 0) {
      const nulList = `${accepted.map((f) => f.rel).join('\0')}\0`;
      const addRes = await execGitWithInput(sourceReal, ['update-index', '--add', '-z', '--stdin'], {
        extraEnv: idxEnv,
        input: nulList,
        optionalLocks: true,
      });
      if (!addRes.ok) {
        return { ok: false, error: 'snapshot_update_index_failed', detail: addRes.stderr.trim() };
      }
    }

    const writeTreeRes = await execGitWithInput(sourceReal, ['write-tree'], {
      extraEnv: idxEnv,
      optionalLocks: true,
    });
    if (!writeTreeRes.ok || !SHA40_RE.test(writeTreeRes.stdout.trim())) {
      return { ok: false, error: 'snapshot_write_tree_failed', detail: writeTreeRes.stderr.trim() };
    }
    const finalTreeSha = writeTreeRes.stdout.trim();

    if (finalTreeSha.toLowerCase() === sourceHeadTreeSha.toLowerCase()) {
      return {
        ok: true,
        baselineSha: sourceHeadSha,
        hasDirtyBaseline: false,
        hadTrackedDirty,
        untrackedCopiedCount: 0,
        skippedFiles: skipped,
      };
    }

    const authorEnv = await resolveCommitAuthorFallbackEnvAsync(sourceReal);
    const shortSha = sourceHeadSha.slice(0, 7);
    const msg = `chore(race): snapshot baseline from ${sourceBranch || 'HEAD'}@${shortSha}`;
    const commitRes = await execGitWithInput(
      sourceReal,
      ['commit-tree', finalTreeSha, '-p', sourceHeadSha, '-m', msg],
      { extraEnv: { ...idxEnv, ...authorEnv }, optionalLocks: true }
    );
    if (!commitRes.ok || !SHA40_RE.test(commitRes.stdout.trim())) {
      return { ok: false, error: 'snapshot_commit_tree_failed', detail: commitRes.stderr.trim() };
    }

    return {
      ok: true,
      baselineSha: commitRes.stdout.trim(),
      hasDirtyBaseline: true,
      hadTrackedDirty,
      untrackedCopiedCount: accepted.length,
      skippedFiles: skipped,
    };
  } finally {
    try {
      fs.rmSync(tmpIdxDir, { recursive: true, force: true });
    } catch {}
  }
}

function unlinkNodeModulesJunctionIfPresent(wtPath) {
  const wtNm = path.join(wtPath, 'node_modules');
  try {
    const st = fs.lstatSync(wtNm, { throwIfNoEntry: false });
    if (st && st.isSymbolicLink()) {
      try {
        fs.unlinkSync(wtNm);
      } catch {
        fs.rmdirSync(wtNm);
      }
    }
  } catch {}
}

export async function rollbackCreatedContendersAsync(mainReal, createdList) {
  for (let i = createdList.length - 1; i >= 0; i -= 1) {
    const item = createdList[i];
    if (!item) continue;
    try {
      unlinkNodeModulesJunctionIfPresent(item.worktreePath);
      await execGitStrict(mainReal, ['worktree', 'remove', '--force', '--', item.worktreePath], {
        timeoutMs: 10_000,
        optionalLocks: false,
      });
    } catch {}
    try {
      await execGitStrict(mainReal, ['branch', '-D', '--', item.branch], {
        timeoutMs: 5000,
        optionalLocks: false,
      });
    } catch {}
  }
  await execGitStrict(mainReal, ['worktree', 'prune'], { timeoutMs: 5000, optionalLocks: false });
}

export function validateRaceContenderContainment(mainReal, contender, protectedBranches) {
  const branch = String(contender?.branch || '').trim();
  const wtPath = String(contender?.worktreePath || '').trim();
  if (!branch || !branch.startsWith('race/') || protectedBranches.has(branch)) {
    return { ok: false, error: 'unsafe_race_branch' };
  }
  if (!wtPath) return { ok: false, error: 'unsafe_race_worktree_path' };
  const wtParent = getExpectedWorktreeParent(mainReal);
  if (!isPathStrictlyInsideDir(wtParent, wtPath)) {
    return { ok: false, error: 'unsafe_race_worktree_path' };
  }
  if (normalizeRealPath(wtPath) === normalizeRealPath(mainReal)) {
    return { ok: false, error: 'cannot_target_main_worktree' };
  }
  return { ok: true, branch, worktreePath: wtPath };
}

function removePinForWorktreeIfPresent(convWtDir, targetPath) {
  const pinsFile = path.join(convWtDir, 'pins.json');
  const pinsDoc = readJsonOrFallback(pinsFile, null);
  if (!pinsDoc || typeof pinsDoc.pins !== 'object' || !pinsDoc.pins) return;
  const targetNorm = normalizeRealPath(targetPath);
  let changed = false;
  const nextPins = { ...pinsDoc.pins };
  for (const [cidKey, pin] of Object.entries(nextPins)) {
    if (pin?.worktreePath && normalizeRealPath(pin.worktreePath) === targetNorm) {
      delete nextPins[cidKey];
      changed = true;
    }
  }
  if (changed) {
    try {
      writeAtomicUtf8(pinsFile, `${JSON.stringify({ schema: 1, pins: nextPins }, null, 2)}\n`);
    } catch {}
  }
}

async function isContenderConversationActiveAsync(cid, opts = {}) {
  const cleanCid = typeof cid === 'string' ? cid.trim() : '';
  if (!cleanCid || !SAFE_CID_RE.test(cleanCid)) return false;
  const bgFn = typeof opts.bgStatesFn === 'function' ? opts.bgStatesFn : collectBackgroundTaskStates;
  try {
    const res = bgFn(
      { cascadeIds: [cleanCid] },
      opts.conversationsDir ? { conversationsDir: opts.conversationsDir } : {}
    );
    const st = res?.states?.[cleanCid];
    return Boolean(st && Number(st.count || 0) > 0);
  } catch {
    return false;
  }
}

export async function safeRemoveContenderWorktreeAsync(
  mainReal,
  commonDir,
  race,
  contender,
  {
    allowUnmerged = false,
    allowDirty = false,
    allowActiveStreaming = false,
    callerCid = '',
    baseBranch = 'main',
  } = {},
  opts = {}
) {
  const gitExec = opts.execGit || execGitStrict;
  const convWtDir = opts.convWtDir || CONV_WORKTREES_DIR;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const prot = getProtectedBranchesForRepo(commonDir);

  const check = validateRaceContenderContainment(mainReal, contender, prot);
  if (!check.ok) {
    return {
      contenderId: contender.id,
      branch: contender.branch,
      worktreePath: contender.worktreePath,
      removed: false,
      branchDeleted: false,
      reason: check.error,
    };
  }

  const branchRef = `refs/heads/${check.branch}`;
  const listRes = await listRepoWorktreesAsync(mainReal, { force: true, includeStats: false, convWtDir });
  const targetNorm = normalizeRealPath(check.worktreePath);
  const liveEntry = Array.isArray(listRes.worktrees)
    ? listRes.worktrees.find(
        (w) => normalizeRealPath(w.realPath) === targetNorm || normalizeRealPath(w.path) === targetNorm
      )
    : null;

  if (!liveEntry || liveEntry.prunable) {
    if (liveEntry?.prunable) {
      await gitExec(mainReal, ['worktree', 'prune'], { timeoutMs: 8000, optionalLocks: false });
    }
    removePinForWorktreeIfPresent(convWtDir, check.worktreePath);
    let branchDeleted = false;
    const refRes = await gitExec(mainReal, ['rev-parse', '--verify', '--quiet', branchRef], { optionalLocks: false });
    if (refRes.ok && SHA40_RE.test(refRes.stdout.trim())) {
      const refSha = refRes.stdout.trim();
      let canDelete = allowUnmerged || (race.baselineSha && refSha.toLowerCase() === race.baselineSha.toLowerCase());
      if (!canDelete) {
        const anc = await gitExec(mainReal, ['merge-base', '--is-ancestor', refSha, `refs/heads/${baseBranch}`], {
          optionalLocks: false,
        });
        canDelete = anc.ok;
      }
      if (canDelete) {
        const delRes = await gitExec(mainReal, ['update-ref', '-d', branchRef, refSha], { optionalLocks: false });
        branchDeleted = delRes.ok;
      } else {
        return {
          contenderId: contender.id,
          branch: check.branch,
          worktreePath: check.worktreePath,
          removed: false,
          branchDeleted: false,
          reason: 'branch_unmerged',
        };
      }
    }
    return {
      contenderId: contender.id,
      branch: check.branch,
      worktreePath: check.worktreePath,
      removed: true,
      alreadyGone: true,
      branchDeleted,
    };
  }

  if (liveEntry.isMain) {
    return { contenderId: contender.id, branch: check.branch, worktreePath: check.worktreePath, removed: false, branchDeleted: false, reason: 'cannot_remove_main_worktree' };
  }
  if (liveEntry.locked) {
    return { contenderId: contender.id, branch: check.branch, worktreePath: check.worktreePath, removed: false, branchDeleted: false, reason: 'worktree_locked' };
  }
  if (liveEntry.branch && liveEntry.branch !== check.branch) {
    return { contenderId: contender.id, branch: check.branch, worktreePath: check.worktreePath, removed: false, branchDeleted: false, reason: 'branch_mismatch' };
  }

  const allowedCids = new Set(
    [contender.cid, race.sourceCid, callerCid]
      .map((c) => String(c || '').trim())
      .filter(Boolean)
  );
  const activeBounds = Array.isArray(liveEntry.boundCids)
    ? liveEntry.boundCids.filter((b) => b && b.updatedAt > 0 && now - b.updatedAt <= ACTIVE_CID_TTL_MS)
    : [];
  const foreignActive = activeBounds.filter((b) => !allowedCids.has(String(b.cid || '').trim()));
  if (foreignActive.length > 0) {
    return {
      contenderId: contender.id,
      branch: check.branch,
      worktreePath: liveEntry.realPath,
      removed: false,
      branchDeleted: false,
      reason: 'worktree_active_in_other_conversation',
    };
  }

  if (!allowActiveStreaming && contender.cid) {
    const running = await isContenderConversationActiveAsync(contender.cid, opts);
    if (running) {
      return {
        contenderId: contender.id,
        branch: check.branch,
        worktreePath: liveEntry.realPath,
        removed: false,
        branchDeleted: false,
        reason: 'contender_still_running',
      };
    }
  }

  await ensureNodeModulesExcludedIfNeededAsync(mainReal, liveEntry.realPath);
  const [statusRes, headRes] = await Promise.all([
    gitExec(liveEntry.realPath, ['status', '--porcelain=v1', '-z'], { optionalLocks: false }),
    gitExec(liveEntry.realPath, ['rev-parse', '--verify', 'HEAD'], { optionalLocks: false }),
  ]);
  if (!statusRes.ok) {
    return { contenderId: contender.id, branch: check.branch, worktreePath: liveEntry.realPath, removed: false, branchDeleted: false, reason: 'git_status_failed' };
  }
  const dirtyCount = statusRes.stdout.split('\0').filter(Boolean).length;
  if (dirtyCount > 0 && !allowDirty) {
    return {
      contenderId: contender.id,
      branch: check.branch,
      worktreePath: liveEntry.realPath,
      removed: false,
      branchDeleted: false,
      reason: 'worktree_dirty',
      dirtyCount,
    };
  }

  const pinnedHeadSha = headRes.ok && SHA40_RE.test(headRes.stdout.trim()) ? headRes.stdout.trim() : '';
  if (!allowUnmerged && pinnedHeadSha) {
    const unchangedAtBaseline = Boolean(
      race.baselineSha && pinnedHeadSha.toLowerCase() === race.baselineSha.toLowerCase()
    );
    if (!unchangedAtBaseline) {
      const ancRes = await gitExec(
        mainReal,
        ['merge-base', '--is-ancestor', pinnedHeadSha, `refs/heads/${baseBranch}`],
        { optionalLocks: false }
      );
      if (!ancRes.ok) {
        return {
          contenderId: contender.id,
          branch: check.branch,
          worktreePath: liveEntry.realPath,
          removed: false,
          branchDeleted: false,
          reason: 'branch_unmerged',
        };
      }
    }
  }

  const rmRes = await removeRepoWorktreeAsync(mainReal, {
    worktreePath: liveEntry.realPath,
    deleteBranch: false,
    forceActive: true,
    forceDirty: Boolean(allowDirty),
    callerCid: callerCid || contender.cid || '',
    allowUnregistered: opts.allowUnregistered === true,
    authorizedDirs: opts.authorizedDirs || null,
    nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    convWtDir,
  });
  if (!rmRes.ok) {
    return {
      contenderId: contender.id,
      branch: check.branch,
      worktreePath: liveEntry.realPath,
      removed: false,
      branchDeleted: false,
      reason: rmRes.error || 'worktree_remove_failed',
      ...(rmRes.detail ? { detail: rmRes.detail } : {}),
    };
  }

  let branchDeleted = false;
  let branchWarning = '';
  if (pinnedHeadSha && !prot.has(check.branch)) {
    const refDel = await gitExec(mainReal, ['update-ref', '-d', branchRef, pinnedHeadSha], { optionalLocks: false });
    if (refDel.ok) branchDeleted = true;
    else branchWarning = 'branch_ref_moved_during_prune';
  }

  return {
    contenderId: contender.id,
    branch: check.branch,
    worktreePath: liveEntry.realPath,
    removed: true,
    branchDeleted,
    ...(branchWarning ? { branchWarning } : {}),
  };
}
