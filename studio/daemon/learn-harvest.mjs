/**
 * AGY Studio — Zero-LLM Cross-Session Learn Signal Harvester (`studio/daemon/learn-harvest.mjs`)
 *
 * Pure ESM leaf module (fs-injectable for hermetic tests I8).
 * Strictly NEVER inspects model `thinking` / `rawThinking` / `PLANNER_RESPONSE.content` prose
 * or raw tool stdout/stderr bodies (Invariant I12 + prompt-injection firewall I11).
 */
import { execFile } from 'node:child_process';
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

const EXPLICIT_CORRECTION_RE =
  /(?:不对|错了|改错|(?<!要)不要|别用|别再|别改|别把|改为|换成|不是这个|不是.{1,20}吗|重来|忘了|忘掉|太杂乱|太多了?|浮夸|没有多少|怎么看是|为什么.{0,12}(?:不是|没|会)|请改|应该用|应该改|去掉|删掉|清理掉|不然|注意.{0,10}(?:别|(?<!要)不要|不是))|\b(?:wrong|instead\s+of|use\s+\S+\s+instead|don['’]?t|do\s+not|shouldn['’]?t|revert|stop\s+doing|forgot|missed|broken|not\s+what|never\s+use|always\s+use|too\s+noisy|cluttered)\b/i;

