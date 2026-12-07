import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeAtomicUtf8 } from '../../core/daemon/env.mjs';
import { sha1Short } from '../../core/shared/anchor-paths.mjs';
import { redactSensitiveText } from '../../core/shared/redact.mjs';

const MAX_DOC_DRIFTS = 8;
const MAX_DOC_FILE_BYTES = 128 * 1024;
const DOC_CANDIDATE_REL_PATHS = ['AGENTS.md', 'ENV.md', 'GEMINI.md', 'docs/ENV.md'];

const realpathNative = fs.realpathSync.native || fs.realpathSync;

export function resolveGitWorktreeRootFromPath(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string' || !path.isAbsolute(candidatePath)) return null;
  let cur = candidatePath;
  try {
    const st = fs.statSync(cur, { throwIfNoEntry: false });
    if (!st) {
      cur = path.dirname(cur);
      if (!fs.existsSync(cur)) return null;
    } else if (!st.isDirectory()) {
      cur = path.dirname(cur);
    }
    cur = realpathNative(cur);
  } catch {
    return null;
  }

  for (let depth = 0; depth < 24; depth += 1) {
    const dotGit = path.join(cur, '.git');
    try {
      const gst = fs.statSync(dotGit, { throwIfNoEntry: false });
      if (gst) {
        if (gst.isFile()) {
          const ptr = fs.readFileSync(dotGit, 'utf8').trim();
          const m = ptr.match(/^gitdir:\s*(.+)$/im);
          if (m && m[1]) {
            const gitDir = path.resolve(cur, m[1].trim());
            let commonDir = path.resolve(gitDir, '..', '..');
            try {
              const cf = path.join(gitDir, 'commondir');
              if (fs.existsSync(cf)) {
                const rel = fs.readFileSync(cf, 'utf8').trim();
                if (rel) commonDir = path.resolve(gitDir, rel);
              }
            } catch {}
            const realCommon = fs.existsSync(commonDir) ? realpathNative(commonDir) : commonDir;
            const mainRoot = path.basename(realCommon) === '.git' ? path.dirname(realCommon) : cur;
            return { topLevel: cur, mainRoot, isLinkedWorktree: cur !== mainRoot };
          }
        }
        if (gst.isDirectory()) {
          return { topLevel: cur, mainRoot: cur, isLinkedWorktree: false };
        }
      }
    } catch {}
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

const GIT_TRACKED_CACHE_TTL_MS = 20_000;
const GIT_TRACKED_CACHE_MAX = 64;
const gitTrackedRepoCache = new Map(); // canonicalRepo -> { indexStamp, ts, trackedSet }

function resolveRepoGitIndexStamp(canonicalRepo) {
  const dotGit = path.join(canonicalRepo, '.git');
  try {
    const gst = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (!gst) return { hasDotGit: false, indexStamp: 'no_dotgit' };
    let indexPath = '';
    if (gst.isDirectory()) {
      indexPath = path.join(dotGit, 'index');
    } else if (gst.isFile()) {
      const ptr = fs.readFileSync(dotGit, 'utf8').trim();
      const m = ptr.match(/^gitdir:\s*(.+)$/im);
      if (m && m[1]) {
        indexPath = path.join(path.resolve(canonicalRepo, m[1].trim()), 'index');
      }
    }
    if (!indexPath) return { hasDotGit: true, indexStamp: 'unknown_dotgit' };
    const ist = fs.statSync(indexPath, { throwIfNoEntry: false });
    if (ist && ist.isFile()) {
      return { hasDotGit: true, indexStamp: `${ist.mtimeMs}:${ist.size}` };
    }
    return { hasDotGit: true, indexStamp: 'missing_index' };
  } catch {
    return { hasDotGit: false, indexStamp: 'stat_error' };
  }
}

function getTrackedFilesForRepoSync(repoDir) {
  if (!repoDir || typeof repoDir !== 'string') return null;
  let canonicalRepo = path.resolve(repoDir);
  try {
    canonicalRepo = realpathNative(canonicalRepo);
  } catch {
    return null;
  }

  const { hasDotGit, indexStamp } = resolveRepoGitIndexStamp(canonicalRepo);
  const now = Date.now();
  const cached = gitTrackedRepoCache.get(canonicalRepo);
  if (cached && cached.indexStamp === indexStamp && now - cached.ts < GIT_TRACKED_CACHE_TTL_MS) {
    gitTrackedRepoCache.delete(canonicalRepo);
    gitTrackedRepoCache.set(canonicalRepo, cached);
    return cached.trackedSet;
  }

  let trackedSet = null;
  try {
    const out = execFileSync('git', ['--no-optional-locks', '-C', canonicalRepo, 'ls-files', '-z'], {
      encoding: 'utf8',
      timeout: 600,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    trackedSet = new Set();
    if (out) {
      for (const entry of out.split('\0')) {
        if (entry) trackedSet.add(entry.replace(/\\/g, '/'));
      }
    }
  } catch {
    if (hasDotGit) {
      return null;
    }
    trackedSet = new Set();
  }

  if (gitTrackedRepoCache.size >= GIT_TRACKED_CACHE_MAX) {
    const oldest = gitTrackedRepoCache.keys().next().value;
    if (oldest !== undefined) gitTrackedRepoCache.delete(oldest);
  }
  gitTrackedRepoCache.set(canonicalRepo, { indexStamp, ts: now, trackedSet });
  return trackedSet;
}

function isFileGitTrackedSync(repoDir, relPath) {
  const trackedSet = getTrackedFilesForRepoSync(repoDir);
  if (!trackedSet || !relPath) return false;
  const norm = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
  return trackedSet.has(norm);
}

export function detectRepoDocDrift(gitRoots, kvAssertions = []) {
  const workDir = gitRoots?.topLevel || gitRoots?.mainRoot || '';
  if (!workDir || !fs.existsSync(workDir) || !Array.isArray(kvAssertions) || kvAssertions.length === 0) {
    return [];
  }
  const isLinkedWorktree = Boolean(gitRoots?.mainRoot && gitRoots?.topLevel && gitRoots.mainRoot !== gitRoots.topLevel);

  // Deduplicate assertions keeping the latest value per key
  const latestByKey = new Map();
  for (const item of kvAssertions) {
    if (!item?.key || !item?.value) continue;
    latestByKey.set(item.key.toLowerCase(), item);
  }
  if (latestByKey.size === 0) return [];

  const drifts = [];
  for (const relPath of DOC_CANDIDATE_REL_PATHS) {
    if (drifts.length >= MAX_DOC_DRIFTS) break;
    const absPath = path.join(workDir, relPath);
    let st;
    try {
      st = fs.statSync(absPath, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!st || !st.isFile() || st.size <= 0 || st.size > MAX_DOC_FILE_BYTES) continue;

    let rawContent = '';
    let fileSha256 = '';
    try {
      const buf = fs.readFileSync(absPath);
      fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
      rawContent = buf.toString('utf8');
    } catch {
      continue;
    }

    const tracked = isFileGitTrackedSync(workDir, relPath);
    const canApplyInPlace = isLinkedWorktree || !tracked;
    const blockedReason = canApplyInPlace ? '' : 'tracked_on_main';
    const lines = rawContent.split(/\r?\n/);

    for (const [, assertion] of latestByKey) {
      if (drifts.length >= MAX_DOC_DRIFTS) break;
      if (assertion.kind === 'kv') {
        const escKey = assertion.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const lineAssignRe = new RegExp(`(\\b${escKey}\\s*=\\s*)([A-Za-z0-9._/-]+)\\b`);
        for (let i = 0; i < lines.length; i += 1) {
          const m = lines[i].match(lineAssignRe);
          if (!m) continue;
          const docVal = m[2];
          if (docVal === assertion.value) break;
          const newLine = lines[i].replace(lineAssignRe, `$1${assertion.value}`);
          drifts.push({
            id: sha1Short(`${relPath}:${i + 1}:${assertion.key}:${assertion.value}`),
            relPath,
            absPath,
            lineNo: i + 1,
            key: assertion.key,
            docValue: docVal,
            sessionValue: assertion.value,
            oldLine: redactSensitiveText(lines[i]).slice(0, 160),
            newLine: redactSensitiveText(newLine).slice(0, 160),
            rawOldLine: lines[i],
            rawNewLine: newLine,
            expectedSha256: fileSha256,
            isGitTracked: tracked,
            canApplyInPlace,
            blockedReason,
          });
          break;
        }
      } else if (assertion.kind === 'token_swap' && assertion.fromToken) {
        const escFrom = assertion.fromToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const tokRe = new RegExp(`\\b${escFrom}\\b`);
        for (let i = 0; i < lines.length; i += 1) {
          if (!tokRe.test(lines[i])) continue;
          if (lines[i].includes(assertion.value)) continue;
          const newLine = lines[i].replace(tokRe, assertion.value);
          drifts.push({
            id: sha1Short(`${relPath}:${i + 1}:${assertion.key}:${assertion.value}`),
            relPath,
            absPath,
            lineNo: i + 1,
            key: assertion.key,
            docValue: assertion.fromToken,
            sessionValue: assertion.value,
            oldLine: redactSensitiveText(lines[i]).slice(0, 160),
            newLine: redactSensitiveText(newLine).slice(0, 160),
            rawOldLine: lines[i],
            rawNewLine: newLine,
            expectedSha256: fileSha256,
            isGitTracked: tracked,
            canApplyInPlace,
            blockedReason,
          });
          break;
        }
      }
    }
  }
  return drifts;
}

export function applyApprovedDocDriftPatches(gitRoots, drifts = [], approvedIds = null, { userInitiated = false } = {}) {
  if (!userInitiated) return { ok: false, error: 'user_approval_required', applied: [] };
  const workDir = gitRoots?.topLevel || gitRoots?.mainRoot || '';
  if (!workDir || !fs.existsSync(workDir)) return { ok: true, applied: [] };
  const realWorkDir = realpathNative(workDir);

  const allowSet = Array.isArray(approvedIds) ? new Set(approvedIds) : null;
  const byFile = new Map();
  for (const d of Array.isArray(drifts) ? drifts : []) {
    if (!d || !d.canApplyInPlace || !d.absPath || !d.expectedSha256) continue;
    if (allowSet && !allowSet.has(d.id)) continue;
    const list = byFile.get(d.absPath) || [];
    list.push(d);
    byFile.set(d.absPath, list);
  }

  const applied = [];
  const skipped = [];
  for (const [absPath, items] of byFile.entries()) {
    try {
      const lst = fs.lstatSync(absPath);
      if (!lst.isFile() || lst.isSymbolicLink()) {
        skipped.push({ path: absPath, reason: 'not_regular_file' });
        continue;
      }
      const realTarget = realpathNative(absPath);
      const relCheck = path.relative(realWorkDir, realTarget);
      if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        skipped.push({ path: absPath, reason: 'outside_worktree' });
        continue;
      }
      const buf = fs.readFileSync(realTarget);
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualSha !== items[0].expectedSha256) {
        skipped.push({ path: items[0].relPath, reason: 'sha256_cas_mismatch' });
        continue;
      }
      const text = buf.toString('utf8');
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = text.split(/\r?\n/);
      let fileChanged = false;
      for (const patch of items) {
        const idx = Number(patch.lineNo) - 1;
        if (idx >= 0 && idx < lines.length && lines[idx] === patch.rawOldLine && typeof patch.rawNewLine === 'string') {
          lines[idx] = patch.rawNewLine;
          fileChanged = true;
          applied.push({ id: patch.id, relPath: patch.relPath, lineNo: patch.lineNo, key: patch.key, value: patch.sessionValue });
        }
      }
      if (fileChanged) {
        writeAtomicUtf8(realTarget, lines.join(eol));
      }
    } catch {
      skipped.push({ path: absPath, reason: 'write_failed' });
    }
  }
  return { ok: true, applied, skipped };
}
