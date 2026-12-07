import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(__filename), '..');
const PLUGIN_DIR = path.join(REPO, 'studio', 'plugin', 'maga-codex');

const {
  parseCodexConfigToml,
  classifyCodexTransport,
  loadAllowedRepos,
  evaluateRepoAccess,
  probeCodexAuthStatus,
  redactMaskedOutput,
} = await import('../studio/plugin/maga-codex/mcp/lib/codex-policy.mjs');

const {
  DEFAULT_REVIEW_SCHEMA_PATH,
  validateReviewPayload,
  estimateCodexCostUsd,
  buildCodexReviewPrompt,
  resolveEffectiveTimeoutMs,
  killProcessTree,
  runCodexReview,
  cancelJob,
  killAllActiveJobs,
  listActiveJobs,
} = await import('../studio/plugin/maga-codex/mcp/lib/codex-runner.mjs');

const {
  MCP_TOOLS,
  createMcpServer,
} = await import('../studio/plugin/maga-codex/mcp/codex-mcp-server.mjs');

function makeTempSandbox(prefix = 'maga-codex-test-') {
  const realNative = fs.realpathSync.native || fs.realpathSync;
  const root = realNative(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const homeDir = path.join(root, 'home');
  const codexHome = path.join(homeDir, '.codex');
  const stateDir = path.join(root, 'state');
  const researchDir = path.join(homeDir, 'Research', 'secret-paper');
  const allowedRepo = path.join(homeDir, 'Developer', 'allowed-repo');
  const unlistedRepo = path.join(homeDir, 'Developer', 'unlisted-repo');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(researchDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(allowedRepo, 'src'), { recursive: true });
  fs.mkdirSync(unlistedRepo, { recursive: true });
  return {
    root,
    homeDir,
    codexHome,
    stateDir,
    researchDir,
    allowedRepo,
    unlistedRepo,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function makeMockExec(gitRoots = {}, codexStatusOut = 'Logged in using ChatGPT') {
  return (cmd, args) => {
    if (cmd === 'git') {
      const cIdx = args.indexOf('-C');
      const cwd = cIdx !== -1 ? args[cIdx + 1] : '';
      if (args.includes('--show-toplevel')) {
        if (gitRoots[cwd]) return `${gitRoots[cwd]}\n`;
        const err = new Error('not a git repo');
        err.status = 128;
        throw err;
      }
      if (args.includes('--is-inside-work-tree')) {
        if (gitRoots[cwd]) return 'true\n';
        const err = new Error('not a git repo');
        err.status = 128;
        throw err;
      }
      if (args.includes('status')) return ' M src/app.mjs\n';
      if (args.includes('diff')) return ' src/app.mjs | 4 ++--\n';
    }
    if (cmd === 'codex' && args[0] === '--version') return 'codex-cli 0.174.0\n';
    if (cmd === 'codex' && args[0] === 'login' && args[1] === 'status') return `${codexStatusOut}\n`;
    const err = new Error(`Unexpected exec: ${cmd} ${args.join(' ')}`);
    err.code = 'ENOENT';
    throw err;
  };
}

function makeFakeChild(pid = 42424) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

test('Static invariants: plugin layout, AGENTS.md < 600B, I5 zero external imports, schema contract', () => {
  const pluginJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.name, 'maga-codex');
  assert.equal(pluginJson.version, '1.0.0');

  const mcpCfg = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcpCfg.mcpServers['maga-codex'].tools).sort(), [
    'codex_cancel',
    'codex_review',
    'codex_status',
  ]);
  assert.equal(mcpCfg.mcpServers['maga-codex'].tools.codex_review.background, 'always');
  assert.equal(mcpCfg.mcpServers['maga-codex'].tools.codex_status.background, 'off');

  const rulePath = path.join(PLUGIN_DIR, 'rules', 'AGENTS.md');
  const ruleText = fs.readFileSync(rulePath, 'utf8');
  assert.ok(Buffer.byteLength(ruleText, 'utf8') < 600, `rules/AGENTS.md must be < 600B (got ${Buffer.byteLength(ruleText, 'utf8')})`);
  assert.match(ruleText, /<!-- BEGIN maga-codex-rule -->/);
  assert.match(ruleText, /<!-- END maga-codex-rule -->/);
  assert.match(ruleText, /maga-fleet/);

  const skillText = fs.readFileSync(path.join(PLUGIN_DIR, 'skills', 'codex-review', 'SKILL.md'), 'utf8');
  assert.match(skillText, /codex_review/);
  assert.match(skillText, /codexRelayAllowedRepos/);

  const schema = JSON.parse(fs.readFileSync(DEFAULT_REVIEW_SCHEMA_PATH, 'utf8'));
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ['verdict', 'summary', 'findings', 'commands_run']);
  assert.deepEqual(schema.properties.verdict.enum, ['APPROVE', 'REVISE', 'HOLD']);

  const mjsFiles = [
    path.join(PLUGIN_DIR, 'mcp', 'codex-mcp-server.mjs'),
    path.join(PLUGIN_DIR, 'mcp', 'lib', 'codex-policy.mjs'),
    path.join(PLUGIN_DIR, 'mcp', 'lib', 'codex-runner.mjs'),
  ];
  const importRe = /(?:import|export)\s+(?:[^'"`]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const abs of mjsFiles) {
    const src = fs.readFileSync(abs, 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines < 600, `${path.basename(abs)} should stay < 600 lines (got ${lines})`);
    importRe.lastIndex = 0;
    let m;
    while ((m = importRe.exec(src)) !== null) {
      const spec = m[1];
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('./'), `I5 violation in ${path.basename(abs)}: unexpected import '${spec}'`);
      assert.equal(spec.includes('..'), false, `I5 violation in ${path.basename(abs)}: external relative import '${spec}'`);
    }
  }
});

