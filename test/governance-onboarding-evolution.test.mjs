import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

import {
  appendRepoGovernanceSnapshotUnlocked,
  getSnapshotsFilePath,
  readRepoSnapshotMeta,
  rollbackRepoGovernancePolicy,
  sanitizeRestoredPolicyEntry,
} from '../studio/plugin/maga-git-workflow/lib/governance-snapshots.mjs';
import {
  buildInitialRecommendationFingerprint,
  dismissEvolutionFingerprint,
  evaluateGovernanceEvolution,
  getDismissedFingerprintsForRepo,
  getEvolutionStateFilePath,
  inferGuardDenyRuleCode,
  normalizeEvolutionRepoKey,
  readEvolutionState,
} from '../studio/plugin/maga-git-workflow/lib/governance-evolution.mjs';
import { evaluateHookPayload, recordGuardDenyEvent } from '../studio/plugin/maga-git-workflow/hooks/git-guard.mjs';
import { normalizePolicyKey, resolveCommonGitDirAsync } from '../studio/plugin/maga-git-workflow/lib/worktree-core.mjs';
import {
  getProjectWorkflowPolicyBadgeAsync,
  handleGitWorkflowRpc,
  invalidateEvolutionProbeCache,
  loadGitWorkflowPolicy,
  setGitWorkflowPolicy,
  syncGitWorkflowPlugin,
} from '../studio/daemon/git-workflow-service.mjs';
import { createProjectsModule } from '../user/src/modules/projects/index.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GOV_CLI = path.join(REPO_ROOT, 'studio', 'plugin', 'maga-git-workflow', 'bin', 'gov.mjs');
const TOPBAR_CSS = path.join(REPO_ROOT, 'studio', 'styles', 'topbar-worktree.css');
const REMOTE_BRIDGE_JS = path.join(REPO_ROOT, 'core', 'daemon', 'remote-bridge.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTempRepo(prefix = 'maga-gov-evo-repo-') {
  const dir = makeTempDir(prefix);
  const runGit = (args) =>
    execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test User',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test User',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });
  runGit(['init', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n', 'utf8');
  runGit(['add', 'README.md']);
  runGit(['commit', '-m', 'chore: init']);
  return { dir, runGit };
}

test('Suite 1: Unified snapshots push/cap/rollback cross-compatibility & corrupt entry rejection', async () => {
  const { dir: repo } = createTempRepo('maga-gov-s1-');
  const stateDir = makeTempDir('maga-gov-s1-state-');
  const policyFile = path.join(stateDir, 'git-workflow-policy.json');
  const eventsFile = path.join(stateDir, 'git-workflow-events.json');
  const nativeProjectsDir = makeTempDir('maga-gov-s1-nat-');

  try {
    const gitCtx = await resolveCommonGitDirAsync(repo);
    assert.ok(gitCtx && gitCtx.commonDirKey);

    // 1. Cap at 10 snapshots per repo
    const snapFile = getSnapshotsFilePath(stateDir);
    for (let i = 1; i <= 12; i += 1) {
      const r = appendRepoGovernanceSnapshotUnlocked(snapFile, gitCtx.commonDirKey, {
        prevEntry: i === 1 ? null : { mode: 'observe', updatedAt: 1000 + i },
        reason: `step-${i}`,
      });
      assert.equal(r.ok, true);
    }
    const meta = readRepoSnapshotMeta(gitCtx.commonDirKey, { stateDir });
    assert.equal(meta.count, 10, 'snapshots must cap at 10 per repo');
    assert.equal(meta.latestReason, 'step-12');

    // Clean snapshot file before testing CLI <-> RPC interop
    fs.rmSync(snapFile, { force: true });

    // 2. Apply via Daemon RPC (`setGitWorkflowPolicy`), rollback via `gov.mjs rollback`
    const rpcOpts = { stateDir, policyFile, eventsFile, nativeProjectsDir, authorizedDirs: [repo] };
    const setRes1 = await setGitWorkflowPolicy(
      { dirPath: repo, mode: 'protect-main', archetype: 'app', overrideReason: 'rpc-init' },
      rpcOpts
    );
    assert.equal(setRes1.ok, true);
    assert.equal(setRes1.snapshotMeta.count, 1);

    const rbCli = JSON.parse(
      execFileSync(process.execPath, [GOV_CLI, 'rollback', '--dir', repo, '--json'], {
        encoding: 'utf8',
        env: { ...process.env, ANTI_CLAUDE_STATE_DIR: stateDir },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    );
    assert.equal(rbCli.ok, true);
    assert.equal(rbCli.restoredEntry, null);
    assert.equal(rbCli.remainingSnapshots, 0);
    assert.equal(loadGitWorkflowPolicy({ stateDir }).projects[gitCtx.commonDirKey], undefined);

    // 3. Apply via `gov.mjs apply`, update via `gov.mjs apply`, rollback via `rollbackProjectGovernance` RPC
    const runGov = (...args) =>
      JSON.parse(
        execFileSync(process.execPath, [GOV_CLI, ...args, '--json'], {
          encoding: 'utf8',
          env: { ...process.env, ANTI_CLAUDE_STATE_DIR: stateDir },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      );
    assert.equal(runGov('apply', '--dir', repo, '--mode', 'observe', '--archetype', 'prototype').ok, true);
    assert.equal(runGov('apply', '--dir', repo, '--mode', 'worktree-only', '--archetype', 'infra').ok, true);

    const rbRpc = await handleGitWorkflowRpc('rollbackProjectGovernance', { dirPath: repo }, rpcOpts);
    assert.equal(rbRpc.ok, true);
    assert.equal(rbRpc.restoredEntry?.mode, 'observe');
    assert.equal(rbRpc.remainingSnapshots, 1);
    assert.equal(rbRpc.workflowPolicy?.mode, 'observe');

    // 4. Corrupt snapshot prevEntry is rejected cleanly without mutating policy OR popping stack
    assert.equal(sanitizeRestoredPolicyEntry({ mode: 'invalid-mode' }, gitCtx), null);
    fs.writeFileSync(
      snapFile,
      JSON.stringify({
        schema: 1,
        byRepo: {
          [gitCtx.commonDirKey]: [{ ts: Date.now(), reason: 'bad', prevEntry: { mode: 'invalid-mode' } }],
        },
      }),
      'utf8'
    );
    const corruptRb = rollbackRepoGovernancePolicy(gitCtx, { stateDir, policyFile });
    assert.equal(corruptRb.ok, false);
    assert.equal(corruptRb.error, 'corrupt_snapshot_entry');
    assert.equal(loadGitWorkflowPolicy({ stateDir }).projects[gitCtx.commonDirKey]?.mode, 'observe');
    assert.equal(readRepoSnapshotMeta(gitCtx.commonDirKey, { stateDir }).count, 1, 'must not pop corrupt snapshot');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(nativeProjectsDir, { recursive: true, force: true });
  }
});

test('Suite 2: Evolution engine upward drift, downward 7d relaxation, hard floors & sticky Windows/POSIX dismissal', () => {
  const stateDir = makeTempDir('maga-gov-s2-state-');
  const now = 1_750_000_000_000;
  try {
    const baseEntry = {
      mode: 'observe',
      archetype: 'prototype',
      traits: { liveCheckout: false, shared: false, remoteBlast: false },
      gates: { review: 'off', shellLocks: 'hook' },
      displayRoot: '/tmp/demo-app',
      commonDir: '/tmp/demo-app/.git',
      updatedAt: now - 3 * 24 * 60 * 60 * 1000,
    };

    // 1. Suppress intent-only signals & pure archetype-only shift with no mode/gate raise
    const intentOnly = evaluateGovernanceEvolution({
      currentEntry: baseEntry,
      probe: {
        archetype: 'app',
        confidence: 'high',
        traits: { liveCheckout: false, shared: true, remoteBlast: false },
        signals: ['Intent mentions multi-person collaboration', 'intent: team'],
      },
      recommendation: {
        archetype: 'app',
        mode: 'protect-main',
        traits: { liveCheckout: false, shared: true, remoteBlast: false },
        gates: { review: 'semi', shellLocks: 'hook' },
      },
      now,
    });
    assert.equal(intentOnly, null, 'intent-only signals must not trigger upward evolution');

    const archOnlyNoRaise = evaluateGovernanceEvolution({
      currentEntry: { ...baseEntry, archetype: 'unclassified' },
      probe: {
        archetype: 'docs',
        confidence: 'high',
        traits: { liveCheckout: false, shared: false, remoteBlast: false },
        signals: ['Documentation/manuscript structure detected'],
      },
      recommendation: {
        archetype: 'docs',
        mode: 'observe',
        traits: { liveCheckout: false, shared: false, remoteBlast: false },
        gates: { review: 'off', shellLocks: 'hook' },
      },
      now,
    });
    assert.equal(archOnlyNoRaise, null, 'archetype shift without new trait or tier/gate raise must stay quiet');

    // 2. Structural shared trait flips false->true & raises mode => stays silent by default; triggers when opted in
    const sharedProbe = {
      archetype: 'app',
      confidence: 'high',
      traits: { liveCheckout: false, shared: true, remoteBlast: false },
      signals: ['CI or team collaboration markers (.github/workflows / CODEOWNERS)', 'package.json detected'],
    };
    const sharedRec = {
      archetype: 'app',
      mode: 'protect-main',
      traits: { liveCheckout: false, shared: true, remoteBlast: false },
      gates: { review: 'semi', shellLocks: 'hook' },
      evidence: ['Shared repo/CI signals recommend protecting main branch'],
    };
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: baseEntry,
        probe: sharedProbe,
        recommendation: sharedRec,
        now,
      }),
      null,
      'upward structural drift is disabled by default unless opted in'
    );
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: { ...baseEntry, traits: undefined },
        probe: sharedProbe,
        recommendation: sharedRec,
        now,
        enableUpwardEvolution: true,
      }),
      null,
      'legacy entry without baseline traits must not trigger bogus upward drift'
    );
    const upShared = evaluateGovernanceEvolution({
      currentEntry: baseEntry,
      probe: sharedProbe,
      recommendation: sharedRec,
      now,
      enableUpwardEvolution: true,
    });
    assert.ok(upShared);
    assert.equal(upShared.direction, 'up');
    assert.equal(upShared.suggestedMode, 'protect-main');
    assert.deepEqual(upShared.newTraits, ['shared']);

    // Dismiss sticky & verify reload persistence + Windows case folding
    const winKeyUpper = 'C:\\Users\\Alice\\Dev\\Repo\\.git';
    const winKeyLower = 'c:/users/alice/dev/repo/.git';
    assert.equal(
      normalizeEvolutionRepoKey(winKeyUpper, { platform: 'win32' }),
      normalizeEvolutionRepoKey(winKeyLower, { platform: 'win32' })
    );
    const disRes = dismissEvolutionFingerprint(
      winKeyUpper,
      { fingerprint: upShared.fingerprint, direction: 'up', reason: 'stay observe' },
      { stateDir, platform: 'win32' }
    );
    assert.equal(disRes.ok, true);
    const reloadedState = readEvolutionState({ stateDir });
    const winDismissed = getDismissedFingerprintsForRepo(winKeyLower, reloadedState, { platform: 'win32' });
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: baseEntry,
        probe: sharedProbe,
        recommendation: sharedRec,
        now,
        dismissedFingerprints: winDismissed,
        enableUpwardEvolution: true,
      }),
      null,
      'dismissed upward proposal stays quiet across reloads and Windows case variants'
    );

    // Resurfaces when a genuinely NEW structural signal (liveCheckout) appears
    const liveProposal = evaluateGovernanceEvolution({
      currentEntry: baseEntry,
      probe: {
        archetype: 'app',
        confidence: 'high',
        traits: { liveCheckout: true, shared: true, remoteBlast: false },
        signals: [
          'CI or team collaboration markers (.github/workflows / CODEOWNERS)',
          'LaunchAgent (com.demo.daemon.plist) targets this checkout',
        ],
      },
      recommendation: {
        archetype: 'app',
        mode: 'worktree-only',
        traits: { liveCheckout: true, shared: true, remoteBlast: false },
        gates: { review: 'semi', shellLocks: 'hook' },
        evidence: ['Live process/daemon in primary checkout requires worktree-only isolation'],
      },
      now,
      dismissedFingerprints: winDismissed,
      enableUpwardEvolution: true,
    });
    assert.ok(liveProposal);
    assert.equal(liveProposal.suggestedMode, 'worktree-only');

    // 3. Downward friction relaxation & hard floor enforcement
    const wtEntry = {
      mode: 'worktree-only',
      archetype: 'app',
      traits: { liveCheckout: false, shared: false, remoteBlast: false },
      gates: { review: 'semi', shellLocks: 'hook' },
      displayRoot: '/tmp/wt-repo',
      commonDir: '/tmp/wt-repo/.git',
      updatedAt: now - 5 * 24 * 60 * 60 * 1000,
    };

    const mkEvents = (count, { rule = '', reason = '', repo = '/tmp/wt-repo', commonDir = '/tmp/wt-repo/.git', tsBase = now - 60_000, distinct = 3 } = {}) =>
      Array.from({ length: count }, (_, idx) => ({
        ts: tsBase + idx * 1000,
        cid: `cid-${(idx % distinct) + 1}`,
        repo,
        commonDir,
        mode: 'worktree-only',
        tool: 'edit_file',
        ...(rule ? { rule } : {}),
        reason: reason || "[AGY Studio Worktree Policy] Primary checkout (/tmp/wt-repo) stays on protected branch 'main'.",
      }));

    // Fewer than 3 distinct sessions must NOT trigger downward relaxation
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: wtEntry,
        guardEvents: mkEvents(6, { distinct: 2 }),
        now,
      }),
      null,
      'must require >= 3 distinct sessions'
    );

    // Events at or before entry.updatedAt must NOT trigger relaxation
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: wtEntry,
        guardEvents: mkEvents(6, { tsBase: wtEntry.updatedAt - 10_000 }),
        now,
      }),
      null,
      'stale pre-policy denies must not trigger downward relaxation'
    );

    // T0 rules NEVER relax even with 10 events across 5 sessions
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: wtEntry,
        guardEvents: mkEvents(10, {
          rule: 't0_force_push_protected',
          reason: "Blocked by AGY Studio Git Workflow: force-pushing to protected branch 'main' is forbidden.",
          distinct: 5,
        }),
        now,
      }),
      null,
      'T0 rules must NEVER trigger downward relaxation'
    );

    // `liveCheckout === true` NEVER relaxes
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: { ...wtEntry, traits: { liveCheckout: true, shared: false, remoteBlast: false } },
        guardEvents: mkEvents(8, { distinct: 4 }),
        now,
      }),
      null,
      'liveCheckout floor must block downward relaxation'
    );

    // 5+ denies across >=3 sessions relaxes one tier down (`worktree-only -> protect-main`)
    const downB5 = evaluateGovernanceEvolution({
      currentEntry: wtEntry,
      guardEvents: mkEvents(6, { distinct: 4 }),
      now,
    });
    assert.ok(downB5);
    assert.equal(downB5.direction, 'down');
    assert.equal(downB5.suggestedMode, 'protect-main');
    assert.equal(downB5.rule, 'worktree_primary_write');
    assert.match(downB5.fingerprint, /:b5$/);

    // Dismissing b5 suppresses 6 hits, but resurfaces cleanly at next bucket (>= 20 hits -> :b20)
    assert.equal(
      evaluateGovernanceEvolution({
        currentEntry: wtEntry,
        guardEvents: mkEvents(6, { distinct: 4 }),
        now,
        dismissedFingerprints: new Set([downB5.fingerprint]),
      }),
      null
    );
    const downB20 = evaluateGovernanceEvolution({
      currentEntry: wtEntry,
      guardEvents: mkEvents(21, { distinct: 4 }),
      now,
      dismissedFingerprints: new Set([downB5.fingerprint]),
    });
    assert.ok(downB20);
    assert.match(downB20.fingerprint, /:b20$/);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('Suite 3: git-guard rule code classification & governance-evolution-state.json tamper protection', () => {
  const { dir: repo } = createTempRepo('maga-gov-s3-');
  const stateDir = makeTempDir('maga-gov-s3-state-');
  const pluginsDir = makeTempDir('maga-gov-s3-plugins-');
  try {
    assert.equal(
      inferGuardDenyRuleCode("[AGY Studio Git Workflow (worktree-only)] Route commits off protected branch 'main'", 'worktree-only'),
      'worktree_primary_write'
    );
    assert.equal(
      inferGuardDenyRuleCode("[AGY Studio Git Workflow (protect-main)] Route edits off protected branch 'main'", 'protect-main'),
      'protect_main_write'
    );
    assert.equal(
      inferGuardDenyRuleCode('Blocked by AGY Studio Git Workflow: force-pushing to protected branch main is forbidden.', 'protect-main'),
      't0_force_push_protected'
    );
    assert.equal(
      inferGuardDenyRuleCode('[AGY Studio Git Secret Guard] Blocked git push', 'observe'),
      't0_secret_scan'
    );

    const saved = recordGuardDenyEvent(
      {
        cid: 'cid-test-3',
        repo,
        commonDir: path.join(repo, '.git'),
        mode: 'worktree-only',
        tool: 'edit_file',
        reason: "[AGY Studio Worktree Policy] Primary checkout stays on protected branch 'main'.",
      },
      { stateDir }
    );
    assert.equal(saved, true);
    const eventsDoc = JSON.parse(fs.readFileSync(path.join(stateDir, 'git-workflow-events.json'), 'utf8'));
    assert.equal(eventsDoc.events[0]?.rule, 'worktree_primary_write');

    const evoStatePath = getEvolutionStateFilePath(stateDir);
    const writeTamper = evaluateHookPayload(
      {
        hookEventName: 'PreToolUse',
        cwd: repo,
        toolCall: { name: 'write_file', args: { Path: evoStatePath, Content: '{}' } },
      },
      { stateDir, pluginsDir }
    );
    assert.equal(writeTamper.decision, 'deny', 'direct write to governance-evolution-state.json must be blocked');

    const shellTamper = evaluateHookPayload(
      {
        hookEventName: 'PreToolUse',
        cwd: repo,
        toolCall: { name: 'run_command', args: { CommandLine: 'echo "{}" > governance-evolution-state.json' } },
      },
      { stateDir, pluginsDir }
    );
    assert.equal(shellTamper.decision, 'deny', 'shell redirect to governance-evolution-state.json must be blocked');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(pluginsDir, { recursive: true, force: true });
  }
});

