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

test('2-way Opus/Codex pref parity, legacy carbon normalization, Settings L3 gate UI, and zero Opus auto-substitution', async () => {
  assert.equal(DEFAULT_STUDIO_PREFS.opusGateCarbonFallback, false);
  assert.equal(GATE_DEFAULT_PREFS.opusGateCarbonFallback, DEFAULT_STUDIO_PREFS.opusGateCarbonFallback);
  assert.equal(sanitizeStudioPrefs({ opusGateModel: 'carbon', opusGateCarbonFallback: true }).opusGateModel, 'opus');
  assert.equal(sanitizeStudioPrefs({ opusGateModel: 'carbon', opusGateCarbonFallback: true }).opusGateCarbonFallback, false);
  assert.equal(sanitizeStudioPrefs({ opusGateModel: 'codex' }).opusGateModel, 'codex');

  const settingsDom = new JSDOM('<!doctype html><html><body></body></html>');
  const settingsDoc = settingsDom.window.document;
  const settingsHost = settingsDoc.createElement('div');
  settingsHost.appendChild(
    renderL3OpusGate(
      { ...DEFAULT_STUDIO_PREFS, opusGateModel: 'carbon', opusGateCarbonFallback: true },
      { L: (zh, en) => `${zh}|${en}`, doc: settingsDoc }
    )
  );
  assert.equal(settingsHost.querySelector('[data-ms-key="opusGateCarbonFallback"]'), null);
  const segModels = [...settingsHost.querySelectorAll('[data-ms-seg-key="opusGateModel"]')].map((b) =>
    b.getAttribute('data-ms-seg-val')
  );
  assert.deepEqual(segModels, ['opus', 'codex']);
  assert.equal(settingsHost.querySelector('[data-ms-seg-key="opusGateModel"][data-ms-seg-val="opus"]')?.getAttribute('aria-checked'), 'true');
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

    // 1. Legacy 'carbon' + opusGateCarbonFallback:true still keeps Opus quotaBlocked=true with zero auto-substitution
    const statusDefault = getOpusGateStatus(
      { cascadeId: cidDefault },
      {
        studioPrefs: { ...DEFAULT_STUDIO_PREFS, opusGateModel: 'carbon', opusGateCarbonFallback: true },
        pluginsDir: dirs.pluginsDir,
        quotaStateFile: dirs.quotaStateFile,
        proposalsDir: dirs.proposalsDir,
        now: 125_000,
      }
    );
    assert.equal(statusDefault.proposal?.reviewerModel, 'opus');
    assert.equal(statusDefault.proposal?.quotaBlocked, true);
    assert.equal(statusDefault.proposal?.quotaPool, 'claude');
    assert.equal(statusDefault.proposal?.useFallback, false);
    assert.equal(statusDefault.proposal?.fallbackAvailable, false);
    assert.equal(statusDefault.proposal?.fallbackModel, null);
    assert.equal(statusDefault.budgetAdvice?.carbonAvailable, false);
    assert.equal(statusDefault.budgetAdvice?.useFallback, false);
    assert.equal(statusDefault.budgetAdvice?.effectiveModel, 'opus');
    assert.equal(statusDefault.budgetAdvice?.quotaBlocked, true);

    // 2. Under opusGateMode: 'auto' and low Claude quota: Stop hook & preflight NEVER substitute Carbon or Codex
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

    const preBlocked = evaluatePreflight(
      { kind: 'risk', model: 'Gemini 4 Neon (High)', reason: 'Check lock ordering', cid: 'conv_pw_pre_1' },
      hookOpts
    );
    assert.equal(preBlocked.action, 'propose');
    assert.equal(preBlocked.downgradedReason, 'quota_blocked');
    assert.equal(preBlocked.reviewerModel, 'opus');
    assert.equal(preBlocked.recommendedModelId, 'claude-opus-5-5-high');
    assert.equal(preBlocked.quotaBlocked, true);
    assert.equal(preBlocked.useFallback, false);
    assert.equal(preBlocked.fallbackAvailable, false);
    assert.equal(preBlocked.fallbackModel, null);

    // Explicit Codex selection runs via codex_review independently of Claude quota floor
    fs.writeFileSync(
      dirs.studioPrefsFile,
      JSON.stringify({
        ...DEFAULT_STUDIO_PREFS,
        opusGateMode: 'auto',
        opusGateModel: 'codex',
        opusGateMinQuota5hPct: 20,
        opusGateMinQuotaWeeklyPct: 15,
      })
    );
    const preCodex = evaluatePreflight(
      { kind: 'risk', model: 'Gemini 4 Neon (High)', reason: 'Check lock ordering', cid: 'conv_pw_pre_codex' },
      hookOpts
    );
    assert.equal(preCodex.action, 'run_swarm');
    assert.equal(preCodex.reviewerModel, 'codex');
    assert.equal(preCodex.dispatchTool, 'codex_review');

    // Restore Opus auto config to confirm Stop hook publishes non-blocking proposal without auto-substituting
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
    assert.deepEqual(stopRes, {});
    const stopProp = getOpusGateStatus(
      { cascadeId: 'conv_pw_stop_1' },
      {
        studioPrefs: { ...DEFAULT_STUDIO_PREFS, opusGateMode: 'auto', opusGateModel: 'opus' },
        pluginsDir: dirs.pluginsDir,
        quotaStateFile: dirs.quotaStateFile,
        proposalsDir: dirs.proposalsDir,
        now: 125_000,
      }
    );
    assert.equal(stopProp.proposal?.reviewerModel, 'opus');
    assert.equal(stopProp.proposal?.quotaBlocked, true);
    assert.equal(stopProp.proposal?.fallbackModel, null);

    // 3. buildOpusHandoffBrief embeds Anti-Cheat alerts, Escape Valve & stays on Opus without substitution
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
    assert.equal(brief.reviewerModel, 'opus');
    assert.equal(brief.recommendedModelId, 'claude-opus-5-5-high');
    assert.equal(brief.quotaBlocked, true);
    assert.equal(brief.useFallback, false);
    assert.equal(brief.fallbackModel, null);
    assert.equal(brief.fallbackFrom, '');
    assert.equal(brief.antiCheat?.available, true);
    assert.equal(brief.antiCheat?.passed, false);
    assert.ok(brief.antiCheat?.violations?.some((v) => v.code === 'test_skipped_or_only'));
    assert.match(brief.swarmPrompt, /Test Anti-Cheat Alerts/);
    assert.match(brief.swarmPrompt, /Escape Valve/);
  } finally {
    dirs.cleanup();
  }
});

