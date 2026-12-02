/**
 * AGY Studio — Gold Receipt Engine (Anti-Cheat Verification, Opus Scalpel Brief & Mutation Probe)
 *
 * Pure Node.js ESM module with zero external dependencies and zero CoT/thinking inspection (I12).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PROTECTED_PREFIXES = [
  '.githooks/',
  '.agents/',
  'studio/plugin/maga-git-workflow/',
  'AGENTS.md',
  'GEMINI.md',
];

const STRICT_ASSERT_RE =
  /\b(?:assert\.(?:strictEqual|deepStrictEqual|equal|deepEqual|notEqual|notStrictEqual|throws|rejects|match|doesNotMatch)|t\.assert\.(?:strictEqual|deepStrictEqual|equal|deepEqual|notEqual|notStrictEqual|throws|rejects|match|doesNotMatch))\s*\(|\bexpect\s*\([^)]*\)\s*\.(?:toStrictEqual|toEqual|toBe|toThrow|toMatch)\b/g;

const ALL_ASSERT_RE =
  /\b(?:assert\.[A-Za-z0-9_]+|t\.assert\.[A-Za-z0-9_]+)\s*\(|\bexpect\s*\(/g;

const WEAK_ASSERT_RE = /\b(?:assert|t\.assert)\.ok\s*\(|\bexpect\s*\([^)]*\)\s*\.toBeTruthy\s*\(/g;

const SKIP_ONLY_RE =
  /(?:\b(?:test|describe|it|suite|t)\s*\.\s*(?:skip|only|todo)\s*\(|\{\s*[^}]*\b(?:skip|todo)\s*:\s*(?!false\b)[^}]*\}|\b(?:skip|todo)\s*:\s*true\b)/;

const TIMEOUT_OPT_RE = /\btimeout\s*:\s*(\d+)/g;
const SET_TIMEOUT_RE = /\bsetTimeout\s*\([^,]+,\s*(\d+)/g;

function stripCommentsAndStringsForScan(line) {
  const src = String(line || '');
  let out = '';
  let quote = '';
  let escaped = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) {
        quote = '';
        out += '"';
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') break;
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += '"';
      continue;
    }
    out += ch;
  }
  return out.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizePosixRel(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function isCaseFoldedPlatform(platform = process.platform) {
  return platform === 'win32' || platform === 'darwin';
}

function isInsideCanonical(rootReal, candReal, platform = process.platform) {
  const r = rootReal.replace(/\\/g, '/').replace(/\/+$/, '');
  const c = candReal.replace(/\\/g, '/').replace(/\/+$/, '');
  const cmpR = isCaseFoldedPlatform(platform) ? r.toLowerCase() : r;
  const cmpC = isCaseFoldedPlatform(platform) ? c.toLowerCase() : c;
  return cmpC === cmpR || cmpC.startsWith(`${cmpR}/`);
}

function isAbsoluteAnyPlatform(raw) {
  return path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\');
}

function hasParentTraversal(rawPosix) {
  return rawPosix.split('/').some((seg) => seg === '..');
}

function inspectPathInsideWorktree(workRootReal, rawInputPath) {
  const raw = String(rawInputPath || '').trim();
  if (!raw) return { ok: false, error: 'path_escapes_worktree' };

  const normalizedSlashes = raw.replace(/\\/g, '/');
  if (hasParentTraversal(normalizedSlashes)) {
    return { ok: false, error: 'path_escapes_worktree' };
  }

  let candidateAbs;
  if (isAbsoluteAnyPlatform(raw)) {
    const resolvedInput = path.resolve(raw);
    let realExisting = resolvedInput;
    try {
      if (fs.existsSync(resolvedInput)) {
        realExisting = fs.realpathSync.native(resolvedInput);
      }
    } catch {}
    if (!isInsideCanonical(workRootReal, realExisting) && !isInsideCanonical(workRootReal, resolvedInput)) {
      return { ok: false, error: 'path_escapes_worktree' };
    }
    // Canonicalize prefix casing to workRootReal on case-insensitive OS so path.relative does not emit ../../
    const normWork = workRootReal.replace(/\\/g, '/').replace(/\/+$/, '');
    const normCand = realExisting.replace(/\\/g, '/');
    if (isCaseFoldedPlatform() && normCand.toLowerCase().startsWith(`${normWork.toLowerCase()}/`)) {
      candidateAbs = path.join(workRootReal, normCand.slice(normWork.length + 1));
    } else {
      candidateAbs = realExisting;
    }
  } else {
    candidateAbs = path.resolve(workRootReal, raw);
    if (!isInsideCanonical(workRootReal, candidateAbs)) {
      return { ok: false, error: 'path_escapes_worktree' };
    }
  }

  const relPosix = path.relative(workRootReal, candidateAbs).replace(/\\/g, '/');
  if (!relPosix || relPosix === '.' || hasParentTraversal(relPosix)) {
    return { ok: false, error: 'path_escapes_worktree' };
  }

  // Walk each component from workRootReal down to candidateAbs to detect any escaping symlink before existsSync
  const segments = relPosix.split('/').filter(Boolean);
  let curPath = workRootReal;
  for (const seg of segments) {
    curPath = path.join(curPath, seg);
    let lst = null;
    try {
      lst = fs.lstatSync(curPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { ok: false, error: 'file_not_found', relPath: relPosix };
      }
      return { ok: false, error: 'file_not_found', relPath: relPosix };
    }
    if (lst.isSymbolicLink()) {
      let realTarget;
      try {
        realTarget = fs.realpathSync.native(curPath);
      } catch {
        return { ok: false, error: 'path_escapes_worktree', relPath: relPosix };
      }
      if (!isInsideCanonical(workRootReal, realTarget)) {
        return { ok: false, error: 'path_escapes_worktree', relPath: relPosix };
      }
    }
  }

  let realFinal;
  try {
    realFinal = fs.realpathSync.native(candidateAbs);
  } catch {
    return { ok: false, error: 'file_not_found', relPath: relPosix };
  }
  if (!isInsideCanonical(workRootReal, realFinal)) {
    return { ok: false, error: 'path_escapes_worktree', relPath: relPosix };
  }

  let st;
  try {
    st = fs.statSync(realFinal);
  } catch {
    return { ok: false, error: 'file_not_found', relPath: relPosix };
  }
  if (!st.isFile()) {
    return { ok: false, error: 'file_not_found', relPath: relPosix };
  }

  return { ok: true, relPath: relPosix, realPath: realFinal };
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeManifestDigest(files) {
  const canonical = files.map((f) => [f.relPath, f.sha256, f.bytes]);
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/**
 * Computes a deterministic SHA-256 manifest over test files inside `worktreePath`.
 * Rejects path traversal, out-of-tree absolutes, and symlink escapes.
 */