test('Suite 4: Daemon RPCs cover non-Git badge, safe initProjectGit (without staging .env), live evolution & remote isolation', async () => {
  const nonGitDir = makeTempDir('maga-gov-s4-nogit-');
  const stateDir = makeTempDir('maga-gov-s4-state-');
  const pluginsDir = makeTempDir('maga-gov-s4-plugins-');
  const nativeProjectsDir = makeTempDir('maga-gov-s4-nat-');
  const policyFile = path.join(stateDir, 'git-workflow-policy.json');
  const eventsFile = path.join(stateDir, 'git-workflow-events.json');

  try {
    invalidateEvolutionProbeCache();
    // Put package.json + untracked .env secret inside non-Git greenfield folder
    fs.writeFileSync(path.join(nonGitDir, 'package.json'), JSON.stringify({ name: 'greenfield-app', scripts: { test: 'node --test' } }), 'utf8');
    fs.writeFileSync(path.join(nonGitDir, '.env'), 'SECRET_TOKEN=super-secret-value\n', 'utf8');

    const opts = { stateDir, pluginsDir, policyFile, eventsFile, nativeProjectsDir, authorizedDirs: [nonGitDir], homeDir: stateDir };

    // 1. Plugin sync installs governance-snapshots.mjs & governance-evolution.mjs
    const syncRes = syncGitWorkflowPlugin({}, { pluginsDir });
    assert.equal(syncRes.ok, true);
    assert.equal(fs.existsSync(path.join(pluginsDir, 'maga-git-workflow', 'lib', 'governance-snapshots.mjs')), true);
    assert.equal(fs.existsSync(path.join(pluginsDir, 'maga-git-workflow', 'lib', 'governance-evolution.mjs')), true);

    // 2. Non-Git dir badge returns { gitState: 'none', recommendation } (never null!)
    //    Also verify `$HOME/.git` dotfiles repo does NOT mask a non-Git subdir under homeDir.
    fs.mkdirSync(path.join(stateDir, '.git'), { recursive: true });
    const subUnderHome = path.join(stateDir, 'sub-nogit-proj');
    fs.mkdirSync(subUnderHome, { recursive: true });
    const homeCeilingBadge = await getProjectWorkflowPolicyBadgeAsync(subUnderHome, { ...opts, authorizedDirs: [subUnderHome] });
    assert.equal(homeCeilingBadge?.gitState, 'none', '$HOME/.git dotfiles repo must not mask non-Git subprojects');
    fs.rmSync(path.join(stateDir, '.git'), { recursive: true, force: true });

    const nonGitBadge = await getProjectWorkflowPolicyBadgeAsync(nonGitDir, opts);
    assert.ok(nonGitBadge);
    assert.equal(nonGitBadge.gitState, 'none');
    assert.equal(nonGitBadge.source, 'default');
    assert.equal(nonGitBadge.recommendation?.archetype, 'app');
    assert.ok(nonGitBadge.recommendation?.fingerprint);

    // 2b. Corrupt .git marker returns gitState:'unknown' with ZERO recommendation/evolution
    const corruptDir = makeTempDir('maga-gov-s4-corrupt-');
    try {
      fs.writeFileSync(path.join(corruptDir, '.git'), 'not-a-valid-gitdir-pointer\n', 'utf8');
      const corruptBadge = await getProjectWorkflowPolicyBadgeAsync(corruptDir, { ...opts, authorizedDirs: [corruptDir] });
      assert.equal(corruptBadge?.gitState, 'unknown');
      assert.equal(corruptBadge?.source, 'unknown');
      assert.equal(corruptBadge?.recommendation, undefined);
      assert.equal(corruptBadge?.evolution, undefined);
    } finally {
      fs.rmSync(corruptDir, { recursive: true, force: true });
    }

    // 3. `initProjectGit` identity-failure graceful downgrade test (mode=worktree-only -> protect-main)
    const downgradeDir = makeTempDir('maga-gov-s4-noid-');
    try {
      const dgOpts = {
        stateDir,
        pluginsDir,
        policyFile,
        eventsFile,
        nativeProjectsDir,
        authorizedDirs: [downgradeDir],
        homeDir: stateDir,
        execGitSync: (cwd, args) => {
          if (args[0] === 'commit') throw new Error('Author identity unknown');
          return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        },
      };
      const dgRes = await handleGitWorkflowRpc(
        'initProjectGit',
        { dirPath: downgradeDir, mode: 'worktree-only', archetype: 'app' },
        dgOpts
      );
      assert.equal(dgRes.ok, true);
      assert.equal(dgRes.initialized, true);
      assert.equal(dgRes.downgradedFromWorktree, true);
      assert.equal(dgRes.appliedMode, 'protect-main');

      // Refusing initProjectGit on an already-initialized Git repo
      const alreadyRes = await handleGitWorkflowRpc(
        'initProjectGit',
        { dirPath: downgradeDir, mode: 'protect-main', archetype: 'app' },
        dgOpts
      );
      assert.equal(alreadyRes.ok, false);
      assert.equal(alreadyRes.error, 'already_git');
    } finally {
      fs.rmSync(downgradeDir, { recursive: true, force: true });
    }

    // 4. `initProjectGit` with git identity creates empty root commit WITHOUT staging .env
    const initRes = await handleGitWorkflowRpc(
      'initProjectGit',
      {
        dirPath: nonGitDir,
        mode: 'worktree-only',
        archetype: 'app',
        traits: { liveCheckout: false, shared: false, remoteBlast: false },
        gates: { review: 'semi', shellLocks: 'hook' },
      },
      {
        ...opts,
        execGitSync: (cwd, args) =>
          execFileSync('git', args, {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
              ...process.env,
              GIT_AUTHOR_NAME: 'Test',
              GIT_AUTHOR_EMAIL: 'test@example.com',
              GIT_COMMITTER_NAME: 'Test',
              GIT_COMMITTER_EMAIL: 'test@example.com',
            },
          }),
      }
    );
    assert.equal(initRes.ok, true);
    assert.equal(initRes.initialized, true);
    assert.equal(initRes.downgradedFromWorktree, false);
    assert.equal(initRes.appliedMode, 'worktree-only');
    assert.equal(initRes.workflowPolicy?.gitState, 'ready');
    const trackedInHead = execFileSync('git', ['-C', nonGitDir, 'ls-tree', '-r', '--name-only', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.equal(trackedInHead, '', 'initProjectGit must create empty root commit and NEVER stage untracked .env/files');

    // 4b. MAGA incident regression: repo with .git + valid .agents/hooks.json + registered policy
    //     resolves via pure-FS even without spawning git and merges registry archetype/gates cleanly.
    const { dir: guardedRepo } = createTempRepo('maga-gov-s4-guard-');
    try {
      const hookDir = path.join(guardedRepo, '.agents', 'hooks');
      fs.mkdirSync(hookDir, { recursive: true });
      fs.writeFileSync(
        path.join(hookDir, 'guard-main-branch.mjs'),
        '// .githooks/guard-main-branch.mjs marker\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(guardedRepo, '.agents', 'hooks.json'),
        JSON.stringify({
          'maga-git-guardrail': {
            PreToolUse: [{ command: 'node hooks/guard-main-branch.mjs' }],
          },
        }),
        'utf8'
      );
      await setGitWorkflowPolicy(
        {
          dirPath: guardedRepo,
          mode: 'worktree-only',
          archetype: 'infra',
          gates: { review: 'off', shellLocks: 'hook', remoteKill: 'dedicated' },
        },
        { ...opts, allowUnregistered: true }
      );
      const guardedBadge = await getProjectWorkflowPolicyBadgeAsync(guardedRepo, { ...opts, authorizedDirs: [guardedRepo] });
      assert.equal(guardedBadge?.gitState, 'ready');
      assert.equal(guardedBadge?.localGuardrailActive, true);
      assert.equal(guardedBadge?.source, 'local-guardrail');
      assert.equal(guardedBadge?.archetype, 'infra');
      assert.deepEqual(guardedBadge?.gates, { review: 'off', reviewSource: 'user', shellLocks: 'hook', remoteKill: 'dedicated' });
      assert.equal(guardedBadge?.recommendation, undefined);
      assert.equal(guardedBadge?.evolution, undefined);
    } finally {
      fs.rmSync(guardedRepo, { recursive: true, force: true });
    }

    // 5. Configured repo structural evolution -> default off -> opt-in surfaces -> dismiss -> rollback
    const evoSet = await setGitWorkflowPolicy(
      {
        dirPath: nonGitDir,
        mode: 'observe',
        archetype: 'prototype',
        traits: { liveCheckout: false, shared: false, remoteBlast: false },
        gates: { review: 'off', shellLocks: 'hook' },
      },
      opts
    );
    assert.equal(evoSet.ok, true);

    fs.mkdirSync(path.join(nonGitDir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(nonGitDir, '.github', 'workflows', 'ci.yml'), 'on: [push]\n', 'utf8');
    const badgeDefaultQuiet = await getProjectWorkflowPolicyBadgeAsync(nonGitDir, opts);
    assert.equal(badgeDefaultQuiet.evolution, null, 'upward evolution stays off by default');
    const badgeEvo = await getProjectWorkflowPolicyBadgeAsync(nonGitDir, { ...opts, enableUpwardEvolution: true });
    assert.ok(badgeEvo.evolution, 'adding .github/workflows surfaces opt-in upward evolution');
    assert.equal(badgeEvo.evolution.direction, 'up');
    assert.equal(badgeEvo.evolution.suggestedMode, 'protect-main');

    const disRpc = await handleGitWorkflowRpc(
      'dismissGovernanceEvolution',
      { dirPath: nonGitDir, fingerprint: badgeEvo.evolution.fingerprint, direction: 'up', reason: 'not now' },
      opts
    );
    assert.equal(disRpc.ok, true);
    const badgeAfterDismiss = await getProjectWorkflowPolicyBadgeAsync(nonGitDir, { ...opts, enableUpwardEvolution: true });
    assert.equal(badgeAfterDismiss.evolution, null, 'dismissed evolution must stay hidden');

    // Rollback RPC restores prior `worktree-only` entry
    const rbRpc = await handleGitWorkflowRpc('rollbackProjectGovernance', { dirPath: nonGitDir }, opts);
    assert.equal(rbRpc.ok, true);
    assert.equal(rbRpc.restoredEntry?.mode, 'worktree-only');

    // 6. Remote bridge isolation check
    const remoteSrc = fs.readFileSync(REMOTE_BRIDGE_JS, 'utf8');
    assert.equal(/rollbackProjectGovernance|dismissGovernanceEvolution|initProjectGit/.test(remoteSrc), false);
  } finally {
    invalidateEvolutionProbeCache();
    fs.rmSync(nonGitDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(pluginsDir, { recursive: true, force: true });
    fs.rmSync(nativeProjectsDir, { recursive: true, force: true });
  }
});

test('Suite 5: Frontend JSDOM new-project onboarding watcher, non-Git Cockpit card, Topbar chip & zero CSS :has()', async () => {
  const cid = 'conv-gov-ui-1111';
  const nonGitProjPath = '/tmp/maga-gov-ui-nogit';
  const gitProjPath = '/tmp/maga-gov-ui-git';
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div class="bg-sidebar">
        <div class="sb-grand"><div class="sb-parent">
          <div data-testid="conversation-list-sidebar"><div></div></div>
        </div></div>
        <button data-testid="automations-button">Automations</button>
        <a href="/customizations">Skills</a>
        <button data-testid="sidebar-add-project-button">+</button>
      </div>
      <div class="main-pane">
        <div class="flex w-full min-w-0 items-center justify-between overflow-hidden @container/titlebar">
          <div id="native-tb-left">
            <nav aria-label="Breadcrumb"><ol>
              <li><a href="/?project=proj-git">GitProj</a></li>
              <li><span>Task</span></li>
            </ol></nav>
          </div>
        </div>
        <div id="antigravity.agentSidePanelInputBox"><textarea></textarea></div>
      </div>
    </body></html>`,
    { url: 'http://127.0.0.1/', pretendToBeVisual: true }
  );

  const w = dom.window;
  const d = w.document;
  const keys = ['window', 'document', 'location', 'requestAnimationFrame', 'cancelAnimationFrame', 'Node', 'HTMLElement'];
  const prev = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  globalThis.window = w;
  globalThis.document = d;
  globalThis.location = w.location;
  globalThis.requestAnimationFrame = w.requestAnimationFrame.bind(w);
  globalThis.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
  globalThis.Node = w.Node;
  globalThis.HTMLElement = w.HTMLElement;

  const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  let projMod = null;

  try {
    const rpcCalls = [];
    const subscribers = new Set();
    const mockState = {
      newProject: { isOpen: false },
      sidebarProjects: {
        projects: [{ id: 'proj-git', name: 'GitProj', folderUris: [`file://${gitProjPath}`] }],
      },
      trajectorySummaries: {
        summaries: {
          [cid]: {
            annotations: { title: 'Task' },
            lastModifiedTime: { seconds: Math.floor(Date.now() / 1000) - 5 },
            trajectoryMetadata: { projectId: 'proj-git' },
            status: 1,
          },
        },
        indexes: { byProject: { 'proj-git': [cid] } },
      },
    };
    const routerLoc = { pathname: '/', search: { project: 'proj-git' } };
    const sb = d.querySelector('[data-testid="conversation-list-sidebar"]');
    sb.firstElementChild.__reactFiber$sb = {
      memoizedProps: {
        sidebarStore: {
          getState: () => mockState,
          dispatch: (act) => {
            if (act.type === 'newProject/setIsOpen') mockState.newProject.isOpen = Boolean(act.payload);
          },
          subscribe: (fn) => {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
          },
        },
        sidebarRouter: {
          state: { location: routerLoc },
          navigate: (arg) => {
            if (arg?.to) routerLoc.pathname = arg.to;
            if (arg?.search) routerLoc.search = arg.search;
          },
        },
      },
    };

    const evoBadge = {
      gitState: 'ready',
      mode: 'worktree-only',
      source: 'project',
      localGuardrailActive: false,
      archetype: 'app',
      snapshotMeta: { count: 1, latestTs: Date.now(), latestReason: 'initial' },
      evolution: {
        direction: 'down',
        fingerprint: 'down:protect-main:worktree_primary_write:b5',
        currentMode: 'worktree-only',
        suggestedMode: 'protect-main',
        suggestedArchetype: 'app',
        suggestedTraits: { liveCheckout: false, shared: false, remoteBlast: false },
        suggestedGates: { review: 'semi', shellLocks: 'hook' },
        rule: 'worktree_primary_write',
        hitCount: 6,
        sessionCount: 4,
        reasons: ['7d friction: 6 denies (worktree_primary_write) across 4 sessions'],
        plainLanguageMode: false,
      },
    };

    const nonGitBadge = {
      gitState: 'none',
      mode: 'observe',
      source: 'default',
      localGuardrailActive: false,
      archetype: 'unclassified',
      snapshotMeta: { count: 0, latestTs: 0, latestReason: '' },
      recommendation: {
        mode: 'protect-main',
        archetype: 'app',
        traits: { liveCheckout: false, shared: false, remoteBlast: false },
        gates: { review: 'semi', shellLocks: 'hook' },
        reasons: ['package.json detected'],
        suggestedLocalOnlyPaths: [],
        plainLanguageMode: false,
        fingerprint: 'init:nogit:protect-main:package.json',
      },
      dismissed: false,
    };

    let activeGitPolicy = evoBadge;
    let activeNonGitPolicy = nonGitBadge;
    w.__agProjectCall = async (action, payload) => {
      rpcCalls.push({ action, payload });
      if (action === 'readContext') {
        return { ok: true, dirPath: payload.dirPath, instructions: '', files: [], extraFolders: [], scheduledTasks: [] };
      }
      if (action === 'listContexts') return { ok: true, contexts: {}, projectMtimes: {} };
      if (action === 'getConvWorktreeMap') return { ok: true, entries: {} };
      if (action === 'listRepoWorktrees') return { ok: true, mainDirPath: payload.dirPath, worktrees: [] };
      if (action === 'readProjectWorkspaceStatus') {
        if (payload.dirPath === nonGitProjPath) {
          return {
            ok: true,
            dirPath: nonGitProjPath,
            activeWorktreePath: nonGitProjPath,
            git: null,
            worktrees: [],
            dirtyFiles: [],
            recentCommits: [],
            scripts: [],
            workflowPolicy: activeNonGitPolicy,
            fetchedAt: Date.now(),
          };
        }
        return {
          ok: true,
          dirPath: gitProjPath,
          activeWorktreePath: gitProjPath,
          git: { branch: 'main', changedFiles: 0 },
          worktrees: [],
          dirtyFiles: [],
          recentCommits: [],
          scripts: [],
          workflowPolicy: activeGitPolicy,
          fetchedAt: Date.now(),
        };
      }
      if (action === 'initProjectGit') {
        activeNonGitPolicy = {
          gitState: 'ready',
          mode: payload.mode,
          source: 'project',
          localGuardrailActive: false,
          archetype: payload.archetype,
          snapshotMeta: { count: 1, latestTs: Date.now(), latestReason: 'init' },
          evolution: null,
        };
        return { ok: true, initialized: true, appliedMode: payload.mode, downgradedFromWorktree: false, workflowPolicy: activeNonGitPolicy };
      }
      if (action === 'rollbackProjectGovernance') {
        return { ok: true, restoredEntry: null, remainingSnapshots: 0, workflowPolicy: nonGitBadge };
      }
      return { ok: true };
    };

    const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    let useZh = false;
    const rt = {
      FEAT: { projects: true, i18n: false },
      L: (zh, en) => (useZh ? zh : en),
      state: { disposed: false, projectsViewOpen: false },
      frame: (cb) => setTimeout(cb, 0),
      later: (cb, ms) => setTimeout(cb, ms),
      escapeHtml,
      setLeafText: (el, txt) => { if (el) el.textContent = txt; },
      syncAttrTargetSet: () => {},
      hooks: {
        activeReactFiber: () => null,
        findSidebarBindings: () => ({
          store: sb.firstElementChild.__reactFiber$sb.memoizedProps.sidebarStore,
          router: sb.firstElementChild.__reactFiber$sb.memoizedProps.sidebarRouter,
        }),
        isSidebarVisibleSummary: () => true,
        isSummaryPinned: () => false,
        protoSeconds: (v) => Number(v?.seconds || 0),
      },
    };
    const modelApi = {
      displayEffortLabel: (e) => e,
      buildReduxModelSelectorApi: () => null,
      discoverModelSelectorApi: () => null,
      buildModelCatalog: () => ({ primaryFamilies: [], moreFamilies: [] }),
      pickVariantForFamily: () => null,
      formatProjectComposerModelParts: () => ({ name: 'Sonnet', effort: 'High' }),
      syncProjectDetailModelTrigger: () => {},
      applyModelSelectionOption: () => {},
    };

    projMod = createProjectsModule(rt, modelApi);
    projMod.syncProjectsWorkspace();
    await settle(40);

    // Existing GitProj with downward evolution surfaces Topbar chip `.ag-cpb-gov[data-kind="down"]`
    const topbar1 = d.getElementById('agy-conv-project-bar');
    assert.ok(topbar1, 'topbar mounts for draft project view');
    assert.equal(topbar1.firstElementChild.classList.contains('ag-cpb-proj-capsule'), true);
    const evoChip = topbar1.querySelector('.ag-cpb-gov[data-kind="down"]');
    assert.ok(evoChip, 'renders downward relaxation chip in conversation topbar');

    // Trigger Sidebar `+` new-project creation while overlay is closed
    projMod.triggerNativeNewProject();
    assert.equal(mockState.newProject.isOpen, true);
    mockState.newProject.isOpen = false;
    mockState.sidebarProjects.projects.push({ id: 'proj-nogit', name: 'EmptyApp', folderUris: [`file://${nonGitProjPath}`] });
    routerLoc.search = { project: 'proj-nogit' };
    for (const fn of subscribers) fn();
    await settle(50);

    assert.equal(rt.state.projectsViewOpen, false, 'Sidebar + creation must NOT hijack navigation by auto-opening Cockpit');
    const onboardChip = d.querySelector('#agy-conv-project-bar .ag-cpb-gov[data-kind="onboarding"]');
    assert.ok(onboardChip, 'renders onboarding chip in conversation topbar for newly created non-Git project');

    // Click onboarding chip -> opens Cockpit with calm Governance Card (even though worktrees=[])
    onboardChip.click();
    await settle(30);
    assert.equal(rt.state.projectsViewOpen, true);
    const pdView = d.getElementById('ag-claude-projects-view');
    const nogitCard = pdView.querySelector('[data-ag-pd-gov-card="true"][data-kind="nogit"]');
    assert.ok(nogitCard, 'renders calm Governance Card for non-Git folder even with 0 worktrees');
    assert.ok(nogitCard.querySelector('[data-ag-pd-gov-customize]'), 'exposes /grill-me customize button');

    // Click Init Git -> dispatches initProjectGit & displays Undo toast
    nogitCard.querySelector('[data-ag-pd-gov-init-git]').click();
    await settle(40);
    assert.ok(rpcCalls.some((c) => c.action === 'initProjectGit' && c.payload?.dirPath === nonGitProjPath));
    const undoBtn = d.querySelector('#ag-projects-float-toast [data-ag-proj-toast-act]');
    assert.ok(undoBtn, 'shows Undo button in floating notice toast');

    // Switch to GitProj in Chinese mode -> verify localized downward friction summary, rollback & dismiss
    useZh = true;
    projMod.openProjectsView('proj-git');
    await settle(40);
    const evoCard = pdView.querySelector('[data-ag-pd-gov-card="true"][data-kind="down"]');
    assert.ok(evoCard, 'renders downward relaxation card without worktrees');
    assert.match(evoCard.textContent || '', /近 7 天在 4 个会话中拦截了 6 次操作/, 'localizes friction summary in zh');
    assert.equal((evoCard.textContent || '').includes('7d friction:'), false, 'never leaks raw English debug strings into zh UI');
    assert.ok(pdView.querySelector('[data-ag-pd-wf-policy] [data-ag-pd-gov-customize]'), 'renders permanent Customize button in Guard bar');

    evoCard.querySelector('[data-ag-pd-gov-rollback]').click();
    await settle(30);
    assert.ok(rpcCalls.some((c) => c.action === 'rollbackProjectGovernance' && c.payload?.dirPath === gitProjPath));

    // Verify dismissGovernanceEvolution RPC fires on Ignore click
    projMod.openProjectsView('proj-git');
    await settle(30);
    pdView.querySelector('[data-ag-pd-gov-dismiss]')?.click();
    await settle(30);
    assert.ok(rpcCalls.some((c) => c.action === 'dismissGovernanceEvolution' && c.payload?.dirPath === gitProjPath));

    // Anti-contradiction & quiet-surface checks on a fresh Git project
    useZh = false;
    const unconfGitPath = '/tmp/maga-gov-ui-unconf-git';
    mockState.sidebarProjects.projects.push({ id: 'proj-unconf', name: 'UnconfGit', folderUris: [`file://${unconfGitPath}`] });
    let unconfPolicy = {
      gitState: 'ready',
      mode: 'observe',
      source: 'default',
      localGuardrailActive: false,
      recommendation: nonGitBadge.recommendation,
    };
    const origRpc = w.__agProjectCall;
    w.__agProjectCall = async (action, payload) => {
      if (action === 'readProjectWorkspaceStatus' && payload.dirPath === unconfGitPath) {
        return {
          ok: true,
          dirPath: unconfGitPath,
          activeWorktreePath: unconfGitPath,
          git: { branch: 'main', changedFiles: 0 },
          worktrees: [],
          dirtyFiles: [],
          recentCommits: [],
          scripts: [],
          workflowPolicy: unconfPolicy,
          // Keep stale timestamp so subsequent openProjectsView calls re-fetch and exercise anti-overwrite logic
          fetchedAt: Date.now() - 20_000,
        };
      }
      return origRpc(action, payload);
    };
    projMod.openProjectsView('proj-unconf');
    await settle(40);
    assert.equal(pdView.querySelector('[data-ag-pd-gov-card]'), null, 'existing Git repo with source:default shows NO nag card');
    assert.ok(pdView.querySelector('[data-ag-pd-wf-policy] [data-ag-pd-gov-customize]'), 'existing Git repo still exposes Customize in Guard bar');

    // Contradictory gitState:'none' while wsStatus.git exists is suppressed and does not replace ready cache
    unconfPolicy = { ...nonGitBadge };
    projMod.openProjectsView('proj-unconf');
    await settle(40);
    assert.equal(pdView.querySelector('[data-ag-pd-gov-card="true"][data-kind="nogit"]'), null, 'must never render nogit card when wsStatus.git exists');
    // Subsequent unknown response also must not downgrade cached ready policy
    unconfPolicy = { gitState: 'unknown', mode: 'observe', source: 'default', recommendation: nonGitBadge.recommendation };
    projMod.openProjectsView('proj-unconf');
    await settle(40);
    assert.equal(pdView.querySelector('[data-ag-pd-gov-card]'), null, 'unknown response keeps ready policy & shows NO card');

    // Unknown gitState renders NO card and NO topbar chip
    const unkPath = '/tmp/maga-gov-ui-unknown';
    mockState.sidebarProjects.projects.push({ id: 'proj-unk', name: 'UnknownProj', folderUris: [`file://${unkPath}`] });
    w.__agProjectCall = async (action, payload) => {
      if (action === 'readProjectWorkspaceStatus' && payload.dirPath === unkPath) {
        return {
          ok: true,
          dirPath: unkPath,
          activeWorktreePath: unkPath,
          git: null,
          worktrees: [],
          dirtyFiles: [],
          recentCommits: [],
          scripts: [],
          workflowPolicy: { gitState: 'unknown', mode: 'observe', source: 'default', recommendation: nonGitBadge.recommendation },
          fetchedAt: Date.now(),
        };
      }
      return origRpc(action, payload);
    };
    projMod.openProjectsView('proj-unk');
    await settle(40);
    assert.equal(pdView.querySelector('[data-ag-pd-gov-card]'), null, 'unknown gitState renders NO governance card');
    projMod.closeProjectsView?.();
    routerLoc.search = { project: 'proj-unk' };
    for (const fn of subscribers) fn();
    await settle(40);
    assert.equal(d.querySelector('#agy-conv-project-bar .ag-cpb-gov'), null, 'unknown gitState renders NO topbar chip');
  } finally {
    projMod?.dispose?.();
    dom.window.close();
    for (const k of keys) {
      const desc = prev.get(k);
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});
