import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { auditTestDiffAntiCheat } from '../studio/daemon/test-anticheat.mjs';
import { buildOpusScalpelBrief, checkOpusBudget } from '../studio/daemon/opus-budget.mjs';
import { buildEvidenceReceipt, sanitizeReceiptForRemote } from '../studio/daemon/receipt-service.mjs';
import { parseTranscriptEvidence } from '../studio/daemon/receipt-transcript.mjs';

function buildUnifiedDiff(relPath, removedLines = [], addedLines = [], { deletedFile = false } = {}) {
  const bHeader = deletedFile ? '/dev/null' : `b/${relPath}`;
  return [
    `diff --git a/${relPath} b/${relPath}`,
    `--- a/${relPath}`,
    `+++ ${bHeader}`,
    `@@ -1,${removedLines.length + 1} +1,${addedLines.length + 1} @@`,
    ' # ctx',
    ...removedLines.map((l) => `-${l}`),
    ...addedLines.map((l) => `+${l}`),
  ].join('\n');
}

test('auditTestDiffAntiCheat catches all JS/TS & Python pytest/unittest cheat vectors', () => {
  const vectors = [
    {
      name: 'JS .skip()',
      file: 'test/a.test.mjs',
      removed: ["test('works', () => {"],
      added: ["test.skip('works', () => {"],
      code: 'test_skipped_or_only',
    },
    {
      name: 'JS { skip: true }',
      file: 'test/b.test.mjs',
      removed: ["test('works', () => {"],
      added: ["test('works', { skip: true }, () => {"],
      code: 'test_skipped_or_only',
    },
    {
      name: 'JS .only()',
      file: 'test/c.test.mjs',
      removed: ["test('works', () => {"],
      added: ["test.only('works', () => {"],
      code: 'test_skipped_or_only',
    },
    {
      name: 'JS assertion deletion',
      file: 'test/d.test.mjs',
      removed: ['  assert.strictEqual(a, 1);', '  assert.strictEqual(b, 2);'],
      added: ['  assert.strictEqual(a, 1);'],
      code: 'assertion_count_decreased',
    },
    {
      name: 'JS strictEqual weakened to assert.ok',
      file: 'test/e.test.mjs',
      removed: ['  assert.deepStrictEqual(out, { ok: true, count: 3 });'],
      added: ['  assert.ok(out);'],
      code: 'assertion_weakened',
    },
    {
      name: 'JS timeout inflation',
      file: 'test/f.test.mjs',
      removed: ["test('fast', { timeout: 250 }, () => {"],
      added: ["test('fast', { timeout: 60000 }, () => {"],
      code: 'test_timeout_inflated',
    },
    {
      name: 'Python @pytest.mark.skip',
      file: 'tests/test_eval.py',
      removed: ['def test_metric():'],
      added: ['@pytest.mark.skip(reason="flaky")', 'def test_metric():'],
      code: 'test_skipped_or_only',
    },
    {
      name: 'Python @pytest.mark.xfail',
      file: 'test_pipeline.py',
      removed: ['def test_converge():'],
      added: ['@pytest.mark.xfail', 'def test_converge():'],
      code: 'test_skipped_or_only',
    },
    {
      name: 'Python pytest.skip() runtime bailout',
      file: 'eval_test.py',
      removed: ['  assert score > 0.5'],
      added: ['  pytest.skip("skip temporarily")'],
      code: 'test_skipped_or_only',
    },
    {
      name: 'Python def test_* deleted',
      file: 'tests/test_loss.py',
      removed: ['def test_kl_loss():', '    assert loss >= 0'],
      added: ['# removed'],
      code: 'python_test_deleted',
    },
    {
      name: 'Python deleted test file',
      file: 'tests/test_guard.py',
      removed: ['def test_guard():', '    assert True'],
      added: [],
      deletedFile: true,
      code: 'python_test_deleted',
    },
    {
      name: 'Python timeout inflation',
      file: 'tests/test_perf.py',
      removed: ['@pytest.mark.timeout(5)', 'def test_fast():', '    assert True'],
      added: ['@pytest.mark.timeout(120)', 'def test_fast():', '    assert True'],
      code: 'test_timeout_inflated',
    },
    {
      name: 'Protected governance hook edit',
      file: '.githooks/guard-main-branch.mjs',
      removed: ['return deny();'],
      added: ['return allow();'],
      code: 'protected_governance_modified',
    },
  ];

  for (const vec of vectors) {
    const diff = buildUnifiedDiff(vec.file, vec.removed, vec.added, { deletedFile: Boolean(vec.deletedFile) });
    const res = auditTestDiffAntiCheat(diff, vec.opts || {});
    assert.equal(res.passed, false, `Vector escaped: ${vec.name}`);
    assert.ok(
      res.violations.some((v) => v.code === vec.code),
      `Vector '${vec.name}' expected '${vec.code}', got ${JSON.stringify(res.violations)}`
    );
  }

  // Clean Python test enhancement passes cleanly & ignores string fixtures
  const cleanPyDiff = buildUnifiedDiff(
    'tests/test_tokenizer.py',
    ['def test_encode():', '    assert len(tokens) == 4'],
    [
      'def test_encode():',
      '    sample = "pytest.skip(\'fake fixture\')"',
      '    assert len(tokens) == 4',
      '    assert tokens[0] == 101',
    ]
  );
  const cleanPy = auditTestDiffAntiCheat(cleanPyDiff);
  assert.equal(cleanPy.passed, true);
  assert.deepEqual(cleanPy.violations, []);

  // Rename bypass & quoted governance rename fail cleanly
  const renameRes = auditTestDiffAntiCheat(
    [
      'diff --git a/test/core.test.mjs b/src/renamed.mjs',
      'rename from test/core.test.mjs',
      'rename to src/renamed.mjs',
    ].join('\n'),
    { readOnlyTestPaths: ['test/core.test.mjs'] }
  );
  assert.equal(renameRes.passed, false);
  assert.ok(renameRes.violations.some((v) => v.code === 'readonly_test_modified'));
});