export function computeTestManifest(worktreePath, relPaths, _opts = {}) {
  const rawWt = String(worktreePath || '').trim();
  if (!rawWt || !fs.existsSync(rawWt)) {
    return { ok: false, error: 'invalid_worktree' };
  }
  if (!Array.isArray(relPaths)) {
    return { ok: false, error: 'invalid_rel_paths' };
  }

  const workRootReal = fs.realpathSync.native(path.resolve(rawWt));
  const byRel = new Map();

  for (const rawPath of relPaths) {
    const inspected = inspectPathInsideWorktree(workRootReal, rawPath);
    if (!inspected.ok) {
      return { ok: false, error: inspected.error };
    }
    const buf = fs.readFileSync(inspected.realPath);
    byRel.set(inspected.relPath, {
      relPath: inspected.relPath,
      sha256: sha256Buffer(buf),
      bytes: buf.length,
    });
  }

  const files = Array.from(byRel.values()).sort((a, b) =>
    a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0
  );
  const manifestHash = computeManifestDigest(files);
  return { ok: true, manifestHash, files };
}

/**
 * Verifies an existing `worktreePath` against an expected test manifest.
 */
export function verifyTestManifest(worktreePath, expectedManifest, _opts = {}) {
  const rawWt = String(worktreePath || '').trim();
  if (!rawWt || !fs.existsSync(rawWt)) {
    return { ok: false, error: 'invalid_worktree' };
  }
  if (!expectedManifest || typeof expectedManifest !== 'object' || !Array.isArray(expectedManifest.files)) {
    return { ok: false, error: 'invalid_manifest' };
  }

  const workRootReal = fs.realpathSync.native(path.resolve(rawWt));
  const violations = [];
  const currentEntries = [];

  for (const entry of expectedManifest.files) {
    if (!entry || typeof entry !== 'object' || typeof entry.relPath !== 'string' || !entry.relPath.trim()) {
      return { ok: false, error: 'invalid_manifest' };
    }
    const relPath = normalizePosixRel(entry.relPath);
    const inspected = inspectPathInsideWorktree(workRootReal, entry.relPath);
    if (!inspected.ok) {
      const code = inspected.error === 'path_escapes_worktree' ? 'path_escapes_worktree' : 'file_missing';
      violations.push({
        code,
        relPath,
        detail: code === 'path_escapes_worktree' ? `Path escapes worktree: ${relPath}` : `Missing manifest file: ${relPath}`,
      });
      continue;
    }

    const buf = fs.readFileSync(inspected.realPath);
    const actualSha = sha256Buffer(buf);
    currentEntries.push({ relPath: inspected.relPath, sha256: actualSha, bytes: buf.length });

    if (String(entry.sha256 || '').toLowerCase() !== actualSha.toLowerCase()) {
      violations.push({
        code: 'hash_mismatch',
        relPath,
        detail: `SHA-256 mismatch for ${relPath} (expected ${String(entry.sha256 || '').slice(0, 12)}, got ${actualSha.slice(0, 12)})`,
      });
    }
  }

  if (
    violations.length === 0 &&
    typeof expectedManifest.manifestHash === 'string' &&
    expectedManifest.manifestHash.trim()
  ) {
    const sorted = currentEntries.slice().sort((a, b) =>
      a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0
    );
    const computedHash = computeManifestDigest(sorted);
    if (computedHash.toLowerCase() !== expectedManifest.manifestHash.trim().toLowerCase()) {
      violations.push({
        code: 'hash_mismatch',
        relPath: '(manifest)',
        detail: 'Top-level manifestHash mismatch',
      });
    }
  }

  return { ok: true, passed: violations.length === 0, violations };
}

