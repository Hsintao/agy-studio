import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const realpathNative = fs.realpathSync.native || fs.realpathSync;

const SUITE_ENV = realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-wiring-env-')));
process.env.ANTI_CLAUDE_STATE_DIR = path.join(SUITE_ENV, 'state');
fs.mkdirSync(process.env.ANTI_CLAUDE_STATE_DIR, { recursive: true });
const cleanSuiteEnv = () => {
  try { fs.rmSync(SUITE_ENV, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanSuiteEnv);
after(cleanSuiteEnv);

const { DEFAULT_STUDIO_PREFS, sanitizeStudioPrefs } = await import('../core/daemon/prefs-bundle.mjs');
const { createStudioPrefsRuntime } = await import('../studio/modules/studio-prefs.mjs');
const { renderL3OpusGate } = await import('../studio/modules/settings/views.mjs');
const { buildOpusScalpelBrief } = await import('../studio/daemon/opus-budget.mjs');
const {
  GATE_DEFAULT_PREFS,
  evaluateHookEvent,
  evaluatePreflight,
} = await import('../studio/plugin/maga-opus-gate/hooks/gate-check.mjs');
const {
  buildOpusHandoffBrief,
  getOpusGateStatus,
  saveQuotaState,
  writeOpusGateProposal,
} = await import('../studio/daemon/opus-gate-service.mjs');
const { createOpusGatePillRuntime } = await import('../studio/modules/opus-gate-pill.mjs');
const { createAutonomyPillRuntime } = await import('../studio/modules/autonomy-pill.mjs');
const {
  buildEvidenceReceipt,
  formatReceiptMarkdown,
  sanitizeReceiptForRemote,
} = await import('../studio/daemon/receipt-service.mjs');

function makeTempWorkspace(prefix = 'agy-pw-') {
  const root = realpathNative(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const stateDir = path.join(root, 'state');
  const pluginsDir = path.join(root, 'plugins');
  const pluginDataDir = path.join(root, 'plugin-data');
  const proposalsDir = path.join(stateDir, 'opus-gate-proposals');
  const brainDir = path.join(root, 'brain');
  const convDir = path.join(root, 'conversations');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(pluginDataDir, { recursive: true });
  fs.mkdirSync(proposalsDir, { recursive: true });
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });
  return {
    root,
    stateDir,
    pluginsDir,
    pluginDataDir,
    proposalsDir,
    brainDir,
    convDir,
    studioPrefsFile: path.join(stateDir, 'studio-prefs.json'),
    quotaStateFile: path.join(stateDir, 'quota-state.json'),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function initGitRepo(repoDir) {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
  fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'app.mjs'), 'export const val = 1;\n', 'utf8');
  fs.writeFileSync(
    path.join(repoDir, 'test', 'app.test.mjs'),
    "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('ok', () => { assert.strictEqual(1, 1); });\n",
    'utf8'
  );
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
}

async function withDom(html, url, fn) {
  const dom = new JSDOM(html, { url });
  const keys = ['window', 'document', 'location', 'localStorage', 'CustomEvent'];
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const assign = (k, val) => {
    try { Object.defineProperty(globalThis, k, { value: val, configurable: true, writable: true }); } catch {}
  };
  assign('window', dom.window);
  assign('document', dom.window.document);
  assign('location', dom.window.location);
  assign('localStorage', dom.window.localStorage);
  assign('CustomEvent', dom.window.CustomEvent);
  try {
    return await fn(dom);
  } finally {
    for (const [k, desc] of saved) {
      if (desc) {
        try { Object.defineProperty(globalThis, k, desc); } catch {}
      } else {
        try { delete globalThis[k]; } catch {}
      }
    }
    dom.window.close();
  }
}

test('v3.1 buildOpusScalpelBrief preserves claim-cited diff hunks ahead of earlier alphabetical noise under tight cap', () => {
  const filler = Array.from({ length: 80 }, (_, i) => `+export const filler_${i} = ${i};`).join('\n');
  const rawDiff = [
    'diff --git a/src/a-noise.mjs b/src/a-noise.mjs',
    'index 1111111..2222222 100644',
    '--- a/src/a-noise.mjs',
    '+++ b/src/a-noise.mjs',
    '@@ -1,0 +1,80 @@',
    filler,
    'diff --git a/studio/z-critical.mjs b/studio/z-critical.mjs',
    'index 3333333..4444444 100644',
    '--- a/studio/z-critical.mjs',
    '+++ b/studio/z-critical.mjs',
    '@@ -40,2 +40,3 @@',
    '+export function criticalGuard() { return true; }',
  ].join('\n');

  const brief = buildOpusScalpelBrief(
    {
      userPromptVerbatim: 'Audit criticalGuard in z-critical.mjs without omissions.',
      highRiskRawDiffHunks: rawDiff,
      rawTestProbeOutput: '10/10 PASS',
      unverifiedUpstreamClaims: ['studio/z-critical.mjs:42 enforces criticalGuard'],
    },
    { maxChars: 1400 }
  );

  assert.equal(brief.ok, true);
  assert.match(brief.markdown, /diff --git a\/studio\/z-critical\.mjs/);
  assert.match(brief.markdown, /criticalGuard/);
});

test('opusGateCarbonFallback pref parity, Settings toggle, opt-in Carbon fallback, and proposal fallbackAvailable metadata', async () => {
  assert.equal(DEFAULT_STUDIO_PREFS.opusGateCarbonFallback, false);
  assert.equal(GATE_DEFAULT_PREFS.opusGateCarbonFallback, DEFAULT_STUDIO_PREFS.opusGateCarbonFallback);
  assert.equal(sanitizeStudioPrefs({ opusGateCarbonFallback: true }).opusGateCarbonFallback, true);
  assert.equal(sanitizeStudioPrefs({ opusGateCarbonFallback: 'yes' }).opusGateCarbonFallback, false);

  const settingsDom = new JSDOM('<!doctype html><html><body></body></html>');
  const settingsDoc = settingsDom.window.document;
  const settingsHost = settingsDoc.createElement('div');
  settingsHost.appendChild(
    renderL3OpusGate(
      { ...DEFAULT_STUDIO_PREFS, opusGateCarbonFallback: true },
      { L: (zh, en) => `${zh}|${en}`, doc: settingsDoc }
    )
  );
  const fallbackSwitch = settingsHost.querySelector('[data-ms-key="opusGateCarbonFallback"]');
  assert.ok(fallbackSwitch);
  assert.equal(fallbackSwitch.getAttribute('aria-checked'), 'true');
  settingsDom.window.close();

  const dirs = makeTempWorkspace('agy-pw-gate-');
  try {
    saveQuotaState(
      {
        claude: { fiveHourRemainingPct: 12, weeklyRemainingPct: 14 },
        gemini: { fiveHourRemainingPct: 88, weeklyRemainingPct: 91 },
      },
      { quotaStateFile: dirs.quotaStateFile }
    );

    const repoDir = path.join(dirs.root, 'repo');
    initGitRepo(repoDir);
    fs.writeFileSync(
      path.join(repoDir, 'test', 'app.test.mjs'),
      "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest.skip('ok', () => { assert.ok(true); });\n",
      'utf8'
    );

    const cidDefault = 'conv_wiring_default_01';
    writeOpusGateProposal(
      cidDefault,
      {
        kind: 'stop',
        reason: 'Modified test file',
        diffHash: 'h1',
        worktreeRoot: repoDir,
        ts: 120_000,
      },
      { proposalsDir: dirs.proposalsDir }
    );

    // 1. Default (opusGateCarbonFallback: false): preserves quotaBlocked=true on Claude while advertising fallbackAvailable
    const statusDefault = getOpusGateStatus(
      { cascadeId: cidDefault },
      {
        studioPrefs: { ...DEFAULT_STUDIO_PREFS, opusGateModel: 'opus', opusGateCarbonFallback: false },
        pluginsDir: dirs.pluginsDir,
        quotaStateFile: dirs.quotaStateFile,
        proposalsDir: dirs.proposalsDir,
        now: 125_000,
      }
    );
    assert.equal(statusDefault.proposal?.quotaBlocked, true);
    assert.equal(statusDefault.proposal?.quotaPool, 'claude');
    assert.equal(statusDefault.proposal?.fallbackAvailable, true);
    assert.equal(statusDefault.proposal?.fallbackModel, 'carbon');
    assert.equal(statusDefault.budgetAdvice?.claudeBudget?.allowed, false);
    assert.equal(statusDefault.budgetAdvice?.carbonAvailable, true);

    // 2. Opt-in (opusGateCarbonFallback: true): Stop hook + preflight + status + handoff auto-route to Carbon
    fs.writeFileSync(
      dirs.studioPrefsFile,
      JSON.stringify({
        ...DEFAULT_STUDIO_PREFS,
        opusGateMode: 'auto',
        opusGateModel: 'opus',
        opusGateCarbonFallback: true,
        opusGateMinQuota5hPct: 20,
        opusGateMinQuotaWeeklyPct: 15,
      })
    );

    const hookOpts = {
      stateDir: dirs.stateDir,
      studioPrefsFile: dirs.studioPrefsFile,
      quotaStateFile: dirs.quotaStateFile,
      proposalsDir: dirs.proposalsDir,
      pluginDataDir: dirs.pluginDataDir,
      conversationsDir: dirs.convDir,
      now: 125_000,
    };

    const preCarbon = evaluatePreflight(
      { kind: 'risk', model: 'Gemini 4 Neon (High)', reason: 'Check lock ordering', cid: 'conv_pw_pre_1' },
      hookOpts
    );
    assert.equal(preCarbon.action, 'run_swarm');
    assert.equal(preCarbon.reviewerModel, 'carbon');
    assert.equal(preCarbon.recommendedModelId, 'gemini-4-carbon-high');
    assert.equal(preCarbon.fallbackFrom, 'opus');

    // Never auto-review when active session is already Carbon (neither hook, preflight, nor daemon status/brief)
    const preSelfCarbon = evaluatePreflight(
      { kind: 'risk', model: 'Gemini 4 Carbon (High)', reason: 'Check lock ordering', cid: 'conv_pw_pre_2' },
      hookOpts
    );
    assert.equal(preSelfCarbon.action, 'propose');
    assert.equal(preSelfCarbon.reviewerModel, 'opus');
    assert.equal(preSelfCarbon.quotaBlocked, true);
    assert.equal(preSelfCarbon.fallbackAvailable, false);
    const statusSelfCarbon = getOpusGateStatus(
      { cascadeId: 'conv_pw_pre_2', modelName: 'Gemini 4 Carbon (High)' },
      {
        studioPrefs: { ...DEFAULT_STUDIO_PREFS, opusGateModel: 'opus', opusGateCarbonFallback: true },
        pluginsDir: dirs.pluginsDir,
        quotaStateFile: dirs.quotaStateFile,
        proposalsDir: dirs.proposalsDir,
        now: 125_000,
      }
    );
    assert.equal(statusSelfCarbon.proposal?.reviewerModel, 'opus');
    assert.equal(statusSelfCarbon.proposal?.carbonSelfBlocked, true);
    assert.equal(statusSelfCarbon.proposal?.fallbackAvailable, false);
    const briefSelfCarbon = await buildOpusHandoffBrief(
      { cascadeId: 'conv_pw_pre_2', dirPath: repoDir, kind: 'risk' },
      {
        studioPrefs: { ...DEFAULT_STUDIO_PREFS, opusGateModel: 'opus', opusGateCarbonFallback: true },
        quotaStateFile: dirs.quotaStateFile,
        proposalsDir: dirs.proposalsDir,
        allowAnyDir: true,
        now: 125_000,
      }
    );
    assert.equal(briefSelfCarbon.reviewerModel, 'opus');
    assert.equal(briefSelfCarbon.fallbackFrom, '');

    evaluateHookEvent(
      {
        hookEventName: 'PostToolUse',
        conversationId: 'conv_pw_stop_1',
        cwd: repoDir,
        modelName: 'Gemini 4 Neon (High)',
        toolCall: { name: 'edit_file', args: { Path: path.join(repoDir, 'studio', 'daemon', 'receipt-service.mjs') } },
      },
      hookOpts
    );
    const stopRes = evaluateHookEvent(
      { hookEventName: 'Stop', conversationId: 'conv_pw_stop_1', modelName: 'Gemini 4 Neon (High)', terminationReason: 'NO_TOOL_CALL' },
      {
        ...hookOpts,
        gitSummary: { changedFiles: 2, changedLines: 90, gitHighRisk: ['studio/daemon/receipt-service.mjs'], diffHash: 'd1' },
      }
    );
    assert.equal(stopRes.decision, 'continue');
    assert.match(stopRes.reason, /gemini-4-carbon-high/);
    assert.match(stopRes.reason, /Quota Fallback: Opus -> Carbon High/);

    // 3. buildOpusHandoffBrief embeds Anti-Cheat alerts, Escape Valve & routes to Carbon under fallback
    const brief = await buildOpusHandoffBrief(
      { cascadeId: cidDefault, dirPath: repoDir, kind: 'stop' },
      {
        studioPrefs: { ...DEFAULT_STUDIO_PREFS, opusGateModel: 'opus', opusGateCarbonFallback: true },
        quotaStateFile: dirs.quotaStateFile,
        proposalsDir: dirs.proposalsDir,
        allowAnyDir: true,
        now: 125_000,
      }
    );
    assert.equal(brief.ok, true);
    assert.equal(brief.reviewerModel, 'carbon');
    assert.equal(brief.fallbackFrom, 'opus');
    assert.equal(brief.antiCheat?.available, true);
    assert.equal(brief.antiCheat?.passed, false);
    assert.ok(brief.antiCheat?.violations?.some((v) => v.code === 'test_skipped_or_only'));
    assert.match(brief.swarmPrompt, /Test Anti-Cheat Alerts/);
    assert.match(brief.swarmPrompt, /Escape Valve/);
  } finally {
    dirs.cleanup();
  }
});

test('JSDOM Autonomy Menu offers 1-click Review with Carbon High primary CTA when Opus is blocked and Carbon healthy', async () => {
  const cid = 'conv_fb_ui_1';
  await withDom(
    `<!doctype html><html data-ag-ux-lang="zh-CN"><body>
      <div id="antigravity.agentSidePanelInputBox">
        <div data-lexical-editor="true"></div>
        <div class="agy-composer-footer">
          <div class="left-group"><span>anchor</span></div>
          <div class="right-group"></div>
        </div>
      </div>
    </body></html>`,
    `http://127.0.0.1/c/${cid}`,
    async (dom) => {
      const box = dom.window.document.getElementById('antigravity.agentSidePanelInputBox');
      const rpcCalls = [];
      let submitted = 0;
      box.__reactFiber$test = {
        memoizedProps: {
          handleSubmit: () => { submitted += 1; },
        },
        return: null,
      };
      dom.window.__agProjectCall = async (action, payload) => {
        rpcCalls.push({ action, payload });
        if (action === 'opus.status.get' || action === 'getOpusGateStatus') {
          return {
            ok: true,
            pluginInstalled: true,
            quotaState: {
              claude: { fiveHourRemainingPct: 8, weeklyRemainingPct: 14 },
              gemini: { fiveHourRemainingPct: 90, weeklyRemainingPct: 92 },
            },
            proposal: {
              kind: 'stop',
              reason: 'Substantial diff',
              diffHash: 'h_fb',
              reviewerModel: 'opus',
              quotaPool: 'claude',
              quotaBlocked: true,
              fallbackAvailable: true,
              fallbackModel: 'carbon',
              ts: Date.now(),
            },
          };
        }
        if (action === 'opus.handoff.build' || action === 'buildOpusHandoffBrief') {
          return { ok: true, swarmPrompt: `[MAGA Review Gate] model=${payload.model}` };
        }
        if (action === 'opus.proposal.dismiss' || action === 'dismissOpusGateProposal') return { ok: true };
        return { ok: false };
      };

      const studioPrefs = createStudioPrefsRuntime({ initialPrefs: { opusGateMode: 'semi', opusGateModel: 'opus' } });
      let autonomy = null;
      const reviewRt = createOpusGatePillRuntime({ studioPrefs, onStateChange: () => autonomy?.sync?.() });
      autonomy = createAutonomyPillRuntime({ studioPrefs, reviewController: reviewRt });
      try {
        reviewRt.sync();
        autonomy.sync();
        await new Promise((r) => setTimeout(r, 40));
        const pill = dom.window.document.getElementById('agy-autonomy-pill');
        assert.ok(pill, 'expected #agy-autonomy-pill to mount');
        pill.querySelector('.agy-auto-main').click();
        const menu = dom.window.document.getElementById('agy-autonomy-menu');
        const carbonCta = menu.querySelector('button[data-agy-auto-action="review-carbon"]');
        const opusFallbackCta = menu.querySelector('button[data-agy-auto-action="review"]');
        assert.ok(carbonCta, 'expected primary Carbon fallback CTA');
        assert.ok(opusFallbackCta, 'expected secondary Use Opus button');
        assert.match(carbonCta.textContent || '', /改用 Carbon High 审查/);
        assert.match(menu.textContent || '', /0 Claude 消耗/);

        carbonCta.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(submitted, 1);
        assert.ok(rpcCalls.some((c) => (c.action === 'opus.handoff.build' || c.action === 'buildOpusHandoffBrief') && c.payload.model === 'carbon'));
      } finally {
        autonomy.dispose();
        reviewRt.dispose();
        studioPrefs.dispose();
      }
    }
  );
});

test('Receipt Service + JSDOM Receipt Drawer surface antiCheat alerts, remote redaction, and cross-model provenance', async () => {
  const dirs = makeTempWorkspace('agy-pw-rcpt-');
  try {
    const repoDir = path.join(dirs.root, 'repo');
    initGitRepo(repoDir);
    fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET=1\n', 'utf8');
    execFileSync('git', ['add', '.env'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'add env'], { cwd: repoDir, stdio: 'ignore' });

    const wtDir = path.join(dirs.root, 'wt-ac');
    execFileSync('git', ['worktree', 'add', '-b', 'feat/ac-check', wtDir], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(
      path.join(wtDir, 'test', 'app.test.mjs'),
      "import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest.skip('ok', () => { assert.ok(1); });\n",
      'utf8'
    );
    execFileSync('git', ['commit', '-am', 'weaken test'], { cwd: wtDir, stdio: 'ignore' });

    const cid = 'conv_rcpt_ac_01';
    const receipt = await buildEvidenceReceipt(
      { cid, repoRoot: repoDir, worktreePath: wtDir },
      {
        authorizedDirs: [repoDir],
        stateDir: dirs.stateDir,
        brainDir: dirs.brainDir,
        conversationsDir: dirs.convDir,
        proposalsDir: dirs.proposalsDir,
        pluginDataDir: dirs.pluginDataDir,
      }
    );

    assert.equal(receipt.ok, true);
    assert.equal(receipt.antiCheat?.available, true);
    assert.equal(receipt.antiCheat?.passed, false);
    assert.ok(receipt.antiCheat?.violations?.some((v) => v.code === 'test_skipped_or_only'));
    assert.ok(receipt.warnings.includes('anti_cheat_violations'));

    const remote = sanitizeReceiptForRemote(receipt, { homeDir: dirs.root });
    assert.equal(remote.antiCheat?.available, true);
    assert.equal(remote.antiCheat?.passed, false);
    assert.equal(remote.antiCheat?.violations?.length, receipt.antiCheat?.violations?.length);

    const sensitiveRemote = sanitizeReceiptForRemote(
      {
        ...receipt,
        antiCheat: {
          available: true,
          passed: false,
          testFilesTouched: 1,
          assertionsAdded: 0,
          assertionsRemoved: 1,
          violations: [{ code: 'readonly_test_modified', file: '.env', detail: 'Edited secret KEY=abc in .env' }],
        },
      },
      { homeDir: dirs.root }
    );
    assert.equal(sensitiveRemote.antiCheat?.violations?.[0]?.file, '[sensitive:.env]');
    assert.doesNotMatch(sensitiveRemote.antiCheat?.violations?.[0]?.detail || '', /KEY=abc/);

    // Also test Markdown formatting includes executionModel & antiCheat
    const md = formatReceiptMarkdown(
      {
        ...receipt,
        executionModel: 'Gemini 4 Neon (High)',
        reviewVerdict: { status: 'audited', reviewer: 'gemini-4-carbon-high' },
      },
      { lang: 'zh' }
    );
    assert.match(md, /\*\*执行模型\*\*: `Gemini 4 Neon \(High\)`/);
    assert.match(md, /\*\*测试防作弊\*\*: ❌/);
    const sanitized = sanitizeReceiptForRemote({
      ...receipt,
      executionModel: 'Gemini 4 Neon (High)',
      reviewVerdict: {
        status: 'audited',
        reviewer: 'gemini-4-carbon-high',
        history: [{ kind: 'stop', reviewer: 'gemini-4-carbon-high', verdict: 'APPROVE', ts: 2 }],
      },
    });
    assert.equal(sanitized.executionModel, 'Gemini 4 Neon (High)');
    assert.equal(sanitized.reviewVerdict.history.length, 1);
  } finally {
    dirs.cleanup();
  }
});

test('tracked opus-gate skill has valid frontmatter and contracts', () => {
  const gateSkillPath = path.join(REPO_ROOT, 'studio', 'plugin', 'maga-opus-gate', 'skills', 'opus-gate', 'SKILL.md');
  const gText = fs.readFileSync(gateSkillPath, 'utf8');
  assert.match(gText, /checkOpusBudget\(\)/);
  assert.match(gText, /claim-anchored `git diff -U3`/);
  assert.match(gText, /stat\.size > 0/);
});
