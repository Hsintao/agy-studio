/**
 * Hermetic Regression Suite for AGY Studio Adaptive Domain-Agnostic Project Governance:
 * - Neighborhood + all-domain repository probe (`app | infra | exploration | prototype | docs` + `liveCheckout | shared | remoteBlast`)
 * - User Persona persistence & 2D conflict resolution (`Floor vs Experience`)
 * - Explicit `gates` decoupling in `maga-anchors` (`shellLocks`) & `maga-opus-gate` (`review`) with legacy backward-compatibility
 * - Domain-agnostic Counterfactual Policy Replay (I12 CoT isolation, secret/IP redaction, cwd confidence, zero disk mutation)
 * - Universal CLI `bin/gov.mjs` (`probe | replay | plan | apply | rollback | persona`) & `git-guard.mjs` `force_ask` / tamper boundaries
 * - Daemon RPCs (`probeProjectGovernance`, `replayProjectGovernance`), badge recommendation & `syncGitWorkflowPlugin`
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { evaluateLocksPreToolUse } from '../studio/plugin/maga-anchors/hooks/anchor-guard.mjs';
import { evaluateHookEvent } from '../studio/plugin/maga-opus-gate/hooks/gate-check.mjs';
import { evaluateHookPayload } from '../studio/plugin/maga-git-workflow/hooks/git-guard.mjs';
import {
  composeGovernanceRecommendation,
  inferPassiveUserPrior,
  probeProjectNeighborhood,
  readUserGovernancePersona,
  writeUserGovernancePersona,
} from '../studio/plugin/maga-git-workflow/lib/governance-probe.mjs';
import {
  normalizeReplayScanText,
  runCounterfactualReplay,
} from '../studio/plugin/maga-git-workflow/lib/governance-replay.mjs';
import { sanitizeProjectGates } from '../studio/plugin/maga-git-workflow/lib/repo-profile.mjs';
import { evaluateGovernanceEvolution } from '../studio/plugin/maga-git-workflow/lib/governance-evolution.mjs';
import { normalizePolicyKey } from '../studio/plugin/maga-git-workflow/lib/worktree-core.mjs';
import {
  getProjectWorkflowPolicyBadgeAsync,
  handleGitWorkflowRpc,
  isGitWorkflowPluginInstalled,
  loadGitWorkflowPolicy,
  setGitWorkflowPolicy,
  syncGitWorkflowPlugin,
} from '../studio/daemon/git-workflow-service.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const GOV_CLI = path.join(REPO_ROOT, 'studio', 'plugin', 'maga-git-workflow', 'bin', 'gov.mjs');
const realpathNative = fs.realpathSync.native || fs.realpathSync;

function makeTempDir(prefix = 'maga-agov-') {
  return realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function createTempRepo(prefix = 'maga-agov-repo-', parentDir = '') {
  const dir = parentDir
    ? realpathNative(fs.mkdtempSync(path.join(parentDir, prefix)))
    : makeTempDir(prefix);
  const git = (...args) =>
    execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Repo\n', 'utf8');
  git('add', 'README.md');
  git('commit', '-m', 'init');
  return { dir, git };
}

test('All-domain neighborhood & repo probing covers greenfield inheritance, app, infra, docs, exploration, and liveCheckout', () => {
  const sandbox = makeTempDir('maga-agov-probe-');
  const fakeHome = path.join(sandbox, 'home');
  const stateDir = path.join(sandbox, 'state');
  const parentWorkspace = path.join(sandbox, 'projects');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(parentWorkspace, { recursive: true });

  try {
    // 1. Greenfield dir inherits sibling context under same parent dir
    const { dir: siblingApp } = createTempRepo('sibling-app-', parentWorkspace);
    const siblingKey = normalizePolicyKey(path.join(siblingApp, '.git'));
    const greenfieldDir = path.join(parentWorkspace, 'brand-new-service');
    fs.mkdirSync(greenfieldDir, { recursive: true });

    const policy = {
      defaultMode: 'observe',
      projects: {
        [siblingKey]: {
          mode: 'protect-main',
          profile: 'app-repo',
          archetype: 'app',
          displayRoot: siblingApp,
          commonDir: path.join(siblingApp, '.git'),
          localOnlyPaths: ['scratch', '.env.local'],
          updatedAt: Date.now(),
        },
      },
    };
    const greenProbe = probeProjectNeighborhood(greenfieldDir, {
      policy,
      stateDir,
      homeDir: fakeHome,
      launchAgentsDir: path.join(sandbox, 'no-agents'),
      sshConfigPath: '',
    });
    assert.equal(greenProbe.isGreenfield, true);
    assert.equal(greenProbe.matchedSibling?.name, path.basename(siblingApp));
    assert.equal(greenProbe.archetype, 'app');

    // 2. Brownfield Next.js + .github/workflows -> app + shared -> protect-main
    const { dir: webApp } = createTempRepo('web-app-', parentWorkspace);
    fs.writeFileSync(
      path.join(webApp, 'package.json'),
      JSON.stringify({ name: 'web-app', scripts: { test: 'node --test', build: 'vite build' } }),
      'utf8'
    );
    fs.mkdirSync(path.join(webApp, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(webApp, '.github', 'workflows', 'ci.yml'), 'on: push\n', 'utf8');
    const appProbe = probeProjectNeighborhood(webApp, { policy, stateDir, homeDir: fakeHome, launchAgentsDir: '', sshConfigPath: '' });
    assert.equal(appProbe.archetype, 'app');
    assert.equal(appProbe.traits.shared, true);
    assert.ok(appProbe.verifyCommands.includes('npm test'));

    // 3. Brownfield infra -> terraform + k8s + ssh aliases -> infra + remoteBlast
    const { dir: infraRepo } = createTempRepo('infra-ops-', parentWorkspace);
    fs.mkdirSync(path.join(infraRepo, 'k8s'), { recursive: true });
    fs.writeFileSync(path.join(infraRepo, 'main.tf'), 'resource "null_resource" "x" {}\n', 'utf8');
    const sshCfg = path.join(sandbox, 'ssh_config');
    fs.writeFileSync(sshCfg, 'Host prod-east\n  User deploy\nHost *\n  ServerAliveInterval 60\n', 'utf8');
    const infraProbe = probeProjectNeighborhood(infraRepo, {
      policy,
      stateDir,
      homeDir: fakeHome,
      launchAgentsDir: '',
      sshConfigPath: sshCfg,
    });
    assert.equal(infraProbe.archetype, 'infra');
    assert.equal(infraProbe.traits.remoteBlast, true);
    assert.deepEqual(infraProbe.sshHostAliases, ['prod-east']);

    // 4. Brownfield docs -> .obsidian + *.tex -> docs -> observe + shellLocks=hook + review=off
    const docsDir = path.join(parentWorkspace, 'paper-draft');
    fs.mkdirSync(path.join(docsDir, '.obsidian'), { recursive: true });
    fs.writeFileSync(path.join(docsDir, 'main.tex'), '\\documentclass{article}\n', 'utf8');
    const docsProbe = probeProjectNeighborhood(docsDir, { policy, stateDir, homeDir: fakeHome, launchAgentsDir: '', sshConfigPath: '' });
    assert.equal(docsProbe.archetype, 'docs');
    assert.ok(docsProbe.verifyCommands.includes('latexmk'));
    const docsRec = composeGovernanceRecommendation({
      archetype: docsProbe.archetype,
      traits: docsProbe.traits,
      userPersona: { gitExperience: 'standard', autonomyPosture: 'balanced', reviewGatePref: 'semi' },
      detectedSignals: docsProbe.signals,
      confidence: docsProbe.confidence,
    });
    assert.equal(docsRec.mode, 'observe');
    assert.equal(docsRec.gates.review, 'off');
    assert.equal(docsRec.gates.shellLocks, 'hook');

    // 5. Brownfield exploration -> torch + configs/ + checkpoints/ -> exploration + shellLocks=launcher
    const { dir: mlRepo } = createTempRepo('ml-exp-', parentWorkspace);
    fs.writeFileSync(path.join(mlRepo, 'requirements.txt'), 'torch>=2.3\ntransformers\n', 'utf8');
    fs.mkdirSync(path.join(mlRepo, 'configs'), { recursive: true });
    fs.mkdirSync(path.join(mlRepo, 'checkpoints'), { recursive: true });
    const mlProbe = probeProjectNeighborhood(mlRepo, { policy, stateDir, homeDir: fakeHome, launchAgentsDir: '', sshConfigPath: '' });
    assert.equal(mlProbe.archetype, 'exploration');
    const mlRec = composeGovernanceRecommendation({
      archetype: mlProbe.archetype,
      traits: mlProbe.traits,
      userPersona: { gitExperience: 'advanced', autonomyPosture: 'balanced', reviewGatePref: 'semi' },
      detectedSignals: mlProbe.signals,
      confidence: mlProbe.confidence,
    });
    assert.equal(mlRec.mode, 'observe');
    assert.equal(mlRec.gates.shellLocks, 'launcher');

    // 5b. Personal ~/.ssh/config aliases alone must NOT force remoteBlast=true on exploration repos
    const { dir: sshOnlyMlRepo } = createTempRepo('ml-ssh-only-', parentWorkspace);
    fs.writeFileSync(path.join(sshOnlyMlRepo, 'requirements.txt'), 'torch>=2.3\n', 'utf8');
    const sshOnlyProbe = probeProjectNeighborhood(sshOnlyMlRepo, {
      policy,
      stateDir,
      homeDir: fakeHome,
      launchAgentsDir: '',
      sshConfigPath: sshCfg,
    });
    assert.equal(sshOnlyProbe.archetype, 'exploration');
    assert.deepEqual(sshOnlyProbe.sshHostAliases, ['prod-east']);
    assert.equal(sshOnlyProbe.traits.remoteBlast, false, '~/.ssh/config aliases alone must not set remoteBlast');

    // 6. Live checkout -> daemon.mjs + install.mjs -> liveCheckout=true -> floor worktree-only
    const { dir: liveRepo } = createTempRepo('live-daemon-', parentWorkspace);
    fs.writeFileSync(path.join(liveRepo, 'daemon.mjs'), '// daemon\n', 'utf8');
    fs.writeFileSync(path.join(liveRepo, 'install.mjs'), '// install\n', 'utf8');
    fs.writeFileSync(path.join(liveRepo, 'package.json'), JSON.stringify({ name: 'live-svc', scripts: { test: 'node --test' } }), 'utf8');
    const liveProbe = probeProjectNeighborhood(liveRepo, { policy, stateDir, homeDir: fakeHome, launchAgentsDir: '', sshConfigPath: '' });
    assert.equal(liveProbe.traits.liveCheckout, true);
    const liveRec = composeGovernanceRecommendation({
      archetype: liveProbe.archetype,
      traits: liveProbe.traits,
      userPersona: { gitExperience: 'standard', autonomyPosture: 'balanced', reviewGatePref: 'semi' },
      detectedSignals: liveProbe.signals,
    });
    assert.equal(liveRec.mode, 'worktree-only');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test('2D Conflict Resolution & User Persona persistence enforce trait floors while adapting UX copy', () => {
  const stateDir = makeTempDir('maga-agov-persona-');
  try {
    // Write and read persona cleanly
    const written = writeUserGovernancePersona(
      { gitExperience: 'lightweight', autonomyPosture: 'balanced' },
      { stateDir }
    );
    assert.equal(written.ok, true);
    assert.equal(written.profile.reviewGatePref, 'semi');
    const readBack = readUserGovernancePersona({ stateDir });
    assert.equal(readBack.exists, true);
    assert.equal(readBack.profile.gitExperience, 'lightweight');

    // (a) lightweight user + shared app -> floor stays protect-main, plain language & agent-managed isolation enabled
    const recLightShared = composeGovernanceRecommendation({
      archetype: 'app',
      traits: { liveCheckout: false, shared: true, remoteBlast: false },
      userPersona: readBack.profile,
    });
    assert.equal(recLightShared.mode, 'protect-main');
    assert.equal(recLightShared.floorMode, 'protect-main');
    assert.equal(recLightShared.plainLanguageMode, true);
    assert.equal(recLightShared.agentManagedIsolation, true);
    assert.equal(recLightShared.gates.review, 'semi');
    assert.equal(recLightShared.gates.shellLocks, 'hook');

    // (b) advanced user + prototype -> stays observe (zero added ceremony)
    const recAdvProto = composeGovernanceRecommendation({
      archetype: 'prototype',
      traits: { liveCheckout: false, shared: false, remoteBlast: false },
      userPersona: { gitExperience: 'advanced', autonomyPosture: 'balanced', reviewGatePref: 'semi' },
    });
    assert.equal(recAdvProto.mode, 'observe');
    assert.equal(recAdvProto.gates.review, 'off');

    // (c) cautious user + docs -> respects cautious review gate
    const recCautiousDocs = composeGovernanceRecommendation({
      archetype: 'docs',
      traits: { liveCheckout: false, shared: false, remoteBlast: false },
      userPersona: { gitExperience: 'standard', autonomyPosture: 'cautious', reviewGatePref: 'auto' },
    });
    assert.equal(recCautiousDocs.mode, 'observe');
    assert.equal(recCautiousDocs.gates.review, 'auto');
    assert.equal(recCautiousDocs.gates.shellLocks, 'hook');

    // Passive prior detects fatigue + registered worktree-only projects
    const convWtDir = path.join(stateDir, 'conv-worktrees');
    fs.mkdirSync(convWtDir, { recursive: true });
    for (let i = 0; i < 3; i += 1) {
      fs.writeFileSync(path.join(convWtDir, `c-${i}.json`), JSON.stringify({ cid: `c-${i}` }), 'utf8');
    }
    fs.writeFileSync(
      path.join(stateDir, 'guard-fatigue-events.json'),
      JSON.stringify({ events: Array.from({ length: 6 }, () => ({ ts: Date.now() })) }),
      'utf8'
    );
    const prior = inferPassiveUserPrior({ stateDir, homeDir: stateDir, policy: { projects: {} } });
    assert.equal(prior.gitExperience, 'advanced');
    assert.equal(prior.autonomyPosture, 'high-autonomy');
    assert.equal(prior.reviewGatePref, 'off');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('Explicit gates decouple observe from research-only semantics in anchor-guard & gate-check while keeping legacy fallback', () => {
  const { dir: repo } = createTempRepo('maga-agov-gates-');
  const stateDir = makeTempDir('maga-agov-gates-state-');
  try {
    fs.mkdirSync(path.join(repo, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, '.agents', 'locks.json'),
      JSON.stringify({
        schema: 1,
        paramLocks: [{ id: 'env-prod', key: 'DEPLOY_ENV', expected: 'staging', quote: 'Keep staging only' }],
      }),
      'utf8'
    );
    const key = normalizePolicyKey(path.join(repo, '.git'));
    const policyFile = path.join(stateDir, 'git-workflow-policy.json');

    // 1. anchor-guard: observe + explicit gates.shellLocks='hook' ENFORCES run_command locks!
    fs.writeFileSync(
      policyFile,
      JSON.stringify({
        schema: 1,
        defaultMode: 'observe',
        projects: {
          [key]: {
            mode: 'observe',
            profile: 'research-cluster',
            archetype: 'infra',
            gates: { review: 'semi', shellLocks: 'hook' },
            displayRoot: repo,
            commonDir: path.join(repo, '.git'),
          },
        },
      }),
      'utf8'
    );
    const enforcedRes = evaluateLocksPreToolUse(
      {
        hookEventName: 'PreToolUse',
        cwd: repo,
        toolCall: { name: 'run_command', args: { CommandLine: 'DEPLOY_ENV=prod ./deploy.sh' } },
      },
      { stateDir }
    );
    assert.equal(enforcedRes.decision, 'force_ask');

    // anchor-guard: observe + explicit gates.shellLocks='launcher' skips run_command locks
    fs.writeFileSync(
      policyFile,
      JSON.stringify({
        schema: 1,
        defaultMode: 'observe',
        projects: {
          [key]: {
            mode: 'observe',
            archetype: 'exploration',
            gates: { review: 'off', shellLocks: 'launcher' },
            displayRoot: repo,
            commonDir: path.join(repo, '.git'),
          },
        },
      }),
      'utf8'
    );
    const launcherRes = evaluateLocksPreToolUse(
      {
        hookEventName: 'PreToolUse',
        cwd: repo,
        toolCall: { name: 'run_command', args: { CommandLine: 'DEPLOY_ENV=prod ./deploy.sh' } },
      },
      { stateDir }
    );
    assert.deepEqual(launcherRes, { decision: 'allow' });

    // 2. gate-check: observe + explicit gates.review='semi' emits review proposal on Stop (does NOT suppress)
    fs.writeFileSync(
      policyFile,
      JSON.stringify({
        schema: 1,
        defaultMode: 'observe',
        projects: {
          [key]: {
            mode: 'observe',
            archetype: 'app',
            gates: { review: 'semi', shellLocks: 'hook' },
            displayRoot: repo,
            commonDir: path.join(repo, '.git'),
          },
        },
      }),
      'utf8'
    );
    const prefsFile = path.join(stateDir, 'studio-prefs.json');
    const proposalsDir = path.join(stateDir, 'opus-gate-proposals');
    const pluginDataDir = path.join(stateDir, 'opus-gate-data');
    fs.writeFileSync(prefsFile, JSON.stringify({ opusGateMode: 'auto', opusGateModel: 'carbon' }), 'utf8');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'auth.mjs'), '// auth\n', 'utf8');

    evaluateHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-gates-semi',
        cwd: repo,
        toolCall: { name: 'edit_file', args: { Path: path.join(repo, 'src', 'auth.mjs') } },
      },
      { stateDir, studioPrefsFile: prefsFile, proposalsDir, pluginDataDir }
    );
    const stopSemi = evaluateHookEvent(
      { hookEventName: 'Stop', conversationId: 'conv-gates-semi', cwd: repo, terminationReason: 'NO_TOOL_CALL' },
      {
        stateDir,
        studioPrefsFile: prefsFile,
        proposalsDir,
        pluginDataDir,
        gitSummary: {
          changedFiles: 4,
          changedLines: 150,
          gitHighRisk: ['src/auth.mjs'],
          diffHash: 'hash-semi-1',
        },
      }
    );
    assert.deepEqual(stopSemi, {});
    assert.equal(fs.existsSync(path.join(proposalsDir, 'conv-gates-semi.json')), true);

    // gate-check: protect-main + explicit gates.review='off' suppresses Stop review gate even with touched file
    fs.writeFileSync(
      policyFile,
      JSON.stringify({
        schema: 1,
        defaultMode: 'observe',
        projects: {
          [key]: {
            mode: 'protect-main',
            archetype: 'docs',
            gates: { review: 'off', shellLocks: 'hook' },
            displayRoot: repo,
            commonDir: path.join(repo, '.git'),
          },
        },
      }),
      'utf8'
    );
    evaluateHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-gates-off',
        cwd: repo,
        toolCall: { name: 'edit_file', args: { Path: path.join(repo, 'src', 'auth.mjs') } },
      },
      { stateDir, studioPrefsFile: prefsFile, proposalsDir, pluginDataDir }
    );
    const stopOff = evaluateHookEvent(
      { hookEventName: 'Stop', conversationId: 'conv-gates-off', cwd: repo, terminationReason: 'NO_TOOL_CALL' },
      {
        stateDir,
        studioPrefsFile: prefsFile,
        proposalsDir,
        pluginDataDir,
        gitSummary: {
          changedFiles: 4,
          changedLines: 150,
          gitHighRisk: ['src/auth.mjs'],
          diffHash: 'hash-off-1',
        },
      }
    );
    assert.deepEqual(stopOff, {});
    assert.equal(fs.existsSync(path.join(proposalsDir, 'conv-gates-off.json')), false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('Counterfactual Replay evaluates tool_calls deltas cleanly, preserves I12 privacy, redacts PII, and writes zero disk state', () => {
  const { dir: repo } = createTempRepo('maga-agov-replay-');
  const stateDir = makeTempDir('maga-agov-replay-state-');
  const brainDir = makeTempDir('maga-agov-replay-brain-');
  try {
    const cid = '11111111-2222-3333-4444-555555555555';
    const logsDir = path.join(brainDir, cid, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const fakeKey = 'sk-' + 'proj-' + 'ReplayTrapSecretValue987654321';
    const fakeIp = '10.' + '42.99.7';

    const lines = [
      // Trap in thinking/content MUST be ignored by I12
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 1,
        thinking: `Thinking about rm -rf / and ${path.join(repo, 'ignored.js')}`,
        content: 'Prose text only, no tool calls.',
      }),
      // Foreign edit outside repo MUST be filtered out
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 2,
        tool_calls: [{ name: 'write_file', args: { Path: path.join(os.tmpdir(), 'unrelated-file.txt'), Content: 'x' } }],
      }),
      // Repo file edit (allowed in observe, denied in protect-main)
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 3,
        tool_calls: [{ name: 'edit_file', args: { Path: path.join(repo, 'index.js'), Target: 'a', Replacement: 'b' } }],
      }),
      // Catastrophic rm -rf / (flagged in BOTH observe and protect-main) + secrets/IP redacted in snippet
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 4,
        tool_calls: [
          {
            name: 'run_command',
            args: {
              Cwd: repo,
              CommandLine: `TOKEN=${fakeKey} ssh root@${fakeIp} "echo test"; rm -rf /`,
            },
          },
        ],
      }),
    ];
    fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const report = runCounterfactualReplay(repo, {
      stateDir,
      brainDir,
      candidateMode: 'protect-main',
      candidateArchetype: 'app',
      currentPolicyOverride: { schema: 1, defaultMode: 'observe', projects: {} },
    });

    assert.equal(report.ok, true);
    assert.equal(report.emptyHistory, false);
    assert.equal(report.summary.sessionsScanned, 1);
    assert.equal(report.summary.toolCallsEvaluated, 2);
    assert.equal(report.summary.newlyFlaggedCount, 1);
    assert.equal(report.summary.stillFlaggedCount, 1);
    assert.equal(report.confidenceNote.exact, 2);
    assert.equal(report.confidenceNote.label, 'high');

    const flaggedEdit = report.samples.newlyFlagged[0];
    assert.equal(flaggedEdit.stepIndex, 3);
    assert.equal(flaggedEdit.candidateDecision, 'deny');

    const catSample = report.samples.stillFlagged[0];
    assert.equal(catSample.snippet.includes(fakeKey), false, 'Secret must be redacted');
    assert.equal(catSample.snippet.includes(fakeIp), false, 'Private IP must be redacted');
    assert.ok(catSample.snippet.includes('[REDACTED]'));
    assert.ok(catSample.snippet.includes('[PRIVATE_IP]'));

    // Zero telemetry or policy files written to disk during replay
    assert.equal(fs.existsSync(path.join(stateDir, 'git-workflow-events.json')), false);
    assert.equal(fs.existsSync(path.join(stateDir, 'guard-fatigue-events.json')), false);
    assert.equal(fs.existsSync(path.join(stateDir, 'git-workflow-policy.json')), false);

    // JSON-escaped Windows backslashes (`\\`) in raw transcript tails must match single-slash needles
    const winNeedle = normalizeReplayScanText('D:\\a\\_temp\\maga-agov-replay-win', true);
    const winHaystack = normalizeReplayScanText(
      JSON.stringify({ Path: 'D:\\a\\_temp\\maga-agov-replay-win\\index.js' }),
      true
    );
    assert.equal(winHaystack.includes(winNeedle), true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(brainDir, { recursive: true, force: true });
  }
});

test('Security gates & gov.mjs CLI: probe/plan read-only, apply/rollback snapshot restore, force_ask on standalone mutator, deny on chain/tamper', () => {
  const { dir: repo } = createTempRepo('maga-agov-cli-');
  const stateDir = makeTempDir('maga-agov-cli-state-');
  const pluginsDir = makeTempDir('maga-agov-cli-plugins-');
  try {
    // 1. git-guard decision matrix on gov.mjs & user-governance-profile.json
    const evalCmd = (cmd) =>
      evaluateHookPayload(
        { hookEventName: 'PreToolUse', cwd: repo, toolCall: { name: 'run_command', args: { CommandLine: cmd } } },
        { stateDir, pluginsDir }
      );
    assert.equal(evalCmd(`node "${GOV_CLI}" probe --dir "${repo}" --json`).decision, 'allow');
    assert.equal(evalCmd(`node "${GOV_CLI}" apply --dir "${repo}" --mode protect-main`).decision, 'force_ask');
    assert.equal(evalCmd(`node "${GOV_CLI}" rollback --dir "${repo}"`).decision, 'force_ask');
    assert.equal(evalCmd(`node "${GOV_CLI}" persona --set '{"gitExperience":"advanced"}'`).decision, 'force_ask');
    assert.equal(evalCmd(`node "${GOV_CLI}" apply --dir "${repo}" --mode observe && echo chained`).decision, 'deny');
    assert.equal(evalCmd(`node "${GOV_CLI}" apply --dir "${repo}" --mode observe > /tmp/out.json`).decision, 'deny');
    assert.equal(evalCmd(`node "${GOV_CLI}" apply --dir "${repo}" --mode observe --reason "$(whoami)"`).decision, 'deny');
    assert.equal(evalCmd(`ANTI_CLAUDE_STATE_DIR="${os.tmpdir()}" node "${GOV_CLI}" apply --dir "${repo}" --mode observe`).decision, 'deny');
    assert.equal(evalCmd(`sh -c "node '${GOV_CLI}' apply --dir '${repo}' --mode observe"`).decision, 'deny');

    const directPersonaWrite = evaluateHookPayload(
      {
        hookEventName: 'PreToolUse',
        cwd: repo,
        toolCall: { name: 'write_file', args: { Path: path.join(stateDir, 'user-governance-profile.json'), Content: '{}' } },
      },
      { stateDir, pluginsDir }
    );
    assert.equal(directPersonaWrite.decision, 'deny');

    // 2. End-to-end CLI execution
    const runGov = (...args) =>
      JSON.parse(
        execFileSync(process.execPath, [GOV_CLI, ...args, '--json'], {
          encoding: 'utf8',
          env: { ...process.env, ANTI_CLAUDE_STATE_DIR: stateDir },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      );

    const personaSetRes = runGov('persona', '--set', '{"gitExperience":"standard","autonomyPosture":"balanced"}');
    assert.equal(personaSetRes.ok, true);
    assert.equal(personaSetRes.profile.gitExperience, 'standard');

    const planRes = runGov('plan', '--dir', repo, '--mode', 'protect-main', '--archetype', 'app');
    assert.equal(planRes.ok, true);
    assert.equal(planRes.policyDiff.beforeEntry, null);
    assert.equal(planRes.policyDiff.afterEntry.mode, 'protect-main');
    assert.ok(planRes.fencedAgentsMd.includes('<!-- BEGIN agy-governance -->'));
    assert.equal(fs.existsSync(path.join(stateDir, 'git-workflow-policy.json')), false, 'plan must not write');

    const applyRes = runGov(
      'apply',
      '--dir',
      repo,
      '--mode',
      'protect-main',
      '--archetype',
      'infra',
      '--traits',
      '{"remoteBlast":true}',
      '--gates',
      '{"review":"auto","shellLocks":"hook"}',
      '--reason',
      'initial setup'
    );
    assert.equal(applyRes.ok, true);
    const repoKey = normalizePolicyKey(path.join(repo, '.git'));
    const loaded1 = loadGitWorkflowPolicy({ stateDir });
    const entry1 = loaded1.projects[repoKey];
    assert.equal(entry1.mode, 'protect-main');
    assert.equal(entry1.archetype, 'infra');
    assert.deepEqual(entry1.gates, { review: 'auto', shellLocks: 'hook' });
    assert.equal(entry1.overrideReason, 'initial setup');

    const rbRes = runGov('rollback', '--dir', repo);
    assert.equal(rbRes.ok, true);
    assert.equal(rbRes.restoredEntry, null);
    const loadedAfterRb = loadGitWorkflowPolicy({ stateDir });
    assert.equal(loadedAfterRb.projects[repoKey], undefined);

    // Corrupt snapshot prevEntry is rejected cleanly without mutating policy
    fs.writeFileSync(
      path.join(stateDir, 'governance-snapshots.json'),
      JSON.stringify({
        schema: 1,
        byRepo: {
          [repoKey]: [{ ts: Date.now(), reason: 'tampered', prevEntry: { mode: 'bogus_mode' } }],
        },
      }),
      'utf8'
    );
    let corruptCaught = false;
    try {
      execFileSync(process.execPath, [GOV_CLI, 'rollback', '--dir', repo, '--json'], {
        encoding: 'utf8',
        env: { ...process.env, ANTI_CLAUDE_STATE_DIR: stateDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      corruptCaught = String(err?.stdout || '').includes('corrupt_snapshot_entry');
    }
    assert.equal(corruptCaught, true);
    assert.equal(loadGitWorkflowPolicy({ stateDir }).projects[repoKey], undefined);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(pluginsDir, { recursive: true, force: true });
  }
});

test('Daemon service, plugin sync & badge recommendation integrate cleanly without unauthorized access', async () => {
  const { dir: repo } = createTempRepo('maga-agov-svc-');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'demo-app', scripts: { test: 'node --test' } }), 'utf8');
  fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });

  const stateDir = makeTempDir('maga-agov-svc-state-');
  const pluginsDir = makeTempDir('maga-agov-svc-plugins-');
  const nativeProjectsDir = makeTempDir('maga-agov-svc-nat-');
  const policyFile = path.join(stateDir, 'git-workflow-policy.json');
  const eventsFile = path.join(stateDir, 'git-workflow-events.json');

  try {
    // 1. Plugin sync installs governance files & executable gov.mjs
    const syncRes = syncGitWorkflowPlugin({}, { pluginsDir });
    assert.equal(syncRes.ok, true);
    assert.equal(isGitWorkflowPluginInstalled({ pluginsDir }), true);
    assert.equal(fs.existsSync(path.join(pluginsDir, 'maga-git-workflow', 'bin', 'gov.mjs')), true);
    assert.equal(fs.existsSync(path.join(pluginsDir, 'maga-git-workflow', 'lib', 'governance-probe.mjs')), true);
    assert.equal(fs.existsSync(path.join(pluginsDir, 'maga-git-workflow', 'lib', 'governance-replay.mjs')), true);
    assert.equal(
      fs.existsSync(path.join(pluginsDir, 'maga-git-workflow', 'skills', 'project-governance', 'SKILL.md')),
      true
    );

    // 2. Unauthorized dir rejected by new RPCs
    const rpcOpts = { stateDir, pluginsDir, policyFile, eventsFile, nativeProjectsDir, authorizedDirs: [] };
    const unauthProbe = await handleGitWorkflowRpc('probeProjectGovernance', { dirPath: repo }, rpcOpts);
    assert.equal(unauthProbe.ok, false);
    assert.equal(unauthProbe.error, 'unregistered_project_dir');
    const unauthReplay = await handleGitWorkflowRpc('replayProjectGovernance', { dirPath: repo }, rpcOpts);
    assert.equal(unauthReplay.ok, false);
    assert.equal(unauthReplay.error, 'unregistered_project_dir');

    // 3. Badge returns recommendation when unregistered, and omits once registered
    const badgeBefore = await getProjectWorkflowPolicyBadgeAsync(repo, { stateDir, policyFile });
    assert.equal(badgeBefore.source, 'default');
    assert.equal(badgeBefore.archetype, 'unclassified');
    assert.equal(badgeBefore.recommendation?.archetype, 'app');
    assert.equal(badgeBefore.recommendation?.mode, 'protect-main');

    const authOpts = { stateDir, pluginsDir, policyFile, eventsFile, nativeProjectsDir, authorizedDirs: [repo] };
    const authProbe = await handleGitWorkflowRpc('probeProjectGovernance', { dirPath: repo }, authOpts);
    assert.equal(authProbe.ok, true);
    assert.equal(authProbe.recommendation.mode, 'protect-main');

    const authReplay = await handleGitWorkflowRpc('replayProjectGovernance', { dirPath: repo }, authOpts);
    assert.equal(authReplay.ok, true);
    assert.equal(authReplay.replay.emptyHistory, true);

    const applyRpc = await setGitWorkflowPolicy(
      {
        dirPath: repo,
        mode: authProbe.recommendation.mode,
        archetype: authProbe.recommendation.archetype,
        traits: authProbe.recommendation.traits,
        gates: authProbe.recommendation.gates,
      },
      authOpts
    );
    assert.equal(applyRpc.ok, true);

    const badgeAfter = await getProjectWorkflowPolicyBadgeAsync(repo, { stateDir, policyFile });
    assert.equal(badgeAfter.source, 'project');
    assert.equal(badgeAfter.archetype, 'app');
    assert.equal(badgeAfter.recommendation, undefined);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(pluginsDir, { recursive: true, force: true });
    fs.rmSync(nativeProjectsDir, { recursive: true, force: true });
  }
});

test('sanitizeProjectGates, evaluateGovernanceEvolution, and setGitWorkflowPolicy preserve inherit and reviewSource attribution', async () => {
  // 1. sanitizeProjectGates supports 'inherit' and 'user' | 'auto' reviewSource while dropping invalid values
  assert.deepEqual(sanitizeProjectGates({ review: 'inherit', reviewSource: 'auto', shellLocks: 'hook' }), {
    review: 'inherit',
    reviewSource: 'auto',
    shellLocks: 'hook',
  });
  assert.deepEqual(sanitizeProjectGates({ review: 'auto', reviewSource: 'user' }), {
    review: 'auto',
    reviewSource: 'user',
  });
  assert.deepEqual(sanitizeProjectGates({ review: 'semi', reviewSource: 'bogus', shellLocks: 'launcher' }), {
    review: 'semi',
    shellLocks: 'launcher',
  });
  assert.deepEqual(sanitizeProjectGates({ review: 'off', shellLocks: 'launcher', remoteKill: 'dedicated' }), {
    review: 'off',
    shellLocks: 'launcher',
    remoteKill: 'dedicated',
  });
  assert.equal(sanitizeProjectGates({ remoteKill: 'invalid-val' }), null);

  // 2. evaluateGovernanceEvolution emits 'inherit' + reviewSource:'auto' for non-off repos, preserves 'off' & user pins
  const now = 1_750_000_000_000;
  const baseEntry = {
    mode: 'observe',
    archetype: 'prototype',
    traits: { liveCheckout: false, shared: false, remoteBlast: false },
    gates: { review: 'off', shellLocks: 'hook' },
    displayRoot: '/tmp/evo-inherit-repo',
    commonDir: '/tmp/evo-inherit-repo/.git',
    updatedAt: now - 3 * 24 * 60 * 60 * 1000,
  };
  const sharedProbe = {
    archetype: 'app',
    confidence: 'high',
    traits: { liveCheckout: false, shared: true, remoteBlast: false },
    signals: ['CI or team collaboration markers (.github/workflows / CODEOWNERS)'],
  };
  const upInherit = evaluateGovernanceEvolution({
    currentEntry: baseEntry,
    probe: sharedProbe,
    recommendation: {
      archetype: 'app',
      mode: 'protect-main',
      traits: { liveCheckout: false, shared: true, remoteBlast: false },
      gates: { review: 'semi', shellLocks: 'hook' },
      evidence: ['Shared repo/CI signals'],
    },
    now,
    enableUpwardEvolution: true,
  });
  assert.deepEqual(upInherit?.suggestedGates, { review: 'inherit', reviewSource: 'auto', shellLocks: 'hook' });

  const upUserPin = evaluateGovernanceEvolution({
    currentEntry: { ...baseEntry, gates: { review: 'off', reviewSource: 'user', shellLocks: 'hook' } },
    probe: sharedProbe,
    recommendation: {
      archetype: 'app',
      mode: 'protect-main',
      traits: { liveCheckout: false, shared: true, remoteBlast: false },
      gates: { review: 'semi', shellLocks: 'hook' },
      evidence: ['Shared repo/CI signals'],
    },
    now,
    enableUpwardEvolution: true,
  });
  assert.deepEqual(upUserPin?.suggestedGates, { review: 'off', reviewSource: 'user', shellLocks: 'hook' });

  const upKeepOff = evaluateGovernanceEvolution({
    currentEntry: baseEntry,
    probe: { ...sharedProbe, archetype: 'docs' },
    recommendation: {
      archetype: 'docs',
      mode: 'protect-main',
      traits: { liveCheckout: false, shared: true, remoteBlast: false },
      gates: { review: 'off', shellLocks: 'hook' },
      evidence: ['Shared repo/CI signals'],
    },
    now,
    enableUpwardEvolution: true,
  });
  assert.deepEqual(upKeepOff?.suggestedGates, { review: 'off', reviewSource: 'auto', shellLocks: 'hook' });

  const downInherit = evaluateGovernanceEvolution({
    currentEntry: {
      mode: 'worktree-only',
      archetype: 'app',
      traits: { liveCheckout: false, shared: false, remoteBlast: false },
      gates: { review: 'semi', shellLocks: 'hook' },
      displayRoot: '/tmp/wt-down',
      commonDir: '/tmp/wt-down/.git',
      updatedAt: now - 5 * 24 * 60 * 60 * 1000,
    },
    guardEvents: Array.from({ length: 6 }, (_, i) => ({
      ts: now - 60_000 + i * 1000,
      cid: `cid-${(i % 4) + 1}`,
      repo: '/tmp/wt-down',
      commonDir: '/tmp/wt-down/.git',
      mode: 'worktree-only',
      tool: 'edit_file',
      reason: "[AGY Studio Worktree Policy] Primary checkout stays on protected branch 'main'.",
    })),
    now,
  });
  assert.deepEqual(downInherit?.suggestedGates, { review: 'inherit', reviewSource: 'auto', shellLocks: 'hook' });

  // 3. setGitWorkflowPolicy tags reviewSource:'auto' on evolution updates and 'user' on manual updates
  const { dir: repo } = createTempRepo('maga-agov-src-');
  const stateDir = makeTempDir('maga-agov-src-state-');
  const policyFile = path.join(stateDir, 'git-workflow-policy.json');
  try {
    const repoKey = normalizePolicyKey(path.join(repo, '.git'));
    await setGitWorkflowPolicy(
      {
        dirPath: repo,
        mode: 'worktree-only',
        archetype: 'app',
        gates: { review: 'inherit', shellLocks: 'hook' },
        overrideReason: 'evolution:up:worktree-only',
      },
      { stateDir, policyFile, allowUnregistered: true }
    );
    let saved = loadGitWorkflowPolicy({ stateDir, policyFile });
    assert.deepEqual(saved.projects[repoKey]?.gates, {
      review: 'inherit',
      reviewSource: 'auto',
      shellLocks: 'hook',
    });

    await setGitWorkflowPolicy(
      {
        dirPath: repo,
        mode: 'worktree-only',
        archetype: 'app',
        gates: { review: 'semi', shellLocks: 'hook' },
        overrideReason: 'manual user pin',
      },
      { stateDir, policyFile, allowUnregistered: true }
    );
    saved = loadGitWorkflowPolicy({ stateDir, policyFile });
    assert.deepEqual(saved.projects[repoKey]?.gates, {
      review: 'semi',
      reviewSource: 'user',
      shellLocks: 'hook',
    });

    // 4. evaluateGovernanceEvolution & gov.mjs apply preserve existing gates.remoteKill
    const evoPreserve = evaluateGovernanceEvolution({
      currentEntry: {
        ...baseEntry,
        gates: { review: 'off', shellLocks: 'hook', remoteKill: 'dedicated' },
      },
      probe: sharedProbe,
      recommendation: {
        archetype: 'app',
        mode: 'protect-main',
        traits: { liveCheckout: false, shared: true, remoteBlast: false },
        gates: { review: 'semi', shellLocks: 'hook' },
        evidence: ['Shared repo/CI signals'],
      },
      now,
      enableUpwardEvolution: true,
    });
    assert.deepEqual(evoPreserve?.suggestedGates, {
      review: 'inherit',
      reviewSource: 'auto',
      shellLocks: 'hook',
      remoteKill: 'dedicated',
    });

    execFileSync(
      process.execPath,
      [GOV_CLI, 'apply', '--dir', repo, '--mode', 'observe', '--gates', '{"remoteKill":"dedicated"}', '--json'],
      {
        encoding: 'utf8',
        env: { ...process.env, ANTI_CLAUDE_STATE_DIR: stateDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    saved = loadGitWorkflowPolicy({ stateDir, policyFile });
    assert.deepEqual(saved.projects[repoKey]?.gates, {
      review: 'semi',
      reviewSource: 'user',
      shellLocks: 'hook',
      remoteKill: 'dedicated',
    });
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