test('codex-policy: TOML parsing, official vs third-party relay detection, allowlist & zero secret exposure', () => {
  const sb = makeTempSandbox();
  try {
    const fakeSecret = ['sk', 'proj', 'TOPSECRET_DO_NOT_LEAK_999999'].join('-');
    fs.writeFileSync(path.join(sb.codexHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: fakeSecret }), 'utf8');

    // 1. Official OpenAI direct (no config.toml) -> allows even Research/unlisted
    const execFn = makeMockExec(
      { [sb.researchDir]: sb.researchDir, [sb.allowedRepo]: sb.allowedRepo },
      `API key configured - ${['sk', 'demo1***z9999'].join('-')}`
    );
    const officialRes = evaluateRepoAccess(sb.researchDir, {
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      execFileSyncFn: execFn,
      env: {},
    });
    assert.equal(officialRes.allowed, true);
    assert.equal(officialRes.code, 'allowed_official_openai');
    assert.equal(officialRes.transport.isThirdPartyRelay, false);

    // 2. Third-party relay detection (including sui-xiang.net/v1 + comment stripping + ignoring secret fields)
    const relayToml = [
      '# Codex user config',
      'model = "gpt-5.4"',
      'model_provider = "sui"',
      'model_reasoning_effort = "high"',
      'experimental_bearer_token = "should-not-appear"',
      '',
      '[model_providers.sui]',
      'name = "Sui Relay"',
      'base_url = "https://www.sui-xiang.net/v1" # relay endpoint',
      'wire_api = "responses"',
      '',
      '[model_providers.official]',
      'base_url = "https://api.openai.com/v1"',
      '',
      '[projects."/some/path"]',
      'trust_level = "trusted"',
    ].join('\n');
    fs.writeFileSync(path.join(sb.codexHome, 'config.toml'), relayToml, 'utf8');

    const parsed = parseCodexConfigToml(relayToml);
    assert.equal(parsed.model, 'gpt-5.4');
    assert.equal(parsed.model_provider, 'sui');
    assert.equal(parsed.model_providers.sui.base_url, 'https://www.sui-xiang.net/v1');
    assert.equal(JSON.stringify(parsed).includes('should-not-appear'), false);

    assert.equal(classifyCodexTransport({ model_provider: 'openai' }, { env: {} }).isThirdPartyRelay, false);
    assert.equal(
      classifyCodexTransport(
        { model_provider: 'official', model_providers: { official: { base_url: 'https://us.api.openai.com/v1' } } },
        { env: {} }
      ).isThirdPartyRelay,
      false
    );
    assert.equal(
      classifyCodexTransport(
        { model_provider: 'chatgpt', model_providers: { chatgpt: { base_url: 'https://chatgpt.com/backend-api/codex' } } },
        { env: {} }
      ).isThirdPartyRelay,
      false
    );
    assert.equal(classifyCodexTransport(parsed, { env: {} }).isThirdPartyRelay, true);

    // 3. ~/Research/** MUST be denied on third-party relay!
    const deniedResearch = evaluateRepoAccess(sb.researchDir, {
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      execFileSyncFn: execFn,
      env: {},
    });
    assert.equal(deniedResearch.allowed, false);
    assert.equal(deniedResearch.code, 'relay_repo_not_allowlisted');
    assert.match(deniedResearch.reason, /codexRelayAllowedRepos/);
    assert.match(deniedResearch.reason, /official OpenAI/i);

    // 4. Root '/' in allowlist must be ignored; explicit allowedRepo in studio-prefs.json grants access to repo + subdir
    fs.writeFileSync(
      path.join(sb.stateDir, 'studio-prefs.json'),
      JSON.stringify({ codexRelayAllowedRepos: ['/', '~/Developer/allowed-repo'] }),
      'utf8'
    );
    const loadedAllow = loadAllowedRepos({ homeDir: sb.homeDir, stateDir: sb.stateDir, env: {} });
    assert.deepEqual(loadedAllow, [sb.allowedRepo]);

    const subDir = path.join(sb.allowedRepo, 'src');
    const subExec = makeMockExec({ [subDir]: sb.allowedRepo, [sb.allowedRepo]: sb.allowedRepo });
    const allowSub = evaluateRepoAccess(subDir, {
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      execFileSyncFn: subExec,
      env: {},
    });
    assert.equal(allowSub.allowed, true);
    assert.equal(allowSub.code, 'allowed_relay_allowlisted');

    // 5. Symlink inside allowedRepo pointing to ~/Research/secret-paper MUST be denied!
    const escapeLink = path.join(sb.allowedRepo, 'escape-link');
    fs.symlinkSync(sb.researchDir, escapeLink);
    const escaped = evaluateRepoAccess(escapeLink, {
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      execFileSyncFn: execFn,
      env: {},
    });
    assert.equal(escaped.allowed, false);
    assert.equal(escaped.code, 'relay_repo_not_allowlisted');

    // 6. AGY_CODEX_ALLOWED_REPOS env var override (POSIX + mocked win32 separator)
    const envAllowed = evaluateRepoAccess(sb.unlistedRepo, {
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      execFileSyncFn: makeMockExec({ [sb.unlistedRepo]: sb.unlistedRepo }),
      env: { AGY_CODEX_ALLOWED_REPOS: `${sb.unlistedRepo},/nonexistent/other` },
    });
    assert.equal(envAllowed.allowed, true);

    const winAllow = loadAllowedRepos({
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      stateDir: 'C:\\Users\\alice\\.gemini\\antigravity\\anti-claude',
      fsMod: { existsSync: () => false },
      env: { AGY_CODEX_ALLOWED_REPOS: 'C:\\Repos\\Alpha;D:\\Work\\Beta,C:\\' },
    });
    assert.deepEqual(winAllow, ['c:\\repos\\alpha', 'd:\\work\\beta'].map((s, idx) => (idx === 0 ? 'C:\\Repos\\Alpha' : 'D:\\Work\\Beta')));

    // 7. Auth probe never leaks auth.json secret and masks sk-* tokens
    const unauthExec = () => {
      throw new Error('codex missing');
    };
    const spyFs = {
      existsSync: (p) => fs.existsSync(p),
      readFileSync: (p, enc) => {
        assert.equal(path.basename(p) === 'auth.json', false, 'must NEVER read auth.json');
        return fs.readFileSync(p, enc);
      },
    };
    const authFallback = probeCodexAuthStatus({
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      fsMod: spyFs,
      execFileSyncFn: unauthExec,
      env: {},
    });
    assert.equal(authFallback.configured, true);
    assert.equal(JSON.stringify(authFallback).includes(fakeSecret), false);

    const authCli = probeCodexAuthStatus({
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      execFileSyncFn: execFn,
      env: {},
    });
    assert.equal(authCli.configured, true);
    assert.equal(authCli.summary.includes(['sk', 'demo1'].join('-')), false);
    assert.equal(redactMaskedOutput(`Bearer abc123.xyz ${['sk', '999999'].join('-')}`), 'Bearer *** sk-***');
  } finally {
    sb.cleanup();
  }
});

