#!/usr/bin/env node
/**
 * Zero-External-Dep Antigravity Hook Engine for `maga-anchors` (`PreToolUse`, `PostToolUse`, `Stop`).
 *
 * Pillar 1: Counts compaction generation `G` (`step_type = 23` / `CHECKPOINT`) & emits zero-model-token
 *           `metadata.user_markdown` handoff nudge when `G >= 3`.
 * Pillar 2: Zero-LLM `.agents/locks.json` `PreToolUse` `force_ask` speed-bump guard + deterministic `>= 3`
 *           consecutive failure-signature escalation to `opus-gate` `debug`.
 * (Heuristic transcript correction-proposal extraction was retired in AGY Studio v2.0.)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let DatabaseSync = null;
try {
  const req = createRequire(import.meta.url);
  ({ DatabaseSync } = req('node:sqlite'));
} catch {}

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
const FILE_EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);
const MAX_TAIL_READ_BYTES = 512 * 1024;
const ACTION_LOOP_THRESHOLD = 3;
const CONSENT_TTL_MS = 30 * 60 * 1000;
const CASE_INSENSITIVE_FS = process.platform === 'darwin' || process.platform === 'win32';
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

function readJsonSafe(filePath, fallback = null) {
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

function writeAtomicText(filePath, text) {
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

function writeAtomicJson(filePath, obj) {
  writeAtomicText(filePath, `${JSON.stringify(obj, null, 2)}\n`);
}

function getSafeCid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(s) ? path.basename(s) : '';
}

export function resolveAnchorPaths(opts = {}) {
  const stateDir =
    opts.stateDir ||
    process.env.ANTI_CLAUDE_STATE_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude');
  const conversationsDir =
    opts.conversationsDir ||
    process.env.ANTI_CLAUDE_CONVERSATIONS_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');
  const brainDir =
    opts.brainDir ||
    process.env.ANTI_CLAUDE_BRAIN_DIR ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  return {
    stateDir,
    conversationsDir,
    brainDir,
    prefsFile: opts.studioPrefsFile || path.join(stateDir, 'studio-prefs.json'),
    userConfigFile: opts.userConfigFile || path.join(stateDir, 'user', 'config.json'),
    proposalsDir: opts.proposalsDir || path.join(stateDir, 'anchor-proposals'),
    pendingWritesDir: opts.pendingWritesDir || path.join(stateDir, 'anchor-pending-writes'),
    pluginDataDir: opts.pluginDataDir || process.env.PLUGIN_DATA || path.join(stateDir, 'anchors-data'),
    opusProposalsDir: opts.opusProposalsDir || path.join(stateDir, 'opus-gate-proposals'),
  };
}

function isZhUiConfigured(paths, opts = {}) {
  if (opts.lang === 'zh') return true;
  if (opts.lang === 'en') return false;
  const cfg = readJsonSafe(paths.userConfigFile, null);
  return Boolean(cfg?.modules?.i18n === true);
}

function isAnchorsEnabled(prefsFile) {
  const raw = readJsonSafe(prefsFile, null);
  return raw?.anchorsMode !== 'off';
}

function isSafeBoundedRegex(pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > 384) return false;
  // Reject nested repeating groups that risk catastrophic backtracking
  if (/\([^)]*[+*][^)]*\)[+*?]/.test(pattern)) return false;
  return true;
}

function findFastUpwardLocks(startDir) {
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

function normalizeLocksSchema(locks) {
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

function resolveExistingPrefixRealpath(targetPath) {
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

function normalizeRelCompare(absTarget, rootDir) {
  const realT = resolveExistingPrefixRealpath(absTarget);
  const realR = resolveExistingPrefixRealpath(rootDir);
  const rel = path.relative(realR, realT).replace(/\\/g, '/');
  return CASE_INSENSITIVE_FS ? rel.toLowerCase() : rel;
}

function isInsideDirPath(absTarget, baseDir) {
  if (!absTarget || !baseDir) return false;
  const realT = resolveExistingPrefixRealpath(absTarget);
  const realB = resolveExistingPrefixRealpath(baseDir);
  const a = CASE_INSENSITIVE_FS ? realT.toLowerCase() : realT;
  const b = CASE_INSENSITIVE_FS ? realB.toLowerCase() : realB;
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveProjectShellLocksMode(startDir, stateDir) {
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

function matchesShellScope(scope, cmd) {
  const s = String(scope || '').trim().toLowerCase();
  if (!s || s === 'global' || s === 'all' || s === 'cluster' || s === 'shell' || s === 'any') return true;
  const cmdLower = String(cmd || '').toLowerCase();
  const tokens = s.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  if (tokens.length === 0) return true;
  return tokens.some((tok) => cmdLower.includes(tok));
}

function hasValidLockedFileConsent(state, lockKey, now) {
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

function isReadOnlyShellInspection(rawCmd) {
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

const DELEGATED_MUTATION_TOOLS = new Set([
  'invoke_subagent',
  'run_workflow',
  'swarm',
  'schedule',
]);

function countConversationUserTurnsFast(cid, payload, paths) {
  let tfPath = '';
  if (typeof payload?.transcriptPath === 'string' && payload.transcriptPath.trim()) {
    const candidate = payload.transcriptPath.trim();
    if (fs.existsSync(candidate)) tfPath = candidate;
  }
  if (!tfPath && cid && paths?.brainDir) {
    const full = path.join(paths.brainDir, cid, '.system_generated', 'logs', 'transcript_full.jsonl');
    const compact = path.join(paths.brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(full)) tfPath = full;
    else if (fs.existsSync(compact)) tfPath = compact;
  }
  if (!tfPath) return { found: false, count: 0, latestUserTs: 0 };
  let fd = null;
  try {
    const st = fs.statSync(tfPath);
    if (!st.isFile() || st.size <= 0) return { found: false, count: 0, latestUserTs: st.mtimeMs || 0 };
    fd = fs.openSync(tfPath, 'r');
    const maxBytes = Math.min(st.size, 256 * 1024);
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = fs.readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
    if (n <= 0) return { found: false, count: 0, latestUserTs: 0 };
    const lines = buf.subarray(0, n).toString('utf8').split(/\r?\n/).filter(Boolean);
    let count = 0;
    let latestUserTs = 0;
    for (const line of lines) {
      if (!line.includes('"USER_INPUT"')) continue;
      try {
        const parsed = JSON.parse(line);
        if ((parsed?.source === 'USER_EXPLICIT' || parsed?.source === 'USER') && parsed?.type === 'USER_INPUT') {
          const text = String(parsed.content || '');
          // Ignore synthetic <SYSTEM_MESSAGE> timer wakeups when counting genuine human turns
          if (!/^The following is a <SYSTEM_MESSAGE>/i.test(text.trim())) {
            count += 1;
            const parsedTs = parsed.created_at ? Date.parse(parsed.created_at) : 0;
            if (Number.isFinite(parsedTs) && parsedTs > latestUserTs) latestUserTs = parsedTs;
          }
        }
      } catch {}
    }
    return { found: true, count, latestUserTs };
  } catch {
    return { found: false, count: 0, latestUserTs: 0 };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

export function evaluateLocksPreToolUse(payload, opts = {}) {
  const paths = resolveAnchorPaths(opts);
  if (!isAnchorsEnabled(paths.prefsFile)) return { decision: 'allow' };

  const args = payload?.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
  const rawCwd = args.Cwd || args.cwd || payload?.cwd || process.cwd();
  const toolName = String(payload?.toolCall?.name || '').toLowerCase();
  const cid = getSafeCid(payload?.conversationId);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();

  if (cid) {
    const { stateFile, state: handoffConvState } = loadConvAnchorState(paths.pluginDataDir, cid);

    // 0a. Parent Schedule Handover Guard: stop orphaned parent timers from colliding, while auto-clearing if user speaks again in old chat
    if (handoffConvState?.retiredParentSchedules?.toCid) {
      const retiredAt = Number(handoffConvState.retiredParentSchedules.retiredAt || 0);
      const turnInfo = countConversationUserTurnsFast(cid, payload, paths);
      if (turnInfo.found && retiredAt > 0 && turnInfo.latestUserTs > retiredAt + 500) {
        delete handoffConvState.retiredParentSchedules;
        try {
          writeAtomicJson(stateFile, handoffConvState);
        } catch {}
      } else {
        const targetToCid = String(handoffConvState.retiredParentSchedules.toCid);
        const isRoCmd =
          toolName === 'run_command' && isReadOnlyShellInspection(String(args.CommandLine || args.command || ''));
        if (!isRoCmd && (FILE_EDIT_TOOLS.has(toolName) || toolName === 'run_command' || DELEGATED_MUTATION_TOOLS.has(toolName))) {
          return {
            decision: 'deny',
            reason: `[AGY Studio Schedule Handover] This parent conversation was handed off to conversation://${targetToCid} with schedule retirement enabled. Do NOT execute mutating/remote commands here; call manage_task(Action="kill") on any active schedules and end your turn.`,
          };
        }
      }
    }

    // 0b. DISCUSS_PENDING Anti-Premature-Execution Gate (I10 fail-soft if transcript unreadable or TTL expired)
    if (handoffConvState?.pendingDiscussionGate?.active === true) {
      const createdAt = Number(handoffConvState.pendingDiscussionGate.createdAt || 0);
      const ttlExpired = createdAt > 0 && now - createdAt > CONSENT_TTL_MS;
      const turnInfo = countConversationUserTurnsFast(cid, payload, paths);
      if (!turnInfo.found || ttlExpired || turnInfo.count >= 2) {
        if (ttlExpired || turnInfo.count >= 2) {
          handoffConvState.pendingDiscussionGate = {
            ...handoffConvState.pendingDiscussionGate,
            active: false,
            clearedAt: now,
          };
          try {
            writeAtomicJson(stateFile, handoffConvState);
          } catch {}
        }
      } else if (FILE_EDIT_TOOLS.has(toolName) || DELEGATED_MUTATION_TOOLS.has(toolName)) {
        return {
          decision: 'deny',
          reason:
            '[AGY Studio Handoff Gate · DISCUSS_PENDING] The prior conversation ended with an unconfirmed proposal/options. Present a concise summary of the options and wait for explicit user confirmation before editing files or spawning subagents/tasks.',
        };
      } else if (toolName === 'run_command') {
        const cmd = String(args.CommandLine || args.command || '');
        if (!isReadOnlyShellInspection(cmd)) {
          return {
            decision: 'deny',
            reason:
              '[AGY Studio Handoff Gate · DISCUSS_PENDING] The prior conversation ended with an unconfirmed proposal/options. Only read-only ground-truth checks are allowed right now; wait for explicit user confirmation in chat before running mutating commands or launching jobs.',
          };
        }
      }
    }
  }

  if (FILE_EDIT_TOOLS.has(toolName)) {
    const rawPath = args.Path || args.TargetFile || args.path || args.file_path || '';
    if (!rawPath || typeof rawPath !== 'string') return { decision: 'allow' };
    const absTarget = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(rawCwd, rawPath);

    // Scratch / artifact files outside the repo are unconditionally zero-friction.
    if (payload?.artifactDirectoryPath && isInsideDirPath(absTarget, payload.artifactDirectoryPath)) {
      return { decision: 'allow' };
    }

    // Strictly resolve upward ONLY from the edited target's directory — NEVER fall back to `rawCwd`!
    // Write-time content sanitization (`appliesTo: ['file']`) is retired here and enforced strictly at the Git commit/push boundary.
    const loaded = findFastUpwardLocks(path.dirname(absTarget));
    if (!loaded) return { decision: 'allow' };

    const { locks: rawLocks, locksRoot, topLevel, mainRoot } = loaded;
    const validRoots = [topLevel, mainRoot, locksRoot].filter(Boolean);
    if (!validRoots.some((r) => isInsideDirPath(absTarget, r))) {
      return { decision: 'allow' };
    }

    const locks = normalizeLocksSchema(rawLocks);
    const lockedFiles = locks.lockedFiles;
    const convState = cid ? loadConvAnchorState(paths.pluginDataDir, cid).state : null;
    for (const entry of lockedFiles) {
      const lockRelRaw = typeof entry?.path === 'string' ? entry.path.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
      if (!lockRelRaw) continue;
      const cmpLock = CASE_INSENSITIVE_FS ? lockRelRaw.toLowerCase() : lockRelRaw;
      for (const rootCand of validRoots) {
        const rel = normalizeRelCompare(absTarget, rootCand);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
        if (rel === cmpLock || rel.startsWith(`${cmpLock}/`)) {
          const consentKey = `lockedFile:${cmpLock}`;
          if (convState && hasValidLockedFileConsent(convState, consentKey, now)) {
            return { decision: 'allow' };
          }
          const quote = String(entry.quote || 'Locked by repository .agents/locks.json').slice(0, 220);
          const src = entry.source ? ` (${String(entry.source).slice(0, 40)})` : '';
          return {
            decision: 'force_ask',
            reason: `[AGY Studio Lock Guard] File '${lockRelRaw}' is locked${src}: "${quote}"`,
          };
        }
      }
    }
    return { decision: 'allow' };
  }

  // Zero-subprocess fast path (<0.2ms pure fs walk; zero git spawn when `.agents/locks.json` is absent)
  const loaded = findFastUpwardLocks(rawCwd);
  if (!loaded) return { decision: 'allow' };
  const locks = normalizeLocksSchema(loaded.locks);

  if (toolName === 'run_command') {
    // Launcher-enforced repos (such as remote-cluster experiments) validate invariants at launcher time,
    // never via scope-blind PreToolUse shell regexes.
    const shellLocksMode = resolveProjectShellLocksMode(rawCwd, paths.stateDir);
    if (shellLocksMode === 'launcher') {
      return { decision: 'allow' };
    }

    const cmd = String(args.CommandLine || args.command || '');
    if (!cmd) return { decision: 'allow' };

    // 1. Parameter locks (`KEY=val` or `--kebab-key val` / `--kebab-key=val`)
    const paramLocks = locks.paramLocks;
    for (const p of paramLocks) {
      if (p?.scope && !matchesShellScope(p.scope, cmd)) continue;
      const key = typeof p?.key === 'string' ? p.key.trim() : '';
      const expected = p?.expected !== undefined && p?.expected !== null ? String(p.expected).trim() : '';
      if (!key || !expected || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(key)) continue;
      const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const kebab = key.toLowerCase().replace(/_/g, '-').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const envAssignRe = new RegExp(`(?:^|[\\s;"'&|])${escapedKey}=([^\\s;"'&|]+)`, 'g');
      const flagAssignRe = new RegExp(`(?:^|[\\s;"'])--${kebab}(?:=|\\s+)([^\\s;"'&|]+)`, 'gi');

      for (const re of [envAssignRe, flagAssignRe]) {
        let m = null;
        while ((m = re.exec(cmd)) !== null) {
          const actual = String(m[1] || '').replace(/^['"]|['"]$/g, '').trim();
          if (actual && actual !== expected) {
            const quote = String(p.quote || `${key} is locked to ${expected}`).slice(0, 220);
            const src = p.source ? ` (${String(p.source).slice(0, 40)})` : '';
            return {
              decision: 'force_ask',
              reason: `[AGY Studio Lock Guard] '${key}=${actual}' overrides locked value '${expected}'${src}: "${quote}"`,
            };
          }
        }
      }
    }

    // 2. Banned dead-end / Tombstone patterns (`appliesTo` includes `'shell'`) — strictly honoring `scope`!
    const bannedPatterns = locks.bannedPatterns;
    for (const b of bannedPatterns) {
      if (!b.appliesTo.includes('shell')) continue;
      if (!matchesShellScope(b.scope, cmd)) continue;
      if (!isSafeBoundedRegex(b?.pattern)) continue;
      try {
        const re = new RegExp(b.pattern, b.flags && /^[im]{0,2}$/.test(b.flags) ? b.flags : '');
        if (re.test(cmd)) {
          const quote = String(b.quote || 'Matches falsified tombstone pattern').slice(0, 220);
          const src = b.source ? ` (${String(b.source).slice(0, 40)})` : '';
          const reopen = b.reopenIf ? ` [reopen-if: ${String(b.reopenIf).slice(0, 100)}]` : '';
          return {
            decision: 'force_ask',
            reason: `[AGY Studio Tombstone Guard] Command hits locked dead-end '${b.id || b.pattern}'${src}: "${quote}"${reopen}`,
          };
        }
      } catch {}
    }
  }

  return { decision: 'allow' };
}

function loadConvAnchorState(pluginDataDir, cid) {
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
  return {
    stateFile,
    state: existing && typeof existing === 'object' ? { ...defaultState, ...existing } : defaultState,
  };
}

export function evaluateActionLoopPostToolUse(payload, opts = {}) {
  const paths = resolveAnchorPaths(opts);
  if (!isAnchorsEnabled(paths.prefsFile)) return {};
  const cid = getSafeCid(payload?.conversationId);
  if (!cid) return {};

  const toolName = String(payload?.toolCall?.name || '').toLowerCase();
  if (!toolName) return {};
  const args = payload?.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
  const outText = String(payload?.toolResult?.output || payload?.output || '');
  const exitMatch = outText.match(/Command exited with code (\d+)/);
  const exitCode = exitMatch ? parseInt(exitMatch[1], 10) : payload?.toolResult?.isError ? 1 : 0;
  const failed = exitCode !== 0 || Boolean(payload?.toolResult?.isError);

  const { stateFile, state } = loadConvAnchorState(paths.pluginDataDir, cid);
  if (!failed) {
    let dirty = false;
    if (state.loopCount > 0) {
      state.loopSig = '';
      state.loopCount = 0;
      dirty = true;
    }
    // 30-min deduplicated consent: if user approved a lockedFile edit and it succeeded,
    // cache consent for this `(cid, lockedFile)` so rapid follow-up edits do not re-prompt.
    if (FILE_EDIT_TOOLS.has(toolName)) {
      const rawPath = args.Path || args.TargetFile || args.path || args.file_path || '';
      const rawCwd = args.Cwd || args.cwd || payload?.cwd || process.cwd();
      if (rawPath && typeof rawPath === 'string') {
        const absTarget = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(rawCwd, rawPath);
        const loaded = findFastUpwardLocks(path.dirname(absTarget));
        if (loaded) {
          const validRoots = [loaded.topLevel, loaded.mainRoot, loaded.locksRoot].filter(Boolean);
          const { lockedFiles } = normalizeLocksSchema(loaded.locks);
          const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
          for (const entry of lockedFiles) {
            const lockRelRaw =
              typeof entry?.path === 'string' ? entry.path.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
            if (!lockRelRaw) continue;
            const cmpLock = CASE_INSENSITIVE_FS ? lockRelRaw.toLowerCase() : lockRelRaw;
            if (
              validRoots.some((rootCand) => {
                const rel = normalizeRelCompare(absTarget, rootCand);
                return rel && !rel.startsWith('..') && !path.isAbsolute(rel) && (rel === cmpLock || rel.startsWith(`${cmpLock}/`));
              })
            ) {
              if (!state.approvedLocks || typeof state.approvedLocks !== 'object') state.approvedLocks = {};
              state.approvedLocks[`lockedFile:${cmpLock}`] = now;
              dirty = true;
            }
          }
        }
      }
    }
    if (dirty) writeAtomicJson(stateFile, state);
    return {};
  }

  let targetKey = '';
  if (toolName === 'run_command') {
    const cmd = String(args.CommandLine || args.command || '').trim().replace(/\s+/g, ' ');
    targetKey = cmd.slice(0, 80);
  } else {
    targetKey = String(args.Path || args.TargetFile || args.path || '').trim();
  }
  if (!targetKey) return {};

  const sig = `${toolName}|${targetKey}|exit:${exitCode}`;
  if (state.loopSig === sig) {
    state.loopCount = (Number(state.loopCount) || 0) + 1;
  } else {
    state.loopSig = sig;
    state.loopCount = 1;
  }

  const escalated = new Set(Array.isArray(state.escalatedLoopSigs) ? state.escalatedLoopSigs : []);
  if (state.loopCount >= ACTION_LOOP_THRESHOLD && !escalated.has(sig)) {
    escalated.add(sig);
    state.escalatedLoopSigs = Array.from(escalated).slice(-32);
    const prefs = readJsonSafe(paths.prefsFile, {}) || {};
    if (prefs.opusGateMode !== 'off' && !isChildConversation(cid, payload, opts)) {
      const opusPropFile = path.join(paths.opusProposalsDir, `${cid}.json`);
      const existingProp = readJsonSafe(opusPropFile, null);
      if (!existingProp || existingProp.dismissed === true) {
        writeAtomicJson(opusPropFile, {
          id: `loop-${sha1Short(sig)}-${Date.now()}`,
          cid,
          kind: 'debug',
          trigger: 'action_loop',
          reason: `Repeated failure (${state.loopCount}x) on ${toolName}: ${targetKey.slice(0, 60)}`,
          diffHash: sha1Short(sig),
          ts: Date.now(),
          createdAt: Date.now(),
          dismissed: false,
        });
      }
    }
  }

  writeAtomicJson(stateFile, state);
  return {};
}

/**
 * UTF-8-safe incremental tail scanner counting `CHECKPOINT` steps in `transcript_full.jsonl`
 * so compaction generation `G` works even when `node:sqlite` is unavailable.
 * Never extracts heuristic proposals or reads model `thinking` content.
 */
