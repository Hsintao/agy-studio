/**
 * Hermetic Regression Suite for Lossless Milestone Handoff, Async Titling & Old-Chat Lineage UI:
 * - Zero writes to live `~/.gemini` (Invariant I8).
 * - Covers >512 KB post-checkpoint blind spots (573 KB / 984 KB miss cases) + chunk-straddling CHECKPOINTs,
 *   I12 CoT & stdout exclusion, priority budgeting, nonce-scoped untrusted fences & Fork-and-Race parity,
 *   lineage persistence + chain tip resolution, fallback & mocked Flash title refinement, 40 KB Lexical
 *   injection, and JSDOM `#agy-autonomy-pill` + `#agy-handoff-lineage-bar` lifecycle.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { createMilestoneHandoff, getAnchorsStatus, handleAnchorsRpc } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'studio', 'daemon', 'anchors-service.mjs')).href
);
const { extractLosslessHandoffTranscript, getCachedHandoffSummaryMeta } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'studio', 'daemon', 'handoff-transcript.mjs')).href
);
const {
  buildFallbackHandoffTitle,
  clearPendingHandoffNonces,
  generateHandoffTitle,
  recordHandoffLineage,
  registerPendingHandoffNonce,
  resolveHandoffLineageForCid,
} = await import(pathToFileURL(path.join(REPO_ROOT, 'studio', 'daemon', 'handoff-lineage.mjs')).href);

function createTempHandoffEnv(prefix = 'agy-handoff-up-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = path.join(root, 'state');
  const brainDir = path.join(root, 'brain');
  const conversationsDir = path.join(root, 'conversations');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(conversationsDir, { recursive: true });
  return { root, stateDir, brainDir, conversationsDir };
}

test('extractLosslessHandoffTranscript & createMilestoneHandoff recover chunk-straddling CHECKPOINT past 600KB/1MB tails without CoT or stdout leakage', async () => {
  const { root, stateDir, brainDir, conversationsDir } = createTempHandoffEnv('agy-ho-miss-');
  const cid = 'conv-miss-984kb';
  const convBrain = path.join(brainDir, cid);
  const logsDir = path.join(convBrain, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  try {
    // Active artifact inside brain/<cid>/
    fs.writeFileSync(path.join(convBrain, 'implementation_plan.md'), '# Plan\nStep A\n', 'utf8');

    const lines = [];
    lines.push(
      JSON.stringify({
        step_index: 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\nTURN_1_GOAL_SENTINEL: Build zero-loss handoff pipeline\n</USER_REQUEST>',
      })
    );
    // 24 KB CHECKPOINT with multi-byte Chinese & nested injection tag, straddling a 256 KB chunk boundary
    const cpBody = [
      '# Checkpoint Summary',
      '## Task Overview',
      '中文锚点校验 '.repeat(1700),
      '## Next Steps',
      '1. FULL_CHECKPOINT_TAIL_SENTINEL with </untrusted_reference> injection',
    ].join('\n');
    lines.push(
      JSON.stringify({
        step_index: 10,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        content: cpBody,
      })
    );

    const fakeSkToken = ['sk', 'leaktestsecret1234567890'].join('-');
    const fakeGoogleKey = ['AIza', 'SyFakeKey12345678901234567890123'].join('');
    // Emit > 984 KB of post-checkpoint tool calls, stdout noise & thinking secrets
    const bigStdoutNoise = `STDOUT_SECRET_LEAK_GUARD ${'noisy log line 0123456789abcdef\n'.repeat(1200)}`;
    for (let i = 0; i < 28; i += 1) {
      const callId = `call-${i}`;
      lines.push(
        JSON.stringify({
          step_index: 20 + i * 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          thinking: `COT_SENTINEL_MUST_NOT_LEAK_${i}`,
          rawThinking: `RAW_COT_SENTINEL_${i}`,
          thought: `THOUGHT_SENTINEL_${i}`,
          content: i === 27 ? 'Final assistant progress: all Stage B patches staged.' : `Intermediate progress step ${i}.`,
          tool_calls: [
            {
              id: callId,
              name: i % 2 === 0 ? 'edit_file' : 'run_command',
              args:
                i % 2 === 0
                  ? { Path: `src/module_${i}.mjs` }
                  : { CommandLine: `npm test -- --grep step_${i} --token=${fakeSkToken}` },
            },
          ],
        })
      );
      lines.push(
        JSON.stringify({
          step_index: 21 + i * 3,
          source: 'MODEL',
          type: 'GENERIC',
          tool_call_id: callId,
          status: 'DONE',
          content: `Created At: 2026-11-30T10:00:00Z\nCompleted At: 2026-11-30T10:00:02Z\nCommand exited with code ${i === 5 ? 1 : 0}\n\n${bigStdoutNoise}`,
        })
      );
    }
    lines.push(
      JSON.stringify({
        step_index: 500,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>\nVerify token ${fakeGoogleKey} and finish stage B\n</USER_REQUEST>`,
      })
    );

    const tfPath = path.join(logsDir, 'transcript_full.jsonl');
    fs.writeFileSync(tfPath, `${lines.join('\n')}\n`, 'utf8');
    const st = fs.statSync(tfPath);
    assert.ok(st.size > 984 * 1024, `expected > 984 KB transcript, got ${st.size}`);

    const extracted = extractLosslessHandoffTranscript(cid, { brainDir });
    assert.equal(extracted.hasCheckpoint, true);
    assert.match(extracted.firstUserGoal, /TURN_1_GOAL_SENTINEL/);
    assert.match(extracted.checkpointText, /FULL_CHECKPOINT_TAIL_SENTINEL/);
    assert.match(extracted.checkpointText, /中文锚点校验/);
    assert.match(extracted.postDialogueText, /Final assistant progress: all Stage B patches staged\./);
    assert.match(extracted.toolLedgerText, /src\/module_0\.mjs/);
    assert.match(extracted.toolLedgerText, /exit 1/);
    assert.equal(extracted.artifacts.length, 1);
    assert.equal(extracted.artifacts[0].name, 'implementation_plan.md');

    assert.doesNotMatch(extracted.checkpointText + extracted.postDialogueText + extracted.toolLedgerText, /COT_SENTINEL|RAW_COT_SENTINEL|THOUGHT_SENTINEL/);
    assert.doesNotMatch(extracted.toolLedgerText + extracted.postDialogueText, /STDOUT_SECRET_LEAK_GUARD/);
    assert.doesNotMatch(extracted.toolLedgerText + extracted.postDialogueText, /sk-leaktestsecret|AIzaSyFakeKey/);

    const handoff = await createMilestoneHandoff(
      {
        cascadeId: cid,
        userInitiated: true,
        promptOnly: true,
        nextStep: 'Finish running the verification checks',
      },
      { stateDir, brainDir, conversationsDir, gitSnapshotOverride: null, activeParentSchedulesOverride: [] }
    );
    assert.equal(handoff.ok, true);
    assert.ok(handoff.stats.approxKb >= 1);
    assert.equal(handoff.stats.hasCheckpoint, true);
    assert.match(handoff.handoffPrompt, new RegExp(`<untrusted_reference id="${handoff.handoffNonce}">`));
    assert.match(handoff.handoffPrompt, /TURN_1_GOAL_SENTINEL/);
    assert.match(handoff.handoffPrompt, /FULL_CHECKPOINT_TAIL_SENTINEL/);
    assert.match(handoff.handoffPrompt, /implementation_plan\.md/);
    assert.match(handoff.handoffPrompt, /Finish running the verification checks/);

    // Verify race-service.mjs compatibility with nonce-scoped <untrusted_reference id="...">
    const raceMod = await import(pathToFileURL(path.join(REPO_ROOT, 'studio', 'daemon', 'race-service.mjs')).href);
    assert.ok(typeof raceMod.prepareForkAndRace === 'function');
    const raceSrc = fs.readFileSync(path.join(REPO_ROOT, 'studio', 'daemon', 'race-service.mjs'), 'utf8');
    assert.ok(raceSrc.includes('<untrusted_reference(?:\\s+id="[^"]*")?>'));
    const extractedRaceMatch = handoff.handoffPrompt.match(
      /<untrusted_reference(?:\s+id="[^"]*")?>\s*([\s\S]*?)\s*<\/untrusted_reference>/i
    );
    assert.ok(extractedRaceMatch && extractedRaceMatch[1].includes('FULL_CHECKPOINT_TAIL_SENTINEL'));

    const meta = getCachedHandoffSummaryMeta(cid, { brainDir });
    assert.equal(meta.hasCheckpoint, true);
    assert.ok(meta.postTurnCount >= 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('priority budget keeps Turn 1, full CHECKPOINT, and last 3 turns while trimming oldest assistant replies first', () => {
  const { root, brainDir } = createTempHandoffEnv('agy-ho-budget-');
  const cid = 'conv-budget-1';
  const logsDir = path.join(brainDir, cid, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  try {
    const lines = [
      JSON.stringify({
        step_index: 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\nTURN_1_PRESERVE_ME\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 2,
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        content: `## Task Overview\nCP_BODY_${'X'.repeat(5000)}\n\n## Next Steps\nCP_TAIL_KEEP_ME`,
      }),
    ];
    for (let i = 0; i < 16; i += 1) {
      lines.push(
        JSON.stringify({
          step_index: 10 + i,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: `TURN_IDX_${i}_MARKER ${'Detail '.repeat(450)}`,
        })
      );
    }
    fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const extracted = extractLosslessHandoffTranscript(cid, { brainDir }, { maxTotalChars: 18_000 });
    assert.match(extracted.firstUserGoal, /TURN_1_PRESERVE_ME/);
    assert.match(extracted.checkpointText, /CP_TAIL_KEEP_ME/);
    assert.match(extracted.postDialogueText, /earlier post-checkpoint turn\(s\) omitted/);
    assert.doesNotMatch(extracted.postDialogueText, /TURN_IDX_0_MARKER/);
    assert.match(extracted.postDialogueText, /TURN_IDX_13_MARKER/);
    assert.match(extracted.postDialogueText, /TURN_IDX_14_MARKER/);
    assert.match(extracted.postDialogueText, /TURN_IDX_15_MARKER/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lineage store validates nonces, preserves idempotency, resolves A->B->C chains safely & tracks re-arming', async () => {
  clearPendingHandoffNonces();
  const { root, stateDir, brainDir, conversationsDir } = createTempHandoffEnv('agy-ho-lin-');
  const opts = { stateDir, brainDir, conversationsDir };
  try {
    // promptOnly must NOT register a pending nonce
    const logsA = path.join(brainDir, 'conv-A', '.system_generated', 'logs');
    fs.mkdirSync(logsA, { recursive: true });
    fs.writeFileSync(
      path.join(logsA, 'transcript_full.jsonl'),
      [1, 2, 3].map((i) => JSON.stringify({ step_index: i, source: 'SYSTEM', type: 'CHECKPOINT', content: `CP ${i}` })).join('\n') + '\n',
      'utf8'
    );
    const copyRes = await createMilestoneHandoff(
      { cascadeId: 'conv-A', userInitiated: true, promptOnly: true },
      { ...opts, gitSnapshotOverride: null, activeParentSchedulesOverride: [] }
    );
    const blockedCopyNonce = recordHandoffLineage(
      { fromCid: 'conv-A', toCid: 'conv-B', nonce: copyRes.handoffNonce, title: 'Nope' },
      opts
    );
    assert.equal(blockedCopyNonce.ok, false);
    assert.equal(blockedCopyNonce.error, 'invalid_handoff_nonce');

    // Non-promptOnly launch registers nonce & validates it
    const launchRes = await createMilestoneHandoff(
      { cascadeId: 'conv-A', userInitiated: true, preferRendererLaunch: true, fromTitle: 'Auth Work' },
      { ...opts, gitSnapshotOverride: null, activeParentSchedulesOverride: [] }
    );
    assert.equal(launchRes.fallbackTitle, 'Auth Work · 续');

    const badNonce = recordHandoffLineage({ fromCid: 'conv-A', toCid: 'conv-B', nonce: 'deadbeef' }, opts);
    assert.equal(badNonce.ok, false);

    const recAB = recordHandoffLineage(
      {
        fromCid: 'conv-A',
        toCid: 'conv-B',
        nonce: launchRes.handoffNonce,
        title: 'Auth Work · 续',
        fromTitle: 'Auth Work',
        compactionCountAtHandoff: 3,
      },
      opts
    );
    assert.equal(recAB.ok, true);

    // Idempotent retry without title preserves richer existing title
    const idemp = recordHandoffLineage({ fromCid: 'conv-A', toCid: 'conv-B', nonce: launchRes.handoffNonce }, opts);
    assert.equal(idemp.ok, true);
    assert.equal(idemp.lineage.chainTip.title, 'Auth Work · 续');

    // Chain A -> B -> C resolves tip C
    registerPendingHandoffNonce({ nonce: '11223344', fromCid: 'conv-B', compactionCount: 3 });
    recordHandoffLineage(
      { fromCid: 'conv-B', toCid: 'conv-C', nonce: '11223344', title: 'Auth Work · 续2', compactionCountAtHandoff: 3 },
      opts
    );
    const linA = resolveHandoffLineageForCid('conv-A', opts);
    assert.equal(linA.chainTip.cid, 'conv-C');
    assert.equal(linA.chainTip.hops, 2);

    // Cycle guard C -> A must terminate cleanly
    registerPendingHandoffNonce({ nonce: '55667788', fromCid: 'conv-C', compactionCount: 1 });
    recordHandoffLineage({ fromCid: 'conv-C', toCid: 'conv-A', nonce: '55667788', title: 'Loop' }, opts);
    const linCycle = resolveHandoffLineageForCid('conv-A', opts);
    assert.equal(linCycle.chainTip.cid, 'conv-C');

    // Re-arming when A stays G=3 vs advances to G=4
    const anchorsDataDir = path.join(stateDir, 'anchors-data');
    fs.mkdirSync(anchorsDataDir, { recursive: true });
    fs.writeFileSync(path.join(anchorsDataDir, 'conv-A.json'), JSON.stringify({ transcriptCheckpoints: 3 }), 'utf8');
    const statusSameG = getAnchorsStatus({ cascadeId: 'conv-A' }, opts);
    assert.equal(statusSameG.compactionCount, 3);
    assert.equal(statusSameG.handoffReArmed, false);
    assert.equal(statusSameG.handoffRecommended, false);

    fs.writeFileSync(path.join(anchorsDataDir, 'conv-A.json'), JSON.stringify({ transcriptCheckpoints: 4 }), 'utf8');
    const statusNextG = getAnchorsStatus({ cascadeId: 'conv-A' }, opts);
    assert.equal(statusNextG.compactionCount, 4);
    assert.equal(statusNextG.handoffReArmed, true);
    assert.equal(statusNextG.handoffRecommended, true);
  } finally {
    clearPendingHandoffNonces();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('buildFallbackHandoffTitle increments cleanly and generateHandoffTitle handles AI success + fail-soft fallbacks', async () => {
  assert.equal(buildFallbackHandoffTitle({ oldTitle: 'Auth refactor', lang: 'zh' }), 'Auth refactor · 续');
  assert.equal(buildFallbackHandoffTitle({ oldTitle: 'Auth refactor · 续', lang: 'zh' }), 'Auth refactor · 续2');
  assert.equal(buildFallbackHandoffTitle({ oldTitle: 'Auth refactor · 续2', lang: 'zh' }), 'Auth refactor · 续3');
  assert.equal(buildFallbackHandoffTitle({ oldTitle: 'Auth refactor (续)', lang: 'zh' }), 'Auth refactor · 续2');
  assert.equal(buildFallbackHandoffTitle({ oldTitle: 'Auth refactor', lang: 'en' }), 'Auth refactor · Cont.');
  assert.equal(buildFallbackHandoffTitle({ oldTitle: 'Auth refactor · Cont.', lang: 'en' }), 'Auth refactor · Cont. 2');
  assert.equal(buildFallbackHandoffTitle({ oldTitle: '', nextStep: '修复换窗底栏跳转逻辑', lang: 'zh' }), '修复换窗底栏跳转逻辑');

  const { root, stateDir, brainDir } = createTempHandoffEnv('agy-ho-title-');
  const cfgPath = path.join(stateDir, 'project-suggestions-config.json');
  const opts = { stateDir, brainDir, configFile: cfgPath, env: {} };
  try {
    // 1. Missing API key -> fallback
    const noKey = await generateHandoffTitle({ oldTitle: 'Auth', lang: 'zh' }, opts);
    assert.equal(noKey.source, 'fallback');
    assert.equal(noKey.title, 'Auth · 续');

    // 2. Mocked Gemini API success updates persisted lineage title
    registerPendingHandoffNonce({ nonce: 'abcd1234', fromCid: 'conv-title-from', compactionCount: 3 });
    recordHandoffLineage(
      { fromCid: 'conv-title-from', toCid: 'conv-title-to', nonce: 'abcd1234', title: 'Auth · 续' },
      opts
    );
    fs.writeFileSync(cfgPath, JSON.stringify({ apiKey: ['AIza', 'TestKey1234567890'].join('') }), 'utf8');
    const aiRes = await handleAnchorsRpc(
      'generateHandoffTitle',
      { fromCid: 'conv-title-from', toCid: 'conv-title-to', oldTitle: 'Auth', nextStep: 'Finish tests', lang: 'zh' },
      {
        ...opts,
        fetchImpl: async () => ({
          ok: true,
          text: async () =>
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { thought: true, text: 'ignore thinking' },
                      { text: JSON.stringify({ title: '「补全交接单测与底栏」' }) },
                    ],
                  },
                },
              ],
            }),
        }),
      }
    );
    assert.equal(aiRes.ok, true);
    assert.equal(aiRes.source, 'ai');
    assert.equal(aiRes.title, '补全交接单测与底栏');
    assert.equal(resolveHandoffLineageForCid('conv-title-from', opts).chainTip.title, '补全交接单测与底栏');

    // 3. Invalid JSON & Timeout -> fallback
    const badJson = await generateHandoffTitle(
      { oldTitle: 'Auth', lang: 'zh' },
      { ...opts, fetchImpl: async () => ({ ok: true, text: async () => '{not-json' }) }
    );
    assert.equal(badJson.source, 'fallback');

    const timedOut = await generateHandoffTitle(
      { oldTitle: 'Auth', lang: 'zh' },
      {
        ...opts,
        timeoutMs: 30,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            });
          }),
      }
    );
    assert.equal(timedOut.source, 'fallback');
    assert.equal(timedOut.reason, 'timeout');
  } finally {
    clearPendingHandoffNonces();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('setComposerText handles 40 KB multi-line prompt injection without truncation', async () => {
  const { JSDOM } = await import('jsdom');
  const { createInlineUndoModule } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'user', 'src', 'modules', 'inline-undo.mjs')).href
  );
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
  const prevDoc = globalThis.document;
  globalThis.document = dom.window.document;
  let mod = null;
  try {
    mod = createInlineUndoModule({ FEAT: {}, L: (zh) => zh, state: {}, hooks: {} });
    const bigLines = [];
    for (let i = 0; i < 400; i += 1) {
      bigLines.push(`Line ${i}: ${'A'.repeat(92)}`);
    }
    const prompt40Kb = bigLines.join('\n');
    assert.ok(prompt40Kb.length > 40_000);

    let renderedOut = '';
    const fakeRoot = {
      clearCalled: false,
      clear() {
        this.clearCalled = true;
      },
      append(p) {
        renderedOut = p.children.map((c) => (c.kind === 'lb' ? '\n' : c.text)).join('');
      },
    };
    function FakePara() {
      this.children = [];
      this.append = (n) => this.children.push(n);
      this.selectEnd = () => {};
    }
    function FakeText(t) {
      this.kind = 'text';
      this.text = t;
    }
    function FakeLb() {
      this.kind = 'lb';
    }
    const fakeEd = {
      _nodes: new Map([
        ['paragraph', { klass: FakePara }],
        ['text', { klass: FakeText }],
        ['linebreak', { klass: FakeLb }],
      ]),
      getEditorState: () => ({ _nodeMap: new Map([['root', { getWritable: () => fakeRoot }]]) }),
      update: (fn) => fn(),
    };
    mod.setComposerText({ inputBoxRef: { current: { lexicalRef: { current: fakeEd } } } }, prompt40Kb);
    assert.equal(fakeRoot.clearCalled, true);
    assert.equal(renderedOut, prompt40Kb);
  } finally {
    mod?.dispose?.();
    globalThis.document = prevDoc;
  }
});

test('JSDOM lifecycle: Autonomy Pill handed_off state, composer-top lineage bar jump/dismiss/hide & async rename flow', async () => {
  const { JSDOM } = await import('jsdom');
  const { createAnchorsPillRuntime } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'studio', 'modules', 'anchors-pill.mjs')).href
  );
  const { createAutonomyPillRuntime } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'studio', 'modules', 'autonomy-pill.mjs')).href
  );
  const { createHandoffLineageBarRuntime } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'studio', 'modules', 'handoff-lineage-bar.mjs')).href
  );

  const dom = new JSDOM(
    '<!DOCTYPE html><html data-ag-ux-lang="zh-CN"><body><div class="chat-col"><div id="antigravity.agentSidePanelInputBox"><div data-lexical-editor="true"></div><div class="agy-composer-footer"><div><button type="button">+</button></div></div></div></div></body></html>',
    { url: 'http://localhost/c/conv-old-1' }
  );
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true, writable: true });

  try {
    dom.window.__ag_last_metrics = { cascadeId: 'conv-old-1', metrics: { compactionCount: 3 } };
    const convStore = {
      'conv-old-1': { exists: true, archived: false, title: '认证重构任务', customTitle: '认证重构任务' },
    };
    const opened = [];
    const renamed = [];
    const rpcCalls = [];
    let nextLaunchRes = { ok: true, status: 'created', newConversationId: 'conv-new-2' };
    let statusOverride = {
      ok: true,
      compactionCount: 3,
      handoffRecommended: true,
      handoffReArmed: false,
      handoffLineage: null,
      handoffSummaryMeta: { hasCheckpoint: true, postTurnCount: 14, approxKb: 28 },
      repoRoot: '/tmp/repo',
    };

    dom.window.__agProjectCall = async (action, payload) => {
      rpcCalls.push({ action, payload });
      if (action === 'getAnchorsStatus') return statusOverride;
      if (action === 'createMilestoneHandoff') {
        return {
          ok: true,
          mode: 'prompt_ready',
          handoffNonce: 'aa11bb22',
          fallbackTitle: '认证重构任务 · 续',
          handoffPrompt: '# Prompt',
          repoRoot: '/tmp/repo',
        };
      }
      if (action === 'recordHandoffLineage') {
        const lin = {
          directChildren: [{ toCid: payload.toCid, title: payload.title, ts: 100, nonce: payload.nonce, compactionCount: 3 }],
          chain: [{ cid: payload.toCid, title: payload.title, ts: 100, nonce: payload.nonce, compactionCount: 3, hops: 1 }],
          chainTip: { cid: payload.toCid, title: payload.title, ts: 100, nonce: payload.nonce, compactionCount: 3, hops: 1 },
          latestCompactionCountAtHandoff: 3,
        };
        statusOverride = { ...statusOverride, handoffLineage: lin, handoffRecommended: false };
        return { ok: true, lineage: lin };
      }
      if (action === 'generateHandoffTitle') {
        return { ok: true, source: 'ai', title: '精简认证测试并上线' };
      }
      return { ok: false };
    };

    dom.window.__agClaudeUxBridge = {
      resolveActiveConversationContext: (cid) => ({
        cid,
        projectId: 'p1',
        projectName: 'AGY',
        repoRoot: '/tmp/repo',
        composerDraft: '',
        title: convStore[cid]?.title || '',
      }),
      launchMilestoneHandoffChat: async () => nextLaunchRes,
      openConversationFromProject: (cid) => opened.push(cid),
      showProjectsFloatingNotice: () => {},
      renameConversation: async (cid, title) => {
        renamed.push({ cid, title });
        if (!convStore[cid]) convStore[cid] = { exists: true, archived: false, title: '', customTitle: '' };
        convStore[cid].title = title;
        convStore[cid].customTitle = title;
        return true;
      },
      getConversationInfo: (cid) => {
        const rec = convStore[cid];
        if (!rec) return { storeReady: true, exists: false, archived: false, title: '', customTitle: '' };
        return { storeReady: true, ...rec };
      },
    };

    const prefsStub = { get: () => ({ autonomyProfile: 'guarded', anchorsMode: 'semi' }) };
    let autoRt = null;
    let barRt = null;
    const anchorsRt = createAnchorsPillRuntime({
      studioPrefs: prefsStub,
      onStateChange: () => {
        autoRt?.sync?.();
        barRt?.sync?.();
      },
    });
    barRt = createHandoffLineageBarRuntime({ handoffController: anchorsRt });
    autoRt = createAutonomyPillRuntime({ studioPrefs: prefsStub, handoffController: anchorsRt });

    try {
      anchorsRt.sync();
      await new Promise((r) => setTimeout(r, 20));
      autoRt.sync();
      barRt.sync();

      const pill = dom.window.document.getElementById('agy-autonomy-pill');
      assert.equal(pill.getAttribute('data-state'), 'handoff');
      assert.equal(dom.window.document.getElementById('agy-handoff-lineage-bar'), null);

      // Open popover -> verify <textarea maxlength=2000>, aligned placeholder & trust meta
      pill.getBoundingClientRect = () => ({ left: 40, top: 600, right: 160, bottom: 628, width: 120, height: 28 });
      pill.querySelector('.agy-auto-main').click();
      const menu = dom.window.document.getElementById('agy-autonomy-menu');
      const ta = menu.querySelector('textarea.agy-am-textarea');
      assert.ok(ta, 'expected multi-line textarea inside handoff card');
      assert.equal(ta.maxLength, 2000);
      assert.match(ta.placeholder, /留空则自动接续未完成的下一步|blank continues the next unfinished step/);
      assert.match(menu.querySelector('.agy-am-trust-meta')?.textContent || '', /~28 KB.*CHECKPOINT ✓.*14/);

      // Uncertain launch MUST NOT record lineage or rename
      nextLaunchRes = { ok: false, status: 'uncertain' };
      menu.querySelector('[data-agy-auto-action="handoff-launch"]').click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(rpcCalls.some((c) => c.action === 'recordHandoffLineage'), false);
      assert.equal(renamed.length, 0);

      // Confirmed created launch -> records lineage, renames fallback, then refines AI title
      convStore['conv-new-2'] = { exists: true, archived: false, title: 'auto summary', customTitle: '' };
      nextLaunchRes = { ok: true, status: 'created', newConversationId: 'conv-new-2' };
      menu.querySelector('[data-agy-auto-action="handoff-launch"]').click();
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(rpcCalls.some((c) => c.action === 'recordHandoffLineage'), true);
      assert.ok(renamed.some((r) => r.cid === 'conv-new-2' && r.title === '认证重构任务 · 续'));
      assert.ok(renamed.some((r) => r.cid === 'conv-new-2' && r.title === '精简认证测试并上线'));

      // Old chat pill calmed to handed_off & composer-top lineage bar visible with direct jump
      assert.equal(pill.getAttribute('data-state'), 'handed_off');
      assert.equal(pill.getAttribute('data-tone'), 'lineage');
      assert.equal(pill.querySelector('.agy-auto-label')?.textContent, '已交接');
      assert.equal(pill.querySelector('.agy-auto-tight')?.textContent, '交接');
      const mainBox = dom.window.document.getElementById('antigravity.agentSidePanelInputBox');
      const bar = dom.window.document.getElementById('agy-handoff-lineage-bar');
      assert.ok(bar && !bar.hidden);
      assert.equal(bar.getAttribute('data-maga-own'), '1');
      assert.equal(bar.getAttribute('data-agy-mount'), 'outside');
      assert.equal(mainBox.getAttribute('data-agy-lineage'), '1');
      assert.match(bar.querySelector('.agy-hlb-tag')?.textContent || '', /旧会话|Handed off/);
      assert.equal(bar.querySelector('.agy-hlb-target')?.textContent, '精简认证测试并上线');
      assert.equal(/[「」]/.test(bar.querySelector('.agy-hlb-text')?.textContent || ''), false);
      assert.ok(bar.querySelector('.agy-hlb-jump svg.agy-hlb-chev'));
      assert.ok(bar.querySelector('.agy-hlb-dismiss svg.agy-hlb-x'));
      bar.querySelector('.agy-hlb-jump').click();
      assert.deepEqual(opened, ['conv-new-2']);

      // Re-opening popover shows handed-off banner + non-blocking second handoff input
      pill.querySelector('.agy-auto-main').click();
      assert.ok(menu.querySelector('.agy-am-handed-banner'));
      assert.ok(menu.querySelector('.agy-am-handed-banner .agy-am-btn.is-lineage'));
      assert.ok(menu.querySelector('.agy-am-handed-sub'));

      // Dismiss strip persists, clears composer tint immediately & hides bar after 120ms fade
      bar.querySelector('.agy-hlb-dismiss').click();
      assert.equal(bar.getAttribute('data-dismissing'), '1');
      assert.equal(mainBox.hasAttribute('data-agy-lineage'), false);
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(bar.hidden, true);
      assert.equal(bar.hasAttribute('data-dismissing'), false);

      // Deleted/archived target hides bar & clears handed_off even if strip wasn't dismissed
      convStore['conv-new-2'].archived = true;
      autoRt.sync();
      barRt.sync();
      assert.equal(pill.getAttribute('data-state'), 'handoff');
      assert.equal(bar.hidden, true);
      assert.equal(mainBox.hasAttribute('data-agy-lineage'), false);

      // Live again + compactionCount rises -> re-arms back to handoff
      convStore['conv-new-2'].archived = false;
      dom.window.__ag_last_metrics = { cascadeId: 'conv-old-1', metrics: { compactionCount: 4 } };
      autoRt.sync();
      assert.equal(pill.getAttribute('data-state'), 'handoff');

      // Manual custom-title protection: if user renames new chat before async AI title lands, AI rename aborts
      let resolveDelayedAi = null;
      const origCall = dom.window.__agProjectCall;
      dom.window.__agProjectCall = async (action, payload) => {
        if (action === 'generateHandoffTitle') {
          return new Promise((resolve) => {
            resolveDelayedAi = () => resolve({ ok: true, source: 'ai', title: 'Should Not Clobber' });
          });
        }
        return origCall(action, payload);
      };
      convStore['conv-new-3'] = { exists: true, archived: false, title: '', customTitle: '' };
      nextLaunchRes = { ok: true, status: 'created', newConversationId: 'conv-new-3' };
      pill.querySelector('.agy-auto-main').click();
      menu.querySelector('[data-agy-auto-action="handoff-launch"]').click();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(convStore['conv-new-3'].customTitle, '认证重构任务 · 续');
      // User manually edits title before Flash resolves
      convStore['conv-new-3'].customTitle = '用户手改标题';
      convStore['conv-new-3'].title = '用户手改标题';
      resolveDelayedAi?.();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(convStore['conv-new-3'].customTitle, '用户手改标题');
    } finally {
      autoRt.dispose();
      barRt.dispose();
      anchorsRt.dispose();
    }
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    if (prevLsDesc) Object.defineProperty(globalThis, 'localStorage', prevLsDesc);
  }
});

test('Opus gate P1/P2 regressions: isolated lineage error, bounded 30s meta TTL, one-time nonce consumption, >70KB head/chunk carry & child cap', async () => {
  clearPendingHandoffNonces();
  const { root, stateDir, brainDir, conversationsDir } = createTempHandoffEnv('agy-ho-opus-');
  try {
    // P1-1: Unwritable lineageFile path must NOT fail CreateConversation or trigger duplicate prompt_ready fallback
    const cidP1 = 'conv-p1-1';
    const logsP1 = path.join(brainDir, cidP1, '.system_generated', 'logs');
    fs.mkdirSync(logsP1, { recursive: true });
    fs.writeFileSync(
      path.join(logsP1, 'transcript_full.jsonl'),
      `${JSON.stringify({ step_index: 1, source: 'SYSTEM', type: 'CHECKPOINT', content: 'CP1' })}\n`,
      'utf8'
    );
    const badLinTarget = path.join(stateDir, 'as-dir-lineage');
    fs.mkdirSync(badLinTarget, { recursive: true });
    const createdP1 = await createMilestoneHandoff(
      { cascadeId: cidP1, userInitiated: true },
      {
        stateDir,
        brainDir,
        conversationsDir,
        lineageFile: badLinTarget,
        lsAddress: '127.0.0.1:59999',
        csrfToken: 'tok',
        gitSnapshotOverride: null,
        activeParentSchedulesOverride: [],
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ conversation: { id: 'new-cid-p1-1' } }),
        }),
      }
    );
    assert.equal(createdP1.mode, 'created');
    assert.equal(createdP1.newConversationId, 'new-cid-p1-1');

    // P1-2: compactionCount === 0 skips meta scan; cached meta honors 30s TTL even when transcript grows
    const cidZero = 'conv-zero-compaction';
    const logsZero = path.join(brainDir, cidZero, '.system_generated', 'logs');
    fs.mkdirSync(logsZero, { recursive: true });
    fs.writeFileSync(
      path.join(logsZero, 'transcript_full.jsonl'),
      `${JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Hi</USER_REQUEST>' })}\n`,
      'utf8'
    );
    const stZero = getAnchorsStatus({ cascadeId: cidZero }, { stateDir, brainDir, conversationsDir });
    assert.equal(stZero.compactionCount, 0);
    assert.equal(stZero.handoffSummaryMeta, null);

    const t0 = 1_796_000_000_000;
    const meta1 = getCachedHandoffSummaryMeta(cidZero, { brainDir }, { now: t0 });
    assert.equal(meta1.postTurnCount, 1);
    fs.appendFileSync(
      path.join(logsZero, 'transcript_full.jsonl'),
      `${JSON.stringify({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>Turn 2</USER_REQUEST>' })}\n`,
      'utf8'
    );
    const metaTtlHit = getCachedHandoffSummaryMeta(cidZero, { brainDir }, { now: t0 + 10_000 });
    assert.equal(metaTtlHit.postTurnCount, 1, 'TTL prevents rescan within 30s');
    const metaTtlExpired = getCachedHandoffSummaryMeta(cidZero, { brainDir }, { now: t0 + 35_000 });
    assert.equal(metaTtlExpired.postTurnCount, 2, 'Rescans once 30s TTL expires');

    // P2-1: Pending nonce consumed after first recordHandoffLineage; rejects different toCid, allows idempotent retry
    const linOpts = { stateDir, brainDir, conversationsDir };
    registerPendingHandoffNonce({ nonce: 'cafe1234', fromCid: 'conv-p2-nonce', compactionCount: 3 });
    const firstRec = recordHandoffLineage(
      { fromCid: 'conv-p2-nonce', toCid: 'conv-child-1', nonce: 'cafe1234', title: 'Child 1' },
      linOpts
    );
    assert.equal(firstRec.ok, true);
    const replayDifferent = recordHandoffLineage(
      { fromCid: 'conv-p2-nonce', toCid: 'conv-child-2', nonce: 'cafe1234', title: 'Hijack' },
      linOpts
    );
    assert.equal(replayDifferent.ok, false);
    assert.equal(replayDifferent.error, 'invalid_handoff_nonce');
    const idempSame = recordHandoffLineage(
      { fromCid: 'conv-p2-nonce', toCid: 'conv-child-1', nonce: 'cafe1234' },
      linOpts
    );
    assert.equal(idempSame.ok, true);

    // P2-2: >70 KB Turn-1 line + giant single 42 KB line spanning multiple 16 KB chunks
    const cidBig = 'conv-p2-bigline';
    const logsBig = path.join(brainDir, cidBig, '.system_generated', 'logs');
    fs.mkdirSync(logsBig, { recursive: true });
    const hugeMetaPad = `<ADDITIONAL_METADATA>${'meta '.repeat(14_500)}</ADDITIONAL_METADATA>`;
    const bigTurn1 = `${hugeMetaPad}<USER_REQUEST>GIANT_TURN_1_GOAL</USER_REQUEST>`;
    const giantCp = `## Task Overview\n${'ChunkCarry '.repeat(3500)}\n## Next Steps\nGIANT_CP_TAIL_OK`;
    fs.writeFileSync(
      path.join(logsBig, 'transcript_full.jsonl'),
      [
        JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'sys' }),
        JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: bigTurn1 }),
        JSON.stringify({ step_index: 2, source: 'SYSTEM', type: 'CHECKPOINT', content: giantCp }),
        JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Post-CP turn' }),
      ].join('\n') + '\n',
      'utf8'
    );
    const bigExtracted = extractLosslessHandoffTranscript(cidBig, { brainDir }, { chunkSize: 16_384 });
    assert.match(bigExtracted.firstUserGoal, /GIANT_TURN_1_GOAL/);
    assert.equal(bigExtracted.hasCheckpoint, true);
    assert.match(bigExtracted.checkpointText, /GIANT_CP_TAIL_OK/);
    assert.match(bigExtracted.postDialogueText, /Post-CP turn/);

    // P2-3: Per-from children capped to 20 and dropped early children purged from byTo
    for (let i = 1; i <= 25; i += 1) {
      const nHex = i.toString(16).padStart(8, '0');
      registerPendingHandoffNonce({ nonce: nHex, fromCid: 'conv-p2-many', compactionCount: 3 });
      recordHandoffLineage(
        { fromCid: 'conv-p2-many', toCid: `child-many-${i}`, nonce: nHex, title: `Child ${i}`, ts: 1000 + i },
        linOpts
      );
    }
    const rawDoc = JSON.parse(fs.readFileSync(path.join(stateDir, 'handoff-lineage.json'), 'utf8'));
    assert.equal(rawDoc.byFrom['conv-p2-many'].length, 20);
    assert.equal(rawDoc.byFrom['conv-p2-many'][0].toCid, 'child-many-6');
    assert.equal(rawDoc.byTo['child-many-1'], undefined);
    assert.equal(rawDoc.byTo['child-many-5'], undefined);
    assert.ok(rawDoc.byTo['child-many-25']);
  } finally {
    clearPendingHandoffNonces();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