test('codex-runner: happy path, cost/telemetry, zero CoT leakage, schema rejection & missing binary', async () => {
  const sb = makeTempSandbox();
  try {
    const execFn = makeMockExec({ [sb.allowedRepo]: sb.allowedRepo });
    let capturedArgs = null;
    let capturedSpawnOpts = null;

    const okSpawn = (_bin, args, spawnOpts) => {
      capturedArgs = args;
      capturedSpawnOpts = spawnOpts;
      const outIdx = args.indexOf('-o');
      const outFile = args[outIdx + 1];
      const child = makeFakeChild(51001);
      setImmediate(() => {
        child.stdout.write(
          `${JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'SECRET_COT_TRACE_MUST_NOT_LEAK' } })}\n`
        );
        child.stdout.write(
          `${JSON.stringify({
            type: 'turn.completed',
            usage: { input_tokens: 1_000_000, cached_input_tokens: 500_000, output_tokens: 100_000, reasoning_output_tokens: 20_000 },
          })}\n`
        );
        fs.writeFileSync(
          outFile,
          JSON.stringify({
            verdict: 'REVISE',
            summary: 'Found one race condition.',
            findings: [
              {
                severity: 'P1',
                line_range: 'src/app.mjs:10-18',
                title: 'Unawaited cleanup race',
                failure_scenario: 'Concurrent calls overlap teardown.',
                minimal_fix: 'Track cleanup promise and await once.',
              },
            ],
            commands_run: ['git status --short'],
          }),
          'utf8'
        );
        child.stdout.end();
        child.stderr.end();
        child.emit('close', 0, null);
      });
      return child;
    };

    const res = await runCodexReview(
      { cwd: sb.allowedRepo, prompt: 'Audit concurrency bugs', files: ['src/app.mjs'], model: 'sol', reasoning_effort: 'high' },
      {
        homeDir: sb.homeDir,
        codexHome: sb.codexHome,
        stateDir: sb.stateDir,
        execFileSyncFn: execFn,
        spawnFn: okSpawn,
        env: {},
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.verdict, 'REVISE');
    assert.equal(res.findings.length, 1);
    assert.equal(res.git_stat.is_git_repo, true);
    assert.equal(res.usage.input_tokens, 1_000_000);
    // sol: 500k uncached * $2/1M ($1.00) + 500k cached * $0.20/1M ($0.10) + 100k output * $10/1M ($1.00) = $2.10
    assert.equal(res.estimated_cost_usd, 2.1);
    assert.equal(JSON.stringify(res).includes('SECRET_COT_TRACE'), false);

    assert.ok(capturedArgs.includes('--sandbox'));
    assert.ok(capturedArgs.includes('read-only'));
    assert.ok(capturedArgs.includes('--ephemeral'));
    assert.ok(capturedArgs.includes('--output-schema'));
    assert.match(capturedArgs[capturedArgs.length - 1], /win32: unverified-live/);
    assert.match(capturedArgs[capturedArgs.length - 1], /Focus Files:\n- src\/app\.mjs/);
    assert.equal(capturedSpawnOpts.detached, process.platform !== 'win32');
    assert.equal(capturedSpawnOpts.windowsHide, true);

    // Temp dir must be cleaned up
    const outDir = path.dirname(capturedArgs[capturedArgs.indexOf('-o') + 1]);
    assert.equal(fs.existsSync(outDir), false);

    // Telemetry JSONL logged without raw prompt or CoT
    const telemetryPath = path.join(sb.stateDir, 'codex-telemetry.jsonl');
    const telemetryRaw = fs.readFileSync(telemetryPath, 'utf8');
    const rec = JSON.parse(telemetryRaw.trim().split('\n')[0]);
    assert.equal(rec.ok, true);
    assert.equal(rec.verdict, 'REVISE');
    assert.equal(telemetryRaw.includes('Audit concurrency bugs'), false);
    assert.equal(telemetryRaw.includes('SECRET_COT_TRACE'), false);

    // Cost check for astra
    assert.equal(
      estimateCodexCostUsd('astra-v1', { input_tokens: 1_000_000, cached_input_tokens: 500_000, output_tokens: 100_000 }),
      8.4
    );
    assert.equal(resolveEffectiveTimeoutMs(1), 5_000);
    assert.equal(resolveEffectiveTimeoutMs(99999), 30 * 60 * 1000);
    assert.match(buildCodexReviewPrompt('Check X'), /<= 8|at most 8/);

    // Invalid schema rejection
    assert.equal(validateReviewPayload({ verdict: 'APPROVE', summary: 'ok', findings: [], commands_run: [], extra: 1 }).valid, false);
    assert.equal(validateReviewPayload({ verdict: 'MAYBE', summary: 'ok', findings: [], commands_run: [] }).valid, false);

    const badSchemaSpawn = (_bin, args) => {
      const outFile = args[args.indexOf('-o') + 1];
      const child = makeFakeChild(51002);
      setImmediate(() => {
        fs.writeFileSync(outFile, 'LGTM raw unvalidated prose', 'utf8');
        child.emit('close', 0, null);
      });
      return child;
    };
    const badRes = await runCodexReview(
      { cwd: sb.allowedRepo, prompt: 'Check bugs' },
      {
        homeDir: sb.homeDir,
        codexHome: sb.codexHome,
        stateDir: sb.stateDir,
        execFileSyncFn: execFn,
        spawnFn: badSchemaSpawn,
        env: {},
      }
    );
    assert.equal(badRes.ok, false);
    assert.equal(badRes.error, 'invalid_review_schema');

    // Missing codex binary fails soft cleanly
    const missingBin = await runCodexReview(
      { cwd: sb.allowedRepo, prompt: 'Check bugs' },
      {
        homeDir: sb.homeDir,
        codexHome: sb.codexHome,
        stateDir: sb.stateDir,
        execFileSyncFn: (cmd, args) => {
          if (cmd === 'codex') {
            const err = new Error('ENOENT');
            err.code = 'ENOENT';
            throw err;
          }
          return execFn(cmd, args);
        },
        env: {},
      }
    );
    assert.equal(missingBin.ok, false);
    assert.equal(missingBin.error, 'codex_binary_missing');
  } finally {
    sb.cleanup();
  }
});

test('codex-runner: timeout kills Unix process group (-pid) + Win32 taskkill, cancelJob & killAllActiveJobs', async () => {
  const sb = makeTempSandbox();
  try {
    const execFn = makeMockExec({ [sb.allowedRepo]: sb.allowedRepo });
    const registry = new Map();

    // 1. Unix timeout with SIGTERM -> SIGKILL escalation on -pid
    const killSignals = [];
    const unixHangSpawn = () => makeFakeChild(62001);
    const unixTimeoutRes = await runCodexReview(
      { cwd: sb.allowedRepo, prompt: 'Hang test' },
      {
        homeDir: sb.homeDir,
        codexHome: sb.codexHome,
        stateDir: sb.stateDir,
        platform: 'darwin',
        execFileSyncFn: execFn,
        spawnFn: unixHangSpawn,
        killFn: (pidArg, sig) => {
          killSignals.push([pidArg, sig]);
        },
        timeoutMs: 30,
        killGraceMs: 25,
        jobRegistry: registry,
        env: {},
      }
    );
    assert.equal(unixTimeoutRes.ok, false);
    assert.equal(unixTimeoutRes.error, 'codex_timeout');
    assert.deepEqual(killSignals, [
      [-62001, 'SIGTERM'],
      [-62001, 'SIGKILL'],
    ]);
    assert.equal(registry.size, 0);

    // 2. Mocked win32 killProcessTree uses taskkill /PID <pid> /T /F
    const winCalls = [];
    const winRes = await killProcessTree(73001, {
      platform: 'win32',
      spawnFn: (bin, args, opts) => {
        winCalls.push({ bin, args, opts });
        const k = new EventEmitter();
        setImmediate(() => k.emit('close', 0));
        return k;
      },
    });
    assert.equal(winRes.killed, true);
    assert.equal(winRes.method, 'taskkill');
    assert.equal(winCalls[0].bin, 'taskkill');
    assert.deepEqual(winCalls[0].args, ['/PID', '73001', '/T', '/F']);
    assert.equal(winCalls[0].opts.windowsHide, true);

    // 3. cancelJob kills active job cleanly
    const activeChild = makeFakeChild(64001);
    const cancelKillCalls = [];
    const reviewPromise = runCodexReview(
      { cwd: sb.allowedRepo, prompt: 'Cancel me' },
      {
        homeDir: sb.homeDir,
        codexHome: sb.codexHome,
        stateDir: sb.stateDir,
        platform: 'linux',
        jobId: 'job-cancel-1',
        execFileSyncFn: execFn,
        spawnFn: () => activeChild,
        killFn: (pidArg, sig) => {
          cancelKillCalls.push([pidArg, sig]);
          setImmediate(() => activeChild.emit('close', null, sig));
        },
        timeoutMs: 10_000,
        killGraceMs: 50,
        jobRegistry: registry,
        env: {},
      }
    );

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(listActiveJobs(registry).length, 1);
    const cancelRes = await cancelJob('job-cancel-1', 'user_cancelled', { jobRegistry: registry });
    assert.equal(cancelRes.ok, true);
    const cancelledReview = await reviewPromise;
    assert.equal(cancelledReview.ok, false);
    assert.equal(cancelledReview.error, 'codex_cancelled');
    assert.deepEqual(cancelKillCalls, [[-64001, 'SIGTERM']]);

    // 4. killAllActiveJobs kills remaining active jobs
    const childA = makeFakeChild(65001);
    const childB = makeFakeChild(65002);
    const allKillCalls = [];
    const mockJobOpts = {
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      platform: 'darwin',
      execFileSyncFn: execFn,
      killFn: (pidArg, sig) => {
        allKillCalls.push([pidArg, sig]);
        const target = Math.abs(pidArg) === 65001 ? childA : childB;
        setImmediate(() => target.emit('close', null, sig));
      },
      timeoutMs: 10_000,
      killGraceMs: 50,
      jobRegistry: registry,
      env: {},
    };
    const pA = runCodexReview({ cwd: sb.allowedRepo, prompt: 'A' }, { ...mockJobOpts, jobId: 'jA', spawnFn: () => childA });
    const pB = runCodexReview({ cwd: sb.allowedRepo, prompt: 'B' }, { ...mockJobOpts, jobId: 'jB', spawnFn: () => childB });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(listActiveJobs(registry).length, 2);
    const killAllRes = await killAllActiveJobs('mcp_disconnect', { jobRegistry: registry });
    assert.equal(killAllRes.count, 2);
    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(resA.error, 'codex_aborted');
    assert.equal(resB.error, 'codex_aborted');
    assert.equal(allKillCalls.length, 2);
  } finally {
    sb.cleanup();
  }
});

test('codex-mcp-server: JSON-RPC initialize, tools/list, tools/call, relay denial, concurrent cancel & disconnect reaper', async () => {
  const sb = makeTempSandbox();
  try {
    fs.writeFileSync(
      path.join(sb.codexHome, 'config.toml'),
      'model_provider = "sui"\n[model_providers.sui]\nbase_url = "https://www.sui-xiang.net/v1"\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(sb.stateDir, 'studio-prefs.json'),
      JSON.stringify({ codexRelayAllowedRepos: [sb.allowedRepo] }),
      'utf8'
    );

    const execFn = makeMockExec(
      { [sb.allowedRepo]: sb.allowedRepo, [sb.researchDir]: sb.researchDir },
      `API key configured - ${['sk', '12345***99999'].join('-')}`
    );
    const registry = new Map();
    const input = new PassThrough();
    const output = new PassThrough();
    const messages = [];
    let outBuf = '';
    output.on('data', (chunk) => {
      outBuf += chunk.toString('utf8');
      const lines = outBuf.split('\n');
      outBuf = lines.pop() || '';
      for (const l of lines) if (l.trim()) messages.push(JSON.parse(l));
    });

    let spawnedChild = null;
    const killedPids = [];
    const server = createMcpServer({
      input,
      output,
      homeDir: sb.homeDir,
      codexHome: sb.codexHome,
      stateDir: sb.stateDir,
      platform: 'darwin',
      execFileSyncFn: execFn,
      spawnFn: () => {
        spawnedChild = makeFakeChild(77001);
        return spawnedChild;
      },
      killFn: (pidArg, sig) => {
        killedPids.push([pidArg, sig]);
        setImmediate(() => spawnedChild?.emit('close', null, sig));
      },
      killGraceMs: 50,
      jobRegistry: registry,
      env: {},
    });

    const send = (obj) => input.write(`${JSON.stringify(obj)}\n`);

    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'ping' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'codex_status', arguments: { cwd: sb.researchDir } } });
    send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'codex_review', arguments: { cwd: sb.researchDir, prompt: 'Leak check' } },
    });
    send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'unknown_tool', arguments: {} } });
    send({ jsonrpc: '2.0', id: 7, method: 'unknown/method' });
    input.write('{bad json\n');

    await server.waitIdle();

    const byId = new Map(messages.map((m) => [m.id, m]));
    assert.equal(messages.length, 8); // notification emits zero response
    assert.equal(byId.get(1).result.protocolVersion, '2025-03-26');
    assert.deepEqual(byId.get(2).result, {});
    assert.equal(byId.get(3).result.tools.length, MCP_TOOLS.length);

    const statusObj = JSON.parse(byId.get(4).result.content[0].text);
    assert.equal(statusObj.auth.configured, true);
    assert.equal(statusObj.transport.isThirdPartyRelay, true);
    assert.equal(statusObj.repo_access.allowed, false);
    assert.equal(statusObj.repo_access.code, 'relay_repo_not_allowlisted');

    const deniedCall = byId.get(5).result;
    assert.equal(deniedCall.isError, true);
    assert.equal(JSON.parse(deniedCall.content[0].text).error, 'relay_repo_not_allowlisted');
    assert.equal(byId.get(6).error.code, -32602);
    assert.equal(byId.get(7).error.code, -32601);
    assert.equal(byId.get(null).error.code, -32700);

    // Concurrent review + codex_cancel via tools/call while review is active
    send({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'codex_review', arguments: { cwd: sb.allowedRepo, prompt: 'Cancellable review' } },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(listActiveJobs(registry).length, 1);
    send({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'codex_cancel', arguments: { job_id: 'all' } } });
    await server.waitIdle();
    const cancelToolRes = JSON.parse(messages.find((m) => m.id === 9).result.content[0].text);
    assert.equal(cancelToolRes.ok, true);
    assert.equal(cancelToolRes.count, 1);
    assert.equal(JSON.parse(messages.find((m) => m.id === 8).result.content[0].text).error, 'codex_cancelled');

    // Concurrent review + disconnect reaper kills active child
    send({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'codex_review', arguments: { cwd: sb.allowedRepo, prompt: 'Long review' } },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(listActiveJobs(registry).length, 1);
    input.end(); // simulate Antigravity parent disconnect
    await server.waitIdle();
    assert.deepEqual(killedPids, [[-77001, 'SIGTERM'], [-77001, 'SIGTERM']]);
    const abortedCall = messages.find((m) => m.id === 10);
    assert.equal(JSON.parse(abortedCall.result.content[0].text).error, 'codex_aborted');
  } finally {
    sb.cleanup();
  }
});