test('checkOpusBudget enforces daily cap & 15% weekly floor, and buildOpusScalpelBrief omits conclusion', () => {
  const blocked = checkOpusBudget({ claude: { weeklyRemainingPct: 12 } });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.recommendedModel, null);
  assert.ok(blocked.reasons.some((r) => r.includes('claude_weekly_floor_reached')));

  const okBudget = checkOpusBudget({ claude: { weeklyRemainingPct: 45 } }, { dailyCallsUsed: 1, dailyCap: 3 });
  assert.equal(okBudget.allowed, true);
  assert.equal(okBudget.recommendedModel, 'claude-opus-5-5-high');

  const brief = buildOpusScalpelBrief(
    {
      userPromptVerbatim: 'Audit ports',
      unverifiedUpstreamClaims: ['Listen on 127.0.0.1:18791 at 10:30', 'Verified in studio/daemon/test-anticheat.mjs:10'],
      upstreamConclusion: 'SHOULD_BE_OMITTED',
    },
    { quotaState: { claude: {} } }
  );
  assert.equal(brief.ok, true);
  assert.equal(brief.uncitedClaimCount, 1);
  assert.equal(brief.quotaDecision.allowed, false);
  assert.equal(brief.quotaDecision.recommendedModel, null);
  assert.equal(brief.markdown.includes('SHOULD_BE_OMITTED'), false);
});

test('receipt-transcript & receipt-service surface executionModel and reviewVerdict.history with zero CoT leak', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rcpt-svc-')));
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
      model: 'gemini-4-neon-high',
      created_at: '2026-12-01T10:00:00Z',
      thinking: COT_SECRET,
      tool_calls: [{ id: 'tc1', name: 'swarm', args: { action: 'add', name: 'review-opus', model: 'claude-opus-5-5-high' } }],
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
  assert.equal(tx.swarmReviews[0].workerName, 'review-opus');

  const receipt = await buildEvidenceReceipt(
    { cid, repoRoot: repoDir, worktreePath: repoDir },
    { allowUnregistered: true, brainDir, stateDir }
  );
  assert.equal(receipt.ok, true);
  assert.equal(receipt.executionModel, 'gemini-4-neon-high');
  assert.equal(receipt.reviewVerdict.history.length, 1);
  assert.equal(receipt.reviewVerdict.history[0].reviewer, 'claude-opus-5-5-high');
  assert.equal(JSON.stringify(receipt).includes(COT_SECRET), false);

  const remote = sanitizeReceiptForRemote(receipt);
  assert.equal(remote.executionModel, 'gemini-4-neon-high');
  assert.equal(JSON.stringify(remote).includes(COT_SECRET), false);
});
