/**
 * Domain-Agnostic Local-Only Counterfactual Policy Replay Engine (`governance-replay.mjs`).
 * Evaluates historical conversation tool calls against candidate vs current governance policies
 * in memory with ZERO disk writes/telemetry side effects and strict I12 CoT/prose isolation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CASE_INSENSITIVE_FS,
  SAFE_CID_RE,
  getRealPathPreserveCase,
  normalizePolicyKey,
} from './worktree-core.mjs';
import { inferRepoProfileFromMode } from './repo-profile.mjs';
import {
  evaluateHookPayloadDetailed,
  readWorkflowPolicy,
  resolveGitContext,
} from '../hooks/git-guard.mjs';
import { parseCommandWrapper, tokenizeSegment } from './shell-parser.mjs';

const REPLAY_TOOL_NAMES = new Set([
  'run_command',
  'write_file',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

const MAX_SCAN_TAIL_BYTES = 512 * 1024;
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
const MAX_REPLAY_EVENTS = 500;
const MAX_SAMPLE_CITATIONS = 8;

const SECRET_PATTERNS = [
  /\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{24,})\b/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /(\b(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_KEY|PASSWORD|PASSWD|TOKEN|SECRET)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi,
  /(https?:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
];
const RFC1918_RE = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/g;

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function redactReplaySnippet(raw, { homeDir = os.homedir(), maxLen = 180 } = {}) {
  let out = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  if (!out) return '';
  out = out
    .replace(SECRET_PATTERNS[0], '[REDACTED]')
    .replace(SECRET_PATTERNS[1], '[REDACTED]')
    .replace(SECRET_PATTERNS[2], '[REDACTED]')
    .replace(SECRET_PATTERNS[3], '[REDACTED]')
    .replace(SECRET_PATTERNS[4], '$1[REDACTED]')
    .replace(SECRET_PATTERNS[5], '$1[REDACTED]')
    .replace(SECRET_PATTERNS[6], '$1[REDACTED]$3')
    .replace(RFC1918_RE, '[PRIVATE_IP]');

  if (homeDir) {
    const cleanHome = String(homeDir).replace(/\/+$/, '');
    const variants = Array.from(new Set([cleanHome, cleanHome.replace(/\\/g, '/')].filter(Boolean)));
    for (const v of variants) {
      const re = new RegExp(escapeRegex(v), CASE_INSENSITIVE_FS ? 'gi' : 'g');
      out = out.replace(re, '~');
    }
  }
  return out.length > maxLen ? `${out.slice(0, Math.max(0, maxLen - 1))}…` : out;
}

function normalizeComparePath(rawPath, platform = process.platform) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  const resolved = path.isAbsolute(s) ? getRealPathPreserveCase(s) : s;
  const slash = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  const caseFold = platform === 'darwin' || platform === 'win32' || /^[A-Za-z]:\//.test(slash);
  return caseFold ? slash.toLowerCase() : slash;
}

function isInsideCompare(baseNorm, candNorm) {
  if (!baseNorm || !candNorm) return false;
  return candNorm === baseNorm || candNorm.startsWith(`${baseNorm}/`);
}

function readTailUtf8Safe(filePath, maxBytes) {
  let st;
  try {
    st = fs.statSync(filePath);
  } catch {
    return { exists: false, mtimeMs: 0, text: '', truncated: false };
  }
  if (!st.isFile() || st.size === 0) {
    return { exists: true, mtimeMs: Math.floor(st.mtimeMs), text: '', truncated: false };
  }
  try {
    const truncated = st.size > maxBytes;
    const readSize = truncated ? maxBytes : st.size;
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(filePath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, readSize, st.size - readSize);
    } finally {
      fs.closeSync(fd);
    }
    const text = buf.subarray(0, bytesRead).toString('utf8');
    return { exists: true, mtimeMs: Math.floor(st.mtimeMs), text, truncated };
  } catch {
    return { exists: false, mtimeMs: 0, text: '', truncated: false };
  }
}

function pickTranscriptFile(convBrainDir) {
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    const p = path.join(convBrainDir, '.system_generated', 'logs', name);
    try {
      const st = fs.statSync(p);
      if (st.isFile() && st.size > 0) return { path: p, mtimeMs: Math.floor(st.mtimeMs) };
    } catch {}
  }
  return null;
}

export function normalizeReplayScanText(text, caseInsensitive = CASE_INSENSITIVE_FS) {
  // Raw JSONL escapes Windows backslashes as `\\`; collapse `\\` before `\` so needles match.
  const slashed = String(text || '').replace(/\\\\/g, '/').replace(/\\/g, '/');
  return caseInsensitive ? slashed.toLowerCase() : slashed;
}

export function discoverProjectTranscripts(
  targetDir,
  { brainDir = '', stateDir = '', convWtDir = '', maxSessions = 12, maxScanDirs = 40, cids = [] } = {}
) {
  const effectiveStateDir = path.resolve(
    stateDir || process.env.ANTI_CLAUDE_STATE_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
  );
  const effectiveBrainDir = path.resolve(
    brainDir || process.env.ANTI_CLAUDE_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'brain')
  );
  const effectiveConvWtDir = path.resolve(convWtDir || path.join(effectiveStateDir, 'conv-worktrees'));

  const resolvedTarget = getRealPathPreserveCase(path.resolve(targetDir || process.cwd()));
  const targetNorm = normalizeComparePath(resolvedTarget);
  const rawTargetNorm = normalizeComparePath(path.resolve(targetDir || process.cwd()));

  const foundByCid = new Map();
  const addTranscript = (cid, source) => {
    const cleanCid = String(cid || '').trim();
    if (!SAFE_CID_RE.test(cleanCid) || foundByCid.has(cleanCid)) return;
    const hit = pickTranscriptFile(path.join(effectiveBrainDir, cleanCid));
    if (hit) {
      foundByCid.set(cleanCid, { cid: cleanCid, path: hit.path, mtimeMs: hit.mtimeMs, source });
    }
  };

  // Priority 1: explicit cids
  if (Array.isArray(cids)) {
    for (const cid of cids) addTranscript(cid, 'explicit');
  }

  // Priority 2: conv-worktrees attribution records
  try {
    if (fs.existsSync(effectiveConvWtDir)) {
      for (const name of fs.readdirSync(effectiveConvWtDir)) {
        if (!name.endsWith('.json')) continue;
        try {
          const rec = JSON.parse(fs.readFileSync(path.join(effectiveConvWtDir, name), 'utf8'));
          const recCid = String(rec?.cid || name.replace(/\.json$/, '')).trim();
          const rootNorm = normalizeComparePath(rec?.repoRoot || '');
          const wtNorm = normalizeComparePath(rec?.worktreePath || '');
          if (
            isInsideCompare(targetNorm, rootNorm) ||
            isInsideCompare(targetNorm, wtNorm) ||
            isInsideCompare(rawTargetNorm, rootNorm)
          ) {
            addTranscript(recCid, 'conv-worktrees');
          }
        } catch {}
      }
    }
  } catch {}

  // Priority 3: scan recent brain/<cid> transcript tails
  if (foundByCid.size < maxSessions && fs.existsSync(effectiveBrainDir)) {
    try {
      const candDirs = [];
      for (const ent of fs.readdirSync(effectiveBrainDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || !SAFE_CID_RE.test(ent.name) || foundByCid.has(ent.name)) continue;
        try {
          const st = fs.statSync(path.join(effectiveBrainDir, ent.name));
          candDirs.push({ cid: ent.name, mtimeMs: st.mtimeMs });
        } catch {}
      }
      candDirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const needles = Array.from(
        new Set([resolvedTarget, path.resolve(targetDir || process.cwd()), targetNorm, rawTargetNorm].filter(Boolean))
      ).map((n) => normalizeReplayScanText(n, CASE_INSENSITIVE_FS));

      for (const cand of candDirs.slice(0, maxScanDirs)) {
        const hit = pickTranscriptFile(path.join(effectiveBrainDir, cand.cid));
        if (!hit) continue;
        const tail = readTailUtf8Safe(hit.path, MAX_SCAN_TAIL_BYTES);
        if (!tail.text) continue;
        const haystack = normalizeReplayScanText(tail.text, CASE_INSENSITIVE_FS);
        if (needles.some((n) => haystack.includes(n))) {
          foundByCid.set(cand.cid, { cid: cand.cid, path: hit.path, mtimeMs: hit.mtimeMs, source: 'brain-scan' });
        }
      }
    } catch {}
  }

  const transcripts = Array.from(foundByCid.values())
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, maxSessions);
  return {
    cids: transcripts.map((t) => t.cid),
    transcripts,
  };
}

export function extractReplayEventsFromTranscript(
  transcriptPath,
  { cid = 'replay-session', targetDir = process.cwd(), maxBytes = MAX_TRANSCRIPT_BYTES, platform = process.platform } = {}
) {
  const { exists, text, truncated } = readTailUtf8Safe(transcriptPath, maxBytes);
  if (!exists || !text) return [];

  let lines = text.split(/\r?\n/);
  if (truncated && lines.length > 0) lines = lines.slice(1);

  const resolvedTarget = getRealPathPreserveCase(path.resolve(targetDir));
  const targetNorm = normalizeComparePath(resolvedTarget, platform);
  const rawNorm = normalizeComparePath(path.resolve(targetDir), platform);
  const repoBase = path.basename(resolvedTarget);
  const events = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let rec;
    try {
      rec = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;
    // Invariant I12: project ONLY structured PLANNER_RESPONSE tool_calls; never touch thinking/rawThinking/content prose.
    if (String(rec.type || '') !== 'PLANNER_RESPONSE' || !Array.isArray(rec.tool_calls)) continue;
    const stepIndex = Number.isInteger(rec.step_index) ? rec.step_index : i;

    for (const tc of rec.tool_calls) {
      if (!tc || typeof tc !== 'object' || typeof tc.name !== 'string') continue;
      const toolName = tc.name.trim();
      const lowTool = toolName.toLowerCase();
      if (!REPLAY_TOOL_NAMES.has(lowTool)) continue;
      const args = tc.args && typeof tc.args === 'object' ? tc.args : {};

      if (lowTool !== 'run_command') {
        const rawPath = String(args.Path || args.TargetFile || args.path || args.file_path || '').trim();
        if (!rawPath) continue;
        const explicitCwd = String(args.Cwd || args.cwd || '').trim();
        const isAbs = path.isAbsolute(rawPath) || /^[A-Za-z]:[\\/]/.test(rawPath);
        const absFile = isAbs ? path.resolve(rawPath) : path.resolve(explicitCwd || resolvedTarget, rawPath);
        const absNorm = normalizeComparePath(absFile, platform);
        if (!isInsideCompare(targetNorm, absNorm) && !isInsideCompare(rawNorm, absNorm)) {
          continue;
        }
        const cwdConfidence = isAbs ? 'exact' : explicitCwd ? 'inferred' : 'fallback';
        events.push({
          cid,
          stepIndex,
          tool: toolName,
          cwdConfidence,
          rawSnippet: `${toolName} ${rawPath}`,
          headBin: toolName,
          payload: {
            hookEventName: 'PreToolUse',
            conversationId: cid,
            cwd: explicitCwd || resolvedTarget,
            workspacePaths: [resolvedTarget],
            toolCall: { name: toolName, args: { ...args } },
          },
        });
        continue;
      }

      const cmd = String(args.CommandLine || args.command || '').trim();
      if (!cmd) continue;
      const explicitCwd = String(args.Cwd || args.cwd || '').trim();
      const cdMatch = cmd.match(/^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/);
      const cdTarget = cdMatch ? cdMatch[1] || cdMatch[2] || cdMatch[3] || '' : '';

      let cwdConfidence = 'fallback';
      let effectiveCwd = resolvedTarget;

      if (explicitCwd) {
        const cwdNorm = normalizeComparePath(explicitCwd, platform);
        if (isInsideCompare(targetNorm, cwdNorm) || isInsideCompare(rawNorm, cwdNorm)) {
          cwdConfidence = 'exact';
          effectiveCwd = explicitCwd;
        } else if (
          cdTarget &&
          (isInsideCompare(targetNorm, normalizeComparePath(path.resolve(explicitCwd, cdTarget), platform)) ||
            isInsideCompare(rawNorm, normalizeComparePath(path.resolve(explicitCwd, cdTarget), platform)))
        ) {
          cwdConfidence = 'exact';
          effectiveCwd = explicitCwd;
        } else {
          const cmdSlash = CASE_INSENSITIVE_FS ? cmd.replace(/\\/g, '/').toLowerCase() : cmd.replace(/\\/g, '/');
          if (!cmdSlash.includes(targetNorm)) continue;
          cwdConfidence = 'inferred';
        }
      } else if (
        cdTarget &&
        (isInsideCompare(targetNorm, normalizeComparePath(path.resolve(resolvedTarget, cdTarget), platform)) ||
          isInsideCompare(rawNorm, normalizeComparePath(path.resolve(resolvedTarget, cdTarget), platform)))
      ) {
        cwdConfidence = 'exact';
      } else {
        const cmdSlash = CASE_INSENSITIVE_FS ? cmd.replace(/\\/g, '/').toLowerCase() : cmd.replace(/\\/g, '/');
        if (cmdSlash.includes(targetNorm) || (repoBase.length >= 3 && cmd.includes(repoBase))) {
          cwdConfidence = 'inferred';
        }
      }

      const toks = tokenizeSegment(cmd.split(/\r?\n|&&|\|\||;/)[0] || '');
      const { cmdTokens } = parseCommandWrapper(toks);
      const headBin = cmdTokens[0]
        ? path.basename(cmdTokens[0]).replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase()
        : 'shell';

      events.push({
        cid,
        stepIndex,
        tool: 'run_command',
        cwdConfidence,
        rawSnippet: cmd,
        headBin,
        payload: {
          hookEventName: 'PreToolUse',
          conversationId: cid,
          cwd: effectiveCwd,
          workspacePaths: [resolvedTarget],
          toolCall: { name: 'run_command', args: { ...args, CommandLine: cmd } },
        },
      });
    }
  }
  return events;
}

function classifyReasonCategory(reason) {
  const s = String(reason || '');
  if (
    /\b(?:t0|secret|credential|private key|force[- ]push|--no-verify|tamper|catastrophic|destructive rm|rm -rf)\b/i.test(
      s
    )
  ) {
    return 'catastrophic_risk';
  }
  return 'workflow_guard';
}

export function runCounterfactualReplay(targetDir, opts = {}) {
  const resolvedTarget = getRealPathPreserveCase(path.resolve(targetDir || process.cwd()));
  const stateDir = path.resolve(
    opts.stateDir || process.env.ANTI_CLAUDE_STATE_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
  );
  const pluginsDir = opts.pluginsDir || '';
  const homeDir = opts.homeDir || os.homedir();
  const gitCtx = resolveGitContext(resolvedTarget);

  const currentPolicy =
    opts.currentPolicyOverride && typeof opts.currentPolicyOverride === 'object'
      ? JSON.parse(JSON.stringify(opts.currentPolicyOverride))
      : readWorkflowPolicy({ stateDir });

  const candidatePolicy = JSON.parse(JSON.stringify(currentPolicy));
  if (!candidatePolicy.projects || typeof candidatePolicy.projects !== 'object') {
    candidatePolicy.projects = {};
  }

  const candidateMode = opts.candidateMode || 'observe';
  const entryKey = gitCtx?.commonDirKey || normalizePolicyKey(resolvedTarget);
  candidatePolicy.projects[entryKey] = {
    mode: candidateMode,
    profile: opts.candidateProfile || inferRepoProfileFromMode(candidateMode),
    ...(opts.candidateArchetype ? { archetype: opts.candidateArchetype } : {}),
    ...(opts.candidateTraits ? { traits: opts.candidateTraits } : {}),
    ...(opts.candidateGates ? { gates: opts.candidateGates } : {}),
    displayRoot: gitCtx?.mainRoot || resolvedTarget,
    commonDir: gitCtx?.commonDir || path.join(resolvedTarget, '.git'),
    ...(Array.isArray(opts.candidateLocalOnlyPaths) && opts.candidateLocalOnlyPaths.length > 0
      ? { localOnlyPaths: opts.candidateLocalOnlyPaths }
      : {}),
  };

  let transcripts = [];
  if (Array.isArray(opts.transcriptPaths)) {
    transcripts = opts.transcriptPaths.map((p, idx) => ({
      cid: `injected-${idx + 1}`,
      path: p,
      mtimeMs: Date.now(),
      source: 'injected',
    }));
  } else {
    transcripts = discoverProjectTranscripts(resolvedTarget, {
      brainDir: opts.brainDir,
      stateDir,
      convWtDir: opts.convWtDir,
      maxSessions: opts.maxSessions || 12,
      cids: opts.cids || [],
    }).transcripts;
  }

  const allEvents = [];
  for (const t of transcripts) {
    const extracted = extractReplayEventsFromTranscript(t.path, { cid: t.cid, targetDir: resolvedTarget });
    allEvents.push(...extracted);
  }
  const evaluatedEvents = allEvents.slice(-MAX_REPLAY_EVENTS);

  if (evaluatedEvents.length === 0) {
    return {
      ok: true,
      targetDir: resolvedTarget,
      emptyHistory: true,
      summary: {
        sessionsScanned: transcripts.length,
        toolCallsEvaluated: 0,
        newlyFlaggedCount: 0,
        newlyAllowedCount: 0,
        stillFlaggedCount: 0,
        catastrophicRiskCaughtCount: 0,
        workflowGuardCaughtCount: 0,
      },
      confidenceNote: { exact: 0, inferred: 0, fallback: 0, ratioExact: 1, label: 'no_events' },
      topCommandHeads: [],
      samples: { newlyFlagged: [], newlyAllowed: [], stillFlagged: [] },
    };
  }

  const curEvalOpts = { policyOverride: currentPolicy, ignoreLocalGuardrailDefer: true, stateDir, pluginsDir };
  const candEvalOpts = { policyOverride: candidatePolicy, ignoreLocalGuardrailDefer: true, stateDir, pluginsDir };

  const newlyFlagged = [];
  const newlyAllowed = [];
  const stillFlagged = [];
  const headCounts = new Map();
  const cwdCounts = { exact: 0, inferred: 0, fallback: 0 };
  let catastrophicRiskCaughtCount = 0;
  let workflowGuardCaughtCount = 0;

  for (const ev of evaluatedEvents) {
    cwdCounts[ev.cwdConfidence] = (cwdCounts[ev.cwdConfidence] || 0) + 1;
    const curRes = evaluateHookPayloadDetailed(ev.payload, curEvalOpts)?.result || { decision: 'allow' };
    const candRes = evaluateHookPayloadDetailed(ev.payload, candEvalOpts)?.result || { decision: 'allow' };
    const curDec = curRes.decision || 'allow';
    const candDec = candRes.decision || 'allow';
    const curFlagged = curDec === 'deny' || curDec === 'force_ask';
    const candFlagged = candDec === 'deny' || candDec === 'force_ask';

    if (candFlagged) {
      headCounts.set(ev.headBin, (headCounts.get(ev.headBin) || 0) + 1);
      const cat = classifyReasonCategory(candRes.reason);
      if (cat === 'catastrophic_risk') catastrophicRiskCaughtCount += 1;
      else workflowGuardCaughtCount += 1;
    }

    const sampleRecord = {
      cid: ev.cid,
      stepIndex: ev.stepIndex,
      tool: ev.tool,
      snippet: redactReplaySnippet(ev.rawSnippet, { homeDir }),
      currentDecision: curDec,
      candidateDecision: candDec,
      reason: redactReplaySnippet(candRes.reason || curRes.reason || '', { homeDir, maxLen: 160 }),
      cwdConfidence: ev.cwdConfidence,
    };

    if (!curFlagged && candFlagged) {
      newlyFlagged.push(sampleRecord);
    } else if (curFlagged && !candFlagged) {
      newlyAllowed.push(sampleRecord);
    } else if (curFlagged && candFlagged) {
      stillFlagged.push(sampleRecord);
    }
  }

  const ratioExact = Number(((cwdCounts.exact + cwdCounts.inferred * 0.5) / evaluatedEvents.length).toFixed(2));
  const confidenceLabel = ratioExact >= 0.7 ? 'high' : ratioExact >= 0.35 ? 'medium' : 'low_cwd_approximation';
  const topCommandHeads = Array.from(headCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([head, count]) => ({ head, count }));

  return {
    ok: true,
    targetDir: resolvedTarget,
    emptyHistory: false,
    summary: {
      sessionsScanned: transcripts.length,
      toolCallsEvaluated: evaluatedEvents.length,
      newlyFlaggedCount: newlyFlagged.length,
      newlyAllowedCount: newlyAllowed.length,
      stillFlaggedCount: stillFlagged.length,
      catastrophicRiskCaughtCount,
      workflowGuardCaughtCount,
    },
    confidenceNote: {
      ...cwdCounts,
      ratioExact,
      label: confidenceLabel,
    },
    topCommandHeads,
    samples: {
      newlyFlagged: newlyFlagged.slice(0, MAX_SAMPLE_CITATIONS),
      newlyAllowed: newlyAllowed.slice(0, MAX_SAMPLE_CITATIONS),
      stillFlagged: stillFlagged.slice(0, MAX_SAMPLE_CITATIONS),
    },
  };
}
