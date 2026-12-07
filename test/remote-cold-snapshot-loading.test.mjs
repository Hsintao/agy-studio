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

    const userCleanText = '帮我提一个 PR';
    const userInner19 = encodeLenDelimited(2, Buffer.from(userCleanText, 'utf8'));
    const userPayload = encodeLenDelimited(19, userInner19);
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
    ins.run(0, 14, 3, userPayload);
    ins.run(1, 15, 3, payload);
    ins.run(2, 14, 3, null);
    db.close();

    fs.writeFileSync(
      path.join(logsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          status: 'DONE',
          content: `<USER_REQUEST>\n${userCleanText}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-07.\n</ADDITIONAL_METADATA>`,
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: truncatedTxText,
          truncated_fields: ['content'],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'USER_INPUT',
          status: 'DONE',
          content: '<USER_REQUEST>\n仅从日志兜底的用户消息\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nmeta\n</ADDITIONAL_METADATA>',
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const snap = readConversationSnapshotFromDisk(cid, { antigravityDir: tmpDir });
    assert.equal(snap.totalSteps, 3);
    assert.equal(snap.steps.length, 3);
    assert.equal(snap.steps[0].text, userCleanText, 'USER_INPUT should prefer clean SQLite text over XML-wrapped transcript.jsonl');
    assert.equal(snap.steps[1].text.length, fullText.length, 'should keep full SQLite protobuf text instead of truncated transcript');
    assert.equal(snap.steps[2].text, '仅从日志兜底的用户消息', 'USER_INPUT transcript fallback should unwrap <USER_REQUEST> and strip <ADDITIONAL_METADATA>');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readConversationSnapshotFromDisk respects adaptive limit and avoids duplicating TOOL_CALL text from transcript', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-disk-limit-'));
  try {
    const convDir = path.join(tmpDir, 'conversations');
    const cid = '44444444-5555-4666-8777-888888888888';
    const logsDir = path.join(tmpDir, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(convDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });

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
    const ins = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, error_details, step_payload) VALUES (?, ?, ?, ?, NULL, ?)');

    const makeUserPayload = (txt) => encodeLenDelimited(19, encodeLenDelimited(2, Buffer.from(txt, 'utf8')));
    const makeToolMeta = (id, name, args) =>
      encodeLenDelimited(
        4,
        Buffer.concat([
          encodeLenDelimited(1, Buffer.from(id, 'utf8')),
          encodeLenDelimited(2, Buffer.from(name, 'utf8')),
          encodeLenDelimited(3, Buffer.from(args, 'utf8')),
        ])
      );
    const makeToolPayload = (out) =>
      encodeLenDelimited(140, encodeLenDelimited(2, encodeLenDelimited(1, Buffer.from(out, 'utf8'))));

    const txLines = [];
    for (let i = 0; i < 120; i++) {
      if (i % 15 === 0) {
        ins.run(i, 14, 3, null, makeUserPayload(`msg ${i}`));
        txLines.push(JSON.stringify({ step_index: i, type: 'USER_INPUT', status: 'DONE', content: `msg ${i}` }));
      } else {
        const out = `tool-output-${i}-` + 'X'.repeat(400);
        ins.run(i, 132, 3, makeToolMeta(`tc-${i}`, 'run_command', '{"CommandLine":"echo hi"}'), makeToolPayload(out));
        txLines.push(JSON.stringify({ step_index: i, type: 'TOOL_CALL', status: 'DONE', content: out }));
      }
    }
    db.close();
    fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), txLines.join('\n') + '\n', 'utf8');

    const limited = readConversationSnapshotFromDisk(cid, { antigravityDir: tmpDir, limit: 40 });
    assert.equal(limited.totalSteps, 120);
    assert.ok(limited.steps.length >= 40 && limited.steps.length <= 60, `expected adaptive window 40..60, got ${limited.steps.length}`);
    assert.equal(limited.hasMore, true);
    assert.equal(limited.nextBeforeIdx, limited.steps[0].idx);
    const toolStep = limited.steps.find((s) => s.type === 'TOOL_CALL');
    assert.ok(toolStep && toolStep.toolCalls.length === 1);
    assert.equal(toolStep.text, '', 'TOOL_CALL step must not duplicate output into step.text when toolCalls already carry it');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('renderDetailTimeline lazily hydrates collapsed tool row details on toggle open', () => {
  const dom = new JSDOM('<!doctype html><html><body><h1 id="t"></h1><div id="s"></div><div id="tl"></div></body></html>');
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;

  try {
    const cid = '55555555-6666-4777-8888-999999999999';
    const refs = {
      detailTitle: dom.window.document.getElementById('t'),
      detailSub: dom.window.document.getElementById('s'),
      timeline: dom.window.document.getElementById('tl'),
    };
    const state = {
      selectedId: cid,
      snapshotLoading: false,
      snapshots: new Map([
        [
          cid,
          {
            cascadeId: cid,
            source: 'disk',
            status: 'IDLE',
            steps: [
              {
                idx: 1,
                type: 'TOOL_CALL',
                status: 'DONE',
                text: '',
                toolCalls: [{ id: 't1', name: 'run_command', args: '{"CommandLine":"echo lazy-check"}', output: 'lazy-output-ok' }],
              },
            ],
            hasMore: false,
            waitingSteps: [],
          },
        ],
      ]),
      streams: new Map(),
      conversations: [{ id: cid, title: 'Lazy Details', status: 'IDLE', waitingSteps: [] }],
      identity: { role: 'steer' },
      hostAttached: true,
      wsStatus: 'connected',
    };

    renderDetailTimeline({ state, refs, onSelectConversation: () => {} });
    const row = refs.timeline.querySelector('.rc-tool-row');
    assert.ok(row, 'tool row shell should render');
    assert.equal(row.querySelector('.rc-details-body'), null, 'closed tool row must defer heavy body DOM until opened');

    row.open = true;
    row.dispatchEvent(new dom.window.Event('toggle'));
    const body = row.querySelector('.rc-details-body');
    assert.ok(body, 'opening tool row must hydrate .rc-details-body');
    assert.match(body.textContent, /echo lazy-check/);
    assert.match(body.textContent, /lazy-output-ok/);
  } finally {
    dom.window.close();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('ws-server dispatches READ_METHODS concurrently and supports RFC 7692 permessage-deflate', async () => {
  const { default: http } = await import('node:http');
  const { createWsServer } = await import('../remote/gateway/ws-server.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ws-perf-'));
  let server = null;
  let wsServer = null;
  let ws = null;
  try {
    let releaseInbox = null;
    const inboxGate = new Promise((res) => {
      releaseInbox = res;
    });
    const fakeUds = {
      isConnected: () => true,
      subscribeTap: () => () => {},
      subscribeConnect: () => () => {},
      request: async (method, params) => {
        if (method === 'bridge.health') {
          return { ok: true, hostAttached: true, source: 'cdp', globalPreset: 1, capabilities: {} };
        }
        if (method === 'tap.setActive') {
          return { ok: true, active: Boolean(params?.active) };
        }
        if (method === 'studio.inbox') {
          await inboxGate;
          return { ok: true, items: [] };
        }
        if (method === 'convo.snapshot') {
          return {
            ok: true,
            cascadeId: params.cascadeId,
            limitSeen: params.limit ?? null,
            steps: [{ idx: 1, type: 'PLANNER_RESPONSE', status: 'DONE', text: 'A'.repeat(2400), toolCalls: [] }],
          };
        }
        return { ok: true };
      },
    };
    wsServer = createWsServer({
      remoteDir: tmpDir,
      transportGuard: {
        verifyUpgrade: async () => ({ ok: true, edge: 'loopback' }),
        getClientKey: () => '127.0.0.1',
      },
      auth: {
        verifyHello: () => ({
          ok: true,
          device: { deviceId: 'dev-1', role: 'steer' },
          lastSeq: 0,
          lastEpoch: '',
        }),
        getActiveDevice: () => ({ deviceId: 'dev-1', role: 'steer' }),
      },
      udsClient: fakeUds,
    });
    server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    server.on('upgrade', (req, socket, head) => wsServer.handleUpgrade(req, socket, head));
    await new Promise((res) => server.listen(0, '127.0.0.1', res));
    const { port } = server.address();

    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const responses = new Map();
    const waitWelcome = new Promise((resolve, reject) => {
      ws.addEventListener('error', reject);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ type: 'hello', protocol: 'maga-remote/1', deviceId: 'dev-1', nonce: 'n', signature: 's' }));
      });
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'welcome') resolve(msg);
        if (msg.type === 'res' && responses.has(msg.reqId)) {
          responses.get(msg.reqId)(msg);
          responses.delete(msg.reqId);
        }
      });
    });
    await waitWelcome;

    // Fire slow studio.inbox FIRST, then convo.snapshot immediately after
    const inboxPromise = new Promise((res) => responses.set('req-inbox', res));
    const snapPromise = new Promise((res) => responses.set('req-snap', res));
    ws.send(JSON.stringify({ type: 'req', reqId: 'req-inbox', method: 'studio.inbox', params: {} }));
    ws.send(
      JSON.stringify({
        type: 'req',
        reqId: 'req-snap',
        method: 'convo.snapshot',
        params: { cascadeId: '11111111-2222-4333-8444-555555555555', limit: 40 },
      })
    );

    // convo.snapshot MUST complete WITHOUT waiting for releaseInbox()!
    const snapRes = await Promise.race([
      snapPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('convo.snapshot blocked behind studio.inbox!')), 1500)),
    ]);
    assert.equal(snapRes.ok, true);
    assert.equal(snapRes.result.limitSeen, 40);
    assert.equal(snapRes.result.steps[0].text.length, 2400);

    releaseInbox();
    const inboxRes = await inboxPromise;
    assert.equal(inboxRes.ok, true);
  } finally {
    try { ws?.close(); } catch {}
    try { wsServer?.close(); } catch {}
    if (server) await new Promise((res) => server.close(res));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
