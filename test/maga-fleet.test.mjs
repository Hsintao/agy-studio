import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FLEET_PLUGIN_FILES,
  handleFleetRpc,
  isFleetPluginInstalled,
  syncFleetPlugin,
} from '../studio/daemon/fleet-service.mjs';
import { buildBoostHandoffBrief, getOpusGateStatus } from '../studio/daemon/opus-gate-service.mjs';
import { evaluateHookEvent } from '../studio/plugin/maga-opus-gate/hooks/gate-check.mjs';
import { parseRunCommandOutcome, syncEscalationFromTranscript } from '../studio/plugin/maga-opus-gate/hooks/lib/escalation.mjs';
import { resolveAutonomyPillViewModel } from '../studio/modules/autonomy-pill.mjs';
import {
  appendBoostEscalateCardToFragment,
  computeBoostCardSig,
  dispatchNativeBoostSlash,
  hasNativeBoostSlashCommand,
} from '../studio/modules/boost-escalate-card.mjs';

const __filename = fileURLToPath(import.meta.url);
const REPO = fs.realpathSync.native(path.resolve(path.dirname(__filename), '..'));

const HOST_ALLOWED_AGENT_TOOLS = new Set([
  'read_file',
  'edit_file',
  'write_file',
  'run_command',
  'send_message',
  'search_web',
  'list_resources',
  'read_resource',
]);

const FORBIDDEN_DELEGATION_TOOLS = new Set([
  'invoke_subagent',
  'define_subagent',
  'manage_subagents',
  'swarm',
  'run_workflow',
]);