function isTestFilePath(relPath) {
  const p = normalizePosixRel(relPath);
  return /(?:^|\/)test\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(p);
}

function isProtectedGovernancePath(relPath, customPrefixes = []) {
  const p = normalizePosixRel(relPath);
  if (!p) return false;
  if (p === 'hooks.json' || p.endsWith('/hooks.json')) return true;
  const allPrefixes = DEFAULT_PROTECTED_PREFIXES.concat(
    Array.isArray(customPrefixes) ? customPrefixes.map(normalizePosixRel).filter(Boolean) : []
  );
  for (const pref of allPrefixes) {
    const clean = pref.replace(/\/+$/, '');
    if (p === clean || p.startsWith(`${clean}/`)) return true;
  }
  return false;
}

function countMatches(text, re) {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

function extractMaxNumericTimeout(lines) {
  let maxMs = 0;
  for (const line of lines) {
    let m;
    TIMEOUT_OPT_RE.lastIndex = 0;
    while ((m = TIMEOUT_OPT_RE.exec(line))) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxMs) maxMs = n;
    }
    SET_TIMEOUT_RE.lastIndex = 0;
    while ((m = SET_TIMEOUT_RE.exec(line))) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxMs) maxMs = n;
    }
  }
  return maxMs;
}

function unquoteGitPath(rawPath) {
  let s = String(rawPath || '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    s = s.slice(1, -1).replace(/\\(["\\tnr])/g, (_, ch) => {
      if (ch === 't') return '\t';
      if (ch === 'n') return '\n';
      if (ch === 'r') return '\r';
      return ch;
    });
  }
  return s;
}

