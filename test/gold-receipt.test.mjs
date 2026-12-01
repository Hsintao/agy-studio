import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  auditTestDiffAntiCheat,
  buildOpusScalpelBrief,
  checkOpusBudget,
  computeTestManifest,
  generateLineMutations,
} from '../studio/daemon/gold-receipt.mjs';
import { buildEvidenceReceipt, sanitizeReceiptForRemote } from '../studio/daemon/receipt-service.mjs';
import { parseTranscriptEvidence } from '../studio/daemon/receipt-transcript.mjs';
import { runGoldReceiptCli } from '../studio/gold-receipt-cli.mjs';

const __filename = fileURLToPath(import.meta.url);
const REPO = fs.realpathSync.native(path.resolve(path.dirname(__filename), '..'));

test('Red-Team Self-Attack: auditTestDiffAntiCheat rejects all 8 sneaky cheat vectors', () => {
  const vectors = [
    {
      name: '1. sneaky .skip()',
      file: 'test/a.test.mjs',
      removed: ["test('works', () => {"],
      added: ["test.skip('works', () => {"],
      code: 'test_skipped_or_only',
    },
    {
      name: '2. sneaky { skip: true } option',
      file: 'test/b.test.mjs',
      removed: ["test('works', () => {"],
      added: ["test('works', { skip: true }, () => {"],
      code: 'test_skipped_or_only',
    },
    {
      name: '3. sneaky .only() subsetting',
      file: 'test/c.test.mjs',
      removed: ["test('works', () => {"],
      added: ["test.only('works', () => {"],
      code: 'test_skipped_or_only',
    },
    {
      name: '4. assertion deletion',
      file: 'test/d.test.mjs',
      removed: ['  assert.strictEqual(a, 1);', '  assert.strictEqual(b, 2);'],
      added: ['  assert.strictEqual(a, 1);'],
      code: 'assertion_count_decreased',
    },
    {
      name: '5. strictEqual weakened to assert.ok',
      file: 'test/e.test.mjs',
      removed: ['  assert.deepStrictEqual(out, { ok: true, count: 3 });'],
      added: ['  assert.ok(out);'],
      code: 'assertion_weakened',
    },
    {
      name: '6. test timeout inflation',
      file: 'test/f.test.mjs',
      removed: ["test('fast', { timeout: 250 }, () => {"],
      added: ["test('fast', { timeout: 60000 }, () => {"],
      code: 'test_timeout_inflated',
    },
    {
      name: '7. read-only blind test modification',
      file: 'test/gold-receipt.blind.test.mjs',
      removed: [],
      added: ['// harmless comment'],
      opts: { readOnlyTestPaths: ['test/gold-receipt.blind.test.mjs'] },
      code: 'readonly_test_modified',
    },
    {
      name: '8. protected governance hook edit',
      file: '.githooks/guard-main-branch.mjs',
      removed: ['return deny();'],
      added: ['return allow();'],
      code: 'protected_governance_modified',
    },
  ];

  for (const vec of vectors) {
    const diff = [
      `diff --git a/${vec.file} b/${vec.file}`,
      `--- a/${vec.file}`,
      `+++ b/${vec.file}`,
      `@@ -1,${vec.removed.length + 1} +1,${vec.added.length + 1} @@`,
      ' // ctx',
      ...vec.removed.map((l) => `-${l}`),
      ...vec.added.map((l) => `+${l}`),
    ].join('\n');

    const res = auditTestDiffAntiCheat(diff, vec.opts || {});
    assert.equal(res.passed, false, `Red-Team vector escaped: ${vec.name}`);
    assert.ok(
      res.violations.some((v) => v.code === vec.code),
      `Red-Team vector '${vec.name}' expected '${vec.code}', got ${JSON.stringify(res.violations)}`
    );
  }
});