function parseSimpleYamlFrontmatter(mdText) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(mdText || ''));
  assert.ok(m, 'Missing YAML frontmatter block');
  const lines = m[1].split(/\r?\n/);
  const data = {};
  let activeArrayKey = '';
  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const arrItem = /^\s+-\s+(.+)$/.exec(rawLine);
    if (arrItem && activeArrayKey) {
      data[activeArrayKey].push(arrItem[1].trim().replace(/^['"]|['"]$/g, ''));
      continue;
    }
    activeArrayKey = '';
    const kv = /^([A-Za-z0-9_]+)\s*:\s*(.*)$/.exec(rawLine);
    assert.ok(kv, `Unexpected YAML frontmatter line: ${rawLine}`);
    const key = kv[1];
    const rawVal = kv[2].trim();
    if (!rawVal) {
      data[key] = [];
      activeArrayKey = key;
    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      data[key] = rawVal
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    } else if (rawVal === 'true') {
      data[key] = true;
    } else if (rawVal === 'false') {
      data[key] = false;
    } else {
      data[key] = rawVal.replace(/^['"]|['"]$/g, '');
    }
  }
  return data;
}

function makeTempDirs(prefix = 'maga-fleet-') {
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
    ...extra,
  };
}

test('L0 Static: maga-fleet agent frontmatter, tool allowlist, max_depth=1, rules <=1000B & hook/UI line ceilings', () => {
  const agentsDir = path.join(REPO, 'studio', 'plugin', 'maga-fleet', 'agents');
  const agentFiles = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(agentFiles, ['scout.md', 'verifier.md', 'worker.md']);

  for (const file of agentFiles) {
    const raw = fs.readFileSync(path.join(agentsDir, file), 'utf8');
    const fm = parseSimpleYamlFrontmatter(raw);
    assert.equal(typeof fm.name, 'string', `${file}: name required`);
    assert.ok(fm.name.length > 0, `${file}: non-empty name required`);
    assert.equal(typeof fm.description, 'string', `${file}: description required`);
    assert.ok(fm.description.length > 10, `${file}: descriptive description required`);
    assert.equal(fm.subagent, true, `${file}: subagent must be true`);
    assert.equal(fm.mainAgent, false, `${file}: mainAgent must be false`);
    assert.ok(['flash', 'pro', 'flash_lite'].includes(fm.model), `${file}: disallowed model '${fm.model}' (never inherit)`);
    assert.ok(Array.isArray(fm.tools) && fm.tools.length > 0, `${file}: non-empty tools allowlist required`);
    for (const tool of fm.tools) {
      assert.equal(HOST_ALLOWED_AGENT_TOOLS.has(tool), true, `${file}: unknown/unmapped host tool '${tool}'`);
      assert.equal(FORBIDDEN_DELEGATION_TOOLS.has(tool), false, `${file}: nested delegation tool '${tool}' forbidden`);
    }
  }

  const rulesPath = path.join(REPO, 'studio', 'plugin', 'maga-fleet', 'rules', 'AGENTS.md');
  const rulesStat = fs.statSync(rulesPath);
  const rulesText = fs.readFileSync(rulesPath, 'utf8');
  assert.ok(rulesStat.size > 0 && rulesStat.size <= 1000, `maga-fleet rules/AGENTS.md must be <=1000B, got ${rulesStat.size}`);
  assert.match(rulesText, /subagent or swarm worker.*do NOT spawn/i);

  const escSrc = fs.readFileSync(path.join(REPO, 'studio', 'plugin', 'maga-opus-gate', 'hooks', 'lib', 'escalation.mjs'), 'utf8');
  const relImports = [...escSrc.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
  for (const spec of relImports) {
    assert.ok(!spec.startsWith('../'), `escalation.mjs must stay inside hooks/: unexpected import '${spec}'`);
  }

  const gateLines = fs
    .readFileSync(path.join(REPO, 'studio', 'plugin', 'maga-opus-gate', 'hooks', 'gate-check.mjs'), 'utf8')
    .split('\n').length;
  assert.ok(gateLines < 1500, `gate-check.mjs must be <1500 lines (got ${gateLines})`);

  const pillLines = fs.readFileSync(path.join(REPO, 'studio', 'modules', 'autonomy-pill.mjs'), 'utf8').split('\n').length;
  assert.ok(pillLines < 2000, `autonomy-pill.mjs must be <2000 lines (got ${pillLines})`);
});

test('fleet-service syncs all maga-fleet files atomically, prunes stale files & removes cleanly', async () => {
  const dirs = makeTempDirs('fleet-sync-');
  try {
    assert.equal(isFleetPluginInstalled({ pluginsDir: dirs.pluginsDir }), false);

    const stale = path.join(dirs.pluginsDir, 'maga-fleet', 'agents', 'stale-old.md');
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, 'stale\n', 'utf8');

    const synced = await handleFleetRpc('syncFleetPlugin', {}, { pluginsDir: dirs.pluginsDir });
    assert.equal(synced.ok, true);
    assert.equal(synced.installed, true);
    assert.equal(fs.existsSync(stale), false, 'stale agent file must be pruned');
    for (const rel of FLEET_PLUGIN_FILES) {
      assert.equal(fs.existsSync(path.join(dirs.pluginsDir, 'maga-fleet', rel)), true, `missing synced ${rel}`);
    }
    assert.equal(isFleetPluginInstalled({ pluginsDir: dirs.pluginsDir }), true);

    const badRpc = await handleFleetRpc('unknownAction', {}, { pluginsDir: dirs.pluginsDir });
    assert.equal(badRpc.ok, false);

    const removed = syncFleetPlugin({ remove: true }, { pluginsDir: dirs.pluginsDir });
    assert.equal(removed.ok, true);
    assert.equal(removed.installed, false);
    assert.equal(isFleetPluginInstalled({ pluginsDir: dirs.pluginsDir }), false);
  } finally {
    dirs.cleanup();
  }
});

test('Escalation Ladder: Rung 1 PreInvocation -> Rung 2 Boost proposal, benign read-only preservation, cmdFamily clear & child skip', () => {
  const dirs = makeTempDirs('fleet-esc-');
  const cid = 'conv_esc_123456';
  const childCid = 'conv_sub_654321';
  const opts = makeHookOpts(dirs);
  fs.writeFileSync(dirs.prefsFile, JSON.stringify({ opusGateMode: 'semi', opusGateModel: 'opus' }), 'utf8');

  try {
    // 1. Subagent / child conversation must be completely skipped for PreInvocation and PostToolUse
    for (let i = 0; i < 6; i += 1) {
      evaluateHookEvent(
        {
          hookEventName: 'PostToolUse',
          conversationId: childCid,
          parentConversationId: cid,
          isSubagent: true,
          toolCall: { name: 'run_command', args: { CommandLine: 'node --test test/a.test.mjs' } },
          error: 'AssertionError: child fail',
        },
        opts
      );
    }
    assert.deepEqual(
      evaluateHookEvent(
        { hookEventName: 'PreInvocation', conversationId: childCid, parentConversationId: cid, isSubagent: true },
        opts
      ),
      {}
    );
    assert.equal(fs.existsSync(path.join(dirs.proposalsDir, `${childCid}.json`)), false);

    // 2. Three failures of same errorSig with intervening benign read-only `ls` & `git status` -> Rung 1 only
    for (let i = 1; i <= 2; i += 1) {
      evaluateHookEvent(
        {
          hookEventName: 'PostToolUse',
          conversationId: cid,
          toolCall: { name: 'run_command', args: { CommandLine: 'node --test test/foo.test.mjs' } },
          error: `TypeError: bad \`offset\` at foo.mjs:${10 + i}`,
        },
        opts
      );
      evaluateHookEvent(
        {
          hookEventName: 'PostToolUse',
          conversationId: cid,
          toolCall: { name: 'run_command', args: { CommandLine: i === 1 ? 'ls -la' : 'git status --short' } },
          error: '',
        },
        opts
      );
    }
    assert.deepEqual(evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid }, opts), {});

    evaluateHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: cid,
        toolCall: { name: 'run_command', args: { CommandLine: 'node --test test/foo.test.mjs' } },
        error: 'TypeError: bad `offset` at foo.mjs:19',
      },
      opts
    );
    assert.equal(fs.existsSync(path.join(dirs.proposalsDir, `${cid}.json`)), false, 'Rung 1 must NOT write Opus/Boost proposal');
    assert.deepEqual(
      evaluateHookEvent({ hookEventName: 'Stop', conversationId: cid, terminationReason: 'NO_TOOL_CALL' }, opts),
      {},
      'Stop must stay quiet at Rung 1'
    );

    // 3. PreInvocation injects Rung 1 systemMessage exactly once
    const pre1 = evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid }, opts);
    assert.equal(Array.isArray(pre1.injectSteps), true);
    assert.match(pre1.injectSteps[0].systemMessage.systemMessage, /\[MAGA Escalation · Rung 1\].*invoke_subagent/);
    assert.deepEqual(evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid }, opts), {});

    // 4. Two more failures after Rung 1 -> Rung 2 debug proposal with recommendBoost: true
    for (let j = 0; j < 2; j += 1) {
      evaluateHookEvent(
        {
          hookEventName: 'PostToolUse',
          conversationId: cid,
          toolCall: { name: 'run_command', args: { CommandLine: 'node --test test/foo.test.mjs' } },
          error: 'TypeError: bad `offset` at foo.mjs:25',
        },
        opts
      );
    }
    const propPath = path.join(dirs.proposalsDir, `${cid}.json`);
    const prop = JSON.parse(fs.readFileSync(propPath, 'utf8'));
    assert.equal(prop.kind, 'debug');
    assert.equal(prop.escalationRung, 2);
    assert.equal(prop.recommendBoost, true);
    assert.equal(prop.errorSigCount, 5);
    assert.equal(prop.errorSig.includes('`'), false);

    // 5. Dismissing old errorSig proposal then hitting a DIFFERENT errorSig loop emits fresh proposal
    fs.writeFileSync(propPath, JSON.stringify({ ...prop, dismissed: true, dismissedDiffHash: prop.diffHash }), 'utf8');
    for (let k = 0; k < 5; k += 1) {
      evaluateHookEvent(
        {
          hookEventName: 'PostToolUse',
          conversationId: cid,
          toolCall: { name: 'run_command', args: { CommandLine: 'pytest tests/test_bar.py' } },
          error: 'AssertionError: mismatch in bar',
        },
        opts
      );
    }
    const prop2 = JSON.parse(fs.readFileSync(propPath, 'utf8'));
    assert.equal(prop2.dismissed, false);
    assert.notEqual(prop2.diffHash, prop.diffHash);
    assert.match(prop2.errorSig, /AssertionError: mismatch in bar/);

    // 6. getOpusGateStatus exposes escalation fields cleanly
    const status = getOpusGateStatus({ cascadeId: cid }, { ...opts, studioPrefs: { opusGateMode: 'semi', opusGateModel: 'opus' } });
    assert.equal(status.proposal?.recommendBoost, true);
    assert.equal(status.proposal?.escalationRung, 2);

    // 7. Succeeding test runner clears escalation & dismisses active debug proposal
    evaluateHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: cid,
        toolCall: { name: 'run_command', args: { CommandLine: 'pytest tests/test_bar.py' } },
        error: '',
      },
      opts
    );
    const clearedProp = JSON.parse(fs.readFileSync(propPath, 'utf8'));
    assert.equal(clearedProp.dismissed, true);
  } finally {
    dirs.cleanup();
  }
});

