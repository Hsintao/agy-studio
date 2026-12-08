/**
 * Managed `maga-codex` Opt-In Antigravity Plugin Service:
 * - Idempotently syncs/removes `maga-codex` (pinned Node & `${PLUGIN_ROOT}`).
 * - Probes local `codex` CLI, `~/.codex/config.toml` transport, official quota (60s TTL cache) & local telemetry.
 * - Manages dual-slot `0600` Codex credentials (`oauth` / `api_key`), `config.toml` updates, and `codex login` OAuth flow.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, STATE_DIR, STUDIO_PREFS_FILE } from '../../core/daemon/env.mjs';
import { classifyCodexTransport, probeOfficialCodexQuota, readCodexConfig, summarizeCodexTelemetry } from '../../core/shared/codex-core.mjs';
import { killProcessTree, resolveCodexSpawnSpec } from '../../core/shared/codex-process.mjs';
import { readJsonSafe, renameWithWinRetry } from '../../core/shared/fs-atomic.mjs';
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
  'mcp/lib/core.gen.mjs',
  'mcp/lib/review-schema.json',
  'mcp/lib/exec-schema.json',
]);

const REQUIRED_PLUGIN_FILES = CODEX_PLUGIN_FILES;
const EXECUTABLE_PLUGIN_FILES = new Set(['mcp/codex-mcp-server.mjs']);
const QUOTA_CACHE_TTL_MS = 60_000;
const OAUTH_LOGIN_TIMEOUT_MS = 5 * 60_000;
const AUTH_FILE = 'auth.json';
const OAUTH_SLOT_FILE = 'auth.oauth.slot.json';
const APIKEY_SLOT_FILE = 'auth.apikey.slot.json';
const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol';
const DEFAULT_CODEX_EFFORT = 'high';
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);
const MODEL_RE = /^[A-Za-z0-9][\w.:-]{0,127}$/;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const OAUTH_URL_RE = /https:\/\/auth\.openai\.com\/oauth\/authorize[^\s"'<>]*/i;

const quotaCache = new Map();
const quotaHomeGen = new Map();
const activeOAuthLogins = new Map();
let nextQuotaGen = 0;

export const CODEX_ACTIONS = new Set([
  'syncCodexPlugin',
  'getCodexStatus',
  'codex.status',
  'codex.quota',
  'codex.config.save',
  'saveCodexConfig',
  'codex.login.start',
  'startCodexOAuthLogin',
]);

function resolveCodexHome(opts = {}) {
  return opts.codexHome || opts.env?.CODEX_HOME || process.env.CODEX_HOME || path.join(HOME, '.codex');
}

function invalidateQuotaCacheForHome(codexHome) {
  const homeKey = String(codexHome);
  const prefix = `${homeKey}|`;
  nextQuotaGen += 1;
  quotaHomeGen.set(homeKey, { gen: nextQuotaGen, tKey: '' });
  for (const key of quotaCache.keys()) {
    if (key.startsWith(prefix)) quotaCache.delete(key);
  }
}

function writeFileAtomic0600(filePath, content, fsMod = fs, platform = process.platform) {
  fsMod.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    fsMod.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { fsMod.chmodSync?.(tmp, 0o600); } catch {}
    renameWithWinRetry(tmp, filePath, { platform, renameFn: (src, dst) => fsMod.renameSync(src, dst) });
  } catch (err) {
    try { fsMod.rmSync?.(tmp, { force: true }); } catch {}
    throw err;
  }
}

export function classifyAuthFile(authPath, fsMod = fs) {
  const j = readJsonSafe(authPath, null, fsMod);
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 'none';
  if (j.auth_mode === 'chatgpt' || (j.tokens && typeof j.tokens === 'object')) return 'oauth';
  if (j.auth_mode === 'apikey' || (typeof j.OPENAI_API_KEY === 'string' && j.OPENAI_API_KEY.trim().length > 0)) {
    return 'api_key';
  }
  return 'none';
}

export function backupActiveAuthToSlot(codexHome, fsMod = fs, platform = process.platform) {
  const authPath = path.join(codexHome, AUTH_FILE);
  const kind = classifyAuthFile(authPath, fsMod);
  if (kind !== 'oauth' && kind !== 'api_key') return kind;
  const slotPath = path.join(codexHome, kind === 'oauth' ? OAUTH_SLOT_FILE : APIKEY_SLOT_FILE);
  writeFileAtomic0600(slotPath, fsMod.readFileSync(authPath, 'utf8'), fsMod, platform);
  return kind;
}

function validateCodexBaseUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null) return { ok: true, baseUrl: '' };
  if (typeof rawUrl !== 'string' || /[\r\n"'\u0000-\u001f\u007f]/.test(rawUrl)) return { ok: false, error: 'invalid_base_url' };
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: true, baseUrl: '' };
  if (/[\s"'\\]/.test(trimmed)) return { ok: false, error: 'invalid_base_url' };
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isLocalHttp = parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]');
    if ((parsed.protocol !== 'https:' && !isLocalHttp) || !host || parsed.username || parsed.password) {
      return { ok: false, error: 'invalid_base_url' };
    }
    return { ok: true, baseUrl: trimmed };
  } catch {
    return { ok: false, error: 'invalid_base_url' };
  }
}

function stripLineComment(line) {
  let quote = '', escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quote = '';
    } else if (quote === "'") {
      if (ch === "'") quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function splitDottedParts(raw) {
  const parts = [];
  let cur = '', quote = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) { cur += raw[++i]; continue; }
      if (ch === quote) quote = ''; else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '.') { if (cur.trim()) parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function advanceTomlDepth(line, state) {
  for (let i = 0; i < line.length; i += 1) {
    if (state.mlQuote) {
      if (line.startsWith(state.mlQuote, i)) { state.mlQuote = ''; i += 2; }
      else if (state.mlQuote === '"""' && line[i] === '\\') i += 1;
      continue;
    }
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) { state.mlQuote = line.slice(i, i + 3); i += 2; continue; }
    const ch = line[i];
    if (ch === '#') break;
    if (ch === '"' || ch === "'") {
      const q = ch;
      for (i += 1; i < line.length; i += 1) {
        if (q === '"' && line[i] === '\\') { i += 1; continue; }
        if (line[i] === q) break;
      }
      continue;
    }
    if (ch === '[' || ch === '{') state.depth += 1;
    else if (ch === ']' || ch === '}') state.depth = Math.max(0, state.depth - 1);
  }
}

function parseTopKeyName(line) {
  const clean = stripLineComment(line).trim();
  const eq = clean.indexOf('=');
  if (eq <= 0) return null;
  return splitDottedParts(clean.slice(0, eq).trim());
}

function trimBlankEdges(lines) {
  let start = 0, end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  return lines.slice(start, end);
}

function filterTomlLines(lines, shouldDrop, onLine = null) {
  const kept = [];
  const state = { mlQuote: '', depth: 0 };
  let skipping = false;
  for (const line of lines) {
    const atTop = !state.mlQuote && state.depth === 0;
    if (skipping) {
      advanceTomlDepth(line, state);
      if (!state.mlQuote && state.depth === 0) skipping = false;
      continue;
    }
    const keyParts = atTop ? parseTopKeyName(line) : null;
    if (onLine && atTop) onLine(line, keyParts);
    const drop = Boolean(keyParts && shouldDrop(keyParts, line));
    advanceTomlDepth(line, state);
    if (drop) {
      if (state.mlQuote || state.depth > 0) skipping = true;
      continue;
    }
    kept.push(line);
  }
  return kept;
}

