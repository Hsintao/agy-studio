/**
 * Unified Repo Profile Resolution & Zero-Hot-Path Gitignore Matcher for AGY Studio.
 * Self-contained inside `studio/plugin/maga-git-workflow/lib/` (Node built-ins only).
 *
 * Profiles:
 *   - `live-daemon`      -> `worktree-only` (repos whose primary checkout runs a live local daemon, e.g. MAGA)
 *   - `app-repo`         -> `protect-main`  (engineering/ops repos without a live primary-checkout daemon)
 *   - `research-cluster` -> `observe`       (remote-cluster research repos; default for unregistered repos)
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CASE_INSENSITIVE_FS, getRealPathPreserveCase, normalizePolicyKey } from './worktree-core.mjs';

export const VALID_REPO_PROFILES = Object.freeze(['live-daemon', 'app-repo', 'research-cluster']);
const VALID_PROFILE_SET = new Set(VALID_REPO_PROFILES);

export const VALID_PROJECT_ARCHETYPES = Object.freeze([
  'app',
  'infra',
  'exploration',
  'prototype',
  'docs',
]);
const VALID_ARCHETYPE_SET = new Set(VALID_PROJECT_ARCHETYPES);

export const VALID_REVIEW_GATES = Object.freeze(['inherit', 'off', 'semi', 'auto']);
const VALID_REVIEW_GATE_SET = new Set(VALID_REVIEW_GATES);

export const VALID_REVIEW_SOURCES = Object.freeze(['user', 'auto']);
const VALID_REVIEW_SOURCE_SET = new Set(VALID_REVIEW_SOURCES);

export const VALID_SHELL_LOCK_GATES = Object.freeze(['hook', 'launcher']);
const VALID_SHELL_LOCK_GATE_SET = new Set(VALID_SHELL_LOCK_GATES);

export const VALID_REMOTE_KILL_GATES = Object.freeze(['guarded', 'dedicated']);
const VALID_REMOTE_KILL_GATE_SET = new Set(VALID_REMOTE_KILL_GATES);

export const PROFILE_TO_WORKFLOW_MODE = Object.freeze({
  'live-daemon': 'worktree-only',
  'app-repo': 'protect-main',
  'research-cluster': 'observe',
});

export const MODE_TO_REPO_PROFILE = Object.freeze({
  'worktree-only': 'live-daemon',
  'protect-main': 'app-repo',
  observe: 'research-cluster',
});

const IGNORE_CACHE = new Map();
const IGNORE_CACHE_MAX = 256;

export function isValidRepoProfile(value) {
  return typeof value === 'string' && VALID_PROFILE_SET.has(value.trim());
}

export function isValidProjectArchetype(value) {
  return typeof value === 'string' && VALID_ARCHETYPE_SET.has(value.trim());
}

export function sanitizeProjectTraits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let hasAny = false;
  for (const key of ['liveCheckout', 'shared', 'remoteBlast']) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
      hasAny = true;
    }
  }
  return hasAny
    ? {
        liveCheckout: out.liveCheckout === true,
        shared: out.shared === true,
        remoteBlast: out.remoteBlast === true,
      }
    : null;
}

export function sanitizeProjectGates(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (typeof raw.review === 'string' && VALID_REVIEW_GATE_SET.has(raw.review.trim())) {
    out.review = raw.review.trim();
  }
  if (typeof raw.reviewSource === 'string' && VALID_REVIEW_SOURCE_SET.has(raw.reviewSource.trim())) {
    out.reviewSource = raw.reviewSource.trim();
  }
  if (typeof raw.shellLocks === 'string' && VALID_SHELL_LOCK_GATE_SET.has(raw.shellLocks.trim())) {
    out.shellLocks = raw.shellLocks.trim();
  }
  if (typeof raw.remoteKill === 'string' && VALID_REMOTE_KILL_GATE_SET.has(raw.remoteKill.trim())) {
    out.remoteKill = raw.remoteKill.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function sanitizeGovernanceSnapshots(raw) {
  if (!Array.isArray(raw)) return [];
  const cleaned = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const ts = Number(item.ts);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const reason = typeof item.reason === 'string' ? item.reason.trim().slice(0, 200) : '';
    const prevEntry =
      item.prevEntry && typeof item.prevEntry === 'object' && !Array.isArray(item.prevEntry)
        ? { ...item.prevEntry }
        : null;
    cleaned.push({ ts: Math.floor(ts), reason, prevEntry });
  }
  cleaned.sort((a, b) => a.ts - b.ts);
  return cleaned.slice(-10);
}

/**
 * Validate and normalize repo-relative `localOnlyPaths` entries.
 * Returns `null` when input is not an array (so callers can distinguish unset vs `[]`).
 */