test('buildBoostHandoffBrief distills Lineage Charter goal, guardrails & sanitized failure signature under budget', async () => {
  const dirs = makeTempDirs('fleet-brief-');
  const cid = 'conv_boost_brief_1';
  const rootCid = 'conv_boost_root_0';
  try {
    fs.mkdirSync(dirs.proposalsDir, { recursive: true });
    fs.mkdirSync(path.join(dirs.stateDir, 'lineage-charter'), { recursive: true });
    fs.writeFileSync(
      path.join(dirs.stateDir, 'handoff-lineage.json'),
      JSON.stringify({ edges: [{ rootCid, fromCid: rootCid, toCid: cid, ts: 1000 }] }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dirs.stateDir, 'lineage-charter', `${rootCid}.json`),
      JSON.stringify({
        rootGoal: 'Eliminate async race in worker pool shutdown',
        guardrails: [{ text: 'Never mutate main checkout' }, { text: 'Keep tests hermetic under mkdtemp' }],
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dirs.proposalsDir, `${cid}.json`),
      JSON.stringify({
        kind: 'debug',
        escalationRung: 2,
        recommendBoost: true,
        errorSig: 'ERR `pool` leaked timer handle',
        errorSigCount: 5,
        highRiskFiles: ['studio/core/kernel.mjs'],
        ts: Date.now(),
        dismissed: false,
      }),
      'utf8'
    );

    const res = await buildBoostHandoffBrief(
      { cascadeId: cid, note: 'Focus on cleanup order' },
      { stateDir: dirs.stateDir, proposalsDir: dirs.proposalsDir, allowAnyDir: true }
    );
    assert.equal(res.ok, true);
    assert.ok(res.brief.length > 40 && res.brief.length <= 1600);
    assert.equal(res.brief.includes('`'), false);
    assert.match(res.brief, /Eliminate async race in worker pool shutdown/);
    assert.match(res.brief, /5x/);
    assert.match(res.brief, /Never mutate main checkout/);
    assert.match(res.brief, /Focus on cleanup order/);
  } finally {
    dirs.cleanup();
  }
});

test('Boost ViewModel gating, Pure-DOM persistent textarea & native SlashCommandScopeItem /boost dispatch', () => {
  const boostVm = resolveAutonomyPillViewModel({
    cid: 'c1',
    isZh: true,
    review: {
      boostAvailable: true,
      proposal: { key: 'k1', kind: 'debug', recommendBoost: true, errorSigCount: 5 },
    },
  });
  assert.equal(boostVm.state, 'boost');
  assert.equal(boostVm.tone, 'warn');
  assert.equal(boostVm.label, '建议 /boost');

  const freeTierVm = resolveAutonomyPillViewModel({
    cid: 'c1',
    isZh: false,
    review: {
      boostAvailable: false,
      proposal: { key: 'k1', kind: 'debug', recommendBoost: true, model: 'opus' },
    },
  });
  assert.equal(freeTierVm.state, 'review');

  // Native SlashCommandScopeItem dispatch & safe false when /boost is absent
  const submitted = [];
  const boostInfo = { name: 'boost', description: 'Deep reasoning' };
  const makeFakeBox = (slashCommandItems) => ({
    __reactFiber$test: {
      memoizedProps: {
        slashCommandItems,
        handleSubmit: (items, atts, cb) => {
          submitted.push({ items, atts, cb });
          return Promise.resolve();
        },
      },
      return: null,
    },
  });
  const boxWithoutBoost = makeFakeBox([{ title: 'compact', info: { name: 'compact' } }]);
  assert.equal(hasNativeBoostSlashCommand(boxWithoutBoost), false);
  assert.equal(dispatchNativeBoostSlash(boxWithoutBoost, 'fix bug'), false);

  const boxWithBoost = makeFakeBox([{ title: 'boost', info: boostInfo }]);
  assert.equal(hasNativeBoostSlashCommand(boxWithBoost), true);
  assert.equal(dispatchNativeBoostSlash(boxWithBoost, 'fix race condition'), true);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].items[0].chunk.value.scopeItem.case, 'slashCommand');
  assert.deepEqual(submitted[0].items[0].chunk.value.scopeItem.value.info, boostInfo);
  assert.equal(submitted[0].items[1].chunk.value, ' fix race condition');

  // Minimal Pure-DOM test for persistent textarea across editing toggles
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      disabled: false,
      rows: 0,
      maxLength: 0,
      placeholder: '',
      attrs: {},
      children: [],
      listeners: {},
      ownerDocument: null,
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      getAttribute(k) {
        return this.attrs[k] ?? null;
      },
      addEventListener(ev, fn) {
        this.listeners[ev] = fn;
      },
      append(...els) {
        this.children.push(...els);
      },
      appendChild(el) {
        this.children.push(el);
        return el;
      },
    };
    return node;
  };
  const fakeDoc = { activeElement: null, createElement: (t) => { const n = makeNode(t); n.ownerDocument = fakeDoc; return n; } };
  const prevDoc = globalThis.document;
  globalThis.document = fakeDoc;
  try {
    const frag = { ownerDocument: fakeDoc, children: [], appendChild(el) { this.children.push(el); return el; } };
    const boostState = { editing: true, brief: 'Initial brief', draft: 'User edited brief', textareaEl: null };
    let latestDraft = '';
    const card = appendBoostEscalateCardToFragment(frag, {
      cid: 'c1',
      prop: { key: 'k1', errorSig: 'ERR fail', errorSigCount: 5 },
      boostState,
      isZh: false,
      onDraftChange: (v) => {
        latestDraft = v;
      },
    });
    assert.ok(card);
    assert.ok(boostState.textareaEl, 'textareaEl cached for persistent DOM');
    assert.equal(boostState.textareaEl.value, 'User edited brief');
    boostState.textareaEl.value = 'User typed more';
    boostState.textareaEl.listeners.input();
    assert.equal(latestDraft, 'User typed more');
    assert.ok(computeBoostCardSig({ key: 'k1', errorSigCount: 5 }, boostState).includes('boost:k1'));
  } finally {
    globalThis.document = prevDoc;
  }
});