export function rewriteCodexConfigToml(rawToml, { authMode, model, reasoningEffort, providerId, baseUrl }) {
  const lines = String(rawToml || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines.length === 1 && !lines[0]) lines.length = 0;

  const preamble = [];
  const sections = [];
  let curSec = null;
  const tomlState = { mlQuote: '', depth: 0 };

  for (const line of lines) {
    const canInspect = !tomlState.mlQuote && tomlState.depth === 0;
    const clean = canInspect ? stripLineComment(line).trim() : '';
    const isTable = canInspect && clean.startsWith('[') && clean.endsWith(']') && !clean.startsWith('[[');
    if (isTable) {
      curSec = { headerLine: line, headerParts: splitDottedParts(clean.slice(1, -1).trim()), bodyLines: [] };
      sections.push(curSec);
    } else if (curSec) {
      curSec.bodyLines.push(line);
    } else {
      preamble.push(line);
    }
    advanceTomlDepth(line, tomlState);
  }

  const manageRelayProvider = authMode === 'api_key' && Boolean(baseUrl) && Boolean(providerId);
  const topDropKeys = new Set(['model', 'model_reasoning_effort', 'model_provider']);
  const filteredPreamble = filterTomlLines(
    preamble,
    (keyParts) =>
      (keyParts.length === 1 && topDropKeys.has(keyParts[0])) ||
      (manageRelayProvider && keyParts[0] === 'model_providers' && keyParts[1] === providerId)
  );

  let leadIdx = 0;
  while (leadIdx < filteredPreamble.length && (/^\s*#/.test(filteredPreamble[leadIdx]) || !filteredPreamble[leadIdx].trim())) {
    leadIdx += 1;
  }
  const leadingComments = trimBlankEdges(filteredPreamble.slice(0, leadIdx));
  const restPreamble = trimBlankEdges(filteredPreamble.slice(leadIdx));
  const managedTop = [
    `model = ${JSON.stringify(model)}`,
    `model_reasoning_effort = ${JSON.stringify(reasoningEffort)}`,
    ...(manageRelayProvider ? [`model_provider = ${JSON.stringify(providerId)}`] : []),
  ];
  const nextPreamble = [...leadingComments, ...managedTop, ...restPreamble];

  if (manageRelayProvider) {
    const targetSec = sections.find(
      (s) => s.headerParts.length === 2 && s.headerParts[0] === 'model_providers' && s.headerParts[1] === providerId
    );
    let preservedName = providerId;
    const dropSecKeys = new Set(['name', 'base_url', 'wire_api', 'requires_openai_auth']);
    const keptBody = targetSec
      ? filterTomlLines(
          targetSec.bodyLines,
          (keyParts) => keyParts.length === 1 && dropSecKeys.has(keyParts[0]),
          (line, keyParts) => {
            if (keyParts?.length === 1 && keyParts[0] === 'name') {
              const m = stripLineComment(line).match(/=\s*"([^"]*)"/);
              if (m?.[1]?.trim()) preservedName = m[1].trim();
            }
          }
        )
      : [];
    const managedSecLines = [
      `name = ${JSON.stringify(preservedName)}`,
      `base_url = ${JSON.stringify(baseUrl)}`,
      'wire_api = "responses"',
      'requires_openai_auth = true',
      ...trimBlankEdges(keptBody),
    ];
    if (targetSec) {
      targetSec.bodyLines = managedSecLines;
    } else {
      sections.push({ headerLine: `[model_providers.${providerId}]`, headerParts: ['model_providers', providerId], bodyLines: managedSecLines });
    }
  }

  const blocks = [];
  if (nextPreamble.length) blocks.push(nextPreamble.join('\n'));
  for (const sec of sections) {
    blocks.push([sec.headerLine.trim(), ...trimBlankEdges(sec.bodyLines)].join('\n'));
  }
  return `${blocks.join('\n\n')}\n`;
}

export function buildCodexChannelSummary({ codexHome, config, transport, fsMod = fs } = {}) {
  const authKind = classifyAuthFile(path.join(codexHome, AUTH_FILE), fsMod);
  const hasOauthSlot = authKind === 'oauth' || fsMod.existsSync(path.join(codexHome, OAUTH_SLOT_FILE));
  const hasApiKeySlot = authKind === 'api_key' || fsMod.existsSync(path.join(codexHome, APIKEY_SLOT_FILE));
  const providers = config?.model_providers && typeof config.model_providers === 'object' ? config.model_providers : {};
  const activeProvider = String(config?.model_provider || '').trim();
  const customKeys = Object.keys(providers).filter((k) => k && k.toLowerCase() !== 'openai');
  const savedRelayProviderId =
    activeProvider && activeProvider.toLowerCase() !== 'openai' ? activeProvider : customKeys[0] || '';
  const savedRelayBaseUrl = savedRelayProviderId
    ? String(
        providers[savedRelayProviderId]?.base_url ||
          (savedRelayProviderId === activeProvider ? transport?.baseUrl : '') ||
          ''
      ).trim()
    : '';
  const authMode = transport?.isThirdPartyRelay || authKind === 'api_key' ? 'api_key' : 'oauth';
  return {
    authMode,
    activeAuthKind: authKind,
    model: config?.model || DEFAULT_CODEX_MODEL,
    reasoningEffort: config?.model_reasoning_effort || DEFAULT_CODEX_EFFORT,
    providerId: transport?.providerId || 'openai',
    baseUrl: transport?.baseUrl || '',
    savedRelayProviderId,
    savedRelayBaseUrl,
    hasOauthCredential: hasOauthSlot,
    hasApiKeyCredential: hasApiKeySlot,
  };
}

