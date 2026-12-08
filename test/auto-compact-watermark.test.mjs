import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const HERMETIC_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'maga-auto-compact-wm-test-'));
process.env.ANTI_CLAUDE_STATE_DIR = HERMETIC_STATE;
process.on('exit', () => {
  try {
    fs.rmSync(HERMETIC_STATE, { recursive: true, force: true });
  } catch {}
});

const { DEFAULT_STUDIO_PREFS } = await import('../core/daemon/prefs-bundle.mjs');
const {
  AUTO_COMPACT_LEASE_TTL_MS,
  AUTO_COMPACT_SETTLE_GRACE_MS,
  AUTO_COMPACT_VERIFY_TIMEOUT_MS,
  AUTO_COMPACT_UNCONFIRMED_BACKOFF_MS,
  claimAutoCompactRequest,
  commitAutoCompactRequest,
  writeAutoCompactRequest,
  readAutoCompactRequest,
  readCompletedCheckpointWatermark,
  readValidCheckpointCount,
  verifyCommittedCompaction,
} = await import('../studio/daemon/auto-compact-service.mjs');
const { sweepAutoCompactRequests } = await import('../studio/daemon/auto-compact-runner.mjs');

function createFixtureDb(conversationsDir, cid, { steps = [] } = {}) {
  fs.mkdirSync(conversationsDir, { recursive: true });
  const dbPath = path.join(conversationsDir, `${cid}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE steps (
      idx INTEGER PRIMARY KEY,
      step_type INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 0,
      step_payload BLOB
    );
    CREATE TABLE gen_metadata (
      idx INTEGER PRIMARY KEY,
      data BLOB
    );
    CREATE TABLE trajectory_metadata_blob (
      id TEXT PRIMARY KEY DEFAULT 'main',
      data BLOB
    );
  `);
  const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, ?, ?)');
  for (const s of steps) {
    insStep.run(s.idx, s.step_type, s.status, s.step_payload || null);
  }
  db.close();
  return dbPath;
}

function makeTempDirs(prefix = 'ac-wm-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = path.join(root, 'state');
  const pluginsDir = path.join(root, 'plugins');
  const pluginDataDir = path.join(root, 'plugin-data');
  const requestsDir = path.join(stateDir, 'auto-compact-requests');
  const conversationsDir = path.join(root, 'conversations');
  const userConfigFile = path.join(stateDir, 'user', 'config.json');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(pluginDataDir, { recursive: true });
  fs.mkdirSync(requestsDir, { recursive: true });
  fs.mkdirSync(conversationsDir, { recursive: true });
  return {
    root,
    stateDir,
    pluginsDir,
    pluginDataDir,
    requestsDir,
    conversationsDir,
    userConfigFile,
    studioPrefsFile: path.join(stateDir, 'studio-prefs.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('readCompletedCheckpointWatermark handles absent, malformed, active, failed & idx=0 completed checkpoints', () => {
  const dirs = makeTempDirs('ac-wm-read-');
  try {
    const cidMissing = 'ffffffff-1111-4111-8111-111111111101';
    const cidNoSteps = 'ffffffff-1111-4111-8111-111111111102';
    const cidMissingCols = 'ffffffff-1111-4111-8111-111111111103';
    const cidCorrupt = 'ffffffff-1111-4111-8111-111111111104';
    const cidMixed = 'ffffffff-1111-4111-8111-111111111105';
    const cidIdxZero = 'ffffffff-1111-4111-8111-111111111106';

    assert.equal(readCompletedCheckpointWatermark(cidMissing, dirs), null);
    assert.equal(readCompletedCheckpointWatermark('../bad', dirs), null);

    // DB without steps table -> null
    const dbNoSteps = new DatabaseSync(path.join(dirs.conversationsDir, `${cidNoSteps}.db`));
    dbNoSteps.exec('CREATE TABLE other (id INTEGER PRIMARY KEY)');
    dbNoSteps.close();
    assert.equal(readCompletedCheckpointWatermark(cidNoSteps, dirs), null);

    // DB with steps table missing required cols -> null
    const dbMissingCols = new DatabaseSync(path.join(dirs.conversationsDir, `${cidMissingCols}.db`));
    dbMissingCols.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER)');
    dbMissingCols.close();
    assert.equal(readCompletedCheckpointWatermark(cidMissingCols, dirs), null);

    // Corrupt SQLite file -> -1
    fs.writeFileSync(path.join(dirs.conversationsDir, `${cidCorrupt}.db`), 'not a sqlite db');
    assert.equal(readCompletedCheckpointWatermark(cidCorrupt, dirs), -1);

    // Mixed checkpoint statuses: only step_type=23 AND status=3 count toward completed watermark
    createFixtureDb(dirs.conversationsDir, cidMixed, {
      steps: [
        { idx: 2, step_type: 23, status: 3 },
        { idx: 5, step_type: 23, status: 3 },
        { idx: 7, step_type: 23, status: 1 }, // pending
        { idx: 8, step_type: 23, status: 2 }, // running
        { idx: 9, step_type: 23, status: 4 }, // error
        { idx: 10, step_type: 15, status: 3 }, // planner (not checkpoint)
      ],
    });
    assert.deepEqual(readCompletedCheckpointWatermark(cidMixed, dirs), { count: 2, maxIdx: 5 });
    assert.equal(readValidCheckpointCount(cidMixed, dirs), 4); // backward compat: status 1..3

    // idx=0 completed checkpoint preserves maxIdx: 0 (not coerced to -1)
    createFixtureDb(dirs.conversationsDir, cidIdxZero, {
      steps: [{ idx: 0, step_type: 23, status: 3 }],
    });
    assert.deepEqual(readCompletedCheckpointWatermark(cidIdxZero, dirs), { count: 1, maxIdx: 0 });
  } finally {
    dirs.cleanup();
  }
});