test('transcript escalation sync handles empty PostToolUse payload.error on exit!=0, preserves counts across ls/cat, and triggers Rung 1 -> Rung 2', () => {
  const dirs = makeTempDirs('fleet-transcript-');
  const cid = 'conv_transcript_esc_1';
  const transcriptPath = path.join(dirs.root, 'transcript.jsonl');
  const opts = makeHookOpts(dirs, { transcriptPath });

  const appendJsonl = (obj) => fs.appendFileSync(transcriptPath, `${JSON.stringify(obj)}\n`, 'utf8');
  const checkCmd = JSON.stringify('cd /tmp/eval && node check.mjs');

  try {
    fs.writeFileSync(dirs.prefsFile, JSON.stringify({ opusGateMode: 'semi', opusGateCheckpoints: { debug: true } }), 'utf8');

    // Unit check for parseRunCommandOutcome
    assert.deepEqual(
      parseRunCommandOutcome('Created At: 2026-12-05\nCommand exited with code 1.\n\nCommand output:\nERR_FRAME_CHECKSUM: frame 101 mismatch\r\n'),
      { exitCode: 1, errText: 'ERR_FRAME_CHECKSUM: frame 101 mismatch' }
    );
    assert.deepEqual(parseRunCommandOutcome('Command exited with code 0.\n\nCommand output:\nPASS'), { exitCode: 0, errText: '' });
    assert.equal(parseRunCommandOutcome('Showing lines 1-10 of 10'), null);

    // Failures 1 & 2 interleaved with benign ls/cat; PostToolUse sends empty `error` when exit != 0
    appendJsonl({ step_index: 0, type: 'USER_INPUT', status: 'DONE' });
    appendJsonl({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: checkCmd } }] });
    appendJsonl({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_FRAME_CHECKSUM: frame 101 mismatch\n' });
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, transcriptPath, toolCall: { name: 'run_command', args: { CommandLine: 'cd /tmp/eval && node check.mjs' } }, error: '' }, opts);

    // Inspect with ls + cat in parallel (exit 0 benign read-only)
    appendJsonl({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: JSON.stringify('ls -la /tmp/eval') } },
        { name: 'run_command', args: { CommandLine: JSON.stringify('cat /tmp/eval/check.mjs') } },
      ],
    });
    appendJsonl({ step_index: 4, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.\n\nCommand output:\ntotal 8' });
    appendJsonl({ step_index: 5, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.\n\nCommand output:\nprocess.exit(1);' });
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, transcriptPath, toolCall: { name: 'run_command', args: { CommandLine: 'ls -la /tmp/eval' } }, error: '' }, opts);
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, transcriptPath, toolCall: { name: 'run_command', args: { CommandLine: 'cat /tmp/eval/check.mjs' } }, error: '' }, opts);

    // Failure #2 -> PreInvocation deferred flush (simulate transcript written right before PreInvocation)
    appendJsonl({ step_index: 6, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: checkCmd } }] });
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, transcriptPath, toolCall: { name: 'run_command', args: { CommandLine: 'cd /tmp/eval && node check.mjs' } }, error: '' }, opts);
    appendJsonl({ step_index: 7, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_FRAME_CHECKSUM: frame 101 mismatch\n' });
    assert.deepEqual(evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath }, opts), {});

    // Failure #3 -> PreInvocation injects [MAGA Escalation · Rung 1]
    appendJsonl({ step_index: 8, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: checkCmd } }] });
    appendJsonl({ step_index: 9, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_FRAME_CHECKSUM: frame 101 mismatch\n' });
    const preRung1 = evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath }, opts);
    assert.equal(Array.isArray(preRung1.injectSteps), true);
    assert.match(preRung1.injectSteps[0].systemMessage.systemMessage, /\[MAGA Escalation · Rung 1\].*ERR_FRAME_CHECKSUM: frame 101 mismatch/);

    // Failures #4 & #5 (with #5 synced on Stop before model stops) -> Rung 2 debug proposal with recommendBoost: true
    appendJsonl({ step_index: 10, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: checkCmd } }] });
    appendJsonl({ step_index: 11, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_FRAME_CHECKSUM: frame 101 mismatch\n' });
    assert.deepEqual(evaluateHookEvent({ hookEventName: 'PreInvocation', conversationId: cid, transcriptPath }, opts), {});

    appendJsonl({ step_index: 12, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: checkCmd } }] });
    evaluateHookEvent({ hookEventName: 'PostToolUse', conversationId: cid, transcriptPath, toolCall: { name: 'run_command', args: { CommandLine: 'cd /tmp/eval && node check.mjs' } }, error: '' }, opts);
    appendJsonl({ step_index: 13, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_FRAME_CHECKSUM: frame 101 mismatch\n' });
    evaluateHookEvent({ hookEventName: 'Stop', conversationId: cid, transcriptPath, terminationReason: 'NO_TOOL_CALL' }, opts);

    const prop = JSON.parse(fs.readFileSync(path.join(dirs.proposalsDir, `${cid}.json`), 'utf8'));
    assert.equal(prop.kind, 'debug');
    assert.equal(prop.escalationRung, 2);
    assert.equal(prop.recommendBoost, true);
    assert.equal(prop.errorSigCount, 5);
    assert.match(prop.errorSig, /ERR_FRAME_CHECKSUM: frame 101 mismatch/);

    const convSaved = JSON.parse(fs.readFileSync(path.join(dirs.pluginDataDir, `${cid}.json`), 'utf8'));
    assert.equal(convSaved.escalation.lastTranscriptStepIdx, 13);

    // syncEscalationFromTranscript is idempotent on subsequent calls
    assert.equal(syncEscalationFromTranscript(convSaved, transcriptPath).processed, 0);
  } finally {
    dirs.cleanup();
  }
});

