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
const ALLOWED_TOP_FIELDS = new Set(['model', 'model_provider', 'model_reasoning_effort', 'profile']);
const ALLOWED_PROFILE_FIELDS = new Set(['model', 'model_provider', 'model_reasoning_effort']);

function stripTomlComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') quote = '';
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function unquoteTomlKey(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseTomlStringValue(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.startsWith('"""') || s.startsWith("'''")) return null;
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
        if (next === 'n') out += '\n';
        else if (next === 't') out += '\t';
        else if (next === 'r') out += '\r';
        else out += next;
        i += 1;
        continue;
      }
      if (ch === '"') return out;
      out += ch;
    }
    return null;
  }
  return null;
}

function parseTomlSectionHeader(trimmed) {
  if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) {
    return { kind: 'array', parts: [] };
  }
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  const parts = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        cur += inner[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '.') {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return { kind: 'table', parts };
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
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') delta += 1;
    else if (ch === ']' || ch === '}') delta -= 1;
  }
  return delta;
}

/**
 * Parse the non-secret transport/model subset of ~/.codex/config.toml.
 */
export function parseCodexConfigToml(tomlText) {
  const result = {
    model: null,
    model_provider: null,
    model_reasoning_effort: null,
    profile: null,
    model_providers: {},
    profiles: {},
  };
  if (typeof tomlText !== 'string' || !tomlText.trim()) return result;

  const lines = tomlText.replace(/^\uFEFF/, '').split(/\r?\n/);
  let sectionType = 'top';
  let sectionId = '';
  let multilineDepth = 0;

  for (const rawLine of lines) {
    const clean = stripTomlComment(rawLine).trim();
    if (!clean) continue;

    if (multilineDepth > 0) {
      multilineDepth = Math.max(0, multilineDepth + countBracketDelta(clean));
      continue;
    }

    const header = parseTomlSectionHeader(clean);
    if (header) {
      if (header.kind === 'table' && header.parts.length === 2 && header.parts[0] === 'model_providers') {
        sectionType = 'provider';
        sectionId = header.parts[1];
        if (!result.model_providers[sectionId]) result.model_providers[sectionId] = {};
      } else if (header.kind === 'table' && header.parts.length === 2 && header.parts[0] === 'profiles') {
        sectionType = 'profile';
        sectionId = header.parts[1];
        if (!result.profiles[sectionId]) result.profiles[sectionId] = {};
      } else {
        sectionType = 'other';
        sectionId = '';
      }
      continue;
    }

    const eqIdx = clean.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = unquoteTomlKey(clean.slice(0, eqIdx));
    const rawVal = clean.slice(eqIdx + 1).trim();

    if ((rawVal.startsWith('[') || rawVal.startsWith('{')) && countBracketDelta(rawVal) > 0) {
      multilineDepth = countBracketDelta(rawVal);
      continue;
    }

    const strVal = parseTomlStringValue(rawVal);
    if (strVal === null) continue;

    if (sectionType === 'top' && ALLOWED_TOP_FIELDS.has(key)) {
      result[key] = strVal;
    } else if (sectionType === 'provider' && sectionId && ALLOWED_PROVIDER_FIELDS.has(key)) {
      result.model_providers[sectionId][key] = strVal;
    } else if (sectionType === 'profile' && sectionId && ALLOWED_PROFILE_FIELDS.has(key)) {
      result.profiles[sectionId][key] = strVal;
    }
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
    if (!fsMod.existsSync(configPath)) {
      return { exists: false, configPath, config: parseCodexConfigToml('') };
    }
    const text = fsMod.readFileSync(configPath, 'utf8');
    return { exists: true, configPath, config: parseCodexConfigToml(text) };
  } catch (err) {
    return {
      exists: false,
      configPath,
      config: parseCodexConfigToml(''),
      readError: String(err?.message || err),
    };
  }
}

export function isOfficialOpenAiHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return OFFICIAL_OPENAI_HOSTS.has(host) || host.endsWith('.openai.com');
}

export function classifyCodexTransport(config, opts = {}) {
  const env = opts.env || process.env;
  const rawProvider = String(config?.model_provider || '').trim();
  const providerId = rawProvider || 'openai';
  const providerDef = config?.model_providers?.[providerId] || {};
  const envBase = providerId.toLowerCase() === 'openai' ? String(env.OPENAI_BASE_URL || '').trim() : '';
  const baseUrl = String(providerDef.base_url || envBase || '').trim() || null;

  if (!baseUrl) {
    return {
      providerId,
      providerName: providerDef.name || (providerId === 'openai' ? 'OpenAI' : providerId),
      baseUrl: null,
      wireApi: providerDef.wire_api || null,
      host: null,
      isThirdPartyRelay: false,
    };
  }

  let parsed = null;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return {
      providerId,
      providerName: providerDef.name || providerId,
      baseUrl,
      wireApi: providerDef.wire_api || null,
      host: null,
      isThirdPartyRelay: true,
    };
  }

  const host = parsed.hostname ? parsed.hostname.toLowerCase() : null;
  const isOfficial = parsed.protocol === 'https:' && isOfficialOpenAiHost(host);
  return {
    providerId,
    providerName: providerDef.name || providerId,
    baseUrl,
    wireApi: providerDef.wire_api || null,
    host,
    isThirdPartyRelay: !isOfficial,
  };
}

function expandHomePrefix(rawPath, homeDir, pathMod) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  if (s === '~') return homeDir;
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return pathMod.join(homeDir, s.slice(2));
  }
  return s;
}

function canonicalizePath(rawPath, opts = {}) {
  const fsMod = opts.fsMod || fs;
  const { homeDir, pathMod } = resolvePolicyPaths(opts);
  const expanded = expandHomePrefix(rawPath, homeDir, pathMod);
  if (!expanded) return '';
  const resolved = pathMod.resolve(expanded);
  try {
    if (typeof fsMod.realpathSync?.native === 'function') {
      return fsMod.realpathSync.native(resolved);
    }
    if (typeof fsMod.realpathSync === 'function') {
      return fsMod.realpathSync(resolved);
    }
  } catch {}
  return resolved;
}

function isDriveOrFsRoot(canonicalPath, platform) {
  if (!canonicalPath) return true;
  if (platform === 'win32') return /^[a-zA-Z]:[\\/]?$/.test(canonicalPath) || canonicalPath === '\\';
  return canonicalPath === '/';
}

function isPathWithin(targetPath, baseDir, platform = process.platform) {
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
  const prefsPath = pathMod.join(stateDir, 'studio-prefs.json');
  const rawEntries = [];

  try {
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
      const trimmed = part.trim();
      if (trimmed) rawEntries.push(trimmed);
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
  } catch {
    isDir = false;
  }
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
      reason: `Repository allowlisted for third-party relay (${transport.providerId}: ${transport.baseUrl}).`,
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
      `Blocked by third-party relay guard: provider '${transport.providerId}' (${transport.baseUrl || 'unknown'}) ` +
      `is a non-OpenAI relay, and '${repoDisplay}' is not explicitly allowlisted (unlisted repos and ~/Research/** are never auto-allowed). ` +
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

/**
 * Probe Codex authentication status WITHOUT reading ~/.codex/auth.json secrets.
 */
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
      return {
        configured: true,
        method: 'codex_cli',
        summary: errText.split(/\r?\n/)[0].slice(0, 160),
      };
    }
    return fallbackFromLocal();
  }
}
