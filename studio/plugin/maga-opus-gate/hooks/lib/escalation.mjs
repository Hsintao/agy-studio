/**
 * Single-Arbiter Hard-Problem Escalation Ladder for `maga-opus-gate`.
 * Standalone hook helper (Node built-ins + `./git-landing.mjs` only; zero external imports).
 *
 * State machine (per normalized error signature within an episode):
 * - Failures 1..2: silent (no interruption)
 * - Failure >= 3 (Rung 1): queue one-shot `PreInvocation` clean-context subagent hint (no Opus proposal yet)
 * - Failure >= Rung1+2 (or >= 5 fallback) (Rung 2): emit `debug` proposal with `recommendBoost: true`
 * - Benign read-only inspection commands (`ls`, `cat`, `git status`, ...) do NOT reset active failure counts
 * - Matching command-family success (or generic empty-cmd test clearance / clearGateState) resolves the episode
 */
import fs from 'node:fs';
import { sanitizePromptText, sha1Short } from './git-landing.mjs';

const MAX_TRACKED_SIGNATURES = 12;
const MAX_TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const IN_FLIGHT_STATUSES = new Set(['RUNNING', 'PENDING', 'WAITING']);
const ERROR_SIGNAL_RE = /\b(?:error|err_[a-z0-9_]+|fail(?:ed|ure)?|assertionerror|typeerror|syntaxerror|referenceerror|exception|fatal|panic|traceback)\b/i;

const BENIGN_READONLY_FAMILIES = new Set([
  'ls',
  'dir',
  'pwd',
  'echo',
  'printf',
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'stat',
  'du',
  'df',
  'which',
  'where',
  'command',
  'type',
  'find',
  'fd',
  'rg',
  'grep',
  'ag',
  'diff',
  'git status',
  'git diff',
  'git log',
  'git show',
  'git branch',
  'git rev-parse',
  'git ls-files',
]);

const TEST_RUNNER_FAMILIES = new Set([
  'node --test',
  'npm test',
  'pnpm test',
  'yarn test',
  'pytest',
  'cargo test',
  'go test',
  'vitest',
  'jest',
  'mocha',
]);

function stripCmdPrefixTokens(rawCmd) {
  let s = String(rawCmd || '').trim();
  if (!s) return '';
  // Skip leading `cd <dir> &&` or env assignments (`KEY=VAL `)
  s = s.replace(/^(?:cd\s+[^&;\n]+?\s*(?:&&|;)\s*)+/i, '').trim();
  const parts = s.split(/\s+/).filter(Boolean);
  let idx = 0;
  while (idx < parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[idx])) {
    idx += 1;
  }
  return parts.slice(idx).join(' ');
}

