import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { evaluateHookEvent } from '../studio/plugin/maga-opus-gate/hooks/gate-check.mjs';
import {
  normalizeErrorSignature,
  parseRunCommandOutcome,
  selectPrimaryErrorLine,
} from '../studio/plugin/maga-opus-gate/hooks/lib/escalation.mjs';
import { evaluateFleetPreInvocationNudge } from '../studio/plugin/maga-opus-gate/hooks/lib/fleet-nudges.mjs';
import { pruneDirFiles } from '../studio/plugin/maga-opus-gate/hooks/lib/git-landing.mjs';

function makeTempDirs(prefix = 'subagent-budget-') {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const stateDir = path.join(root, 'state');
  const pluginsDir = path.join(root, 'plugins');
  const proposalsDir = path.join(stateDir, 'opus-gate-proposals');
  const pluginDataDir = path.join(stateDir, 'opus-gate-data');
  const prefsFile = path.join(stateDir, 'studio-prefs.json');
  const quotaStateFile = path.join(stateDir, 'quota-state.json');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });
  return {
    root,
    stateDir,
    pluginsDir,
    proposalsDir,
    pluginDataDir,
    prefsFile,
    quotaStateFile,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function makeHookOpts(dirs, extra = {}) {
  return {
    stateDir: dirs.stateDir,
    proposalsDir: dirs.proposalsDir,
    pluginDataDir: dirs.pluginDataDir,
    studioPrefsFile: dirs.prefsFile,
    quotaStateFile: dirs.quotaStateFile,
    fleetEnabled: true,
    ...extra,
  };
}

test('Child Poll Budget & Context Guard: soft nudge at 10, hard deny at 15/25m active episode, neutral/non-neutral handling, isolation & fail-open', () => {
  const dirs = makeTempDirs('fleet-child-budget-');
  const t0 = 1_700_000_000_000;
  const makeOpts = (now, extra = {}) => makeHookOpts(dirs, { now, ...extra });
  const cid = 'conv_child_poll_1';
  const parentCid = 'conv_parent_poll_0';
  const childEvent = (toolName, args, extra = {}) => ({
    hookEventName: 'PreToolUse',
    conversationId: cid,
    parentConversationId: parentCid,
    isSubagent: true,
    toolCall: { name: toolName, args },
    ...extra,
  });

  try {
    fs.writeFileSync(dirs.prefsFile, JSON.stringify({ opusGateMode: 'semi', opusGateModel: 'opus' }), 'utf8');

    // 1. Neutral tools (update_focus, update_steps) neither start nor increment/reset episode
    assert.deepEqual(evaluateHookEvent(childEvent('update_focus', { Focus: 'wait' }), makeOpts(t0)), { decision: 'allow' });
    assert.deepEqual(evaluateHookEvent(childEvent('update_steps', { Steps: [] }), makeOpts(t0 + 1000)), { decision: 'allow' });

    // 2. Foreground run_command with >=30s sleep counts as poll; stepIdx dedup ignores repeat of exact same event
    assert.deepEqual(
      evaluateHookEvent(childEvent('run_command', { CommandLine: 'sleep 30 && tail -n 10 run.log' }, { stepIdx: 0 }), makeOpts(t0 + 2000)),
      { decision: 'allow' }
    );
    assert.deepEqual(
      evaluateHookEvent(childEvent('run_command', { CommandLine: 'sleep 30 && tail -n 10 run.log' }, { stepIdx: 0 }), makeOpts(t0 + 2100)),
      { decision: 'allow' }
    );

    // 3. Polls 2..9 (manage_task Action status, case-insensitive) allowed, neutral tools in between preserve count
    for (let i = 2; i <= 9; i += 1) {
      assert.deepEqual(
        evaluateHookEvent(childEvent('manage_task', { Action: i % 2 === 0 ? 'STATUS' : 'status', TaskId: 't1' }, { stepIdx: i }), makeOpts(t0 + i * 5000)),
        { decision: 'allow' }
      );
    }
    assert.deepEqual(evaluateHookEvent(childEvent('update_focus', { Focus: 'still waiting' }), makeOpts(t0 + 50_000)), { decision: 'allow' });
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, isSubagent: true }, makeOpts(t0 + 51_000)),
      {},
      'soft poll nudge must not fire before 10 polls'
    );

    // 4. Poll 10 -> PreInvocation emits one-shot soft poll nudge
    assert.deepEqual(
      evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't1' }, { stepIdx: 10 }), makeOpts(t0 + 60_000)),
      { decision: 'allow' }
    );
    const softNudge = evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, isSubagent: true }, makeOpts(t0 + 61_000));
    assert.match(softNudge.injectSteps?.[0]?.systemMessage?.systemMessage || '', /\[MAGA Fleet · Subagent Poll Budget\].*10 times/);
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, isSubagent: true }, makeOpts(t0 + 62_000)),
      {},
      'soft poll nudge must be one-shot per episode'
    );

    // 5. Polls 11..14 allowed, Poll 15 hard-denied with Subagent Poll Budget message
    for (let i = 11; i <= 14; i += 1) {
      assert.deepEqual(
        evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't1' }), makeOpts(t0 + i * 5000)),
        { decision: 'allow' }
      );
    }
    const deny15 = evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't1' }), makeOpts(t0 + 80_000));
    assert.equal(deny15.decision, 'deny');
    assert.match(deny15.reason, /\[MAGA Fleet · Subagent Poll Budget\].*15 polls or 25m/);

    // 6. Build/test run_command, manage_task(kill|list|send_input), send_message, read_file, edit_file, write_file NEVER denied & reset episode
    for (const resetCall of [
      ['run_command', { CommandLine: 'npm run build && node --test', NotificationTimeoutSeconds: 300 }],
      ['manage_task', { Action: 'kill', TaskId: 't1' }],
      ['manage_task', { Action: 'list' }],
      ['manage_task', { Action: 'send_input', TaskId: 't1', Input: 'q' }],
      ['send_message', { Recipient: parentCid, Message: 'done' }],
      ['read_file', { Path: '/tmp/run.log' }],
      ['edit_file', { Path: '/tmp/a.mjs' }],
      ['write_file', { Path: '/tmp/b.mjs' }],
      ['run_command', { CommandLine: 'while true; do sleep 30; done', IsDaemon: true }],
    ]) {
      const resetRes = evaluateHookEvent(childEvent(resetCall[0], resetCall[1]), makeOpts(t0 + 90_000));
      assert.equal(resetRes.decision, 'allow', `non-poll tool ${resetCall[0]} must never be denied`);
    }

    // 7. After episode reset (even >25m into child's idle lifetime!), new polling episode starts fresh
    const laterT = t0 + 40 * 60 * 1000;
    assert.deepEqual(
      evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't2' }), makeOpts(laterT)),
      { decision: 'allow' },
      'idle lifetime before/after reset must not cause false 25m deny'
    );
    // 7a. Opus P1 regression #1: poll once, stay idle 40m (NO non-poll PreToolUse hook fired!), poll again -> MUST allow (idle gap >10m starts fresh episode)
    const afterIdleT = laterT + 40 * 60 * 1000;
    assert.deepEqual(
      evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't2' }), makeOpts(afterIdleT)),
      { decision: 'allow' },
      'polling once then idling 40m without hook calls must start a fresh episode and allow'
    );
    // 7b. Active accumulated polling duration >= 25m within same episode (spaced 8m apart <= 10m gap) -> hard deny
    assert.deepEqual(
      evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't2' }), makeOpts(afterIdleT + 8 * 60 * 1000)),
      { decision: 'allow' }
    );
    assert.deepEqual(
      evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't2' }), makeOpts(afterIdleT + 16 * 60 * 1000)),
      { decision: 'allow' }
    );
    assert.deepEqual(
      evaluateHookEvent(childEvent('manage_task', { Action: 'status', TaskId: 't2' }), makeOpts(afterIdleT + 24 * 60 * 1000)),
      { decision: 'allow' }
    );
    const deny25m = evaluateHookEvent(
      childEvent('manage_task', { Action: 'status', TaskId: 't2' }),
      makeOpts(afterIdleT + 26 * 60 * 1000)
    );
    assert.equal(deny25m.decision, 'deny');
    assert.match(deny25m.reason, /15 polls or 25m/);

    // 7c. Opus P1 regression #2: reused child after >10m idle gap restarts pollCount from 0 (9 polls -> 15m idle -> 6 polls MUST allow without hitting 15 or 10)
    const reuseCid = 'conv_child_reuse_gap';
    const reuseEvent = (idx) => ({
      hookEventName: 'PreToolUse',
      conversationId: reuseCid,
      parentConversationId: parentCid,
      isSubagent: true,
      stepIdx: idx,
      toolCall: { name: 'manage_task', args: { Action: 'status', TaskId: 't3' } },
    });
    for (let i = 1; i <= 9; i += 1) {
      assert.deepEqual(evaluateHookEvent(reuseEvent(i), makeOpts(t0 + i * 5000)), { decision: 'allow' });
    }
    const reuseAfterGap = t0 + 9 * 5000 + 15 * 60 * 1000;
    for (let i = 1; i <= 6; i += 1) {
      assert.deepEqual(
        evaluateHookEvent(reuseEvent(100 + i), makeOpts(reuseAfterGap + i * 5000)),
        { decision: 'allow' },
        `poll #${i} after 15m idle gap must restart from 0 and allow`
      );
    }
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: reuseCid, isSubagent: true }, makeOpts(reuseAfterGap + 40_000)),
      {},
      'reused child at 6 polls in new episode must not fire 10-poll soft nudge'
    );

    // Non-neutral tool resets episode even after 25m deny; child 320k ctx nudge fires once (not reset by episode reset)
    const tpChild = path.join(dirs.root, 'child-transcript.jsonl');
    fs.writeFileSync(
      tpChild,
      [
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', input_tokens: 15_000, cache_read_tokens: 310_000, content: 'SECRET_TRANSCRIPT_TEXT_SHOULD_NOT_PERSIST' }),
      ].join('\n') + '\n',
      'utf8'
    );
    assert.deepEqual(evaluateHookEvent(childEvent('read_file', { Path: '/tmp/out.log' }), makeOpts(afterIdleT + 27 * 60 * 1000)), { decision: 'allow' });
    const ctx320 = evaluateHookEvent(
      { hookEventName: 'PreInvocation', conversationId: cid, isSubagent: true, transcriptPath: tpChild },
      makeOpts(afterIdleT + 27 * 60 * 1000, { transcriptPath: tpChild })
    );
    assert.match(ctx320.injectSteps?.[0]?.systemMessage?.systemMessage || '', /\[MAGA Fleet · Subagent Context 325k\]/);

    // Verify isolated child-budgets storage contains ZERO transcript text and survives parent dir prune
    const childBudgetFile = path.join(dirs.pluginDataDir, 'child-budgets', `${cid}.json`);
    assert.equal(fs.existsSync(childBudgetFile), true);
    const persistedRaw = fs.readFileSync(childBudgetFile, 'utf8');
    assert.equal(persistedRaw.includes('SECRET_TRANSCRIPT_TEXT_SHOULD_NOT_PERSIST'), false);
    assert.equal(JSON.parse(persistedRaw).ctx320kSent, true);
    fs.writeFileSync(path.join(dirs.pluginDataDir, 'parent_a.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(dirs.pluginDataDir, 'parent_b.json'), '{}', 'utf8');
    pruneDirFiles(dirs.pluginDataDir, { maxFiles: 1, pruneNow: laterT + 30 * 60 * 1000 });
    assert.equal(fs.existsSync(childBudgetFile), true, 'parent pruneDirFiles must ignore child-budgets subdirectory');

    // Verify child-budgets prunes independently at maxFiles: 128
    const childBudgetsDir = path.join(dirs.pluginDataDir, 'child-budgets');
    for (let i = 0; i < 130; i += 1) {
      const dummyFile = path.join(childBudgetsDir, `conv_dummy_child_${i}.json`);
      fs.writeFileSync(dummyFile, '{"pollCount":1}', 'utf8');
      const mtime = new Date(laterT + 1000 + i * 10);
      fs.utimesSync(dummyFile, mtime, mtime);
    }
    evaluateHookEvent(
      { hookEventName: 'PreToolUse', conversationId: 'conv_dummy_child_prune', isSubagent: true, toolCall: { name: 'manage_task', args: { Action: 'status', TaskId: 't1' } } },
      makeOpts(laterT + 5000)
    );
    const remainingBudgetFiles = fs.readdirSync(childBudgetsDir).filter((f) => f.endsWith('.json'));
    assert.equal(remainingBudgetFiles.length, 128, 'child-budgets must prune independently at maxFiles=128');

    // 8. Parent conversation is NEVER denied by child poll guard and fast-paths manage_task with ZERO writes
    const parentStatePath = path.join(dirs.pluginDataDir, `${parentCid}.json`);
    assert.equal(fs.existsSync(parentStatePath), false);
    for (let i = 0; i < 20; i += 1) {
      assert.deepEqual(
        evaluateHookEvent(
          {
            hookEventName: 'PreToolUse',
            conversationId: parentCid,
            toolCall: { name: 'manage_task', args: { Action: 'status', TaskId: 't1' } },
          },
          makeOpts(t0 + i * 1000)
        ),
        { decision: 'allow' },
        'parent must never be denied by child poll guard'
      );
    }
    assert.equal(fs.existsSync(parentStatePath), false, 'parent PreToolUse(manage_task) must fast-path with zero state writes');

    // 9. Corrupt child state file & unreadable directory fail open cleanly
    const corruptCid = 'conv_child_corrupt_9';
    const corruptPath = path.join(dirs.pluginDataDir, 'child-budgets', `${corruptCid}.json`);
    fs.writeFileSync(corruptPath, '{not valid json', 'utf8');
    assert.deepEqual(
      evaluateHookEvent(
        { hookEventName: 'PreToolUse', conversationId: corruptCid, isSubagent: true, toolCall: { name: 'manage_task', args: { Action: 'status', TaskId: 't1' } } },
        makeOpts(t0)
      ),
      { decision: 'allow' }
    );
    const dirCollisionCid = 'conv_child_dir_collision';
    fs.mkdirSync(path.join(dirs.pluginDataDir, 'child-budgets', `${dirCollisionCid}.json`), { recursive: true });
    assert.deepEqual(
      evaluateHookEvent(
        { hookEventName: 'PreToolUse', conversationId: dirCollisionCid, isSubagent: true, toolCall: { name: 'manage_task', args: { Action: 'status', TaskId: 't1' } } },
        makeOpts(t0)
      ),
      { decision: 'allow' }
    );
    assert.deepEqual(
      evaluateHookEvent(
        { hookEventName: 'PreInvocation', conversationId: dirCollisionCid, isSubagent: true, transcriptPath: tpChild },
        makeOpts(t0, { transcriptPath: tpChild })
      ),
      {}
    );
  } finally {
    dirs.cleanup();
  }
});

