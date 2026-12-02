/**
 * AGY Studio v2.2 — Quota-Aware Race Pairing, Native K×K Cross-Test Matrix & Atomic Test-Union Engine
 *
 * Acyclic companion module imported by `studio/daemon/race-service.mjs` (never imports `race-service.mjs`).
 * - Fail-closed Gemini-first quota protection (reserves scarce Claude Opus pool when < 35% weekly or < 15% 5h).
 * - Strict path/symlink/flag-injection hardening across Windows (8.3, CRLF, backslashes) and macOS (case-folding).
 * - Preserves exact relative directory depth and test suffix (`.test.cjs` / `.test.mjs` / `.spec.js`) during cross-test runs.
 * - Atomic Test-Union planning, execution, LF normalization, and deterministic rollback on failure or timeout.
 */
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CASE_INSENSITIVE_FS,
  getRealPathPreserveCase,
  normalizeRealPath,
} from '../plugin/maga-git-workflow/lib/worktree-core.mjs';
import { SHA40_RE, isPathStrictlyInsideDir } from './race-git.mjs';
import { execGitStrict } from './receipt-service.mjs';

export const CROSSTEST_EPHEMERAL_PREFIX = '__agy_crosstest_';

const BANNED_MODEL_RE = /sonnet|\boss\b|argon|hydrogen|3\.8\s*flash/i;
const TEST_FILE_RE = /^(.+\/)?([^/]+)(\.(?:test|spec)\.(?:mjs|cjs|js))$/i;
const MAX_DISCOVERED_TEST_FILES = 64;
const MAX_FAILURE_EXCERPT_CHARS = 800;
const UNLINK_RETRY_DELAYS_MS = [10, 30, 80];

const DEFAULT_MODEL_NAMES = {
  neon: 'Gemini 4 Neon (High)',
  carbon: 'Gemini 4 Carbon (High)',
  opus: 'Claude Opus 5.5 (High)',
};

function realpathNative(p) {
  return (fs.realpathSync.native || fs.realpathSync)(p);
}

function sleepSync(ms) {
  if (ms <= 0) return;
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
  } catch {}
}

function unlinkWithRetrySync(absPath) {
  for (let i = 0; i <= UNLINK_RETRY_DELAYS_MS.length; i += 1) {
    try {
      fs.unlinkSync(absPath);
      return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return true;
      if ((err?.code === 'EBUSY' || err?.code === 'EPERM') && i < UNLINK_RETRY_DELAYS_MS.length) {
        sleepSync(UNLINK_RETRY_DELAYS_MS[i]);
        continue;
      }
      try {
        fs.rmSync(absPath, { force: true });
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function cleanupWrittenTestArtifactsSync({ writtenAbsPaths = [], createdDirs = [] } = {}) {
  let allUnlinked = true;
  for (const absPath of writtenAbsPaths) {
    if (absPath && !unlinkWithRetrySync(absPath)) {
      allUnlinked = false;
    }
  }
  const sortedDirs = [...createdDirs].sort((a, b) => b.length - a.length);
  for (const dirPath of sortedDirs) {
    try {
      const entries = fs.readdirSync(dirPath);
      if (entries.length === 0) fs.rmdirSync(dirPath);
    } catch {}
  }
  return { ok: allUnlinked };
}

export function clampTestTimeoutMs(val, fallbackMs = 45_000) {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallbackMs;
  return Math.min(120_000, Math.max(50, Math.floor(n)));
}

function normPct(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
}

function normThreshold(v, def) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : def;
}

function ensureCleanSubdirsSync(rootReal, relPosixDir) {
  const createdDirs = [];
  if (!relPosixDir || relPosixDir === '.') return { ok: true, dirAbs: rootReal, createdDirs };
  const parts = relPosixDir.split('/').filter(Boolean);
  let cur = rootReal;
  for (const seg of parts) {
    if (seg === '.' || seg === '..' || seg.includes('\x00')) {
      return { ok: false, error: 'invalid_rel_dir', createdDirs };
    }
    cur = path.join(cur, seg);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return { ok: false, error: 'symlink_or_non_dir_parent', createdDirs };
      }
    } else {
      fs.mkdirSync(cur);
      createdDirs.push(cur);
    }
  }
  return { ok: true, dirAbs: cur, createdDirs };
}

function extractModelLabel(raw) {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') {
    const lbl = raw.label || raw.name || raw.modelHint || raw.id || '';
    return typeof lbl === 'string' ? lbl.trim() : '';
  }
  return '';
}