export function scanTranscriptTailForCheckpoints(transcriptFullPath, { byteOffset = 0 } = {}) {
  if (!transcriptFullPath || !fs.existsSync(transcriptFullPath)) {
    return { nextByteOffset: 0, checkpointCount: 0 };
  }
  const st = fs.statSync(transcriptFullPath);
  let startOffset = Number(byteOffset) >= 0 ? Number(byteOffset) : 0;
  let skippedPrefix = false;
  if (st.size < startOffset) {
    startOffset = 0;
  }
  if (st.size === startOffset) {
    return { nextByteOffset: startOffset, checkpointCount: 0 };
  }
  if (st.size - startOffset > MAX_TAIL_READ_BYTES) {
    startOffset = st.size - MAX_TAIL_READ_BYTES;
    skippedPrefix = true;
  }

  const readLen = st.size - startOffset;
  const buf = Buffer.alloc(readLen);
  const fd = fs.openSync(transcriptFullPath, 'r');
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, buf, 0, readLen, startOffset);
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
  }
  if (bytesRead <= 0) {
    return { nextByteOffset: startOffset, checkpointCount: 0 };
  }

  const validSlice = buf.subarray(0, bytesRead);
  const lastNl = validSlice.lastIndexOf(0x0a);
  if (lastNl === -1) {
    return { nextByteOffset: startOffset, checkpointCount: 0 };
  }

  let sliceStart = 0;
  if (skippedPrefix) {
    const firstNl = validSlice.indexOf(0x0a);
    if (firstNl === -1 || firstNl >= lastNl) {
      return { nextByteOffset: startOffset + lastNl + 1, checkpointCount: 0 };
    }
    sliceStart = firstNl + 1;
  }

  const nextByteOffset = startOffset + lastNl + 1;
  const textChunk = validSlice.subarray(sliceStart, lastNl + 1).toString('utf8');
  const lines = textChunk.split('\n').filter(Boolean);

  let checkpointCount = 0;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && parsed.type === 'CHECKPOINT') {
        checkpointCount += 1;
      }
    } catch {}
  }

  return { nextByteOffset, checkpointCount };
}

