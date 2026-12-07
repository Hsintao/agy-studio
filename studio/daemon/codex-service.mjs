/**
 * Managed `maga-codex` Opt-In Antigravity Plugin Service:
 * - Idempotently syncs/removes `maga-codex` (read-only `codex_review` MCP server, pinned Node & `${PLUGIN_ROOT}`).
 * - Probes local `codex` CLI availability and `~/.codex/config.toml` provider metadata without ever touching `auth.json`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME } from '../../core/daemon/env.mjs';
import { getPluginTargetDir, isPluginInstalled, syncManagedPlugin } from './plugin-sync.mjs';

export const CODEX_PLUGIN_NAME = 'maga-codex';

export const CODEX_PLUGIN_FILES = Object.freeze([
  'plugin.json',
  'mcp_config.json',
  'rules/AGENTS.md',
  'skills/codex-review/SKILL.md',
  'mcp/codex-mcp-server.mjs',
  'mcp/lib/codex-policy.mjs',
  'mcp/lib/codex-runner.mjs',
  'mcp/lib/review-schema.json',
]);

const REQUIRED_PLUGIN_FILES = CODEX_PLUGIN_FILES;
const EXECUTABLE_PLUGIN_FILES = new Set(['mcp/codex-mcp-server.mjs']);

export const CODEX_ACTIONS = new Set(['syncCodexPlugin', 'getCodexStatus']);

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

function unquoteTomlValue(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(?:"([^"]*)"|'([^']*)')/);
  return m ? (m[1] ?? m[2] ?? '').trim() : '';
}

function isOfficialOpenAiUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return true;
  try {
    const host = new URL(s).hostname.toLowerCase();
    return host === 'api.openai.com' || host === 'chatgpt.com' || host.endsWith('.openai.com');
  } catch {
    return false;
  }
}

function parseCodexConfigToml(rawText) {
  const providers = new Map();
  let section = '';
  let modelProvider = '';
  let topBaseUrl = '';

  for (const rawLine of String(rawText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].trim();
    const val = unquoteTomlValue(kvMatch[2]);
    if (!val) continue;

    if (!section) {
      if (key === 'model_provider') modelProvider = val;
      else if (key === 'openai_base_url' || key === 'base_url') topBaseUrl = val;
    } else if (section.startsWith('model_providers.')) {
      const provKey = section.slice('model_providers.'.length).replace(/^["']|["']$/g, '').trim();
      if (!provKey) continue;
      const entry = providers.get(provKey) || { name: '', baseUrl: '' };
      if (key === 'name') entry.name = val;
      else if (key === 'base_url') entry.baseUrl = val;
      providers.set(provKey, entry);
    }
  }

  const activeMeta = modelProvider ? providers.get(modelProvider) : null;
  const provider = modelProvider || activeMeta?.name || '';
  const effectiveBaseUrl = activeMeta?.baseUrl || topBaseUrl || '';
  const nonOfficialProvider = Boolean(provider && provider.toLowerCase() !== 'openai');
  const nonOfficialBaseUrl = Boolean(effectiveBaseUrl && !isOfficialOpenAiUrl(effectiveBaseUrl));
  return {
    provider,
    isThirdPartyRelay: nonOfficialProvider || nonOfficialBaseUrl,
  };
}

export function probeLocalCodexStatus(opts = {}) {
  const fsMod = opts.fsMod || fs;
  const execFn = opts.execFileSyncFn || execFileSync;
  const codexHome = opts.codexHome || process.env.CODEX_HOME || path.join(HOME, '.codex');
  const pluginInstalled = isCodexPluginInstalled(opts);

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

  const configPath = path.join(codexHome, 'config.toml');
  let configPresent = false;
  let provider = '';
  let isThirdPartyRelay = false;
  try {
    if (fsMod.existsSync(configPath)) {
      configPresent = true;
      const tomlText = fsMod.readFileSync(configPath, 'utf8');
      const parsed = parseCodexConfigToml(tomlText);
      provider = parsed.provider;
      isThirdPartyRelay = parsed.isThirdPartyRelay;
    }
  } catch {}

  return {
    ok: true,
    pluginInstalled,
    codexAvailable,
    codexVersion,
    configPresent,
    provider,
    isThirdPartyRelay,
  };
}

export async function handleCodexRpc(action, payload = {}, opts = {}) {
  switch (action) {
    case 'syncCodexPlugin':
      return syncCodexPlugin(payload, opts);
    case 'getCodexStatus':
      return {
        ...probeLocalCodexStatus(opts),
        pluginDir: getPluginTargetDir(CODEX_PLUGIN_NAME, opts),
      };
    default:
      return { ok: false, error: `unsupported_codex_action:${action}` };
  }
}