function pickCanonicalModel(availableModels, pattern, fallback) {
  for (const entry of Array.isArray(availableModels) ? availableModels : []) {
    const lbl = extractModelLabel(entry);
    if (!lbl || BANNED_MODEL_RE.test(lbl)) continue;
    if (pattern.test(lbl)) return lbl;
  }
  return fallback;
}

/**
 * Selects quota-aware default contender presets while fail-closing around scarce Claude quota.
 */
export function selectQuotaAwareDefaultContenders({
  quotaState = null,
  availableModels = [],
  count = 2,
  claudeFloorPct = 15,
  claudeAbundantPct = 35,
  geminiHealthyPct = 20,
} = {}) {
  const normCount = count === 3 ? 3 : 2;
  const filteredModels = (Array.isArray(availableModels) ? availableModels : [])
    .map(extractModelLabel)
    .filter((lbl) => Boolean(lbl) && !BANNED_MODEL_RE.test(lbl));

  const neonModel = pickCanonicalModel(filteredModels, /neon/i, DEFAULT_MODEL_NAMES.neon);
  const carbonModel = pickCanonicalModel(filteredModels, /carbon/i, DEFAULT_MODEL_NAMES.carbon);
  const opusModel = pickCanonicalModel(filteredModels, /opus/i, DEFAULT_MODEL_NAMES.opus);

  const cleanFloor = normThreshold(claudeFloorPct, 15);
  const cleanAbundant = normThreshold(claudeAbundantPct, 35);
  const cleanGeminiHealthy = normThreshold(geminiHealthyPct, 20);

  const claudeWeeklyPct = normPct(quotaState?.claude?.weeklyRemainingPct);
  const claudeFiveHourPct = normPct(quotaState?.claude?.fiveHourRemainingPct);
  const geminiWeeklyPct = normPct(quotaState?.gemini?.weeklyRemainingPct);

  const quotaUnknown = claudeWeeklyPct === null || claudeFiveHourPct === null;
  const claude5hLow = claudeFiveHourPct !== null && claudeFiveHourPct < cleanFloor;
  const claudeProtected =
    quotaUnknown ||
    claudeWeeklyPct < cleanAbundant ||
    claudeWeeklyPct <= cleanFloor ||
    claude5hLow;

  let contenders;
  let reason;
  if (claudeProtected) {
    contenders = [
      { id: 'a', label: 'Contender A', modelHint: neonModel, pool: 'gemini' },
      { id: 'b', label: 'Contender B', modelHint: carbonModel, pool: 'gemini' },
    ];
    if (normCount === 3) {
      const allowOpusThird =
        !quotaUnknown &&
        claudeWeeklyPct > cleanFloor + 5 &&
        !claude5hLow;
      contenders.push(
        allowOpusThird
          ? { id: 'c', label: 'Contender C', modelHint: opusModel, pool: 'claude' }
          : { id: 'c', label: 'Contender C', modelHint: '', pool: 'default' }
      );
    }
    if (quotaUnknown) {
      reason = 'quota_unknown_fail_closed_gemini_pair';
    } else if (claude5hLow) {
      reason = 'claude_5h_low_protect_pool';
    } else if (claudeWeeklyPct <= cleanFloor) {
      reason = 'claude_at_or_below_floor_protect_pool';
    } else {
      reason = 'claude_below_abundant_threshold_gemini_pair';
    }
  } else if (normCount === 2) {
    const geminiLow = geminiWeeklyPct !== null && geminiWeeklyPct < cleanGeminiHealthy;
    contenders = [
      { id: 'a', label: 'Contender A', modelHint: neonModel, pool: 'gemini' },
      { id: 'b', label: 'Contender B', modelHint: opusModel, pool: 'claude' },
    ];
    reason = geminiLow ? 'gemini_low_abundant_claude_cross_family' : 'claude_abundant_cross_family_pair';
  } else {
    contenders = [
      { id: 'a', label: 'Contender A', modelHint: neonModel, pool: 'gemini' },
      { id: 'b', label: 'Contender B', modelHint: carbonModel, pool: 'gemini' },
      { id: 'c', label: 'Contender C', modelHint: opusModel, pool: 'claude' },
    ];
    reason = 'claude_abundant_three_way_matrix';
  }

  return {
    ok: true,
    count: normCount,
    contenders,
    claudeProtected,
    quotaUnknown,
    orchestratorWarning: true,
    reason,
    quotaSummary: {
      geminiWeeklyPct,
      claudeWeeklyPct,
      claudeFiveHourPct,
    },
  };
}

