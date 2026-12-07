/**
 * AGY Studio Codex Review — Transport Classification & Relay Repository Allowlist Policy.
 * Pure Node built-ins only (I5 standalone plugin invariant).
 * NEVER reads or exposes ~/.codex/auth.json raw secrets.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OFFICIAL_OPENAI_HOSTS = new Set(['api.openai.com', 'chatgpt.com']);
const ALLOWED_PROVIDER_FIELDS = new Set(['base_url', 'wire_api', 'name']);
const ALLOWED_TOP_FIELDS = new Set(['model', 'model_provider', 'model_reasoning_effort', 'profile', 'openai_base_url', 'base_url']);
const ALLOWED_PROFILE_FIELDS = new Set(['model', 'model_provider', 'model_reasoning_effort']);

function stripTomlComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function splitTomlDottedPath(raw) {
  const parts = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        cur += raw[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '.') {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseTomlStringValue(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('"""') || s.startsWith("'''")) return null;
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    return end === -1 ? null : s.slice(1, end);
  }
  if (s.startsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        const next = s[i + 1];
        out += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next;
        i += 1;
        continue;
      }
      if (ch === '"') return out;
      out += ch;
    }
  }
  return null;
}

function splitTopLevelCommas(inner) {
  const items = [];
  let cur = '';
  let quote = '';
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote === '"') {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      if (cur.trim()) items.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

function parseTomlInlineTable(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  const out = {};
  for (const entry of splitTopLevelCommas(s.slice(1, -1))) {
    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const keyParts = splitTomlDottedPath(entry.slice(0, eqIdx).trim());
    const strVal = parseTomlStringValue(entry.slice(eqIdx + 1).trim());
    if (keyParts.length === 1 && strVal !== null) out[keyParts[0]] = strVal;
  }
  return out;
}

function parseTomlSectionHeader(trimmed) {
  if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) return { kind: 'array', parts: [] };
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  return { kind: 'table', parts: splitTomlDottedPath(trimmed.slice(1, -1).trim()) };
}

function countBracketDelta(str) {
  let quote = '';
  let escaped = false;
  let delta = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[' || ch === '{') delta += 1;
    else if (ch === ']' || ch === '}') delta -= 1;
  }
  return delta;
}

function assignParsedEntry(result, pathParts, rawVal) {
  if (pathParts.length === 0) return;
  const inlineObj = rawVal.startsWith('{') && rawVal.endsWith('}') ? parseTomlInlineTable(rawVal) : null;
  const strVal = inlineObj ? null : parseTomlStringValue(rawVal);

  if (pathParts.length === 1 && strVal !== null && ALLOWED_TOP_FIELDS.has(pathParts[0])) {
    result[pathParts[0]] = strVal;
    return;
  }
  if (pathParts[0] === 'model_providers' && pathParts[1]) {
    const pid = pathParts[1];
    if (!result.model_providers[pid]) result.model_providers[pid] = {};
    if (pathParts.length === 2 && inlineObj) {
      for (const [k, v] of Object.entries(inlineObj)) {
        if (ALLOWED_PROVIDER_FIELDS.has(k)) result.model_providers[pid][k] = v;
      }
    } else if (pathParts.length === 3 && strVal !== null && ALLOWED_PROVIDER_FIELDS.has(pathParts[2])) {
      result.model_providers[pid][pathParts[2]] = strVal;
    }
    return;
  }
  if (pathParts[0] === 'profiles' && pathParts[1]) {
    const profId = pathParts[1];
    if (!result.profiles[profId]) result.profiles[profId] = {};
    if (pathParts.length === 2 && inlineObj) {
      for (const [k, v] of Object.entries(inlineObj)) {
        if (ALLOWED_PROFILE_FIELDS.has(k)) result.profiles[profId][k] = v;
      }
    } else if (pathParts.length === 3 && strVal !== null && ALLOWED_PROFILE_FIELDS.has(pathParts[2])) {
      result.profiles[profId][pathParts[2]] = strVal;
    }
  }
}

/**
 * Parse the non-secret transport/model subset of ~/.codex/config.toml.
 * Supports section headers, dotted keys, and single/multi-line inline tables.
 */