test('fleet-nudges 47f78c68 checkpoint replay resets context bands cleanly, survives tail scroll-out, and handles neutral tools in exploreStreak', () => {
  const dirs = makeTempDirs('fleet-cp-replay-');
  const tp = path.join(dirs.root, 'replay.jsonl');
  const appendRow = (obj) => fs.appendFileSync(tp, `${JSON.stringify(obj)}\n`, 'utf8');
  const cid = 'conv_47f78c68_replay';
  const opts = makeHookOpts(dirs, { transcriptPath: tp });

  try {
    fs.writeFileSync(dirs.prefsFile, JSON.stringify({ opusGateMode: 'semi', opusGateCheckpoints: { debug: true } }), 'utf8');

    // (a) Pre-checkpoint 330k noisy steps fire 300k nudge once
    appendRow({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: 'Run checks' });
    for (let i = 1; i <= 7; i += 1) {
      appendRow({
        step_index: i * 2 - 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        input_tokens: 10_000,
        cache_read_tokens: 320_000,
        tool_calls: [{ name: 'read_file', args: { Path: `/repo/pre${i}.mjs` } }],
      });
      appendRow({ step_index: i * 2, type: 'GENERIC', status: 'DONE', content: 'ok' });
    }
    const preCpNudge = evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath: tp }, opts);
    assert.match(preCpNudge.injectSteps?.[0]?.systemMessage?.systemMessage || '', /\[MAGA Fleet · Context 330k\]/);

    // Running/incomplete CHECKPOINT must NOT reset epoch
    appendRow({ step_index: 14, type: 'CHECKPOINT', status: 'RUNNING', content: 'in flight' });
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath: tp }, opts),
      {},
      'in-flight RUNNING CHECKPOINT must not reset context bands'
    );

    // Compaction CHECKPOINT appended with 0 post-checkpoint PLANNER_RESPONSE rows yet:
    // MUST persist lastCheckpointEpoch & reset ctx200kSent/ctx300kSent even though no nudge is emitted,
    // and MUST NOT re-fire on stale pre-checkpoint 330k rows still in tail.
    appendRow({ step_index: 15, type: 'CHECKPOINT', status: 'DONE', content: '# Resuming from a compaction\nSummary' });
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath: tp }, opts),
      {}
    );
    const savedAtCp = JSON.parse(fs.readFileSync(path.join(dirs.pluginDataDir, `${cid}.json`), 'utf8'));
    assert.equal(savedAtCp.fleetNudges.lastCheckpointEpoch, '15');
    assert.equal(savedAtCp.fleetNudges.ctx200kSent, false);
    assert.equal(savedAtCp.fleetNudges.ctx300kSent, false);

    // Even with 1 post-checkpoint low-token row while pre-checkpoint 330k rows remain in tail, stays quiet
    appendRow({ step_index: 16, type: 'PLANNER_RESPONSE', status: 'DONE', input_tokens: 5000, cache_read_tokens: 20_000, tool_calls: [{ name: 'read_file', args: { Path: '/repo/post0.mjs' } }] });
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath: tp }, opts),
      {}
    );

    // Push CHECKPOINT out of the 512KB tail and verify lastCheckpointEpoch stays persisted & post-checkpoint growth to 215k fires 200k nudge again
    const pad = 'p'.repeat(4096);
    for (let i = 0; i < 140; i += 1) {
      appendRow({ step_index: 20 + i, type: 'GENERIC', status: 'DONE', content: `pad-${i}-${pad}` });
    }
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath: tp }, opts),
      {}
    );
    const savedScrolled = JSON.parse(fs.readFileSync(path.join(dirs.pluginDataDir, `${cid}.json`), 'utf8'));
    assert.equal(savedScrolled.fleetNudges.lastCheckpointEpoch, '15', 'lastCheckpointEpoch must stay persisted after checkpoint scrolls out of tail');

    // (b) Growth to 215k after checkpoint fires 200k nudge again
    for (let i = 0; i < 6; i += 1) {
      appendRow({
        step_index: 200 + i * 2,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        input_tokens: 15_000,
        cache_read_tokens: 200_000,
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'node --test test/x.test.mjs' } }],
      });
      appendRow({ step_index: 201 + i * 2, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.\n\nCommand output:\nok' });
    }
    const postCp200k = evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath: tp }, opts);
    assert.match(postCp200k.injectSteps?.[0]?.systemMessage?.systemMessage || '', /\[MAGA Fleet · Context 215k\]/);

    // (c) Neutral tools (update_focus, update_steps, manage_task(status|list), *codex_status, *codex_quota)
    // neither inflate nor reset exploreStreak
    const tpExplore = path.join(dirs.root, 'explore-neutral.jsonl');
    const appendExp = (obj) => fs.appendFileSync(tpExplore, `${JSON.stringify(obj)}\n`, 'utf8');
    appendExp({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: 'Inspect module' });
    for (let i = 1; i <= 5; i += 1) {
      appendExp({ step_index: i, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: `/repo/a${i}.mjs` } }] });
    }
    // 5 pure-neutral rows (must NOT push streak to 10 and must NOT reset streak of 5)
    appendExp({ step_index: 6, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'update_focus', args: { Focus: 'x' } }] });
    appendExp({ step_index: 7, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'update_steps', args: { Steps: [] } }] });
    appendExp({ step_index: 8, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'manage_task', args: { Action: 'status', TaskId: 't1' } }] });
    appendExp({ step_index: 9, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'manage_task', args: { Action: 'list' } }] });
    appendExp({ step_index: 10, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'mcp_maga-codex_codex_status', args: {} }, { name: 'codex_quota', args: {} }] });
    const convExp = {};
    assert.equal(evaluateFleetPreInvocationNudge(convExp, tpExplore), null, '5 explore + 5 neutral must stay below 8');

    // Mixed [update_focus + read_file] counts +1 (6), then 2 more -> 8 fires nudge
    appendExp({
      step_index: 11,
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'update_focus', args: {} }, { name: 'read_file', args: { Path: '/repo/a6.mjs' } }],
    });
    appendExp({ step_index: 12, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '/repo/a7.mjs' } }] });
    assert.equal(evaluateFleetPreInvocationNudge(convExp, tpExplore), null, '7 explore steps still below 8');
    appendExp({ step_index: 13, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '/repo/a8.mjs' } }] });
    assert.match(
      evaluateFleetPreInvocationNudge(convExp, tpExplore)?.injectSteps?.[0]?.systemMessage?.systemMessage || '',
      /\[MAGA Fleet · Exploration\] 8 consecutive/
    );

    // Edit boundary alongside neutral tool resets streak cleanly
    appendExp({
      step_index: 14,
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'update_focus', args: {} }, { name: 'edit_file', args: { Path: '/repo/a.mjs' } }],
    });
    for (let i = 15; i <= 21; i += 1) {
      appendExp({ step_index: i, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: `/repo/b${i}.mjs` } }] });
    }
    assert.equal(evaluateFleetPreInvocationNudge(convExp, tpExplore), null, 'edit boundary preserved with neutral tool');
  } finally {
    dirs.cleanup();
  }
});