test('claim-time checkpoint watermark fixes early-completion race, rejects active/failed checkpoints & verifies normal completion', async () => {
  const dirs = makeTempDirs('ac-wm-verify-');
  try {
    fs.writeFileSync(
      dirs.studioPrefsFile,
      JSON.stringify({
        ...DEFAULT_STUDIO_PREFS,
        autoCompactMode: 'auto',
        autoCompactHighWaterPct: 80,
      })
    );

    // 1. Race fix: claim captures watermark (idx=5) -> compaction completes EARLY (idx=8, status=3) BEFORE commit runs
    const cidRace = 'ffffffff-2222-4222-8222-222222222201';
    createFixtureDb(dirs.conversationsDir, cidRace, {
      steps: [
        { idx: 5, step_type: 23, status: 3 },
        { idx: 6, step_type: 15, status: 3 },
      ],
    });
    const tRace = 40_000_000;
    writeAutoCompactRequest(
      cidRace,
      {
        schema: 2,
        id: 'req_race_early',
        cid: cidRace,
        kind: 'high_water',
        ctxPct: 84,
        genIdx: 12,
        preCommitCpCount: 1,
        autoCount: 0,
        ts: tRace,
        consumed: false,
        dismissed: false,
      },
      { ...dirs, now: tRace }
    );
    const raceClaim = claimAutoCompactRequest({ cascadeId: cidRace, requestId: 'req_race_early' }, { ...dirs, now: tRace + 4000 });
    assert.equal(raceClaim.matched, true);
    const claimedRace = readAutoCompactRequest(cidRace, dirs);
    assert.equal(claimedRace?.preClaimCpWatermark, 5);
    assert.equal(claimedRace?.preClaimCpCount, 1);
    assert.equal(claimedRace?.hasClaimCpBaseline, true);

    // Compaction completes BEFORE commit runs
    const dbRace = new DatabaseSync(path.join(dirs.conversationsDir, `${cidRace}.db`));
    dbRace.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 23, 3)').run(8);
    dbRace.close();

    const raceCommit = commitAutoCompactRequest(
      { cascadeId: cidRace, requestId: 'req_race_early', claimToken: raceClaim.claimToken },
      { ...dirs, now: tRace + 5000 }
    );
    assert.equal(raceCommit.matched, true);
    assert.equal(raceCommit.autoCount, 1);
    const committedRace = readAutoCompactRequest(cidRace, dirs);
    assert.equal(committedRace?.verified, true);
    assert.equal(committedRace?.verifiedAt, tRace + 5000);
    assert.equal(committedRace?.preCommitCpCount, 1);
    assert.equal(
      verifyCommittedCompaction(cidRace, { ...dirs, now: tRace + 5000 + AUTO_COMPACT_VERIFY_TIMEOUT_MS + 5000 }).status,
      'skipped'
    );
    assert.equal(readAutoCompactRequest(cidRace, dirs)?.verified, true);
    assert.equal(readAutoCompactRequest(cidRace, dirs)?.autoCount, 1);

    // Also verify runner end-to-end when dispatchCompact finishes compaction before commit runs
    const cidRunnerRace = 'ffffffff-2222-4222-8222-222222222202';
    createFixtureDb(dirs.conversationsDir, cidRunnerRace, {
      steps: [
        { idx: 5, step_type: 23, status: 3 },
        { idx: 6, step_type: 15, status: 3 },
      ],
    });
    writeAutoCompactRequest(
      cidRunnerRace,
      {
        schema: 2,
        id: 'req_runner_race',
        cid: cidRunnerRace,
        kind: 'high_water',
        ctxPct: 86,
        genIdx: 14,
        preCommitCpCount: 1,
        autoCount: 0,
        ts: tRace,
        consumed: false,
        dismissed: false,
      },
      { ...dirs, now: tRace }
    );
    const sweepRace = await sweepAutoCompactRequests({
      ...dirs,
      now: tRace + AUTO_COMPACT_SETTLE_GRACE_MS + 500,
      inspectHostPresence: async () => ({ host: { id: 'h1' }, owned: true, active: true, visible: false, hasVisibleActiveHost: false, probeOk: true }),
      dispatchCompact: async () => {
        const db = new DatabaseSync(path.join(dirs.conversationsDir, `${cidRunnerRace}.db`));
        db.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 23, 3)').run(8);
        db.close();
        return { ok: true, value: { ok: true } };
      },
    });
    assert.equal(sweepRace.dispatched, 1);
    assert.equal(readAutoCompactRequest(cidRunnerRace, dirs)?.verified, true);
    assert.equal(readAutoCompactRequest(cidRunnerRace, dirs)?.autoCount, 1);

    // 2. Active-then-failed rejection: status=1 then status=2 stays pending -> status=4 fails into unconfirmed & rolls back autoCount
    const cidFail = 'ffffffff-2222-4222-8222-222222222203';
    createFixtureDb(dirs.conversationsDir, cidFail, {
      steps: [
        { idx: 5, step_type: 23, status: 3 },
        { idx: 6, step_type: 15, status: 3 },
      ],
    });
    const tFail = 50_000_000;
    writeAutoCompactRequest(
      cidFail,
      {
        schema: 2,
        id: 'req_active_fail',
        cid: cidFail,
        kind: 'high_water',
        ctxPct: 85,
        genIdx: 20,
        prevCommittedGenIdx: 10,
        lastCommittedGenIdx: 10,
        preCommitCpCount: 1,
        autoCount: 2,
        ts: tFail,
        consumed: false,
        dismissed: false,
      },
      { ...dirs, now: tFail }
    );
    const failClaim = claimAutoCompactRequest({ cascadeId: cidFail, requestId: 'req_active_fail' }, { ...dirs, now: tFail + 4000 });
    assert.equal(failClaim.matched, true);
    const failCommit = commitAutoCompactRequest(
      { cascadeId: cidFail, requestId: 'req_active_fail', claimToken: failClaim.claimToken },
      { ...dirs, now: tFail + 4000 }
    );
    assert.equal(failCommit.matched, true);
    assert.equal(failCommit.autoCount, 3);
    assert.equal(readAutoCompactRequest(cidFail, dirs)?.verified, false);

    // Checkpoint starts (idx=8, status=1 pending) -> must remain pending
    const dbFail = new DatabaseSync(path.join(dirs.conversationsDir, `${cidFail}.db`));
    dbFail.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 23, 1)').run(8);
    assert.equal(verifyCommittedCompaction(cidFail, { ...dirs, now: tFail + 10_000 }).status, 'pending');
    assert.equal(readAutoCompactRequest(cidFail, dirs)?.verified, false);

    // Checkpoint transitions to running (status=2) -> must STILL remain pending
    dbFail.prepare('UPDATE steps SET status = 2 WHERE idx = 8').run();
    assert.equal(verifyCommittedCompaction(cidFail, { ...dirs, now: tFail + 20_000 }).status, 'pending');
    assert.equal(readAutoCompactRequest(cidFail, dirs)?.verified, false);

    // Checkpoint fails (status=4) -> stays pending before deadline, then transitions to unconfirmed & rolls back autoCount
    dbFail.prepare('UPDATE steps SET status = 4 WHERE idx = 8').run();
    dbFail.close();
    assert.equal(verifyCommittedCompaction(cidFail, { ...dirs, now: tFail + 30_000 }).status, 'pending');
    const expireAt = tFail + 4000 + AUTO_COMPACT_VERIFY_TIMEOUT_MS + 1000;
    const unconfRes = verifyCommittedCompaction(cidFail, { ...dirs, now: expireAt });
    assert.equal(unconfRes.status, 'unconfirmed');
    assert.equal(unconfRes.autoCount, 2);
    const afterFail = readAutoCompactRequest(cidFail, dirs);
    assert.equal(afterFail?.verified, 'unconfirmed');
    assert.equal(afterFail?.autoCount, 2);
    assert.equal(afterFail?.lastCommittedGenIdx, 10);
    assert.equal(afterFail?.backoffUntil, expireAt + AUTO_COMPACT_UNCONFIRMED_BACKOFF_MS);

    // 3. Normal completed flow: claim -> commit -> checkpoint completes (idx=8, status=3) -> verify marks verified: true
    const cidOk = 'ffffffff-2222-4222-8222-222222222204';
    createFixtureDb(dirs.conversationsDir, cidOk, {
      steps: [
        { idx: 5, step_type: 23, status: 3 },
        { idx: 6, step_type: 15, status: 3 },
      ],
    });
    const tOk = 60_000_000;
    writeAutoCompactRequest(
      cidOk,
      {
        schema: 2,
        id: 'req_normal_ok',
        cid: cidOk,
        kind: 'high_water',
        ctxPct: 88,
        genIdx: 25,
        preCommitCpCount: 1,
        autoCount: 0,
        ts: tOk,
        consumed: false,
        dismissed: false,
      },
      { ...dirs, now: tOk }
    );
    const okClaim = claimAutoCompactRequest({ cascadeId: cidOk, requestId: 'req_normal_ok' }, { ...dirs, now: tOk + 4000 });
    assert.equal(okClaim.matched, true);
    const okCommit = commitAutoCompactRequest(
      { cascadeId: cidOk, requestId: 'req_normal_ok', claimToken: okClaim.claimToken },
      { ...dirs, now: tOk + 4000 }
    );
    assert.equal(okCommit.matched, true);
    assert.equal(okCommit.verified, false);
    assert.equal(verifyCommittedCompaction(cidOk, { ...dirs, now: tOk + 8000 }).status, 'pending');

    const dbOk = new DatabaseSync(path.join(dirs.conversationsDir, `${cidOk}.db`));
    dbOk.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 23, 3)').run(8);
    dbOk.close();

    const okVerify = verifyCommittedCompaction(cidOk, { ...dirs, now: tOk + 12_000 });
    assert.equal(okVerify.status, 'verified');
    assert.equal(okVerify.checkpointCount, 2);
    assert.equal(okVerify.checkpointWatermark, 8);
    const afterOk = readAutoCompactRequest(cidOk, dirs);
    assert.equal(afterOk?.verified, true);
    assert.equal(afterOk?.verifiedAt, tOk + 12_000);
    assert.equal(afterOk?.autoCount, 1);

    // 4. Legacy fallback: pre-upgrade claimed request without preClaimCpWatermark samples at commit & enforces status=3
    const cidLegacy = 'ffffffff-2222-4222-8222-222222222205';
    createFixtureDb(dirs.conversationsDir, cidLegacy, {
      steps: [
        { idx: 5, step_type: 23, status: 3 },
        { idx: 6, step_type: 15, status: 3 },
      ],
    });
    const tLeg = 70_000_000;
    writeAutoCompactRequest(
      cidLegacy,
      {
        schema: 2,
        id: 'req_legacy',
        cid: cidLegacy,
        kind: 'high_water',
        ctxPct: 83,
        genIdx: 30,
        claimToken: 'legacy_tok',
        claimedAt: tLeg,
        claimExpiresAt: tLeg + AUTO_COMPACT_LEASE_TTL_MS,
        ts: tLeg - 4000,
        consumed: false,
        dismissed: false,
      },
      { ...dirs, now: tLeg }
    );
    const legCommit = commitAutoCompactRequest(
      { cascadeId: cidLegacy, requestId: 'req_legacy', claimToken: 'legacy_tok' },
      { ...dirs, now: tLeg + 1000 }
    );
    assert.equal(legCommit.matched, true);
    assert.equal(legCommit.verified, false);
    const dbLeg = new DatabaseSync(path.join(dirs.conversationsDir, `${cidLegacy}.db`));
    dbLeg.prepare('INSERT INTO steps (idx, step_type, status) VALUES (?, 23, 2)').run(8);
    assert.equal(verifyCommittedCompaction(cidLegacy, { ...dirs, now: tLeg + 5000 }).status, 'pending');
    dbLeg.prepare('UPDATE steps SET status = 3 WHERE idx = 8').run();
    dbLeg.close();
    assert.equal(verifyCommittedCompaction(cidLegacy, { ...dirs, now: tLeg + 9000 }).status, 'verified');
  } finally {
    dirs.cleanup();
  }
});