export function parseCodexConfigToml(tomlText) {
  const result = {
    model: null,
    model_provider: null,
    model_reasoning_effort: null,
    profile: null,
    openai_base_url: null,
    base_url: null,
    model_providers: {},
    profiles: {},
  };
  if (typeof tomlText !== 'string' || !tomlText.trim()) return result;

  const lines = tomlText.replace(/^\uFEFF/, '').split(/\r?\n/);
  let sectionPrefix = [];
  let inOtherSection = false;
  let multilineDepth = 0;
  let pendingTableParts = null;
  let pendingTableBuf = '';

  for (const rawLine of lines) {
    const clean = stripTomlComment(rawLine).trim();
    if (!clean) continue;

    if (pendingTableParts) {
      pendingTableBuf += ` ${clean}`;
      multilineDepth = Math.max(0, multilineDepth + countBracketDelta(clean));
      if (multilineDepth === 0) {
        assignParsedEntry(result, pendingTableParts, pendingTableBuf.trim());
        pendingTableParts = null;
        pendingTableBuf = '';
      }
      continue;
    }
    if (multilineDepth > 0) {
      multilineDepth = Math.max(0, multilineDepth + countBracketDelta(clean));
      continue;
    }

    const header = parseTomlSectionHeader(clean);
    if (header) {
      inOtherSection = false;
      if (header.kind === 'table' && (header.parts[0] === 'model_providers' || header.parts[0] === 'profiles')) {
        sectionPrefix = header.parts.slice(0, 2);
        if (header.parts.length === 2) {
          const bucket = header.parts[0] === 'model_providers' ? result.model_providers : result.profiles;
          if (!bucket[header.parts[1]]) bucket[header.parts[1]] = {};
        } else if (header.parts.length > 2) {
          inOtherSection = true;
        }
      } else {
        sectionPrefix = [];
        inOtherSection = true;
      }
      continue;
    }
    if (inOtherSection) continue;

    const eqIdx = clean.indexOf('=');
    if (eqIdx <= 0) continue;
    const keyParts = splitTomlDottedPath(clean.slice(0, eqIdx).trim());
    const fullParts = sectionPrefix.length > 0 ? [...sectionPrefix, ...keyParts] : keyParts;
    const rawVal = clean.slice(eqIdx + 1).trim();

    if ((rawVal.startsWith('[') || rawVal.startsWith('{')) && countBracketDelta(rawVal) > 0) {
      multilineDepth = countBracketDelta(rawVal);
      if (rawVal.startsWith('{')) {
        pendingTableParts = fullParts;
        pendingTableBuf = rawVal;
      }
      continue;
    }
    assignParsedEntry(result, fullParts, rawVal);
  }

  if (result.profile && result.profiles[result.profile]) {
    const prof = result.profiles[result.profile];
    if (prof.model) result.model = prof.model;
    if (prof.model_provider) result.model_provider = prof.model_provider;
    if (prof.model_reasoning_effort) result.model_reasoning_effort = prof.model_reasoning_effort;
  }
  return result;
}

export function resolvePolicyPaths(opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const homeDir = opts.homeDir || env.HOME || env.USERPROFILE || os.homedir();
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const codexHome = pathMod.resolve(opts.codexHome || env.CODEX_HOME || pathMod.join(homeDir, '.codex'));
  const stateDir = pathMod.resolve(
    opts.stateDir || env.ANTI_CLAUDE_STATE_DIR || pathMod.join(homeDir, '.gemini', 'antigravity', 'anti-claude')
  );
  return { homeDir, codexHome, stateDir, platform, pathMod };
}