export function readCompactionGenerationCount(cid, opts = {}) {
  const safeCid = getSafeCid(cid);
  if (!safeCid || !DatabaseSync) return 0;
  const { conversationsDir } = resolveAnchorPaths(opts);
  const dbPath = path.join(conversationsDir, `${safeCid}.db`);
  if (!fs.existsSync(dbPath)) return 0;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 40 });
    try {
      const row = db
        .prepare('SELECT COUNT(*) AS cnt FROM steps WHERE step_type = 23 AND status > 0 AND status <= 3')
        .get();
      return Number(row?.cnt || 0);
    } catch {
      const row = db.prepare('SELECT COUNT(*) AS cnt FROM steps WHERE step_type = 23').get();
      return Number(row?.cnt || 0);
    }
  } catch {
    return 0;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function parseProtoFields(buf) {
  const out = new Map();
  if (!buf) return out;
  const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf);
  let pos = 0;
  const len = bytes.length;
  const readVarint = () => {
    let result = 0;
    let shift = 0;
    while (pos < len) {
      const b = bytes[pos++];
      result += (b & 0x7f) * Math.pow(2, shift);
      if ((b & 0x80) === 0) return result;
      shift += 7;
      if (shift > 53) {
        while (pos < len && (bytes[pos++] & 0x80) !== 0) {}
        return result;
      }
    }
    return result;
  };
  while (pos < len) {
    const tag = readVarint();
    if (!tag) break;
    const fieldNo = Math.floor(tag / 8);
    const wireType = tag & 7;
    if (wireType === 0) {
      out.set(fieldNo, readVarint());
    } else if (wireType === 1) {
      if (pos + 8 > len) break;
      pos += 8;
    } else if (wireType === 2) {
      const subLen = readVarint();
      if (subLen < 0 || pos + subLen > len) break;
      out.set(fieldNo, bytes.subarray(pos, pos + subLen));
      pos += subLen;
    } else if (wireType === 5) {
      if (pos + 4 > len) break;
      pos += 4;
    } else {
      break;
    }
  }
  return out;
}

