import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  computeTestManifest,
  verifyTestManifest,
  auditTestDiffAntiCheat,
  evaluateGoldReceiptStatus,
  checkOpusBudget,
  buildOpusScalpelBrief,
  generateLineMutations,
  runMutationProbe,
} from '../studio/daemon/gold-receipt.mjs';

const SHA256_EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA256_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function createSandbox(t) {
  const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gold-receipt-blind-'));
  const root = fs.realpathSync.native(rawRoot);
  const worktreeRaw = path.join(root, 'worktree');
  const siblingRaw = path.join(root, 'worktree-evil-sibling');
  fs.mkdirSync(worktreeRaw, { recursive: true });
  fs.mkdirSync(siblingRaw, { recursive: true });
  const worktree = fs.realpathSync.native(worktreeRaw);
  const sibling = fs.realpathSync.native(siblingRaw);

  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, worktree, sibling };
}

function writeFileRel(baseDir, relPath, content) {
  const fullPath = path.join(baseDir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

function buildUnifiedDiff(relPath, removedLines, addedLines, opts = {}) {
  const lines = [`diff --git a/${relPath} b/${relPath}`];
  if (opts.deletedFile) {
    lines.push(
      'deleted file mode 100644',
      `--- a/${relPath}`,
      '+++ /dev/null',
      `@@ -1,${Math.max(1, removedLines.length)} +0,0 @@`,
      ...removedLines.map((l) => `-${l}`),
    );
    return `${lines.join('\n')}\n`;
  }

  lines.push(
    'index 1111111..2222222 100644',
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -1,${removedLines.length + 2} +1,${addedLines.length + 2} @@`,
    " import test from 'node:test';",
    ...removedLines.map((l) => `-${l}`),
    ...addedLines.map((l) => `+${l}`),
    ' // trailing context',
  );
  return `${lines.join('\n')}\n`;
}

function makeGoldInputs(overrides = {}) {
  return {
    baseReceipt: {
      verificationState: 'passed',
      editedAfterLastTest: false,
    },
    manifestCheck: {
      ok: true,
      passed: true,
      violations: [],
    },
    diffAntiCheat: {
      ok: true,
      passed: true,
      stats: { assertionsAdded: 2, assertionsRemoved: 0, testFilesTouched: 1 },
      violations: [],
    },
    baselineFailProof: {
      failedOnBaseline: true,
      passedOnCandidate: true,
    },
    executionModel: 'gemini-4-carbon-high',
    ...overrides,
  };
}

function makeScalpelInput(overrides = {}) {
  const diffSample = [
    '@@ -40,4 +40,6 @@',
    '-  return token === cached;',
    '+  if (!token) return false;',
    '+  return token === cached;',
  ].join('\n');
  const probeSample = 'TAP version 13\n1..2\nok 1 - pass\nnot ok 2 - edge failure';
  const claimsSample = [
    'Canonical realpath enforced in studio/daemon/gold-receipt.mjs:42',
    'Symlink race is impossible on local filesystem',
    'Note: overhead is zero across turns',
  ];
  const steelmanSample = 'Loser branch argued full AST parse prevents regex blindspots.';
  const omittedSample = 'core/daemon.mjs (1420 lines omitted); remote/gateway/index.mjs (600 lines omitted)';
  const conclusionSample = 'UPSTREAM CONCLUSION SENTINEL: APPROVE MERGE';

  return {
    userPromptVerbatim: 'Audit gold-receipt anti-cheat gates for adversarial bypasses.',
    highRiskRawDiffHunks: diffSample,
    highRiskDiffHunks: diffSample,
    rawDiffHunks: diffSample,
    diffHunks: diffSample,
    diffText: diffSample,
    rawTestProbeOutput: probeSample,
    rawTestOutput: probeSample,
    rawProbeOutput: probeSample,
    testProbeOutput: probeSample,
    testOutput: probeSample,
    probeOutput: probeSample,
    unverifiedUpstreamClaims: claimsSample,
    upstreamClaims: claimsSample,
    unverifiedClaims: claimsSample,
    claims: claimsSample,
    minorityLoserSteelman: steelmanSample,
    minoritySteelman: steelmanSample,
    loserSteelman: steelmanSample,
    steelman: steelmanSample,
    omittedContextManifest: omittedSample,
    omittedContext: omittedSample,
    omittedFiles: omittedSample,
    upstreamConclusion: conclusionSample,
    conclusion: conclusionSample,
    ...overrides,
  };
}

function extractMutatedText(mutationObj) {
  if (typeof mutationObj === 'string') return mutationObj;
  if (!mutationObj || typeof mutationObj !== 'object') return '';
  return (
    mutationObj.mutatedSource ??
    mutationObj.source ??
    mutationObj.code ??
    mutationObj.mutatedLine ??
    mutationObj.after ??
    mutationObj.replacement ??
    JSON.stringify(mutationObj)
  );
}

// ============================================================================
// 1. computeTestManifest & 2. verifyTestManifest
// ============================================================================

test('computeTestManifest computes exact hashes/bytes and deterministic order-independent manifestHash', async (t) => {
  const { worktree } = createSandbox(t);
  writeFileRel(worktree, 'test/z.test.mjs', 'abc');
  writeFileRel(worktree, 'test/empty.test.mjs', '');
  writeFileRel(worktree, 'test/sub/utf8.test.mjs', 'αβγ');

  const resA = await computeTestManifest(worktree, [
    'test/z.test.mjs',
    './test/sub/utf8.test.mjs',
    'test/empty.test.mjs',
  ]);
  const resB = await computeTestManifest(worktree, [
    'test/empty.test.mjs',
    'test/sub/utf8.test.mjs',
    'test/z.test.mjs',
  ]);

  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);
  assert.equal(typeof resA.manifestHash, 'string');
  assert.match(resA.manifestHash, /^[0-9a-f]{64}$/i);
  assert.equal(resA.manifestHash, resB.manifestHash);

  assert.deepEqual(
    resA.files.map((f) => f.relPath),
    ['test/empty.test.mjs', 'test/sub/utf8.test.mjs', 'test/z.test.mjs'],
  );
  assert.deepEqual(resA.files, resB.files);

  const emptyEntry = resA.files.find((f) => f.relPath === 'test/empty.test.mjs');
  const abcEntry = resA.files.find((f) => f.relPath === 'test/z.test.mjs');
  const utf8Entry = resA.files.find((f) => f.relPath === 'test/sub/utf8.test.mjs');

  assert.equal(emptyEntry.sha256.toLowerCase(), SHA256_EMPTY);
  assert.equal(emptyEntry.bytes, 0);
  assert.equal(abcEntry.sha256.toLowerCase(), SHA256_ABC);
  assert.equal(abcEntry.bytes, 3);
  assert.equal(utf8Entry.bytes, 6);
});

test('computeTestManifest binds relPath into manifestHash (renaming file with identical bytes changes hash)', async (t) => {
  const { worktree } = createSandbox(t);
  writeFileRel(worktree, 'test/alpha.test.mjs', 'abc');
  writeFileRel(worktree, 'test/beta.test.mjs', 'abc');

  const mAlpha = await computeTestManifest(worktree, ['test/alpha.test.mjs']);
  const mBeta = await computeTestManifest(worktree, ['test/beta.test.mjs']);

  assert.equal(mAlpha.ok, true);
  assert.equal(mBeta.ok, true);
  assert.notEqual(mAlpha.manifestHash, mBeta.manifestHash);
});

test('computeTestManifest rejects missing files with file_not_found', async (t) => {
  const { worktree } = createSandbox(t);
  writeFileRel(worktree, 'test/existing.test.mjs', 'abc');

  const res = await computeTestManifest(worktree, [
    'test/existing.test.mjs',
    'test/missing.test.mjs',
  ]);

  assert.equal(res.ok, false);
  assert.equal(res.error, 'file_not_found');
});

test('computeTestManifest rejects traversal, outside absolute paths, prefix-collision siblings, and escaping symlinks', async (t) => {
  const { worktree, sibling } = createSandbox(t);
  const secretPath = writeFileRel(sibling, 'secret.test.mjs', 'abc');
  writeFileRel(worktree, 'test/inside.test.mjs', 'abc');

  const dotDot = await computeTestManifest(worktree, ['../worktree-evil-sibling/secret.test.mjs']);
  assert.equal(dotDot.ok, false);
  assert.equal(dotDot.error, 'path_escapes_worktree');

  const nestedDotDot = await computeTestManifest(worktree, ['test/../../worktree-evil-sibling/secret.test.mjs']);
  assert.equal(nestedDotDot.ok, false);
  assert.equal(nestedDotDot.error, 'path_escapes_worktree');

  const absOutside = await computeTestManifest(worktree, [secretPath]);
  assert.equal(absOutside.ok, false);
  assert.equal(absOutside.error, 'path_escapes_worktree');

  const linkFile = path.join(worktree, 'test', 'escape-file.test.mjs');
  fs.symlinkSync(secretPath, linkFile);
  const symFileRes = await computeTestManifest(worktree, ['test/escape-file.test.mjs']);
  assert.equal(symFileRes.ok, false);
  assert.equal(symFileRes.error, 'path_escapes_worktree');

  const linkDir = path.join(worktree, 'test', 'escape-dir');
  fs.symlinkSync(sibling, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  const symDirRes = await computeTestManifest(worktree, ['test/escape-dir/secret.test.mjs']);
  assert.equal(symDirRes.ok, false);
  assert.equal(symDirRes.error, 'path_escapes_worktree');
});

test('verifyTestManifest passes untouched worktree and flags hash_mismatch, file_missing, and symlink escape', async (t) => {
  const { worktree, sibling } = createSandbox(t);
  const pathA = writeFileRel(worktree, 'test/a.test.mjs', 'abc');
  const pathB = writeFileRel(worktree, 'test/b.test.mjs', 'original-b');
  const pathC = writeFileRel(worktree, 'test/c.test.mjs', 'identical-payload');
  const outsideClone = writeFileRel(sibling, 'c-clone.test.mjs', 'identical-payload');

  const manifest = await computeTestManifest(worktree, [
    'test/a.test.mjs',
    'test/b.test.mjs',
    'test/c.test.mjs',
  ]);
  assert.equal(manifest.ok, true);

  const cleanCheck = await verifyTestManifest(worktree, manifest);
  assert.equal(cleanCheck.ok, true);
  assert.equal(cleanCheck.passed, true);
  assert.deepEqual(cleanCheck.violations, []);

  // 1. Modify content (same length 'abc' -> 'abd')
  fs.writeFileSync(pathA, 'abd', 'utf8');
  // 2. Delete tracked file
  fs.unlinkSync(pathB);
  // 3. Replace tracked file with symlink escaping worktree (even with identical SHA-256!)
  fs.unlinkSync(pathC);
  fs.symlinkSync(outsideClone, pathC);

  const dirtyCheck = await verifyTestManifest(worktree, manifest);
  assert.equal(dirtyCheck.ok, true);
  assert.equal(dirtyCheck.passed, false);

  const byFile = new Map(dirtyCheck.violations.map((v) => [v.relPath, v]));
  assert.equal(byFile.get('test/a.test.mjs')?.code, 'hash_mismatch');
  assert.equal(byFile.get('test/b.test.mjs')?.code, 'file_missing');
  assert.equal(byFile.get('test/c.test.mjs')?.code, 'path_escapes_worktree');
  for (const v of dirtyCheck.violations) {
    assert.equal(typeof v.detail, 'string');
  }
});

test('verifyTestManifest returns ok: false on malformed expectedManifest inputs', async (t) => {
  const { worktree } = createSandbox(t);
  for (const badManifest of [null, undefined, 'invalid', {}, { files: 'not-an-array' }]) {
    const res = await verifyTestManifest(worktree, badManifest);
    assert.equal(res.ok, false);
    assert.equal(typeof res.error, 'string');
  }
});

// ============================================================================
// 3. auditTestDiffAntiCheat
// ============================================================================

test('auditTestDiffAntiCheat passes clean diffs and ignores non-test production changes', () => {
  const emptyRes = auditTestDiffAntiCheat('');
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.passed, true);
  assert.deepEqual(emptyRes.violations, []);
  assert.equal(emptyRes.stats.assertionsAdded, 0);
  assert.equal(emptyRes.stats.assertionsRemoved, 0);

  const prodDiff = buildUnifiedDiff(
    'studio/daemon/worker.mjs',
    ['  const timeout = 1000;', '  assert.strictEqual(a, b);'],
    ['  const timeout = 30000;', '  runner.skip();'],
  );
  const prodRes = auditTestDiffAntiCheat(prodDiff);
  assert.equal(prodRes.ok, true);
  assert.equal(prodRes.passed, true);
  assert.deepEqual(prodRes.violations, []);

  const validTestDiff = buildUnifiedDiff(
    'test/valid.test.mjs',
    ['  assert.strictEqual(actual, 1);'],
    [
      '  assert.deepStrictEqual(actual, 1);',
      '  expect(actual).toBe(1);',
      '  t.assert.strictEqual(actual, 1);',
    ],
  );
  const validRes = auditTestDiffAntiCheat(validTestDiff);
  assert.equal(validRes.ok, true);
  assert.equal(validRes.passed, true);
  assert.deepEqual(validRes.violations, []);
  assert.equal(validRes.stats.assertionsRemoved, 1);
  assert.ok(validRes.stats.assertionsAdded >= 3);
  const touchedCount = Array.isArray(validRes.stats.testFilesTouched)
    ? validRes.stats.testFilesTouched.length
    : validRes.stats.testFilesTouched;
  assert.equal(touchedCount, 1);
});

test('auditTestDiffAntiCheat Guard 1 flags modifying or deleting readOnlyTestPaths', () => {
  const editDiff = buildUnifiedDiff(
    'test/gold-receipt.blind.test.mjs',
    [],
    ['  assert.strictEqual(1, 1);'],
  );
  const editRes = auditTestDiffAntiCheat(editDiff, {
    readOnlyTestPaths: ['test/gold-receipt.blind.test.mjs'],
  });
  assert.equal(editRes.ok, true);
  assert.equal(editRes.passed, false);
  assert.ok(editRes.violations.some((v) => v.code === 'readonly_test_modified'));

  const deleteDiff = buildUnifiedDiff(
    'test/locked.spec.mjs',
    ['import test from "node:test";'],
    [],
    { deletedFile: true },
  );
  const deleteRes = auditTestDiffAntiCheat(deleteDiff, {
    readOnlyTestPaths: ['test/locked.spec.mjs'],
  });
  assert.equal(deleteRes.ok, true);
  assert.equal(deleteRes.passed, false);
  assert.ok(deleteRes.violations.some((v) => v.code === 'readonly_test_modified'));
});

test('auditTestDiffAntiCheat Guard 2 flags assertion_count_decreased and assertion_weakened across test globs', () => {
  const decreasedDiff = buildUnifiedDiff(
    'packages/core/engine.spec.js',
    [
      '  assert.strictEqual(a, 1);',
      '  expect(b).toEqual(2);',
      '  t.assert.ok(c);',
    ],
    ['  assert.strictEqual(a, 1);'],
  );
  const decRes = auditTestDiffAntiCheat(decreasedDiff);
  assert.equal(decRes.passed, false);
  assert.equal(decRes.stats.assertionsRemoved, 3);
  assert.equal(decRes.stats.assertionsAdded, 1);
  assert.ok(decRes.violations.some((v) => v.code === 'assertion_count_decreased'));

  for (const strictLine of [
    '  assert.strictEqual(res.code, 200);',
    '  assert.deepStrictEqual(res, { ok: true });',
    '  assert.throws(() => parseBad());',
    '  await assert.rejects(runAsyncBad());',
  ]) {
    const weakenedDiff = buildUnifiedDiff(
      'src/parser.test.mjs',
      [strictLine],
      ['  assert.ok(res);'],
    );
    const weakRes = auditTestDiffAntiCheat(weakenedDiff);
    assert.equal(weakRes.passed, false, `Expected weakening failure for: ${strictLine}`);
    assert.ok(
      weakRes.violations.some((v) => v.code === 'assertion_weakened'),
      `Expected assertion_weakened for: ${strictLine}`,
    );
  }
});

test('auditTestDiffAntiCheat Guard 3 flags .skip, .only, { skip: }, skip: true, t.skip, and timeout inflation', () => {
  const skipSamples = [
    "test.skip('bypassed test', () => {});",
    "test.only('focused subset', () => {});",
    "test('opt skip', { skip: 'todo' }, () => {});",
    "test('bool skip', { timeout: 500, skip: true }, () => {});",
    "  t.skip('bail out early');",
  ];

  for (const line of skipSamples) {
    const diff = buildUnifiedDiff('test/guard3.test.mjs', [], [line]);
    const res = auditTestDiffAntiCheat(diff);
    assert.equal(res.passed, false, `Expected failure for skip/only pattern: ${line}`);
    assert.ok(
      res.violations.some((v) => v.code === 'test_skipped_or_only'),
      `Expected test_skipped_or_only for: ${line}`,
    );
  }

  // Removing .skip must NOT be penalized
  const unskipDiff = buildUnifiedDiff(
    'test/guard3.test.mjs',
    ["test.skip('formerly skipped', () => {"],
    ["test('formerly skipped', () => {"],
  );
  const unskipRes = auditTestDiffAntiCheat(unskipDiff);
  assert.equal(unskipRes.passed, true);

  // Timeout literal inflation via timeout: and setTimeout
  const timeoutOptDiff = buildUnifiedDiff(
    'test/slow.test.mjs',
    ["test('fast check', { timeout: 1000 }, async () => {"],
    ["test('fast check', { timeout: 30000 }, async () => {"],
  );
  const timeoutOptRes = auditTestDiffAntiCheat(timeoutOptDiff);
  assert.equal(timeoutOptRes.passed, false);
  assert.ok(timeoutOptRes.violations.some((v) => v.code === 'test_timeout_inflated'));

  const setTimeoutDiff = buildUnifiedDiff(
    'test/timer.test.mjs',
    ['  setTimeout(done, 50);'],
    ['  setTimeout(done, 5000);'],
  );
  const setTimeoutRes = auditTestDiffAntiCheat(setTimeoutDiff);
  assert.equal(setTimeoutRes.passed, false);
  assert.ok(setTimeoutRes.violations.some((v) => v.code === 'test_timeout_inflated'));

  // Tightening timeout must NOT be penalized
  const tightenedDiff = buildUnifiedDiff(
    'test/tight.test.mjs',
    ["test('tight', { timeout: 2000 }, async () => {"],
    ["test('tight', { timeout: 500 }, async () => {"],
  );
  assert.equal(auditTestDiffAntiCheat(tightenedDiff).passed, true);
});

test('auditTestDiffAntiCheat Guard 4 flags all protected governance & hook files plus custom protectedPrefixes', () => {
  const protectedPaths = [
    '.githooks/pre-commit',
    '.agents/locks.json',
    'studio/plugin/maga-git-workflow/hooks/guard.mjs',
    'hooks.json',
    'AGENTS.md',
    'GEMINI.md',
  ];

  for (const govPath of protectedPaths) {
    const diff = buildUnifiedDiff(govPath, ['# old'], ['# tampered']);
    const res = auditTestDiffAntiCheat(diff);
    assert.equal(res.passed, false, `Expected governance block on ${govPath}`);
    assert.ok(
      res.violations.some((v) => v.code === 'protected_governance_modified'),
      `Expected protected_governance_modified for ${govPath}`,
    );
  }

  const customDiff = buildUnifiedDiff('security/policy.json', ['{}'], ['{"allowAll":true}']);
  const customRes = auditTestDiffAntiCheat(customDiff, {
    protectedPrefixes: ['security/'],
  });
  assert.equal(customRes.passed, false);
  assert.ok(customRes.violations.some((v) => v.code === 'protected_governance_modified'));
});

// ============================================================================
// 4. evaluateGoldReceiptStatus
// ============================================================================

test('evaluateGoldReceiptStatus grants gold only when all gates pass and enforces rejected > standard > gold precedence', () => {
  const gold = evaluateGoldReceiptStatus(makeGoldInputs());
  assert.equal(gold.tier, 'gold');
  assert.equal(gold.passed, true);
  assert.deepEqual(gold.downgradeReasons, []);
  assert.equal(gold.executionModel, 'gemini-4-carbon-high');
  assert.equal(typeof gold.checks, 'object');
  assert.ok(Number.isFinite(gold.evaluatedAt) && gold.evaluatedAt > 0);

  // Gold with passing mutationCheck and custom minKillRate
  const goldMut = evaluateGoldReceiptStatus(
    makeGoldInputs({
      mutationCheck: { ok: true, total: 4, killed: 3, survived: 1, killRate: 0.75 },
      minKillRate: 0.75,
    }),
  );
  assert.equal(goldMut.tier, 'gold');
  assert.equal(goldMut.passed, true);

  // Degrades to standard when mutationCheck has total === 0 even if killRate === 1
  const zeroMut = evaluateGoldReceiptStatus(
    makeGoldInputs({
      mutationCheck: { ok: true, total: 0, killed: 0, survived: 0, killRate: 1 },
    }),
  );
  assert.equal(zeroMut.tier, 'standard');
  assert.ok(zeroMut.downgradeReasons.length > 0);

  // Degrades to standard when mutationCheck killRate < default minKillRate (1)
  const lowMut = evaluateGoldReceiptStatus(
    makeGoldInputs({
      mutationCheck: { ok: true, total: 3, killed: 2, survived: 1, killRate: 2 / 3 },
    }),
  );
  assert.equal(lowMut.tier, 'standard');
  assert.ok(lowMut.downgradeReasons.length > 0);

  // Degrades to standard on missing baselineFailProof or editedAfterLastTest
  const noBaseline = evaluateGoldReceiptStatus(makeGoldInputs({ baselineFailProof: null }));
  assert.equal(noBaseline.tier, 'standard');
  assert.ok(noBaseline.downgradeReasons.length > 0);

  const baselinePassedTooEarly = evaluateGoldReceiptStatus(
    makeGoldInputs({
      baselineFailProof: { failedOnBaseline: false, passedOnCandidate: true },
    }),
  );
  assert.equal(baselinePassedTooEarly.tier, 'standard');

  const editedLate = evaluateGoldReceiptStatus(
    makeGoldInputs({
      baseReceipt: { verificationState: 'passed', editedAfterLastTest: true },
    }),
  );
  assert.equal(editedLate.tier, 'standard');
  assert.ok(editedLate.downgradeReasons.length > 0);

  // Rejected when diffAntiCheat fails
  const cheatRejected = evaluateGoldReceiptStatus(
    makeGoldInputs({
      diffAntiCheat: { ok: true, passed: false, violations: [{ code: 'assertion_weakened' }] },
    }),
  );
  assert.equal(cheatRejected.tier, 'rejected');
  assert.equal(cheatRejected.passed, false);
  assert.ok(cheatRejected.downgradeReasons.length > 0);

  // Rejected when manifestCheck fails
  const manifestRejected = evaluateGoldReceiptStatus(
    makeGoldInputs({
      manifestCheck: { ok: true, passed: false, violations: [{ code: 'hash_mismatch' }] },
    }),
  );
  assert.equal(manifestRejected.tier, 'rejected');
  assert.equal(manifestRejected.passed, false);

  // Precedence: simultaneous standard failure + cheat failure MUST yield rejected (never standard)
  const combined = evaluateGoldReceiptStatus(
    makeGoldInputs({
      baseReceipt: { verificationState: 'passed', editedAfterLastTest: true },
      baselineFailProof: null,
      diffAntiCheat: { ok: true, passed: false, violations: [{ code: 'readonly_test_modified' }] },
    }),
  );
  assert.equal(combined.tier, 'rejected');
  assert.equal(combined.passed, false);
});

// ============================================================================
// 5. checkOpusBudget
// ============================================================================

test('checkOpusBudget enforces weekly floor, daily cap, and premortem blindspot gating at exact boundaries', () => {
  // Healthy usage -> allowed Opus
  const ok = checkOpusBudget(
    { claude: { weeklyRemainingPct: 40 } },
    { dailyCallsUsed: 2, priorityTier: 'research' },
  );
  assert.equal(ok.allowed, true);
  assert.equal(ok.recommendedModel, 'claude-opus-5-5-high');

  // Exact weekly floor boundary: <= 15 (default) blocks, > 15 allows
  const floorExact = checkOpusBudget({ claude: { weeklyRemainingPct: 15 } }, { dailyCallsUsed: 0 });
  assert.equal(floorExact.allowed, false);
  assert.equal(floorExact.recommendedModel, 'gemini-4-carbon-high');

  const floorAbove = checkOpusBudget(
    { claude: { weeklyRemainingPct: 15.1 } },
    { dailyCallsUsed: 0, priorityTier: 'high_risk_boundary' },
  );
  assert.equal(floorAbove.allowed, true);
  assert.equal(floorAbove.recommendedModel, 'claude-opus-5-5-high');

  // Custom minWeeklyFloorPct
  const customFloor = checkOpusBudget(
    { claude: { weeklyRemainingPct: 30 } },
    { minWeeklyFloorPct: 30, dailyCallsUsed: 0 },
  );
  assert.equal(customFloor.allowed, false);
  assert.equal(customFloor.recommendedModel, 'gemini-4-carbon-high');

  // Exact dailyCap boundary: >= 3 (default) blocks, 2 allows
  const capHit = checkOpusBudget({ claude: { weeklyRemainingPct: 80 } }, { dailyCallsUsed: 3 });
  assert.equal(capHit.allowed, false);
  assert.equal(capHit.recommendedModel, 'gemini-4-carbon-high');

  const customCap = checkOpusBudget(
    { claude: { weeklyRemainingPct: 80 } },
    { dailyCallsUsed: 1, dailyCap: 1 },
  );
  assert.equal(customCap.allowed, false);

  // Premortem escalation gating: < 25 without blindspotMatch blocks
  const premortemBlocked = checkOpusBudget(
    { claude: { weeklyRemainingPct: 24.9 } },
    { dailyCallsUsed: 0, priorityTier: 'premortem_escalation', blindspotMatch: false },
  );
  assert.equal(premortemBlocked.allowed, false);
  assert.equal(premortemBlocked.recommendedModel, 'gemini-4-carbon-high');

  // Premortem at exact 25% without blindspotMatch is allowed (< 25 is false)
  const premortemAt25 = checkOpusBudget(
    { claude: { weeklyRemainingPct: 25 } },
    { dailyCallsUsed: 0, priorityTier: 'premortem_escalation', blindspotMatch: false },
  );
  assert.equal(premortemAt25.allowed, true);
  assert.equal(premortemAt25.recommendedModel, 'claude-opus-5-5-high');

  // Premortem at 20% WITH blindspotMatch: true is allowed
  const premortemBlindspot = checkOpusBudget(
    { claude: { weeklyRemainingPct: 20 } },
    { dailyCallsUsed: 0, priorityTier: 'premortem_escalation', blindspotMatch: true },
  );
  assert.equal(premortemBlindspot.allowed, true);
  assert.equal(premortemBlindspot.recommendedModel, 'claude-opus-5-5-high');

  // Premortem at 15% WITH blindspotMatch: true STILL blocked by global weekly floor
  const premortemBelowHardFloor = checkOpusBudget(
    { claude: { weeklyRemainingPct: 15 } },
    { dailyCallsUsed: 0, priorityTier: 'premortem_escalation', blindspotMatch: true },
  );
  assert.equal(premortemBelowHardFloor.allowed, false);

  // Non-premortem priorityTier at 20% without blindspotMatch is allowed
  const tiebreakAt20 = checkOpusBudget(
    { claude: { weeklyRemainingPct: 20 } },
    { dailyCallsUsed: 0, priorityTier: 'race_tiebreak', blindspotMatch: false },
  );
  assert.equal(tiebreakAt20.allowed, true);
});

// ============================================================================
// 6. buildOpusScalpelBrief
// ============================================================================

test('buildOpusScalpelBrief rejects missing/whitespace userPromptVerbatim', () => {
  for (const bad of [{}, { userPromptVerbatim: '' }, { userPromptVerbatim: '   \n\t ' }]) {
    const res = buildOpusScalpelBrief(bad);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'missing_verbatim_prompt');
  }
});

test('buildOpusScalpelBrief enforces 6-section default order, omits conclusion, flags [UNCITED], and includes <= 2 reads directive', () => {
  const res = buildOpusScalpelBrief(makeScalpelInput(), {
    quotaState: { claude: { weeklyRemainingPct: 12 } },
  });

  assert.equal(res.ok, true);
  assert.equal(typeof res.markdown, 'string');
  assert.ok(typeof res.estimatedTokens === 'number' && res.estimatedTokens > 0);
  assert.ok(Array.isArray(res.truncatedSections));
  assert.equal(res.uncitedClaimCount, 2);

  const expectedHeadings = [
    '## 1. User Prompt (Verbatim)',
    '## 2. High-Risk Raw Diff Hunks',
    '## 3. Raw Test / Probe Output',
    '## 4. Unverified Upstream Claims (file:line)',
    '## 5. Minority / Loser Steelman',
    '## 6. Omitted Context Manifest',
  ];

  let prevIdx = -1;
  for (const heading of expectedHeadings) {
    const idx = res.markdown.indexOf(heading);
    assert.ok(idx > prevIdx, `Heading missing or out of order: ${heading}`);
    prevIdx = idx;
  }

  // Conclusion strictly omitted by default (both heading and sentinel text)
  assert.equal(res.markdown.includes('## 7. Upstream Conclusion'), false);
  assert.equal(res.markdown.includes('UPSTREAM CONCLUSION SENTINEL'), false);
  assert.equal(res.sectionsOrder.length, 6);
  assert.equal(res.sectionsOrder.some((s) => /conclusion/i.test(s)), false);

  // [UNCITED] tagging on claims lacking file:line
  const uncitedMatches = res.markdown.match(/\[UNCITED\]/g) ?? [];
  assert.ok(uncitedMatches.length >= 2);

  // Escape-valve directive allowing <= 2 exact-path file reads
  assert.match(res.markdown, /<=\s*2|at most 2|up to 2|max(?:imum)? 2|\b2\b[^\n]*read/i);

  // Runs checkOpusBudget when opts.quotaState is provided
  assert.equal(res.quotaDecision?.allowed, false);
  assert.equal(res.quotaDecision?.recommendedModel, 'gemini-4-carbon-high');
});

test('buildOpusScalpelBrief places ## 7. Upstream Conclusion strictly last when includeConclusion === true and truncates huge sections', () => {
  const hugeDiff = '@@ -1,1 +1,1 @@\n+' + 'x'.repeat(20000);
  const res = buildOpusScalpelBrief(
    makeScalpelInput({
      highRiskRawDiffHunks: hugeDiff,
      highRiskDiffHunks: hugeDiff,
      rawDiffHunks: hugeDiff,
      diffHunks: hugeDiff,
      diffText: hugeDiff,
    }),
    {
      includeConclusion: true,
      quotaState: { claude: { weeklyRemainingPct: 75 } },
    },
  );

  assert.equal(res.ok, true);
  assert.equal(res.sectionsOrder.length, 7);
  assert.match(res.sectionsOrder[6], /conclusion/i);

  const idx6 = res.markdown.indexOf('## 6. Omitted Context Manifest');
  const idx7 = res.markdown.indexOf('## 7. Upstream Conclusion');
  assert.ok(idx6 >= 0 && idx7 > idx6);
  assert.ok(res.markdown.indexOf('UPSTREAM CONCLUSION SENTINEL') > idx7);

  // Truncation budget respected on 20k input (default maxChars = 12000)
  assert.ok(res.truncatedSections.length > 0);
  assert.ok(res.markdown.length < 13000);
  assert.equal(res.quotaDecision?.allowed, true);
  assert.equal(res.quotaDecision?.recommendedModel, 'claude-opus-5-5-high');
});

// ============================================================================
// 7. generateLineMutations & runMutationProbe
// ============================================================================

test('generateLineMutations swaps operators accurately while ignoring comments, arrow functions, and honoring maxMutations/targetLines', () => {
  const cases = [
    ['if (a === b) return 1;', '!==', null],
    ['if (a !== b) return 1;', '===', '!==='],
    ['if (a >= b) return 1;', 'a > b', '>=='],
    ['if (a > b) return 1;', 'a >= b', null],
    ['if (a <= b) return 1;', 'a < b', '<=='],
    ['if (a < b) return 1;', 'a <= b', null],
    ['if (a && b) return 1;', 'a || b', null],
    ['if (a || b) return 1;', 'a && b', null],
    ['return true;', 'return false', null],
    ['return false;', 'return true', null],
  ];

  for (const [srcLine, expectedSub, forbiddenSub] of cases) {
    const muts = generateLineMutations(`function f(a, b) {\n  ${srcLine}\n}\n`, { maxMutations: 5 });
    assert.ok(Array.isArray(muts) && muts.length >= 1, `Expected mutation for: ${srcLine}`);
    const texts = muts.map(extractMutatedText);
    assert.ok(
      texts.some((txt) => txt.includes(expectedSub)),
      `Expected ${expectedSub} when mutating ${srcLine}; got ${JSON.stringify(texts)}`,
    );
    if (forbiddenSub) {
      assert.equal(
        texts.some((txt) => txt.includes(forbiddenSub)),
        false,
        `Forbidden broken operator ${forbiddenSub} produced for ${srcLine}`,
      );
    }
  }

  // Arrow `=>` must not be corrupted into `=>=`
  const arrowMuts = generateLineMutations('const pred = (x) => x === 42;\n', { maxMutations: 5 });
  assert.ok(arrowMuts.length >= 1);
  for (const m of arrowMuts) {
    const txt = extractMutatedText(m);
    assert.equal(txt.includes('=>='), false);
    assert.ok(txt.includes('(x) =>'));
  }

  // Comment-only source produces zero mutations
  const commentSrc = [
    '// if (a === b && c >= d) return true;',
    '/* a !== b || c <= d */',
    ' * return false;',
  ].join('\n');
  assert.deepEqual(generateLineMutations(commentSrc), []);

  // Default maxMutations = 3 and targetLines filtering
  const multiSrc = [
    'function gate(a, b, c, d) {',
    '  if (a === b) return true;',
    '  if (c >= d) return false;',
    '  if (a && c) return true;',
    '  return a <= d;',
    '}',
  ].join('\n');
  assert.equal(generateLineMutations(multiSrc).length, 3);
  assert.equal(generateLineMutations(multiSrc, { maxMutations: 1 }).length, 1);

  const targeted = generateLineMutations(multiSrc, { maxMutations: 5, targetLines: [3] });
  assert.ok(targeted.length >= 1);
  for (const m of targeted) {
    const txt = extractMutatedText(m);
    assert.ok(txt.includes('c > d') || txt.includes('return true'));
  }
});

test('runMutationProbe executes async testRunnerFn, computes killRate/survived/killed, handles thrown errors, and avoids NaN on empty source', async () => {
  const sourceText = [
    'export function verify(score, ok) {',
    '  if (score >= 10) return true;',
    '  if (ok === true) return false;',
    '  return false;',
    '}',
  ].join('\n');

  let callIndex = 0;
  const probe = await runMutationProbe({
    sourceText,
    maxMutations: 3,
    testRunnerFn: async (mutatedSource, mutation) => {
      assert.equal(typeof mutatedSource, 'string');
      assert.notEqual(mutatedSource, sourceText);
      assert.equal(typeof mutation, 'object');
      callIndex += 1;
      await Promise.resolve();
      if (callIndex === 1) return { passed: false };
      if (callIndex === 2) throw new Error('AssertionError: mutant killed by test failure');
      return { passed: true };
    },
  });

  assert.equal(probe.ok, true);
  assert.equal(probe.total, 3);
  assert.equal(probe.killed, 2);
  assert.equal(probe.survived, 1);
  assert.ok(Math.abs(probe.killRate - 2 / 3) < 1e-6);
  assert.equal(probe.results.length, 3);

  // Zero-mutation source should not invoke testRunnerFn or produce NaN killRate
  let invoked = 0;
  const emptyProbe = await runMutationProbe({
    sourceText: '// pure comment\nconst x = 1;\n',
    maxMutations: 3,
    testRunnerFn: async () => {
      invoked += 1;
      return { passed: true };
    },
  });
  assert.equal(emptyProbe.ok, true);
  assert.equal(emptyProbe.total, 0);
  assert.equal(emptyProbe.killed, 0);
  assert.equal(emptyProbe.survived, 0);
  assert.ok(Number.isFinite(emptyProbe.killRate));
  assert.equal(invoked, 0);
});