export function readCodexConfig(opts = {}) {
  const fsMod = opts.fsMod || fs;
  const { codexHome, pathMod } = resolvePolicyPaths(opts);
  const configPath = pathMod.join(codexHome, 'config.toml');
  try {
    if (!fsMod.existsSync(configPath)) return { exists: false, configPath, config: parseCodexConfigToml('') };
    return { exists: true, configPath, config: parseCodexConfigToml(fsMod.readFileSync(configPath, 'utf8')) };
  } catch (err) {
    return { exists: false, configPath, config: parseCodexConfigToml(''), readError: String(err?.message || err) };
  }
}

export function isOfficialOpenAiHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  return Boolean(host) && (OFFICIAL_OPENAI_HOSTS.has(host) || host.endsWith('.openai.com'));
}

function inspectUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname ? parsed.hostname.toLowerCase() : null;
    return { valid: true, host, isOfficial: parsed.protocol === 'https:' && isOfficialOpenAiHost(host) };
  } catch {
    return { valid: false, host: null, isOfficial: false };
  }
}

/**
 * Fail-closed transport classifier:
 * - Any non-'openai' providerId is ALWAYS treated as third-party relay (even if base_url is unset/unparsed).
 * - Any non-official env.OPENAI_BASE_URL or configured base_url forces isThirdPartyRelay = true.
 */
export function classifyCodexTransport(config, opts = {}) {
  const env = opts.env || process.env;
  const rawProvider = String(config?.model_provider || '').trim();
  const providerId = rawProvider || 'openai';
  const isDefaultOpenAiProvider = providerId.toLowerCase() === 'openai';
  const providerDef = config?.model_providers?.[providerId] || {};
  const envBase = String(env.OPENAI_BASE_URL || '').trim();
  const configBase = String(providerDef.base_url || config?.openai_base_url || config?.base_url || '').trim();
  const effectiveBase = envBase || configBase || null;

  const envCheck = envBase ? inspectUrl(envBase) : null;
  const baseCheck = effectiveBase ? inspectUrl(effectiveBase) : null;
  const isThirdPartyRelay =
    !isDefaultOpenAiProvider ||
    Boolean(envCheck && !envCheck.isOfficial) ||
    Boolean(baseCheck && !baseCheck.isOfficial);

  return {
    providerId,
    providerName: providerDef.name || (isDefaultOpenAiProvider ? 'OpenAI' : providerId),
    baseUrl: effectiveBase,
    wireApi: providerDef.wire_api || null,
    host: baseCheck?.host || null,
    isThirdPartyRelay,
  };
}

function expandHomePrefix(rawPath, homeDir, pathMod) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  if (s === '~') return homeDir;
  if (s.startsWith('~/') || s.startsWith('~\\')) return pathMod.join(homeDir, s.slice(2));
  return s;
}

function canonicalizePath(rawPath, opts = {}) {
  const fsMod = opts.fsMod || fs;
  const { homeDir, pathMod } = resolvePolicyPaths(opts);
  const expanded = expandHomePrefix(rawPath, homeDir, pathMod);
  if (!expanded) return '';
  const resolved = pathMod.resolve(expanded);
  try {
    if (typeof fsMod.realpathSync?.native === 'function') return fsMod.realpathSync.native(resolved);
    if (typeof fsMod.realpathSync === 'function') return fsMod.realpathSync(resolved);
  } catch {}
  return resolved;
}

function isDriveOrFsRoot(canonicalPath, platform) {
  if (!canonicalPath) return true;
  if (platform === 'win32') return /^[a-zA-Z]:[\\/]?$/.test(canonicalPath) || canonicalPath === '\\';
  return canonicalPath === '/';
}

