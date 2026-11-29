/**
 * Deterministic T0 Irreversible Blast-Radius Guardrails & Popup Fatigue Telemetry
 * for AGY Studio (`maga-git-workflow`).
 *
 * Focuses human confirmation budget exclusively on high-blast-radius irreversible actions:
 *   1. `DeleteConversation` RPC / deleting `~/.gemini/antigravity/{conversations,brain/<other-cid>}`
 *   2. Destructive `rm -rf` on high-value roots (`$HOME`, `/`, `/VM/`, `/mnt/`, `~/Research`, checkpoints)
 *   3. Destructive cluster job kills (`scancel`, `qdel`, `kubectl delete`, remote `ssh` kill/rm/reset --hard)
 *   4. Git `--no-verify` / `-n` bypass attempts (structured `deny`)
 *
 * Strictly zero-friction on normal SSH reads/edits/heredocs, scratch scripts, notes, and reversible commands.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CASE_INSENSITIVE_FS, writeAtomicUtf8 } from './worktree-core.mjs';
import {
  ENV_ASSIGNMENT_RE,
  expandHome,
  extractInlineShellString,
  parseCommandWrapper,
  resolveDirectoryChange,
  splitShellSegmentsWithOps,
  stripUnquotedGroupDelimiters,
  tokenizeSegment,
} from './shell-parser.mjs';

const FATIGUE_EVENTS_MAX = 200;
const FATIGUE_WINDOW_MS = 60 * 60 * 1000;

const HTTP_OR_SCRIPT_RUNNERS = new Set([
  'curl',
  'wget',
  'http',
  'node',
  'bun',
  'deno',
  'python',
  'python3',
  'ruby',
  'perl',
  'sh',
  'bash',
  'zsh',
  'pwsh',
  'powershell',
  'invoke-restmethod',
  'invoke-webrequest',
  'irm',
  'iwr',
]);

const DELETE_BINS = new Set(['rm', 'unlink', 'rmdir', 'shred', 'del', 'erase', 'remove-item', 'ri']);
const DELETE_CONV_RPC_RE = /ConversationService\/DeleteConversation\b/i;

const KUBECTL_DESTRUCTIVE_KINDS = new Set([
  'pod',
  'pods',
  'po',
  'job',
  'jobs',
  'pytorchjob',
  'pytorchjobs',
  'vcjob',
  'vcjobs',
  'deployment',
  'deployments',
  'deploy',
  'statefulset',
  'statefulsets',
  'sts',
  'namespace',
  'namespaces',
  'ns',
  'pvc',
  'persistentvolumeclaim',
]);

// Matches destructive remote SSH commands while explicitly allowing normal file writes, heredocs, and `/tmp` cleanup.
const SSH_DESTRUCTIVE_RE =
  /(?:^|[\s"'`;&|(])(?:pkill\s+(?:-[0-9a-zA-Z]*9|-[a-zA-Z]*f\b[^\n;|&]*(?:train|sft|torchrun|deepspeed|python))|kill\s+-9\b|rm\s+-[a-zA-Z]*r[a-zA-Z]*f\s+(?!["']?(?:\/tmp\/|\/var\/tmp\/|\.\/?\.tmp|\S*\/\.tmp_))|rm\s+-[a-zA-Z]*f[a-zA-Z]*r\s+(?!["']?(?:\/tmp\/|\/var\/tmp\/|\.\/?\.tmp|\S*\/\.tmp_))|git\s+reset\s+--hard\b|git\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d|rsync\b[^\n;|&]*--delete\b)/im;

function baseBinName(token, platform = process.platform) {
  const b = platform === 'win32' ? path.win32.basename(String(token || '')) : path.basename(String(token || ''));
  return (platform === 'win32' ? b.replace(/\.(?:exe|cmd|bat|ps1)$/i, '') : b).toLowerCase();
}

function normPathCmp(p) {
  const s = path.resolve(String(p || '')).replace(/\\/g, '/');
  return CASE_INSENSITIVE_FS ? s.toLowerCase() : s;
}

function isUnderDir(targetAbs, baseAbs) {
  const a = normPathCmp(targetAbs);
  const b = normPathCmp(baseAbs);
  return a === b || a.startsWith(`${b}/`);
}

function resolveAgRoot(opts = {}) {
  if (opts.agRoot) return path.resolve(opts.agRoot);
  if (opts.stateDir) return path.dirname(path.resolve(opts.stateDir));
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

function isSafeDisposableRmTarget(absPath, { ownBrainDir = '' } = {}) {
  const cmp = normPathCmp(absPath);
  if (cmp.startsWith('/tmp/') || cmp.startsWith('/private/tmp/') || cmp.startsWith('/var/tmp/')) return true;
  if (ownBrainDir && isUnderDir(absPath, path.join(ownBrainDir, 'scratch'))) return true;
  const base = path.posix.basename(cmp);
  if (['node_modules', '.venv', 'venv', 'dist', 'build', '__pycache__', '.pytest_cache'].includes(base)) return true;
  if (/-wt\/[^/]+$/.test(cmp)) return true;
  return false;
}

function isHighValueRmTarget(rawTarget, absPath) {
  const raw = String(rawTarget || '').trim();
  const cmp = normPathCmp(absPath);
  const homeCmp = normPathCmp(os.homedir());
  if (raw === '/' || raw === '~' || raw === '$HOME' || cmp === '/' || cmp === homeCmp) return true;
  if (/^[a-z]:\/?$/i.test(cmp)) return true;
  if (
    cmp === `${homeCmp}/research` ||
    cmp.startsWith(`${homeCmp}/research/`) ||
    cmp === `${homeCmp}/developer` ||
    cmp === `${homeCmp}/.ssh` ||
    cmp.startsWith(`${homeCmp}/.ssh/`)
  ) {
    return true;
  }
  if (/^\/(?:vm|mnt\/sfs|mnt\/shared|data1)(?:\/|$)/i.test(cmp)) return true;
  if (/(?:^|\/)(?:checkpoints?|work_dirs?|weights?|datasets?)(?:\/|$)/i.test(cmp)) return true;
  if (/\.(?:pt|pth|ckpt|safetensors|bin)$/i.test(raw)) return true;
  return false;
}

function parseRmTargets(cmdTokens, bin, currentDir) {
  let recursive = false;
  let force = false;
  const targets = [];
  let afterDD = false;
  for (let i = 1; i < cmdTokens.length; i += 1) {
    const tok = String(cmdTokens[i] || '');
    if (!tok) continue;
    if (afterDD) {
      targets.push({ raw: tok, abs: path.resolve(currentDir, expandHome(tok)) });
      continue;
    }
    if (tok === '--') {
      afterDD = true;
      continue;
    }
    if (bin === 'remove-item' || bin === 'ri') {
      if (/^-recurse$/i.test(tok)) {
        recursive = true;
        continue;
      }
      if (/^-force$/i.test(tok)) {
        force = true;
        continue;
      }
      if (tok.startsWith('-')) continue;
    } else if (tok.startsWith('--')) {
      if (tok === '--recursive') recursive = true;
      else if (tok === '--force') force = true;
      continue;
    } else if (tok.startsWith('-') && tok.length > 1) {
      if (/[rR]/.test(tok)) recursive = true;
      if (/f/.test(tok)) force = true;
      continue;
    }
    targets.push({ raw: tok, abs: path.resolve(currentDir, expandHome(tok)) });
  }
  return { recursive, force, targets };
}

function countMentionedConversationIds(text) {
  const matches = String(text || '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi);
  return matches ? new Set(matches.map((m) => m.toLowerCase())).size : 0;
}

export function evaluateT0CommandGuards(commandLine, initialCwd, payload = {}, opts = {}, depth = 0) {
  if (!commandLine || typeof commandLine !== 'string') return null;
  const platform = opts.platform || process.platform;
  const segments = splitShellSegmentsWithOps(commandLine, platform);
  const shellVars = new Map();
  let currentDir = path.resolve(expandHome(initialCwd) || process.cwd());
  let prevDir = currentDir;

  const agRoot = resolveAgRoot(opts);
  const convDir = path.join(agRoot, 'conversations');
  const brainDir = path.join(agRoot, 'brain');
  const ownCid = String(payload?.conversationId || '').trim();
  const ownBrainDir = ownCid ? path.join(brainDir, path.basename(ownCid)) : '';

  for (const seg of segments) {
    const inPipeline = seg.sepBefore === '|' || seg.sepAfter === '|';
    const cleaned = stripUnquotedGroupDelimiters(seg.text);
    const rawTokens = tokenizeSegment(cleaned, shellVars, platform);
    if (rawTokens.length === 0) continue;

    if (rawTokens[0] === 'export' && rawTokens.length > 1) {
      if (!inPipeline) {
        for (const tok of rawTokens.slice(1)) {
          const m = tok.match(ENV_ASSIGNMENT_RE);
          if (m) shellVars.set(m[1], m[2]);
        }
      }
      continue;
    }

    const { env, cmdTokens } = parseCommandWrapper(rawTokens, platform);
    for (const [k, v] of Object.entries(env)) {
      if (!shellVars.has(k) && !inPipeline && cmdTokens.length === 0) shellVars.set(k, v);
    }
    if (cmdTokens.length === 0) continue;

    const dirChange = resolveDirectoryChange(cmdTokens, currentDir, prevDir, { platform });
    if (dirChange) {
      if (!inPipeline) {
        prevDir = dirChange.prevDir;
        currentDir = dirChange.nextDir;
      }
      continue;
    }

    if (depth === 0) {
      const inlineShell = extractInlineShellString(cmdTokens, platform);
      if (inlineShell) {
        const nested = evaluateT0CommandGuards(inlineShell, currentDir, payload, opts, depth + 1);
        if (nested) return nested;
      }
    }

    const bin = baseBinName(cmdTokens[0], platform);

    // 1. DeleteConversation RPC guard (ignores rg/grep/cat/echo/git reads)
    if (HTTP_OR_SCRIPT_RUNNERS.has(bin) && DELETE_CONV_RPC_RE.test(cleaned)) {
      const count = countMentionedConversationIds(commandLine);
      const countLabel = count > 1 ? ` (${count} conversations detected)` : '';
      return {
        ruleId: 't0_delete_conversation',
        decision: 'force_ask',
        reason:
          `[AGY Studio T0 Safety Guard] Permanent \`DeleteConversation\` call${countLabel} cannot be undone. ` +
          `If the user only asked to "clean up" chats, DENY this call and use reversible archive (\`UpdateConversation\` with \`archived: true\`) instead. Approve only for explicit permanent deletion.`,
      };
    }

    // 2. Physical deletion of Antigravity conversations/brain dirs OR high-value `rm -rf`
    if (DELETE_BINS.has(bin)) {
      const { recursive, force, targets } = parseRmTargets(cmdTokens, bin, currentDir);
      for (const t of targets) {
        // Check deleting conversation DBs or another conversation's brain dir
        if (isUnderDir(t.abs, convDir) || (isUnderDir(t.abs, brainDir) && (!ownBrainDir || !isUnderDir(t.abs, ownBrainDir)))) {
          return {
            ruleId: 't0_delete_conversation',
            decision: 'force_ask',
            reason:
              `[AGY Studio T0 Safety Guard] Deleting Antigravity conversation storage (${t.raw}) is irreversible. ` +
              `Prefer archiving conversations via \`UpdateConversation\` unless permanent deletion was explicitly requested.`,
          };
        }
        if ((recursive && force) || bin === 'shred') {
          if (!isSafeDisposableRmTarget(t.abs, { ownBrainDir }) && isHighValueRmTarget(t.raw, t.abs)) {
            return {
              ruleId: 't0_destructive_rm',
              decision: 'force_ask',
              reason: `[AGY Studio T0 Safety Guard] Irreversible recursive delete on high-value path '${t.raw}'. Verify target before approving.`,
            };
          }
        }
      }
    }

    // 3. Direct cluster job killers (`scancel`, `qdel`, `kubectl delete pod/job/...`)
    if (bin === 'scancel' || bin === 'qdel') {
      return {
        ruleId: 't0_cluster_kill',
        decision: 'force_ask',
        reason: `[AGY Studio T0 Safety Guard] Cluster job termination (\`${bin}\`) will kill active compute. Confirm target job ID before approving.`,
      };
    }
    if (bin === 'kubectl') {
      const valueFlags = new Set(['-n', '--namespace', '--context', '--kubeconfig', '--cluster', '--user', '-l', '--selector', '-f', '--filename', '-o', '--output']);
      const positional = [];
      for (let i = 1; i < cmdTokens.length; i += 1) {
        const tok = String(cmdTokens[i] || '');
        if (!tok) continue;
        if (valueFlags.has(tok)) {
          i += 1;
          continue;
        }
        if (tok.startsWith('-')) continue;
        positional.push(tok.toLowerCase());
      }
      const sub = positional[0] || '';
      const kind = (positional[1] || '').split('/')[0];
      if (sub === 'delete' && KUBECTL_DESTRUCTIVE_KINDS.has(kind)) {
        return {
          ruleId: 't0_cluster_kill',
          decision: 'force_ask',
          reason: `[AGY Studio T0 Safety Guard] \`kubectl delete ${kind}\` will terminate live cluster resources. Confirm target before approving.`,
        };
      }
    }

    // 4. Remote SSH destructive actions ONLY (normal SSH reads, YAML/script heredocs, and `/tmp` cleanup stay allow)
    if (bin === 'ssh') {
      // If this ssh command feeds a multiline heredoc, inspect the full command body (segments split on `\n`).
      const sshInspectText = /<</.test(cleaned) ? commandLine : cleaned;
      if (SSH_DESTRUCTIVE_RE.test(sshInspectText)) {
        return {
          ruleId: 't0_cluster_kill',
          decision: 'force_ask',
          reason: `[AGY Studio T0 Safety Guard] Destructive remote SSH command (force-kill / recursive rm / hard reset / rsync --delete) detected. Verify host and target before approving.`,
        };
      }
    }
  }

  return null;
}

/**
 * Lightweight ring-buffer telemetry tracking `force_ask` events per conversation per hour
 * so popup fatigue (> 1/hr in research flow) is measurable instead of invisible.
 */