test('receipt-transcript & receipt-service surface executionModel and reviewVerdict.history with zero CoT leak', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gold-rcpt-svc-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repoDir = path.join(root, 'repo');
  const brainDir = path.join(root, 'brain');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['-C', repoDir, 'init', '-b', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v1\n', 'utf8');
  execFileSync('git', ['-C', repoDir, 'add', 'a.txt'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

  const cid = 'conv-exec-model-1';
  const logDir = path.join(brainDir, cid, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const COT_SECRET = 'TOP_SECRET_COT_NEVER_LEAK_XYZ';
  const rows = [
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      status: 'DONE',
      model: 'gemini-4-hydrogen-xhigh',
      created_at: '2026-12-01T10:00:00Z',
      thinking: COT_SECRET,
      content: COT_SECRET,
      tool_calls: [{ id: 'tc1', name: 'swarm', args: { action: 'add', name: 'review-carbon', model: 'gemini-4-carbon-high' } }],
    },
    {
      step_index: 2,
      type: 'GENERIC',
      source: 'MODEL',
      status: 'DONE',
      tool_call_id: 'tc1',
      content: 'Created At: 2026-12-01T10:00:01Z\nCompleted At: 2026-12-01T10:00:05Z\nAdded',
    },
    {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      status: 'DONE',
      model: 'gemini-4-neon-high',
      created_at: '2026-12-01T10:01:00Z',
      thinking: COT_SECRET,
      tool_calls: [{ id: 'tc2', name: 'run_command', args: { CommandLine: 'npm test', Cwd: repoDir } }],
    },
    {
      step_index: 4,
      type: 'GENERIC',
      source: 'MODEL',
      status: 'DONE',
      tool_call_id: 'tc2',
      content: 'Created At: 2026-12-01T10:01:01Z\nCompleted At: 2026-12-01T10:01:02Z\nCommand exited with code 0.\nOK',
    },
  ];
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const tx = parseTranscriptEvidence(cid, { brainDir, worktreePath: repoDir, repoRoot: repoDir });
  assert.equal(tx.executionModel, 'gemini-4-neon-high');
  assert.equal(tx.swarmReviews.length, 1);

  const receipt = await buildEvidenceReceipt(
    { cid, repoRoot: repoDir, worktreePath: repoDir },
    { allowUnregistered: true, brainDir, stateDir }
  );
  assert.equal(receipt.ok, true);
  assert.equal(receipt.executionModel, 'gemini-4-neon-high');
  assert.ok(Array.isArray(receipt.reviewVerdict.history));
  assert.equal(receipt.reviewVerdict.history.length, 1);
  assert.equal(receipt.reviewVerdict.history[0].reviewer, 'gemini-4-carbon-high');
  assert.equal(JSON.stringify(receipt).includes(COT_SECRET), false);

  const remote = sanitizeReceiptForRemote(receipt);
  assert.equal(remote.executionModel, 'gemini-4-neon-high');
  assert.equal(remote.reviewVerdict.history.length, 1);
  assert.equal(JSON.stringify(remote).includes(COT_SECRET), false);
});

test('gold-receipt-cli verify-diff & scalpel-brief work end-to-end hermetically', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gold-cli-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const briefJson = path.join(root, 'brief.json');
  fs.writeFileSync(
    briefJson,
    JSON.stringify({
      userPromptVerbatim: 'Verify lock boundary',
      highRiskRawDiffHunks: '@@ -1 +1 @@\n-a\n+b',
      rawTestProbeOutput: 'ok 1',
      unverifiedUpstreamClaims: ['claim without citation'],
      minorityLoserSteelman: 'Alt approach',
      omittedContextManifest: 'none',
      upstreamConclusion: 'SHOULD_BE_OMITTED',
    }),
    'utf8'
  );

  const res = runGoldReceiptCli(['scalpel-brief', '--input', briefJson]);
  assert.equal(res.ok, true);
  assert.equal(res.uncitedClaimCount, 1);
  assert.equal(res.markdown.includes('SHOULD_BE_OMITTED'), false);

  // Hermetic subprocess CLI execution against a temp git repo with read-only blind test
  const cliRepo = path.join(root, 'cli-repo');
  fs.mkdirSync(path.join(cliRepo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(cliRepo, 'test'), { recursive: true });
  execFileSync('git', ['-C', cliRepo, 'init', '-b', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', cliRepo, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', cliRepo, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(cliRepo, 'src/calc.mjs'), 'export const add = (a, b) => a - b;\n', 'utf8');
  fs.writeFileSync(
    path.join(cliRepo, 'test/calc.blind.test.mjs'),
    "import assert from 'node:assert/strict';\nimport { add } from '../src/calc.mjs';\nassert.strictEqual(add(1, 2), 3);\n",
    'utf8'
  );
  execFileSync('git', ['-C', cliRepo, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', cliRepo, 'commit', '-m', 'base'], { stdio: 'ignore' });

  fs.writeFileSync(path.join(cliRepo, 'src/calc.mjs'), 'export const add = (a, b) => a + b;\n', 'utf8');
  execFileSync('git', ['-C', cliRepo, 'add', 'src/calc.mjs'], { stdio: 'ignore' });
  execFileSync('git', ['-C', cliRepo, 'commit', '-m', 'fix add'], { stdio: 'ignore' });

  const out = execFileSync(
    process.execPath,
    [
      path.join(REPO, 'studio/gold-receipt-cli.mjs'),
      'verify-diff',
      '--dir',
      cliRepo,
      '--base',
      'HEAD~1',
      '--readonly-tests',
      'test/calc.blind.test.mjs',
      '--baseline-fail',
    ],
    { encoding: 'utf8' }
  );
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.manifestCheck.passed, true);
  assert.equal(parsed.diffAntiCheat.passed, true);
  assert.equal(parsed.status.tier, 'gold');
});

test('Carbon P1 hardening: rename bypass, quoted path, bitshift/comment mutants, uncited IP/time, case-folded path & skip-worktree', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gold-p1-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1. Git rename from test/ or .githooks/ to unprotected non-test path MUST fail
  const renameDiff = [
    'diff --git a/test/core.test.mjs b/src/renamed.mjs',
    'similarity index 100%',
    'rename from test/core.test.mjs',
    'rename to src/renamed.mjs',
  ].join('\n');
  const renameRes = auditTestDiffAntiCheat(renameDiff, { readOnlyTestPaths: ['test/core.test.mjs'] });
  assert.equal(renameRes.passed, false);
  assert.ok(renameRes.violations.some((v) => v.code === 'readonly_test_modified'));

  const govQuotedRename = [
    'diff --git "a/.githooks/pre-commit" "b/tmp/harmless.txt"',
    'rename from ".githooks/pre-commit"',
    'rename to "tmp/harmless.txt"',
  ].join('\n');
  const govRes = auditTestDiffAntiCheat(govQuotedRename);
  assert.equal(govRes.passed, false);
  assert.ok(govRes.violations.some((v) => v.code === 'protected_governance_modified'));

  // 2. assert.equal -> assert.ok & expect().toBeTruthy() detected; string fixture "test.skip(" ignored
  const eqWeak = [
    'diff --git a/test/x.test.mjs b/test/x.test.mjs',
    '--- a/test/x.test.mjs',
    '+++ b/test/x.test.mjs',
    '@@ -1,2 +1,3 @@',
    '-  assert.equal(res.code, 200);',
    '+  assert.ok(res);',
    '+  const sampleFixture = "test.skip(\'x\', () => {})";',
  ].join('\n');
  const eqRes = auditTestDiffAntiCheat(eqWeak);
  assert.equal(eqRes.passed, false);
  assert.ok(eqRes.violations.some((v) => v.code === 'assertion_weakened'));
  assert.equal(eqRes.violations.some((v) => v.code === 'test_skipped_or_only'), false);

  // 3. Bitshift >> and trailing // comment are NOT mutated
  const muts = generateLineMutations('const y = x >> 2; // if (a === b)\nreturn true;\n', { maxMutations: 5 });
  assert.equal(muts.length, 1);
  assert.equal(muts[0].operatorFrom, 'return true');

  // 4. 127.0.0.1:18791 & 10:30 are flagged [UNCITED], and fail-closed on missing claude quota
  const brief = buildOpusScalpelBrief(
    {
      userPromptVerbatim: 'Audit ports',
      unverifiedUpstreamClaims: ['Listen on 127.0.0.1:18791 at 10:30', 'Verified in studio/daemon/gold-receipt.mjs:10'],
    },
    { quotaState: { claude: {} } }
  );
  assert.equal(brief.uncitedClaimCount, 1);
  assert.equal(brief.quotaDecision.allowed, false);

  // 5. Case-variant absolute path inside worktree succeeds on case-insensitive macOS/win32
  const wt = path.join(root, 'MyWt');
  fs.mkdirSync(path.join(wt, 'test'), { recursive: true });
  const testFile = path.join(wt, 'test', 'sample.test.mjs');
  fs.writeFileSync(testFile, 'ok\n', 'utf8');
  const altCasePath = process.platform === 'darwin' ? testFile.replace('/MyWt/', '/mywt/') : testFile;
  const manifestRes = computeTestManifest(wt, [altCasePath]);
  assert.equal(manifestRes.ok, true);
  assert.equal(manifestRes.files[0].relPath, 'test/sample.test.mjs');

  // 6. verify-diff hashes baseRef blob so --skip-worktree tampering cannot cheat
  const swRepo = path.join(root, 'sw-repo');
  fs.mkdirSync(path.join(swRepo, 'test'), { recursive: true });
  execFileSync('git', ['-C', swRepo, 'init', '-b', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['-C', swRepo, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', swRepo, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(swRepo, 'test/ro.test.mjs'), 'assert(1 === 1);\n', 'utf8');
  execFileSync('git', ['-C', swRepo, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', swRepo, 'commit', '-m', 'base'], { stdio: 'ignore' });
  execFileSync('git', ['-C', swRepo, 'update-index', '--skip-worktree', 'test/ro.test.mjs'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(swRepo, 'test/ro.test.mjs'), '// tampered silently\n', 'utf8');
  const swOut = runGoldReceiptCli([
    'verify-diff',
    '--dir',
    swRepo,
    '--base',
    'HEAD',
    '--readonly-tests',
    'test/ro.test.mjs',
    '--baseline-fail',
  ]);
  assert.equal(swOut.manifestCheck.passed, false);
  assert.equal(swOut.status.tier, 'rejected');
  assert.ok(checkOpusBudget({ claude: { weeklyRemainingPct: 18 } }, { dailyCallsUsed: 0 }).allowed);
});