function isContainedRegularRelFile(rootReal, rawRel) {
  if (typeof rawRel !== 'string' || !rawRel || rawRel.includes('\x00')) return null;
  const rel = rawRel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return null;
  const segments = rel.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('-'))) return null;
  if (segments[0] === '.git' || segments.includes('node_modules')) return null;

  const match = rel.match(TEST_FILE_RE);
  if (!match) return null;
  const baseName = match[2];
  if (baseName.startsWith(CROSSTEST_EPHEMERAL_PREFIX)) return null;

  let cur = rootReal;
  for (let i = 0; i < segments.length; i += 1) {
    cur = path.join(cur, segments[i]);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) return null;
    if (i === segments.length - 1) {
      if (!st.isFile()) return null;
    } else if (!st.isDirectory()) {
      return null;
    }
  }

  try {
    const resolvedLeaf = realpathNative(cur);
    if (!isPathStrictlyInsideDir(rootReal, resolvedLeaf)) return null;
  } catch {
    return null;
  }
  return rel;
}

/**
 * Discovers committed, staged, unstaged, and untracked test files jailed strictly within `worktreePath`.
 */
export async function discoverContenderTestFiles(worktreePath, baseSha = '', opts = {}) {
  const rawWt = typeof worktreePath === 'string' ? worktreePath.trim() : '';
  if (!rawWt || !fs.existsSync(rawWt)) {
    return { ok: false, error: 'worktree_missing', files: [] };
  }
  const cleanBase = typeof baseSha === 'string' ? baseSha.trim() : '';
  if (cleanBase && !SHA40_RE.test(cleanBase)) {
    return { ok: false, error: 'invalid_base_sha', files: [] };
  }

  const wtReal = getRealPathPreserveCase(rawWt);
  const gitExec = typeof opts.execGit === 'function' ? opts.execGit : execGitStrict;
  const maxFiles = Number(opts.maxFiles) > 0 ? Number(opts.maxFiles) : MAX_DISCOVERED_TEST_FILES;

  const queries = await Promise.all([
    cleanBase
      ? gitExec(wtReal, ['diff', '--name-only', '--diff-filter=ACMR', '-z', `${cleanBase}..HEAD`])
      : Promise.resolve({ ok: true, stdout: '' }),
    gitExec(wtReal, ['diff', '--name-only', '--diff-filter=ACMR', '-z']),
    gitExec(wtReal, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']),
    gitExec(wtReal, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);

  const seen = new Set();
  for (const res of queries) {
    if (!res?.ok || typeof res.stdout !== 'string') continue;
    for (const token of res.stdout.split('\0')) {
      if (!token) continue;
      const safeRel = isContainedRegularRelFile(wtReal, token);
      if (safeRel) seen.add(safeRel);
    }
  }

  const files = Array.from(seen).sort().slice(0, maxFiles);
  return { ok: true, files };
}

function buildSanitizedTestEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(?:MAGA_REMOTE_|ANTI_CLAUDE_|NODE_TEST_)/i.test(k)) continue;
    if (v !== undefined) env[k] = v;
  }
  return env;
}

