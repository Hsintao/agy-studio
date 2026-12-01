import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const realpathNative = fs.realpathSync.native || fs.realpathSync;

// Invariant I8: isolate module-load STATE_DIR before importing daemon modules; never touch ~/.gemini/antigravity/anti-claude/
const SUITE_ENV_TMP = realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-l2-blind-env-')));
process.env.ANTI_CLAUDE_STATE_DIR = path.join(SUITE_ENV_TMP, 'state');
process.env.ANTI_CLAUDE_BRAIN_DIR = path.join(SUITE_ENV_TMP, 'brain');
process.env.ANTI_CLAUDE_CONVERSATIONS_DIR = path.join(SUITE_ENV_TMP, 'conversations');
process.env.ANTI_CLAUDE_NATIVE_PROJECTS_DIR = path.join(SUITE_ENV_TMP, 'projects');
fs.mkdirSync(process.env.ANTI_CLAUDE_STATE_DIR, { recursive: true });
const cleanSuiteTmp = () => {
  try { fs.rmSync(SUITE_ENV_TMP, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanSuiteTmp);
after(cleanSuiteTmp);

let crosstestMod;
try {
  crosstestMod = await import('../studio/daemon/race-crosstest.mjs');
} catch (err) {
  cleanSuiteTmp();
  throw err;
}
const {
  CROSSTEST_EPHEMERAL_PREFIX,
  selectQuotaAwareDefaultContenders,
  discoverContenderTestFiles,
  runContenderCrossTestMatrix,
  buildTestUnionPlan,
  applyTestUnionToWorktree,
} = crosstestMod;

const {
  RACE_ACTIONS,
  prepareForkAndRace,
  getRaceStatus,
  landRaceWinner,
  pruneRace,
  getQuotaAwareRaceDefaults,
  runRaceCrossTest,
  handleRaceRpc,
} = await import('../studio/daemon/race-service.mjs');

const { handleProjectRpcRequest } = await import('../core/daemon/overview-skills.mjs');

const BANNED_MODEL_RE = /sonnet|\boss\b|argon|hydrogen|3\.8\s*flash/i;

function mkTmp(prefix = 'agy-l2-blind-') {
  return realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createModuleRepo(rootDir, name = 'calc-repo') {
  const repoDir = path.join(rootDir, name);
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
  git(repoDir, ['config', 'user.name', 'AGY Blind L2']);
  git(repoDir, ['config', 'user.email', 'blind-l2@agy.local']);
  fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"calc-fixture","version":"1.0.0","private":true,"type":"module"}\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'src', 'calc.mjs'), 'export function divide(a, b) {\n  return a / b;\n}\n', 'utf8');
  git(repoDir, ['add', 'package.json', 'src/calc.mjs']);
  git(repoDir, ['commit', '-m', 'chore: initial module repo']);
  return repoDir;
}

function makeOpts(tmp, repoDir, extra = {}) {
  const stateDir = path.join(tmp, 'state');
  const convWtDir = path.join(stateDir, 'conv-worktrees');
  const brainDir = path.join(tmp, 'brain');
  const conversationsDir = path.join(tmp, 'conversations');
  for (const d of [convWtDir, brainDir, conversationsDir]) fs.mkdirSync(d, { recursive: true });
  return { stateDir, convWtDir, brainDir, conversationsDir, authorizedDirs: repoDir ? [repoDir] : [], allowUnregistered: true, ...extra };
}

function findMatrixCell(matrix, implId, testOwnerId) {
  if (Array.isArray(matrix)) return matrix.find((c) => c && c.implId === implId && c.testOwnerId === testOwnerId) || null;
  if (matrix && typeof matrix === 'object') return matrix[implId]?.[testOwnerId] || matrix[`${implId}:${testOwnerId}`] || null;
  return null;
}

function listAllFilesRec(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (cur) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(abs);
      else out.push(path.relative(dir, abs).replace(/\\/g, '/'));
    }
  };
  walk(dir);
  return out.sort();
}

function makeLoserEntry(contenderId, worktreePath, relPath) {
  const abs = path.join(worktreePath, ...relPath.split('/'));
  return {
    contenderId, testOwnerId: contenderId, ownerId: contenderId, id: contenderId,
    worktreePath, sourceWorktreePath: worktreePath,
    relPath, relativePath: relPath, testFile: relPath, file: relPath, path: relPath,
    sourcePath: abs, absPath: abs,
  };
}