export async function saveCodexConfig(payload = {}, opts = {}) {
  const fsMod = opts.fsMod || opts.fsImpl || fs;
  const platform = opts.platform || process.platform;
  const codexHome = resolveCodexHome(opts);
  const authMode = payload?.authMode;
  if (authMode !== 'oauth' && authMode !== 'api_key') return { ok: false, error: 'invalid_auth_mode' };

  const rawModel = payload?.model === undefined || payload?.model === null ? '' : String(payload.model).trim();
  const model = rawModel || DEFAULT_CODEX_MODEL;
  if (!MODEL_RE.test(model)) return { ok: false, error: 'invalid_model' };

  const rawEffort = payload?.reasoningEffort === undefined || payload?.reasoningEffort === null ? '' : String(payload.reasoningEffort).trim().toLowerCase();
  const reasoningEffort = rawEffort || DEFAULT_CODEX_EFFORT;
  if (!VALID_EFFORTS.has(reasoningEffort)) return { ok: false, error: 'invalid_reasoning_effort' };

  if (payload?.apiKey !== undefined && payload?.apiKey !== null && typeof payload.apiKey !== 'string') {
    return { ok: false, error: 'invalid_api_key' };
  }
  const rawApiKey = typeof payload?.apiKey === 'string' ? payload.apiKey : '';
  if (/[\u0000-\u001f\u007f]/.test(rawApiKey)) return { ok: false, error: 'invalid_api_key' };
  const apiKey = rawApiKey.trim();
  if (apiKey && /\s/.test(apiKey)) return { ok: false, error: 'invalid_api_key' };

  let baseUrl = '';
  let providerId = '';
  const { config } = readCodexConfig({ fsMod, codexHome, env: opts.env });
  const existingChannel = buildCodexChannelSummary({
    codexHome,
    config,
    transport: classifyCodexTransport(config, { env: opts.env }),
    fsMod,
  });

  if (authMode === 'api_key') {
    const urlCheck = validateCodexBaseUrl(payload?.baseUrl);
    if (!urlCheck.ok) return urlCheck;
    baseUrl = urlCheck.baseUrl;
    const rawPid = payload?.providerId === undefined || payload?.providerId === null ? '' : String(payload.providerId).trim();
    if (rawPid) {
      if (!PROVIDER_ID_RE.test(rawPid) || rawPid.toLowerCase() === 'openai') return { ok: false, error: 'invalid_provider_id' };
      providerId = rawPid;
    } else {
      const saved = existingChannel.savedRelayProviderId;
      providerId = saved && PROVIDER_ID_RE.test(saved) && saved.toLowerCase() !== 'openai' ? saved : 'custom_relay';
    }
  }

  const authPath = path.join(codexHome, AUTH_FILE);
  const oauthSlotPath = path.join(codexHome, OAUTH_SLOT_FILE);
  const apiKeySlotPath = path.join(codexHome, APIKEY_SLOT_FILE);
  const curAuthKind = classifyAuthFile(authPath, fsMod);
  const hasApiKeySlot = curAuthKind === 'api_key' || classifyAuthFile(apiKeySlotPath, fsMod) === 'api_key';
  if (authMode === 'api_key' && !apiKey && !hasApiKeySlot) {
    return { ok: false, error: 'api_key_required' };
  }

  backupActiveAuthToSlot(codexHome, fsMod, platform);
  if (authMode === 'oauth') {
    if (curAuthKind !== 'oauth') {
      if (classifyAuthFile(oauthSlotPath, fsMod) === 'oauth') {
        writeFileAtomic0600(authPath, fsMod.readFileSync(oauthSlotPath, 'utf8'), fsMod, platform);
      } else if (curAuthKind === 'api_key') {
        try { fsMod.rmSync?.(authPath, { force: true }); } catch {}
      }
    }
  } else if (apiKey) {
    const jsonText = `${JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: apiKey }, null, 2)}\n`;
    writeFileAtomic0600(apiKeySlotPath, jsonText, fsMod, platform);
    writeFileAtomic0600(authPath, jsonText, fsMod, platform);
  } else if (curAuthKind !== 'api_key') {
    writeFileAtomic0600(authPath, fsMod.readFileSync(apiKeySlotPath, 'utf8'), fsMod, platform);
  }

  const configPath = path.join(codexHome, 'config.toml');
  const prevToml = fsMod.existsSync(configPath) ? fsMod.readFileSync(configPath, 'utf8') : '';
  const nextToml = rewriteCodexConfigToml(prevToml, { authMode, model, reasoningEffort, providerId, baseUrl });
  writeFileAtomic0600(configPath, nextToml, fsMod, platform);

  invalidateQuotaCacheForHome(codexHome);
  const status = await probeLocalCodexStatus({ ...opts, codexHome, includeQuota: false });
  return {
    ok: true,
    status,
    needsOauthLogin: authMode === 'oauth' && classifyAuthFile(authPath, fsMod) !== 'oauth',
  };
}

