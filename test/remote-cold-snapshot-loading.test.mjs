import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { buildTimelineLoadingSkeleton } from '../remote/pwa/src/ui-helpers.mjs';
import { renderDetailTimeline } from '../remote/pwa/src/timeline-view.mjs';
import { readConversationSnapshotFromDisk } from '../core/daemon/remote/disk-fallback.mjs';

const req = createRequire(import.meta.url);
const { DatabaseSync } = req('node:sqlite');

function encodeVarint(value) {
  const out = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

function encodeLenDelimited(fieldNum, payloadBuf) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(payloadBuf.length);
  return Buffer.concat([tag, len, payloadBuf]);
}

test('renderDetailTimeline renders animated shimmer skeleton during snapshotLoading and spinner on load-older', () => {
  const dom = new JSDOM('<!doctype html><html><body><h1 id="t"></h1><div id="s"></div><div id="tl"></div></body></html>');
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;

  try {
    const cid = '22222222-3333-4444-8555-666666666666';
    const refs = {
      detailTitle: dom.window.document.getElementById('t'),
      detailSub: dom.window.document.getElementById('s'),
      timeline: dom.window.document.getElementById('tl'),
    };
    const state = {
      selectedId: cid,
      snapshotLoading: true,
      snapshots: new Map(),
      streams: new Map(),
      conversations: [{ id: cid, title: 'Cold Session', status: 'IDLE', waitingSteps: [] }],
      identity: { role: 'steer' },
      hostAttached: true,
      wsStatus: 'connected',
    };

    renderDetailTimeline({ state, refs, onSelectConversation: () => {} });
    const shell = refs.timeline.querySelector('.rc-loading-shell');
    assert.ok(shell, 'should render .rc-loading-shell');
    assert.equal(shell.getAttribute('aria-busy'), 'true');
    assert.ok(shell.querySelector('.rc-loading-orbit'), 'should render animated orbit spinner');
    assert.equal(shell.querySelectorAll('.rc-loading-dot').length, 3);
    assert.equal(shell.querySelectorAll('.rc-skel-row').length, 4);

    // Direct helper check with custom label
    const custom = buildTimelineLoadingSkeleton('自定义加载');
    assert.equal(custom.querySelector('.rc-loading-label')?.textContent, '自定义加载');

    // Load-older button spinner check
    state.snapshotLoading = false;
    state.snapshots.set(cid, {
      cascadeId: cid,
      source: 'disk',
      status: 'IDLE',
      steps: [{ idx: 200, type: 'PLANNER_RESPONSE', status: 'DONE', text: 'hi', toolCalls: [] }],
      hasMore: true,
      nextBeforeIdx: 200,
      waitingSteps: [],
    });
    renderDetailTimeline({
      state,
      refs,
      onSelectConversation: () => {},
      onLoadOlder: () => {},
      loadingOlder: true,
    });
    const olderBtn = refs.timeline.querySelector('.rc-load-older-btn');
    assert.ok(olderBtn);
    assert.equal(olderBtn.getAttribute('data-loading'), 'true');
    assert.ok(olderBtn.querySelector('.rc-mini-spinner'), 'should render inline spinner while loading older steps');
  } finally {
    dom.window.close();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('readConversationSnapshotFromDisk preserves full SQLite protobuf text over truncated transcript.jsonl and exposes totalSteps', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-disk-cold-'));
  try {
    const convDir = path.join(tmpDir, 'conversations');
    const cid = '33333333-4444-4555-8666-777777777777';
    const logsDir = path.join(tmpDir, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(convDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });

    const fullText = 'A'.repeat(4200);
    const truncatedTxText = 'A'.repeat(1200) + '...';
    const inner20 = encodeLenDelimited(8, Buffer.from(fullText, 'utf8'));
    const payload = encodeLenDelimited(20, inner20);

    const db = new DatabaseSync(path.join(convDir, `${cid}.db`));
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
    const ins = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, error_details, step_payload) VALUES (?, ?, ?, NULL, NULL, ?)');
    ins.run(0, 14, 3, null);
    ins.run(1, 15, 3, payload);
    db.close();

    fs.writeFileSync(
      path.join(logsDir, 'transcript.jsonl'),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: truncatedTxText,
        truncated_fields: ['content'],
      }) + '\n',
      'utf8'
    );

    const snap = readConversationSnapshotFromDisk(cid, { antigravityDir: tmpDir });
    assert.equal(snap.totalSteps, 2);
    assert.equal(snap.steps.length, 2);
    assert.equal(snap.steps[1].text.length, fullText.length, 'should keep full SQLite protobuf text instead of truncated transcript');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