export function extractCmdFamily(cmdLine) {
  const cleaned = stripCmdPrefixTokens(cmdLine);
  if (!cleaned) return '';
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';
  const binRaw = tokens[0].replace(/^['"]|['"]$/g, '');
  const bin = binRaw.split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
  if (!bin) return '';

  const t1 = (tokens[1] || '').toLowerCase();
  const t2 = (tokens[2] || '').toLowerCase();
  if (bin === 'node' && tokens.slice(1, 4).some((t) => t === '--test')) return 'node --test';
  if ((bin === 'npm' || bin === 'pnpm' || bin === 'yarn') && (t1 === 'test' || t1 === 't' || (t1 === 'run' && /^test/.test(t2)))) {
    return t1 === 'run' && t2 ? `${bin} ${t2}` : `${bin} test`;
  }
  if ((bin === 'python' || bin === 'python3') && t1 === '-m' && t2 === 'pytest') return 'pytest';
  if (bin === 'pytest' || bin === 'py.test') return 'pytest';
  if (bin === 'cargo' && t1 === 'test') return 'cargo test';
  if (bin === 'go' && t1 === 'test') return 'go test';
  if (bin === 'git' && t1) return `git ${t1}`;
  if (bin === 'npx' && t1) return t1;
  return bin;
}

export function isBenignReadOnlyCommand(cmdLine) {
  const fam = extractCmdFamily(cmdLine);
  return Boolean(fam && BENIGN_READONLY_FAMILIES.has(fam));
}

export function normalizeErrorSignature(errText, cmdLine = '') {
  const cmdFamily = extractCmdFamily(cmdLine);
  const lines = String(errText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const firstLine = lines[0] || 'command failed';
  const sigLabel = sanitizePromptText(firstLine, 160) || 'command failed';
  const core = sigLabel
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?/gi, 'TS')
    .replace(/:\d+(?::\d+)?/g, ':N')
    .replace(/\bline\s+\d+\b/gi, 'line N')
    .replace(/\b0x[0-9a-f]+\b/gi, '0xHEX')
    .replace(/\b\d+ms\b/gi, 'Nms')
    .replace(/\b\d+\b/g, 'N')
    .replace(/\s+/g, ' ')
    .trim();
  const sigHash = sha1Short(`${cmdFamily}|${core}`);
  return { sigHash, sigLabel, cmdFamily };
}

export function ensureEscalationState(conv) {
  const src = conv?.escalation && typeof conv.escalation === 'object' ? conv.escalation : {};
  const rawCounts = src.errorCounts && typeof src.errorCounts === 'object' && !Array.isArray(src.errorCounts)
    ? src.errorCounts
    : {};
  const errorCounts = {};
  const entries = Object.entries(rawCounts)
    .filter(([k, v]) => k && v && typeof v === 'object' && Number(v.count) > 0)
    .sort((a, b) => Number(b[1].lastAt || 0) - Number(a[1].lastAt || 0))
    .slice(0, MAX_TRACKED_SIGNATURES);
  for (const [k, v] of entries) {
    errorCounts[k] = {
      sigHash: k,
      sigLabel: sanitizePromptText(v.sigLabel || '', 160),
      cmdFamily: String(v.cmdFamily || '').slice(0, 48),
      count: Math.max(0, Math.floor(Number(v.count) || 0)),
      rung1Injected: Boolean(v.rung1Injected),
      rung1AtCount: Math.max(0, Math.floor(Number(v.rung1AtCount) || 0)),
      rung2Emitted: Boolean(v.rung2Emitted),
      rung2DiffHash: String(v.rung2DiffHash || ''),
      lastAt: Number(v.lastAt) || 0,
    };
  }
  const escalation = {
    errorCounts,
    pendingHintSig: typeof src.pendingHintSig === 'string' && errorCounts[src.pendingHintSig] ? src.pendingHintSig : '',
    lastClearedAt: Number(src.lastClearedAt) || 0,
    lastTranscriptStepIdx: Number.isInteger(src.lastTranscriptStepIdx) ? src.lastTranscriptStepIdx : -1,
  };
  if (conv && typeof conv === 'object') conv.escalation = escalation;
  return escalation;
}

export function recordCommandFailure(conv, { errText = '', cmdLine = '', now = Date.now() } = {}) {
  const esc = ensureEscalationState(conv);
  const { sigHash, sigLabel, cmdFamily } = normalizeErrorSignature(errText, cmdLine);
  conv.consecutiveErrors = Math.max(0, Number(conv.consecutiveErrors) || 0) + 1;
  conv.lastErrorSig = sigLabel;

  const prev = esc.errorCounts[sigHash];
  const entry = prev
    ? { ...prev, sigLabel, cmdFamily: cmdFamily || prev.cmdFamily, count: prev.count + 1, lastAt: now }
    : {
        sigHash,
        sigLabel,
        cmdFamily,
        count: 1,
        rung1Injected: false,
        rung1AtCount: 0,
        rung2Emitted: false,
        rung2DiffHash: '',
        lastAt: now,
      };
  esc.errorCounts[sigHash] = entry;
  ensureEscalationState(conv);

  const cur = conv.escalation.errorCounts[sigHash];
  if (cur.count >= 3 && !cur.rung1Injected && !cur.rung1AtCount) {
    cur.rung1AtCount = cur.count;
    conv.escalation.pendingHintSig = sigHash;
    return { rung: 1, sigHash, sigLabel, cmdFamily, count: cur.count, emitProposal: false, diffHash: '' };
  }

  const rung2Threshold = cur.rung1Injected ? Math.max(5, (cur.rung1AtCount || 3) + 2) : 5;
  if (!cur.rung2Emitted && cur.count >= rung2Threshold) {
    const diffHash = sha1Short(`debug:${sigHash}:r2`);
    cur.rung2Emitted = true;
    cur.rung2DiffHash = diffHash;
    if (conv.escalation.pendingHintSig === sigHash) conv.escalation.pendingHintSig = '';
    return { rung: 2, sigHash, sigLabel, cmdFamily, count: cur.count, emitProposal: true, diffHash };
  }

  return { rung: 0, sigHash, sigLabel, cmdFamily, count: cur.count, emitProposal: false, diffHash: cur.rung2DiffHash || '' };
}

export function recordCommandSuccess(conv, { cmdLine = '', now = Date.now() } = {}) {
  const esc = ensureEscalationState(conv);
  conv.consecutiveErrors = 0;
  conv.lastErrorSig = '';

  if (isBenignReadOnlyCommand(cmdLine)) {
    const remainingRung2 = Object.values(esc.errorCounts).some((e) => e.rung2Emitted);
    return { preserved: true, shouldDismissDebug: false, hasActiveRung2: remainingRung2 };
  }

  const fam = extractCmdFamily(cmdLine);
  if (!fam || TEST_RUNNER_FAMILIES.has(fam)) {
    esc.errorCounts = {};
    esc.pendingHintSig = '';
    esc.lastClearedAt = now;
    return { preserved: false, shouldDismissDebug: true, hasActiveRung2: false };
  }

  for (const [k, entry] of Object.entries(esc.errorCounts)) {
    if (!entry.cmdFamily || entry.cmdFamily === fam) {
      delete esc.errorCounts[k];
      if (esc.pendingHintSig === k) esc.pendingHintSig = '';
    }
  }
  const hasActiveRung2 = Object.values(esc.errorCounts).some((e) => e.rung2Emitted);
  if (!hasActiveRung2) esc.lastClearedAt = now;
  return { preserved: false, shouldDismissDebug: !hasActiveRung2, hasActiveRung2 };
}

export function consumePreInvocationEscalationHint(conv) {
  const esc = ensureEscalationState(conv);
  const sig = esc.pendingHintSig;
  if (!sig) return null;
  const entry = esc.errorCounts[sig];
  esc.pendingHintSig = '';
  if (!entry || entry.rung1Injected || entry.rung2Emitted) return null;
  entry.rung1Injected = true;
  if (!entry.rung1AtCount) entry.rung1AtCount = entry.count;
  const safeErr = sanitizePromptText(entry.sigLabel || 'command failure', 120);
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            `[MAGA Escalation · Rung 1] Repeated failure (${entry.count}x: ${safeErr}). ` +
            'Delegate clean-context root-cause tracing to a `scout` or `verifier` subagent via `invoke_subagent` with the exact error and relevant file paths before retrying inline.',
        },
      },
    ],
  };
}

