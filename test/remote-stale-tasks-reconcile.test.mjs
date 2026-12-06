import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { reconcilePreservedOlderSteps } from '../remote/pwa/src/ui-helpers.mjs';
import { createTapSessionController } from '../remote/pwa/src/tap-session.mjs';
import { renderDetailTimeline } from '../remote/pwa/src/timeline-view.mjs';
import { readConversationSnapshotFromDisk } from '../core/daemon/remote/disk-fallback.mjs';

const req = createRequire(import.meta.url);
const { DatabaseSync } = req('node:sqlite');

test('reconcilePreservedOlderSteps clears stale RUNNING/QUEUED steps while keeping authoritative active older steps', () => {
  const prevSteps = [
    { idx: 4500, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'daemon-1', name: 'run_command' }] },
    { idx: 4810, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'old-1', name: 'run_command' }] },
    { idx: 4820, type: 'TOOL_CALL', status: 'QUEUED', toolCalls: [{ id: 'old-2', name: 'run_command' }] },
    { idx: 4830, type: 'TOOL_CALL', status: 'ERROR', toolCalls: [{ id: 'old-err', name: 'viewFile' }] },
    { idx: 5050, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'in-window', name: 'run_command' }] },
  ];

  // With authoritative activeStepIndices: #4500 stays RUNNING, #4810 & #4820 become DONE, #4830 stays ERROR, #5050 filtered (>= nextMin)
  const reconciled = reconcilePreservedOlderSteps(prevSteps, {
    nextMin: 5036,
    activeStepIndices: [4500, 5223, 5234],
  });
  assert.deepEqual(
    reconciled.map((s) => ({ idx: s.idx, status: s.status })),
    [
      { idx: 4500, status: 'RUNNING' },
      { idx: 4810, status: 'DONE' },
      { idx: 4820, status: 'DONE' },
      { idx: 4830, status: 'ERROR' },
    ]
  );

  // Legacy fallback (activeStepIndices omitted): all older active-like steps outside window reconcile to DONE
  const legacy = reconcilePreservedOlderSteps(prevSteps, { nextMin: 5036 });
  assert.deepEqual(
    legacy.map((s) => ({ idx: s.idx, status: s.status })),
    [
      { idx: 4500, status: 'DONE' },
      { idx: 4810, status: 'DONE' },
      { idx: 4820, status: 'DONE' },
      { idx: 4830, status: 'ERROR' },
    ]
  );
});