test('Escalation selectPrimaryErrorLine strips Node warning preamble across direct hook & transcript paths', () => {
  const errA =
    '(node:10) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n' +
    '(Use `node --trace-warnings ...` to show where the warning was created)\n' +
    'AssertionError [ERR_ASSERTION]: expected 1 to equal 2';
  const errB =
    '(node:20) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n' +
    '(Use `node --trace-warnings ...` to show where the warning was created)\n' +
    "TypeError: Cannot read properties of undefined (reading 'id')";

  assert.equal(selectPrimaryErrorLine(errA), 'AssertionError [ERR_ASSERTION]: expected 1 to equal 2');
  assert.equal(selectPrimaryErrorLine(errB), "TypeError: Cannot read properties of undefined (reading 'id')");
  assert.equal(
    selectPrimaryErrorLine(
      '(node:10) ExperimentalWarning: SQLite...\n(Use `node --trace-warnings ...`)\nMismatch in expected checksum'
    ),
    'Mismatch in expected checksum'
  );
  assert.equal(
    selectPrimaryErrorLine('(node:10) ExperimentalWarning: SQLite...\n(Use `node --trace-warnings ...`)'),
    'command failed'
  );

  const sigA = normalizeErrorSignature(errA, 'node --test test/a.test.mjs');
  const sigB = normalizeErrorSignature(errB, 'node --test test/a.test.mjs');
  assert.notEqual(sigA.sigHash, sigB.sigHash);
  assert.doesNotMatch(sigA.sigLabel, /ExperimentalWarning/);
  assert.doesNotMatch(sigB.sigLabel, /ExperimentalWarning/);

  // Transcript path via parseRunCommandOutcome
  const outA = `Created At: 2026-12-08\nCommand exited with code 1.\n\nCommand output:\n${errA}\n`;
  const outB = `Created At: 2026-12-08\nCommand exited with code 1.\n\nCommand output:\n${errB}\n`;
  const parsedA = parseRunCommandOutcome(outA);
  const parsedB = parseRunCommandOutcome(outB);
  assert.equal(parsedA.errText, 'AssertionError [ERR_ASSERTION]: expected 1 to equal 2');
  assert.equal(parsedB.errText, "TypeError: Cannot read properties of undefined (reading 'id')");
  assert.notEqual(
    normalizeErrorSignature(parsedA.errText, 'node --test test/a.test.mjs').sigHash,
    normalizeErrorSignature(parsedB.errText, 'node --test test/a.test.mjs').sigHash
  );

  // PostToolUse direct hook path keeps distinct errorCounts entries
  const dirs = makeTempDirs('fleet-esc-warn-');
  const opts = makeHookOpts(dirs);
  const cid = 'conv_warn_sig_1';
  try {
    fs.writeFileSync(dirs.prefsFile, JSON.stringify({ opusGateMode: 'semi' }), 'utf8');
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, toolCall: { name: 'run_command', args: { CommandLine: 'node --test test/a.test.mjs' } }, error: errA }, opts);
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, toolCall: { name: 'run_command', args: { CommandLine: 'node --test test/a.test.mjs' } }, error: errB }, opts);
    const saved = JSON.parse(fs.readFileSync(path.join(dirs.pluginDataDir, `${cid}.json`), 'utf8'));
    assert.equal(Object.keys(saved.escalation.errorCounts).length, 2);
    assert.doesNotMatch(saved.lastErrorSig, /ExperimentalWarning/);
  } finally {
    dirs.cleanup();
  }
});
