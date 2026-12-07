/**
 * Managed `maga-codex` Opt-In Antigravity Plugin Service:
 * - Idempotently syncs/removes `maga-codex` (pinned Node & `${PLUGIN_ROOT}`).
 * - Probes local `codex` CLI, `~/.codex/config.toml` transport, official quota (30s TTL cache) & local telemetry without ever touching `auth.json`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, STATE_DIR, STUDIO_PREFS_FILE } from '../../core/daemon/env.mjs';
import { classifyCodexTransport, readCodexConfig } from '../plugin/maga-codex/mcp/lib/codex-policy.mjs';
import { probeOfficialCodexQuota, summarizeCodexTelemetry } from '../plugin/maga-codex/mcp/lib/codex-quota.mjs';
import { getPluginTargetDir, isPluginInstalled, syncManagedPlugin } from './plugin-sync.mjs';

export const CODEX_PLUGIN_NAME = 'maga-codex';

export const CODEX_PLUGIN_FILES = Object.freeze([
  'plugin.json',
  'mcp_config.json',
  'rules/AGENTS.md',
  'skills/codex-review/SKILL.md',
  'skills/codex-exec/SKILL.md',
  'mcp/codex-mcp-server.mjs',
  'mcp/lib/codex-policy.mjs',
  'mcp/lib/codex-runner.mjs',
  'mcp/lib/codex-exec.mjs',
  'mcp/lib/codex-quota.mjs',
  'mcp/lib/review-schema.json',
  'mcp/lib/exec-schema.json',
]);

const REQUIRED_PLUGIN_FILES = CODEX_PLUGIN_FILES;
const EXECUTABLE_PLUGIN_FILES = new Set(['mcp/codex-mcp-server.mjs']);
const QUOTA_CACHE_TTL_MS = 30_000;
const quotaCache = new Map();

export const CODEX_ACTIONS = new Set(['syncCodexPlugin', 'getCodexStatus', 'codex.status', 'codex.quota']);

export function isCodexPluginInstalled(opts = {}) {
  return isPluginInstalled(CODEX_PLUGIN_NAME, REQUIRED_PLUGIN_FILES, opts);
}

export function syncCodexPlugin({ remove = false } = {}, opts = {}) {
  return syncManagedPlugin(
    {
      pluginName: CODEX_PLUGIN_NAME,
      pluginFiles: CODEX_PLUGIN_FILES,
      requiredFiles: REQUIRED_PLUGIN_FILES,
      executableFiles: EXECUTABLE_PLUGIN_FILES,
      remove,
    },
    opts
  );
}

function readStudioCodexPrefs(fsMod, opts = {}) {
  let prefs = opts.studioPrefs || null;
  if (!prefs) {
    const prefsFile =
      opts.studioPrefsFile || (opts.stateDir ? path.join(opts.stateDir, 'studio-prefs.json') : STUDIO_PREFS_FILE);
    try {
      if (fsMod.existsSync(prefsFile)) {
        prefs = JSON.parse(fsMod.readFileSync(prefsFile, 'utf8'));
      }
    } catch {}
  }
  return {
    pluginEnabled: Boolean(prefs?.codexPluginEnabled),
    execEnabled: Boolean(prefs?.codexExecEnabled),
  };
}

async function cachedProbeOfficialCodexQuota(opts = {}) {
  const fsMod = opts.fsImpl || opts.fsMod || fs;
  const codexHome = opts.codexHome || opts.env?.CODEX_HOME || process.env.CODEX_HOME || path.join(HOME, '.codex');
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const forceRefresh = Boolean(opts.forceRefresh);
  const tag = opts.probeQuotaFn || opts.spawnFn || null;
  const cacheKey = String(codexHome);
  const hit = quotaCache.get(cacheKey);
  if (!forceRefresh && hit && hit.tag === tag && nowMs - hit.ts < QUOTA_CACHE_TTL_MS) {
    return hit.value;
  }
  const probeFn = opts.probeQuotaFn || probeOfficialCodexQuota;
  const env = opts.env ? { ...opts.env } : { ...process.env };
  if (codexHome && !env.CODEX_HOME) env.CODEX_HOME = codexHome;
  try {
    const res = await probeFn({
      timeoutMs: opts.timeoutMs ?? 4000,
      transport: opts.transport ?? null,
      spawnFn: opts.spawnFn,
      env,
      codexBin: opts.codexBin,
      platform: opts.platform,
      fsImpl: fsMod,
    });
    if (res && typeof res === 'object') {
      quotaCache.set(cacheKey, { ts: nowMs, value: res, tag });
      return res;
    }
  } catch {}
  return { available: false, reason: 'probe_failed', accountType: null, planType: null, primary: null, secondary: null, credits: null };
}

export function probeLocalCodexStatus(opts = {}) {
  const fsMod = opts.fsMod || opts.fsImpl || fs;
  const execFn = opts.execFileSyncFn || execFileSync;
  const codexHome = opts.codexHome || process.env.CODEX_HOME || path.join(HOME, '.codex');
  const stateDir = opts.stateDir || STATE_DIR;
  const pluginInstalled = isCodexPluginInstalled(opts);
  const { pluginEnabled, execEnabled } = readStudioCodexPrefs(fsMod, opts);

  let codexAvailable = false;
  let codexVersion = '';
  const runVersion = (bin) =>
    String(
      execFn(bin, ['--version'], {
        encoding: 'utf8',
        timeout: 2000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }) || ''
    ).trim();

  try {
    const out = runVersion('codex');
    codexAvailable = true;
    codexVersion = out.split(/\r?\n/)[0]?.trim().slice(0, 80) || 'codex';
  } catch (err) {
    if (process.platform === 'win32' && !opts.execFileSyncFn && err?.code === 'ENOENT') {
      try {
        const out = runVersion('codex.cmd');
        codexAvailable = true;
        codexVersion = out.split(/\r?\n/)[0]?.trim().slice(0, 80) || 'codex';
      } catch {}
    }
  }

  const { exists: configPresent, config } = readCodexConfig({ fsMod, codexHome, env: opts.env });
  const transport = classifyCodexTransport(config, { env: opts.env });
  const provider = configPresent ? String(config.model_provider || transport.providerName || '') : '';
  const isThirdPartyRelay = Boolean(transport.isThirdPartyRelay);

  let telemetry = {
    ok: true, totalRuns: 0, reviewRuns: 0, execRuns: 0, resumeRuns: 0,
    totalEstimatedUsd: 0, last7dEstimatedUsd: 0, todayEstimatedUsd: 0, lastRunAt: null, lastModel: null, lastProvider: null,
  };
  try {
    const tel = summarizeCodexTelemetry({ stateDir, nowMs: opts.nowMs, fsImpl: fsMod });
    if (tel && typeof tel === 'object') telemetry = tel;
  } catch {}

  const base = {
    ok: true,
    pluginInstalled,
    pluginEnabled,
    execEnabled,
    codexAvailable,
    codexVersion,
    configPresent,
    provider,
    isThirdPartyRelay,
    transport,
    telemetry,
  };
  if (opts.includeQuota !== true) return base;
  return cachedProbeOfficialCodexQuota({ ...opts, codexHome, transport }).then((officialQuota) => ({
    ...base,
    officialQuota,
  }));
}

export async function handleCodexRpc(action, payload = {}, opts = {}) {
  switch (action) {
    case 'syncCodexPlugin':
      return syncCodexPlugin(payload, opts);
    case 'getCodexStatus':
    case 'codex.status': {
      const status = await probeLocalCodexStatus({
        ...opts,
        includeQuota: Boolean(payload?.includeQuota),
        forceRefresh: Boolean(payload?.forceRefresh),
      });
      return {
        ...status,
        pluginDir: getPluginTargetDir(CODEX_PLUGIN_NAME, opts),
      };
    }
    case 'codex.quota': {
      const status = await probeLocalCodexStatus({
        ...opts,
        includeQuota: true,
        forceRefresh: Boolean(payload?.forceRefresh),
      });
      return {
        ok: true,
        available: Boolean(status.officialQuota?.available),
        officialQuota: status.officialQuota,
        telemetry: status.telemetry,
        transport: status.transport,
        execEnabled: status.execEnabled,
        pluginEnabled: status.pluginEnabled,
      };
    }
    default:
      return { ok: false, error: `unsupported_codex_action:${action}` };
  }
}