test('sliding-window snapshot reconciliation prevents zombie running task inflation and surfaces genuine activeOlderTasks', () => {
  const dom = new JSDOM('<!doctype html><html><body><h1 id="t"></h1><div id="s"></div><div id="tl"></div></body></html>');
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;

  try {
    const cid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const state = {
      selectedId: cid,
      snapshots: new Map(),
      streams: new Map(),
      conversations: [
        { id: cid, title: 'Long Session', status: 'IDLE', turnActive: false, backgroundRunning: true, waitingSteps: [] },
      ],
      identity: { role: 'steer' },
      hostAttached: true,
      wsStatus: 'connected',
    };

    const noop = () => {};
    const ctl = createTapSessionController({
      state,
      alertManager: { observeConversations: noop, markRead: noop, isEnabled: () => false, isIncludeProjectEnabled: () => false },
      mobileHistory: { bind: noop, enterDetail: noop },
      getWorkspaceRefs: () => null,
      getResolvedLayoutMode: () => 'mobile',
      ensureGlobalUiListeners: noop,
      updateGlobalPreset: noop,
      setActionNotice: noop,
      resetCancelConfirm: noop,
      refreshModels: noop,
      refreshDecisionInbox: noop,
      renderWorkspace: noop,
      renderTopStatus: noop,
      renderStudioPanels: noop,
      renderFilterChips: noop,
      renderSidebarProjectsBar: noop,
      renderSidebarList: noop,
      renderDetailTimeline: noop,
      renderDecisionInbox: noop,
      renderMoreMenu: noop,
      syncComposerControls: noop,
    });

    // Initial snapshot has 7 background commands that were RUNNING when cached
    const oldSteps = Array.from({ length: 7 }, (_, i) => ({
      idx: 4800 + i * 10,
      type: 'TOOL_CALL',
      status: 'RUNNING',
      toolCalls: [{ id: `old_${i}`, name: 'run_command', args: '{"CommandLine":"echo old"}' }],
    }));
    ctl.applySnapshot(cid, {
      cascadeId: cid,
      source: 'cdp',
      status: 'IDLE',
      turnActive: false,
      backgroundRunning: true,
      steps: oldSteps,
      activeStepIndices: oldSteps.map((s) => s.idx),
      hasMore: true,
      nextBeforeIdx: 4800,
      waitingSteps: [],
      streamingText: '',
    });

    // Next sliding-window snapshot starts at #5036 with only 2 active tasks (#5223, #5234)
    ctl.applySnapshot(cid, {
      cascadeId: cid,
      source: 'cdp',
      status: 'IDLE',
      turnActive: false,
      backgroundRunning: true,
      steps: [
        { idx: 5036, type: 'PLANNER_RESPONSE', status: 'DONE', text: 'working', toolCalls: [] },
        { idx: 5223, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'live_1', name: 'run_command', args: '{"CommandLine":"watch"}' }] },
        { idx: 5234, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'live_2', name: 'run_command', args: '{"CommandLine":"verify"}' }] },
      ],
      activeStepIndices: [5223, 5234],
      hasMore: true,
      nextBeforeIdx: 5036,
      waitingSteps: [],
      streamingText: '',
    });

    const merged = state.snapshots.get(cid);
    const oldMerged = merged.steps.filter((s) => s.idx < 5036);
    assert.equal(oldMerged.length, 7);
    assert.ok(oldMerged.every((s) => s.status === 'DONE'));

    const refs = {
      detailTitle: dom.window.document.getElementById('t'),
      detailSub: dom.window.document.getElementById('s'),
      timeline: dom.window.document.getElementById('tl'),
    };
    renderDetailTimeline({ state, refs, onApprove: noop, onSelectConversation: noop });
    const headline = refs.timeline.querySelector('.rc-live-tasks-headline')?.textContent || '';
    assert.equal(headline, '后台运行中 · 2 个任务');

    // Now simulate a fresh snapshot where an older daemon (#4500) IS still genuinely active via activeOlderTasks
    state.snapshots.delete(cid);
    ctl.applySnapshot(cid, {
      cascadeId: cid,
      source: 'cdp',
      status: 'IDLE',
      turnActive: false,
      backgroundRunning: true,
      steps: [
        { idx: 5036, type: 'PLANNER_RESPONSE', status: 'DONE', text: 'working', toolCalls: [] },
        { idx: 5223, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'live_1', name: 'run_command', args: '{"CommandLine":"watch"}' }] },
        { idx: 5234, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'live_2', name: 'run_command', args: '{"CommandLine":"verify"}' }] },
      ],
      activeStepIndices: [4500, 5223, 5234],
      activeOlderTasks: [
        { idx: 4500, type: 'TOOL_CALL', status: 'RUNNING', toolCalls: [{ id: 'daemon_4500', name: 'run_command', args: '{"CommandLine":"server"}' }] },
      ],
      hasMore: true,
      nextBeforeIdx: 5036,
      waitingSteps: [],
      streamingText: '',
    });
    renderDetailTimeline({ state, refs, onApprove: noop, onSelectConversation: noop });
    const headlineWithOlder = refs.timeline.querySelector('.rc-live-tasks-headline')?.textContent || '';
    assert.equal(headlineWithOlder, '后台运行中 · 3 个任务');
  } finally {
    dom.window.close();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('readConversationSnapshotFromDisk returns activeStepIndices and activeOlderTasks for >200-step conversations', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-disk-active-'));
  try {
    const convDir = path.join(tmpDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });
    const cid = '11111111-2222-3333-4444-555555555555';
    const dbPath = path.join(convDir, `${cid}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (
        idx INTEGER PRIMARY KEY,
        step_type INTEGER,
        status INTEGER,
        metadata BLOB,
        error_details BLOB,
        step_payload BLOB
      );
    `);
    const ins = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, error_details, step_payload) VALUES (?, ?, ?, NULL, NULL, NULL)');
    for (let i = 0; i < 220; i++) {
      // Step 5 (outside latest 200 window [20..219]) and step 218 (inside window) are RUNNING (status = 2); rest DONE (3)
      const st = i === 5 || i === 218 ? 2 : 3;
      const typ = i === 5 || i === 218 ? 132 : 15;
      ins.run(i, typ, st);
    }
    db.close();

    const snap = readConversationSnapshotFromDisk(cid, { antigravityDir: tmpDir });
    assert.equal(snap.steps.length, 200);
    assert.equal(snap.steps[0].idx, 20);
    assert.deepEqual(snap.activeStepIndices, [5, 218]);
    assert.equal(snap.backgroundRunning, true);
    assert.equal(snap.activeOlderTasks.length, 1);
    assert.equal(snap.activeOlderTasks[0].idx, 5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