function parseNodeTestOutput(stdout, stderr, exitCode, timedOut) {
  const combined = `${stdout || ''}\n${stderr || ''}`;
  let passCount = 0;
  let failCount = 0;
  let parsedSummary = false;

  const summaryPass = combined.match(/^[ℹ#]\s+pass\s+(\d+)/m);
  const summaryFail = combined.match(/^[ℹ#]\s+fail\s+(\d+)/m);
  if (summaryPass || summaryFail) {
    passCount = summaryPass ? Number.parseInt(summaryPass[1], 10) : 0;
    failCount = summaryFail ? Number.parseInt(summaryFail[1], 10) : 0;
    parsedSummary = true;
  } else {
    const okLines = combined.match(/^ok\s+\d+\s+-/gm);
    const notOkLines = combined.match(/^not ok\s+\d+\s+-/gm);
    if (okLines || notOkLines) {
      passCount = okLines ? okLines.length : 0;
      failCount = notOkLines ? notOkLines.length : 0;
      parsedSummary = true;
    }
  }

  const passed = exitCode === 0 && !timedOut && (!parsedSummary || failCount === 0);
  if (!passed && failCount === 0) failCount = 1;

  let failureExcerpt = '';
  if (!passed) {
    const errText = timedOut
      ? `timed_out_after_ms\n${combined.trim()}`
      : combined.trim() || `exit_code_${exitCode}`;
    failureExcerpt = errText.slice(-MAX_FAILURE_EXCERPT_CHARS);
  }

  return { passed, passCount, failCount, failureExcerpt };
}

function killProcessTreeSync(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {}
  }
}

async function defaultExecNodeTestRunner({ nodeBin, relPaths, cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const safeTimeoutMs = clampTestTimeoutMs(timeoutMs, 45_000);
    const safePaths = (Array.isArray(relPaths) ? relPaths : []).map((p) => {
      const s = String(p || '');
      return !s || path.isAbsolute(s) || s.startsWith('./') ? s : `./${s}`;
    });
    const useProcessGroup = process.platform !== 'win32';
    const child = spawn(nodeBin, ['--test', ...safePaths], {
      cwd,
      env,
      detached: useProcessGroup,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let graceTimer = 0;
    const maxBytes = 2 * 1024 * 1024;

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < maxBytes) stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < maxBytes) stderr += String(chunk);
    });

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve({
        exitCode: typeof code === 'number' ? code : -1,
        stdout,
        stderr,
        timedOut,
        durationMs: Math.max(0, Date.now() - t0),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTreeSync(child);
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      finish(-1);
    }, safeTimeoutMs);

    child.on('exit', (code) => {
      if (settled) return;
      graceTimer = setTimeout(() => {
        try { child.stdout?.destroy(); } catch {}
        try { child.stderr?.destroy(); } catch {}
        finish(code);
      }, 200);
      graceTimer.unref?.();
    });
    child.on('error', (err) => {
      stderr += String(err?.message || err || 'spawn_error');
      finish(-1);
    });
    child.on('close', (code) => finish(code));
  });
}

async function runSingleTestCell({ nodeBin, relPaths, cwd, timeoutMs, execRunner }) {
  const runner = typeof execRunner === 'function' ? execRunner : defaultExecNodeTestRunner;
  const env = buildSanitizedTestEnv();
  const safeTimeoutMs = clampTestTimeoutMs(timeoutMs, 45_000);
  const safePaths = (Array.isArray(relPaths) ? relPaths : []).map((p) => {
    const s = String(p || '');
    return !s || path.isAbsolute(s) || s.startsWith('./') ? s : `./${s}`;
  });
  const raw = await runner({ nodeBin, args: ['--test', ...safePaths], relPaths: safePaths, cwd, timeoutMs: safeTimeoutMs, env });
  const exitCode = typeof raw?.exitCode === 'number' ? raw.exitCode : raw?.ok ? 0 : 1;
  const timedOut = Boolean(raw?.timedOut);
  const parsed = parseNodeTestOutput(raw?.stdout || '', raw?.stderr || '', exitCode, timedOut);
  return {
    status: parsed.passed ? 'passed' : 'failed',
    passed: parsed.passed,
    exitCode,
    passCount: parsed.passCount,
    failCount: parsed.failCount,
    durationMs: Number.isFinite(raw?.durationMs) ? raw.durationMs : 0,
    failureExcerpt: parsed.failureExcerpt,
  };
}

