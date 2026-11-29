import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

import { OWN_HOST_IDS } from '../studio/core/dom.mjs';
import {
  RACE_ACTIONS,
  bindRaceContenderCid,
  filterUntrackedFilesForSnapshot,
  getRaceStatus,
  handleRaceRpc,
  landRaceWinner,
  listRaces,
  prepareForkAndRace,
  pruneRace,
  sanitizeRaceSlug,
} from '../studio/daemon/race-service.mjs';
import { FORK_RACE_MODAL_ID, createForkRaceRuntime } from '../studio/modules/fork-race.mjs';
import {
  createHandoffLaunchHelper,
  matchModelOptionByHint,
  trySwitchModelFailSoft,
} from '../user/src/modules/projects/handoff-launch.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const realpathNative = fs.realpathSync.native || fs.realpathSync;

function mkTmp(prefix = 'agy-race-test-') {
  return realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function readTextLf(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createSandboxRepo(rootDir, name = 'demo-repo') {
  const repoDir = path.join(rootDir, name);
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
  git(repoDir, ['config', 'user.name', 'AGY Race Test']);
  git(repoDir, ['config', 'user.email', 'race-test@agy.local']);
  fs.writeFileSync(path.join(repoDir, 'app.mjs'), 'export const version = 1;\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo Repo\n', 'utf8');
  git(repoDir, ['add', 'app.mjs', 'README.md']);
  git(repoDir, ['commit', '-m', 'chore: initial commit']);
  return repoDir;
}

function writeTranscript(brainDir, cid, lines) {
  const logDir = path.join(brainDir, cid, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const content = `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
  fs.writeFileSync(path.join(logDir, 'transcript_full.jsonl'), content, 'utf8');
}

function makeHermeticOpts(tmp, repoDir, extra = {}) {
  const stateDir = path.join(tmp, 'state');
  const convWtDir = path.join(stateDir, 'conv-worktrees');
  const brainDir = path.join(tmp, 'brain');
  const conversationsDir = path.join(tmp, 'conversations');
  fs.mkdirSync(convWtDir, { recursive: true });
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(conversationsDir, { recursive: true });
  return {
    stateDir,
    convWtDir,
    brainDir,
    conversationsDir,
    authorizedDirs: [repoDir],
    allowUnregistered: false,
    ...extra,
  };
}

test('prepareForkAndRace snapshots dirty tracked/staged/untracked files losslessly with 0 source mutation, filters binaries/large/node_modules, caps long slugs, and strips CoT', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createSandboxRepo(tmp);
    const opts = makeHermeticOpts(tmp, repoDir);

    // Local governance file excluded via .git/info/exclude
    fs.writeFileSync(path.join(repoDir, 'AGENTS.md'), '# Local Rules\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, '.git', 'info', 'exclude'), '/AGENTS.md\n', 'utf8');

    // Dirty state in primary checkout:
    // 1. Modified tracked file
    fs.writeFileSync(path.join(repoDir, 'app.mjs'), 'export const version = 2;\n// wip edit\n', 'utf8');
    // 2. Staged new file
    fs.writeFileSync(path.join(repoDir, 'staged.mjs'), 'export const staged = true;\n', 'utf8');
    git(repoDir, ['add', 'staged.mjs']);
    // 3. Untracked safe text file
    fs.writeFileSync(path.join(repoDir, 'notes.txt'), 'draft helper notes\n', 'utf8');
    // 4. Untracked binary extension + NUL-byte file + oversized file (> 2 MiB) + nested node_modules file
    fs.writeFileSync(path.join(repoDir, 'preview.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    fs.writeFileSync(path.join(repoDir, 'raw.dat'), Buffer.from([0x61, 0x62, 0x00, 0x63]));
    fs.writeFileSync(path.join(repoDir, 'huge.txt'), 'x'.repeat(2 * 1024 * 1024 + 64), 'utf8');
    fs.mkdirSync(path.join(repoDir, 'sub', 'node_modules', 'demo-pkg'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'sub', 'node_modules', 'demo-pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');

    // Seed source conversation transcript containing CoT thinking that MUST NEVER leak
    const sourceCid = '11111111-1111-4111-8111-111111111111';
    writeTranscript(opts.brainDir, sourceCid, [
      {
        step_index: 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Refactor auth pipeline cleanly</USER_REQUEST>',
      },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        thinking: 'SECRET_COT_CHAIN_NEVER_LEAK_12345',
        rawThinking: 'SECRET_RAW_COT_NEVER_LEAK_67890',
        content: 'Visible architectural summary: keep middleware stateless.',
      },
    ]);

    // Capture exact source repo state before fork
    const headBefore = git(repoDir, ['rev-parse', 'HEAD']);
    const statusBefore = git(repoDir, ['status', '--porcelain']);
    const stashBefore = git(repoDir, ['stash', 'list']);

    // Long slug (> 48 chars) must be capped cleanly before -a/-b suffix so contenders never collide (P1.1)
    const longSlug = 'very-long-race-slug-that-exceeds-forty-eight-characters-significantly';
    const prep = await prepareForkAndRace(
      {
        repoRoot: repoDir,
        sourceWorktreePath: repoDir,
        sourceCid,
        prompt: 'Implement dual-strategy auth refactor and run tests',
        slug: longSlug,
        includeDirty: true,
        contenders: [
          { id: 'a', label: 'Neon High', modelHint: 'Gemini 4 Neon (High)' },
          { id: 'b', label: 'Opus High', modelHint: 'Claude Opus 5.5 (High)' },
        ],
      },
      opts
    );

    assert.equal(prep.ok, true, `prepareForkAndRace failed: ${JSON.stringify(prep)}`);
    assert.equal(prep.race.contenders.length, 2);
    assert.ok(prep.race.slug.length <= 40, `slug must be <= 40 chars, got ${prep.race.slug.length}`);
    assert.equal(prep.race.baselineIncludesSourceWip, true);
    assert.equal(prep.race.sourceIsPrimaryCheckout, true);
    assert.notEqual(prep.race.baselineSha, headBefore);

    // Source worktree MUST have ZERO mutations!
    assert.equal(git(repoDir, ['rev-parse', 'HEAD']), headBefore);
    assert.equal(git(repoDir, ['status', '--porcelain']), statusBefore);
    assert.equal(git(repoDir, ['stash', 'list']), stashBefore);
    assert.equal(readTextLf(path.join(repoDir, 'app.mjs')), 'export const version = 2;\n// wip edit\n');

    // Both contenders start clean, pinned to the exact same baseline commit, with safe dirty files cloned
    const [cA, cB] = prep.race.contenders;
    assert.notEqual(cA.worktreePath, cB.worktreePath);
    assert.equal(cA.branch, `race/${prep.race.slug}-a`);
    assert.equal(cB.branch, `race/${prep.race.slug}-b`);

    for (const c of [cA, cB]) {
      assert.equal(git(c.worktreePath, ['rev-parse', 'HEAD']), prep.race.baselineSha);
      assert.equal(git(c.worktreePath, ['status', '--porcelain']), '');
      assert.equal(readTextLf(path.join(c.worktreePath, 'app.mjs')), 'export const version = 2;\n// wip edit\n');
      assert.equal(readTextLf(path.join(c.worktreePath, 'staged.mjs')), 'export const staged = true;\n');
      assert.equal(readTextLf(path.join(c.worktreePath, 'notes.txt')), 'draft helper notes\n');
      // Filtered unsafe untracked files MUST NOT be copied into baseline
      assert.equal(fs.existsSync(path.join(c.worktreePath, 'preview.png')), false);
      assert.equal(fs.existsSync(path.join(c.worktreePath, 'raw.dat')), false);
      assert.equal(fs.existsSync(path.join(c.worktreePath, 'huge.txt')), false);
      // Zero CoT leakage in briefPrompt
      assert.equal(c.briefPrompt.includes('SECRET_COT_CHAIN_NEVER_LEAK_12345'), false);
      assert.equal(c.briefPrompt.includes('SECRET_RAW_COT_NEVER_LEAK_67890'), false);
      assert.ok(c.briefPrompt.includes('Visible architectural summary'));
      assert.ok(c.briefPrompt.includes(c.worktreePath));
      assert.ok(c.briefPrompt.includes(c.branch));
    }

    const skippedReasons = new Map(prep.race.dirtySnapshot.skippedFiles.map((s) => [s.path, s.reason]));
    assert.equal(skippedReasons.get('preview.png'), 'binary_file');
    assert.equal(skippedReasons.get('raw.dat'), 'binary_file');
    assert.equal(skippedReasons.get('huge.txt'), 'file_too_large');
    assert.equal(skippedReasons.get('sub/node_modules/demo-pkg/index.js'), 'excluded_directory');

    // Also verify untracked-only dirty source (where `git stash create` returns empty string, P1.2)
    const repoUntrackedOnly = createSandboxRepo(tmp, 'untracked-only-repo');
    const optsU = makeHermeticOpts(tmp, repoUntrackedOnly);
    fs.writeFileSync(path.join(repoUntrackedOnly, 'brand-new.mjs'), 'export const fresh = 1;\n', 'utf8');
    const statusUBefore = git(repoUntrackedOnly, ['status', '--porcelain']);
    const prepU = await prepareForkAndRace(
      { repoRoot: repoUntrackedOnly, prompt: 'Untracked-only snapshot', slug: 'untracked-only', includeDirty: true },
      optsU
    );
    assert.equal(prepU.ok, true);
    assert.equal(prepU.race.baselineIncludesSourceWip, true);
    assert.equal(prepU.race.dirtySnapshot.hadTrackedDirty, false);
    assert.equal(prepU.race.dirtySnapshot.untrackedCopiedCount, 1);
    assert.equal(git(repoUntrackedOnly, ['status', '--porcelain']), statusUBefore);
    assert.equal(readTextLf(path.join(prepU.race.contenders[0].worktreePath, 'brand-new.mjs')), 'export const fresh = 1;\n');
    assert.equal(git(prepU.race.contenders[0].worktreePath, ['status', '--porcelain']), '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('getRaceStatus aggregates side-by-side ReceiptV1 evidence, landRaceWinner preserves all worktrees on conflict/CAS error, and prunes losers ONLY after winner lands cleanly', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createSandboxRepo(tmp);
    const opts = makeHermeticOpts(tmp, repoDir);

    const prep = await prepareForkAndRace(
      {
        repoRoot: repoDir,
        prompt: 'Add feature module with tests',
        slug: 'feat-compare',
        includeDirty: false,
      },
      opts
    );
    assert.equal(prep.ok, true);
    const raceId = prep.race.raceId;
    const [cA, cB] = prep.race.contenders;

    const cidA = '22222222-2222-4222-8222-222222222222';
    const cidB = '33333333-3333-4333-8333-333333333333';

    const bindA = await bindRaceContenderCid({ raceId, contenderId: 'a', cid: cidA }, opts);
    const bindB = await bindRaceContenderCid({ raceId, contenderId: 'b', cid: cidB }, opts);
    assert.equal(bindA.ok, true);
    assert.equal(bindA.pinnedWorktree, true);
    assert.equal(bindB.ok, true);

    // P2.1: Idempotent same-CID bind succeeds, while rebinding or cross-contender CID reuse is rejected
    const bindAIdem = await bindRaceContenderCid({ raceId, contenderId: 'a', cid: cidA }, opts);
    assert.equal(bindAIdem.ok, true);
    assert.equal(bindAIdem.idempotent, true);
    const rebindA = await bindRaceContenderCid(
      { raceId, contenderId: 'a', cid: '44444444-4444-4444-8444-444444444444' },
      opts
    );
    assert.equal(rebindA.ok, false);
    assert.equal(rebindA.error, 'contender_already_bound');
    const prepDup = await prepareForkAndRace(
      { repoRoot: repoDir, prompt: 'Second race for CID uniqueness check', slug: 'cid-dup-check', includeDirty: false },
      opts
    );
    assert.equal(prepDup.ok, true);
    const dupCidBind = await bindRaceContenderCid({ raceId: prepDup.race.raceId, contenderId: 'a', cid: cidA }, opts);
    assert.equal(dupCidBind.ok, false);
    assert.equal(dupCidBind.error, 'cid_already_bound');
    await pruneRace({ raceId: prepDup.race.raceId, force: true }, opts);

    // Contender A: clean commit + passing test in transcript
    fs.writeFileSync(path.join(cA.worktreePath, 'winner-mod.mjs'), 'export const win = 42;\n', 'utf8');
    git(cA.worktreePath, ['add', 'winner-mod.mjs']);
    git(cA.worktreePath, ['commit', '-m', 'feat: contender A solution']);
    const headA = git(cA.worktreePath, ['rev-parse', 'HEAD']);

    writeTranscript(opts.brainDir, cidA, [
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        created_at: '2026-11-29T10:00:00Z',
        tool_calls: [{ name: 'write_file', args: { Path: path.join(cA.worktreePath, 'winner-mod.mjs') } }],
      },
      {
        step_index: 2,
        type: 'GENERIC',
        source: 'MODEL',
        status: 'DONE',
        created_at: '2026-11-29T10:00:01Z',
        content: 'Created At: 2026-11-29T10:00:01Z\nCompleted At: 2026-11-29T10:00:02Z\nWrote ok',
      },
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        created_at: '2026-11-29T10:01:00Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', Cwd: cA.worktreePath } }],
      },
      {
        step_index: 4,
        type: 'GENERIC',
        source: 'MODEL',
        status: 'DONE',
        created_at: '2026-11-29T10:01:01Z',
        content: 'Created At: 2026-11-29T10:01:01Z\nCompleted At: 2026-11-29T10:01:05Z\nCommand exited with code 0.\n\nAll tests passed',
      },
    ]);

    // Contender B: clean commit + failing test in transcript
    fs.writeFileSync(path.join(cB.worktreePath, 'loser-mod.mjs'), 'export const win = -1;\n', 'utf8');
    git(cB.worktreePath, ['add', 'loser-mod.mjs']);
    git(cB.worktreePath, ['commit', '-m', 'feat: contender B attempt']);

    writeTranscript(opts.brainDir, cidB, [
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        status: 'DONE',
        created_at: '2026-11-29T10:01:00Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', Cwd: cB.worktreePath } }],
      },
      {
        step_index: 2,
        type: 'GENERIC',
        source: 'MODEL',
        status: 'DONE',
        created_at: '2026-11-29T10:01:01Z',
        content: 'Created At: 2026-11-29T10:01:01Z\nCompleted At: 2026-11-29T10:01:05Z\nCommand exited with code 1.\n\nAssertionError',
      },
    ]);

    const listed = await listRaces({ repoRoot: repoDir }, opts);
    assert.equal(listed.ok, true);
    assert.equal(listed.races.length, 1);
    assert.equal(listed.races[0].raceId, raceId);

    const status = await getRaceStatus({ raceId, repoRoot: repoDir, force: true }, opts);
    assert.equal(status.ok, true);
    assert.equal(status.contenders.length, 2);
    const viewA = status.contenders.find((c) => c.id === 'a');
    const viewB = status.contenders.find((c) => c.id === 'b');
    assert.equal(viewA.verificationState, 'passed');
    assert.equal(viewA.headSha, headA);
    assert.equal(viewA.landEligibility.canLand, true);
    assert.equal(viewB.verificationState, 'failed');
    assert.equal(status.summary.recommendedWinnerId, 'a');

    // 1. Failure path: wrong expectedHeadSha -> MUST NOT prune any contender!
    const badShaRes = await landRaceWinner(
      { raceId, winnerId: 'a', mode: 'squash', pruneLosers: true, expectedHeadSha: '0'.repeat(40) },
      opts
    );
    assert.equal(badShaRes.ok, false);
    assert.equal(badShaRes.error, 'head_sha_mismatch');
    assert.equal(fs.existsSync(cA.worktreePath), true, 'Winner worktree preserved on CAS mismatch');
    assert.equal(fs.existsSync(cB.worktreePath), true, 'Loser worktree preserved on CAS mismatch');

    // 2. Failure path: merge conflict on main -> MUST NOT prune any contender!
    fs.writeFileSync(path.join(repoDir, 'winner-mod.mjs'), 'export const win = 999;\n', 'utf8');
    git(repoDir, ['add', 'winner-mod.mjs']);
    git(repoDir, ['commit', '-m', 'chore: conflicting commit on main']);
    const conflictRes = await landRaceWinner(
      { raceId, winnerId: 'a', mode: 'squash', pruneLosers: true, expectedHeadSha: headA },
      opts
    );
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.error, 'merge_conflict');
    assert.equal(fs.existsSync(cA.worktreePath), true, 'Winner worktree preserved on conflict');
    assert.equal(fs.existsSync(cB.worktreePath), true, 'Loser worktree preserved on conflict');
    const afterConflictStatus = await getRaceStatus({ raceId, repoRoot: repoDir, force: true }, opts);
    assert.equal(afterConflictStatus.race.status, 'active');

    // Revert conflicting commit on main so winner landing succeeds
    git(repoDir, ['reset', '--hard', 'HEAD~1']);

    // 3. Streaming-loser guard: when bgStatesFn reports loser B is streaming, keep loser B safely
    const streamingOpts = {
      ...opts,
      bgStatesFn: ({ cascadeIds }) => ({
        ok: true,
        states: Object.fromEntries(cascadeIds.map((id) => [id, { kind: 'command', count: id === cidB ? 1 : 0 }])),
      }),
    };
    const landOkRes = await landRaceWinner(
      {
        raceId,
        winnerId: 'a',
        mode: 'squash',
        commitMessage: 'feat: land contender A winner',
        pruneLosers: true,
        forcePruneLosers: false,
        expectedHeadSha: headA,
      },
      streamingOpts
    );
    assert.equal(landOkRes.ok, true, `landRaceWinner failed: ${JSON.stringify(landOkRes)}`);
    assert.equal(readTextLf(path.join(repoDir, 'winner-mod.mjs')), 'export const win = 42;\n');
    assert.equal(fs.existsSync(cA.worktreePath), false, 'Winner worktree removed after land');
    assert.equal(landOkRes.losersKept.length, 1);
    assert.equal(landOkRes.losersKept[0].reason, 'contender_still_running');
    assert.equal(fs.existsSync(cB.worktreePath), true, 'Streaming loser worktree preserved');

    // Once loser B finishes streaming, explicit pruneRace({ force: true }) removes it cleanly
    const pruneDone = await pruneRace({ raceId, force: true }, opts);
    assert.equal(pruneDone.ok, true);
    assert.equal(fs.existsSync(cB.worktreePath), false);
    assert.equal(git(repoDir, ['branch', '--list', cB.branch]), '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('landRaceWinner automatically prunes clean unmerged loser on success, while pruneRace protects dirty/unmerged worktrees unless force=true and blocks tampered races.json paths', async () => {
  const tmp = mkTmp();
  try {
    const repoDir = createSandboxRepo(tmp);
    const opts = makeHermeticOpts(tmp, repoDir);

    // Race 1: clean winner + clean unmerged loser -> both pruned cleanly on landRaceWinner
    const prep1 = await prepareForkAndRace(
      { repoRoot: repoDir, prompt: 'Clean winner and clean loser', slug: 'clean-land', includeDirty: false },
      opts
    );
    assert.equal(prep1.ok, true);
    const [w1, l1] = prep1.race.contenders;
    fs.writeFileSync(path.join(w1.worktreePath, 'w1.txt'), 'winner\n', 'utf8');
    git(w1.worktreePath, ['add', 'w1.txt']);
    git(w1.worktreePath, ['commit', '-m', 'feat: w1']);
    fs.writeFileSync(path.join(l1.worktreePath, 'l1.txt'), 'loser\n', 'utf8');
    git(l1.worktreePath, ['add', 'l1.txt']);
    git(l1.worktreePath, ['commit', '-m', 'feat: l1']);

    const landed1 = await landRaceWinner(
      { raceId: prep1.race.raceId, winnerId: 'a', mode: 'merge', pruneLosers: true },
      opts
    );
    assert.equal(landed1.ok, true);
    assert.equal(landed1.losersCleaned.length, 1);
    assert.equal(landed1.losersCleaned[0].branchDeleted, true);
    assert.equal(fs.existsSync(l1.worktreePath), false);
    assert.equal(git(repoDir, ['branch', '--list', l1.branch]), '');

    // Race 2: dirty contender A + untouched contender B -> pruneRace(force=false) prunes B, protects A
    const prep2 = await prepareForkAndRace(
      { repoRoot: repoDir, prompt: 'Test prune protection', slug: 'prune-guard', includeDirty: false },
      opts
    );
    assert.equal(prep2.ok, true);
    const [p2A, p2B] = prep2.race.contenders;
    fs.writeFileSync(path.join(p2A.worktreePath, 'uncommitted.txt'), 'dirty wip\n', 'utf8');

    const safePrune = await pruneRace({ raceId: prep2.race.raceId, force: false }, opts);
    assert.equal(safePrune.ok, false);
    assert.equal(safePrune.error, 'protected_worktrees_remaining');
    assert.equal(safePrune.requiresForce, true);
    assert.equal(fs.existsSync(p2B.worktreePath), false, 'Untouched clean contender pruned without force');
    assert.equal(fs.existsSync(p2A.worktreePath), true, 'Dirty contender protected when force=false');

    const forcedPrune = await pruneRace({ raceId: prep2.race.raceId, force: true }, opts);
    assert.equal(forcedPrune.ok, true);
    assert.equal(fs.existsSync(p2A.worktreePath), false);

    // P1.1: Concurrent double-land CAS rejects second winner while first land is in progress
    const prep3 = await prepareForkAndRace(
      { repoRoot: repoDir, prompt: 'Double-land CAS race test', slug: 'double-land', includeDirty: false },
      opts
    );
    assert.equal(prep3.ok, true);
    let landCalls = 0;
    let releaseFirstLand = null;
    const firstLandGate = new Promise((resolve) => {
      releaseFirstLand = resolve;
    });
    const slowLandOpts = {
      ...opts,
      landWorktreeFn: async (payload) => {
        landCalls += 1;
        await firstLandGate;
        return {
          ok: true,
          mode: payload.mode,
          repoRoot: repoDir,
          worktreePath: payload.worktreePath,
          branch: payload.branch,
          baseBranch: 'main',
          landedSha: 'e'.repeat(40),
          landedShortSha: 'eeeeeee',
          worktreeRemoved: false,
          branchDeleted: false,
        };
      },
    };
    const pLandA = landRaceWinner({ raceId: prep3.race.raceId, winnerId: 'a', pruneLosers: false }, slowLandOpts);
    await new Promise((r) => setTimeout(r, 20));
    const resLandB = await landRaceWinner({ raceId: prep3.race.raceId, winnerId: 'b', pruneLosers: false }, slowLandOpts);
    assert.equal(resLandB.ok, false);
    assert.equal(resLandB.error, 'race_land_in_progress');
    assert.equal(landCalls, 1, 'Second concurrent land MUST NOT invoke landWorktreeFn');
    releaseFirstLand();
    const resLandA = await pLandA;
    assert.equal(resLandA.ok, true);
    const bindAfterLand = await bindRaceContenderCid(
      { raceId: prep3.race.raceId, contenderId: 'a', cid: '55555555-5555-4555-8555-555555555555' },
      opts
    );
    assert.equal(bindAfterLand.ok, false);
    assert.equal(bindAfterLand.error, 'race_not_active');
    await pruneRace({ raceId: prep3.race.raceId, force: true }, opts);

    // Tampered races.json entry targeting primary repo / main branch MUST be rejected
    const racesFile = path.join(opts.stateDir, 'races.json');
    const doc = JSON.parse(fs.readFileSync(racesFile, 'utf8'));
    doc.races.unshift({
      schema: 1,
      raceId: 'race_tampered_001',
      slug: 'tampered',
      repoRoot: repoDir,
      sourceWorktreePath: repoDir,
      sourceBranch: 'main',
      sourceHeadSha: git(repoDir, ['rev-parse', 'HEAD']),
      baselineSha: git(repoDir, ['rev-parse', 'HEAD']),
      baseBranch: 'main',
      prompt: 'evil',
      status: 'active',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      contenders: [
        { id: 'a', label: 'Evil', branch: 'main', worktreePath: repoDir, cid: '', status: 'prepared' },
      ],
    });
    fs.writeFileSync(racesFile, JSON.stringify(doc, null, 2), 'utf8');

    const tamperedPrune = await pruneRace({ raceId: 'race_tampered_001', force: true }, opts);
    assert.equal(tamperedPrune.ok, false);
    assert.equal(tamperedPrune.keptContenders[0].reason, 'unsafe_race_branch');
    assert.equal(fs.existsSync(repoDir), true, 'Primary repository MUST stay untouched');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('launchRaceContendersSerial enforces input lock, I10 fail-soft model switch, delayed model restore, and anti-CID-theft abort', async () => {
  let currentModel = { label: 'Gemini 4 Carbon (High)', value: 10, modelId: 'gemini-4-carbon-high' };
  const modelOptions = [
    currentModel,
    { label: 'Gemini 4 Neon (High)', value: 20, modelId: 'gemini-4-neon-high' },
    { label: 'Claude Opus 5.5 (High)', value: 30, modelId: 'claude-opus-5-5-high' },
  ];
  const modelHistory = [];
  const modelApi = {
    discoverModelSelectorApi: () => ({
      modelOptions,
      selectedModel: currentModel,
      setSelectedModel: (opt) => {
        currentModel = opt;
        modelHistory.push(opt.label);
      },
    }),
    applyModelSelectionOption: (api, opt) => {
      api.setSelectedModel(opt);
    },
  };

  // Pure model matcher & fail-soft verification
  assert.equal(matchModelOptionByHint(modelApi.discoverModelSelectorApi(), 'Neon')?.opt?.modelId, 'gemini-4-neon-high');
  assert.equal(matchModelOptionByHint(modelApi.discoverModelSelectorApi(), 'opus high')?.opt?.modelId, 'claude-opus-5-5-high');
  const failSoftMissing = await trySwitchModelFailSoft('NonExistentModel 99', { modelApi, verifyWaitMs: 5 });
  assert.equal(failSoftMissing.ok, false);
  assert.equal(failSoftMissing.status, 'manual_required');
  assert.equal(failSoftMissing.reason, 'model_not_found');

  // Serial launcher test with exclusive lock + fail-soft fallback + model restore after final CID
  const summaries = { 'cid-existing': { title: 'Old chat' } };
  let routePath = '/c/cid-existing';
  const submittedModels = [];
  const boundCalls = [];
  let launchCounter = 0;

  const store = {
    getState: () => ({
      trajectorySummaries: { summaries },
      newConvoResourceSelector: {
        isMagicWorkspaceSelected: false,
        isPseudoProjectSelected: false,
        lastSelectedProjectId: 'proj-1',
      },
    }),
  };
  const bindings = {
    router: {
      state: { location: { get pathname() { return routePath; } } },
    },
  };

  const helper = createHandoffLaunchHelper({
    rtState: { disposed: false },
    hooks: {},
    modelApi,
    activeReactFiber: () => null,
    getActiveCascadeId: () => 'cid-existing',
    decodeFileUriToPath: (u) => u,
    resolveProjectsStoreAndBindings: () => ({ store, bindings }),
    collectNativeProjects: () => [{ id: 'proj-1', name: 'Demo', dirPath: '/tmp/demo' }],
    openConversationFromProject: (cid) => {
      routePath = `/c/${cid}`;
    },
    startNewChatInProject: (_proj, _prompt, _m, _media, _rb, launchOpts) => {
      (async () => {
        if (typeof launchOpts?.beforeSubmit === 'function') {
          await launchOpts.beforeSubmit();
        }
        const scope = launchOpts?.scopeGuard?.();
        if (scope && scope.ok === false) {
          launchOpts?.onOutcome?.({ phase: 'scope_mismatch', error: scope.reason });
          return;
        }
        launchCounter += 1;
        submittedModels.push(currentModel.label);
        launchOpts?.onOutcome?.({ phase: 'submitted' });
        const nextId = `cid-race-${launchCounter}`;
        setTimeout(() => {
          summaries[nextId] = { title: `Contender ${launchCounter}` };
          routePath = `/c/${nextId}`;
        }, 25);
      })();
    },
  });

  const p1 = helper.launchRaceContendersSerial({
    raceId: 'race_serial_001',
    projectId: 'proj-1',
    repoRoot: '/tmp/demo',
    contenders: [
      { id: 'a', label: 'A', modelHint: 'Neon', briefPrompt: 'Brief A', branch: 'race/demo-a' },
      { id: 'b', label: 'B', modelHint: 'MissingModelX', briefPrompt: 'Brief B', branch: 'race/demo-b' },
    ],
    bindContenderCid: async (payload) => {
      boundCalls.push(payload);
      return { ok: true };
    },
    postconditionTimeoutMs: 400,
    pollIntervalMs: 15,
    betweenLaunchDelayMs: 10,
    verifyModelWaitMs: 5,
  });

  // Concurrent call MUST be rejected immediately by the exclusive input lock
  assert.equal(helper.isRaceLaunchInFlight(), true);
  const concurrentRes = await helper.launchRaceContendersSerial({
    raceId: 'race_serial_002',
    projectId: 'proj-1',
    contenders: [{ id: 'a', label: 'A', briefPrompt: 'Brief A' }],
  });
  assert.equal(concurrentRes.ok, false);
  assert.equal(concurrentRes.error, 'race_launch_in_progress');

  const res1 = await p1;
  assert.equal(helper.isRaceLaunchInFlight(), false);
  assert.equal(res1.ok, true);
  assert.deepEqual(
    boundCalls.map((b) => [b.contenderId, b.cid]),
    [
      ['a', 'cid-race-1'],
      ['b', 'cid-race-2'],
    ]
  );
  assert.equal(submittedModels[0], 'Gemini 4 Neon (High)');
  assert.equal(res1.manualModelWarnings.length, 1);
  assert.equal(res1.manualModelWarnings[0].contenderId, 'b');
  // Original default model restored AFTER final contender settled
  assert.equal(currentModel.label, 'Gemini 4 Carbon (High)');

  // P1.2: Contender A switches to Neon, Contender B has NO modelHint -> B must reset to original default (Carbon), NOT inherit Neon!
  submittedModels.length = 0;
  const resLeakCheck = await helper.launchRaceContendersSerial({
    raceId: 'race_model_isolation_001',
    projectId: 'proj-1',
    repoRoot: '/tmp/demo',
    contenders: [
      { id: 'a', label: 'A', modelHint: 'Neon', briefPrompt: 'Brief A', branch: 'race/iso-a' },
      { id: 'b', label: 'B', modelHint: '', briefPrompt: 'Brief B', branch: 'race/iso-b' },
    ],
    bindContenderCid: async () => ({ ok: true }),
    postconditionTimeoutMs: 400,
    pollIntervalMs: 15,
    betweenLaunchDelayMs: 10,
    verifyModelWaitMs: 5,
  });
  assert.equal(resLeakCheck.ok, true);
  assert.deepEqual(submittedModels, ['Gemini 4 Neon (High)', 'Gemini 4 Carbon (High)']);
  assert.equal(resLeakCheck.results[1].modelSwitch.restoredDefault, true);
  assert.equal(currentModel.label, 'Gemini 4 Carbon (High)');

  // Anti-CID-theft (P1.5): if Contender A times out as `uncertain`, Contender B MUST be aborted!
  const helperUncertain = createHandoffLaunchHelper({
    rtState: { disposed: false },
    hooks: {},
    modelApi,
    activeReactFiber: () => null,
    getActiveCascadeId: () => 'cid-existing',
    decodeFileUriToPath: (u) => u,
    resolveProjectsStoreAndBindings: () => ({ store, bindings }),
    collectNativeProjects: () => [{ id: 'proj-1', name: 'Demo', dirPath: '/tmp/demo' }],
    openConversationFromProject: () => {},
    startNewChatInProject: (_proj, _prompt, _m, _media, _rb, launchOpts) => {
      launchOpts?.onOutcome?.({ phase: 'submitted' });
      // Never emit new summary -> A times out as uncertain
    },
  });
  const uncertainRes = await helperUncertain.launchRaceContendersSerial({
    raceId: 'race_uncertain_001',
    projectId: 'proj-1',
    repoRoot: '/tmp/demo',
    contenders: [
      { id: 'a', label: 'A', briefPrompt: 'Brief A' },
      { id: 'b', label: 'B', briefPrompt: 'Brief B' },
    ],
    postconditionTimeoutMs: 50,
    pollIntervalMs: 15,
  });
  assert.equal(uncertainRes.ok, false);
  assert.equal(uncertainRes.results[0].status, 'uncertain');
  assert.equal(uncertainRes.results[1].status, 'skipped_after_prior_failure');
});

test('Desktop-only RPC isolation, Windows path filter safety, Pure-DOM/zero-:has() invariants, and JSDOM Race Arena flow', async () => {
  // 1. Desktop-only RPC registration vs zero Remote exposure (RACE_ACTIONS ∩ remote === ∅)
  const overviewSrc = fs.readFileSync(path.join(REPO_ROOT, 'core', 'daemon', 'overview-skills.mjs'), 'utf8');
  for (const act of RACE_ACTIONS) {
    assert.ok(overviewSrc.includes(`'${act}'`), `overview-skills.mjs must register ${act}`);
  }
  const remoteFiles = [
    path.join(REPO_ROOT, 'core', 'daemon', 'remote-bridge.mjs'),
    path.join(REPO_ROOT, 'core', 'daemon', 'remote', 'studio-bridge.mjs'),
    path.join(REPO_ROOT, 'remote', 'gateway', 'ws-server.mjs'),
    path.join(REPO_ROOT, 'remote', 'pwa', 'src', 'ws-client.mjs'),
  ];
  for (const rf of remoteFiles) {
    const body = fs.readFileSync(rf, 'utf8');
    for (const act of RACE_ACTIONS) {
      assert.equal(body.includes(act), false, `${path.relative(REPO_ROOT, rf)} must NEVER expose desktop-only ${act}`);
    }
  }

  const badRpc = await handleRaceRpc('unknownRaceAction', {});
  assert.equal(badRpc.ok, false);
  const badSlug = sanitizeRaceSlug('../escape');
  assert.equal(badSlug.ok, false);

  // 2. Windows/POSIX path containment filter checks
  const tmpWin = mkTmp('agy-win-filter-');
  try {
    fs.mkdirSync(path.join(tmpWin, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpWin, 'src', 'ok.mjs'), 'export const x = 1;\n', 'utf8');
    const filtered = filterUntrackedFilesForSnapshot(tmpWin, [
      'src\\ok.mjs',
      'C:\\Windows\\System32\\cmd.exe',
      '..\\outside.txt',
      'node_modules\\pkg\\a.js',
      '.git\\config',
    ]);
    assert.deepEqual(
      filtered.accepted.map((a) => a.rel),
      ['src/ok.mjs']
    );
    assert.equal(filtered.skipped.length, 4);
  } finally {
    fs.rmSync(tmpWin, { recursive: true, force: true });
  }

  // 3. Static Pure-DOM / zero-:has() / MagaKernel / OWN_HOST_IDS invariants
  const raceCss = fs.readFileSync(path.join(REPO_ROOT, 'studio', 'styles', 'fork-race.css'), 'utf8');
  const raceModSrc = fs.readFileSync(path.join(REPO_ROOT, 'studio', 'modules', 'fork-race.mjs'), 'utf8');
  assert.equal(raceCss.includes(':has('), false, 'fork-race.css must contain zero :has()');
  assert.equal(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(raceModSrc), false, 'fork-race.mjs must be Pure DOM');
  assert.equal(/\bstyle\s*=/.test(raceModSrc), false, 'fork-race.mjs must have zero inline style=');
  assert.equal(raceModSrc.includes('new MutationObserver'), false, 'fork-race.mjs must not create its own MutationObserver');
  assert.equal(OWN_HOST_IDS.has(FORK_RACE_MODAL_ID), true, 'OWN_HOST_IDS must include agy-fork-race-modal');

  // 4. JSDOM Arena side-by-side comparison + inline winner confirmation flow
  const dom = new JSDOM('<!doctype html><html data-ag-ux-lang="zh"><body></body></html>', { url: 'http://localhost/' });
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevCE = globalThis.CustomEvent;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CustomEvent = dom.window.CustomEvent;

  try {
    const rpcCalls = [];
    const mockStatus = {
      ok: true,
      race: {
        raceId: 'race_ui_001',
        slug: 'auth-race',
        repoRoot: '/tmp/repo',
        baseBranch: 'main',
        prompt: 'Refactor auth middleware cleanly',
        status: 'active',
        winnerId: null,
        baselineIncludesSourceWip: false,
        sourceIsPrimaryCheckout: true,
      },
      contenders: [
        {
          id: 'a',
          label: '方案 A · Neon',
          modelHint: 'Gemini 4 Neon (High)',
          branch: 'race/auth-race-a',
          worktreePath: '/tmp/repo-wt/auth-race-a',
          cid: 'cid-a',
          runtimeStatus: 'ready',
          elapsedMs: 42000,
          worktreeExists: true,
          verificationState: 'passed',
          commandStats: { testRuns: 1, passedTests: 1, lastTestCommand: 'npm test' },
          diffStat: { filesChanged: 2, added: 38, deleted: 5 },
          dirtyCount: 0,
          ahead: 1,
          cost: { available: true, self: { totalTokens: 18000, sessionCacheRate: 82 } },
          reviewVerdict: { status: 'approved' },
          headSha: 'a'.repeat(40),
          headShortSha: 'aaaaaaa',
          landEligibility: { canLand: true, reasons: [], recommendedMode: 'merge', hasPreCommitMainGuard: true },
        },
        {
          id: 'b',
          label: '方案 B · Opus',
          modelHint: 'Claude Opus 5.5 (High)',
          branch: 'race/auth-race-b',
          worktreePath: '/tmp/repo-wt/auth-race-b',
          cid: 'cid-b',
          runtimeStatus: 'needs_attention',
          elapsedMs: 55000,
          worktreeExists: true,
          verificationState: 'failed',
          commandStats: { testRuns: 1, passedTests: 0, lastTestCommand: 'npm test' },
          diffStat: { filesChanged: 3, added: 60, deleted: 12 },
          dirtyCount: 0,
          ahead: 1,
          cost: { available: true, self: { totalTokens: 29000, sessionCacheRate: 70 } },
          reviewVerdict: { status: 'none' },
          headSha: 'b'.repeat(40),
          headShortSha: 'bbbbbbb',
          landEligibility: { canLand: true, reasons: [], recommendedMode: 'merge', hasPreCommitMainGuard: true },
        },
      ],
      summary: { totalContenders: 2, boundCount: 2, passedCount: 1, canLandCount: 2, recommendedWinnerId: 'a' },
    };

    const arena = createForkRaceRuntime({
      rpcCall: async (action, payload) => {
        rpcCalls.push({ action, payload });
        if (action === 'listRaces') return { ok: true, races: [mockStatus.race] };
        if (action === 'getRaceStatus') return mockStatus;
        if (action === 'landRaceWinner') {
          mockStatus.race.status = 'landed';
          mockStatus.race.winnerId = payload.winnerId;
          return {
            ok: true,
            raceId: payload.raceId,
            winnerId: payload.winnerId,
            landResult: { ok: true, baseBranch: 'main', landedShortSha: 'ccccccc', mode: payload.mode },
            losersCleaned: [{ contenderId: 'b', removed: true, branchDeleted: true }],
            losersKept: [],
          };
        }
        return { ok: false };
      },
    });

    assert.equal(typeof dom.window.__agyOpenForkRace, 'function');
    dom.window.__agyOpenForkRace({ repoRoot: '/tmp/repo', raceId: 'race_ui_001' });
    await new Promise((r) => setTimeout(r, 25));

    const host = dom.window.document.getElementById(FORK_RACE_MODAL_ID);
    assert.ok(host);
    assert.equal(host.getAttribute('data-maga-own'), '1');
    assert.equal(host.getAttribute('data-open'), 'true');
    assert.equal(host.querySelectorAll('.agy-race-card').length, 2);
    assert.ok(host.textContent.includes('测试通过'));
    assert.ok(host.textContent.includes('测试失败'));

    // Clicking "Select Winner & Land..." opens inline confirm panel without calling landRaceWinner yet
    host.querySelector('[data-agy-race-select-winner="a"]').click();
    assert.equal(rpcCalls.some((c) => c.action === 'landRaceWinner'), false);
    const confirmPanel = host.querySelector('[data-agy-race-confirm]');
    assert.ok(confirmPanel);
    assert.ok(confirmPanel.textContent.includes('+38 / -5'));

    // Confirm triggers landRaceWinner with pinned expectedHeadSha
    confirmPanel.querySelector('[data-agy-race-land-exec]').click();
    await new Promise((r) => setTimeout(r, 25));
    const landCall = rpcCalls.find((c) => c.action === 'landRaceWinner');
    assert.ok(landCall);
    assert.equal(landCall.payload.winnerId, 'a');
    assert.equal(landCall.payload.expectedHeadSha, 'a'.repeat(40));
    assert.equal(landCall.payload.pruneLosers, true);
    assert.ok(host.querySelector('[data-agy-race-landed]'));

    arena.dispose();
    assert.equal(dom.window.document.getElementById(FORK_RACE_MODAL_ID), null);
    assert.equal(dom.window.__agyOpenForkRace, null);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.CustomEvent = prevCE;
    dom.window.close();
  }
});

test('Fork & Race modal blocks drag-out backdrop close and handoff-launch treats post-scope timeout as uncertain without rollback', async () => {
  const dom = new JSDOM('<!doctype html><html data-ag-ux-lang="zh-CN"><body></body></html>', {
    url: 'http://127.0.0.1/',
  });
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevCE = globalThis.CustomEvent;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CustomEvent = dom.window.CustomEvent;

  try {
    const arena = createForkRaceRuntime({
      rpcCall: async (action) => {
        if (action === 'listRaces') return { ok: true, races: [] };
        return { ok: false };
      },
    });
    arena.open({ repoRoot: '/tmp/repo', mode: 'new' });
    await new Promise((r) => setTimeout(r, 20));

    const host = dom.window.document.getElementById(FORK_RACE_MODAL_ID);
    const backdrop = host.querySelector('.agy-race-backdrop');
    const dialog = host.querySelector('.agy-race-dialog');
    assert.ok(backdrop && dialog);

    // Drag-out from dialog onto backdrop must NOT close the modal
    dialog.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    backdrop.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(dom.window.__agyForkRace.isOpen(), true, 'drag-out from race dialog to backdrop must not close arena');

    // Direct backdrop click closes cleanly
    backdrop.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    backdrop.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    assert.equal(dom.window.__agyForkRace.isOpen(), false, 'direct backdrop click closes race arena');
    arena.dispose();

    // P2-4: launchHandoffConversation returns uncertain (skipping rollback) when navTimeoutMs fires after scopeGuard passed
    const rollbackCalls = [];
    const storeState = {
      newConvoResourceSelector: {
        isMagicWorkspaceSelected: false,
        isPseudoProjectSelected: false,
        lastSelectedProjectId: 'p1',
      },
      trajectorySummaries: { summaries: { 'orig-cid': { title: 'orig' } } },
    };
    const helper = createHandoffLaunchHelper({
      rtState: { disposed: false },
      resolveProjectsStoreAndBindings: () => ({
        store: { getState: () => storeState },
        bindings: { router: { state: { location: { pathname: '/c/orig-cid' } } } },
      }),
      collectNativeProjects: () => [{ id: 'p1', name: 'Demo', folderUris: ['file:///tmp/repo'] }],
      getActiveCascadeId: () => 'orig-cid',
      openConversationFromProject: (cid) => rollbackCalls.push(cid),
      startNewChatInProject: (_proj, _prompt, _m, _media, _rb, launchOpts) => {
        // Scope passes synchronously (simulating submit already started), but onOutcome never fires before timeout
        const sg = launchOpts.scopeGuard();
        assert.equal(sg.ok, true);
      },
      decodeFileUriToPath: (u) => String(u || '').replace(/^file:\/\//, ''),
      findInputContextOnBox: () => null,
      hooks: {},
    });

    const res = await helper.launchMilestoneHandoffChat({
      projectId: 'p1',
      repoRoot: '/tmp/repo-wt/race-a',
      prompt: 'race task prompt',
      expectedFromCid: 'orig-cid',
      navTimeoutMs: 120,
      skipRunningCheck: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'uncertain');
    assert.equal(res.phase, 'submit_timeout');
    assert.equal(rollbackCalls.length, 0, 'must not roll back to source after scopeGuard passed');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.CustomEvent = prevCE;
    dom.window.close();
  }
});