export function isPathWithin(targetPath, baseDir, platform = process.platform) {
  if (!targetPath || !baseDir) return false;
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const norm = (p) => (platform === 'win32' ? String(p).replace(/\//g, '\\').toLowerCase() : String(p));
  const rel = pathMod.relative(norm(baseDir), norm(targetPath));
  return rel === '' || (!rel.startsWith('..') && !pathMod.isAbsolute(rel));
}

export function loadAllowedRepos(opts = {}) {
  const fsMod = opts.fsMod || fs;
  const env = opts.env || process.env;
  const { stateDir, platform, pathMod } = resolvePolicyPaths(opts);
  const rawEntries = [];

  try {
    const prefsPath = pathMod.join(stateDir, 'studio-prefs.json');
    if (fsMod.existsSync(prefsPath)) {
      const parsed = JSON.parse(fsMod.readFileSync(prefsPath, 'utf8'));
      if (Array.isArray(parsed?.codexRelayAllowedRepos)) {
        for (const entry of parsed.codexRelayAllowedRepos) {
          if (typeof entry === 'string' && entry.trim()) rawEntries.push(entry.trim());
        }
      }
    }
  } catch {}

  const envRaw = typeof env.AGY_CODEX_ALLOWED_REPOS === 'string' ? env.AGY_CODEX_ALLOWED_REPOS.trim() : '';
  if (envRaw) {
    const splitter = platform === 'win32' ? /[;,]/ : /[:,]/;
    for (const part of envRaw.split(splitter)) {
      if (part.trim()) rawEntries.push(part.trim());
    }
  }

  const seen = new Set();
  const canonical = [];
  for (const raw of rawEntries) {
    const abs = canonicalizePath(raw, opts);
    if (!abs || isDriveOrFsRoot(abs, platform)) continue;
    const dedupKey = platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    canonical.push(abs);
  }
  return canonical;
}

function detectGitRoot(cwd, opts = {}) {
  const execFn = opts.execFileSyncFn || execFileSync;
  try {
    const out = execFn('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const root = String(out || '').trim();
    return root ? canonicalizePath(root, opts) : null;
  } catch {
    return null;
  }
}

export function evaluateRepoAccess(targetCwd, opts = {}) {
  const fsMod = opts.fsMod || fs;
  const { platform } = resolvePolicyPaths(opts);
  const { config } = readCodexConfig(opts);
  const transport = classifyCodexTransport(config, opts);

  if (typeof targetCwd !== 'string' || !targetCwd.trim()) {
    return {
      allowed: false,
      code: 'invalid_cwd',
      reason: 'Target working directory (cwd) is required.',
      cwd: '',
      gitRoot: null,
      transport,
      matchedAllowlistEntry: null,
    };
  }

  const canonicalCwd = canonicalizePath(targetCwd, opts);
  let isDir = false;
  try {
    isDir = Boolean(canonicalCwd && fsMod.statSync(canonicalCwd).isDirectory());
  } catch {}
  if (!isDir) {
    return {
      allowed: false,
      code: 'invalid_cwd',
      reason: `Target directory does not exist or is not a directory: ${targetCwd}`,
      cwd: canonicalCwd || targetCwd,
      gitRoot: null,
      transport,
      matchedAllowlistEntry: null,
    };
  }

  const gitRoot = detectGitRoot(canonicalCwd, opts);
  if (!transport.isThirdPartyRelay) {
    return {
      allowed: true,
      code: 'allowed_official_openai',
      reason: 'Official OpenAI direct transport; repository allowlist not required.',
      cwd: canonicalCwd,
      gitRoot,
      transport,
      matchedAllowlistEntry: null,
    };
  }

  const allowlist = loadAllowedRepos(opts);
  const cwdMatch = allowlist.find((entry) => isPathWithin(canonicalCwd, entry, platform)) || null;
  const gitRootAllowed = !gitRoot || allowlist.some((entry) => isPathWithin(gitRoot, entry, platform));

  if (cwdMatch && gitRootAllowed) {
    return {
      allowed: true,
      code: 'allowed_relay_allowlisted',
      reason: `Repository allowlisted for third-party relay (${transport.providerId}: ${transport.baseUrl || 'custom provider'}).`,
      cwd: canonicalCwd,
      gitRoot,
      transport,
      matchedAllowlistEntry: cwdMatch,
    };
  }

  const repoDisplay = gitRoot || canonicalCwd;
  return {
    allowed: false,
    code: 'relay_repo_not_allowlisted',
    reason:
      `Blocked by third-party relay guard: provider '${transport.providerId}' (${transport.baseUrl || 'custom/unset base_url'}) ` +
      `is treated as a non-OpenAI relay, and '${repoDisplay}' is not explicitly allowlisted (unlisted repos and ~/Research/** are never auto-allowed). ` +
      `To permit this repository, add '${repoDisplay}' to codexRelayAllowedRepos in AGY Studio Settings (studio-prefs.json) ` +
      `or set AGY_CODEX_ALLOWED_REPOS, or switch ~/.codex/config.toml to the official OpenAI direct endpoint.`,
    cwd: canonicalCwd,
    gitRoot,
    transport,
    matchedAllowlistEntry: null,
  };
}

export function redactMaskedOutput(text) {
  return String(text || '')
    .replace(/sk-[A-Za-z0-9*._-]{6,}/g, 'sk-***')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .trim();
}

/** Probe Codex authentication status WITHOUT reading ~/.codex/auth.json secrets. */
export function probeCodexAuthStatus(opts = {}) {
  const fsMod = opts.fsMod || fs;
  const env = opts.env || process.env;
  const codexBin = opts.codexBin || 'codex';
  const { codexHome, pathMod } = resolvePolicyPaths(opts);

  const fallbackFromLocal = () => {
    const authExists = fsMod.existsSync(pathMod.join(codexHome, 'auth.json'));
    const hasEnvKey = Boolean(String(env.OPENAI_API_KEY || '').trim());
    const configured = authExists || hasEnvKey;
    return {
      configured,
      method: authExists ? 'auth_file_present' : hasEnvKey ? 'env_var' : 'none',
      summary: authExists
        ? 'Auth file present (CLI status unavailable)'
        : hasEnvKey
          ? 'OPENAI_API_KEY environment variable set'
          : 'Not configured',
    };
  };

  try {
    let rawOut = '';
    if (typeof opts.execFileSyncFn === 'function') {
      rawOut = String(
        opts.execFileSyncFn(codexBin, ['login', 'status'], {
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
          env: { ...env, CODEX_HOME: codexHome },
          stdio: ['ignore', 'pipe', 'pipe'],
        }) || ''
      );
    } else {
      const spawnFn = opts.spawnSyncFn || spawnSync;
      const res = spawnFn(codexBin, ['login', 'status'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        env: { ...env, CODEX_HOME: codexHome },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (res?.error) throw res.error;
      // codex-cli >= 0.174 writes `codex login status` output to stderr with empty stdout.
      rawOut = [res?.stdout || '', res?.stderr || ''].filter(Boolean).join('\n');
      if (res?.status !== 0 && !rawOut.trim()) return fallbackFromLocal();
    }
    const text = redactMaskedOutput(rawOut);
    const configured = /logged\s+in|api\s+key\s+configured|authenticated/i.test(text);
    if (!configured && !text) return fallbackFromLocal();
    return {
      configured,
      method: configured ? 'codex_cli' : 'none',
      summary: text ? text.split(/\r?\n/)[0].slice(0, 160) : configured ? 'Configured' : 'Not configured',
    };
  } catch (err) {
    const errOut = [err?.stdout || '', err?.stderr || ''].filter(Boolean).join('\n');
    const errText = redactMaskedOutput(errOut);
    if (/logged\s+in|api\s+key\s+configured|authenticated/i.test(errText)) {
      return { configured: true, method: 'codex_cli', summary: errText.split(/\r?\n/)[0].slice(0, 160) };
    }
    return fallbackFromLocal();
  }
}