/**
 * Runs a full K×K Cross-Test Matrix across race contenders, isolating ephemeral peer tests
 * at matching relative depth & suffixes and strictly unlinking them in `finally`.
 */
export async function runContenderCrossTestMatrix({
  race,
  contenderIds = null,
  testTimeoutMs = 45_000,
  nodeBin = process.execPath,
  execRunner = null,
  execGit = null,
  now = Date.now(),
} = {}) {
  if (!race || typeof race !== 'object' || !Array.isArray(race.contenders)) {
    return { ok: false, error: 'invalid_race' };
  }

  const wantedIds = Array.isArray(contenderIds) && contenderIds.length > 0
    ? new Set(contenderIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean))
    : null;

  const activeContenders = race.contenders.filter((c) => {
    if (!c || !c.worktreePath || !fs.existsSync(c.worktreePath)) return false;
    if (wantedIds && !wantedIds.has(c.id)) return false;
    return true;
  });
  if (activeContenders.length < 2) {
    return { ok: false, error: 'insufficient_contenders' };
  }

  const baseSha = SHA40_RE.test(String(race.baselineSha || '').trim())
    ? String(race.baselineSha).trim()
    : SHA40_RE.test(String(race.sourceHeadSha || '').trim())
      ? String(race.sourceHeadSha).trim()
      : '';

  const discoveredTestsByContender = {};
  const unionCandidateTests = [];
  for (const c of activeContenders) {
    const wtReal = getRealPathPreserveCase(c.worktreePath);
    const disc = await discoverContenderTestFiles(wtReal, baseSha, { execGit });
    const files = disc.ok ? disc.files : [];
    discoveredTestsByContender[c.id] = files;
    for (const relPath of files) {
      const sourceAbsPath = path.join(wtReal, ...relPath.split('/'));
      unionCandidateTests.push({
        fromContenderId: c.id,
        contenderId: c.id,
        testOwnerId: c.id,
        worktreePath: wtReal,
        relPath,
        sourcePath: sourceAbsPath,
        sourceAbsPath,
      });
    }
  }

  const matrix = [];
  for (const impl of activeContenders) {
    const implWtReal = getRealPathPreserveCase(impl.worktreePath);
    for (const owner of activeContenders) {
      const ownerFiles = discoveredTestsByContender[owner.id] || [];
      if (ownerFiles.length === 0) {
        matrix.push({
          implId: impl.id,
          testOwnerId: owner.id,
          status: 'no_tests',
          passed: null,
          exitCode: null,
          passCount: 0,
          failCount: 0,
          durationMs: 0,
          testFiles: [],
          failureExcerpt: '',
        });
        continue;
      }

      if (impl.id === owner.id) {
        const res = await runSingleTestCell({
          nodeBin,
          relPaths: ownerFiles,
          cwd: implWtReal,
          timeoutMs: testTimeoutMs,
          execRunner,
        });
        matrix.push({
          implId: impl.id,
          testOwnerId: owner.id,
          ...res,
          testFiles: [...ownerFiles],
        });
        continue;
      }

      const ownerWtReal = getRealPathPreserveCase(owner.worktreePath);
      const nonce = crypto.randomBytes(4).toString('hex');
      const writtenAbsPaths = [];
      const createdDirs = [];
      const ephemeralRels = [];

      try {
        for (let idx = 0; idx < ownerFiles.length; idx += 1) {
          const rel = ownerFiles[idx];
          const match = rel.match(TEST_FILE_RE);
          if (!match) continue;
          const relDir = match[1] ? match[1].slice(0, -1) : '';
          const suffix = match[3];
          const dirRes = ensureCleanSubdirsSync(implWtReal, relDir);
          createdDirs.push(...dirRes.createdDirs);
          if (!dirRes.ok) {
            throw new Error(`crosstest_parent_dir_unsafe:${relDir}`);
          }
          const ephName = `${CROSSTEST_EPHEMERAL_PREFIX}${nonce}_${idx}${suffix}`;
          const ephRel = relDir ? `${relDir}/${ephName}` : ephName;
          const ephAbs = path.join(dirRes.dirAbs, ephName);
          const srcAbs = path.join(ownerWtReal, ...rel.split('/'));
          fs.copyFileSync(srcAbs, ephAbs, fs.constants.COPYFILE_EXCL);
          writtenAbsPaths.push(ephAbs);
          ephemeralRels.push(ephRel);
        }

        const res = await runSingleTestCell({
          nodeBin,
          relPaths: ephemeralRels,
          cwd: implWtReal,
          timeoutMs: testTimeoutMs,
          execRunner,
        });
        matrix.push({
          implId: impl.id,
          testOwnerId: owner.id,
          ...res,
          testFiles: [...ownerFiles],
        });
      } catch (cellErr) {
        if (typeof execRunner === 'function') throw cellErr;
        matrix.push({
          implId: impl.id,
          testOwnerId: owner.id,
          status: 'failed',
          passed: false,
          exitCode: -1,
          passCount: 0,
          failCount: 1,
          durationMs: 0,
          testFiles: [...ownerFiles],
          failureExcerpt: String(cellErr?.message || cellErr || 'crosstest_cell_error').slice(0, MAX_FAILURE_EXCERPT_CHARS),
        });
      } finally {
        cleanupWrittenTestArtifactsSync({ writtenAbsPaths, createdDirs });
      }
    }
  }

  const ownDiagById = new Map();
  for (const cell of matrix) {
    if (cell.implId === cell.testOwnerId) ownDiagById.set(cell.implId, cell);
  }

  const divergences = [];
  for (const cell of matrix) {
    if (cell.implId === cell.testOwnerId) continue;
    const ownPassed = ownDiagById.get(cell.implId)?.passed === true;
    if (ownPassed && cell.passed === false) {
      divergences.push({
        implId: cell.implId,
        testOwnerId: cell.testOwnerId,
        failCount: cell.failCount,
        failureExcerpt: cell.failureExcerpt,
        testFiles: cell.testFiles,
      });
    }
  }

  const scores = {};
  const eligible = [];
  for (const c of activeContenders) {
    const row = matrix.filter((m) => m.implId === c.id);
    const ownPassed = ownDiagById.get(c.id)?.passed === true;
    const passedCells = row.filter((m) => m.passed === true).length;
    const failedCells = row.filter((m) => m.passed === false).length;
    const noTestsCells = row.filter((m) => m.status === 'no_tests').length;
    scores[c.id] = { ownPassed, passedCells, failedCells, noTestsCells };
    if (ownPassed) eligible.push({ id: c.id, passedCells, failedCells });
  }

  let recommendedWinnerId = null;
  if (eligible.length > 0) {
    eligible.sort((a, b) => (b.passedCells - a.passedCells) || (a.failedCells - b.failedCells));
    const top = eligible[0];
    const tied = eligible.some(
      (x, idx) => idx > 0 && x.passedCells === top.passedCells && x.failedCells === top.failedCells
    );
    if (!tied) recommendedWinnerId = top.id;
  }

  return {
    ok: true,
    raceId: race.raceId,
    ranAt: now,
    contenderIds: activeContenders.map((c) => c.id),
    discoveredTestsByContender,
    matrix,
    divergences,
    scores,
    recommendedWinnerId,
    unionCandidateTests,
  };
}

