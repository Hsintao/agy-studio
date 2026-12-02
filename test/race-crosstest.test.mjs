import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const realpathNative = fs.realpathSync.native || fs.realpathSync;

const SUITE_ENV_TMP = realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-race-ct-env-')));
process.env.ANTI_CLAUDE_STATE_DIR = path.join(SUITE_ENV_TMP, 'state');
fs.mkdirSync(process.env.ANTI_CLAUDE_STATE_DIR, { recursive: true });
const cleanEnvTmp = () => {
  try { fs.rmSync(SUITE_ENV_TMP, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanEnvTmp);
after(cleanEnvTmp);

const {
  CROSSTEST_EPHEMERAL_PREFIX,
  applyTestUnionToWorktree,
  buildTestUnionPlan,
  clampTestTimeoutMs,
  discoverContenderTestFiles,
  selectQuotaAwareDefaultContenders,
  runContenderCrossTestMatrix,
} = await import('../studio/daemon/race-crosstest.mjs');
const { RACE_ACTIONS, landRaceWinner, pruneRace, prepareForkAndRace } = await import('../studio/daemon/race-service.mjs');
const { FORK_RACE_MODAL_ID, createForkRaceRuntime } = await import('../studio/modules/fork-race.mjs');
const { OWN_HOST_IDS } = await import('../studio/core/dom.mjs');

function stripCommentsAndStrings(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/(["'`])(?:\\.|(?!\1)[\s\S])*\1/g, '""');
}

test('Static invariants: module line limits (<2000), Pure DOM, zero :has(), zero coercion .append(&&), and OWN_HOST_IDS', () => {
  const checkedModules = [
    path.join(REPO_ROOT, 'studio', 'daemon', 'race-crosstest.mjs'),
    path.join(REPO_ROOT, 'studio', 'daemon', 'race-service.mjs'),
    path.join(REPO_ROOT, 'studio', 'modules', 'fork-race.mjs'),
    path.join(REPO_ROOT, 'studio', 'modules', 'fork-race-crosstest.mjs'),
    path.join(REPO_ROOT, 'core', 'daemon', 'overview-skills.mjs'),
  ];
  for (const modPath of checkedModules) {
    const lines = fs.readFileSync(modPath, 'utf8').split(/\r?\n/).length;
    assert.ok(lines < 2000, `${path.relative(REPO_ROOT, modPath)} has ${lines} lines (>= 2000)`);
  }

  for (const uiFile of [
    path.join(REPO_ROOT, 'studio', 'modules', 'fork-race.mjs'),
    path.join(REPO_ROOT, 'studio', 'modules', 'fork-race-crosstest.mjs'),
  ]) {
    const raw = fs.readFileSync(uiFile, 'utf8');
    const stripped = stripCommentsAndStrings(raw);
    assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(stripped), false, `${uiFile} unsafe DOM`);
    assert.equal(/\bstyle\s*=/.test(raw), false, `${uiFile} inline style=`);
    assert.equal(/\.append(?:Child)?\([^)]*(?:&&|\|\|)/.test(stripped), false, `${uiFile} coerced append(&&)`);
  }

  const raceCss = fs.readFileSync(path.join(REPO_ROOT, 'studio', 'styles', 'fork-race.css'), 'utf8');
  assert.equal(raceCss.includes(':has('), false, 'fork-race.css must contain zero :has()');
  assert.equal(OWN_HOST_IDS.has(FORK_RACE_MODAL_ID), true);
  assert.equal(RACE_ACTIONS.has('getQuotaAwareRaceDefaults'), true);
  assert.equal(RACE_ACTIONS.has('runRaceCrossTest'), true);
});

test('selectQuotaAwareDefaultContenders respects claudeAbundantPct, 5h floor, and banned-model exclusion', () => {
  const res = selectQuotaAwareDefaultContenders({
    quotaState: {
      claude: { weeklyRemainingPct: 16.2, fiveHourRemainingPct: 76.3 },
      gemini: { weeklyRemainingPct: 92.7, fiveHourRemainingPct: 84.9 },
    },
    availableModels: [
      { label: 'Gemini 4 Neon (High)' },
      { label: 'Gemini 4 Carbon (High)' },
      { label: 'Claude Opus 5.5 (High)' },
      { label: 'Claude Sonnet 4.5 (High)' },
      { label: 'GPT OSS 120B' },
    ],
    count: 2,
  });
  assert.equal(res.claudeProtected, true);
  assert.equal(res.orchestratorWarning, true);
  assert.deepEqual(
    res.contenders.map((c) => [c.id, c.modelHint, c.pool]),
    [
      ['a', 'Gemini 4 Neon (High)', 'gemini'],
      ['b', 'Gemini 4 Carbon (High)', 'gemini'],
    ]
  );
});

test('JSDOM Fork & Race L2 UI: quota defaults + manual override lock, KxK matrix panel with divergence badge, poll guard, and mergeLoserTests toggle (ZH & EN)', async () => {
  for (const langAttr of ['zh-CN', 'en']) {
    const dom = new JSDOM(`<!doctype html><html data-ag-ux-lang="${langAttr}"><body></body></html>`, {
      url: 'http://localhost/',
    });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevCE = globalThis.CustomEvent;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.CustomEvent = dom.window.CustomEvent;

    try {
      const rpcCalls = [];
      const mockRace = {
        raceId: 'race_l2_ui_01',
        slug: 'quota-matrix',
        repoRoot: '/tmp/repo-l2',
        baseBranch: 'main',
        prompt: 'Add schema validation',
        status: 'active',
        winnerId: null,
        crossTestResult: null,
      };
      const mockContenders = [
        {
          id: 'a',
          label: 'Neon',
          modelHint: 'Gemini 4 Neon (High)',
          branch: 'race/quota-matrix-a',
          worktreePath: '/tmp/repo-l2-wt/quota-matrix-a',
          cid: 'cid-a',
          runtimeStatus: 'ready',
          elapsedMs: 12_000,
          worktreeExists: true,
          verificationState: 'passed',
          commandStats: { testRuns: 1, passedTests: 1, lastTestCommand: 'npm test' },
          diffStat: { filesChanged: 1, added: 15, deleted: 2 },
          dirtyCount: 0,
          ahead: 1,
          cost: { available: true, self: { totalTokens: 5000, sessionCacheRate: 80 } },
          reviewVerdict: { status: 'approved' },
          headSha: 'a'.repeat(40),
          headShortSha: 'aaaaaaa',
          landEligibility: { canLand: true, reasons: [], recommendedMode: 'merge', hasPreCommitMainGuard: true },
        },
        {
          id: 'b',
          label: 'Carbon',
          modelHint: 'Gemini 4 Carbon (High)',
          branch: 'race/quota-matrix-b',
          worktreePath: '/tmp/repo-l2-wt/quota-matrix-b',
          cid: 'cid-b',
          runtimeStatus: 'ready',
          elapsedMs: 14_000,
          worktreeExists: true,
          verificationState: 'passed',
          commandStats: { testRuns: 1, passedTests: 1, lastTestCommand: 'npm test' },
          diffStat: { filesChanged: 1, added: 19, deleted: 1 },
          dirtyCount: 0,
          ahead: 1,
          cost: { available: true, self: { totalTokens: 6000, sessionCacheRate: 85 } },
          reviewVerdict: { status: 'audited' },
          headSha: 'b'.repeat(40),
          headShortSha: 'bbbbbbb',
          landEligibility: { canLand: true, reasons: [], recommendedMode: 'merge', hasPreCommitMainGuard: true },
        },
      ];
      let resolveCrossTest = null;

      const arena = createForkRaceRuntime({
        listModelsFn: () => [
          { label: 'Gemini 4 Neon (High)' },
          { label: 'Gemini 4 Carbon (High)' },
          { label: 'Claude Opus 5.5 (High)' },
        ],
        rpcCall: async (action, payload) => {
          rpcCalls.push({ action, payload });
          if (action === 'getQuotaAwareRaceDefaults') {
            return {
              ok: true,
              count: payload.count,
              claudeProtected: true,
              quotaUnknown: false,
              orchestratorWarning: true,
              reason: 'claude_below_abundant_threshold_gemini_pair',
              quotaSummary: { geminiWeeklyPct: 92.7, claudeWeeklyPct: 16.2, claudeFiveHourPct: 76.3 },
              contenders: [
                { id: 'a', label: 'Contender A', modelHint: 'Gemini 4 Neon (High)', pool: 'gemini' },
                { id: 'b', label: 'Contender B', modelHint: 'Gemini 4 Carbon (High)', pool: 'gemini' },
                ...(payload.count === 3
                  ? [{ id: 'c', label: 'Contender C', modelHint: '', pool: 'default' }]
                  : []),
              ],
            };
          }
          if (action === 'listRaces') return { ok: true, races: [mockRace] };
          if (action === 'getRaceStatus') {
            return {
              ok: true,
              race: { ...mockRace },
              contenders: mockContenders,
              summary: { totalContenders: 2, boundCount: 2, passedCount: 2, canLandCount: 2, recommendedWinnerId: 'b' },
            };
          }
          if (action === 'runRaceCrossTest') {
            return new Promise((resolve) => {
              resolveCrossTest = () => {
                const ct = {
                  ok: true,
                  raceId: payload.raceId,
                  ranAt: 1764600000000,
                  contenderIds: ['a', 'b'],
                  matrix: [
                    { implId: 'a', testOwnerId: 'a', status: 'passed', passed: true, passCount: 2, failCount: 0, durationMs: 20 },
                    { implId: 'a', testOwnerId: 'b', status: 'failed', passed: false, passCount: 1, failCount: 1, durationMs: 25, failureExcerpt: 'edge fail' },
                    { implId: 'b', testOwnerId: 'a', status: 'passed', passed: true, passCount: 2, failCount: 0, durationMs: 18 },
                    { implId: 'b', testOwnerId: 'b', status: 'passed', passed: true, passCount: 2, failCount: 0, durationMs: 19 },
                  ],
                  divergences: [{ implId: 'a', testOwnerId: 'b', failCount: 1, failureExcerpt: 'edge fail' }],
                  recommendedWinnerId: 'b',
                  unionCandidateTests: [
                    { fromContenderId: 'a', relPath: 'test/a.test.mjs' },
                    { fromContenderId: 'b', relPath: 'test/b.test.mjs' },
                  ],
                };
                mockRace.crossTestResult = ct;
                resolve({ ok: true, persisted: true, raceId: payload.raceId, crossTest: ct });
              };
            });
          }
          if (action === 'landRaceWinner') {
            mockRace.status = 'landed';
            mockRace.winnerId = payload.winnerId;
            return {
              ok: true,
              raceId: payload.raceId,
              winnerId: payload.winnerId,
              landResult: {
                ok: true,
                baseBranch: 'main',
                landedShortSha: 'ddddddd',
                testUnion: payload.mergeLoserTests ? { merged: true, addedFiles: ['test/a.test.mjs'] } : null,
              },
              losersCleaned: [{ contenderId: 'a', removed: true }],
              losersKept: [],
            };
          }
          return { ok: false };
        },
      });

      // 1. Open in 'new' mode -> auto-applies quota-aware defaults & badge
      arena.open({ repoRoot: '/tmp/repo-l2', mode: 'new' });
      await new Promise((r) => setTimeout(r, 25));

      const host = dom.window.document.getElementById(FORK_RACE_MODAL_ID);
      const badge = host.querySelector('[data-agy-race-quota-badge="1"]');
      assert.ok(badge, 'Quota advice badge must render');
      assert.equal(badge.getAttribute('data-protected'), 'true');
      assert.equal(host.querySelector('[data-agy-race-model="a"]').value, 'Gemini 4 Neon (High)');
      assert.equal(host.querySelector('[data-agy-race-model="b"]').value, 'Gemini 4 Carbon (High)');

      // Manual edit locks model choices across 2x->3x switch
      const selB = host.querySelector('[data-agy-race-model="b"]');
      selB.value = 'Claude Opus 5.5 (High)';
      selB.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      const btn3x = Array.from(host.querySelectorAll('.agy-race-seg-btn')).find((b) => /3/.test(b.textContent));
      btn3x.click();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(host.querySelector('[data-agy-race-model="b"]').value, 'Claude Opus 5.5 (High)');

      // 2. Open Arena -> trigger Cross-Test (K×K) -> verifies running state & asymmetric divergence cell
      arena.open({ repoRoot: '/tmp/repo-l2', raceId: 'race_l2_ui_01' });
      await new Promise((r) => setTimeout(r, 25));
      const ctBtn = host.querySelector('[data-agy-race-crosstest-btn="1"]');
      assert.ok(ctBtn && !ctBtn.disabled);
      ctBtn.click();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(host.querySelector('[data-agy-race-crosstest-btn="1"]').disabled, true);
      assert.ok(host.querySelector('[data-agy-race-crosstest="1"]'));

      resolveCrossTest();
      await new Promise((r) => setTimeout(r, 30));
      const divCell = host.querySelector('[data-cell-impl="a"][data-cell-owner="b"]');
      assert.ok(divCell);
      assert.equal(divCell.getAttribute('data-divergent'), 'true');

      // 3. Select winner B -> toggle mergeLoserTests -> execute landRaceWinner
      host.querySelector('[data-agy-race-select-winner="b"]').click();
      const mergeCb = host.querySelector('[data-agy-race-merge-loser-tests="1"]');
      assert.ok(mergeCb);
      assert.equal(mergeCb.checked, false);
      mergeCb.checked = true;
      mergeCb.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      host.querySelector('[data-agy-race-land-exec="1"]').click();
      await new Promise((r) => setTimeout(r, 25));

      const landCall = rpcCalls.find((c) => c.action === 'landRaceWinner');
      assert.ok(landCall);
      assert.equal(landCall.payload.winnerId, 'b');
      assert.equal(landCall.payload.mergeLoserTests, true);

      arena.dispose();
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      globalThis.CustomEvent = prevCE;
      dom.window.close();
    }
  }
});

test('Regression: nested node --test execution under NODE_TEST_CONTEXT still fails accurately when child asserts fail', async () => {
  const tmp = realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-l2-nest-')));
  try {
    const repoDir = path.join(tmp, 'repo');
    const wtA = path.join(repoDir, 'wt-a');
    const wtB = path.join(repoDir, 'wt-b');
    fs.mkdirSync(path.join(wtA, 'test'), { recursive: true });
    fs.mkdirSync(path.join(wtB, 'test'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main', wtA], { stdio: 'ignore' });
    execFileSync('git', ['init', '-b', 'main', wtB], { stdio: 'ignore' });
    fs.writeFileSync(path.join(wtA, 'test', 'ok.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("ok", () => assert.equal(1, 1));\n');
    fs.writeFileSync(path.join(wtB, 'test', 'fail.test.mjs'), 'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("must fail", () => assert.equal(1, 2));\n');

    const res = await runContenderCrossTestMatrix({
      race: {
        raceId: 'race_nest_01',
        contenders: [
          { id: 'a', worktreePath: wtA },
          { id: 'b', worktreePath: wtB },
        ],
      },
      testTimeoutMs: 10_000,
    });
    assert.equal(res.ok, true);
    const cellAB = res.matrix.find((m) => m.implId === 'a' && m.testOwnerId === 'b');
    assert.equal(cellAB.status, 'failed');
    assert.equal(cellAB.passed, false);
    assert.equal(cellAB.failCount >= 1, true);
    assert.equal(fs.readdirSync(path.join(wtA, 'test')).some((f) => f.includes(CROSSTEST_EPHEMERAL_PREFIX)), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Carbon Explain-Back P0/P1 regressions: leaf symlink collision, hyphen flag filename, timeout clamp, empty test skip, quota fail-closed & UI crossTestReqSeq', async () => {
  const tmp = realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-eb-l2-reg-')));
  try {
    // P1-3: clampTestTimeoutMs bounds & Infinity overflow guard
    assert.equal(clampTestTimeoutMs(Infinity), 45_000);
    assert.equal(clampTestTimeoutMs(-100), 45_000);
    assert.equal(clampTestTimeoutMs(999_999_999), 120_000);
    assert.equal(clampTestTimeoutMs(250), 250);

    // P1-5: missing 5h, out-of-range pct, and null threshold fail closed
    const miss5h = selectQuotaAwareDefaultContenders({
      quotaState: { claude: { weeklyRemainingPct: 80, fiveHourRemainingPct: null }, gemini: { weeklyRemainingPct: 90 } },
      count: 2,
    });
    assert.equal(miss5h.quotaUnknown, true);
    assert.equal(miss5h.claudeProtected, true);
    assert.match(miss5h.contenders[1].modelHint, /Carbon/i);

    const corruptPct = selectQuotaAwareDefaultContenders({
      quotaState: { claude: { weeklyRemainingPct: 120, fiveHourRemainingPct: 50 }, gemini: { weeklyRemainingPct: 90 } },
      claudeAbundantPct: null,
      claudeFloorPct: undefined,
      count: 2,
    });
    assert.equal(corruptPct.claudeProtected, true);

    // P0-2: hyphen-prefixed filenames blocked from discovery and buildTestUnionPlan
    const discRepo = path.join(tmp, 'flag-repo');
    fs.mkdirSync(path.join(discRepo, 'test'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main', discRepo], { stdio: 'ignore' });
    fs.writeFileSync(path.join(discRepo, '--test-name-pattern=none.test.mjs'), 'export {};\n');
    fs.writeFileSync(path.join(discRepo, 'test', 'valid.test.mjs'), 'import test from "node:test"; test("ok", () => {});\n');
    const disc = await discoverContenderTestFiles(discRepo);
    assert.deepEqual(disc.files, ['test/valid.test.mjs']);

    // P0-1 + P1-6: committed leaf symlink in winnerWt never overwritten + sourceAbsPath mismatch rejected + empty test skipped
    const winnerWt = path.join(tmp, 'winner');
    const loserWt = path.join(tmp, 'loser');
    const outsideTarget = path.join(tmp, 'outside-secret.txt');
    fs.writeFileSync(outsideTarget, 'KEEP_SECRET_INTACT', 'utf8');
    fs.mkdirSync(path.join(winnerWt, 'test'), { recursive: true });
    fs.mkdirSync(path.join(loserWt, 'test'), { recursive: true });
    fs.symlinkSync(outsideTarget, path.join(winnerWt, 'test', 'api.test.mjs'));
    fs.writeFileSync(
      path.join(loserWt, 'test', 'api.test.mjs'),
      'import assert from "node:assert/strict";\nimport test from "node:test";\ntest("loser api", () => assert.equal(1, 1));\n',
      'utf8'
    );
    fs.writeFileSync(path.join(loserWt, 'test', 'empty.test.mjs'), '   \n\t  \n', 'utf8');

    const plan = buildTestUnionPlan({
      winnerWorktreePath: winnerWt,
      winnerId: 'a',
      loserTestEntries: [
        { fromContenderId: 'b', worktreePath: loserWt, relPath: 'test/api.test.mjs' },
        { fromContenderId: 'b', worktreePath: loserWt, relPath: 'test/empty.test.mjs' },
        { fromContenderId: 'b', worktreePath: loserWt, relPath: '--bad-flag.test.mjs' },
        { fromContenderId: 'b', worktreePath: loserWt, relPath: 'test/api.test.mjs', sourceAbsPath: outsideTarget },
      ],
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.entries.length, 1);
    assert.equal(plan.entries[0].collided, true);
    assert.equal(plan.entries[0].targetRelPath, 'test/api.race-b.test.mjs');
    assert.ok(plan.skipped.some((s) => s.reason === 'empty_test_file'));
    assert.ok(plan.skipped.some((s) => s.reason === 'source_path_mismatch'));

    const applyRes = await applyTestUnionToWorktree({ winnerWorktreePath: winnerWt, plan, testTimeoutMs: 10_000 });
    assert.equal(applyRes.ok, true);
    assert.equal(fs.readFileSync(outsideTarget, 'utf8'), 'KEEP_SECRET_INTACT');
    assert.equal(fs.lstatSync(path.join(winnerWt, 'test', 'api.test.mjs')).isSymbolicLink(), true);

    // P1-7: stale race-1 handleRunCrossTest settling after switching to race-2 must NOT clobber race-2
    const dom = new JSDOM('<!doctype html><html data-ag-ux-lang="en"><body></body></html>', { url: 'http://localhost/' });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevCE = globalThis.CustomEvent;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.CustomEvent = dom.window.CustomEvent;
    try {
      let rejectRace1 = null;
      const mkSt = (id) => ({
        ok: true,
        race: { raceId: id, slug: id, repoRoot: '/tmp/r', baseBranch: 'main', prompt: id, status: 'active' },
        contenders: [
          { id: 'a', label: 'A', branch: `race/${id}-a`, worktreePath: `/tmp/r-wt/${id}-a`, worktreeExists: true, verificationState: 'passed', landEligibility: { canLand: true, reasons: [] } },
          { id: 'b', label: 'B', branch: `race/${id}-b`, worktreePath: `/tmp/r-wt/${id}-b`, worktreeExists: true, verificationState: 'passed', landEligibility: { canLand: true, reasons: [] } },
        ],
        summary: { totalContenders: 2 },
      });
      const arena = createForkRaceRuntime({
        rpcCall: async (action, payload) => {
          if (action === 'listRaces') return { ok: true, races: [mkSt('race_switch_01').race, mkSt('race_switch_02').race] };
          if (action === 'getRaceStatus') return mkSt(payload.raceId || 'race_switch_01');
          if (action === 'runRaceCrossTest') {
            if (payload.raceId === 'race_switch_01') {
              return new Promise((_, reject) => {
                rejectRace1 = () => reject(new Error('race1_stale_boom'));
              });
            }
            return new Promise(() => {}); // race_switch_02 stays running
          }
          return { ok: false };
        },
      });
      arena.open({ repoRoot: '/tmp/r', raceId: 'race_switch_01' });
      await new Promise((r) => setTimeout(r, 25));
      const host = dom.window.document.getElementById(FORK_RACE_MODAL_ID);
      host.querySelector('[data-agy-race-crosstest-btn="1"]').click();
      await new Promise((r) => setTimeout(r, 15));

      const switcher = host.querySelector('[data-agy-race-switcher="1"]');
      switcher.value = 'race_switch_02';
      switcher.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 25));
      host.querySelector('[data-agy-race-crosstest-btn="1"]').click();
      await new Promise((r) => setTimeout(r, 15));

      rejectRace1();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(host.querySelector('[data-agy-race-crosstest-btn="1"]').disabled, true, 'race-2 must stay running after stale race-1 rejects');
      assert.equal(host.textContent.includes('race1_stale_boom'), false, 'stale race-1 error must not leak into race-2');
      arena.dispose();
    } finally {
      globalThis.window = prevWin;
      globalThis.document = prevDoc;
      globalThis.CustomEvent = prevCE;
      dom.window.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