export function sanitizeLocalOnlyPaths(rawList) {
  if (!Array.isArray(rawList)) return null;
  const cleaned = [];
  const seen = new Set();
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const rawTrimmed = item.trim();
    if (!rawTrimmed) continue;
    if (path.posix.isAbsolute(rawTrimmed) || path.win32.isAbsolute(rawTrimmed) || rawTrimmed.startsWith('\\')) {
      continue;
    }
    const trimmed = rawTrimmed
      .replace(/\\/g, '/')
      .replace(/^\.\/+/, '')
      .replace(/\/+$/g, '')
      .replace(/\/\*\*$/, '');
    if (!trimmed || trimmed === '.' || trimmed === '*' || trimmed === '**') continue;
    const segs = trimmed.split('/');
    if (segs.some((s) => !s || s === '.' || s === '..' || s === '*' || s === '**')) continue;
    if (trimmed === '.agents/hooks' || trimmed === '.agents/hooks.json' || trimmed.startsWith('.agents/hooks/')) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  return cleaned;
}

export function inferRepoProfileFromMode(mode) {
  return MODE_TO_REPO_PROFILE[String(mode || '').trim()] || 'research-cluster';
}

export function inferWorkflowModeFromProfile(profile) {
  return PROFILE_TO_WORKFLOW_MODE[String(profile || '').trim()] || 'observe';
}

export function resolveEffectiveProfileForEntry(entry, fallbackMode = 'observe') {
  const validMode = entry && typeof entry.mode === 'string' && MODE_TO_REPO_PROFILE[entry.mode] ? entry.mode : '';
  const validProfile = entry && isValidRepoProfile(entry.profile) ? entry.profile.trim() : '';
  if (validMode) {
    if (!validProfile || inferWorkflowModeFromProfile(validProfile) !== validMode) {
      return MODE_TO_REPO_PROFILE[validMode];
    }
    return validProfile;
  }
  if (validProfile) {
    return validProfile;
  }
  return inferRepoProfileFromMode(fallbackMode);
}

function resolveEntryRootKey(key, entry) {
  if (entry && typeof entry === 'object' && typeof entry.displayRoot === 'string' && entry.displayRoot.trim()) {
    return normalizePolicyKey(getRealPathPreserveCase(entry.displayRoot.trim()));
  }
  const normKey = normalizePolicyKey(key);
  if (normKey.endsWith('/.git')) {
    return normKey.slice(0, -'/.git'.length);
  }
  return normKey;
}

/**
 * Match a project policy entry by exact key (`commonDirKey` / `mainRoot` / `displayRoot`),
 * or inherit from the nearest (deepest path) registered ancestor repo / parent `.git/modules/`.
 */