function collectCaseInsensitiveTargetSet(winnerReal) {
  const used = new Set();
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const abs = path.join(dir, ent.name);
      const rel = path.relative(winnerReal, abs).replace(/\\/g, '/');
      if (ent.isSymbolicLink()) {
        used.add(CASE_INSENSITIVE_FS ? rel.toLowerCase() : rel);
        continue;
      }
      if (ent.isDirectory()) {
        used.add(CASE_INSENSITIVE_FS ? rel.toLowerCase() : rel);
        walk(abs);
      } else if (ent.isFile()) {
        used.add(CASE_INSENSITIVE_FS ? rel.toLowerCase() : rel);
      }
    }
  };
  walk(winnerReal);
  return used;
}

/**
 * Plans collision-free copying of losing contender tests into `winnerWorktreePath`.
 */
export function buildTestUnionPlan({
  winnerWorktreePath,
  winnerId = '',
  loserTestEntries = [],
} = {}) {
  const rawWinner = typeof winnerWorktreePath === 'string' ? winnerWorktreePath.trim() : '';
  if (!rawWinner || !fs.existsSync(rawWinner)) {
    return { ok: false, error: 'winner_worktree_missing', entries: [], skipped: [] };
  }
  const winnerReal = getRealPathPreserveCase(rawWinner);
  const cleanWinnerId = String(winnerId || '').trim().toLowerCase();
  const occupied = collectCaseInsensitiveTargetSet(winnerReal);
  const entries = [];
  const skipped = [];

  for (const rawEntry of Array.isArray(loserTestEntries) ? loserTestEntries : []) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const fromId = String(
      rawEntry.fromContenderId || rawEntry.contenderId || rawEntry.testOwnerId || rawEntry.ownerId || rawEntry.id || ''
    )
      .trim()
      .toLowerCase();
    if (cleanWinnerId && fromId === cleanWinnerId) continue;

    const rawRel = rawEntry.relPath || rawEntry.relativePath || rawEntry.testFile || rawEntry.file || rawEntry.path || '';
    const relNormalized = String(rawRel).replace(/\\/g, '/').replace(/^\.\//, '');
    const match = relNormalized.match(TEST_FILE_RE);
    const segments = relNormalized.split('/');

    const srcRootRaw = rawEntry.worktreePath || rawEntry.sourceWorktreePath || '';
    const srcAbsRaw = rawEntry.sourceAbsPath || rawEntry.sourcePath || rawEntry.absPath || '';
    const sourceRoot = srcRootRaw ? getRealPathPreserveCase(srcRootRaw) : '';

    if (
      !relNormalized ||
      relNormalized.startsWith('/') ||
      /^[A-Za-z]:/.test(relNormalized) ||
      relNormalized.includes('\x00') ||
      segments.some((s) => !s || s === '.' || s === '..' || s.startsWith('-')) ||
      !match ||
      match[2].startsWith(CROSSTEST_EPHEMERAL_PREFIX)
    ) {
      skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'invalid_rel_path' });
      continue;
    }

    if (!sourceRoot) {
      skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'missing_source_root' });
      continue;
    }

    const validRel = isContainedRegularRelFile(sourceRoot, relNormalized);
    if (!validRel) {
      skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'unsafe_or_symlink_source' });
      continue;
    }

    const canonicalSourceAbs = path.join(sourceRoot, ...validRel.split('/'));
    if (srcAbsRaw) {
      try {
        if (realpathNative(path.resolve(srcAbsRaw)) !== realpathNative(canonicalSourceAbs)) {
          skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'source_path_mismatch' });
          continue;
        }
      } catch {
        skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'unsafe_or_symlink_source' });
        continue;
      }
    }

    let rawContent = '';
    try {
      rawContent = fs.readFileSync(canonicalSourceAbs, 'utf8');
    } catch {
      skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'source_unreadable' });
      continue;
    }
    if (!rawContent.trim()) {
      skipped.push({ fromContenderId: fromId, relPath: relNormalized, reason: 'empty_test_file' });
      continue;
    }

    const relDir = match[1] ? match[1].slice(0, -1) : '';
    const stem = match[2];
    const suffix = match[3];
    const safeId = (fromId.replace(/[^a-z0-9_-]/g, '') || 'peer').slice(0, 12);

    const keyOf = (r) => (CASE_INSENSITIVE_FS ? r.toLowerCase() : r);
    let targetRelPath = validRel;
    let collided = false;
    if (occupied.has(keyOf(targetRelPath))) {
      collided = true;
      let candidate = `${relDir ? `${relDir}/` : ''}${stem}.race-${safeId}${suffix}`;
      let n = 2;
      while (occupied.has(keyOf(candidate))) {
        candidate = `${relDir ? `${relDir}/` : ''}${stem}.race-${safeId}-${n}${suffix}`;
        n += 1;
      }
      targetRelPath = candidate;
    }
    occupied.add(keyOf(targetRelPath));

    entries.push({
      fromContenderId: fromId,
      sourceAbsPath: canonicalSourceAbs,
      origRelPath: validRel,
      targetRelPath,
      collided,
    });
  }

  return { ok: true, entries, skipped };
}

