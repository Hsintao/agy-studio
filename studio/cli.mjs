#!/usr/bin/env node
/**
 * MAGA (agy-studio) CLI — unified manager for daemon installation, hot-deploy, rules & diagnostics.
 *
 * Commands:
 *   node studio/cli.mjs install         Build & install daemon from this repo + deploy studio + sync fast-io rules
 *   node studio/cli.mjs deploy          Rebuild & hot-deploy studio JS/CSS bundle into live user/ directory
 *   node studio/cli.mjs sync-rules      Sync critically pruned fast-io rules into ~/.gemini/AGENTS.md
 *   node studio/cli.mjs doctor          Verify daemon, plist, CDP, usage stats, bundle markers & config
 *   node studio/cli.mjs rollback        Strip studio blocks and restore stock defaults
 *   node studio/cli.mjs remote <subcmd> Manage AGY Studio Remote gateway & paired devices (on|off|status|pair|devices|revoke)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CSS_BEGIN,
  JS_BEGIN,
  REPO_ROOT,
  TARGET_CUSTOM_CSS,
  TARGET_CUSTOM_JS,
  buildUserCustomJs,
  deployStudio,
  rollbackStudio,
  stripBlock,
  stripStudioBlocksOnly,
} from './build.mjs';
import { QUOTA_STATE_FILE, discoverEndpoints } from '../core/daemon/env.mjs';
import { collectUsageStatsAsync } from './daemon/usage-service.mjs';
import {
  isOpusGatePluginInstalled,
  syncOpusGatePlugin,
  verifyOpusGateHookNodeRuntime,
} from './daemon/opus-gate-service.mjs';
import {
  isAutoCompactPluginInstalled,
  syncAutoCompactPlugin,
  verifyInstalledHookNodeRuntime,
  verifyLiveScheduleStepDecoder,
} from './daemon/auto-compact-service.mjs';
import {
  findStalePolicyProjects,
  isGitWorkflowPluginInstalled,
  loadGitWorkflowPolicy,
  syncGitWorkflowPlugin,
  verifyGitWorkflowHookNodeRuntime,
} from './daemon/git-workflow-service.mjs';
import {
  inspectLegacyLocalAnchorsFile,
  isAnchorsPluginInstalled,
  syncAnchorsPlugin,
  verifyAnchorsHookNodeRuntime,
} from './daemon/anchors-service.mjs';
import { collectWinProxyDiagnostics, inspectWinCoreDaemon } from '../core/daemon/win-service.mjs';
import { evaluateDeployGuard, readDeployMeta } from './deploy-meta.mjs';
import { collectRemoteControlDiagnostics, handleRemoteCommand } from './remote-cli.mjs';

export { collectRemoteControlDiagnostics } from './remote-cli.mjs';

const HOME = homedir();
const AGENTS_MD = path.join(HOME, '.gemini', 'AGENTS.md');
const AGY_CONFIG_JSON = path.join(HOME, '.gemini', 'config', 'config.json');
const DAEMON_PLIST = path.join(HOME, 'Library', 'LaunchAgents', 'com.antigravity.anti-claude.daemon.plist');
const RULES_SRC = path.join(REPO_ROOT, 'studio', 'rules', 'fast-io.md');

const RULE_BEGIN = '<!-- BEGIN agy-fast-io-pruned -->';
const RULE_END = '<!-- END agy-fast-io-pruned -->';
const DEFAULT_ORCHESTRATOR_MODEL_ID = 1532; // Gemini 4 Neon (High)
const DEFAULT_ORCHESTRATOR_MODEL_ENUM = 'MODEL_PLACEHOLDER_M532';

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function syncFastIoRules() {
  const block = readFileSync(RULES_SRC, 'utf8').trim();
  const existing = existsSync(AGENTS_MD) ? readFileSync(AGENTS_MD, 'utf8') : '';
  const cleaned = stripBlock(existing, RULE_BEGIN, RULE_END).trim();
  const next = cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`;
  mkdirSync(path.dirname(AGENTS_MD), { recursive: true });
  writeFileSync(AGENTS_MD, next, 'utf8');
  return { ok: true, path: AGENTS_MD };
}

function removeFastIoRules(agentsMdPath = AGENTS_MD) {
  if (!existsSync(agentsMdPath)) {
    return { ok: true, removed: false, path: agentsMdPath };
  }
  const existing = readFileSync(agentsMdPath, 'utf8');
  if (!existing.includes(RULE_BEGIN)) {
    return { ok: true, removed: false, path: agentsMdPath };
  }
  const cleaned = stripBlock(existing, RULE_BEGIN, RULE_END).trim();
  writeFileSync(agentsMdPath, cleaned ? `${cleaned}\n` : '', 'utf8');
  return { ok: true, removed: true, path: agentsMdPath };
}

async function applyCollapsedStepsPreference() {
  // Persist verboseConversationSteps: false on disk AND push into live React pref store via CDP
  // so running Antigravity does not overwrite the disk edit on exit.
  if (existsSync(AGY_CONFIG_JSON)) {
    const cfg = readJsonSafe(AGY_CONFIG_JSON);
    if (cfg && typeof cfg === 'object') {
      cfg.userSettings = cfg.userSettings || {};
      if (cfg.userSettings.verboseConversationSteps !== false) {
        cfg.userSettings.verboseConversationSteps = false;
        writeFileSync(AGY_CONFIG_JSON, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      }
    }
  }
  try {
    const { cdpPrefs } = await import(pathToFileURL(path.join(REPO_ROOT, 'install.mjs')).href);
    if (typeof cdpPrefs === 'function') {
      await cdpPrefs({ project4kMode: 1, verboseConversationSteps: false });
    }
  } catch {}
}

async function applyDefaultOrchestratorModelPreference() {
  // Default Orchestrator planner to Gemini 4 Neon (High) only when unset, preserving explicit user overrides.
  let cdpHandled = false;
  try {
    const { cdpPrefs } = await import(pathToFileURL(path.join(REPO_ROOT, 'install.mjs')).href);
    if (typeof cdpPrefs === 'function') {
      const live = await cdpPrefs(null, ['orchestratorModel']);
      if (live?.ok) {
        cdpHandled = true;
        const current = live.after?.orchestratorModel;
        if (current === 0 || current === undefined || current === null) {
          await cdpPrefs({ orchestratorModel: DEFAULT_ORCHESTRATOR_MODEL_ID });
        }
      }
    }
  } catch {}
  if (!cdpHandled && existsSync(AGY_CONFIG_JSON)) {
    const cfg = readJsonSafe(AGY_CONFIG_JSON);
    if (cfg && typeof cfg === 'object') {
      cfg.userSettings = cfg.userSettings || {};
      const cur = cfg.userSettings.orchestratorModel;
      if (cur === undefined || cur === null || cur === '' || cur === 0 || cur === 'MODEL_UNSPECIFIED') {
        cfg.userSettings.orchestratorModel = DEFAULT_ORCHESTRATOR_MODEL_ENUM;
        writeFileSync(AGY_CONFIG_JSON, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      }
    }
  }
}

async function runAntiClaudeInstall({ noShortcut = false } = {}) {
  await buildUserCustomJs({ writeToRepo: true, allowPrebuilt: true });
  // Strip studio blocks before base install so base custom.{js,css} installs cleanly
  stripStudioBlocksOnly();
  const installScript = path.join(REPO_ROOT, 'install.mjs');
  const args = [installScript, 'install', '--no-auto-update', '--no-agents-rule', '--no-step-unlock'];
  if (noShortcut) args.push('--no-shortcut');
  execFileSync(process.execPath, args, { stdio: 'inherit', cwd: REPO_ROOT });
  await applyCollapsedStepsPreference();
  await applyDefaultOrchestratorModelPreference();
}

function sameNormalizedPath(aPath, bPath) {
  if (!aPath || !bPath) return false;
  try {
    const a = realpathSync(aPath);
    const b = realpathSync(bPath);
    return process.platform === 'darwin' || process.platform === 'win32'
      ? a.toLowerCase() === b.toLowerCase()
      : a === b;
  } catch {
    return path.resolve(aPath).toLowerCase() === path.resolve(bPath).toLowerCase();
  }
}

export async function runDoctor() {
  let baseDoctor = null;
  try {
    const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'install.mjs'), 'doctor'], {
      encoding: 'utf8',
      cwd: REPO_ROOT,
    });
    baseDoctor = JSON.parse(out);
  } catch (err) {
    baseDoctor = { ok: false, error: String(err?.message || err) };
  }

  const expectedDaemonScript = path.join(REPO_ROOT, 'core', 'daemon.mjs');
  let pointsToStudio = false;
  let daemonRepoDir = null;

  if (process.platform === 'darwin') {
    const plistText = existsSync(DAEMON_PLIST) ? readFileSync(DAEMON_PLIST, 'utf8') : '';
    pointsToStudio = plistText.includes(expectedDaemonScript);
    const plistDaemonMatch = plistText.match(/<string>([^<]*[\\/]core[\\/]daemon\.mjs)<\/string>/);
    daemonRepoDir = plistDaemonMatch ? path.dirname(path.dirname(plistDaemonMatch[1].trim())) : null;
  } else if (process.platform === 'win32') {
    const winDaemon = baseDoctor?.coreEngine?.daemon || inspectWinCoreDaemon();
    const daemonScriptPath = winDaemon?.scriptPath || null;
    pointsToStudio = Boolean(daemonScriptPath && sameNormalizedPath(daemonScriptPath, expectedDaemonScript));
    daemonRepoDir = winDaemon?.daemonRepoDir || (daemonScriptPath ? path.dirname(path.dirname(daemonScriptPath)) : null);
  } else {
    const unitPath = path.join(HOME, '.config', 'systemd', 'user', 'anti-claude-daemon.service');
    const unitText = existsSync(unitPath) ? readFileSync(unitPath, 'utf8') : '';
    const unitMatch = unitText.match(/ExecStart="[^"]+"\s+"([^"]+[\\/]core[\\/]daemon\.mjs)"/);
    const daemonScriptPath = unitMatch ? unitMatch[1].trim() : null;
    pointsToStudio = Boolean(daemonScriptPath && sameNormalizedPath(daemonScriptPath, expectedDaemonScript));
    daemonRepoDir = daemonScriptPath ? path.dirname(path.dirname(daemonScriptPath)) : null;
  }

  const hasJsMarker = existsSync(TARGET_CUSTOM_JS) && readFileSync(TARGET_CUSTOM_JS, 'utf8').includes(JS_BEGIN);
  const hasCssMarker = existsSync(TARGET_CUSTOM_CSS) && readFileSync(TARGET_CUSTOM_CSS, 'utf8').includes(CSS_BEGIN);
  const agyCfg = readJsonSafe(AGY_CONFIG_JSON);
  const hasFastIo = existsSync(AGENTS_MD) && readFileSync(AGENTS_MD, 'utf8').includes(RULE_BEGIN);
  const usage = await collectUsageStatsAsync({ force: true });
  const deployMeta = readDeployMeta();
  const remoteControl = collectRemoteControlDiagnostics();

  const baseDoctorOk = Boolean(
    baseDoctor && !baseDoctor.error && (baseDoctor.ok === true || baseDoctor.status === 'partial')
  );
  const devToolsPortPresent = discoverEndpoints().some((ep) => Boolean(ep.portFile && existsSync(ep.portFile)));
  const cdpStatus = devToolsPortPresent ? 'ready' : 'pending_restart';
  const restartRequired = !devToolsPortPresent;
  const restartHint = restartRequired
    ? 'Antigravity is not yet exposing DevToolsActivePort. Ask the user to manually quit and reopen Antigravity once (never force-kill from inside an active Antigravity session) so the daemon can attach via CDP.'
    : null;

  let daemonAlignedWithDeploy = true;
  if (daemonRepoDir && deployMeta.present && deployMeta.meta?.worktreePath) {
    daemonAlignedWithDeploy = sameNormalizedPath(deployMeta.meta.worktreePath, daemonRepoDir);
  }
  const daemonLabel =
    process.platform === 'darwin'
      ? 'LaunchAgent daemon'
      : process.platform === 'win32'
        ? 'Windows daemon'
        : 'systemd daemon';
  const daemonSplitBrainWarning =
    !daemonAlignedWithDeploy && deployMeta.meta
      ? `UI/daemon split-brain: live bundle deployed from '${deployMeta.meta.branch || 'unknown'}' (${deployMeta.meta.worktreePath}), while ${daemonLabel} runs core/daemon.mjs from '${daemonRepoDir}'.`
      : null;

  return {
    ok: Boolean(
      baseDoctorOk &&
      pointsToStudio &&
      hasJsMarker &&
      hasCssMarker &&
      usage?.ok &&
      remoteControl.ok
    ),
    cdpStatus,
    restartRequired,
    ...(restartHint ? { restartHint } : {}),
    repoRoot: REPO_ROOT,
    daemonRepoDir,
    daemonAlignedWithDeploy,
    ...(daemonSplitBrainWarning ? { daemonSplitBrainWarning } : {}),
    deployedFrom: deployMeta.meta,
    ...(deployMeta.nonMainWarning ? { deployedFromWarning: deployMeta.nonMainWarning } : {}),
    daemonPointsToStudio: pointsToStudio,
    ...(baseDoctor?.antigravityAppExe ? { antigravityAppExe: baseDoctor.antigravityAppExe } : {}),
    studioBundle: { jsInjected: hasJsMarker, cssInjected: hasCssMarker },
    remoteControlEnabled: agyCfg?.userSettings?.remoteControlEnabled ?? agyCfg?.remoteControlEnabled ?? null,
    remoteControl,
    verboseConversationSteps: agyCfg?.userSettings?.verboseConversationSteps ?? null,
    orchestratorModel: agyCfg?.userSettings?.orchestratorModel ?? null,
    fastIoRuleInstalled: hasFastIo,
    opusGatePluginInstalled: isOpusGatePluginInstalled(),
    opusGateHookNode: verifyOpusGateHookNodeRuntime(),
    opusGateQuotaStatePresent: existsSync(QUOTA_STATE_FILE),
    autoCompactPluginInstalled: isAutoCompactPluginInstalled(),
    autoCompactHookNode: verifyInstalledHookNodeRuntime(),
    autoCompactDecoder: verifyLiveScheduleStepDecoder(),
    gitWorkflowPluginInstalled: isGitWorkflowPluginInstalled(),
    gitWorkflowHookNode: verifyGitWorkflowHookNodeRuntime(),
    anchorsPluginInstalled: isAnchorsPluginInstalled(),
    anchorsHookNode: verifyAnchorsHookNodeRuntime(),
    ...(inspectLegacyLocalAnchorsFile(REPO_ROOT)
      ? {
          legacyLocalAnchorsFile: inspectLegacyLocalAnchorsFile(REPO_ROOT),
          legacyLocalAnchorsHint:
            'Retired Pillar 2 rule file detected (.agents/rules/anchors.local.md). Review and remove it if no longer needed so Antigravity stops re-reading stale rules.',
        }
      : {}),
    gitWorkflowStaleProjects: findStalePolicyProjects(loadGitWorkflowPolicy()),
    proxyDiagnostics: collectProxyDiagnostics(),
    usageSummary: {
      daysCount: usage.days.length,
      unread: usage.unread,
      latestDay: usage.days.at(-1)?.date || null,
    },
    baseDoctor,
  };
}

function collectProxyDiagnostics() {
  const proxyKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];
  const shellProxyEnvKeys = proxyKeys.filter((k) => {
    const v = process.env[k];
    return typeof v === 'string' && v.trim().length > 0;
  });
  let systemProxy = null;
  let hint = null;
  if (process.platform === 'darwin') {
    try {
      const raw = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1500 });
      systemProxy = {
        httpEnabled: /\bHTTPEnable\s*:\s*1\b/.test(raw),
        httpsEnabled: /\bHTTPSEnable\s*:\s*1\b/.test(raw),
        socksEnabled: /\bSOCKSEnable\s*:\s*1\b/.test(raw),
        pacEnabled: /\bProxyAutoConfigEnable\s*:\s*1\b/.test(raw),
      };
      const anySysProxy = systemProxy.httpEnabled || systemProxy.httpsEnabled || systemProxy.socksEnabled || systemProxy.pacEnabled;
      if (shellProxyEnvKeys.length > 0 && !anySysProxy) {
        hint = 'Shell proxy env vars detected while macOS System Proxy is disabled; AGY Studio auto-forwards proxy env vars during CDP relaunch, and enabling System Proxy or TUN mode is recommended if Antigravity language_server reports loadCodeAssist: EOF.';
      }
    } catch {
      systemProxy = null;
    }
  } else if (process.platform === 'win32') {
    systemProxy = collectWinProxyDiagnostics();
    if (systemProxy) {
      const anySysProxy = systemProxy.httpEnabled || systemProxy.httpsEnabled || systemProxy.socksEnabled || systemProxy.pacEnabled;
      if (shellProxyEnvKeys.length > 0 && !anySysProxy) {
        hint = 'Shell proxy env vars detected while Windows System Proxy is disabled; enabling System Proxy or TUN mode is recommended if Antigravity language_server reports loadCodeAssist: EOF.';
      }
    }
  }
  return { shellProxyEnvKeys, systemProxy, hint };
}

const isMainModule = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMainModule) {
  const [cmd = 'deploy', ...cliArgs] = process.argv.slice(2);
  const allowNonMainDeploy =
    cliArgs.includes('--preview') ||
    cliArgs.includes('--force') ||
    process.env.MAGA_DEPLOY_ALLOW_NON_MAIN === '1';
  const skipRulesSync = cliArgs.includes('--no-rules');
  const skipShortcut = cliArgs.includes('--no-shortcut');

  try {
    if (cmd === 'install') {
      const installGuard = evaluateDeployGuard(REPO_ROOT, { allowNonMain: allowNonMainDeploy, mode: 'install' });
      if (!installGuard.allowed) {
        throw new Error(installGuard.reason);
      }
      await runAntiClaudeInstall({ noShortcut: skipShortcut });
      const deployRes = await deployStudio({ allowNonMain: allowNonMainDeploy, mode: 'install' });
      const rulesRes = skipRulesSync
        ? { ok: true, skipped: true, reason: '--no-rules' }
        : syncFastIoRules();
      const pluginRes = syncOpusGatePlugin();
      const compactPluginRes = syncAutoCompactPlugin();
      const gitWorkflowPluginRes = syncGitWorkflowPlugin();
      const anchorsPluginRes = syncAnchorsPlugin();
      console.log(JSON.stringify({ ok: true, command: 'install', deploy: deployRes, rules: rulesRes, opusGatePlugin: pluginRes, autoCompactPlugin: compactPluginRes, gitWorkflowPlugin: gitWorkflowPluginRes, anchorsPlugin: anchorsPluginRes }, null, 2));
    } else if (cmd === 'deploy') {
      const res = await deployStudio({ allowNonMain: allowNonMainDeploy });
      await applyDefaultOrchestratorModelPreference();
      const shouldSyncPlugins = Boolean(res?.ok && !allowNonMainDeploy && !res?.deployedFrom?.preview);
      const opusGatePluginRes = shouldSyncPlugins
        ? syncOpusGatePlugin()
        : { ok: true, skipped: true, reason: 'preview_deploy' };
      const compactPluginRes = shouldSyncPlugins
        ? syncAutoCompactPlugin()
        : { ok: true, skipped: true, reason: 'preview_deploy' };
      const gitWorkflowPluginRes = shouldSyncPlugins
        ? syncGitWorkflowPlugin()
        : { ok: true, skipped: true, reason: 'preview_deploy' };
      const anchorsPluginRes = shouldSyncPlugins
        ? syncAnchorsPlugin()
        : { ok: true, skipped: true, reason: 'preview_deploy' };
      console.log(JSON.stringify({ ...res, opusGatePlugin: opusGatePluginRes, autoCompactPlugin: compactPluginRes, gitWorkflowPlugin: gitWorkflowPluginRes, anchorsPlugin: anchorsPluginRes }, null, 2));
    } else if (cmd === 'sync-rules') {
      const rulesRes = syncFastIoRules();
      const pluginRes = syncOpusGatePlugin();
      const compactPluginRes = syncAutoCompactPlugin();
      const gitWorkflowPluginRes = syncGitWorkflowPlugin();
      const anchorsPluginRes = syncAnchorsPlugin();
      console.log(JSON.stringify({ ...rulesRes, opusGatePlugin: pluginRes, autoCompactPlugin: compactPluginRes, gitWorkflowPlugin: gitWorkflowPluginRes, anchorsPlugin: anchorsPluginRes }, null, 2));
    } else if (cmd === 'doctor') {
      const report = await runDoctor();
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 1);
    } else if (cmd === 'rollback') {
      const rollbackRes = rollbackStudio();
      const rulesRes = removeFastIoRules();
      const pluginRes = syncOpusGatePlugin({ remove: true });
      const compactPluginRes = syncAutoCompactPlugin({ remove: true });
      const gitWorkflowPluginRes = syncGitWorkflowPlugin({ remove: true });
      const anchorsPluginRes = syncAnchorsPlugin({ remove: true });
      console.log(JSON.stringify({ ...rollbackRes, rules: rulesRes, opusGatePlugin: pluginRes, autoCompactPlugin: compactPluginRes, gitWorkflowPlugin: gitWorkflowPluginRes, anchorsPlugin: anchorsPluginRes }, null, 2));
    } else if (cmd === 'remote') {
      const res = await handleRemoteCommand(cliArgs);
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.error(`Unknown command: ${cmd}\nUse: install | deploy | sync-rules | doctor | rollback | remote`);
      process.exit(1);
    }
  } catch (err) {
    console.error('[AGY Studio]', err?.message || err);
    process.exit(1);
  }
}