test('transcript escalation handles CANCELED/INVALID/tail RUNNING steps, batch failure+fix suppression, errText sync order & misaligned exit codes', () => {
  const dirs = makeTempDirs('fleet-opus-fixes-');
  const transcriptPath = path.join(dirs.root, 'transcript.jsonl');
  const opts = makeHookOpts(dirs, { transcriptPath });
  const appendJsonl = (obj) => fs.appendFileSync(transcriptPath, `${JSON.stringify(obj)}\n`, 'utf8');

  try {
    fs.writeFileSync(dirs.prefsFile, JSON.stringify({ opusGateMode: 'semi', opusGateCheckpoints: { debug: true } }), 'utf8');

    // P1: CANCELED, INVALID, and non-final RUNNING steps advance cursor without stalling; tail RUNNING breaks until finished
    const conv1 = { consecutiveErrors: 0, lastErrorSig: '' };
    appendJsonl({ step_index: 0, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node a.mjs' } }] });
    appendJsonl({ step_index: 1, type: 'GENERIC', status: 'CANCELED', content: 'Canceled by user' });
    appendJsonl({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node b.mjs' } }] });
    appendJsonl({ step_index: 3, type: 'GENERIC', status: 'INVALID', content: '' });
    appendJsonl({ step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node bg.mjs' } }] });
    appendJsonl({ step_index: 5, type: 'GENERIC', status: 'RUNNING', content: 'Background job started' });
    appendJsonl({ step_index: 6, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node test.mjs' } }] });
    appendJsonl({ step_index: 7, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_AFTER_CANCELED: boom' });
    // P2-3: misaligned meta (read_file) whose content still contains Command exited with code 1
    appendJsonl({ step_index: 8, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'read_file', args: { Path: '/tmp/x.mjs' } }] });
    appendJsonl({ step_index: 9, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_AFTER_CANCELED: boom' });
    // Tail RUNNING step at the end should pause before advancing past step 11
    appendJsonl({ step_index: 10, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node test.mjs' } }] });
    appendJsonl({ step_index: 11, type: 'GENERIC', status: 'RUNNING', content: 'Still running...' });

    const r1 = syncEscalationFromTranscript(conv1, transcriptPath);
    assert.equal(r1.processed, 2);
    assert.equal(conv1.escalation.lastTranscriptStepIdx, 9, 'must advance past CANCELED/INVALID/non-final RUNNING and stop cleanly at tail RUNNING');
    assert.equal(conv1.consecutiveErrors, 2);
    assert.equal(
      Object.values(conv1.escalation.errorCounts).reduce((sum, e) => sum + e.count, 0),
      2
    );

    // P2-1: single batch with 5x failure followed by 1x exit 0 test clear must emit NO stale Rung-2 event
    const tp2 = path.join(dirs.root, 't-batch.jsonl');
    const conv2 = { consecutiveErrors: 0, lastErrorSig: '' };
    const lines2 = [];
    let s = 0;
    for (let i = 0; i < 5; i += 1) {
      lines2.push(JSON.stringify({ step_index: s++, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node --test foo.test.mjs' } }] }));
      lines2.push(JSON.stringify({ step_index: s++, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_BATCH_LOOP: fail' }));
    }
    lines2.push(JSON.stringify({ step_index: s++, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node --test foo.test.mjs' } }] }));
    lines2.push(JSON.stringify({ step_index: s++, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.\n\nCommand output:\nPASS' }));
    fs.writeFileSync(tp2, `${lines2.join('\n')}\n`, 'utf8');

    const r2 = syncEscalationFromTranscript(conv2, tp2);
    assert.equal(r2.rung2Events.length, 0, 'resolved Rung-2 error within batch must not return stale rung2Events');
    assert.equal(r2.shouldDismissDebug, true);

    // P2-2: PostToolUse with non-empty errText at stepIdx=5 syncs earlier transcript stepIdx=4 before advancing watermark
    const tp3 = path.join(dirs.root, 't-errtext.jsonl');
    fs.writeFileSync(
      tp3,
      [
        JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node t1.mjs' } }, { name: 'run_command', args: { CommandLine: 'node t2.mjs' } }] }),
        JSON.stringify({ step_index: 4, type: 'GENERIC', status: 'DONE', content: 'Command exited with code 1.\n\nCommand output:\nERR_PARALLEL: first failed' }),
      ].join('\n') + '\n',
      'utf8'
    );
    const cid3 = 'conv_errtext_sync_order';
    evaluateHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: cid3,
        stepIdx: 5,
        transcriptPath: tp3,
        toolCall: { name: 'run_command', args: { CommandLine: 'node t2.mjs' } },
        error: 'ERR_PARALLEL: second failed',
      },
      { ...opts, transcriptPath: tp3 }
    );
    const saved3 = JSON.parse(fs.readFileSync(path.join(dirs.pluginDataDir, `${cid3}.json`), 'utf8'));
    assert.equal(saved3.escalation.lastTranscriptStepIdx, 5);
    assert.equal(Object.keys(saved3.escalation.errorCounts).length, 2, 'earlier step 4 must not be skipped when step 5 carries errText');
  } finally {
    dirs.cleanup();
  }
});