const ROT_SKIP_CHARS_RE = /[\s|'"`;&><*?{}\[\]$!\\()]/;
const ROT_RULE_DOC_MAX = 25;
const ROT_CANDIDATE_MAX = 40;
const ROT_FINDING_MAX = 20;
const ROT_DOC_MAX_BYTES = 512 * 1024;
const ROT_KNOWN_PREFIX_RE =
  /(?:^|[\s(])((?:studio|core|remote|user|scripts|test|docs|src|apps|packages|lib|\.agents)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+(?::\d+(?:[:,-]\d+)*|#L\d+(?:-L?\d+)?)?)(?=$|[\s),.;\]])/g;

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

function parseCoalescedTranscriptSteps(loaded, { checkedFirstUserEcho = false, includeGenericHeaders = false } = {}) {
  const steps = [];
  const userSlotByStepIdx = new Map();
  let lastEventMs = 0;
  let seenFirstUser = checkedFirstUserEcho;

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
    const hasExplicitStepIdx = Number.isInteger(raw.step_index) && raw.step_index >= 0;
    const stepIndex = Number.isInteger(raw.step_index) ? raw.step_index : loaded.truncated ? i + 1 : i;
    const createdAtMs = parseIsoTimestampMs(raw.created_at);
    if (createdAtMs > lastEventMs) lastEventMs = createdAtMs;

    if (type === 'USER_INPUT') {
      if (!seenFirstUser) {
        seenFirstUser = true;
        if (isLearnEchoTranscript(raw.content)) {
          return { skippedSelfEcho: true, steps: [], lastEventMs };
        }
      }
      const rawStr = typeof raw.content === 'string' ? raw.content.trim() : '';
      const rawSynthetic =
        /^(?:The following is a <SYSTEM_MESSAGE>|\[(?:Message|board|plan review|MAGA\b|AGY Studio\b))/i.test(rawStr);
      const cleanedRaw = source === 'USER_EXPLICIT' || source === 'USER' ? cleanHumanUserText(raw.content) : '';
      const cleaned = source === 'USER_EXPLICIT' && !rawSynthetic ? cleanedRaw : '';
      const isSynthetic =
        rawSynthetic ||
        !cleaned ||
        SYNTHETIC_USER_PREFIX_RE.test(cleaned) ||
        /<untrusted_(?:reference|historical_evidence)/i.test(cleaned);
      const userStep = {
        type,
        source,
        status,
        stepIndex,
        createdAtMs,
        cleanedRaw,
        cleaned,
        isSynthetic,
      };
      if (hasExplicitStepIdx) {
        const prevSlot = userSlotByStepIdx.get(raw.step_index);
        if (
          prevSlot !== undefined &&
          (prevSlot === steps.length - 1 ||
            (steps[prevSlot]?.cleanedRaw && userStep.cleanedRaw.startsWith(steps[prevSlot].cleanedRaw)))
        ) {
          steps[prevSlot] = userStep;
          continue;
        }
        userSlotByStepIdx.set(raw.step_index, steps.length);
      }
      steps.push(userStep);
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      // Strictly project ONLY tool_calls; never inspect thinking, rawThinking, thought, or content prose (I12).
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
      const callId =
        typeof raw.tool_call_id === 'string' ? raw.tool_call_id : typeof raw.call_id === 'string' ? raw.call_id : '';
      if (includeGenericHeaders) {
        // Inspect ONLY the header lines (timestamps + exitCode); never ingest tool output body (I11).
        const header = parseGenericResultHeader(raw.content);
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
      } else {
        // Never inspect raw stdout/stderr bodies (I12 + firewall); keep only call status & ID.
        steps.push({ type, source, status, stepIndex, createdAtMs, callId });
      }
    }
  }

  return { skippedSelfEcho: false, steps, lastEventMs };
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

  let checkedFirstUserEcho = false;
  let topicHeader = '';
  let headStepZeroIntervention = null;

  // When a large transcript (>maxBytes) was tail-sliced, scan the 64KB head first so Step 0
  // self-echo sentinels (<LEARN> / [agy-learn-pack:v1]) and the session topicHeader are never missed.
  if (loaded.truncated && loaded.headLines.length > 0) {
    let seenHeadStepIdx = null;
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
        if (seenHeadStepIdx !== null && headIdx !== seenHeadStepIdx) break;
        seenHeadStepIdx = Number.isInteger(headRaw.step_index) && headRaw.step_index >= 0 ? headRaw.step_index : -1;
        const headSrc = String(headRaw.source || '');
        if ((headSrc === 'USER_EXPLICIT' || headSrc === 'USER') && headIdx === 0) {
          const cleanedHead = cleanHumanUserText(headRaw.content);
          if (cleanedHead) {
            topicHeader = redactCommandText(cleanedHead, 160);
            headStepZeroIntervention = isHumanCorrectionTurn(cleanedHead, 0)
              ? {
                  stepIndex: 0,
                  text: redactCommandText(cleanedHead, 280),
                  ts: parseIsoTimestampMs(headRaw.created_at),
                }
              : null;
          }
        }
        if (seenHeadStepIdx < 0) break;
      }
    }
  }

  const parsed = parseCoalescedTranscriptSteps(loaded, {
    checkedFirstUserEcho,
    includeGenericHeaders: true,
  });
  if (parsed.skippedSelfEcho) return { ...empty, exists: true, skippedSelfEcho: true };

  const { steps, lastEventMs } = parsed;
  const userInterventions = headStepZeroIntervention ? [headStepZeroIntervention] : [];
  for (const step of steps) {
    if (step.type !== 'USER_INPUT' || (step.source !== 'USER_EXPLICIT' && step.source !== 'USER')) continue;
    if (step.stepIndex === 0 && step.cleanedRaw && !topicHeader) {
      topicHeader = redactCommandText(step.cleanedRaw, 160);
    }
    if (isHumanCorrectionTurn(step.cleanedRaw, step.stepIndex) && userInterventions.length < maxUserTurns) {
      if (!(step.stepIndex === 0 && userInterventions.some((u) => u.stepIndex === 0))) {
        userInterventions.push({
          stepIndex: step.stepIndex,
          text: redactCommandText(step.cleanedRaw, 280),
          ts: step.createdAtMs,
        });
      }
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

function resolveTranscriptInput(
  cidOrPath,
  { brainDir = ANTIGRAVITY_BRAIN_DIR, fsImpl = fs, maxBytes = DEFAULT_MAX_HARVEST_BYTES, cid: explicitCid = '' } = {}
) {
  const raw = typeof cidOrPath === 'string' ? cidOrPath.trim() : '';
  if (!raw) return { loaded: { exists: false, truncated: false, headLines: [], lines: [] }, cid: '' };

  const looksLikePath = raw.endsWith('.jsonl') || raw.includes('/') || raw.includes('\\');
  if (!looksLikePath) {
    const cleanCid = path.basename(raw);
    if (!SAFE_CID_RE.test(cleanCid)) {
      return { loaded: { exists: false, truncated: false, headLines: [], lines: [] }, cid: '' };
    }
    const logsDir = path.join(brainDir, cleanCid, '.system_generated', 'logs');
    const fullPath = path.join(logsDir, 'transcript_full.jsonl');
    const compactPath = path.join(logsDir, 'transcript.jsonl');
    let loaded = readTranscriptLinesInjected(fullPath, fsImpl, maxBytes);
    if (!loaded.exists) {
      loaded = readTranscriptLinesInjected(compactPath, fsImpl, maxBytes);
    }
    return { loaded, cid: String(explicitCid || cleanCid) };
  }

  const normalized = raw.replace(/\\/g, '/');
  const brainMatch = normalized.match(/(?:^|\/)brain\/([^/]+)\//);
  const derivedCid = String(explicitCid || (brainMatch ? brainMatch[1] : path.posix.basename(normalized, '.jsonl')));
  const loaded = readTranscriptLinesInjected(raw, fsImpl, maxBytes);
  return { loaded, cid: derivedCid };
}

function normalizeStructuredEditTarget(rawPath, repoRoot = '') {
  const raw = String(rawPath || '').trim();
  if (!raw) return { editPath: '', artifactPath: '' };
  const fwd = raw.replace(/\\/g, '/');

  const brainMdMatch = fwd.match(/(?:^|\/)brain\/[^/]+\/([^/]+\.md)/i);
  if (brainMdMatch) {
    const artifact = redactCommandText(sanitizeInline(brainMdMatch[1], 120), 120);
    return { editPath: '', artifactPath: artifact };
  }

  let relOrBase = '';
  if (repoRoot) {
    const normRoot = String(repoRoot).trim().replace(/\\/g, '/').replace(/\/+$/, '');
    const isCaseInsensitive =
      process.platform === 'darwin' || process.platform === 'win32' || /^[A-Za-z]:\//.test(normRoot);
    const cmpFwd = isCaseInsensitive ? fwd.toLowerCase() : fwd;
    const cmpRoot = isCaseInsensitive ? normRoot.toLowerCase() : normRoot;
    if (normRoot && cmpFwd.startsWith(`${cmpRoot}/`)) {
      relOrBase = fwd.slice(normRoot.length + 1);
    }
  }
  if (!relOrBase) {
    if (!fwd.startsWith('/') && !fwd.startsWith('~') && !/^[A-Za-z]:\//.test(fwd)) {
      relOrBase = fwd.replace(/^\.\//, '');
    } else {
      const repoTail = fwd.match(
        /(?:^|\/)((?:studio|core|remote|user|scripts|test|docs|src|apps|packages|lib|\.agents)\/[^/].*)$/
      );
      relOrBase = repoTail ? repoTail[1] : path.posix.basename(fwd);
    }
  }

  const safePath = redactCommandText(sanitizeInline(relOrBase, 140), 140);
  if (!safePath) return { editPath: '', artifactPath: '' };
  const artifactPath = /\.md$/i.test(safePath) ? safePath : '';
  return { editPath: safePath, artifactPath };
}

/**
 * Extract structured prior-action -> user-correction pairs without ever reading CoT prose or tool stdout.
 */
export function extractCorrectionOutcomePairs(
  cidOrPath,
  {
    brainDir = ANTIGRAVITY_BRAIN_DIR,
    fsImpl = fs,
    maxBytes = DEFAULT_MAX_HARVEST_BYTES,
    maxPairs = 8,
    repoRoot = '',
    cid = '',
  } = {}
) {
  const empty = { exists: false, skippedSelfEcho: false, pairs: [] };
  const { loaded, cid: effectiveCid } = resolveTranscriptInput(cidOrPath, { brainDir, fsImpl, maxBytes, cid });
  if (loaded.headEchoSentinel) return { exists: true, skippedSelfEcho: true, pairs: [] };
  if (!loaded.exists || (loaded.lines.length === 0 && loaded.headLines.length === 0)) return empty;

  let checkedFirstUserEcho = false;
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
        checkedFirstUserEcho = true;
        if (isLearnEchoTranscript(headRaw.content)) {
          return { exists: true, skippedSelfEcho: true, pairs: [] };
        }
        break;
      }
    }
  }

  const parsed = parseCoalescedTranscriptSteps(loaded, {
    checkedFirstUserEcho,
    includeGenericHeaders: false,
  });
  if (parsed.skippedSelfEcho) return { exists: true, skippedSelfEcho: true, pairs: [] };
  const { steps, lastEventMs } = parsed;

  const pairs = [];
  let episodeEdits = [];
  let episodeCommands = [];
  let episodeArtifacts = [];
  const capPairs = Math.max(1, Number(maxPairs) || 8);

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.type === 'PLANNER_RESPONSE') {
      if (!step.toolCalls?.length) continue;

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

      let turnEditsAdded = 0;
      let turnCmdsAdded = 0;
      let turnArtifactsAdded = 0;

      for (let k = 0; k < step.toolCalls.length; k += 1) {
        const tc = step.toolCalls[k];
        let matched = tc.id ? byCallId.get(tc.id) || null : null;
        let pairReliable = Boolean(matched);
        if (!matched && positionalExact) {
          matched = turnGenerics[k] || null;
          pairReliable = Boolean(matched);
        }

        if (EDIT_TOOL_NAMES.has(tc.name)) {
          if (pairReliable && matched?.status === 'ERROR') continue;
          const rawTarget =
            [tc.args?.Path, tc.args?.TargetFile, tc.args?.path, tc.args?.file_path, tc.args?.AbsolutePath].find(
              (v) => typeof v === 'string' && v.trim()
            ) || '';
          const { editPath, artifactPath } = normalizeStructuredEditTarget(rawTarget, repoRoot);
          if (editPath && turnEditsAdded < 4) {
            if (!episodeEdits.includes(editPath)) {
              episodeEdits.push(editPath);
              turnEditsAdded += 1;
            }
          }
          if (artifactPath && turnArtifactsAdded < 3) {
            if (!episodeArtifacts.includes(artifactPath)) {
              episodeArtifacts.push(artifactPath);
              turnArtifactsAdded += 1;
            }
          }
          continue;
        }

        if (tc.name === 'run_command') {
          const rawCmd = String(tc.args?.CommandLine || tc.args?.command || '').trim();
          if (!rawCmd || turnCmdsAdded >= 3) continue;
          const redacted = redactCommandText(rawCmd, 120);
          if (redacted && !episodeCommands.includes(redacted)) {
            episodeCommands.push(redacted);
            turnCmdsAdded += 1;
          }
        }
      }
      continue;
    }

    if (step.type === 'USER_INPUT' && step.source === 'USER_EXPLICIT') {
      if (!step.isSynthetic) {
        const hasAction =
          episodeEdits.length > 0 || episodeCommands.length > 0 || episodeArtifacts.length > 0;
        const core = step.cleaned.replace(/^[\s"'`.,!?。，！？：:;-]+|[\s"'`.,!?。，！？：:;-]+$/g, '').trim();
        const isAckOrSlash = !core || BARE_ACK_OR_CMD_RE.test(core);
        const isCorrection =
          !isAckOrSlash && (EXPLICIT_CORRECTION_RE.test(core) || CROSS_SESSION_OPENER_RE.test(core));

        if (hasAction && isCorrection && pairs.length < capPairs) {
          pairs.push({
            cid: effectiveCid,
            stepIndex: step.stepIndex,
            ts: step.createdAtMs || lastEventMs,
            priorEditedFiles: episodeEdits.slice(-4),
            priorCommands: episodeCommands.slice(-3),
            priorArtifacts: episodeArtifacts.slice(-3),
            userCorrection: redactCommandText(step.cleaned, 240),
          });
        }
      }
      // Every real USER_EXPLICIT turn concludes the preceding assistant episode.
      episodeEdits = [];
      episodeCommands = [];
      episodeArtifacts = [];
    }
  }

  return { exists: true, skippedSelfEcho: false, pairs };
}

function normalizeAndFilterRotCandidate(rawToken) {
  let token = String(rawToken || '').trim();
  if (!token || token.length > 200) return '';
  if (ROT_SKIP_CHARS_RE.test(token)) return '';
  if (token.includes('://') || /^(?:https?|wss?|ftp|file|mailto):/i.test(token)) return '';
  if (token.includes('...') || token.includes('..')) return '';
  if (token.startsWith('/') || token.startsWith('~') || token.startsWith('-')) return '';
  if (/^[A-Za-z]:/.test(token)) return '';

  if (token.startsWith('./')) token = token.slice(2);
  token = token.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?:[:,-]\d+)*$/, '');
  if (!token || token.includes(':') || token.includes('#')) return '';
  if (!token.includes('/') || token.startsWith('/') || token.endsWith('/') || token.includes('//')) return '';
  if (token === '.git' || token.startsWith('.git/') || token.startsWith('node_modules/')) return '';

  const segs = token.split('/');
  if (segs.length < 2) return '';
  for (const s of segs) {
    if (!s || s === '.' || s === '..') return '';
  }

  const firstSeg = segs[0];
  if (/\.(?:com|org|net|io|dev|edu|gov|cn|rs|ai)$/i.test(firstSeg)) return '';
  if (/^v?\d+(?:\.\d+)+$/i.test(firstSeg)) return '';

  const lastSeg = segs[segs.length - 1];
  const extMatch = lastSeg.match(/^[A-Za-z0-9._-]+\.([A-Za-z0-9]{1,12})$/);
  if (!extMatch || !/[A-Za-z]/.test(extMatch[1])) return '';

  return token;
}

function extractCandidatesFromMarkdown(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && /^[`~\s]*$/.test(trimmed)) {
        fenceChar = '';
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;

    const lineNumber = i + 1;
    // 1. Inspect backticked spans first
    const backtickRe = /`([^`\n]+)`/g;
    let bm;
    while ((bm = backtickRe.exec(line)) !== null) {
      const cand = normalizeAndFilterRotCandidate(bm[1]);
      if (cand) out.push({ relPath: cand, lineNumber });
    }

    // 2. Inspect remaining line text (excluding backticks & URLs) for markdown links / known repo paths
    const strippedLine = line.replace(/`[^`\n]+`/g, ' ').replace(/https?:\/\/\S+/gi, ' ');
    const linkRe = /\]\(([^)\s]+)\)/g;
    let lm;
    while ((lm = linkRe.exec(strippedLine)) !== null) {
      const cand = normalizeAndFilterRotCandidate(lm[1]);
      if (cand) out.push({ relPath: cand, lineNumber });
    }
    ROT_KNOWN_PREFIX_RE.lastIndex = 0;
    let km;
    while ((km = ROT_KNOWN_PREFIX_RE.exec(strippedLine)) !== null) {
      const cand = normalizeAndFilterRotCandidate(km[1]);
      if (cand) out.push({ relPath: cand, lineNumber });
    }
  }
  return out;
}

function discoverRuleAndSkillDocs(absRepo, fsImpl, maxDocs = ROT_RULE_DOC_MAX) {
  const docs = [];
  const tryPush = (rel) => {
    if (docs.length >= maxDocs) return;
    const abs = path.join(absRepo, ...rel.split('/'));
    if (!fsImpl.existsSync(abs)) return;
    try {
      if (typeof fsImpl.statSync === 'function' && !fsImpl.statSync(abs).isFile()) return;
      docs.push({ rel, abs });
    } catch {}
  };

  tryPush('AGENTS.md');
  tryPush('GEMINI.md');

  const skillsRoot = path.join(absRepo, '.agents', 'skills');
  if (docs.length < maxDocs && fsImpl.existsSync(skillsRoot)) {
    try {
      const entries = fsImpl
        .readdirSync(skillsRoot, { withFileTypes: true })
        .filter((ent) => ent && (typeof ent.isDirectory === 'function' ? ent.isDirectory() : true))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      for (const ent of entries) {
        if (docs.length >= maxDocs) break;
        const name = String(ent.name || '').trim();
        if (!name || name.startsWith('.')) continue;
        tryPush(`.agents/skills/${name}/SKILL.md`);
      }
    } catch {}
  }
  return docs;
}

async function runRotGitCommand(absRepo, args, timeoutMs, execGitImpl) {
  if (typeof execGitImpl === 'function') {
    try {
      const res = await execGitImpl(absRepo, args, timeoutMs);
      if (res === null || res === undefined) return { exitCode: 1, stdout: '', error: false };
      if (typeof res === 'string') return { exitCode: 0, stdout: res, error: false };
      if (typeof res === 'object') {
        const exitCode = Number.isInteger(res.exitCode)
          ? res.exitCode
          : Number.isInteger(res.status)
            ? res.status
            : 0;
        return { exitCode, stdout: String(res.stdout || ''), error: exitCode >= 2 };
      }
      return { exitCode: 1, stdout: '', error: false };
    } catch (err) {
      const code = typeof err?.code === 'number' ? err.code : 128;
      return { exitCode: code, stdout: String(err?.stdout || ''), error: typeof err?.code !== 'number' || code >= 2 };
    }
  }

  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', absRepo, '--no-optional-locks', ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
      (err, stdout) => {
        if (!err) {
          resolve({ exitCode: 0, stdout: String(stdout || ''), error: false });
          return;
        }
        const code = typeof err.code === 'number' ? err.code : 128;
        resolve({
          exitCode: code,
          stdout: String(stdout || ''),
          error: Boolean(err.killed) || typeof err.code !== 'number' || code >= 2,
        });
      }
    );
  });
}

/**
 * Scan repo AGENTS.md / GEMINI.md / .agents/skills/<name>/SKILL.md for deleted git-tracked paths.
 */
export async function scanRuleStructuralRot(repoRoot, opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  const execGitImpl = typeof opts.execGitImpl === 'function' ? opts.execGitImpl : null;
  const maxDocs = Math.max(1, Number(opts.maxDocs) || ROT_RULE_DOC_MAX);
  const maxCandidates = Math.max(1, Number(opts.maxCandidates) || ROT_CANDIDATE_MAX);
  const maxFindings = Math.max(1, Number(opts.maxFindings) || ROT_FINDING_MAX);
  const gitTimeoutMs = Math.max(200, Number(opts.gitTimeoutMs) || 1500);

  const rawRoot = String(repoRoot || '').trim();
  if (!rawRoot) return { ok: false, repoRoot: '', scannedFiles: [], findings: [] };
  const absRepo = path.resolve(rawRoot);
  if (!fsImpl.existsSync(absRepo)) return { ok: false, repoRoot: '', scannedFiles: [], findings: [] };

  const docs = discoverRuleAndSkillDocs(absRepo, fsImpl, maxDocs);
  const scannedFiles = docs.map((d) => d.rel);
  if (docs.length === 0) {
    return { ok: true, repoRoot: absRepo, scannedFiles: [], findings: [] };
  }

  const candidateMap = new Map();
  const existsCache = new Map();

  for (const doc of docs) {
    let rawText = '';
    try {
      rawText = fsImpl.readFileSync(doc.abs, 'utf8');
    } catch {
      continue;
    }
    if (rawText.length > ROT_DOC_MAX_BYTES) rawText = rawText.slice(0, ROT_DOC_MAX_BYTES);
    const extracted = extractCandidatesFromMarkdown(rawText);
    for (const item of extracted) {
      if (candidateMap.has(item.relPath)) continue;
      if (candidateMap.size >= maxCandidates) break;
      let existsOnDisk = existsCache.get(item.relPath);
      if (existsOnDisk === undefined) {
        existsOnDisk = fsImpl.existsSync(path.join(absRepo, ...item.relPath.split('/')));
        existsCache.set(item.relPath, existsOnDisk);
      }
      if (!existsOnDisk) {
        candidateMap.set(item.relPath, { ruleFile: doc.rel, lineNumber: item.lineNumber });
      }
    }
    if (candidateMap.size >= maxCandidates) break;
  }

  if (candidateMap.size === 0) {
    return { ok: true, repoRoot: absRepo, scannedFiles, findings: [] };
  }

  if (!execGitImpl) {
    const revRes = await runRotGitCommand(absRepo, ['rev-parse', '--is-inside-work-tree'], gitTimeoutMs, null);
    if (revRes.error || revRes.exitCode !== 0 || revRes.stdout.trim() !== 'true') {
      return { ok: true, repoRoot: absRepo, scannedFiles, findings: [] };
    }
  }

  const findings = [];
  for (const [missingPath, meta] of candidateMap.entries()) {
    if (findings.length >= maxFindings) break;
    const ignRes = await runRotGitCommand(absRepo, ['check-ignore', '-q', '--', missingPath], gitTimeoutMs, execGitImpl);
    // check-ignore exits 0 when ignored, 1 when not ignored, >=2/error on fatal git failure
    if (ignRes.error || ignRes.exitCode === 0 || ignRes.exitCode > 1) continue;

    const logRes = await runRotGitCommand(
      absRepo,
      ['log', 'HEAD', '--diff-filter=D', '-n', '1', '--format=%H', '--', missingPath],
      gitTimeoutMs,
      execGitImpl
    );
    if (logRes.error || logRes.exitCode !== 0) continue;
    const sha = logRes.stdout.trim();
    if (!/^[0-9a-f]{7,64}$/i.test(sha)) continue;

    findings.push({
      ruleFile: meta.ruleFile,
      missingPath,
      lineNumber: meta.lineNumber,
    });
  }

  return { ok: true, repoRoot: absRepo, scannedFiles, findings };
}