test('codex-mcp-server: real stdio subprocess smoke (zero stdout pollution, clean exit on stdin EOF)', async () => {
  const serverPath = path.join(PLUGIN_DIR, 'mcp', 'codex-mcp-server.mjs');
  const child = spawn(process.execPath, [serverPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => {
    stdout += c.toString('utf8');
  });
  child.stderr.on('data', (c) => {
    stderr += c.toString('utf8');
  });

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  child.stdin.end();

  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP server subprocess hung')), 5000);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

  assert.equal(exitCode, 0, `stderr: ${stderr}`);
  const lines = stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].result.serverInfo.name, 'maga-codex');
  assert.deepEqual(lines[1].result.tools.map((t) => t.name), ['codex_review', 'codex_status', 'codex_cancel']);
});

test('codex-policy: probeCodexAuthStatus reads codex-cli stderr status and redacts masked key cleanly', () => {
  const sampleSecret = ['sk', 'FAKE1234567890abcd'].join('-');
  const res = probeCodexAuthStatus({
    spawnSyncFn: () => ({
      status: 0,
      stdout: '',
      stderr: `API key configured - ${sampleSecret}\nAuthentication is checked when you send a request.\n`,
    }),
  });
  assert.equal(res.configured, true);
  assert.equal(res.method, 'codex_cli');
  assert.equal(res.summary.includes('FAKE1234567890'), false);
  assert.match(res.summary, /API key configured - sk-\*\*\*/);
});