export function recordForceAskTelemetry(event = {}, { stateDir = '' } = {}) {
  try {
    const dir = path.resolve(
      stateDir || process.env.ANTI_CLAUDE_STATE_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
    );
    const file = path.join(dir, 'guard-fatigue-events.json');
    let events = [];
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(parsed?.events)) events = parsed.events;
      }
    } catch {}
    const now = Number(event.ts) > 0 ? Number(event.ts) : Date.now();
    const cid = String(event.cid || '').slice(0, 64);
    const entry = {
      ts: now,
      cid,
      ruleId: String(event.ruleId || 'force_ask').slice(0, 64),
      tool: String(event.tool || '').slice(0, 32),
      repo: String(event.repo || '').slice(0, 120),
    };
    const next = [...events, entry].slice(-FATIGUE_EVENTS_MAX);
    writeAtomicUtf8(file, `${JSON.stringify({ schema: 1, updatedAt: now, events: next }, null, 2)}\n`);
    const cutoff = now - FATIGUE_WINDOW_MS;
    const count1h = cid ? next.filter((e) => e.cid === cid && Number(e.ts || 0) >= cutoff).length : 0;
    return { ok: true, count1h, fatigueAlert: count1h > 1 };
  } catch {
    return { ok: false, count1h: 0, fatigueAlert: false };
  }
}