test('L2.1 selectQuotaAwareDefaultContenders enforces Number.isFinite(0), fail-closed null quota, banned model filtering, and 2-way/3-way claudeProtected slot matrix', () => {
  assert.equal(CROSSTEST_EPHEMERAL_PREFIX, '__agy_crosstest_');

  const defRes = selectQuotaAwareDefaultContenders();
  assert.equal(defRes.ok, true);
  assert.equal(defRes.count, 2);
  assert.equal(defRes.claudeProtected, true);
  assert.equal(defRes.quotaUnknown, true);
  assert.equal(defRes.orchestratorWarning, true);
  assert.ok(typeof defRes.reason === 'string' && defRes.reason.length > 0);
  assert.deepEqual(defRes.quotaSummary, { geminiWeeklyPct: null, claudeWeeklyPct: null, claudeFiveHourPct: null });
  assert.deepEqual(defRes.contenders.map((c) => c.id), ['a', 'b']);
  assert.match(defRes.contenders[0].modelHint, /Gemini 4 Neon \(High\)/i);
  assert.match(defRes.contenders[1].modelHint, /Gemini 4 Carbon \(High\)/i);
  for (const c of defRes.contenders) {
    assert.equal(typeof c.label, 'string');
    assert.equal(typeof c.pool, 'string');
  }

  // Explicit Number.isFinite: 0 MUST stay 0 (never 0 || 100!)
  const zeroRes = selectQuotaAwareDefaultContenders({
    quotaState: { claude: { weeklyRemainingPct: 0, fiveHourRemainingPct: 0 }, gemini: { weeklyRemainingPct: 0, fiveHourRemainingPct: 0 } },
    count: 2,
  });
  assert.equal(zeroRes.quotaUnknown, false);
  assert.equal(zeroRes.claudeProtected, true);
  assert.deepEqual(zeroRes.quotaSummary, { geminiWeeklyPct: 0, claudeWeeklyPct: 0, claudeFiveHourPct: 0 });
  assert.match(zeroRes.contenders[0].modelHint, /Neon/i);
  assert.match(zeroRes.contenders[1].modelHint, /Carbon/i);

  // Banned models pre-filtered across string & { label } entries (and never leaked even if only banned models are supplied)
  const mixedModels = [
    'Claude Sonnet 4.5 (High)', { label: 'GPT OSS 120B' }, { label: 'Gemini Argon (High)' },
    'Gemini Hydrogen', { label: 'Gemini 3.8 Flash' }, { label: 'Gemini 4 Neon (High)' },
    'Gemini 4 Carbon (High)', { label: 'Claude Opus 5.5 (High)' },
  ];
  const abundantQuota = { claude: { weeklyRemainingPct: 75, fiveHourRemainingPct: 85 }, gemini: { weeklyRemainingPct: 80, fiveHourRemainingPct: 90 } };
  const filtered3 = selectQuotaAwareDefaultContenders({ quotaState: abundantQuota, availableModels: mixedModels, count: 3 });
  assert.equal(filtered3.claudeProtected, false);
  assert.equal(filtered3.quotaUnknown, false);
  assert.equal(filtered3.count, 3);
  assert.deepEqual(filtered3.contenders.map((c) => [c.id, c.modelHint]), [
    ['a', 'Gemini 4 Neon (High)'],
    ['b', 'Gemini 4 Carbon (High)'],
    ['c', 'Claude Opus 5.5 (High)'],
  ]);
  for (const c of filtered3.contenders) {
    assert.equal(BANNED_MODEL_RE.test(c.modelHint), false);
    assert.equal(BANNED_MODEL_RE.test(c.label), false);
  }

  const onlyBanned = selectQuotaAwareDefaultContenders({
    quotaState: abundantQuota,
    availableModels: ['Claude Sonnet 4.5', { label: 'GPT OSS' }, 'Gemini Argon', 'Gemini Hydrogen', 'Gemini 3.8 Flash'],
    count: 3,
  });
  for (const c of onlyBanned.contenders) assert.equal(BANNED_MODEL_RE.test(c.modelHint), false);

  // Unprotected 2-way selects [Neon, Opus]
  const unprot2 = selectQuotaAwareDefaultContenders({
    quotaState: { claude: { weeklyRemainingPct: 35, fiveHourRemainingPct: 15 }, gemini: { weeklyRemainingPct: 60, fiveHourRemainingPct: 80 } },
    availableModels: mixedModels,
    count: 2,
  });
  assert.equal(unprot2.claudeProtected, false);
  assert.deepEqual(unprot2.contenders.map((c) => [c.id, c.modelHint]), [
    ['a', 'Gemini 4 Neon (High)'],
    ['b', 'Claude Opus 5.5 (High)'],
  ]);

  // Protected 3-way slot 'c' gating: weekly 25 > floor(15)+5 & 5h 20 >= 15 -> Opus allowed on 'c'
  const prot3AllowOpus = selectQuotaAwareDefaultContenders({
    quotaState: { claude: { weeklyRemainingPct: 25, fiveHourRemainingPct: 20 }, gemini: { weeklyRemainingPct: 70, fiveHourRemainingPct: 80 } },
    availableModels: mixedModels,
    count: 3,
  });
  assert.equal(prot3AllowOpus.claudeProtected, true);
  assert.deepEqual(prot3AllowOpus.contenders.map((c) => c.modelHint), [
    'Gemini 4 Neon (High)', 'Gemini 4 Carbon (High)', 'Claude Opus 5.5 (High)',
  ]);

  // Weekly === floor + 5 (20 <= 20) -> slot 'c' falls back to modelHint: '', pool: 'default'
  const prot3AtThreshold = selectQuotaAwareDefaultContenders({
    quotaState: { claude: { weeklyRemainingPct: 20, fiveHourRemainingPct: 80 }, gemini: { weeklyRemainingPct: 70, fiveHourRemainingPct: 80 } },
    availableModels: mixedModels,
    count: 3,
  });
  assert.equal(prot3AtThreshold.claudeProtected, true);
  assert.equal(prot3AtThreshold.contenders[2].modelHint, '');
  assert.equal(prot3AtThreshold.contenders[2].pool, 'default');

  // High weekly (80%) but 5h < 15 (14%) -> claudeProtected: true AND slot 'c' blocked to default
  const protBy5h = selectQuotaAwareDefaultContenders({
    quotaState: { claude: { weeklyRemainingPct: 80, fiveHourRemainingPct: 14 }, gemini: { weeklyRemainingPct: 90, fiveHourRemainingPct: 90 } },
    availableModels: mixedModels,
    count: 3,
  });
  assert.equal(protBy5h.claudeProtected, true);
  assert.equal(protBy5h.contenders[2].modelHint, '');
  assert.equal(protBy5h.contenders[2].pool, 'default');

  // claudeWeeklyPct <= claudeFloorPct even if claudeAbundantPct < claudeFloorPct
  const protByFloor = selectQuotaAwareDefaultContenders({
    quotaState: { claude: { weeklyRemainingPct: 15, fiveHourRemainingPct: 90 }, gemini: { weeklyRemainingPct: 90, fiveHourRemainingPct: 90 } },
    claudeAbundantPct: 10,
    claudeFloorPct: 15,
    availableModels: mixedModels,
    count: 2,
  });
  assert.equal(protByFloor.claudeProtected, true);
  assert.equal(protByFloor.contenders[1].modelHint, 'Gemini 4 Carbon (High)');
});

