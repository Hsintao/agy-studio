/**
 * AGY Studio — Zero-LLM Cross-Session Learn Signal Harvester (`studio/daemon/learn-harvest.mjs`)
 *
 * Pure ESM leaf module (fs-injectable for hermetic tests I8).
 * Strictly NEVER inspects model `thinking` / `rawThinking` / `PLANNER_RESPONSE.content` prose
 * or raw tool stdout/stderr bodies (Invariant I12 + prompt-injection firewall I11).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ANTIGRAVITY_BRAIN_DIR } from '../../core/daemon/env.mjs';
import { SAFE_CID_RE } from '../../core/daemon/worktrees.mjs';
import { redactCommandText, sanitizeInline } from './receipt-transcript.mjs';

export const LEARN_PACK_SENTINEL = '[agy-learn-pack:v1]';
export const DEFAULT_MAX_HARVEST_BYTES = 1536 * 1024; // 1.5 MB tail budget so daemon event loop stays snappy
export const HEAD_ECHO_CHECK_BYTES = 64 * 1024;
export const DEFAULT_MAX_USER_TURNS = 6;
export const PIVOT_LOOKAHEAD_COMMANDS = 3;

const EDIT_TOOL_NAMES = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

const BENIGN_EXIT_ONE_BINS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'diff',
  'test',
  '[',
  'lsof',
  'pgrep',
  'which',
  'command',
]);

const SHELL_FILE_MUTATION_RE =
  /(?:^|[;&|]\s*)(?:git\s+(?:apply|cherry-pick|rebase|reset|checkout\s+--|restore|revert)|patch\s|sed\s+-i|perl\s+-i|tee\s)/i;

const CROSS_SESSION_OPENER_RE =
  /^(?:上次|你上次|又犯|不要再|别再|stop doing|don['’]t\s+[^.]{0,40}\s+again|you keep\s+)/i;

const SYNTHETIC_USER_PREFIX_RE =
  /^(?:\[(?:Message|board|plan review|MAGA\b|AGY Studio\b)|The following is a <SYSTEM_MESSAGE>)/i;

const BARE_ACK_OR_CMD_RE =
  /^(?:好|好的|可以|行|嗯|对|是|继续|推送|提交|合并|开始|开始落地|直接落地|没问题|通过|同意|辛苦|收到|ok|okay|yes|yep|yeah|no|go|continue|push|merge|deploy|ship it|lgtm|proceed|\/[a-z0-9_:-]+)$/i;

const SUBCOMMAND_BINS = new Set([
  'git',
  'gh',
  'docker',
  'kubectl',
  'cargo',
  'go',
  'pip',
  'pip3',
  'uv',
  'poetry',
  'brew',
  'systemctl',
  'launchctl',
]);

export function isLearnEchoTranscript(firstUserRawContent) {
  const s = String(firstUserRawContent || '');
  if (!s) return false;
  if (s.includes(LEARN_PACK_SENTINEL)) return true;
  if (/<LEARN>[\s\S]*?<\/LEARN>/i.test(s)) return true;
  return false;
}

function splitShellSegmentsQuoteAware(rawCmd) {
  const segments = [];
  const src = String(rawCmd || '');
  let cur = '';
  let quote = '';
  let escaped = false;

  const pushSeg = (op) => {
    const trimmed = cur.trim();
    if (trimmed || op) segments.push({ text: trimmed, op });
    cur = '';
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\n') {
      pushSeg(';');
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      pushSeg(two);
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|') {
      pushSeg(ch);
      continue;
    }
    if (ch === '&') {
      const prev = i > 0 ? src[i - 1] : '';
      const next = i + 1 < src.length ? src[i + 1] : '';
      if (prev === '>' || next === '>') {
        cur += ch;
        continue;
      }
      pushSeg('&');
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) pushSeg('');
  return segments;
}

function tokenizeCommandSegment(segText) {
  const tokens = [];
  const src = String(segText || '').trim();
  let cur = '';
  let quote = '';
  let escaped = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      // Preserve Windows path separators like C:\tools\node.exe while respecting POSIX escapes before whitespace/quotes/backslash
      const next = i + 1 < src.length ? src[i + 1] : '';
      if (next === ' ' || next === '\t' || next === '"' || next === "'" || next === '\\') {
        escaped = true;
        continue;
      }
      cur += ch;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function stripBinExt(tok) {
  const base = path.posix.basename(String(tok || '').replace(/\\/g, '/'));
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

export function normalizeCommandSegmentForPivot(rawSeg) {
  const trimmed = String(rawSeg || '').trim();
  if (!trimmed) return null;

  let tokens = tokenizeCommandSegment(trimmed);
  if (tokens.length === 0) return null;

  // Strip leading `env`, `command`, `time`, `nohup`, and `FOO=bar` env assignments
  let guard = 0;
  while (tokens.length > 0 && guard < 16) {
    guard += 1;
    const head = tokens[0];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) {
      tokens = tokens.slice(1);
      continue;
    }
    const lowerHead = stripBinExt(head);
    if (lowerHead === 'env' || lowerHead === 'command' || lowerHead === 'time' || lowerHead === 'nohup') {
      tokens = tokens.slice(1);
      continue;
    }
    break;
  }
  if (tokens.length === 0) return null;

  const baseBin = stripBinExt(tokens[0]);
  if (!baseBin || baseBin === 'cd' || baseBin === 'pushd' || baseBin === 'popd' || baseBin === 'echo' || baseBin === 'printf' || baseBin === 'export' || baseBin === 'unset' || baseBin === 'set' || baseBin === 'true' || baseBin === 'false') {
    return null;
  }

  let family = baseBin;
  let argTokens = tokens.slice(1);

  if (baseBin === 'npm' || baseBin === 'pnpm' || baseBin === 'yarn' || baseBin === 'bun') {
    if (argTokens[0] === 'run' && argTokens[1] && !argTokens[1].startsWith('-')) {
      family = `npm:${argTokens[1].toLowerCase()}`;
      argTokens = argTokens.slice(2);
    } else if (argTokens[0] && !argTokens[0].startsWith('-')) {
      family = `npm:${argTokens[0].toLowerCase()}`;
      argTokens = argTokens.slice(1);
    }
  } else if (baseBin === 'npx' || baseBin === 'pnpx' || baseBin === 'bunx') {
    const pkgIdx = argTokens.findIndex((t) => t && !t.startsWith('-'));
    if (pkgIdx !== -1) {
      family = stripBinExt(argTokens[pkgIdx]) || baseBin;
      argTokens = argTokens.slice(pkgIdx + 1);
    }
  } else if (baseBin === 'node' || baseBin === 'nodejs') {
    const scriptTok = argTokens.find((t) => t && !t.startsWith('-') && /\.[cm]?js$/i.test(t));
    if (scriptTok) {
      const baseScript = path.posix.basename(scriptTok.replace(/\\/g, '/'));
      family = `node:${baseScript.toLowerCase()}`;
      const idx = argTokens.indexOf(scriptTok);
      argTokens = argTokens.slice(idx + 1);
    }
  } else if (SUBCOMMAND_BINS.has(baseBin)) {
    const subIdx = argTokens.findIndex((t) => t && !t.startsWith('-') && !t.includes('/') && !t.includes('\\'));
    if (subIdx !== -1) {
      family = `${baseBin}:${argTokens[subIdx].toLowerCase()}`;
      argTokens = argTokens.slice(0, subIdx).concat(argTokens.slice(subIdx + 1));
    }
  }

  const flagSet = new Set();
  for (const tok of argTokens) {
    if (!tok || tok === '-' || tok === '--') continue;
    if (/^-[0-9]+$/.test(tok)) continue; // Ignore numeric line/PID flags like -15, -50
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const name = eq > 2 ? tok.slice(0, eq) : tok;
      if (name.length > 2 && name.length <= 48) flagSet.add(name);
    } else if (tok.startsWith('-') && tok.length >= 2) {
      // Preserve single-letter flag case (-R vs -r) and drop path-like tokens
      if (tok.includes('/') || tok.includes('\\')) continue;
      if (tok.length <= 16) flagSet.add(tok);
    }
  }

  const sortedFlags = Array.from(flagSet).sort();
  const skeleton = sortedFlags.length > 0 ? `${family} ${sortedFlags.join(' ')}` : family;
  return {
    baseBin,
    family,
    skeleton,
    flags: sortedFlags,
    benignExitOne: BENIGN_EXIT_ONE_BINS.has(baseBin),
    rawSeg: trimmed,
  };
}

function analyzeCommandSegments(rawCommand) {
  const segs = splitShellSegmentsQuoteAware(rawCommand);
  const parsed = [];
  let hasMaskedExit = false;
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (seg.op === '||' || seg.op === '&') hasMaskedExit = true;
    if (!seg.text) continue;
    const norm = normalizeCommandSegmentForPivot(seg.text);
    if (norm) parsed.push(norm);
  }
  const hasMutation = SHELL_FILE_MUTATION_RE.test(String(rawCommand || ''));
  return { segments: parsed, hasMaskedExit, hasMutation };
}

function pickPrimaryCommandSegment(analyzed) {
  const list = analyzed?.segments || [];
  if (list.length === 0) return null;
  // Last executable non-cd command governs the shell exit code for chained `&&` / `;` steps
  return list[list.length - 1];
}

function parseIsoTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  const s = String(raw || '').trim();
  if (!s) return 0;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseGenericResultHeader(rawContent) {
  const head = typeof rawContent === 'string' ? rawContent.slice(0, 1024) : '';
  const createdMatch = head.match(/^Created At:\s*(.+)$/m);
  const completedMatch = head.match(/^Completed At:\s*(.+)$/m);
  const exitMatch =
    head.match(/^Command exited with code\s+(-?\d+)\.?$/m) ||
    head.match(/^Exit code:\s*(-?\d+)/mi);
  const isRunning = /^Command is still running\b/m.test(head);
  return {
    createdAtMs: createdMatch ? parseIsoTimestampMs(createdMatch[1]) : 0,
    completedAtMs: completedMatch ? parseIsoTimestampMs(completedMatch[1]) : 0,
    exitCode: exitMatch ? Number.parseInt(exitMatch[1], 10) : null,
    isRunning,
  };
}

function unwrapToolArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return {};
  const out = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    if (typeof v === 'string' && v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
      try {
        const parsed = JSON.parse(v);
        out[k] = typeof parsed === 'string' ? parsed : v;
        continue;
      } catch {}
    }
    out[k] = v;
  }
  return out;
}

function cleanHumanUserText(rawContent) {
  let s = String(rawContent || '');
  if (!s) return '';
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ');
  const unclosedMeta = s.indexOf('<ADDITIONAL_METADATA>');
  if (unclosedMeta !== -1) s = s.slice(0, unclosedMeta);
  s = s
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, ' ')
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, ' ')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, ' ')
    .replace(/<\/?USER_REQUEST>/gi, ' ');
  return sanitizeInline(s.replace(/\s+/g, ' ').trim(), 1200);
}

function isHumanCorrectionTurn(cleaned, stepIndex) {
  if (!cleaned) return false;
  if (SYNTHETIC_USER_PREFIX_RE.test(cleaned)) return false;
  if (/<untrusted_(?:reference|historical_evidence)/i.test(cleaned)) return false;

  const core = cleaned.replace(/^[\s"'`.,!?。，！？：:;-]+|[\s"'`.,!?。，！？：:;-]+$/g, '').trim();
  if (!core) return false;

  if (stepIndex === 0) {
    return core.length <= 240 && CROSS_SESSION_OPENER_RE.test(core);
  }
  if (core.length <= 6) return false;
  if (BARE_ACK_OR_CMD_RE.test(core)) return false;
  return true;
}

function readTranscriptLinesInjected(transcriptPath, fsImpl, maxBytes) {
  let st;
  try {
    st = fsImpl.statSync(transcriptPath);
  } catch {
    return { exists: false, truncated: false, headLines: [], lines: [] };
  }
  if (!st || !st.isFile() || st.size <= 0) {
    return { exists: Boolean(st && st.isFile()), truncated: false, headLines: [], lines: [] };
  }
  try {
    const readFull = st.size <= maxBytes;
    const readSize = readFull ? st.size : maxBytes;
    const startOffset = st.size - readSize;
    const buf = Buffer.alloc(readSize);
    const headLines = [];
    const fd = fsImpl.openSync(transcriptPath, 'r');
    let bytesRead = 0;
    try {
      if (!readFull) {
        const headSize = Math.min(st.size, HEAD_ECHO_CHECK_BYTES);
        const headBuf = Buffer.alloc(headSize);
        const headRead = fsImpl.readSync(fd, headBuf, 0, headSize, 0);
        if (headRead > 0) {
          const validHead = headBuf.subarray(0, headRead);
          if (validHead.toString('utf8').includes(LEARN_PACK_SENTINEL)) {
            return { exists: true, truncated: true, headEchoSentinel: true, headLines: [], lines: [] };
          }
          const lastHeadNl = validHead.lastIndexOf(0x0a);
          const headText = validHead.subarray(0, lastHeadNl >= 0 ? lastHeadNl + 1 : headRead).toString('utf8');
          for (const hl of headText.split(/\r?\n/)) {
            if (hl) headLines.push(hl);
          }
        }
      }
      bytesRead = fsImpl.readSync(fd, buf, 0, readSize, startOffset);
    } finally {
      fsImpl.closeSync(fd);
    }
    if (bytesRead <= 0) return { exists: true, truncated: !readFull, headLines, lines: [] };
    const valid = buf.subarray(0, bytesRead);
    const lastNl = valid.lastIndexOf(0x0a);
    const sliceEnd = lastNl >= 0 ? lastNl + 1 : bytesRead;
    let sliceStart = 0;
    if (!readFull) {
      const firstNl = valid.indexOf(0x0a);
      if (firstNl >= 0 && firstNl < sliceEnd) sliceStart = firstNl + 1;
    }
    const lines = valid.subarray(sliceStart, sliceEnd).toString('utf8').split(/\r?\n/).filter(Boolean);
    return { exists: true, truncated: !readFull, headLines, lines };
  } catch {
    return { exists: false, truncated: false, headLines: [], lines: [] };
  }
}

export function harvestTranscriptSignals(
  cid,
  {
    brainDir = ANTIGRAVITY_BRAIN_DIR,
    fsImpl = fs,
    maxBytes = DEFAULT_MAX_HARVEST_BYTES,
    maxUserTurns = DEFAULT_MAX_USER_TURNS,
  } = {}
) {
  const empty = {
    exists: false,
    skippedSelfEcho: false,
    topicHeader: '',
    pivotPairs: [],
    userInterventions: [],
    lastEventMs: 0,
  };
  const cleanCid = typeof cid === 'string' ? path.basename(cid.trim()) : '';
  if (!cleanCid || !SAFE_CID_RE.test(cleanCid)) return empty;

  const logsDir = path.join(brainDir, cleanCid, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  const compactPath = path.join(logsDir, 'transcript.jsonl');

  let loaded = readTranscriptLinesInjected(fullPath, fsImpl, maxBytes);
  if (!loaded.exists) {
    loaded = readTranscriptLinesInjected(compactPath, fsImpl, maxBytes);
  }
  if (loaded.headEchoSentinel) return { ...empty, exists: true, skippedSelfEcho: true };
  if (!loaded.exists || (loaded.lines.length === 0 && loaded.headLines.length === 0)) return empty;

  const steps = [];
  let checkedFirstUserEcho = false;
  let topicHeader = '';
  const userInterventions = [];
  let lastEventMs = 0;

  // When a large transcript (>maxBytes) was tail-sliced, scan the 64KB head first so Step 0
  // self-echo sentinels (<LEARN> / [agy-learn-pack:v1]) and the session topicHeader are never missed.
  if (loaded.truncated && loaded.headLines.length > 0) {
    for (let h = 0; h < loaded.headLines.length; h += 1) {
      let headRaw;
      try {
        headRaw = JSON.parse(loaded.headLines[h]);
      } catch {
        continue;
      }
      if (!headRaw || typeof headRaw !== 'object') continue;
      if (headRaw.type === 'USER_INPUT') {
        if (!checkedFirstUserEcho) {
          checkedFirstUserEcho = true;
          if (isLearnEchoTranscript(headRaw.content)) {
            return { ...empty, exists: true, skippedSelfEcho: true };
          }
        }
        const headIdx = Number.isInteger(headRaw.step_index) ? headRaw.step_index : h;
        const headSrc = String(headRaw.source || '');
        if ((headSrc === 'USER_EXPLICIT' || headSrc === 'USER') && headIdx === 0 && !topicHeader) {
          const cleanedHead = cleanHumanUserText(headRaw.content);
          if (cleanedHead) {
            topicHeader = redactCommandText(cleanedHead, 160);
            if (isHumanCorrectionTurn(cleanedHead, 0) && userInterventions.length < maxUserTurns) {
              userInterventions.push({
                stepIndex: 0,
                text: redactCommandText(cleanedHead, 280),
                ts: parseIsoTimestampMs(headRaw.created_at),
              });
            }
          }
        }
        break;
      }
    }
  }

  for (let i = 0; i < loaded.lines.length; i += 1) {
    let raw;
    try {
      raw = JSON.parse(loaded.lines[i]);
    } catch {
      continue;
    }
    if (!raw || typeof raw !== 'object') continue;
    const type = String(raw.type || '');
    const source = String(raw.source || '');
    const status = String(raw.status || '');
    const stepIndex = Number.isInteger(raw.step_index) ? raw.step_index : loaded.truncated ? i + 1 : i;
    const createdAtMs = parseIsoTimestampMs(raw.created_at);
    if (createdAtMs > lastEventMs) lastEventMs = createdAtMs;

    if (type === 'USER_INPUT') {
      if (!checkedFirstUserEcho) {
        checkedFirstUserEcho = true;
        if (isLearnEchoTranscript(raw.content)) {
          return { ...empty, exists: true, skippedSelfEcho: true };
        }
      }
      if (source === 'USER_EXPLICIT' || source === 'USER') {
        const cleaned = cleanHumanUserText(raw.content);
        if (stepIndex === 0 && !topicHeader && cleaned) {
          topicHeader = redactCommandText(cleaned, 160);
        }
        if (isHumanCorrectionTurn(cleaned, stepIndex) && userInterventions.length < maxUserTurns) {
          if (!(stepIndex === 0 && userInterventions.some((u) => u.stepIndex === 0))) {
            userInterventions.push({
              stepIndex,
              text: redactCommandText(cleaned, 280),
              ts: createdAtMs,
            });
          }
        }
      }
      steps.push({ type, source, status, stepIndex, createdAtMs });
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      // Strictly project ONLY tool_calls; never inspect thinking, rawThinking, or content prose (I12).
      const toolCalls = Array.isArray(raw.tool_calls)
        ? raw.tool_calls
            .filter((tc) => tc && typeof tc === 'object' && typeof tc.name === 'string')
            .map((tc) => ({
              id: typeof tc.id === 'string' ? tc.id : typeof tc.call_id === 'string' ? tc.call_id : '',
              name: tc.name,
              args: unwrapToolArgs(tc.args),
            }))
        : [];
      steps.push({ type, source, status, stepIndex, createdAtMs, toolCalls });
      continue;
    }

    if (type === 'GENERIC' && source === 'MODEL') {
      // Inspect ONLY the header lines (timestamps + exitCode); never ingest tool output body (I11).
      const header = parseGenericResultHeader(raw.content);
      const callId =
        typeof raw.tool_call_id === 'string' ? raw.tool_call_id : typeof raw.call_id === 'string' ? raw.call_id : '';
      const ts = header.completedAtMs || header.createdAtMs || createdAtMs;
      if (ts > lastEventMs) lastEventMs = ts;
      steps.push({
        type,
        source,
        status,
        stepIndex,
        createdAtMs: header.createdAtMs || createdAtMs,
        completedAtMs: ts,
        exitCode: header.exitCode,
        isRunning: header.isRunning || status === 'RUNNING',
        callId,
      });
    }
  }

  // Build ordered cmd + edit timeline
  const timeline = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.type !== 'PLANNER_RESPONSE' || !step.toolCalls?.length) continue;

    const turnGenerics = [];
    for (let j = i + 1; j < steps.length; j += 1) {
      const next = steps[j];
      if (next.type === 'PLANNER_RESPONSE' || next.type === 'USER_INPUT') break;
      if (next.type === 'GENERIC' && next.source === 'MODEL') turnGenerics.push(next);
    }

    const byCallId = new Map();
    for (const g of turnGenerics) {
      if (g.callId) byCallId.set(g.callId, g);
    }
    const positionalExact = turnGenerics.length === step.toolCalls.length;
    const runCmdCallsInTurn = step.toolCalls.filter((tc) => tc.name === 'run_command').length;
    const exitCodeGenericsInTurn = turnGenerics.filter((g) => g.exitCode !== null || g.isRunning);

    for (let k = 0; k < step.toolCalls.length; k += 1) {
      const tc = step.toolCalls[k];
      let matched = tc.id ? byCallId.get(tc.id) || null : null;
      let pairReliable = Boolean(matched);
      if (!matched && positionalExact) {
        matched = turnGenerics[k] || null;
        pairReliable = Boolean(matched);
      }

      if (EDIT_TOOL_NAMES.has(tc.name)) {
        if (!pairReliable || matched?.status !== 'ERROR') {
          timeline.push({
            kind: 'edit',
            tool: tc.name,
            stepIndex: matched?.stepIndex ?? step.stepIndex,
            ts: matched?.completedAtMs || step.createdAtMs,
          });
        }
        continue;
      }

      if (tc.name === 'run_command') {
        const rawCmd = String(tc.args?.CommandLine || tc.args?.command || '').trim();
        if (!rawCmd) continue;
        const analyzed = analyzeCommandSegments(rawCmd);
        let exitCode = null;
        let isRunning = false;
        let resultStatus = '';
        let ts = step.createdAtMs;

        if (pairReliable && matched) {
          isRunning = Boolean(matched.isRunning);
          exitCode = matched.exitCode;
          resultStatus = matched.status;
          ts = matched.completedAtMs || matched.createdAtMs || step.createdAtMs;
        } else if (runCmdCallsInTurn === 1 && exitCodeGenericsInTurn.length === 1) {
          const lone = exitCodeGenericsInTurn[0];
          isRunning = Boolean(lone.isRunning);
          exitCode = lone.exitCode;
          resultStatus = lone.status;
          ts = lone.completedAtMs || lone.createdAtMs || step.createdAtMs;
        }

        if (analyzed.hasMutation && resultStatus !== 'ERROR' && (exitCode === null || exitCode === 0)) {
          timeline.push({ kind: 'edit', tool: 'run_command_mutation', stepIndex: step.stepIndex, ts });
        }

        if (isRunning || exitCode === null || analyzed.hasMaskedExit) continue;
        const primarySeg = pickPrimaryCommandSegment(analyzed);
        if (!primarySeg) continue;
        if (exitCode === 1 && primarySeg.benignExitOne) continue;

        timeline.push({
          kind: 'cmd',
          exitCode,
          segment: primarySeg,
          stepIndex: step.stepIndex,
          ts,
        });
      }
    }
  }

  const pivotMap = new Map();
  let runSkeleton = '';
  let runFailCount = 0;
  let firstFailedInRun = null;

  for (let i = 0; i < timeline.length; i += 1) {
    const ev = timeline[i];
    if (ev.kind !== 'cmd') {
      runSkeleton = '';
      runFailCount = 0;
      firstFailedInRun = null;
      continue;
    }

    if (ev.exitCode !== 0) {
      if (ev.segment.skeleton === runSkeleton) {
        runFailCount += 1;
      } else {
        runSkeleton = ev.segment.skeleton;
        runFailCount = 1;
        firstFailedInRun = ev;
      }

      if (runFailCount >= 3 && firstFailedInRun) {
        let recovered = null;
        let seenCmds = 0;
        for (let j = i + 1; j < timeline.length && seenCmds < PIVOT_LOOKAHEAD_COMMANDS; j += 1) {
          const next = timeline[j];
          if (next.kind === 'edit') break;
          seenCmds += 1;
          if (next.exitCode === 0 && next.segment.family === ev.segment.family) {
            recovered = next;
            break;
          }
        }
        if (recovered) {
          const sig = `loop:${ev.segment.skeleton}=>${recovered.segment.skeleton}`;
          if (!pivotMap.has(sig)) {
            pivotMap.set(sig, {
              kind: 'loop_recovery',
              sig,
              family: ev.segment.family,
              failedSkeleton: ev.segment.skeleton,
              passedSkeleton: recovered.segment.skeleton,
              failedCmd: redactCommandText(ev.segment.rawSeg, 140),
              passedCmd: redactCommandText(recovered.segment.rawSeg, 140),
              exitCode: ev.exitCode,
              loopCount: runFailCount,
              ts: recovered.ts || ev.ts,
            });
          }
        }
      }

      // Standard zero-edit Same-Family Pivot Pair check
      let seenCmds = 0;
      for (let j = i + 1; j < timeline.length && seenCmds < PIVOT_LOOKAHEAD_COMMANDS; j += 1) {
        const next = timeline[j];
        if (next.kind === 'edit') break; // Abort on any edit to eliminate TDD red->green noise
        seenCmds += 1;
        if (next.exitCode !== 0) continue;
        if (next.segment.family === ev.segment.family && next.segment.skeleton !== ev.segment.skeleton) {
          const sig = `${ev.segment.skeleton} => ${next.segment.skeleton}`;
          if (!pivotMap.has(sig)) {
            pivotMap.set(sig, {
              kind: 'pivot',
              sig,
              family: ev.segment.family,
              failedSkeleton: ev.segment.skeleton,
              passedSkeleton: next.segment.skeleton,
              failedCmd: redactCommandText(ev.segment.rawSeg, 140),
              passedCmd: redactCommandText(next.segment.rawSeg, 140),
              exitCode: ev.exitCode,
              loopCount: 1,
              ts: next.ts || ev.ts,
            });
          }
          break;
        }
      }
    } else {
      runSkeleton = '';
      runFailCount = 0;
      firstFailedInRun = null;
    }
  }

  return {
    exists: true,
    skippedSelfEcho: false,
    topicHeader,
    pivotPairs: Array.from(pivotMap.values()),
    userInterventions,
    lastEventMs,
  };
}