export function getActiveRung2Escalation(conv) {
  const esc = ensureEscalationState(conv);
  let best = null;
  for (const entry of Object.values(esc.errorCounts)) {
    if (!entry.rung2Emitted) continue;
    if (!best || entry.lastAt > best.lastAt || (entry.lastAt === best.lastAt && entry.count > best.count)) {
      best = entry;
    }
  }
  return best;
}

export function clearEscalationState(conv, now = Date.now()) {
  if (!conv || typeof conv !== 'object') return;
  const prevIdx = Number.isInteger(conv?.escalation?.lastTranscriptStepIdx) ? conv.escalation.lastTranscriptStepIdx : -1;
  conv.consecutiveErrors = 0;
  conv.lastErrorSig = '';
  conv.escalation = { errorCounts: {}, pendingHintSig: '', lastClearedAt: now, lastTranscriptStepIdx: prevIdx };
}

function parseTranscriptArgString(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  return raw;
}

function readTranscriptTailUtf8(transcriptPath, fsModule = fs) {
  const st = fsModule.statSync(transcriptPath);
  if (st.size <= MAX_TRANSCRIPT_TAIL_BYTES) {
    return fsModule.readFileSync(transcriptPath, 'utf8');
  }
  const offset = st.size - MAX_TRANSCRIPT_TAIL_BYTES;
  const buf = Buffer.allocUnsafe(MAX_TRANSCRIPT_TAIL_BYTES);
  const fd = fsModule.openSync(transcriptPath, 'r');
  try {
    const bytesRead = fsModule.readSync(fd, buf, 0, MAX_TRANSCRIPT_TAIL_BYTES, offset);
    const slice = buf.subarray(0, bytesRead);
    const firstNl = slice.indexOf(0x0a);
    return (firstNl >= 0 ? slice.subarray(firstNl + 1) : slice).toString('utf8');
  } finally {
    fsModule.closeSync(fd);
  }
}