export function isChildConversation(cid, payload = null, opts = {}) {
  const safeCid = getSafeCid(cid);
  if (!safeCid) return false;
  if (payload && typeof payload === 'object') {
    if (payload.isSubagent === true) return true;
    const rawParent = String(payload.parentConversationId || payload.parent_conversation_id || '').trim();
    if (rawParent && rawParent !== safeCid) return true;
  }
  if (!DatabaseSync) return false;
  const { conversationsDir } = resolveAnchorPaths(opts);
  const dbPath = path.join(conversationsDir, `${safeCid}.db`);
  if (!fs.existsSync(dbPath)) return false;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 30 });
    const row = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
    if (!row?.data) return false;
    const meta = parseProtoFields(row.data);
    const parentVal = meta.get(5);
    const rootVal = meta.get(6);
    const parentId = parentVal instanceof Uint8Array ? Buffer.from(parentVal).toString('utf8').trim() : '';
    const rootId = rootVal instanceof Uint8Array ? Buffer.from(rootVal).toString('utf8').trim() : '';
    return Boolean(parentId || (rootId && rootId !== safeCid));
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function resolveRootCidForCharter(cid, stateDir) {
  const safeCid = getSafeCid(cid);
  if (!safeCid || !stateDir) return safeCid;
  const lineage = readJsonSafe(path.join(stateDir, 'handoff-lineage.json'), null);
  const byTo = lineage?.byTo && typeof lineage.byTo === 'object' ? lineage.byTo : null;
  if (!byTo) return safeCid;
  let cursor = safeCid;
  const visited = new Set([safeCid]);
  for (let depth = 0; depth < 16; depth += 1) {
    const parentCid = getSafeCid(byTo[cursor]?.fromCid);
    if (!parentCid || visited.has(parentCid)) break;
    visited.add(parentCid);
    cursor = parentCid;
  }
  return cursor;
}