export async function startCodexOAuthLogin(_payload = {}, opts = {}) {
  const fsMod = opts.fsMod || opts.fsImpl || fs;
  const platform = opts.platform || process.platform;
  const env = opts.env ? { ...opts.env } : { ...process.env };
  const codexHome = resolveCodexHome(opts);
  const homeKey = String(codexHome);

  backupActiveAuthToSlot(codexHome, fsMod, platform);
  const existing = activeOAuthLogins.get(homeKey);
  if (existing) {
    const authUrl = existing.authUrl || (await existing.urlReadyPromise);
    return { ok: true, alreadyRunning: true, launched: false, authUrl: authUrl || null };
  }

  const spawnFn = opts.spawnFn || spawn;
  const spawnSpec = resolveCodexSpawnSpec(opts.codexBin || 'codex', ['login'], { env, platform, fsMod });
  let child;
  try {
    child = spawnFn(spawnSpec.command, spawnSpec.args, {
      env: { ...env, CODEX_HOME: codexHome },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: platform !== 'win32',
      windowsHide: true,
      ...spawnSpec.spawnOptsPatch,
    });
  } catch (err) {
    return { ok: false, error: err?.code === 'ENOENT' ? 'binary_missing' : 'login_spawn_failed' };
  }
  try { child?.unref?.(); } catch {}

  let resolveInitial, resolveUrlReady;
  const initialPromise = new Promise((r) => { resolveInitial = r; });
  const urlReadyPromise = new Promise((r) => { resolveUrlReady = r; });
  const entry = { child, authUrl: null, urlReadyPromise };
  activeOAuthLogins.set(homeKey, entry);

  let settled = false, outBuf = '';
  const waitMs = Number.isFinite(opts.urlWaitMs) ? Math.max(20, opts.urlWaitMs) : 2500;
  const loginTimeoutMs = Number.isFinite(opts.loginTimeoutMs) ? Math.max(100, opts.loginTimeoutMs) : OAUTH_LOGIN_TIMEOUT_MS;
  let waitTimer = null, loginTimer = null;

  const finishInitial = (res) => {
    if (settled) return;
    settled = true;
    if (waitTimer) clearTimeout(waitTimer);
    resolveUrlReady(entry.authUrl || null);
    resolveInitial(res);
  };
  const cleanupEntry = () => {
    if (loginTimer) clearTimeout(loginTimer);
    if (activeOAuthLogins.get(homeKey) === entry) activeOAuthLogins.delete(homeKey);
  };
  const inspectChunk = (chunk) => {
    if (entry.authUrl || outBuf.length > 65536) return;
    outBuf += typeof chunk === 'string' ? chunk : chunk?.toString?.('utf8') || '';
    const match = outBuf.match(OAUTH_URL_RE);
    if (match?.[0]) {
      entry.authUrl = match[0];
      finishInitial({ ok: true, launched: true, authUrl: entry.authUrl });
    }
  };

  child?.stdout?.on?.('data', inspectChunk);
  child?.stderr?.on?.('data', inspectChunk);
  child?.once?.('error', (err) => {
    cleanupEntry();
    finishInitial({ ok: false, error: err?.code === 'ENOENT' ? 'binary_missing' : 'login_spawn_failed', authUrl: null });
  });
  child?.once?.('close', (code) => {
    cleanupEntry();
    if (code === 0) {
      try { backupActiveAuthToSlot(codexHome, fsMod, platform); } catch {}
      invalidateQuotaCacheForHome(codexHome);
      finishInitial({ ok: true, launched: true, completed: true, authUrl: entry.authUrl || null });
    } else {
      finishInitial({ ok: false, error: 'login_failed', exitCode: code ?? null, authUrl: entry.authUrl || null });
    }
  });

  waitTimer = setTimeout(() => finishInitial({ ok: true, launched: true, authUrl: entry.authUrl || null }), waitMs);
  waitTimer.unref?.();
  loginTimer = setTimeout(() => {
    cleanupEntry();
    if (Number.isInteger(child?.pid) && child.pid > 0) void killProcessTree(child.pid, { platform, spawnFn, child });
  }, loginTimeoutMs);
  loginTimer.unref?.();

  return initialPromise;
}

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
  const transport = opts.transport ?? null;
  if (transport?.isThirdPartyRelay === true) {
    return { available: false, reason: 'third_party_relay', accountType: 'apiKey', planType: null, primary: null, secondary: null, credits: null };
  }
  const fsMod = opts.fsImpl || opts.fsMod || fs;
  const codexHome = resolveCodexHome(opts);
  const homeKey = String(codexHome);
  const tKey = `${homeKey}|${transport?.providerId || ''}|${transport?.baseUrl || ''}|${transport?.wireApi || ''}|${Boolean(transport?.isThirdPartyRelay)}`;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const forceRefresh = Boolean(opts.forceRefresh);
  const tag = opts.probeQuotaFn || opts.spawnFn || null;

  const prevHome = quotaHomeGen.get(homeKey);
  if (prevHome && prevHome.tKey !== tKey) {
    nextQuotaGen += 1;
    quotaHomeGen.set(homeKey, { gen: nextQuotaGen, tKey });
  }
  const hit = quotaCache.get(tKey);
  if (!forceRefresh && hit && hit.tag === tag) {
    if (hit.value && nowMs - hit.ts < QUOTA_CACHE_TTL_MS) return hit.value;
    if (hit.inFlight) return hit.inFlight;
  }

  const gen = ++nextQuotaGen;
  quotaHomeGen.set(homeKey, { gen, tKey });
  const probeFn = opts.probeQuotaFn || probeOfficialCodexQuota;
  const env = opts.env ? { ...opts.env } : { ...process.env };
  if (codexHome && !env.CODEX_HOME) env.CODEX_HOME = codexHome;

  const probePromise = (async () => {
    try {
      const res = await probeFn({
        timeoutMs: opts.timeoutMs ?? 10000,
        transport,
        spawnFn: opts.spawnFn,
        env,
        codexBin: opts.codexBin,
        platform: opts.platform,
        fsImpl: fsMod,
      });
      if (res && typeof res === 'object') {
        if (quotaHomeGen.get(homeKey)?.gen === gen && quotaCache.get(tKey)?.gen === gen) {
          quotaCache.set(tKey, { gen, ts: nowMs, value: res, inFlight: null, tag });
        }
        return res;
      }
    } catch {}
    const cur = quotaCache.get(tKey);
    if (cur && cur.gen === gen) quotaCache.set(tKey, { ...cur, inFlight: null });
    return { available: false, reason: 'probe_failed', accountType: null, planType: null, primary: null, secondary: null, credits: null };
  })();

  quotaCache.set(tKey, { gen, ts: !forceRefresh && hit?.tag === tag ? hit.ts : 0, value: !forceRefresh && hit?.tag === tag ? hit.value : null, inFlight: probePromise, tag });
  return probePromise;
}

export function probeLocalCodexStatus(opts = {}) {
  const fsMod = opts.fsMod || opts.fsImpl || fs;
  const execFn = opts.execFileSyncFn || execFileSync;
  const codexHome = resolveCodexHome(opts);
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
  const channel = buildCodexChannelSummary({ codexHome, config, transport, fsMod });

  let telemetry = {
    ok: true, totalRuns: 0, last7dRuns: 0, reviewRuns: 0, execRuns: 0, resumeRuns: 0,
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
    channel,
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
    case 'codex.plugin.sync':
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
    case 'codex.config.save':
    case 'saveCodexConfig':
      return saveCodexConfig(payload, opts);
    case 'codex.login.start':
    case 'startCodexOAuthLogin':
      return startCodexOAuthLogin(payload, opts);
    default:
      return { ok: false, error: `unsupported_codex_action:${action}` };
  }
}