test('JSDOM Autonomy Menu exposes 2-way Opus High | Codex selector and shows Opus quota-blocked status without substitution', async () => {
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
              fallbackAvailable: false,
              fallbackModel: null,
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
        const modelBtns = [...menu.querySelectorAll('button[data-agy-auto-model]')].map((b) =>
          b.getAttribute('data-agy-auto-model')
        );
        assert.deepEqual(modelBtns, ['opus', 'codex']);
        assert.equal(menu.querySelector('button[data-agy-auto-action="review-carbon"]'), null);
        assert.equal(menu.querySelector('button[data-agy-auto-action="manual-review-carbon"]'), null);

        const reviewCard = menu.querySelector('.agy-am-card.is-review');
        assert.ok(reviewCard?.classList.contains('is-danger'), 'expected danger tone when Opus quota is blocked');
        assert.equal(reviewCard?.querySelector('.agy-am-card-badge')?.textContent, 'Opus High');
        assert.match(menu.querySelector('.agy-am-warn-note')?.textContent || '', /Claude 配额低于熔断水位，已暂停自动拉起/);

        const opusCta = menu.querySelector('button[data-agy-auto-action="review"]');
        assert.ok(opusCta, 'expected manual Opus High CTA without model substitution');
        assert.match(opusCta.textContent || '', /发起 Opus High 审查/);

        // Switch manually to Codex in the 2-way toggle while proposal is open, then switch back to Opus High
        menu.querySelector('button[data-agy-auto-model="codex"]').click();
        assert.equal(studioPrefs.get().opusGateModel, 'codex');
        assert.match(menu.querySelector('button[data-agy-auto-action="review"]')?.textContent || '', /发起 Codex 审查/);
        assert.equal(menu.querySelector('.agy-am-card.is-review')?.classList.contains('is-danger'), false);
        menu.querySelector('button[data-agy-auto-model="opus"]').click();
        assert.equal(studioPrefs.get().opusGateModel, 'opus');

        menu.querySelector('button[data-agy-auto-action="review"]').click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(submitted, 1);
        assert.ok(rpcCalls.some((c) => (c.action === 'opus.handoff.build' || c.action === 'buildOpusHandoffBrief') && c.payload.model === 'opus'));

        // Switch to Codex on manual-review footer action after proposal dismissal -> clean codex dispatch
        rpcCalls.length = 0;
        submitted = 0;
        pill.querySelector('.agy-auto-main').click();
        menu.querySelector('button[data-agy-auto-model="codex"]').click();
        const manualCodexBtn = menu.querySelector('button[data-agy-auto-action="manual-review"]');
        assert.ok(manualCodexBtn && !manualCodexBtn.hidden);
        manualCodexBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(submitted, 1);
        assert.ok(rpcCalls.some((c) => (c.action === 'opus.handoff.build' || c.action === 'buildOpusHandoffBrief') && c.payload.model === 'codex'));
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
  assert.match(gText, /never auto-substitute Opus with Carbon or Codex/);
  assert.match(gText, /codex_review/);
  assert.match(gText, /review-opus/);
  assert.match(gText, /claim-anchored `git diff -U3`/);
  assert.match(gText, /stat\.size > 0/);
});