test('L2.2 getQuotaAwareRaceDefaults reads stateDir/quota-state.json or opts.quotaOpts override and routes via handleRaceRpc', async () => {
  const tmp = mkTmp();
  try {
    const opts = makeOpts(tmp, null);
    const missingRes = await getQuotaAwareRaceDefaults({ count: 3 }, opts);
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.quotaUnknown, true);
    assert.equal(missingRes.claudeProtected, true);
    assert.equal(missingRes.contenders[2].modelHint, '');
    assert.equal(missingRes.contenders[2].pool, 'default');

    fs.writeFileSync(
      path.join(opts.stateDir, 'quota-state.json'),
      JSON.stringify({ schema: 1, claude: { weeklyRemainingPct: 68, fiveHourRemainingPct: 90 }, gemini: { weeklyRemainingPct: 82, fiveHourRemainingPct: 95 } }),
      'utf8'
    );
    const stateRes = await handleRaceRpc(
      'getQuotaAwareRaceDefaults',
      { count: 2, availableModels: ['Gemini 4 Neon (High)', 'Claude Opus 5.5 (High)', 'Claude Sonnet 4.5'] },
      opts
    );
    assert.equal(stateRes.ok, true);
    assert.equal(stateRes.claudeProtected, false);
    assert.deepEqual(stateRes.contenders.map((c) => c.modelHint), ['Gemini 4 Neon (High)', 'Claude Opus 5.5 (High)']);

    const overrideFile = path.join(tmp, 'depleted-quota.json');
    fs.writeFileSync(
      overrideFile,
      JSON.stringify({ schema: 1, claude: { weeklyRemainingPct: 0, fiveHourRemainingPct: 0 }, gemini: { weeklyRemainingPct: 55, fiveHourRemainingPct: 80 } }),
      'utf8'
    );
    const overrideRes = await getQuotaAwareRaceDefaults(
      { count: 2, availableModels: ['Gemini 4 Neon (High)', 'Gemini 4 Carbon (High)', 'Claude Opus 5.5 (High)'] },
      { ...opts, quotaOpts: { quotaStateFile: overrideFile } }
    );
    assert.equal(overrideRes.claudeProtected, true);
    assert.equal(overrideRes.quotaSummary.claudeWeeklyPct, 0);
    assert.equal(overrideRes.contenders[1].modelHint, 'Gemini 4 Carbon (High)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.3 discoverContenderTestFiles blocks invalid/flag baseSha and scans committed, staged, unstaged, and untracked test files while excluding symlinks, node_modules, .git, and ephemeral files', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createModuleRepo(tmp, 'discover-repo');
    const flagSentinel = path.join(tmp, 'flag-injected-out');

    fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'test', 'baseline-unchanged.test.mjs'), '// baseline\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'test', 'unstaged-mod.spec.mjs'), '// v1\n', 'utf8');
    git(repoDir, ['add', 'test/baseline-unchanged.test.mjs', 'test/unstaged-mod.spec.mjs']);
    git(repoDir, ['commit', '-m', 'chore: add baseline tests']);
    const baseSha = git(repoDir, ['rev-parse', 'HEAD']);

    for (const badSha of [`--output=${flagSentinel}`, '-n', '12345', 'g'.repeat(40)]) {
      assert.deepEqual(await discoverContenderTestFiles(repoDir, badSha), { ok: false, error: 'invalid_base_sha', files: [] });
    }
    assert.equal(fs.existsSync(flagSentinel), false);
    assert.equal((await discoverContenderTestFiles(repoDir, '')).ok, true);

    fs.mkdirSync(path.join(repoDir, 'src', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'test', 'committed.test.mjs'), '// committed\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'src', 'sub', 'committed.spec.cjs'), '// cjs spec\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'src', 'not-a-test.mjs'), '// impl\n', 'utf8');
    git(repoDir, ['add', 'test/committed.test.mjs', 'src/sub/committed.spec.cjs', 'src/not-a-test.mjs']);
    git(repoDir, ['commit', '-m', 'feat: contender committed tests']);

    fs.writeFileSync(path.join(repoDir, 'test', 'staged.test.js'), '// staged\n', 'utf8');
    git(repoDir, ['add', 'test/staged.test.js']);
    fs.writeFileSync(path.join(repoDir, 'test', 'unstaged-mod.spec.mjs'), '// v2 modified unstaged\n', 'utf8');
    fs.mkdirSync(path.join(repoDir, 'nested', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'nested', 'deep', 'untracked.spec.js'), '// untracked\n', 'utf8');

    fs.mkdirSync(path.join(repoDir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'node_modules', 'pkg', 'ignored.test.js'), '// nm\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'test', `${CROSSTEST_EPHEMERAL_PREFIX}999_0.test.mjs`), '// ephemeral\n', 'utf8');

    const outsideDir = path.join(tmp, 'outside-secret');
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideTest = path.join(outsideDir, 'secret.test.mjs');
    fs.writeFileSync(outsideTest, '// outside\n', 'utf8');
    fs.symlinkSync(outsideTest, path.join(repoDir, 'test', 'leaf-symlink.test.mjs'));
    fs.symlinkSync(outsideDir, path.join(repoDir, 'test', 'dir-symlink'));

    const res = await discoverContenderTestFiles(repoDir, baseSha);
    assert.equal(res.ok, true);
    assert.deepEqual(res.files, [
      'nested/deep/untracked.spec.js',
      'src/sub/committed.spec.cjs',
      'test/committed.test.mjs',
      'test/staged.test.js',
      'test/unstaged-mod.spec.mjs',
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.4 runContenderCrossTestMatrix runs real 3x3 node --test matrix, preserves relative depth and .test.cjs suffix, detects divergences, and enforces own-diagonal winner rule', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createModuleRepo(tmp, 'matrix-3x3-repo');
    const opts = makeOpts(tmp, repoDir);
    const prep = await prepareForkAndRace(
      {
        repoRoot: repoDir,
        prompt: 'Harden divide(a, b) with zero-division and NaN validation',
        slug: 'div-3way',
        includeDirty: false,
        contenders: [
          { id: 'a', label: 'Neon', modelHint: 'Gemini 4 Neon (High)' },
          { id: 'b', label: 'Carbon', modelHint: 'Gemini 4 Carbon (High)' },
          { id: 'c', label: 'Opus', modelHint: 'Claude Opus 5.5 (High)' },
        ],
      },
      opts
    );
    assert.equal(prep.ok, true);
    const [cA, cB, cC] = prep.race.contenders;
    const fullImpl = 'export function divide(a, b) {\n  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new TypeError("non_finite");\n  if (b === 0) throw new RangeError("div_zero");\n  return a / b;\n}\n';

    // A: full impl + nested ESM test (relative ../../src/calc.mjs) + CJS .test.cjs (suffix preservation in type:module repo)
    fs.writeFileSync(path.join(cA.worktreePath, 'src', 'calc.mjs'), fullImpl, 'utf8');
    fs.mkdirSync(path.join(cA.worktreePath, 'test', 'unit'), { recursive: true });
    fs.writeFileSync(
      path.join(cA.worktreePath, 'test', 'unit', 'zero.test.mjs'),
      'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { divide } from "../../src/calc.mjs";\ntest("zero divisor", () => { assert.equal(divide(12, 3), 4); assert.throws(() => divide(5, 0), RangeError); });\n',
      'utf8'
    );
    fs.mkdirSync(path.join(cA.worktreePath, 'cjs-suite'), { recursive: true });
    fs.writeFileSync(
      path.join(cA.worktreePath, 'cjs-suite', 'interop.test.cjs'),
      'const assert = require("node:assert/strict");\nconst path = require("node:path");\nconst test = require("node:test");\nconst { pathToFileURL } = require("node:url");\ntest("CJS suffix", async () => { assert.equal(path.extname(__filename), ".cjs"); const m = await import(pathToFileURL(path.resolve(__dirname, "../src/calc.mjs")).href); assert.equal(m.divide(9, 3), 3); });\n',
      'utf8'
    );
    git(cA.worktreePath, ['add', '.']);
    git(cA.worktreePath, ['commit', '-m', 'feat(a): full divide + esm/cjs tests']);

    // B: forgets b === 0 check, writes NaN test (passes own diagonal, fails A's peer test)
    fs.writeFileSync(
      path.join(cB.worktreePath, 'src', 'calc.mjs'),
      'export function divide(a, b) {\n  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new TypeError("non_finite");\n  return a / b;\n}\n',
      'utf8'
    );
    fs.mkdirSync(path.join(cB.worktreePath, 'test', 'edge'), { recursive: true });
    fs.writeFileSync(
      path.join(cB.worktreePath, 'test', 'edge', 'nan.spec.mjs'),
      'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { divide } from "../../src/calc.mjs";\ntest("rejects NaN", () => assert.throws(() => divide(Number.NaN, 2), TypeError));\n',
      'utf8'
    );
    git(cB.worktreePath, ['add', '.']);
    git(cB.worktreePath, ['commit', '-m', 'feat(b): partial divide + nan spec']);

    // C: full impl, ZERO tests -> own diagonal is 'no_tests' (passed: null), so C cannot win or tie recommendedWinnerId
    fs.writeFileSync(path.join(cC.worktreePath, 'src', 'calc.mjs'), fullImpl, 'utf8');
    git(cC.worktreePath, ['add', '.']);
    git(cC.worktreePath, ['commit', '-m', 'feat(c): full divide without tests']);

    const fixedNow = 1764600000000;
    const matrixRes = await runContenderCrossTestMatrix({ race: prep.race, testTimeoutMs: 15000, now: fixedNow });
    const discFiles = (v) => (Array.isArray(v) ? v : Array.isArray(v?.files) ? v.files : []);

    assert.equal(matrixRes.ok, true);
    assert.equal(matrixRes.raceId, prep.race.raceId);
    assert.equal(matrixRes.ranAt, fixedNow);
    assert.deepEqual(matrixRes.contenderIds, ['a', 'b', 'c']);
    assert.deepEqual(discFiles(matrixRes.discoveredTestsByContender.a), ['cjs-suite/interop.test.cjs', 'test/unit/zero.test.mjs']);
    assert.deepEqual(discFiles(matrixRes.discoveredTestsByContender.b), ['test/edge/nan.spec.mjs']);
    assert.deepEqual(discFiles(matrixRes.discoveredTestsByContender.c), []);

    const cellAA = findMatrixCell(matrixRes.matrix, 'a', 'a');
    const cellAB = findMatrixCell(matrixRes.matrix, 'a', 'b');
    const cellAC = findMatrixCell(matrixRes.matrix, 'a', 'c');
    const cellBA = findMatrixCell(matrixRes.matrix, 'b', 'a');
    const cellBB = findMatrixCell(matrixRes.matrix, 'b', 'b');
    const cellCA = findMatrixCell(matrixRes.matrix, 'c', 'a');
    const cellCC = findMatrixCell(matrixRes.matrix, 'c', 'c');

    assert.equal(cellAA.status, 'passed');
    assert.equal(cellAA.passed, true);
    assert.ok(cellAA.passCount >= 2 && cellAA.failCount === 0 && typeof cellAA.durationMs === 'number');
    assert.ok(Array.isArray(cellAA.testFiles) && cellAA.testFiles.length === 2);
    assert.equal(cellAB.status, 'passed');
    assert.equal(cellAB.passed, true);
    assert.equal(cellAC.status, 'no_tests');
    assert.equal(cellAC.passed, null);
    assert.equal(cellBA.status, 'failed');
    assert.equal(cellBA.passed, false);
    assert.ok(cellBA.failCount >= 1 && String(cellBA.failureExcerpt || '').length > 0);
    assert.equal(cellBB.status, 'passed');
    assert.equal(cellCA.status, 'passed');
    assert.equal(cellCC.status, 'no_tests');
    assert.equal(cellCC.passed, null);

    assert.equal(matrixRes.divergences.length, 1);
    assert.equal(matrixRes.divergences[0].implId, 'b');
    assert.equal(matrixRes.divergences[0].testOwnerId, 'a');
    assert.equal(matrixRes.recommendedWinnerId, 'a');
    assert.ok(matrixRes.scores);
    assert.ok(matrixRes.unionCandidateTests !== undefined);
    if (Array.isArray(matrixRes.unionCandidateTests)) {
      const uPlan = buildTestUnionPlan({ winnerWorktreePath: cA.worktreePath, winnerId: 'a', loserTestEntries: matrixRes.unionCandidateTests });
      assert.equal(uPlan.ok, true);
    }

    for (const c of [cA, cB, cC]) {
      assert.equal(listAllFilesRec(c.worktreePath).some((f) => f.includes(CROSSTEST_EPHEMERAL_PREFIX)), false);
      assert.equal(git(c.worktreePath, ['status', '--porcelain']), '');
    }
    assert.equal(fs.existsSync(path.join(cB.worktreePath, 'cjs-suite')), false);
    assert.equal(fs.existsSync(path.join(cB.worktreePath, 'test', 'unit')), false);
    assert.equal(fs.existsSync(path.join(cC.worktreePath, 'test')), false);
    assert.equal(fs.existsSync(path.join(cC.worktreePath, 'cjs-suite')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.5 runContenderCrossTestMatrix returns null recommendedWinnerId on ties or failed own diagonal, and cleans ephemeral dirs on timeout or runner crash', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createModuleRepo(tmp, 'tie-timeout-repo');
    const opts = makeOpts(tmp, repoDir);

    const prepTie = await prepareForkAndRace({ repoRoot: repoDir, prompt: 'Tie test', slug: 'tie-check', includeDirty: false }, opts);
    for (const c of prepTie.race.contenders) {
      fs.mkdirSync(path.join(c.worktreePath, 'test'), { recursive: true });
      fs.writeFileSync(
        path.join(c.worktreePath, 'test', `${c.id}.test.mjs`),
        'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { divide } from "../src/calc.mjs";\ntest("ok", () => assert.equal(divide(6, 2), 3));\n',
        'utf8'
      );
      git(c.worktreePath, ['add', '.']);
      git(c.worktreePath, ['commit', '-m', `test(${c.id}): pass`]);
    }
    const tieRes = await runContenderCrossTestMatrix({ race: prepTie.race, testTimeoutMs: 10000 });
    assert.equal(tieRes.ok, true);
    assert.equal(tieRes.recommendedWinnerId, null);
    assert.equal(tieRes.divergences.length, 0);

    const prepFail = await prepareForkAndRace({ repoRoot: repoDir, prompt: 'Timeout test', slug: 'timeout-check', includeDirty: false }, opts);
    const [fA, fB] = prepFail.race.contenders;
    fs.mkdirSync(path.join(fA.worktreePath, 'test'), { recursive: true });
    fs.writeFileSync(path.join(fA.worktreePath, 'test', 'broken-own.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("fail own", () => assert.equal(1, 2));\n', 'utf8');
    git(fA.worktreePath, ['add', '.']);
    git(fA.worktreePath, ['commit', '-m', 'test(a): broken own']);

    fs.mkdirSync(path.join(fB.worktreePath, 'deep', 'nested', 'hang'), { recursive: true });
    fs.writeFileSync(path.join(fB.worktreePath, 'deep', 'nested', 'hang', 'slow.spec.mjs'), 'import test from "node:test";\ntest("hangs", async () => { await new Promise((r) => setTimeout(r, 5000)); });\n', 'utf8');
    git(fB.worktreePath, ['add', '.']);
    git(fB.worktreePath, ['commit', '-m', 'test(b): hanging spec']);

    const timeoutRes = await runContenderCrossTestMatrix({ race: prepFail.race, testTimeoutMs: 250 });
    assert.equal(timeoutRes.ok, true);
    assert.equal(timeoutRes.recommendedWinnerId, null);
    assert.equal(timeoutRes.divergences.length, 0);
    assert.equal(findMatrixCell(timeoutRes.matrix, 'a', 'b').status, 'failed');
    assert.equal(fs.existsSync(path.join(fA.worktreePath, 'deep')), false);
    assert.equal(listAllFilesRec(fA.worktreePath).some((f) => f.includes(CROSSTEST_EPHEMERAL_PREFIX)), false);

    try {
      await runContenderCrossTestMatrix({ race: prepFail.race, execRunner: async () => { throw new Error('runner_crash'); } });
    } catch {}
    assert.equal(fs.existsSync(path.join(fA.worktreePath, 'deep')), false);
    assert.equal(listAllFilesRec(fA.worktreePath).some((f) => f.includes(CROSSTEST_EPHEMERAL_PREFIX)), false);

    await pruneRace({ raceId: prepTie.race.raceId, force: true }, opts);
    await pruneRace({ raceId: prepFail.race.raceId, force: true }, opts);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.6 buildTestUnionPlan & applyTestUnionToWorktree resolve case-insensitive/-2 collisions, skip symlinks/escapes, normalize CRLF->LF, and atomically roll back on failure or timeout', async () => {
  const tmp = mkTmp();
  try {
    const winnerDir = path.join(tmp, 'winner-wt');
    const loserDirB = path.join(tmp, 'loser-b');
    const loserDirC = path.join(tmp, 'loser-c');
    fs.mkdirSync(path.join(winnerDir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(loserDirB, 'test', 'brand-new'), { recursive: true });
    fs.mkdirSync(path.join(loserDirC, 'test', 'ephemeral-dir'), { recursive: true });
    fs.writeFileSync(path.join(winnerDir, 'package.json'), '{"type":"module"}\n', 'utf8');

    const passBody = 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("pass", () => assert.equal(2 + 2, 4));\n';
    fs.writeFileSync(path.join(winnerDir, 'test', 'Foo.test.mjs'), passBody, 'utf8');
    fs.writeFileSync(path.join(winnerDir, 'test', 'exact.test.mjs'), passBody, 'utf8');
    fs.writeFileSync(path.join(winnerDir, 'test', 'exact.race-b.test.mjs'), passBody, 'utf8');

    const crlfPassBody = passBody.replace(/\n/g, '\r\n');
    fs.writeFileSync(path.join(loserDirB, 'test', 'foo.test.mjs'), crlfPassBody, 'utf8');
    fs.writeFileSync(path.join(loserDirB, 'test', 'exact.test.mjs'), crlfPassBody, 'utf8');
    fs.writeFileSync(path.join(loserDirB, 'test', 'brand-new', 'fresh.spec.cjs'), 'const assert = require("node:assert/strict");\r\nconst test = require("node:test");\r\ntest("cjs", () => assert.equal(1, 1));\r\n', 'utf8');

    const outsideFile = path.join(tmp, 'outside.test.mjs');
    fs.writeFileSync(outsideFile, passBody, 'utf8');
    fs.symlinkSync(outsideFile, path.join(loserDirB, 'test', 'sym.test.mjs'));

    const plan = buildTestUnionPlan({
      winnerWorktreePath: winnerDir,
      winnerId: 'a',
      loserTestEntries: [
        makeLoserEntry('b', loserDirB, 'test/foo.test.mjs'),
        makeLoserEntry('b', loserDirB, 'test/exact.test.mjs'),
        makeLoserEntry('b', loserDirB, 'test/brand-new/fresh.spec.cjs'),
        makeLoserEntry('b', loserDirB, 'test/sym.test.mjs'),
        makeLoserEntry('b', loserDirB, '../outside.test.mjs'),
      ],
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.entries.length, 3);
    assert.ok(plan.skipped.length >= 2);

    // 1. Failing loser test -> atomic rollback of ALL added files + newly created dirs
    fs.writeFileSync(path.join(loserDirC, 'test', 'ephemeral-dir', 'good.test.mjs'), passBody, 'utf8');
    fs.writeFileSync(path.join(loserDirC, 'test', 'ephemeral-dir', 'bad.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("boom", () => assert.equal(1, 99));\n', 'utf8');
    const badPlan = buildTestUnionPlan({
      winnerWorktreePath: winnerDir,
      winnerId: 'a',
      loserTestEntries: [
        makeLoserEntry('c', loserDirC, 'test/ephemeral-dir/good.test.mjs'),
        makeLoserEntry('c', loserDirC, 'test/ephemeral-dir/bad.test.mjs'),
      ],
    });
    const failedUnion = await applyTestUnionToWorktree({ winnerWorktreePath: winnerDir, winnerOwnTests: ['test/Foo.test.mjs'], plan: badPlan, testTimeoutMs: 10000 });
    assert.equal(failedUnion.ok, false);
    assert.equal(failedUnion.error, 'test_union_failed');
    assert.equal(failedUnion.rolledBack, true);
    assert.deepEqual(failedUnion.addedFiles, []);
    assert.equal(fs.existsSync(path.join(winnerDir, 'test', 'ephemeral-dir')), false);

    // 2. Timeout during union test -> atomic rollback of ALL added files + newly created dirs
    fs.mkdirSync(path.join(loserDirC, 'test', 'timeout-dir'), { recursive: true });
    fs.writeFileSync(path.join(loserDirC, 'test', 'timeout-dir', 'hang.test.mjs'), 'import test from "node:test";\ntest("hang", async () => { await new Promise((r) => setTimeout(r, 5000)); });\n', 'utf8');
    const hangPlan = buildTestUnionPlan({ winnerWorktreePath: winnerDir, winnerId: 'a', loserTestEntries: [makeLoserEntry('c', loserDirC, 'test/timeout-dir/hang.test.mjs')] });
    const timedOutUnion = await applyTestUnionToWorktree({ winnerWorktreePath: winnerDir, winnerOwnTests: ['test/Foo.test.mjs'], plan: hangPlan, testTimeoutMs: 220 });
    assert.equal(timedOutUnion.ok, false);
    assert.equal(timedOutUnion.error, 'test_union_failed');
    assert.equal(timedOutUnion.rolledBack, true);
    assert.deepEqual(timedOutUnion.addedFiles, []);
    assert.equal(fs.existsSync(path.join(winnerDir, 'test', 'timeout-dir')), false);

    // 3. Failing winnerOwnTests MUST also roll back added union files
    fs.writeFileSync(path.join(winnerDir, 'test', 'broken-winner.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("own fail", () => assert.equal(2, 3));\n', 'utf8');
    const ownFailUnion = await applyTestUnionToWorktree({ winnerWorktreePath: winnerDir, winnerOwnTests: ['test/broken-winner.test.mjs'], plan, testTimeoutMs: 10000 });
    assert.equal(ownFailUnion.ok, false);
    assert.equal(ownFailUnion.error, 'test_union_failed');
    assert.equal(ownFailUnion.rolledBack, true);
    assert.deepEqual(ownFailUnion.addedFiles, []);
    assert.equal(fs.existsSync(path.join(winnerDir, 'test', 'brand-new')), false);
    fs.rmSync(path.join(winnerDir, 'test', 'broken-winner.test.mjs'), { force: true });

    // 4. Passing union -> copies with normalized LF (\n), runs [...winnerOwnTests, ...addedFiles], preserves collision rewrites
    const okUnion = await applyTestUnionToWorktree({
      winnerWorktreePath: winnerDir,
      winnerOwnTests: ['test/Foo.test.mjs', 'test/exact.test.mjs', 'test/exact.race-b.test.mjs'],
      plan,
      testTimeoutMs: 15000,
    });
    assert.equal(okUnion.ok, true);
    assert.equal(okUnion.rolledBack, false);
    assert.ok(okUnion.verification);

    const expectedAdded = [
      'test/brand-new/fresh.spec.cjs',
      'test/exact.race-b-2.test.mjs',
      process.platform === 'darwin' || process.platform === 'win32' ? 'test/foo.race-b.test.mjs' : null,
    ].filter(Boolean);
    for (const rel of expectedAdded) {
      assert.ok(okUnion.addedFiles.includes(rel), `Missing expected added file ${rel}`);
      const raw = fs.readFileSync(path.join(winnerDir, ...rel.split('/')), 'utf8');
      assert.equal(raw.includes('\r'), false, `CRLF was not normalized to LF in ${rel}`);
      assert.ok(raw.includes('\n'));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.7 runRaceCrossTest enforces raceId, auth, containment, pendingLand, persists crossTestResult, and refuses to clobber concurrent pendingLand or landed state', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createModuleRepo(tmp, 'rpc-crosstest-repo');
    const opts = makeOpts(tmp, repoDir);

    assert.equal((await runRaceCrossTest({ raceId: '../escape' }, opts)).error, 'invalid_race_id');
    assert.equal((await runRaceCrossTest({ raceId: 'race_nonexistent_123' }, opts)).error, 'race_not_found');

    const prep = await prepareForkAndRace({ repoRoot: repoDir, prompt: 'Cross-test service guards', slug: 'svc-guards', includeDirty: false }, opts);
    assert.equal(prep.ok, true);
    const raceId = prep.race.raceId;
    const [cA] = prep.race.contenders;

    const unauthRes = await runRaceCrossTest({ raceId }, { ...opts, authorizedDirs: [path.join(tmp, 'other-dir')], allowUnregistered: false });
    assert.equal(unauthRes.ok, false);
    assert.equal(unauthRes.error, 'unregistered_project_dir');

    fs.mkdirSync(path.join(cA.worktreePath, 'test'), { recursive: true });
    fs.writeFileSync(path.join(cA.worktreePath, 'test', 'paced.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("paced", async () => { await new Promise((r) => setTimeout(r, 160)); assert.equal(1, 1); });\n', 'utf8');
    git(cA.worktreePath, ['add', '.']);
    git(cA.worktreePath, ['commit', '-m', 'test(a): paced test']);

    const racesFile = path.join(opts.stateDir, 'races.json');
    const origDocText = fs.readFileSync(racesFile, 'utf8');

    // Tampered outside worktree path -> unsafe_race_worktree_path
    const tamperedDoc = JSON.parse(origDocText);
    const outsideWt = path.join(tmp, 'rogue-outside-wt');
    fs.mkdirSync(outsideWt, { recursive: true });
    tamperedDoc.races[0].contenders[0].worktreePath = outsideWt;
    fs.writeFileSync(racesFile, JSON.stringify(tamperedDoc, null, 2), 'utf8');
    assert.equal((await runRaceCrossTest({ raceId }, opts)).error, 'unsafe_race_worktree_path');

    // Active pendingLand -> race_land_in_progress
    const pendingDoc = JSON.parse(origDocText);
    pendingDoc.races[0].pendingLand = { token: 'tok-active', winnerId: 'a', branch: cA.branch, worktreePath: cA.worktreePath, mode: 'merge', preLandMainSha: prep.race.sourceHeadSha, startedAt: Date.now() };
    fs.writeFileSync(racesFile, JSON.stringify(pendingDoc, null, 2), 'utf8');
    assert.equal((await runRaceCrossTest({ raceId }, opts)).error, 'race_land_in_progress');

    // Normal active race -> persists crossTestResult
    fs.writeFileSync(racesFile, origDocText, 'utf8');
    const okCross = await handleRaceRpc('runRaceCrossTest', { raceId, testTimeoutMs: 15000 }, opts);
    assert.equal(okCross.ok, true);
    assert.ok(JSON.parse(fs.readFileSync(racesFile, 'utf8')).races[0].crossTestResult);

    // Concurrent CAS protection 1: race transitions to landed mid-flight
    fs.writeFileSync(racesFile, origDocText, 'utf8');
    const inFlightLanded = runRaceCrossTest({ raceId, testTimeoutMs: 15000 }, opts);
    await new Promise((r) => setTimeout(r, 45));
    const landedMidDoc = JSON.parse(origDocText);
    landedMidDoc.races[0].status = 'landed';
    landedMidDoc.races[0].winnerId = 'a';
    landedMidDoc.races[0].crossTestResult = null;
    fs.writeFileSync(racesFile, JSON.stringify(landedMidDoc, null, 2), 'utf8');
    const resMidLanded = await inFlightLanded;
    const savedLanded = JSON.parse(fs.readFileSync(racesFile, 'utf8')).races[0];
    assert.equal(savedLanded.status, 'landed');
    assert.equal(savedLanded.crossTestResult, null);
    assert.ok(resMidLanded.ok === false || resMidLanded.persisted === false);

    // Concurrent CAS protection 2: race acquires pendingLand mid-flight
    fs.writeFileSync(racesFile, origDocText, 'utf8');
    const inFlightPending = runRaceCrossTest({ raceId, testTimeoutMs: 15000 }, opts);
    await new Promise((r) => setTimeout(r, 45));
    const pendingMidDoc = JSON.parse(origDocText);
    pendingMidDoc.races[0].pendingLand = { token: 'tok-mid', winnerId: 'a', branch: cA.branch, worktreePath: cA.worktreePath, mode: 'merge', preLandMainSha: prep.race.sourceHeadSha, startedAt: Date.now() };
    pendingMidDoc.races[0].crossTestResult = null;
    fs.writeFileSync(racesFile, JSON.stringify(pendingMidDoc, null, 2), 'utf8');
    const resMidPending = await inFlightPending;
    const savedPending = JSON.parse(fs.readFileSync(racesFile, 'utf8')).races[0];
    assert.equal(savedPending.pendingLand?.token, 'tok-mid');
    assert.equal(savedPending.crossTestResult, null);
    assert.ok(resMidPending.ok === false || resMidPending.persisted === false);

    fs.writeFileSync(racesFile, origDocText, 'utf8');
    await pruneRace({ raceId, force: true }, opts);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.8 prepareForkAndRace briefPrompt instructs disabling Orchestrator auto-routing and writing public-contract tests', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createModuleRepo(tmp, 'brief-prompt-repo');
    const opts = makeOpts(tmp, repoDir);
    const prep = await prepareForkAndRace({ repoRoot: repoDir, prompt: 'Implement parser module', slug: 'brief-check', includeDirty: false }, opts);
    assert.equal(prep.ok, true);
    for (const c of prep.race.contenders) {
      assert.match(c.briefPrompt, /orchestrator/i);
      assert.match(c.briefPrompt, /contract|test/i);
    }
    await pruneRace({ raceId: prep.race.raceId, force: true }, opts);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.9 landRaceWinner({ mergeLoserTests: true }) aborts when loser test catches winner bug, rolls back union commit on main_worktree_dirty, and lands union tests onto main without lock deadlock', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createModuleRepo(tmp, 'land-union-repo');
    const opts = makeOpts(tmp, repoDir);
    const initialMainHead = git(repoDir, ['rev-parse', 'HEAD']);

    const prep = await prepareForkAndRace({ repoRoot: repoDir, prompt: 'Safe divide with zero-divisor check', slug: 'union-land', includeDirty: false }, opts);
    assert.equal(prep.ok, true);
    const raceId = prep.race.raceId;
    const [cA, cB] = prep.race.contenders;

    // Stage 1: Winner A has a zero-divisor bug; Loser B has zero-edge test + colliding calc.test.mjs
    fs.writeFileSync(path.join(cA.worktreePath, 'src', 'calc.mjs'), 'export function divide(a, b) {\n  return a / b;\n}\n', 'utf8');
    fs.mkdirSync(path.join(cA.worktreePath, 'test'), { recursive: true });
    fs.writeFileSync(path.join(cA.worktreePath, 'test', 'calc.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { divide } from "../src/calc.mjs";\ntest("basic", () => assert.equal(divide(10, 2), 5));\n', 'utf8');
    git(cA.worktreePath, ['add', '.']);
    git(cA.worktreePath, ['commit', '-m', 'feat(a): buggy divide']);
    const buggyHeadA = git(cA.worktreePath, ['rev-parse', 'HEAD']);

    fs.writeFileSync(path.join(cB.worktreePath, 'src', 'calc.mjs'), 'export function divide(a, b) {\n  if (b === 0) throw new RangeError("zero");\n  return a / b;\n}\n', 'utf8');
    fs.mkdirSync(path.join(cB.worktreePath, 'test'), { recursive: true });
    fs.writeFileSync(path.join(cB.worktreePath, 'test', 'zero-edge.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { divide } from "../src/calc.mjs";\ntest("zero throws", () => assert.throws(() => divide(4, 0), RangeError));\n', 'utf8');
    fs.writeFileSync(path.join(cB.worktreePath, 'test', 'calc.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { divide } from "../src/calc.mjs";\ntest("neg", () => assert.equal(divide(-8, 2), -4));\n', 'utf8');
    git(cB.worktreePath, ['add', '.']);
    git(cB.worktreePath, ['commit', '-m', 'feat(b): zero guard + edge tests']);

    const bugCaughtRes = await landRaceWinner({ raceId, winnerId: 'a', mode: 'merge', pruneLosers: true, mergeLoserTests: true, expectedHeadSha: buggyHeadA }, opts);
    assert.equal(bugCaughtRes.ok, false);
    assert.equal(bugCaughtRes.error, 'test_union_failed');
    assert.equal(bugCaughtRes.rolledBack, true);
    assert.equal(git(cA.worktreePath, ['rev-parse', 'HEAD']), buggyHeadA);
    assert.equal(git(cA.worktreePath, ['status', '--porcelain']), '');
    assert.equal(fs.existsSync(path.join(cA.worktreePath, 'test', 'zero-edge.test.mjs')), false);
    assert.equal(git(repoDir, ['rev-parse', 'HEAD']), initialMainHead);
    assert.equal(fs.existsSync(cB.worktreePath), true);

    // Stage 2: Winner A fixes bug -> REAL landWorktreeFromReceipt fails on main_worktree_dirty -> rolls back union commit on winner branch!
    fs.writeFileSync(path.join(cA.worktreePath, 'src', 'calc.mjs'), 'export function divide(a, b) {\n  if (b === 0) throw new RangeError("zero");\n  return a / b;\n}\n', 'utf8');
    git(cA.worktreePath, ['add', 'src/calc.mjs']);
    git(cA.worktreePath, ['commit', '-m', 'fix(a): guard zero divisor']);
    const fixedHeadA = git(cA.worktreePath, ['rev-parse', 'HEAD']);

    const dirtyMainFile = path.join(repoDir, 'dirty-main.txt');
    fs.writeFileSync(dirtyMainFile, 'uncommitted edit on main\n', 'utf8');
    const dirtyMainRes = await landRaceWinner({ raceId, winnerId: 'a', mode: 'merge', pruneLosers: true, mergeLoserTests: true, expectedHeadSha: fixedHeadA }, opts);
    assert.equal(dirtyMainRes.ok, false);
    assert.equal(dirtyMainRes.error, 'main_worktree_dirty');
    assert.equal(git(cA.worktreePath, ['rev-parse', 'HEAD']), fixedHeadA);
    assert.equal(git(cA.worktreePath, ['status', '--porcelain']), '');
    assert.equal(fs.existsSync(path.join(cA.worktreePath, 'test', 'zero-edge.test.mjs')), false);
    assert.equal(fs.existsSync(path.join(cA.worktreePath, 'test', 'calc.race-b.test.mjs')), false);
    assert.equal(fs.existsSync(cB.worktreePath), true);
    fs.rmSync(dirtyMainFile, { force: true });

    // Confirm union commit WAS created before landWorktreeFn and rolled back when landWorktreeFn fails
    let observedHeadAtLand = '';
    const spyRollbackRes = await landRaceWinner(
      { raceId, winnerId: 'a', mode: 'merge', pruneLosers: true, mergeLoserTests: true, expectedHeadSha: fixedHeadA },
      { ...opts, landWorktreeFn: async () => { observedHeadAtLand = git(cA.worktreePath, ['rev-parse', 'HEAD']); return { ok: false, error: 'main_worktree_dirty' }; } }
    );
    assert.equal(spyRollbackRes.ok, false);
    assert.equal(spyRollbackRes.error, 'main_worktree_dirty');
    assert.notEqual(observedHeadAtLand, fixedHeadA);
    assert.equal(git(cA.worktreePath, ['rev-parse', 'HEAD']), fixedHeadA);
    assert.equal(fs.existsSync(path.join(cA.worktreePath, 'test', 'zero-edge.test.mjs')), false);

    // Stage 3: Stale expectedHeadSha rejected, then clean main + REAL landWorktreeFromReceipt succeeds with 0 lock deadlock!
    const badCasRes = await landRaceWinner({ raceId, winnerId: 'a', mode: 'merge', pruneLosers: true, mergeLoserTests: true, expectedHeadSha: '0'.repeat(40) }, opts);
    assert.equal(badCasRes.ok, false);
    assert.equal(badCasRes.error, 'head_sha_mismatch');

    const landedOk = await landRaceWinner({ raceId, winnerId: 'a', mode: 'merge', pruneLosers: true, mergeLoserTests: true, expectedHeadSha: fixedHeadA }, opts);
    assert.equal(landedOk.ok, true, `Expected clean union land, got: ${JSON.stringify(landedOk)}`);
    assert.notEqual(landedOk.error, 'repo_landing_busy');
    assert.equal(fs.existsSync(path.join(repoDir, 'test', 'calc.test.mjs')), true);
    assert.equal(fs.existsSync(path.join(repoDir, 'test', 'zero-edge.test.mjs')), true);
    assert.equal(fs.existsSync(path.join(repoDir, 'test', 'calc.race-b.test.mjs')), true);
    assert.equal(fs.existsSync(cB.worktreePath), false);

    execFileSync(process.execPath, ['--test', 'test/calc.test.mjs', 'test/zero-edge.test.mjs', 'test/calc.race-b.test.mjs'], { cwd: repoDir, stdio: 'pipe' });
    const finalStatus = await getRaceStatus({ raceId, repoRoot: repoDir, force: true }, opts);
    assert.equal(finalStatus.race.status, 'landed');
    assert.equal(finalStatus.race.winnerId, 'a');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L2.10 Desktop-only RPC isolation: overview-skills routes every RACE_ACTIONS entry while remote/** and core/daemon/remote* expose none', async () => {
  for (const required of ['prepareForkAndRace', 'bindRaceContenderCid', 'listRaces', 'getRaceStatus', 'landRaceWinner', 'pruneRace', 'getQuotaAwareRaceDefaults', 'runRaceCrossTest']) {
    assert.equal(RACE_ACTIONS.has(required), true, `RACE_ACTIONS missing ${required}`);
  }

  const overviewSrc = fs.readFileSync(path.join(REPO_ROOT, 'core', 'daemon', 'overview-skills.mjs'), 'utf8');
  for (const act of RACE_ACTIONS) {
    assert.ok(overviewSrc.includes(`'${act}'`) || overviewSrc.includes('RACE_ACTIONS.has('), `overview-skills.mjs must register ${act}`);
    const rpcResp = await handleProjectRpcRequest(JSON.stringify({ reqId: `chk-${act}`, action: act, payload: {} }));
    assert.ok(rpcResp && rpcResp.reqId === `chk-${act}`);
    assert.notEqual(rpcResp.result?.error, `unknown_action:${act}`);
    assert.notEqual(rpcResp.result?.error, `unknown_race_action:${act}`);
  }

  const remoteFilesToScan = [path.join(REPO_ROOT, 'core', 'daemon', 'remote-bridge.mjs')];
  const collectCodeFiles = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'build', '.gradle', '.git'].includes(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) collectCodeFiles(abs);
      else if (/\.(mjs|cjs|js|ts|kt|json)$/i.test(ent.name)) remoteFilesToScan.push(abs);
    }
  };
  collectCodeFiles(path.join(REPO_ROOT, 'core', 'daemon', 'remote'));
  collectCodeFiles(path.join(REPO_ROOT, 'remote'));

  assert.ok(remoteFilesToScan.length >= 4);
  for (const rf of remoteFilesToScan) {
    const content = fs.readFileSync(rf, 'utf8');
    for (const act of RACE_ACTIONS) {
      assert.equal(content.includes(act), false, `Desktop-only race action ${act} MUST NOT appear in ${path.relative(REPO_ROOT, rf)}`);
    }
  }
});