export function findMatchingProjectEntry(projects, { commonDirKey = '', mainRoot = '' } = {}) {
  if (!projects || typeof projects !== 'object') {
    return { entry: null, source: 'default' };
  }
  const normMain = mainRoot ? normalizePolicyKey(mainRoot) : '';
  if (commonDirKey && projects[commonDirKey]) {
    return { entry: projects[commonDirKey], source: 'project' };
  }
  if (normMain && projects[normMain]) {
    return { entry: projects[normMain], source: 'project' };
  }
  for (const [k, entry] of Object.entries(projects)) {
    if (!entry || typeof entry !== 'object') continue;
    const ck = normalizePolicyKey(k);
    if ((commonDirKey && ck === commonDirKey) || (normMain && ck === normMain)) {
      return { entry, source: 'project' };
    }
    if (normMain && entry.displayRoot && normalizePolicyKey(getRealPathPreserveCase(entry.displayRoot)) === normMain) {
      return { entry, source: 'project' };
    }
  }

  let bestEntry = null;
  let bestDepthLen = -1;
  for (const [k, entry] of Object.entries(projects)) {
    if (!entry || typeof entry !== 'object') continue;
    const normEntryKey = normalizePolicyKey(k);
    if (commonDirKey && normEntryKey && commonDirKey.startsWith(`${normEntryKey}/modules/`)) {
      if (normEntryKey.length > bestDepthLen) {
        bestEntry = entry;
        bestDepthLen = normEntryKey.length;
      }
      continue;
    }
    const entryRoot = resolveEntryRootKey(k, entry);
    if (normMain && entryRoot && entryRoot.length > 1 && normMain !== entryRoot && normMain.startsWith(`${entryRoot}/`)) {
      if (entryRoot.length > bestDepthLen) {
        bestEntry = entry;
        bestDepthLen = entryRoot.length;
      }
    }
  }
  if (bestEntry) {
    return { entry: bestEntry, source: 'ancestor' };
  }
  return { entry: null, source: 'default' };
}

export function sanitizeExcludeList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, '');
    if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) continue;
    const key = CASE_INSENSITIVE_FS ? cleaned.toLowerCase() : cleaned;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * Pure-FS upward walk inspecting `.git` markers with zero subprocesses.
 * Returns `{ state: 'ready', roots }`, `{ state: 'corrupt', markerPath, roots: null }`,
 * or `{ state: 'none', roots: null }`.
 */