/**
 * Copies planned union tests (CRLF -> LF normalized) into `winnerWorktreePath` and verifies ALL
 * union tests with `node --test`. Atomically rolls back every added file & empty created dir on failure.
 */
export async function applyTestUnionToWorktree({
  winnerWorktreePath,
  winnerOwnTests = [],
  plan,
  nodeBin = process.execPath,
  testTimeoutMs = 45_000,
  execRunner = null,
} = {}) {
  const rawWinner = typeof winnerWorktreePath === 'string' ? winnerWorktreePath.trim() : '';
  if (!rawWinner || !fs.existsSync(rawWinner)) {
    return { ok: false, error: 'winner_worktree_missing', rolledBack: false, addedFiles: [], writtenAbsPaths: [], createdDirs: [] };
  }
  const winnerReal = getRealPathPreserveCase(rawWinner);
  const planEntries = Array.isArray(plan?.entries) ? plan.entries : [];

  const writtenAbsPaths = [];
  const createdDirs = [];
  const addedFiles = [];

  try {
    for (const item of planEntries) {
      const targetRel = String(item.targetRelPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
      const parts = targetRel.split('/');
      if (!targetRel || parts.some((s) => !s || s === '.' || s === '..' || s.startsWith('-'))) {
        const cleanRes = cleanupWrittenTestArtifactsSync({ writtenAbsPaths, createdDirs });
        return { ok: false, error: 'test_union_failed', rolledBack: cleanRes.ok, addedFiles: [], writtenAbsPaths: [], createdDirs: [] };
      }
      const fileName = parts.pop();
      const relDir = parts.join('/');
      const dirRes = ensureCleanSubdirsSync(winnerReal, relDir);
      createdDirs.push(...dirRes.createdDirs);
      if (!dirRes.ok || !fileName) {
        const cleanRes = cleanupWrittenTestArtifactsSync({ writtenAbsPaths, createdDirs });
        return { ok: false, error: 'test_union_failed', rolledBack: cleanRes.ok, addedFiles: [], writtenAbsPaths: [], createdDirs: [] };
      }
      const targetAbs = path.join(dirRes.dirAbs, fileName);
      const rawContent = fs.readFileSync(item.sourceAbsPath, 'utf8');
      const lfContent = rawContent.replace(/\r\n/g, '\n');
      fs.writeFileSync(targetAbs, lfContent, { encoding: 'utf8', flag: 'wx' });
      writtenAbsPaths.push(targetAbs);
      addedFiles.push(targetRel);
    }

    const toRun = Array.from(new Set([...(Array.isArray(winnerOwnTests) ? winnerOwnTests : []), ...addedFiles]));
    if (toRun.length > 0) {
      const verification = await runSingleTestCell({
        nodeBin,
        relPaths: toRun,
        cwd: winnerReal,
        timeoutMs: testTimeoutMs,
        execRunner,
      });
      if (!verification.passed) {
        const cleanRes = cleanupWrittenTestArtifactsSync({ writtenAbsPaths, createdDirs });
        return {
          ok: false,
          error: 'test_union_failed',
          rolledBack: cleanRes.ok,
          addedFiles: [],
          failedFiles: [...addedFiles],
          writtenAbsPaths: [],
          createdDirs: [],
          verification,
        };
      }
      return {
        ok: true,
        addedFiles,
        rolledBack: false,
        writtenAbsPaths,
        createdDirs,
        verification,
      };
    }

    return {
      ok: true,
      addedFiles,
      rolledBack: false,
      writtenAbsPaths,
      createdDirs,
      verification: { status: 'no_tests', passed: true, passCount: 0, failCount: 0, durationMs: 0, failureExcerpt: '' },
    };
  } catch (err) {
    const cleanRes = cleanupWrittenTestArtifactsSync({ writtenAbsPaths, createdDirs });
    return {
      ok: false,
      error: 'test_union_failed',
      detail: String(err?.message || err || ''),
      rolledBack: cleanRes.ok,
      addedFiles: [],
      failedFiles: [...addedFiles],
      writtenAbsPaths: [],
      createdDirs: [],
    };
  }
}
