/**
 * Standalone Path Resolution, Atomic File I/O, Redaction & `.agents/locks.json` Matching Helpers
 * for `maga-anchors` (`anchor-guard.mjs`).
 *
 * Strictly zero external imports (Node built-ins only; safe when copied standalone into `~/.gemini/config/plugins/`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;

export const CHARTER_ID_PREFIXES = Object.freeze({
  distilledMilestone: 'dms:',
  userMilestone: 'ms:u:',
  fallbackMilestone: 'fb:',
  distilledGuardrail: 'dgrd:',
  userGuardrail: 'grd:u:',
  autoGuardrail: 'grd:',
  legacyInvariant: 'inv:',
  distilledTombstone: 'dtomb:',
  userTombstone: 'tomb:u:',
  supersededDecision: 'sup:',
  decision: 'dec:',
});

export const CONSENT_TTL_MS = 30 * 60 * 1000;
export const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';
const realpathNative = fs.realpathSync.native || fs.realpathSync;

export function sha1Short(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 16);
}

export function redactSensitiveText(raw) {
  let s = String(raw || '');
  if (!s) return '';
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_KEY]');
  s = s.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{28,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g, '[REDACTED_TOKEN]');
  s = s.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, '$1[REDACTED_TOKEN]');
  s = s.replace(/((?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*)(?:['"][^'"]{3,}['"]|\S{4,})/gi, '$1[REDACTED]');
  s = s.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@');
  return s;
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

const ANCHOR_RETRY_SLEEP_BUF =
  typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

export function renameWithWinRetry(
  src,
  dst,
  { platform = process.platform, maxAttempts = 6, backoffMs = 20, renameFn = fs.renameSync, sleepFn = null } = {}
) {
  if (platform !== 'win32') {
    renameFn(src, dst);
    return;
  }
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  for (let i = 0; i < attempts; i += 1) {
    try {
      renameFn(src, dst);
      return;
    } catch (err) {
      const code = err?.code;
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!retryable || i === attempts - 1) throw err;
      const delayMs = Math.min(200, Math.round(backoffMs * Math.pow(1.5, i)));
      if (typeof sleepFn === 'function') {
        sleepFn(delayMs);
      } else if (ANCHOR_RETRY_SLEEP_BUF) {
        try {
          Atomics.wait(ANCHOR_RETRY_SLEEP_BUF, 0, 0, delayMs);
        } catch {}
      }
    }
  }
}

export function writeAtomicText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    renameWithWinRetry(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

export function writeAtomicJson(filePath, obj) {
  writeAtomicText(filePath, `${JSON.stringify(obj, null, 2)}\n`);
}

export function getSafeCid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(s) ? path.basename(s) : '';
}

export function resolveAnchorPaths(opts = {}) {
  const hasExplicitAntigravityDir =
    typeof opts.antigravityDir === 'string' && opts.antigravityDir.trim().length > 0;
  const defaultRoot = hasExplicitAntigravityDir
    ? opts.antigravityDir
    : process.env.ANTI_CLAUDE_ANTIGRAVITY_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  const stateDir =
    opts.stateDir ||
    (hasExplicitAntigravityDir ? '' : process.env.ANTI_CLAUDE_STATE_DIR) ||
    path.join(defaultRoot, 'anti-claude');
  const conversationsDir =
    opts.conversationsDir ||
    (hasExplicitAntigravityDir ? '' : process.env.ANTI_CLAUDE_CONVERSATIONS_DIR) ||
    path.join(defaultRoot, 'conversations');
  const brainDir =
    opts.brainDir ||
    (hasExplicitAntigravityDir ? '' : process.env.ANTI_CLAUDE_BRAIN_DIR) ||
    path.join(defaultRoot, 'brain');
  const inferredRoot = hasExplicitAntigravityDir
    ? opts.antigravityDir
    : process.env.ANTI_CLAUDE_ANTIGRAVITY_DIR ||
      (opts.brainDir
        ? path.dirname(opts.brainDir)
        : opts.conversationsDir
          ? path.dirname(opts.conversationsDir)
          : opts.stateDir
            ? path.dirname(opts.stateDir)
            : process.env.ANTI_CLAUDE_STATE_DIR
              ? path.dirname(process.env.ANTI_CLAUDE_STATE_DIR)
              : defaultRoot);
  const annotationsDir =
    opts.annotationsDir ||
    (hasExplicitAntigravityDir ? '' : process.env.ANTI_CLAUDE_ANNOTATIONS_DIR) ||
    path.join(inferredRoot, 'annotations');
  return {
    antigravityDir: inferredRoot,
    stateDir,
    conversationsDir,
    brainDir,
    annotationsDir,
    prefsFile: opts.studioPrefsFile || path.join(stateDir, 'studio-prefs.json'),
    userConfigFile: opts.userConfigFile || path.join(stateDir, 'user', 'config.json'),
    proposalsDir: opts.proposalsDir || path.join(stateDir, 'anchor-proposals'),
    pendingWritesDir: opts.pendingWritesDir || path.join(stateDir, 'anchor-pending-writes'),
    anchorsDataDir:
      opts.anchorsDataDir ||
      (opts.pluginDataDir && !opts.stateDir ? opts.pluginDataDir : path.join(stateDir, 'anchors-data')),
    pluginDataDir:
      opts.pluginDataDir ||
      (hasExplicitAntigravityDir ? '' : process.env.PLUGIN_DATA) ||
      path.join(stateDir, 'anchors-data'),
    opusProposalsDir: opts.opusProposalsDir || path.join(stateDir, 'opus-gate-proposals'),
  };
}

export function isZhUiConfigured(paths, opts = {}) {
  if (opts.lang === 'zh') return true;
  if (opts.lang === 'en') return false;
  const cfg = readJsonSafe(paths.userConfigFile, null);
  return Boolean(cfg?.modules?.i18n === true);
}

export function isAnchorsEnabled(prefsFile) {
  const raw = readJsonSafe(prefsFile, null);
  return raw?.anchorsMode !== 'off';
}

export function isSafeBoundedRegex(pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > 384) return false;
  // Reject nested repeating groups that risk catastrophic backtracking
  if (/\([^)]*[+*][^)]*\)[+*?]/.test(pattern)) return false;
  return true;
}

export function findFastUpwardLocks(startDir) {
  if (!startDir || typeof startDir !== 'string') return null;
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 16; depth += 1) {
    const locksCandidate = path.join(cur, '.agents', 'locks.json');
    if (fs.existsSync(locksCandidate)) {
      const parsed = readJsonSafe(locksCandidate, null);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { locks: parsed, locksRoot: cur };
      }
    }
    const gitEntry = path.join(cur, '.git');
    if (fs.existsSync(gitEntry)) {
      // Linked worktree `.git` is a file pointing to `<commonDir>/worktrees/<slug>`; check mainRoot too!
      try {
        const st = fs.statSync(gitEntry);
        if (st.isFile()) {
          const gitPtr = fs.readFileSync(gitEntry, 'utf8').trim();
          const m = gitPtr.match(/^gitdir:\s*(.+)$/i);
          if (m) {
            const wtGitDir = path.resolve(cur, m[1].trim());
            const commonCandidate = path.resolve(wtGitDir, '..', '..');
            if (path.basename(commonCandidate) === '.git') {
              const mainRoot = path.dirname(commonCandidate);
              const mainLocks = path.join(mainRoot, '.agents', 'locks.json');
              if (fs.existsSync(mainLocks)) {
                const parsed = readJsonSafe(mainLocks, null);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  return { locks: parsed, locksRoot: mainRoot, topLevel: cur, mainRoot };
                }
              }
            }
          }
        }
      } catch {}
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export function normalizeLocksSchema(locks) {
  if (!locks || typeof locks !== 'object') {
    return { lockedFiles: [], paramLocks: [], bannedPatterns: [] };
  }
  const lockedFiles = [
    ...(Array.isArray(locks.lockedFiles) ? locks.lockedFiles : []),
    ...(Array.isArray(locks.locked_files) ? locks.locked_files : []),
  ];
  const paramLocks = [
    ...(Array.isArray(locks.paramLocks) ? locks.paramLocks : []),
    ...(Array.isArray(locks.param_locks) ? locks.param_locks : []),
  ];
  const rawBanned = [
    ...(Array.isArray(locks.bannedPatterns) ? locks.bannedPatterns : []),
    ...(Array.isArray(locks.tombstone_rules) ? locks.tombstone_rules : []),
  ];
  const bannedPatterns = rawBanned.map((b) => {
    const scope = typeof b?.scope === 'string' ? b.scope.trim() : '';
    const defaultApplies = scope && /sanitization/i.test(scope) ? ['file'] : ['shell'];
    const appliesTo = Array.isArray(b?.appliesTo)
      ? b.appliesTo.map((x) => String(x || '').toLowerCase())
      : Array.isArray(b?.applies_to)
        ? b.applies_to.map((x) => String(x || '').toLowerCase())
        : defaultApplies;
    const rawExclude = Array.isArray(b?.excludeFiles)
      ? b.excludeFiles
      : Array.isArray(b?.exclude_files)
        ? b.exclude_files
        : [];
    const excludeFiles = rawExclude
      .map((x) => {
        const norm = String(x || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
        return CASE_INSENSITIVE_FS ? norm.toLowerCase() : norm;
      })
      .filter(Boolean);
    return {
      id: b?.id || '',
      scope,
      appliesTo,
      excludeFiles,
      pattern: b?.pattern || '',
      flags: b?.flags || '',
      quote: b?.quote || b?.message || '',
      source: b?.source || b?.provenance || '',
      reopenIf: b?.reopenIf || b?.reopen_if || '',
    };
  });
  return { lockedFiles, paramLocks, bannedPatterns };
}

export function resolveExistingPrefixRealpath(targetPath) {
  let cur = path.resolve(targetPath);
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  let realBase = cur;
  try {
    realBase = realpathNative(cur);
  } catch {}
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

export function normalizeRelCompare(absTarget, rootDir) {
  const realT = resolveExistingPrefixRealpath(absTarget);
  const realR = resolveExistingPrefixRealpath(rootDir);
  const rel = path.relative(realR, realT).replace(/\\/g, '/');
  return CASE_INSENSITIVE_FS ? rel.toLowerCase() : rel;
}

export function isInsideDirPath(absTarget, baseDir) {
  if (!absTarget || !baseDir) return false;
  const realT = resolveExistingPrefixRealpath(absTarget);
  const realB = resolveExistingPrefixRealpath(baseDir);
  const a = CASE_INSENSITIVE_FS ? realT.toLowerCase() : realT;
  const b = CASE_INSENSITIVE_FS ? realB.toLowerCase() : realB;
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function resolveProjectShellLocksMode(startDir, stateDir) {
  if (!startDir || !stateDir) return 'hook';
  const policy = readJsonSafe(path.join(stateDir, 'git-workflow-policy.json'), null);
  const projects = policy?.projects && typeof policy.projects === 'object' ? policy.projects : null;
  if (!projects) return 'hook';

  let cur = path.resolve(startDir);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return 'hook';
    cur = parent;
  }
  let mainRoot = '';
  let commonDir = '';
  for (let depth = 0; depth < 16; depth += 1) {
    const dotGit = path.join(cur, '.git');
    if (fs.existsSync(dotGit)) {
      try {
        const st = fs.statSync(dotGit);
        if (st.isDirectory()) {
          mainRoot = realpathNative(cur);
          commonDir = realpathNative(dotGit);
        } else if (st.isFile()) {
          const m = fs.readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)$/im);
          if (m) {
            const wtGit = path.resolve(cur, m[1].trim());
            let cDir = path.resolve(wtGit, '..', '..');
            try {
              const rel = fs.readFileSync(path.join(wtGit, 'commondir'), 'utf8').trim();
              if (rel) cDir = path.resolve(wtGit, rel);
            } catch {}
            commonDir = realpathNative(cDir);
            mainRoot = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : realpathNative(cur);
          }
        }
      } catch {}
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (!mainRoot && !commonDir) return 'hook';

  const normKey = (p) => {
    const s = String(p || '').replace(/\\/g, '/');
    return CASE_INSENSITIVE_FS ? s.toLowerCase() : s.replace(/^[A-Z]:(?=\/)/, (m) => m.toLowerCase());
  };
  const commonKey = normKey(commonDir);
  const rootKey = normKey(mainRoot);
  let matched = projects[commonKey] || projects[rootKey] || null;
  if (!matched) {
    for (const [k, entry] of Object.entries(projects)) {
      if (!entry || typeof entry !== 'object') continue;
      const ck = normKey(k);
      const disp = entry.displayRoot ? normKey(resolveExistingPrefixRealpath(entry.displayRoot)) : '';
      if (ck === commonKey || ck === rootKey || (disp && disp === rootKey)) {
        matched = entry;
        break;
      }
    }
  }
  if (!matched) {
    let bestLen = -1;
    for (const [k, entry] of Object.entries(projects)) {
      if (!entry || typeof entry !== 'object') continue;
      const ck = normKey(k);
      if (commonKey && ck && commonKey.startsWith(`${ck}/modules/`)) {
        if (ck.length > bestLen) {
          matched = entry;
          bestLen = ck.length;
        }
        continue;
      }
      const entryRoot = entry.displayRoot
        ? normKey(resolveExistingPrefixRealpath(entry.displayRoot))
        : ck.endsWith('/.git')
          ? ck.slice(0, -'/.git'.length)
          : ck;
      if (rootKey && entryRoot && entryRoot.length > 1 && rootKey !== entryRoot && rootKey.startsWith(`${entryRoot}/`)) {
        if (entryRoot.length > bestLen) {
          matched = entry;
          bestLen = entryRoot.length;
        }
      }
    }
  }
  if (!matched || typeof matched !== 'object') {
    const researchRoot = path.join(os.homedir(), 'Research');
    if (mainRoot && isInsideDirPath(mainRoot, researchRoot)) return 'launcher';
    return 'hook';
  }
  const explicitShellLocks =
    matched.gates && typeof matched.gates === 'object' && typeof matched.gates.shellLocks === 'string'
      ? matched.gates.shellLocks.trim()
      : '';
  if (explicitShellLocks === 'hook' || explicitShellLocks === 'launcher') {
    return explicitShellLocks;
  }
  if (matched.mode === 'observe') return 'launcher';
  if (matched.mode === 'protect-main' || matched.mode === 'worktree-only') return 'hook';
  if (typeof matched.profile === 'string' && matched.profile.trim() === 'research-cluster') return 'launcher';
  return 'hook';
}

export function matchesShellScope(scope, cmd) {
  const s = String(scope || '').trim().toLowerCase();
  if (!s || s === 'global' || s === 'all' || s === 'cluster' || s === 'shell' || s === 'any') return true;
  const cmdLower = String(cmd || '').toLowerCase();
  const tokens = s.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  if (tokens.length === 0) return true;
  return tokens.some((tok) => cmdLower.includes(tok));
}

export function hasValidLockedFileConsent(state, lockKey, now) {
  const map = state?.approvedLocks && typeof state.approvedLocks === 'object' ? state.approvedLocks : null;
  if (!map) return false;
  const ts = Number(map[lockKey] || 0);
  return ts > 0 && now - ts < CONSENT_TTL_MS;
}

const READONLY_INSPECTION_BINS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'diff',
  'stat',
  'du',
  'pwd',
  'which',
  'jq',
]);

export function isReadOnlyShellInspection(rawCmd) {
  const cmd = String(rawCmd || '').trim();
  if (!cmd) return true;
  // Reject output redirects, subshells, backgrounding, or remote execution during DISCUSS_PENDING
  if (/[>`]|(?:\$\()|&\s*$/.test(cmd)) return false;
  const parts = cmd
    .split(/&&|\|\||;|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return true;
  for (const seg of parts) {
    const tokens = seg.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const bin = path.basename(tokens[0]).toLowerCase();
    if (bin === 'git') {
      const sub = tokens.find((t, idx) => idx > 0 && !t.startsWith('-')) || '';
      if (!/^(?:status|diff|log|show|ls-files|rev-parse|branch|worktree)$/.test(sub)) return false;
      if (sub === 'branch' && tokens.some((t) => /^-[dDmMcC]/.test(t))) return false;
      if (sub === 'worktree' && !tokens.includes('list')) return false;
      continue;
    }
    if (!READONLY_INSPECTION_BINS.has(bin)) return false;
  }
  return true;
}

export function loadConvAnchorState(pluginDataDir, cid, fallbackAnchorsDataDir = '') {
  const defaultState = {
    byteOffset: 0,
    transcriptCheckpoints: 0,
    lastNudgedCompactionGen: 0,
    loopSig: '',
    loopCount: 0,
    escalatedLoopSigs: [],
  };
  if (!cid) return { stateFile: '', state: defaultState };
  const stateFile = path.join(pluginDataDir, `${cid}.json`);
  const existing = readJsonSafe(stateFile, null);
  const merged = existing && typeof existing === 'object' ? { ...defaultState, ...existing } : { ...defaultState };
  if (fallbackAnchorsDataDir && path.resolve(fallbackAnchorsDataDir) !== path.resolve(pluginDataDir)) {
    const daemonData = readJsonSafe(path.join(fallbackAnchorsDataDir, `${cid}.json`), null);
    if (daemonData && typeof daemonData === 'object') {
      if (!merged.retiredParentSchedules?.toCid && daemonData.retiredParentSchedules?.toCid) {
        merged.retiredParentSchedules = daemonData.retiredParentSchedules;
      }
      if (merged.pendingDiscussionGate === undefined && daemonData.pendingDiscussionGate) {
        merged.pendingDiscussionGate = daemonData.pendingDiscussionGate;
      }
    }
  }
  return { stateFile, state: merged };
}