function buildIncrementalCharterSyncMessage(charter) {
  const rev = Number(charter.revision) || 0;
  const dismissed = new Set(Array.isArray(charter.dismissedIds) ? charter.dismissedIds : []);
  const cleanLine = (raw, maxLen = 160) =>
    redactSensitiveText(String(raw || ''))
      .replace(/[\x00-\x1F\x7F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen);

  const lines = [`[AGY Studio Live Lineage Charter Update · rev ${rev}]`];
  if (charter.lastUserEditSummary) {
    lines.push(`Recent Edit: ${cleanLine(charter.lastUserEditSummary, 180)}`);
  }
  const ds = charter.derivedSummary && typeof charter.derivedSummary === 'object' ? charter.derivedSummary : null;
  const goal = cleanLine(charter.userGoalOverride || ds?.goal || charter.rootUserGoal || '', 260);
  if (goal) lines.push(`Goal: ${goal}`);
  if (charter.phaseOverride) {
    lines.push(`Phase: ${cleanLine(charter.phaseOverride, 40)}`);
  }

  const msGlyph = { done: '✓', active: '▶', pending: '○' };
  const storedList = Array.isArray(charter.milestones) ? charter.milestones : [];
  const storedById = new Map();
  const userCustomMs = [];
  for (const m of storedList) {
    if (!m || !m.id || dismissed.has(m.id)) continue;
    storedById.set(m.id, m);
    if (m.source === 'user') userCustomMs.push(m);
  }
  const baseMs =
    Array.isArray(ds?.milestones) && ds.milestones.length > 0 ? ds.milestones : storedList;
  const msItems = [];
  const seenMsIds = new Set();
  for (const m of baseMs) {
    if (!m || !m.id || dismissed.has(m.id) || seenMsIds.has(m.id) || !m.text) continue;
    seenMsIds.add(m.id);
    const override = storedById.get(m.id);
    msItems.push(override ? { ...m, status: override.status || m.status } : m);
  }
  for (const u of userCustomMs) {
    if (seenMsIds.has(u.id) || !u.text) continue;
    seenMsIds.add(u.id);
    msItems.push(u);
  }
  const recentMs = msItems.slice(-12);
  if (recentMs.length > 0) {
    lines.push('Execution Path:');
    for (const m of recentMs) {
      const stagePrefix = m.stage ? `[${cleanLine(m.stage, 16)}] ` : '';
      lines.push(`- [${msGlyph[m.status] || '○'}] ${stagePrefix}${cleanLine(m.text, 120)}`);
    }
  }

  const guardItems = [];
  const seenGuard = new Set();
  const pushGuard = (id, text, altId = '') => {
    const clean = cleanLine(text, 160);
    if (!id || !clean || dismissed.has(id) || (altId && dismissed.has(altId))) return;
    const key = clean.toLowerCase();
    if (seenGuard.has(key)) return;
    seenGuard.add(key);
    guardItems.push(clean);
  };
  for (const g of Array.isArray(charter.userGuardrails) ? charter.userGuardrails : []) {
    pushGuard(g?.id, g?.rule);
  }
  const guardrailIds = ds?.guardrailIds && typeof ds.guardrailIds === 'object' ? ds.guardrailIds : null;
  if (Array.isArray(ds?.guardrails)) {
    for (const raw of ds.guardrails) {
      const clean = cleanLine(raw, 140);
      if (!clean) continue;
      const stableId =
        guardrailIds?.[clean] ||
        guardrailIds?.[raw] ||
        `${CHARTER_ID_PREFIXES.distilledGuardrail}${sha1Short(clean)}`;
      const legacyInvId = `${CHARTER_ID_PREFIXES.legacyInvariant}${sha1Short(raw)}`;
      pushGuard(stableId, clean, legacyInvId);
    }
  } else {
    for (const inv of Array.isArray(ds?.activeInvariants) ? ds.activeInvariants : []) {
      const clean = cleanLine(inv, 160);
      if (!clean) continue;
      pushGuard(`${CHARTER_ID_PREFIXES.legacyInvariant}${sha1Short(inv)}`, clean);
    }
    for (const g of Array.isArray(charter.guardrails) ? charter.guardrails : []) {
      pushGuard(`${CHARTER_ID_PREFIXES.autoGuardrail}${g?.hopCid}#${g?.stepIdx}`, g?.rule);
    }
  }
  if (guardItems.length > 0) {
    lines.push('Active Guardrails:');
    for (const rule of guardItems.slice(0, 8)) lines.push(`- ${rule}`);
  }

  const tombItems = [];
  const seenTomb = new Set();
  const pushTomb = (id, text) => {
    const clean = cleanLine(text, 160);
    if (!id || !clean || dismissed.has(id)) return;
    const key = clean.toLowerCase();
    if (seenTomb.has(key)) return;
    seenTomb.add(key);
    tombItems.push(clean);
  };
  for (const t of Array.isArray(charter.userTombstones) ? charter.userTombstones : []) {
    pushTomb(t?.id, t?.text);
  }
  const tombstoneIds = ds?.tombstoneIds && typeof ds.tombstoneIds === 'object' ? ds.tombstoneIds : null;
  const dsTombstones = Array.isArray(ds?.tombstones) ? ds.tombstones : [];
  for (const raw of dsTombstones) {
    const clean = cleanLine(raw, 140);
    if (!clean) continue;
    const stableId =
      tombstoneIds?.[clean] ||
      tombstoneIds?.[raw] ||
      `${CHARTER_ID_PREFIXES.distilledTombstone}${sha1Short(clean)}`;
    pushTomb(stableId, clean);
  }
  if (dsTombstones.length === 0) {
    for (const d of Array.isArray(charter.decisions) ? charter.decisions : []) {
      if (d?.supersededBy) {
        pushTomb(
          `${CHARTER_ID_PREFIXES.supersededDecision}${d.hopCid}#${d.stepIdx}`,
          `${d.userVerdict} (superseded by ${d.supersededBy})`
        );
      }
    }
  }
  if (tombItems.length > 0) {
    lines.push('Falsified Dead-Ends (Do NOT Repeat):');
    for (const tomb of tombItems.slice(0, 6)) lines.push(`- ${tomb}`);
  }

  lines.push('Follow these user-updated charter rules and execution order over any earlier conflicting context.');
  const msg = lines.join('\n');
  return msg.length > 1800 ? `${msg.slice(0, 1797)}...` : msg;
}

export function evaluatePreInvocationCharterSync(payload, opts = {}) {
  const paths = resolveAnchorPaths(opts);
  if (!isAnchorsEnabled(paths.prefsFile)) return {};

  const cid = getSafeCid(payload?.conversationId);
  if (!cid || isChildConversation(cid, payload, opts)) return {};

  const rootCid = resolveRootCidForCharter(cid, paths.stateDir);
  if (!rootCid) return {};

  const charterFile = path.join(paths.stateDir, 'lineage-charter', `${rootCid}.json`);
  const charter = readJsonSafe(charterFile, null);
  const rev = Number(charter?.revision || 0);
  if (!charter || typeof charter !== 'object' || rev <= 0) return {};

  const { stateFile, state } = loadConvAnchorState(paths.pluginDataDir, cid);
  if (Number(state.injectedCharterRevision || 0) >= rev) return {};

  const msg = buildIncrementalCharterSyncMessage(charter);
  if (!msg) return {};

  state.injectedCharterRevision = rev;
  writeAtomicJson(stateFile, state);
  return {
    injectSteps: [{ systemMessage: { systemMessage: msg } }],
  };
}

export function evaluateStopBoundary(payload, opts = {}) {
  const paths = resolveAnchorPaths(opts);
  if (!isAnchorsEnabled(paths.prefsFile)) return {};

  const cid = getSafeCid(payload?.conversationId);
  if (!cid) return {};
  if (isChildConversation(cid, payload, opts)) return {};

  const { stateFile, state } = loadConvAnchorState(paths.pluginDataDir, cid);

  // 1. Incrementally count CHECKPOINT entries from `transcript_full.jsonl` (fallback when sqlite unavailable)
  let transcriptFullPath = '';
  if (typeof payload?.transcriptPath === 'string' && payload.transcriptPath.trim()) {
    const sibling = path.join(path.dirname(payload.transcriptPath.trim()), 'transcript_full.jsonl');
    if (fs.existsSync(sibling)) transcriptFullPath = sibling;
    else if (fs.existsSync(payload.transcriptPath.trim())) transcriptFullPath = payload.transcriptPath.trim();
  }
  if (!transcriptFullPath) {
    const fallback = path.join(paths.brainDir, cid, '.system_generated', 'logs', 'transcript_full.jsonl');
    if (fs.existsSync(fallback)) transcriptFullPath = fallback;
  }

  if (transcriptFullPath) {
    const prevByteOffset = Number(state.byteOffset) || 0;
    const scanRes = scanTranscriptTailForCheckpoints(transcriptFullPath, { byteOffset: prevByteOffset });
    state.byteOffset = scanRes.nextByteOffset;
    if (scanRes.nextByteOffset < prevByteOffset) {
      state.transcriptCheckpoints = scanRes.checkpointCount;
    } else {
      state.transcriptCheckpoints = (Number(state.transcriptCheckpoints) || 0) + scanRes.checkpointCount;
    }
  }

  // 2. Compaction generation `G >= 3` zero-model-token inline user notice
  const sqlGen = readCompactionGenerationCount(cid, opts);
  const compactionGen = Math.max(sqlGen, Number(state.transcriptCheckpoints) || 0);
  let out = {};
  if (compactionGen >= 3 && (Number(state.lastNudgedCompactionGen) || 0) < compactionGen) {
    state.lastNudgedCompactionGen = compactionGen;
    const zh = isZhUiConfigured(paths, opts);
    out = {
      systemMessage: '',
      metadata: {
        user_markdown: zh
          ? `💡 **AGY Studio**: 当前会话已完成 **G=${compactionGen}** 次上下文压缩。可点击底栏 **G${compactionGen}** 状态胶囊一键打包当前进展与 Git 快照，无缝交接至全新会话。`
          : `💡 **AGY Studio**: This chat has reached **G=${compactionGen}** compactions. Click the **G${compactionGen}** dock pill to package progress & Git snapshot into a fresh chat cleanly.`,
      },
    };
  }

  writeAtomicJson(stateFile, state);
  return out;
}

export function runAnchorGuardCli(opts = {}) {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8').trim();
    const payload = raw ? JSON.parse(raw) : {};
    const ev = String(payload?.hookEventName || '');
    if (ev === 'PreToolUse' || (!ev && payload?.toolCall)) {
      process.stdout.write(`${JSON.stringify(evaluateLocksPreToolUse(payload, opts))}\n`);
      return;
    }
    if (ev === 'PostToolUse') {
      process.stdout.write(`${JSON.stringify(evaluateActionLoopPostToolUse(payload, opts))}\n`);
      return;
    }
    if (ev === 'PreInvocation') {
      process.stdout.write(`${JSON.stringify(evaluatePreInvocationCharterSync(payload, opts))}\n`);
      return;
    }
    if (ev === 'Stop') {
      process.stdout.write(`${JSON.stringify(evaluateStopBoundary(payload, opts))}\n`);
      return;
    }
    process.stdout.write('{}\n');
  } catch {
    const isPre = raw.includes('PreToolUse') || raw.includes('"toolCall"');
    process.stdout.write(`${JSON.stringify(isPre ? { decision: 'allow' } : {})}\n`);
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  const norm = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
  const canon = (p) => {
    try {
      return norm(realpathNative(p));
    } catch {
      return norm(path.resolve(p));
    }
  };
  try {
    return canon(fileURLToPath(import.meta.url)) === canon(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
})();

if (isMain) {
  runAnchorGuardCli();
}