export function parseRunCommandOutcome(content) {
  if (typeof content !== 'string' || !content) return null;
  const exitMatch = /Command exited with code (\d+)\./.exec(content);
  if (!exitMatch) return null;
  const exitCode = parseInt(exitMatch[1], 10);
  if (!Number.isFinite(exitCode)) return null;
  if (exitCode === 0) return { exitCode: 0, errText: '' };

  const marker = 'Command output:\n';
  const markerIdx = content.indexOf(marker);
  const body = markerIdx >= 0 ? content.slice(markerIdx + marker.length) : content;
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:Created At:|Completed At:|Command exited with code \d+\.)/i.test(l));
  const errLine = lines.slice(0, 20).find((l) => ERROR_SIGNAL_RE.test(l)) || lines[0] || `exit status ${exitCode}`;
  return { exitCode, errText: errLine };
}

export function syncEscalationFromTranscript(conv, transcriptPath, { now = Date.now(), fsModule = fs } = {}) {
  ensureEscalationState(conv);
  const empty = { processed: 0, rung2Events: [], shouldDismissDebug: false };
  if (!transcriptPath || typeof transcriptPath !== 'string' || !fsModule.existsSync(transcriptPath)) {
    return empty;
  }
  let text = '';
  try {
    text = readTranscriptTailUtf8(transcriptPath, fsModule);
  } catch {
    return empty;
  }

  const rows = [];
  let lastGenericIdx = -1;
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      if (row && typeof row === 'object') {
        if (row.type === 'GENERIC') lastGenericIdx = rows.length;
        rows.push(row);
      }
    } catch {}
  }

  let pendingTools = [];
  let toolCursor = 0;
  let processed = 0;
  const rung2Events = [];
  let shouldDismissDebug = false;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.type === 'PLANNER_RESPONSE') {
      const tcs = Array.isArray(row.tool_calls) ? row.tool_calls : Array.isArray(row.toolCalls) ? row.toolCalls : [];
      pendingTools = tcs.map((tc) => ({
        name: String(tc?.name || ''),
        cmdLine: parseTranscriptArgString(tc?.args?.CommandLine ?? tc?.args?.command ?? ''),
      }));
      toolCursor = 0;
      continue;
    }

    if (row.type !== 'GENERIC') continue;
    const meta = toolCursor < pendingTools.length ? pendingTools[toolCursor++] : null;
    const stepIdx = Number.isInteger(row.step_index) ? row.step_index : -1;
    if (stepIdx < 0 || stepIdx <= conv.escalation.lastTranscriptStepIdx) continue;

    const statusUpper = String(row.status || '').toUpperCase();
    if (statusUpper && IN_FLIGHT_STATUSES.has(statusUpper)) {
      if (i === lastGenericIdx) break;
      conv.escalation.lastTranscriptStepIdx = stepIdx;
      continue;
    }

    const contentStr = String(row.content || '');
    const isMetaRunCmd = meta?.name === 'run_command';
    const isRunCmd = isMetaRunCmd || /Command exited with code \d+\./.test(contentStr);
    if (!isRunCmd) {
      conv.escalation.lastTranscriptStepIdx = stepIdx;
      continue;
    }

    const outcome = parseRunCommandOutcome(contentStr);
    conv.escalation.lastTranscriptStepIdx = stepIdx;
    if (!outcome) continue;

    processed += 1;
    const cmdLine = isMetaRunCmd ? meta?.cmdLine || '' : '';
    if (outcome.exitCode !== 0) {
      const res = recordCommandFailure(conv, { errText: outcome.errText, cmdLine, now });
      if (res.emitProposal) rung2Events.push(res);
      shouldDismissDebug = false;
    } else {
      const okRes = recordCommandSuccess(conv, { cmdLine, now });
      if (okRes.shouldDismissDebug) shouldDismissDebug = true;
    }
  }

  const activeRung2 = rung2Events.filter((e) => Boolean(conv.escalation?.errorCounts?.[e.sigHash]?.rung2Emitted));
  return { processed, rung2Events: activeRung2, shouldDismissDebug };
}