export function inspectGitMarkerNoSpawn(startDir, { stopAtHome = false, homeDir = '' } = {}) {
  if (!startDir || typeof startDir !== 'string') return { state: 'none', roots: null };
  let cur = path.resolve(startDir);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return { state: 'none', roots: null };
    cur = parent;
  }
  try {
    if (fs.statSync(cur).isFile()) cur = path.dirname(cur);
  } catch {
    return { state: 'none', roots: null };
  }

  const effectiveHome = stopAtHome ? homeDir || os.homedir() : '';
  const homeNorm = effectiveHome ? normalizePolicyKey(effectiveHome) : '';
  const homePrefix = homeNorm ? (homeNorm.endsWith('/') ? homeNorm : `${homeNorm}/`) : '';
  const startNorm = normalizePolicyKey(cur);
  const enforceHomeBoundary = Boolean(
    stopAtHome && homeNorm && startNorm !== homeNorm && startNorm.startsWith(homePrefix)
  );

  for (let depth = 0; depth < 20; depth += 1) {
    if (enforceHomeBoundary && normalizePolicyKey(cur) === homeNorm) {
      break;
    }
    const dotGit = path.join(cur, '.git');
    try {
      const st = fs.lstatSync(dotGit, { throwIfNoEntry: false });
      if (st) {
        const topLevel = getRealPathPreserveCase(cur);
        if (st.isDirectory()) {
          const commonDir = getRealPathPreserveCase(dotGit);
          return {
            state: 'ready',
            roots: {
              topLevel,
              gitDir: commonDir,
              mainRoot: topLevel,
              commonDir,
              commonDirKey: normalizePolicyKey(commonDir),
              isLinkedWorktree: false,
            },
          };
        }
        if (st.isFile()) {
          const rawPtr = fs.readFileSync(dotGit, 'utf8').trim();
          const m = rawPtr.match(/^gitdir:\s*(.+)$/im);
          if (m) {
            const wtGitDir = getRealPathPreserveCase(path.resolve(topLevel, m[1].trim()));
            if (!fs.existsSync(wtGitDir)) {
              return { state: 'corrupt', markerPath: dotGit, roots: null };
            }
            let commonDir = path.resolve(wtGitDir, '..', '..');
            try {
              const commonRel = fs.readFileSync(path.join(wtGitDir, 'commondir'), 'utf8').trim();
              if (commonRel) commonDir = path.resolve(wtGitDir, commonRel);
            } catch {}
            const realCommon = getRealPathPreserveCase(commonDir);
            const mainRoot = path.basename(realCommon) === '.git' ? path.dirname(realCommon) : topLevel;
            return {
              state: 'ready',
              roots: {
                topLevel,
                gitDir: wtGitDir,
                mainRoot,
                commonDir: realCommon,
                commonDirKey: normalizePolicyKey(realCommon),
                isLinkedWorktree: normalizePolicyKey(wtGitDir) !== normalizePolicyKey(realCommon),
              },
            };
          }
          return { state: 'corrupt', markerPath: dotGit, roots: null };
        }
        return { state: 'corrupt', markerPath: dotGit, roots: null };
      }
    } catch {
      return { state: 'corrupt', markerPath: dotGit, roots: null };
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return { state: 'none', roots: null };
}

/**
 * Pure-FS upward walk finding `{ topLevel, gitDir, mainRoot, commonDir, commonDirKey, isLinkedWorktree }`
 * with zero subprocesses. Safe for PreToolUse hot paths across macOS & Windows.
 */
export function findGitRootsNoSpawn(startDir, opts = {}) {
  const res = inspectGitMarkerNoSpawn(startDir, opts);
  return res.state === 'ready' ? res.roots : null;
}

export function resolveRepoProfileForDir(dirPath, { stateDir = '' } = {}) {
  const effectiveStateDir = path.resolve(
    stateDir || process.env.ANTI_CLAUDE_STATE_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
  );
  const policyFile = path.join(effectiveStateDir, 'git-workflow-policy.json');
  let policy = { defaultMode: 'observe', projects: {} };
  try {
    if (fs.existsSync(policyFile)) {
      const raw = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        policy = {
          defaultMode: typeof raw.defaultMode === 'string' ? raw.defaultMode : 'observe',
          projects: raw.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects) ? raw.projects : {},
        };
      }
    }
  } catch {}

  const roots = findGitRootsNoSpawn(dirPath);
  if (!roots) {
    const mode = MODE_TO_REPO_PROFILE[policy.defaultMode] ? policy.defaultMode : 'observe';
    return {
      profile: inferRepoProfileFromMode(mode),
      mode,
      sanitizeExclude: [],
      source: 'default',
      roots: null,
      entry: null,
    };
  }

  const { entry: matched, source } = findMatchingProjectEntry(policy.projects || {}, {
    commonDirKey: roots.commonDirKey,
    mainRoot: roots.mainRoot,
  });

  const fallbackMode = MODE_TO_REPO_PROFILE[policy.defaultMode] ? policy.defaultMode : 'observe';
  const profile = resolveEffectiveProfileForEntry(matched, fallbackMode);
  const mode =
    matched && typeof matched.mode === 'string' && MODE_TO_REPO_PROFILE[matched.mode]
      ? matched.mode
      : matched && isValidRepoProfile(matched.profile)
        ? inferWorkflowModeFromProfile(matched.profile)
        : fallbackMode;

  return {
    profile,
    mode,
    sanitizeExclude: source === 'project' ? sanitizeExcludeList(matched?.sanitizeExclude) : [],
    source,
    roots,
    entry: matched,
  };
}

function readSimpleIgnorePatterns(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { mtimeMs: 0, lines: [] };
    const st = fs.statSync(filePath);
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    return { mtimeMs: st.mtimeMs, lines };
  } catch {
    return { mtimeMs: 0, lines: [] };
  }
}