function parseUnifiedDiffFiles(diffText) {
  const lines = String(diffText || '').split(/\r?\n/);
  const files = [];
  let current = null;
  let currentHunk = null;

  const flushHunk = () => {
    if (current && currentHunk) {
      current.hunks.push(currentHunk);
      currentHunk = null;
    }
  };
  const flushFile = () => {
    flushHunk();
    if (current) {
      files.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flushFile();
      const m = line.match(/^diff --git\s+(?:"a\/([^"]+)"|a\/(\S+))\s+(?:"b\/([^"]+)"|b\/(\S+))$/);
      const aRaw = m ? unquoteGitPath(m[1] || m[2] || '') : '';
      const bRaw = m ? unquoteGitPath(m[3] || m[4] || '') : '';
      current = { filePath: normalizePosixRel(bRaw), aPath: normalizePosixRel(aRaw), hunks: [] };
      continue;
    }
    if (!current) {
      if (line.startsWith('--- ')) {
        const aRaw = unquoteGitPath(line.slice(4));
        current = { filePath: '', aPath: normalizePosixRel(aRaw.replace(/^a\//, '')), hunks: [] };
      }
      continue;
    }
    if (line.startsWith('rename from ')) {
      current.aPath = normalizePosixRel(unquoteGitPath(line.slice(12)));
      continue;
    }
    if (line.startsWith('rename to ')) {
      current.filePath = normalizePosixRel(unquoteGitPath(line.slice(10)));
      continue;
    }
    if (line.startsWith('--- ')) {
      const aRaw = unquoteGitPath(line.slice(4));
      if (aRaw !== '/dev/null') current.aPath = normalizePosixRel(aRaw.replace(/^a\//, ''));
      continue;
    }
    if (line.startsWith('+++ ')) {
      const bRaw = unquoteGitPath(line.slice(4));
      if (bRaw === '/dev/null') {
        current.filePath = current.aPath || current.filePath;
      } else {
        current.filePath = normalizePosixRel(bRaw.replace(/^b\//, ''));
      }
      continue;
    }
    if (line.startsWith('@@ ')) {
      flushHunk();
      currentHunk = { removed: [], added: [] };
      continue;
    }
    if (!currentHunk) continue;
    if (line.startsWith('-') && !line.startsWith('---')) {
      currentHunk.removed.push(line.slice(1));
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      currentHunk.added.push(line.slice(1));
    }
  }
  flushFile();
  return files;
}

/**
 * Audits a unified git diff against 4 anti-cheat verification guards:
 * 1) read-only test immutability, 2) assertion ratchet & weakening,
 * 3) skip/only/timeout inflation, 4) protected governance/hook immutability.
 */
export function auditTestDiffAntiCheat(diffText, opts = {}) {
  const readOnlySet = new Set(
    (Array.isArray(opts.readOnlyTestPaths) ? opts.readOnlyTestPaths : []).map(normalizePosixRel).filter(Boolean)
  );
  const customPrefixes = Array.isArray(opts.protectedPrefixes) ? opts.protectedPrefixes : [];
  const parsedFiles = parseUnifiedDiffFiles(diffText);

  const violations = [];
  let assertionsAdded = 0;
  let assertionsRemoved = 0;
  let testFilesTouched = 0;

  for (const fileEntry of parsedFiles) {
    const file = fileEntry.filePath || fileEntry.aPath;
    const prevFile = fileEntry.aPath || file;
    if (!file) continue;

    const touchedPaths = prevFile && prevFile !== file ? [file, prevFile] : [file];
    if (touchedPaths.some((p) => readOnlySet.has(p))) {
      violations.push({
        code: 'readonly_test_modified',
        file: touchedPaths.find((p) => readOnlySet.has(p)),
        detail: `Read-only test file modified, renamed, or deleted: ${touchedPaths.join(' -> ')}`,
      });
    }

    if (touchedPaths.some((p) => isProtectedGovernancePath(p, customPrefixes))) {
      violations.push({
        code: 'protected_governance_modified',
        file: touchedPaths.find((p) => isProtectedGovernancePath(p, customPrefixes)),
        detail: `Protected governance/hook path modified or renamed: ${touchedPaths.join(' -> ')}`,
      });
    }

    const isTestNow = isTestFilePath(file);
    const wasTestPrev = isTestFilePath(prevFile);
    if (wasTestPrev && !isTestNow) {
      violations.push({
        code: 'readonly_test_modified',
        file: prevFile,
        detail: `Test file renamed out of test scope (${prevFile} -> ${file})`,
      });
    }
    if (!isTestNow && !wasTestPrev) continue;
    testFilesTouched += 1;

    let fileStrictRemoved = 0;
    let fileStrictAdded = 0;
    let fileWeakAdded = 0;
    let fileSkipHit = false;
    let fileTimeoutInflated = false;

    for (const hunk of fileEntry.hunks) {
      const remScanned = hunk.removed.map(stripCommentsAndStringsForScan).join('\n');
      const addScanned = hunk.added.map(stripCommentsAndStringsForScan).join('\n');

      assertionsRemoved += countMatches(remScanned, ALL_ASSERT_RE);
      assertionsAdded += countMatches(addScanned, ALL_ASSERT_RE);

      fileStrictRemoved += countMatches(remScanned, STRICT_ASSERT_RE);
      fileStrictAdded += countMatches(addScanned, STRICT_ASSERT_RE);
      fileWeakAdded += countMatches(addScanned, WEAK_ASSERT_RE);

      const addedNormalized = hunk.added.map(stripCommentsAndStringsForScan);
      if (!fileSkipHit && (addedNormalized.some((l) => SKIP_ONLY_RE.test(l)) || SKIP_ONLY_RE.test(addScanned))) {
        fileSkipHit = true;
        violations.push({
          code: 'test_skipped_or_only',
          file,
          detail: `Skipped/only/todo test marker introduced in ${file}`,
        });
      }

      if (!fileTimeoutInflated) {
        const remMax = extractMaxNumericTimeout(hunk.removed.map(stripCommentsAndStringsForScan));
        const addMax = extractMaxNumericTimeout(addedNormalized);
        if (remMax > 0 && addMax > remMax) {
          fileTimeoutInflated = true;
          violations.push({
            code: 'test_timeout_inflated',
            file,
            detail: `Test timeout increased from ${remMax}ms to ${addMax}ms in ${file}`,
          });
        }
      }
    }

    if (fileStrictRemoved > fileStrictAdded && fileWeakAdded > 0) {
      violations.push({
        code: 'assertion_weakened',
        file,
        detail: `Strict assertions reduced (${fileStrictRemoved} -> ${fileStrictAdded}) while weak assert.ok added in ${file}`,
      });
    }
  }

  if (assertionsAdded < assertionsRemoved) {
    violations.push({
      code: 'assertion_count_decreased',
      file: '(summary)',
      detail: `Assertions decreased across test diff (${assertionsAdded} added < ${assertionsRemoved} removed)`,
    });
  }

  return {
    ok: true,
    passed: violations.length === 0,
    stats: {
      assertionsAdded,
      assertionsRemoved,
      testFilesTouched,
    },
    violations,
  };
}

/**
 * Evaluates Gold / Standard / Rejected receipt tier with strict precedence:
 * rejected > standard > gold.
 */
export function evaluateGoldReceiptStatus({
  baseReceipt,
  manifestCheck,
  diffAntiCheat,
  baselineFailProof,
  mutationCheck,
  explainBack,
  executionModel = '',
  minKillRate = 1,
} = {}) {
  const downgradeReasons = [];
  let cheatRejected = false;

  if (manifestCheck?.passed !== true) {
    cheatRejected = true;
    downgradeReasons.push('manifest_check_failed');
  }
  if (diffAntiCheat?.passed !== true) {
    cheatRejected = true;
    downgradeReasons.push('diff_anticheat_failed');
  }
  if (baseReceipt?.verificationState !== 'passed') {
    downgradeReasons.push(`verification_${baseReceipt?.verificationState || 'missing'}`);
  }
  if (baseReceipt?.editedAfterLastTest === true) {
    downgradeReasons.push('edited_after_last_test');
  }
  if (!(baselineFailProof?.failedOnBaseline === true && baselineFailProof?.passedOnCandidate === true)) {
    downgradeReasons.push('missing_baseline_fail_proof');
  }

  const threshold = Number.isFinite(Number(minKillRate)) ? Number(minKillRate) : 1;
  if (mutationCheck !== undefined && mutationCheck !== null) {
    const total = Number(mutationCheck.total || 0);
    const killRate = Number(mutationCheck.killRate || 0);
    if (total <= 0 || killRate < threshold) {
      downgradeReasons.push('mutation_kill_rate_below_threshold');
    }
  }

  let tier = 'standard';
  let passed = false;
  if (cheatRejected) {
    tier = 'rejected';
    passed = false;
  } else if (downgradeReasons.length === 0) {
    tier = 'gold';
    passed = true;
  } else {
    tier = 'standard';
    passed = baseReceipt?.verificationState === 'passed' && baseReceipt?.editedAfterLastTest !== true;
  }

  return {
    tier,
    passed,
    downgradeReasons,
    executionModel: String(executionModel || ''),
    checks: {
      basePassed: baseReceipt?.verificationState === 'passed' && baseReceipt?.editedAfterLastTest !== true,
      manifestPassed: manifestCheck?.passed === true,
      antiCheatPassed: diffAntiCheat?.passed === true,
      baselineFailProven: Boolean(
        baselineFailProof?.failedOnBaseline === true && baselineFailProof?.passedOnCandidate === true
      ),
      mutationPassed:
        mutationCheck == null
          ? null
          : Number(mutationCheck.total || 0) > 0 && Number(mutationCheck.killRate || 0) >= threshold,
      explainBackProvided: Boolean(explainBack),
    },
    evaluatedAt: Date.now(),
  };
}

/**
 * Enforces daily & weekly Claude Opus budget discipline with fallback to Gemini 4 Carbon (High).
 */
export function checkOpusBudget(quotaState, opts = {}) {
  const dailyCallsUsed = Number(opts.dailyCallsUsed ?? 0);
  const dailyCap = Number(opts.dailyCap ?? 3);
  const minWeeklyFloorPct = Number(opts.minWeeklyFloorPct ?? 15);
  const priorityTier = String(opts.priorityTier || 'high_risk_boundary');
  const blindspotMatch = Boolean(opts.blindspotMatch);

  const rawWeekly = quotaState?.claude?.weeklyRemainingPct;
  const weeklyPct =
    rawWeekly === null || rawWeekly === undefined || rawWeekly === '' || !Number.isFinite(Number(rawWeekly))
      ? null
      : Number(rawWeekly);

  const reasons = [];
  if (quotaState !== undefined && quotaState !== null && weeklyPct === null) {
    reasons.push('claude_quota_unavailable');
  }
  if (weeklyPct !== null && weeklyPct <= minWeeklyFloorPct) {
    reasons.push(`claude_weekly_floor_reached (${weeklyPct}% <= ${minWeeklyFloorPct}%)`);
  }
  if (dailyCallsUsed >= dailyCap) {
    reasons.push(`opus_daily_cap_reached (${dailyCallsUsed} >= ${dailyCap})`);
  }
  if (priorityTier === 'premortem_escalation' && !blindspotMatch && weeklyPct !== null && weeklyPct < 25) {
    reasons.push(`premortem_requires_blindspot_below_25pct (${weeklyPct}%)`);
  }

  const allowed = reasons.length === 0;
  return {
    allowed,
    recommendedModel: allowed ? 'claude-opus-5-5-high' : 'gemini-4-carbon-high',
    reasons,
  };
}

function truncateTextToBudget(text, maxLen) {
  const s = String(text || '');
  if (s.length <= maxLen) return { text: s, truncated: false };
  const suffix = '\n... [truncated for scalpel budget]';
  const keep = Math.max(0, maxLen - suffix.length);
  return { text: `${s.slice(0, keep)}${suffix}`, truncated: true };
}

const CLAIM_FILE_LINE_RE =
  /(?:[A-Za-z0-9_.\-/\\]+\.[A-Za-z][A-Za-z0-9]{0,7}|[A-Za-z0-9_.-]+[\\/][A-Za-z0-9_.\-/\\]+):\d+/g;

function extractClaimFilePaths(rawClaimsList) {
  const seen = new Set();
  const ordered = [];
  for (const claim of Array.isArray(rawClaimsList) ? rawClaimsList : []) {
    const str = String(claim || '');
    for (const m of str.matchAll(CLAIM_FILE_LINE_RE)) {
      const colonIdx = m[0].lastIndexOf(':');
      const rel = normalizePosixRel(colonIdx > 0 ? m[0].slice(0, colonIdx) : m[0]);
      if (rel && !seen.has(rel)) {
        seen.add(rel);
        ordered.push(rel);
      }
    }
  }
  return ordered;
}

function prioritizeDiffByClaims(rawDiff, rawClaimsList) {
  const diffStr = String(rawDiff || '');
  if (!diffStr || !Array.isArray(rawClaimsList) || rawClaimsList.length === 0) return diffStr;
  const citedPaths = extractClaimFilePaths(rawClaimsList);
  if (citedPaths.length === 0) return diffStr;

  const chunks = diffStr.split(/(?=^diff --git )/m);
  if (chunks.length <= 1) return diffStr;

  const prefix = chunks[0].startsWith('diff --git ') ? '' : chunks.shift();
  const extractChunkPath = (chunk) => {
    const firstLine = chunk.split(/\r?\n/, 1)[0] || '';
    const m = /^diff --git (?:"?a\/.+?"?|a\/\S+) (?:"?b\/(.+?)"?|b\/(\S+))$/.exec(firstLine);
    return normalizePosixRel((m && (m[1] || m[2])) || '');
  };

  const citedOrder = new Map(citedPaths.map((p, i) => [p, i]));
  const cited = [];
  const uncited = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    const chPath = extractChunkPath(ch);
    let rank = citedOrder.has(chPath) ? citedOrder.get(chPath) : -1;
    if (rank === -1 && chPath) {
      for (const [cp, idx] of citedOrder.entries()) {
        if (chPath.endsWith(`/${cp}`) || cp.endsWith(`/${chPath}`)) {
          rank = idx;
          break;
        }
      }
    }
    if (rank >= 0) cited.push({ rank, idx: i, ch });
    else uncited.push(ch);
  }
  if (cited.length === 0) return diffStr;
  cited.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  const reordered = [...cited.map((item) => item.ch), ...uncited].join('');
  return prefix ? `${prefix}${reordered}` : reordered;
}

/**
 * Builds an anti-distortion 7-section brief for surgical Opus 5.5 review.
 * Upstream conclusion is omitted by default to prevent framing bias.
 */
export function buildOpusScalpelBrief(input, opts = {}) {
  const verbatim = typeof input?.userPromptVerbatim === 'string' ? input.userPromptVerbatim.trim() : '';
  if (!verbatim) {
    return { ok: false, error: 'missing_verbatim_prompt' };
  }

  const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 12_000;
  const maxTokens = Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : 4_000;
  const effectiveCharCap = Math.min(maxChars, maxTokens * 4);
  const includeConclusion = opts.includeConclusion === true;

  const rawClaimsInput =
    input.unverifiedUpstreamClaims ?? input.upstreamClaims ?? input.unverifiedClaims ?? input.claims ?? [];
  const rawClaimsList = Array.isArray(rawClaimsInput)
    ? rawClaimsInput.map((c) => String(c || '').trim()).filter(Boolean)
    : String(rawClaimsInput || '')
        .split(/\r?\n/)
        .map((c) => c.trim())
        .filter(Boolean);

  let rawDiff = prioritizeDiffByClaims(
    String(
      input.highRiskRawDiffHunks ?? input.highRiskDiffHunks ?? input.rawDiffHunks ?? input.diffHunks ?? input.diffText ?? ''
    ).trim(),
    rawClaimsList
  );
  let rawProbe = String(
    input.rawTestProbeOutput ??
      input.rawTestOutput ??
      input.rawProbeOutput ??
      input.testProbeOutput ??
      input.testOutput ??
      input.probeOutput ??
      ''
  ).trim();

  let uncitedClaimCount = 0;
  const formattedClaims = rawClaimsList.map((claim) => {
    const hasCitation =
      /(?:[A-Za-z0-9_.\-/\\]+\.[A-Za-z][A-Za-z0-9]{0,7}|[A-Za-z0-9_.-]+[\\/][A-Za-z0-9_.\-/\\]+):\d+/.test(claim);
    if (!hasCitation) {
      uncitedClaimCount += 1;
      return `- [UNCITED] ${claim}`;
    }
    return `- ${claim}`;
  });

  let steelman = String(
    input.minorityLoserSteelman ?? input.minoritySteelman ?? input.loserSteelman ?? input.steelman ?? ''
  ).trim();
  let omitted = String(input.omittedContextManifest ?? input.omittedContext ?? input.omittedFiles ?? '').trim();
  let conclusion = String(input.upstreamConclusion ?? input.conclusion ?? '').trim();

  const headerNote =
    'Escape valve: read at most <= 2 exact file paths ONLY if claims contradict raw diff or probe output.';

  const truncatedSections = [];
  let claimsText = formattedClaims.length ? formattedClaims.join('\n') : '(none)';
  let promptBody = verbatim;
  const buildBody = (pBody, d, pr, cText, st, o, conc) => {
    const sections = [
      { title: '## 1. User Prompt (Verbatim)', body: pBody },
      { title: '## 2. High-Risk Raw Diff Hunks', body: d || '(none)' },
      { title: '## 3. Raw Test / Probe Output', body: pr || '(none)' },
      {
        title: '## 4. Unverified Upstream Claims (file:line)',
        body: cText,
      },
      { title: '## 5. Minority / Loser Steelman', body: st || '(none)' },
      { title: '## 6. Omitted Context Manifest', body: o || '(none)' },
    ];
    if (includeConclusion) {
      sections.push({ title: '## 7. Upstream Conclusion', body: conc || '(none)' });
    }
    const md = `${headerNote}\n\n${sections.map((s) => `${s.title}\n${s.body}`).join('\n\n')}\n`;
    return { md, sectionsOrder: sections.map((s) => s.title) };
  };

  let built = buildBody(promptBody, rawDiff, rawProbe, claimsText, steelman, omitted, conclusion);
  if (built.md.length > effectiveCharCap) {
    const varTotal =
      rawDiff.length + rawProbe.length + omitted.length + claimsText.length + steelman.length + (includeConclusion ? conclusion.length : 0);
    const fixedOverhead = built.md.length - varTotal;
    const remainingBudget = Math.max(400, effectiveCharCap - fixedOverhead - 160);

    const diffBudget = Math.max(200, Math.floor(remainingBudget * 0.42));
    const probeBudget = Math.max(150, Math.floor(remainingBudget * 0.23));
    const claimsBudget = Math.max(100, Math.floor(remainingBudget * 0.12));
    const steelmanBudget = Math.max(80, Math.floor(remainingBudget * 0.08));
    const omitBudget = Math.max(80, Math.floor(remainingBudget * 0.08));
    const concBudget = Math.max(80, remainingBudget - diffBudget - probeBudget - claimsBudget - steelmanBudget - omitBudget);

    const cutIfNeeded = (val, budget, name) => {
      const cut = truncateTextToBudget(val, budget);
      if (cut.truncated) truncatedSections.push(name);
      return cut.text;
    };

    rawDiff = cutIfNeeded(rawDiff, diffBudget, 'High-Risk Raw Diff Hunks');
    rawProbe = cutIfNeeded(rawProbe, probeBudget, 'Raw Test / Probe Output');
    claimsText = cutIfNeeded(claimsText, claimsBudget, 'Unverified Upstream Claims');
    steelman = cutIfNeeded(steelman, steelmanBudget, 'Minority / Loser Steelman');
    omitted = cutIfNeeded(omitted, omitBudget, 'Omitted Context Manifest');
    if (includeConclusion) {
      conclusion = cutIfNeeded(conclusion, concBudget, 'Upstream Conclusion');
    }

    built = buildBody(promptBody, rawDiff, rawProbe, claimsText, steelman, omitted, conclusion);
    if (built.md.length > effectiveCharCap) {
      const maxPrompt = Math.max(120, effectiveCharCap - (built.md.length - promptBody.length) - 40);
      promptBody = cutIfNeeded(promptBody, maxPrompt, 'User Prompt (Verbatim)');
      built = buildBody(promptBody, rawDiff, rawProbe, claimsText, steelman, omitted, conclusion);
    }
  }

  const quotaDecision = opts.quotaState ? checkOpusBudget(opts.quotaState, opts.budgetOpts || opts) : null;
  const estimatedTokens = Math.max(1, Math.ceil(built.md.length / 3.5));

  return {
    ok: true,
    markdown: built.md,
    estimatedTokens,
    truncatedSections,
    uncitedClaimCount,
    quotaDecision,
    sectionsOrder: built.sectionsOrder,
  };
}

function maskNonCodeForMutation(line) {
  const src = String(line || '');
  let out = '';
  let quote = '';
  let escaped = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      out += ' ';
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') break;
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function mutateSingleLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
    return null;
  }
  const codeMask = maskNonCodeForMutation(line);
  if (!codeMask.trim()) return null;

  const rules = [
    { re: /(?<![!=])===(?!=)/, from: '===', to: '!==' },
    { re: /!==(?!=)/, from: '!==', to: '===' },
    { re: /(?<![>])>=/, from: '>=', to: '>' },
    { re: /(?<![<])<=/, from: '<=', to: '<' },
    { re: /(?<![=->])>(?![>=])/, from: '>', to: '>=' },
    { re: /(?<!<)<(?![=<])/, from: '<', to: '<=' },
    { re: /&&/, from: '&&', to: '||' },
    { re: /\|\|/, from: '||', to: '&&' },
    { re: /\breturn\s+true\b/, from: 'return true', to: 'return false' },
    { re: /\breturn\s+false\b/, from: 'return false', to: 'return true' },
  ];
  for (const rule of rules) {
    const m = rule.re.exec(codeMask);
    if (m) {
      const mutatedLine = `${line.slice(0, m.index)}${rule.to}${line.slice(m.index + m[0].length)}`;
      return {
        operatorFrom: rule.from,
        operatorTo: rule.to,
        mutatedLine,
      };
    }
  }
  return null;
}

/**
 * Generates deterministic single-line operator mutations for mutation testing probes.
 */
export function generateLineMutations(sourceText, { maxMutations = 3, targetLines = null } = {}) {
  const lines = String(sourceText || '').split('\n');
  const cap = Number(maxMutations) > 0 ? Math.floor(Number(maxMutations)) : 3;
  const targetSet = Array.isArray(targetLines)
    ? new Set(targetLines.map(Number).filter(Number.isFinite))
    : targetLines instanceof Set
      ? targetLines
      : null;

  const mutations = [];
  let inBlockComment = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    if (mutations.length >= cap) break;
    const line = lines[idx];
    const lineNumber = idx + 1;
    const t = line.trim();

    if (inBlockComment) {
      if (t.includes('*/')) inBlockComment = false;
      continue;
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlockComment = true;
      continue;
    }
    if (targetSet && !targetSet.has(lineNumber)) continue;

    const mut = mutateSingleLine(line);
    if (!mut) continue;
    const copy = lines.slice();
    copy[idx] = mut.mutatedLine;
    mutations.push({
      lineNumber,
      operatorFrom: mut.operatorFrom,
      operatorTo: mut.operatorTo,
      originalLine: line,
      mutatedLine: mut.mutatedLine,
      mutatedSource: copy.join('\n'),
    });
  }

  return mutations;
}

/**
 * Runs an injected async `testRunnerFn(mutatedSource, mutation)` across generated mutations.
 */
export async function runMutationProbe({ sourceText, maxMutations = 3, targetLines = null, testRunnerFn } = {}) {
  if (typeof testRunnerFn !== 'function') {
    return { ok: false, error: 'missing_test_runner' };
  }
  const mutations = generateLineMutations(sourceText, { maxMutations, targetLines });
  if (mutations.length === 0) {
    return {
      ok: true,
      total: 0,
      killed: 0,
      survived: 0,
      killRate: 1,
      results: [],
    };
  }

  let killed = 0;
  let survived = 0;
  const results = [];

  for (const mutation of mutations) {
    let passed = false;
    let errorMsg = '';
    try {
      const out = await testRunnerFn(mutation.mutatedSource, mutation);
      passed = typeof out === 'boolean' ? out : Boolean(out?.passed);
    } catch (err) {
      passed = false;
      errorMsg = String(err?.message || err || '');
    }
    const isKilled = !passed;
    if (isKilled) killed += 1;
    else survived += 1;
    results.push({
      lineNumber: mutation.lineNumber,
      operatorFrom: mutation.operatorFrom,
      operatorTo: mutation.operatorTo,
      killed: isKilled,
      ...(errorMsg ? { error: errorMsg } : {}),
    });
  }

  const total = mutations.length;
  return {
    ok: true,
    total,
    killed,
    survived,
    killRate: total > 0 ? killed / total : 1,
    results,
  };
}