function fastMatchesSimpleIgnoreLines(relPosix, lines) {
  if (!lines || lines.length === 0) return false;
  // If negation rules exist, defer to git check-ignore for exact Git semantics.
  if (lines.some((l) => l.startsWith('!'))) return null;
  const cmpRel = CASE_INSENSITIVE_FS ? relPosix.toLowerCase() : relPosix;
  const segs = cmpRel.split('/');
  const base = segs[segs.length - 1];
  for (const raw of lines) {
    const line = CASE_INSENSITIVE_FS ? raw.toLowerCase() : raw;
    if (/[*?[\]]/.test(line)) continue;
    const anchored = line.startsWith('/');
    const dirOnly = line.endsWith('/');
    const clean = line.replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    if (anchored || clean.includes('/')) {
      if (dirOnly) {
        if (cmpRel === clean || cmpRel.startsWith(`${clean}/`)) return true;
      } else if (cmpRel === clean || cmpRel.startsWith(`${clean}/`)) {
        return true;
      }
    } else if (dirOnly) {
      if (segs.slice(0, -1).includes(clean) || base === clean) return true;
    } else if (base === clean || segs.includes(clean)) {
      return true;
    }
  }
  return false;
}

/**
 * Slow-path check (invoked ONLY right before `worktree-only` / `protect-main` would deny an edit).
 * Automatically exempts untracked gitignored/excluded local paths (e.g. ENV.md, GEMINI.md, scratch/)
 * while NEVER exempting tracked files or `.agents/hooks` / `.agents/locks.json`.
 */
export function isGitIgnoredUntrackedSlowPath(absPath, topLevel, commonDir, isTrackedFn) {
  if (!absPath || !topLevel) return false;
  const realTop = getRealPathPreserveCase(topLevel);
  const realTarget = getRealPathPreserveCase(absPath);
  const relRaw = path.relative(realTop, realTarget);
  if (!relRaw || relRaw.startsWith('..') || path.isAbsolute(relRaw)) return false;
  const relPosix = relRaw.split(path.sep).join('/');
  const relCmp = CASE_INSENSITIVE_FS ? relPosix.toLowerCase() : relPosix;

  // Never auto-exempt hook or lock governance paths.
  if (
    relCmp === '.agents/hooks' ||
    relCmp === '.agents/hooks.json' ||
    relCmp.startsWith('.agents/hooks/') ||
    relCmp === '.agents/locks.json' ||
    relCmp.startsWith('.agents/locks.json.')
  ) {
    return false;
  }

  // Tracked files are never exempt even if listed in .gitignore.
  if (typeof isTrackedFn === 'function' && isTrackedFn(realTop, realTarget)) {
    return false;
  }

  const rootIgnore = readSimpleIgnorePatterns(path.join(realTop, '.gitignore'));
  const excludeFile = commonDir ? path.join(commonDir, 'info', 'exclude') : path.join(realTop, '.git', 'info', 'exclude');
  const excludeIgnore = readSimpleIgnorePatterns(excludeFile);

  const fastRoot = fastMatchesSimpleIgnoreLines(relPosix, rootIgnore.lines);
  if (fastRoot === true) return true;
  const fastExcl = fastMatchesSimpleIgnoreLines(relPosix, excludeIgnore.lines);
  if (fastExcl === true) return true;

  const cacheKey = `${realTop}|${rootIgnore.mtimeMs}|${excludeIgnore.mtimeMs}|${relPosix}`;
  if (IGNORE_CACHE.has(cacheKey)) {
    return IGNORE_CACHE.get(cacheKey);
  }

  let ignored = false;
  try {
    const res = spawnSync('git', ['-C', realTop, 'check-ignore', '-q', '--', relPosix], {
      encoding: 'utf8',
      timeout: 1500,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    ignored = res.status === 0;
  } catch {
    ignored = false;
  }

  if (IGNORE_CACHE.size >= IGNORE_CACHE_MAX) IGNORE_CACHE.clear();
  IGNORE_CACHE.set(cacheKey, ignored);
  return ignored;
}
