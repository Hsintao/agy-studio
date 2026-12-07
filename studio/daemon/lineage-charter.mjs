/**
 * Persistent Multi-Hop Lineage Charter, Phase Detector & Repo Doc-Drift Engine
 * (`studio/daemon/lineage-charter.mjs`).
 *
 * Acyclic leaf service imported by `anchors-service.mjs`:
 * - Walks `handoff-lineage.json` back to `Hop 0` (`rootCid`) so the original user goal and
 *   earlier `brain/<hopCid>/*.md` artifacts never evaporate across 2–8+ handoff hops.
 * - Maintains `<stateDir>/lineage-charter/<rootCid>.json` incrementally via per-hop byte watermarks:
 *   1. Authoritative Spine (0ms deterministic): Hop-0 root goal, `(proposalAnchor, userVerdict)` pairs
 *      with explicit `[superseded_by: <cid>#<step>]` pivot tags, negative-knowledge / taste guardrails,
 *      active sub-worktree path discovery, and `DISCUSS_PENDING` vs `EXECUTING` phase classification.
 *   2. Non-Blocking Derived Layer (optional background Flash/Carbon pass): enriches `derivedSummary`
 *      asynchronously without delaying Handoff clicks by 1ms; strictly zero CoT inspection (Invariant I12).
 * - Scans repo `AGENTS.md` / `GEMINI.md` / `ENV.md` for literal `KEY=VALUE` drift against newer user
 *   verdicts and applies user-approved patches atomically with SHA-256 CAS + primary-`main` protection.
 */
import { redactSensitiveText } from '../../core/shared/redact.mjs';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJsonOrFallback, writeAtomicUtf8 } from '../../core/daemon/env.mjs';
import {
  CHARTER_ID_PREFIXES,
  resolveAnchorPaths,
  sha1Short,
} from '../../core/shared/anchor-paths.mjs';
import {
  PINNED_TARGET_ID_PREFIX,
  applyPinnedTargetsToGoal,
  extractPinnedQuantitativeTargets,
  mergeDistilledSummaryIntoDoc,
  mergePinnedTargets,
  resolveLineageChainTip,
  textJaccard,
} from './charter-evidence.mjs';
import { resolveHandoffLineageForCid } from './handoff-lineage.mjs';
import {
  sanitizeUntrustedSummaryBlock,
  unwrapHandoffUserRequestLines,
} from './handoff-transcript.mjs';
import {
  CHARTER_DISTILL_VERSION,
  buildCleanFallbackCharter,
  cleanCharterSnippet,
  collectChainDistillEvidence,
  distillCharterWithFlash,
  isNoiseUserTurn,
} from './charter-distill.mjs';
import {
  loadProjectSuggestionsConfig,
} from './project-suggestions.mjs';

export const CHARTER_SCHEMA_VERSION = 1;

const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const MAX_HOP_SCAN_BYTES = 2 * 1024 * 1024;
const MAX_STORED_DECISIONS = 24;
const MAX_RENDERED_DECISIONS = 12;
const MAX_STORED_GUARDRAILS = 16;
const MAX_RENDERED_GUARDRAILS = 8;
const MAX_STORED_MILESTONES = 20;
const MAX_STORED_USER_ITEMS = 16;
const MAX_DISMISSED_IDS = 64;
const MAX_CHAIN_ARTIFACTS = 12;
const MAX_DOC_DRIFTS = 8;
const MAX_DOC_FILE_BYTES = 128 * 1024;
const VALID_MILESTONE_STATUSES = new Set(['pending', 'active', 'done']);
const VALID_PHASE_OVERRIDES = new Set(['', 'DISCUSS_PENDING', 'EXECUTING']);
const realpathNative = fs.realpathSync.native || fs.realpathSync;

const EDIT_AND_PATH_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'read_file',
  'run_command',
]);

const SYNTHETIC_HANDOFF_HEADER_RE =
  /^#\s*(?:Milestone Continuation|Fork\s*&\s*Race Contender Assignment)\b/i;

const SYNTHETIC_SYSTEM_INPUT_RE =
  /^(?:\[(?:Message|board|plan review|MAGA\b|AGY Studio\b)|The following is a <SYSTEM_MESSAGE>)/i;

const STATUS_POLL_NOISE_RE =
  /^(?:\/compact\b|查询进度[。！!？?]*|看下进度[。！!？?]*|看看进度[。！!？?]*|检查进度[。！!？?]*|现在什么进度[？?]*|跑完了吗[？?]*|check\s+(?:progress|status)\.?|status\s*\??)$/i;

const SHORT_APPROVAL_RE =
  /^(?:好|好的|可以|行|同意|没问题|通过|按推荐(?:的)?(?:方案|方式)?(?:来|做|执行)?|选(?:择)?推荐(?:的)?(?:方案|方式)?|开始(?:吧|落地)?|直接(?:开始|做|合入|落地)|继续|ok|okay|yes|sounds good|approved|lgtm|go ahead|proceed|[1-4]\.\s*(?:同意|可以|选推荐)|选\s*[A-D1-4])\s*[。！!]*$/i;

const EXPLICIT_EXEC_APPROVAL_RE =
  /(?:同意|按推荐|选择推荐|开始(?:落地|执行|做|跑|实现)?|直接(?:做|改|跑|合入|部署|落地)|先做|继续(?:执行|推进)?|照这个来|按方案\s*[A-D1-4]|选\s*[A-D1-4]|go ahead|proceed|ship it|approved|let['’]?s do|implement)/i;

const GUARDRAIL_CUE_RE =
  /(?:(?<!要)不要|别再|禁止|严禁|不准|切勿|必须|务必|强制|严格对齐|统一用|一律|never\b|do\s+not\b|don['’]t\b|must\s+(?:always|never|not)\b|strictly\b|avoid\b)/i;

const PIVOT_CUE_RE =
  /(?:改为|切成|切换为|换成|放弃|不再|只跑|只看|仅保留|冻结|调整为|instead\s+of|switch\s+to|drop\b|abandon\b|freeze\b|only\s+run)/i;

const ASSISTANT_PENDING_PROPOSAL_RE =
  /(?:需要你(?:拍板|确认|决定|选择)|请(?:确认|选择|拍板|告知)|是否同意|你更倾向于|等待你(?:确认|拍板|回复)|待(?:你)?拍板|(?:方案|选项)\s*[A-C1-3]\s*[：:·(（]|Wave\s*1[AB]\b|Option\s+[A-C1-3]\b|Which\s+(?:option|approach)|Would\s+you\s+like\s+me\s+to|Please\s+confirm\s+whether)/i;

const DOC_CANDIDATE_REL_PATHS = ['AGENTS.md', 'ENV.md', 'GEMINI.md', 'docs/ENV.md'];

const inFlightDistillations = new Set();
const distillCooldowns = new Map(); // charterFile -> { ts, hash }
const DISTILL_FAIL_COOLDOWN_MS = 30_000;

function getSafeCid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(s) ? path.basename(s) : '';
}

function getCharterDir(stateDir) {
  return path.join(stateDir, 'lineage-charter');
}

function getCharterFilePath(stateDir, rootCid) {
  return path.join(getCharterDir(stateDir), `${rootCid}.json`);
}

function stripHandoffPromptToUserFocus(rawReq) {
  const text = String(rawReq || '').trim();
  if (!text) return '';
  if (!SYNTHETIC_HANDOFF_HEADER_RE.test(text)) return text;
  const hdrMatches = [...text.matchAll(/^##\s+Next Instruction\b[^\n]*(?:\n|$)/gim)];
  if (hdrMatches.length === 0) return '';
  const lastHdr = hdrMatches[hdrMatches.length - 1];
  const afterHdr = text.slice((lastHdr.index || 0) + lastHdr[0].length).trim();
  if (
    !afterHdr ||
    /continue directly with the unfinished next step/i.test(afterHdr) ||
    /wait for my next instruction/i.test(afterHdr) ||
    /Summarize the pending options/i.test(afterHdr)
  ) {
    return '';
  }
  return afterHdr
    .replace(/^Verify repository ground truth[^\n]*\n?/i, '')
    .trim();
}

function summarizeAssistantProposalAnchor(assistantText, maxLen = 220) {
  const raw = String(assistantText || '').trim();
  if (!raw) return '';
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*#>+]+\s*/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  // Prefer option / decision lines near the end of the assistant reply
  const decisionLines = lines.filter((l) =>
    /(?:方案|选项|Option|Wave|推荐|1\.|2\.|3\.|是否|确认|拍板|\?|？)/i.test(l)
  );
  const picked = (decisionLines.length > 0 ? decisionLines.slice(-3) : lines.slice(-2)).join(' / ');
  const cleaned = redactSensitiveText(picked).replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function extractTopicKeyFromVerdict(text) {
  const s = String(text || '');
  const kvMatch = s.match(/\b([A-Za-z][A-Za-z0-9_]{1,31})\s*[:=]\s*([^\s,，。；;]+)/);
  if (kvMatch) return `kv:${kvMatch[1].toLowerCase()}`;
  if (/\b(?:FA2|flash[_-]?attention|SDPA)\b/i.test(s)) return 'topic:attention_backend';
  if (/\b(?:GBS|global[_-]?batch[_-]?size)\b/i.test(s)) return 'topic:global_batch_size';
  if (/\b(?:MME-RW|mmerealworld)\b/i.test(s)) return 'topic:mmerw_eval_split';
  if (/\bQwen3(?:\.5|-VL)?\b/i.test(s)) return 'topic:qwen_family';
  return '';
}

function extractKeyValueAssertions(text) {
  const out = [];
  const src = String(text || '');
  if (!src || SYNTHETIC_HANDOFF_HEADER_RE.test(src)) return out;

  // 1. Explicit KEY=VALUE or KEY: VALUE tokens (e.g., GBS=128, PID=48291, MAX_LR=1e-4)
  const kvRe = /\b([A-Za-z][A-Za-z0-9_]{1,31})\s*=\s*([A-Za-z0-9._/-]{1,48})\b/g;
  let m;
  while ((m = kvRe.exec(src)) !== null) {
    const key = m[1];
    const value = m[2];
    if (/^(?:https?|file|conversation|id|step|line)$/i.test(key)) continue;
    out.push({ kind: 'kv', key, value, quote: src.slice(0, 140) });
  }

  // 2. Attention backend canonical pivot (FA2 <-> SDPA)
  if (
    /(?:切(?:换)?|改(?:用)?|用|开启|启用|锁死|统一)\s*(?:为|成)?\s*(?:FA2|flash_attention_2)\b/i.test(src) &&
    !/不要\s*FA2/i.test(src)
  ) {
    out.push({ kind: 'token_swap', key: 'attention_backend', fromToken: 'SDPA', value: 'FA2', quote: src.slice(0, 140) });
  } else if (/(?:切(?:换)?回|改为|改用)\s*SDPA\b/i.test(src)) {
    out.push({ kind: 'token_swap', key: 'attention_backend', fromToken: 'FA2', value: 'SDPA', quote: src.slice(0, 140) });
  }

  return out;
}

function resolveGitWorktreeRootFromPath(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string' || !path.isAbsolute(candidatePath)) return null;
  let cur = candidatePath;
  try {
    const st = fs.statSync(cur, { throwIfNoEntry: false });
    if (!st) {
      cur = path.dirname(cur);
      if (!fs.existsSync(cur)) return null;
    } else if (!st.isDirectory()) {
      cur = path.dirname(cur);
    }
    cur = realpathNative(cur);
  } catch {
    return null;
  }

  for (let depth = 0; depth < 24; depth += 1) {
    const dotGit = path.join(cur, '.git');
    try {
      const gst = fs.statSync(dotGit, { throwIfNoEntry: false });
      if (gst) {
        if (gst.isFile()) {
          const ptr = fs.readFileSync(dotGit, 'utf8').trim();
          const m = ptr.match(/^gitdir:\s*(.+)$/im);
          if (m && m[1]) {
            const gitDir = path.resolve(cur, m[1].trim());
            let commonDir = path.resolve(gitDir, '..', '..');
            try {
              const cf = path.join(gitDir, 'commondir');
              if (fs.existsSync(cf)) {
                const rel = fs.readFileSync(cf, 'utf8').trim();
                if (rel) commonDir = path.resolve(gitDir, rel);
              }
            } catch {}
            const realCommon = fs.existsSync(commonDir) ? realpathNative(commonDir) : commonDir;
            const mainRoot = path.basename(realCommon) === '.git' ? path.dirname(realCommon) : cur;
            return { topLevel: cur, mainRoot, isLinkedWorktree: cur !== mainRoot };
          }
        }
        if (gst.isDirectory()) {
          return { topLevel: cur, mainRoot: cur, isLinkedWorktree: false };
        }
      }
    } catch {}
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

function parseCoalescedJsonlSteps(lines) {
  const steps = [];
  const userSlotByStepIdx = new Map();
  for (const line of lines) {
    let step;
    try {
      step = JSON.parse(line);
    } catch {
      continue;
    }
    if (!step || typeof step !== 'object') continue;
    if (step.type === 'USER_INPUT' && Number.isInteger(step.step_index) && step.step_index >= 0) {
      const prevSlot = userSlotByStepIdx.get(step.step_index);
      if (prevSlot !== undefined) {
        steps[prevSlot] = step;
        continue;
      }
      userSlotByStepIdx.set(step.step_index, steps.length);
    }
    steps.push(step);
  }
  return steps;
}

function scanHopTranscriptSignals(cid, transcriptPath, { startOffset = 0, isRootHop = false } = {}) {
  const result = {
    nextOffset: startOffset,
    fileSize: 0,
    hopFirstGoal: '',
    decisions: [],
    guardrails: [],
    pinnedTargets: [],
    kvAssertions: [],
    observedPaths: [],
    lastSubstantiveUser: null,
    lastSubstantiveAssistant: null,
    lastStepIdx: 0,
  };
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return result;

  let st;
  try {
    st = fs.statSync(transcriptPath);
  } catch {
    return result;
  }
  if (!st.isFile() || st.size <= 0) return result;
  result.fileSize = st.size;

  const fd = fs.openSync(transcriptPath, 'r');
  try {
    // 1. Root goal scan from head when on Hop 0 and not yet captured
    if (isRootHop) {
      const headLen = Math.min(st.size, 96 * 1024);
      const headBuf = Buffer.allocUnsafe(headLen);
      const nHead = fs.readSync(fd, headBuf, 0, headLen, 0);
      if (nHead > 0) {
        const headStr = headBuf.subarray(0, nHead).toString('utf8');
        const headLines = headStr.split(/\r?\n/).filter(Boolean);
        for (const step of parseCoalescedJsonlSteps(headLines)) {
          if ((step?.source === 'USER_EXPLICIT' || step?.source === 'USER') && step?.type === 'USER_INPUT') {
            const rawLines = unwrapHandoffUserRequestLines(step.content);
            if (!rawLines || STATUS_POLL_NOISE_RE.test(rawLines) || SYNTHETIC_SYSTEM_INPUT_RE.test(rawLines)) continue;
            const unwrapped = stripHandoffPromptToUserFocus(rawLines).replace(/\s+/g, ' ').trim();
            if (unwrapped) {
              result.hopFirstGoal = sanitizeUntrustedSummaryBlock(redactSensitiveText(unwrapped), 900);
              break;
            }
          }
        }
      }
    }

    // 2. Bounded incremental or tail scan (never reads `thinking` / `rawThinking` — Invariant I12)
    let readStart = Number(startOffset) >= 0 && startOffset <= st.size ? startOffset : 0;
    let partialFirstLine = false;
    if (st.size - readStart > MAX_HOP_SCAN_BYTES) {
      readStart = st.size - MAX_HOP_SCAN_BYTES;
      partialFirstLine = true;
    }
    const readLen = st.size - readStart;
    if (readLen <= 0) {
      result.nextOffset = st.size;
      return result;
    }

    const buf = Buffer.allocUnsafe(readLen);
    const bytesRead = fs.readSync(fd, buf, 0, readLen, readStart);
    if (bytesRead <= 0) return result;
    const slice = buf.subarray(0, bytesRead);
    const lastNl = slice.lastIndexOf(0x0a);
    if (lastNl === -1) return result;

    let startIdx = 0;
    if (partialFirstLine) {
      const firstNl = slice.indexOf(0x0a);
      if (firstNl === -1 || firstNl >= lastNl) {
        result.nextOffset = readStart + lastNl + 1;
        return result;
      }
      startIdx = firstNl + 1;
    }

    result.nextOffset = readStart + lastNl + 1;
    const lines = slice.subarray(startIdx, lastNl + 1).toString('utf8').split(/\r?\n/).filter(Boolean);

    let prevAssistantContent = '';
    for (const step of parseCoalescedJsonlSteps(lines)) {
      const stepIdx = Number(step.step_index) || 0;
      if (stepIdx > result.lastStepIdx) result.lastStepIdx = stepIdx;

      if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE') {
        const content = typeof step.content === 'string' ? step.content.trim() : '';
        if (content) {
          prevAssistantContent = content;
          result.lastSubstantiveAssistant = {
            stepIdx,
            text: content,
          };
        }
        if (Array.isArray(step.tool_calls)) {
          for (const tc of step.tool_calls) {
            if (!tc || !EDIT_AND_PATH_TOOLS.has(tc.name)) continue;
            const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
            const p = args.Path || args.TargetFile || args.path || args.Cwd || args.cwd || '';
            if (typeof p === 'string' && path.isAbsolute(p)) {
              result.observedPaths.push(p);
            } else if (tc.name === 'run_command') {
              const cmd = String(args.CommandLine || args.command || '');
              const cdMatch = cmd.match(/(?:^|\s)cd\s+["']?(\/[^"'\s;&|]+)/);
              if (cdMatch && cdMatch[1]) result.observedPaths.push(cdMatch[1]);
            }
          }
        }
        continue;
      }

      if ((step.source === 'USER_EXPLICIT' || step.source === 'USER') && step.type === 'USER_INPUT') {
        const rawLines = unwrapHandoffUserRequestLines(step.content);
        if (!rawLines || STATUS_POLL_NOISE_RE.test(rawLines) || SYNTHETIC_SYSTEM_INPUT_RE.test(rawLines)) continue;
        const cleanReq = stripHandoffPromptToUserFocus(rawLines).replace(/\s+/g, ' ').trim();
        if (!cleanReq || STATUS_POLL_NOISE_RE.test(cleanReq)) continue;

        const redactedVerdict = sanitizeUntrustedSummaryBlock(redactSensitiveText(cleanReq), 420);
        if (!redactedVerdict) continue;

        result.lastSubstantiveUser = {
          stepIdx,
          text: redactedVerdict,
        };

        // Filter polling/continue nudges from entering durable Charter decisions/milestones
        if (isNoiseUserTurn(cleanReq)) {
          continue;
        }

        const needsAnchor =
          SHORT_APPROVAL_RE.test(cleanReq) ||
          cleanReq.length <= 36 ||
          /^(?:\d+\.\s*[^\n]{1,24}\s*)+$/.test(cleanReq);
        const proposalAnchor =
          needsAnchor && prevAssistantContent ? summarizeAssistantProposalAnchor(prevAssistantContent, 200) : '';

        const topicKey = extractTopicKeyFromVerdict(cleanReq);
        const isPivot = PIVOT_CUE_RE.test(cleanReq);
        result.decisions.push({
          hopCid: cid,
          stepIdx,
          proposalAnchor,
          userVerdict: redactedVerdict,
          topicKey,
          isPivot,
          supersededBy: '',
        });

        if (GUARDRAIL_CUE_RE.test(cleanReq)) {
          result.guardrails.push({
            hopCid: cid,
            stepIdx,
            rule: sanitizeUntrustedSummaryBlock(redactSensitiveText(cleanReq), 280),
          });
        }

        const kvs = extractKeyValueAssertions(cleanReq);
        for (const kv of kvs) {
          result.kvAssertions.push({ ...kv, hopCid: cid, stepIdx });
        }

        if (step.source === 'USER_EXPLICIT') {
          const targets = extractPinnedQuantitativeTargets([
            {
              source: step.source,
              type: step.type,
              content: step.content,
              stepIdx,
              hopCid: cid,
              ts: step.created_at ? Date.parse(step.created_at) || 0 : 0,
            },
          ]);
          if (targets.length > 0) {
            result.pinnedTargets = mergePinnedTargets(result.pinnedTargets, targets);
          }
        }
      }
    }
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
  }
  return result;
}

function mergeDecisionsWithSupersession(existingDecisions, newDecisions) {
  const combined = [...existingDecisions];
  const idxByKey = new Map();
  combined.forEach((d, idx) => idxByKey.set(`${d.hopCid}:${d.stepIdx}`, idx));

  for (const dec of newDecisions) {
    const idKey = `${dec.hopCid}:${dec.stepIdx}`;
    const existingIdx = idxByKey.get(idKey);
    if (existingIdx !== undefined) {
      const prevEntry = combined[existingIdx];
      combined[existingIdx] = {
        ...dec,
        proposalAnchor: dec.proposalAnchor || prevEntry.proposalAnchor || '',
        supersededBy: prevEntry.supersededBy || dec.supersededBy || '',
      };
      if (dec.topicKey || dec.isPivot) {
        for (let i = 0; i < existingIdx; i += 1) {
          const prev = combined[i];
          if (!prev.supersededBy && dec.topicKey && prev.topicKey && prev.topicKey === dec.topicKey) {
            prev.supersededBy = `${dec.hopCid.slice(0, 8)}#${dec.stepIdx}`;
          }
        }
      }
      continue;
    }
    idxByKey.set(idKey, combined.length);

    if (dec.topicKey || dec.isPivot) {
      for (const prev of combined) {
        if (prev.supersededBy) continue;
        if (dec.topicKey && prev.topicKey && prev.topicKey === dec.topicKey) {
          prev.supersededBy = `${dec.hopCid.slice(0, 8)}#${dec.stepIdx}`;
        }
      }
    }
    combined.push({ ...dec });
  }

  return combined.slice(-MAX_STORED_DECISIONS);
}

function mergeGuardrails(existingGuardrails, newGuardrails) {
  const combined = [...existingGuardrails];
  const idxByKey = new Map();
  combined.forEach((g, idx) => idxByKey.set(`${g.hopCid}:${g.stepIdx}`, idx));
  for (const g of newGuardrails) {
    const k = `${g.hopCid}:${g.stepIdx}`;
    const existingIdx = idxByKey.get(k);
    if (existingIdx !== undefined) {
      combined[existingIdx] = { ...g };
      continue;
    }
    idxByKey.set(k, combined.length);
    combined.push({ ...g });
  }
  return combined.slice(-MAX_STORED_GUARDRAILS);
}

export function classifyHandoffPhase({
  cleanNextStep = '',
  waitForInput = false,
  lastUser = null,
  lastAssistant = null,
} = {}) {
  if (waitForInput === true) return 'DISCUSS_PENDING';
  if (String(cleanNextStep || '').trim()) return 'EXECUTING';
  if (!lastAssistant || !lastAssistant.text) return 'EXECUTING';

  // If the user spoke AFTER the last assistant turn with an approval/instruction, phase is EXECUTING
  if (lastUser && Number(lastUser.stepIdx) > Number(lastAssistant.stepIdx)) {
    if (EXPLICIT_EXEC_APPROVAL_RE.test(lastUser.text) || !/\?|？/.test(lastUser.text)) {
      return 'EXECUTING';
    }
  }

  const tail = String(lastAssistant.text).slice(-1600);
  if (ASSISTANT_PENDING_PROPOSAL_RE.test(tail)) {
    return 'DISCUSS_PENDING';
  }
  // Trailing direct question from assistant at the end of reply (excluding URLs or markdown links)
  const trimmedLines = tail
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\[Open the Swarm UI\]/i.test(l));
  const lastLine = trimmedLines[trimmedLines.length - 1] || '';
  if ((/[？?]\s*$/.test(lastLine) && !/^https?:\/\//i.test(lastLine)) && lastLine.length >= 8) {
    return 'DISCUSS_PENDING';
  }
  return 'EXECUTING';
}

function collectChainBrainArtifacts(brainDir, hopCids) {
  if (!brainDir || !Array.isArray(hopCids) || hopCids.length === 0) return [];
  const byName = new Map();
  for (let hopIdx = 0; hopIdx < hopCids.length; hopIdx += 1) {
    const hCid = hopCids[hopIdx];
    const convDir = path.join(brainDir, hCid);
    let entries = [];
    try {
      entries = fs.readdirSync(convDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.md') || ent.name.startsWith('.')) continue;
      const fullPath = path.join(convDir, ent.name);
      try {
        const st = fs.statSync(fullPath);
        const prev = byName.get(ent.name);
        if (!prev || st.mtimeMs >= prev.mtimeMs) {
          byName.set(ent.name, {
            name: ent.name,
            path: fullPath,
            bytes: st.size,
            mtimeMs: st.mtimeMs,
            hopCid: hCid,
            hopIndex: hopIdx,
          });
        }
      } catch {}
    }
  }
  return Array.from(byName.values())
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
    .slice(0, MAX_CHAIN_ARTIFACTS);
}

const GIT_TRACKED_CACHE_TTL_MS = 20_000;
const GIT_TRACKED_CACHE_MAX = 64;
const gitTrackedRepoCache = new Map(); // canonicalRepo -> { indexStamp, ts, trackedSet }

function resolveRepoGitIndexStamp(canonicalRepo) {
  const dotGit = path.join(canonicalRepo, '.git');
  try {
    const gst = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (!gst) return { hasDotGit: false, indexStamp: 'no_dotgit' };
    let indexPath = '';
    if (gst.isDirectory()) {
      indexPath = path.join(dotGit, 'index');
    } else if (gst.isFile()) {
      const ptr = fs.readFileSync(dotGit, 'utf8').trim();
      const m = ptr.match(/^gitdir:\s*(.+)$/im);
      if (m && m[1]) {
        indexPath = path.join(path.resolve(canonicalRepo, m[1].trim()), 'index');
      }
    }
    if (!indexPath) return { hasDotGit: true, indexStamp: 'unknown_dotgit' };
    const ist = fs.statSync(indexPath, { throwIfNoEntry: false });
    if (ist && ist.isFile()) {
      return { hasDotGit: true, indexStamp: `${ist.mtimeMs}:${ist.size}` };
    }
    return { hasDotGit: true, indexStamp: 'missing_index' };
  } catch {
    return { hasDotGit: false, indexStamp: 'stat_error' };
  }
}

function getTrackedFilesForRepoSync(repoDir) {
  if (!repoDir || typeof repoDir !== 'string') return null;
  let canonicalRepo = path.resolve(repoDir);
  try {
    canonicalRepo = realpathNative(canonicalRepo);
  } catch {
    return null;
  }

  const { hasDotGit, indexStamp } = resolveRepoGitIndexStamp(canonicalRepo);
  const now = Date.now();
  const cached = gitTrackedRepoCache.get(canonicalRepo);
  if (cached && cached.indexStamp === indexStamp && now - cached.ts < GIT_TRACKED_CACHE_TTL_MS) {
    gitTrackedRepoCache.delete(canonicalRepo);
    gitTrackedRepoCache.set(canonicalRepo, cached);
    return cached.trackedSet;
  }

  let trackedSet = null;
  try {
    const out = execFileSync('git', ['--no-optional-locks', '-C', canonicalRepo, 'ls-files', '-z'], {
      encoding: 'utf8',
      timeout: 600,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    trackedSet = new Set();
    if (out) {
      for (const entry of out.split('\0')) {
        if (entry) trackedSet.add(entry.replace(/\\/g, '/'));
      }
    }
  } catch {
    if (hasDotGit) {
      return null;
    }
    trackedSet = new Set();
  }

  if (gitTrackedRepoCache.size >= GIT_TRACKED_CACHE_MAX) {
    const oldest = gitTrackedRepoCache.keys().next().value;
    if (oldest !== undefined) gitTrackedRepoCache.delete(oldest);
  }
  gitTrackedRepoCache.set(canonicalRepo, { indexStamp, ts: now, trackedSet });
  return trackedSet;
}

function isFileGitTrackedSync(repoDir, relPath) {
  const trackedSet = getTrackedFilesForRepoSync(repoDir);
  if (!trackedSet || !relPath) return false;
  const norm = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '');
  return trackedSet.has(norm);
}

export function detectRepoDocDrift(gitRoots, kvAssertions = []) {
  const workDir = gitRoots?.topLevel || gitRoots?.mainRoot || '';
  if (!workDir || !fs.existsSync(workDir) || !Array.isArray(kvAssertions) || kvAssertions.length === 0) {
    return [];
  }
  const isLinkedWorktree = Boolean(gitRoots?.mainRoot && gitRoots?.topLevel && gitRoots.mainRoot !== gitRoots.topLevel);

  // Deduplicate assertions keeping the latest value per key
  const latestByKey = new Map();
  for (const item of kvAssertions) {
    if (!item?.key || !item?.value) continue;
    latestByKey.set(item.key.toLowerCase(), item);
  }
  if (latestByKey.size === 0) return [];

  const drifts = [];
  for (const relPath of DOC_CANDIDATE_REL_PATHS) {
    if (drifts.length >= MAX_DOC_DRIFTS) break;
    const absPath = path.join(workDir, relPath);
    let st;
    try {
      st = fs.statSync(absPath, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!st || !st.isFile() || st.size <= 0 || st.size > MAX_DOC_FILE_BYTES) continue;

    let rawContent = '';
    let fileSha256 = '';
    try {
      const buf = fs.readFileSync(absPath);
      fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
      rawContent = buf.toString('utf8');
    } catch {
      continue;
    }

    const tracked = isFileGitTrackedSync(workDir, relPath);
    const canApplyInPlace = isLinkedWorktree || !tracked;
    const blockedReason = canApplyInPlace ? '' : 'tracked_on_main';
    const lines = rawContent.split(/\r?\n/);

    for (const [, assertion] of latestByKey) {
      if (drifts.length >= MAX_DOC_DRIFTS) break;
      if (assertion.kind === 'kv') {
        const escKey = assertion.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const lineAssignRe = new RegExp(`(\\b${escKey}\\s*=\\s*)([A-Za-z0-9._/-]+)\\b`);
        for (let i = 0; i < lines.length; i += 1) {
          const m = lines[i].match(lineAssignRe);
          if (!m) continue;
          const docVal = m[2];
          if (docVal === assertion.value) break;
          const newLine = lines[i].replace(lineAssignRe, `$1${assertion.value}`);
          drifts.push({
            id: sha1Short(`${relPath}:${i + 1}:${assertion.key}:${assertion.value}`),
            relPath,
            absPath,
            lineNo: i + 1,
            key: assertion.key,
            docValue: docVal,
            sessionValue: assertion.value,
            oldLine: redactSensitiveText(lines[i]).slice(0, 160),
            newLine: redactSensitiveText(newLine).slice(0, 160),
            rawOldLine: lines[i],
            rawNewLine: newLine,
            expectedSha256: fileSha256,
            isGitTracked: tracked,
            canApplyInPlace,
            blockedReason,
          });
          break;
        }
      } else if (assertion.kind === 'token_swap' && assertion.fromToken) {
        const escFrom = assertion.fromToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const tokRe = new RegExp(`\\b${escFrom}\\b`);
        for (let i = 0; i < lines.length; i += 1) {
          if (!tokRe.test(lines[i])) continue;
          if (lines[i].includes(assertion.value)) continue;
          const newLine = lines[i].replace(tokRe, assertion.value);
          drifts.push({
            id: sha1Short(`${relPath}:${i + 1}:${assertion.key}:${assertion.value}`),
            relPath,
            absPath,
            lineNo: i + 1,
            key: assertion.key,
            docValue: assertion.fromToken,
            sessionValue: assertion.value,
            oldLine: redactSensitiveText(lines[i]).slice(0, 160),
            newLine: redactSensitiveText(newLine).slice(0, 160),
            rawOldLine: lines[i],
            rawNewLine: newLine,
            expectedSha256: fileSha256,
            isGitTracked: tracked,
            canApplyInPlace,
            blockedReason,
          });
          break;
        }
      }
    }
  }
  return drifts;
}

export function applyApprovedDocDriftPatches(gitRoots, drifts = [], approvedIds = null, { userInitiated = false } = {}) {
  if (!userInitiated) return { ok: false, error: 'user_approval_required', applied: [] };
  const workDir = gitRoots?.topLevel || gitRoots?.mainRoot || '';
  if (!workDir || !fs.existsSync(workDir)) return { ok: true, applied: [] };
  const realWorkDir = realpathNative(workDir);

  const allowSet = Array.isArray(approvedIds) ? new Set(approvedIds) : null;
  const byFile = new Map();
  for (const d of Array.isArray(drifts) ? drifts : []) {
    if (!d || !d.canApplyInPlace || !d.absPath || !d.expectedSha256) continue;
    if (allowSet && !allowSet.has(d.id)) continue;
    const list = byFile.get(d.absPath) || [];
    list.push(d);
    byFile.set(d.absPath, list);
  }

  const applied = [];
  const skipped = [];
  for (const [absPath, items] of byFile.entries()) {
    try {
      const lst = fs.lstatSync(absPath);
      if (!lst.isFile() || lst.isSymbolicLink()) {
        skipped.push({ path: absPath, reason: 'not_regular_file' });
        continue;
      }
      const realTarget = realpathNative(absPath);
      const relCheck = path.relative(realWorkDir, realTarget);
      if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
        skipped.push({ path: absPath, reason: 'outside_worktree' });
        continue;
      }
      const buf = fs.readFileSync(realTarget);
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualSha !== items[0].expectedSha256) {
        skipped.push({ path: items[0].relPath, reason: 'sha256_cas_mismatch' });
        continue;
      }
      const text = buf.toString('utf8');
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = text.split(/\r?\n/);
      let fileChanged = false;
      for (const patch of items) {
        const idx = Number(patch.lineNo) - 1;
        if (idx >= 0 && idx < lines.length && lines[idx] === patch.rawOldLine && typeof patch.rawNewLine === 'string') {
          lines[idx] = patch.rawNewLine;
          fileChanged = true;
          applied.push({ id: patch.id, relPath: patch.relPath, lineNo: patch.lineNo, key: patch.key, value: patch.sessionValue });
        }
      }
      if (fileChanged) {
        writeAtomicUtf8(realTarget, lines.join(eol));
      }
    } catch {
      skipped.push({ path: absPath, reason: 'write_failed' });
    }
  }
  return { ok: true, applied, skipped };
}

function scheduleBackgroundCharterDistill(charterFile, doc, evidence, opts = {}) {
  const cfg = loadProjectSuggestionsConfig(opts);
  const fetchImpl = opts.charterFetchImpl || null;
  if (!cfg?.apiKey) return { scheduled: false, reason: 'no_api_key' };
  if (!fetchImpl && process.env.NODE_TEST_CONTEXT) return { scheduled: false, reason: 'test_guard' };
  if (inFlightDistillations.has(charterFile)) return { scheduled: false, reason: 'in_flight' };
  if (!evidence?.hops?.length) return { scheduled: false, reason: 'empty_evidence' };

  const nowMs = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const curDerived = doc.derivedSummary;
  if (
    !opts.forceDistill &&
    !opts.forceMidHopRefresh &&
    curDerived?.distillVersion === CHARTER_DISTILL_VERSION &&
    curDerived?.evidenceHash === evidence.evidenceHash
  ) {
    return { scheduled: false, reason: 'already_fresh' };
  }

  const cd = distillCooldowns.get(charterFile);
  if (!opts.forceDistill && cd && cd.hash === evidence.evidenceHash && nowMs - cd.ts < DISTILL_FAIL_COOLDOWN_MS) {
    return { scheduled: false, reason: 'cooldown' };
  }

  // Ensure charter JSON exists on disk before async distill completes
  try {
    if (!fs.existsSync(charterFile)) {
      fs.mkdirSync(path.dirname(charterFile), { recursive: true });
      writeAtomicUtf8(charterFile, `${JSON.stringify(doc, null, 2)}\n`);
    }
  } catch {}

  const startedAtMs = nowMs;
  inFlightDistillations.add(charterFile);
  void distillCharterWithFlash(evidence, { ...opts, prevDerived: opts.prevDerived || curDerived || null, now: nowMs })
    .then((res) => {
      if (!res?.ok || !res.distilled) {
        distillCooldowns.set(charterFile, { ts: nowMs, hash: evidence.evidenceHash });
        return;
      }
      distillCooldowns.delete(charterFile);
      const latestRaw = readJsonOrFallback(charterFile, null);
      const latestDoc = normalizeStoredCharterDoc(latestRaw || doc, doc.rootCid);
      const latestDerived = latestDoc.derivedSummary;
      const latestDerivedTs = Number(latestDerived?.derivedAtMs || latestDerived?.distilledAtMs || 0);
      if (
        latestDerived &&
        latestDerivedTs > startedAtMs &&
        latestDerived.evidenceHash !== evidence.evidenceHash
      ) {
        return;
      }
      const mergedDoc = mergeDistilledSummaryIntoDoc(latestDoc, {
        distilled: res.distilled,
        rootUserGoal: doc.rootUserGoal,
        now: Number(opts.now) > 0 ? Number(opts.now) : Date.now(),
      });
      writeAtomicUtf8(charterFile, `${JSON.stringify(mergedDoc, null, 2)}\n`);
    })
    .catch(() => {
      distillCooldowns.set(charterFile, { ts: nowMs, hash: evidence.evidenceHash });
    })
    .finally(() => {
      inFlightDistillations.delete(charterFile);
    });
  return { scheduled: true, reason: 'started' };
}

function normalizeCharterText(raw, maxLen = 200) {
  return sanitizeUntrustedSummaryBlock(redactSensitiveText(String(raw || '')), maxLen)
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMilestoneEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 120) : '';
  const text = normalizeCharterText(raw.text, 160);
  if (!id || !text) return null;
  const status = VALID_MILESTONE_STATUSES.has(raw.status) ? raw.status : 'pending';
  const stage = typeof raw.stage === 'string' ? raw.stage.trim().slice(0, 16) : '';
  return {
    id,
    ...(stage ? { stage } : {}),
    text,
    status,
    hopIndex: Number.isFinite(Number(raw.hopIndex)) ? Math.max(0, Math.floor(Number(raw.hopIndex))) : 0,
    source: raw.source === 'user' ? 'user' : raw.source === 'distilled' ? 'distilled' : 'auto',
    updatedAtMs: Number(raw.updatedAtMs) > 0 ? Math.floor(Number(raw.updatedAtMs)) : 0,
  };
}

function normalizeStoredCharterDoc(stored, rootCid) {
  const valid = stored && typeof stored === 'object' && stored.schema === CHARTER_SCHEMA_VERSION;
  const rawDismissed = valid && Array.isArray(stored.dismissedIds) ? stored.dismissedIds : [];
  const dismissedIds = [];
  const seenDismissed = new Set();
  for (const id of rawDismissed) {
    const clean = typeof id === 'string' ? id.trim().slice(0, 120) : '';
    if (clean && !seenDismissed.has(clean)) {
      seenDismissed.add(clean);
      dismissedIds.push(clean);
    }
  }
  const rawMilestones = valid && Array.isArray(stored.milestones) ? stored.milestones : [];
  const milestones = rawMilestones.map(normalizeMilestoneEntry).filter(Boolean).slice(-MAX_STORED_MILESTONES);
  const rawUserGuardrails = valid && Array.isArray(stored.userGuardrails) ? stored.userGuardrails : [];
  const userGuardrails = rawUserGuardrails
    .filter((g) => g && typeof g === 'object' && typeof g.id === 'string' && g.id.trim())
    .map((g) => ({
      id: g.id.trim().slice(0, 120),
      rule: normalizeCharterText(g.rule, 200),
      createdAtMs: Number(g.createdAtMs) > 0 ? Math.floor(Number(g.createdAtMs)) : 0,
    }))
    .filter((g) => g.rule)
    .slice(-MAX_STORED_USER_ITEMS);
  const rawUserTombstones = valid && Array.isArray(stored.userTombstones) ? stored.userTombstones : [];
  const userTombstones = rawUserTombstones
    .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && t.id.trim())
    .map((t) => ({
      id: t.id.trim().slice(0, 120),
      text: normalizeCharterText(t.text, 200),
      createdAtMs: Number(t.createdAtMs) > 0 ? Math.floor(Number(t.createdAtMs)) : 0,
    }))
    .filter((t) => t.text)
    .slice(-MAX_STORED_USER_ITEMS);
  const rawDismissedTexts = valid && Array.isArray(stored.dismissedTexts) ? stored.dismissedTexts : [];
  const dismissedTexts = [];
  const seenDismissedText = new Set();
  for (const item of rawDismissedTexts) {
    const rawTxt =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object'
          ? item.text || item.rule || ''
          : '';
    const clean = normalizeCharterText(rawTxt, 200);
    if (!clean) continue;
    const norm = clean.toLowerCase();
    if (seenDismissedText.has(norm)) continue;
    seenDismissedText.add(norm);
    dismissedTexts.push(clean);
  }
  const rawPinnedTargets = valid && Array.isArray(stored.pinnedTargets) ? stored.pinnedTargets : [];
  const pinnedTargets = rawPinnedTargets
    .filter(
      (t) =>
        t &&
        typeof t === 'object' &&
        typeof t.id === 'string' &&
        t.id.startsWith(PINNED_TARGET_ID_PREFIX) &&
        typeof t.key === 'string' &&
        t.key.trim()
    )
    .map((t) => ({
      id: t.id.trim().slice(0, 64),
      key: t.key.trim().slice(0, 80),
      text: cleanCharterSnippet(t.text, 80, { stripUuid: true }),
      stepIdx: Number.isFinite(Number(t.stepIdx)) ? Math.max(0, Math.floor(Number(t.stepIdx))) : 0,
      hopCid: typeof t.hopCid === 'string' ? t.hopCid.trim().slice(0, 128) : '',
      ts: Number(t.ts) > 0 ? Math.floor(Number(t.ts)) : 0,
    }))
    .filter((t) => t.text && !seenDismissed.has(t.id))
    .slice(-4);
  const rawEvidenceCache =
    valid &&
    stored.hopEvidenceCache &&
    typeof stored.hopEvidenceCache === 'object' &&
    !Array.isArray(stored.hopEvidenceCache)
      ? stored.hopEvidenceCache
      : {};
  const hopEvidenceCache = {};
  for (const [k, v] of Object.entries(rawEvidenceCache)) {
    const hCid = getSafeCid(k);
    if (!hCid || !v || typeof v !== 'object' || !v.evidence || typeof v.evidence !== 'object') continue;
    hopEvidenceCache[hCid] = {
      size: Number(v.size) >= 0 ? Math.floor(Number(v.size)) : 0,
      evidence: v.evidence,
    };
  }
  return {
    schema: CHARTER_SCHEMA_VERSION,
    rootCid,
    rootUserGoal: valid && typeof stored.rootUserGoal === 'string' ? stored.rootUserGoal : '',
    userGoalOverride: valid && typeof stored.userGoalOverride === 'string' ? stored.userGoalOverride : '',
    revision: valid && Number.isFinite(Number(stored.revision)) ? Math.max(0, Math.floor(Number(stored.revision))) : 0,
    hopWatermarks: valid && stored.hopWatermarks && typeof stored.hopWatermarks === 'object' ? { ...stored.hopWatermarks } : {},
    hopEvidenceCache,
    decisions: valid && Array.isArray(stored.decisions) ? stored.decisions.map((d) => ({ ...d })) : [],
    guardrails: valid && Array.isArray(stored.guardrails) ? stored.guardrails.map((g) => ({ ...g })) : [],
    pinnedTargets,
    kvAssertions: valid && Array.isArray(stored.kvAssertions) ? stored.kvAssertions.slice(-24) : [],
    derivedSummary: valid && stored.derivedSummary && typeof stored.derivedSummary === 'object' ? stored.derivedSummary : null,
    milestones,
    userGuardrails,
    userTombstones,
    dismissedIds: dismissedIds.slice(-MAX_DISMISSED_IDS),
    dismissedTexts: dismissedTexts.slice(-MAX_DISMISSED_IDS),
    phaseOverride: valid && VALID_PHASE_OVERRIDES.has(stored.phaseOverride) ? stored.phaseOverride : '',
    lastUserEditSummary: valid && typeof stored.lastUserEditSummary === 'string' ? stored.lastUserEditSummary.slice(0, 240) : '',
    updatedAtMs: valid && Number(stored.updatedAtMs) > 0 ? Math.floor(Number(stored.updatedAtMs)) : 0,
  };
}

function matchesDismissedText(text, dismissedTexts) {
  if (!text || !Array.isArray(dismissedTexts) || dismissedTexts.length === 0) return false;
  return dismissedTexts.some((dt) => textJaccard(text, dt) >= 0.6);
}

function resolveCharterMilestones({ doc, hopNodes, evidence, dismissedSet }) {
  const hasV3 = doc.derivedSummary?.distillVersion === CHARTER_DISTILL_VERSION;
  const baseList = hasV3 && Array.isArray(doc.derivedSummary.milestones) && doc.derivedSummary.milestones.length > 0
    ? doc.derivedSummary.milestones
    : buildCleanFallbackCharter({
        hopNodes,
        evidence,
        rootUserGoal: doc.userGoalOverride || doc.rootUserGoal,
        dismissedSet,
      }).milestones;

  const storedList = Array.isArray(doc.milestones) ? doc.milestones : [];
  const storedById = new Map();
  const userCustom = [];
  for (const m of storedList) {
    if (!m || dismissedSet.has(m.id)) continue;
    storedById.set(m.id, m);
    if (m.source === 'user') {
      userCustom.push(m);
    }
  }

  const ordered = [];
  const seenIds = new Set();
  for (const m of baseList) {
    if (!m || !m.id || dismissedSet.has(m.id) || seenIds.has(m.id)) continue;
    if (m.source !== 'user' && matchesDismissedText(m.text, doc.dismissedTexts)) continue;
    seenIds.add(m.id);
    const override = storedById.get(m.id);
    ordered.push(
      override
        ? {
            ...m,
            status: override.status,
            updatedAtMs: override.updatedAtMs || m.updatedAtMs || 0,
          }
        : {
            ...m,
            stage: m.stage || `H${m.hopIndex ?? 0}`,
          }
    );
  }
  for (const u of userCustom) {
    if (seenIds.has(u.id)) continue;
    seenIds.add(u.id);
    ordered.push(u);
  }
  return ordered.slice(-MAX_STORED_MILESTONES);
}

function buildMergedGuardrails(doc, dismissedSet) {
  const out = [];
  const seenText = new Set();
  const pushUnique = (item) => {
    if (!item?.id || !item?.rule || dismissedSet.has(item.id)) return;
    if (item.source !== 'user' && matchesDismissedText(item.rule, doc.dismissedTexts)) return;
    const key = item.rule.toLowerCase();
    if (seenText.has(key)) return;
    seenText.add(key);
    out.push(item);
  };
  for (const g of doc.userGuardrails || []) {
    pushUnique({ id: g.id, rule: g.rule, source: 'user', createdAtMs: g.createdAtMs || 0 });
  }
  const hasV3 = doc.derivedSummary?.distillVersion === CHARTER_DISTILL_VERSION;
  const guardrailIds = doc.derivedSummary?.guardrailIds;
  if (hasV3) {
    const v3Guards = Array.isArray(doc.derivedSummary.guardrails)
      ? doc.derivedSummary.guardrails
      : doc.derivedSummary.activeInvariants || [];
    for (const s of v3Guards) {
      const clean = normalizeCharterText(s, 140);
      if (!clean) continue;
      if (dismissedSet.has(`${CHARTER_ID_PREFIXES.legacyInvariant}${sha1Short(s)}`)) continue;
      const id =
        guardrailIds?.[clean] ||
        guardrailIds?.[s] ||
        `${CHARTER_ID_PREFIXES.distilledGuardrail}${sha1Short(clean)}`;
      pushUnique({ id, rule: clean, source: 'distilled' });
    }
    return out;
  }
  for (const s of doc.derivedSummary?.activeInvariants || []) {
    const clean = normalizeCharterText(s, 160);
    if (clean) pushUnique({ id: `${CHARTER_ID_PREFIXES.legacyInvariant}${sha1Short(s)}`, rule: clean, source: 'derived' });
  }
  for (const g of doc.guardrails || []) {
    const id = `${CHARTER_ID_PREFIXES.autoGuardrail}${g.hopCid}#${g.stepIdx}`;
    pushUnique({ id, rule: cleanCharterSnippet(g.rule, 160, { stripUuid: true }), source: 'auto', hopCid: g.hopCid, stepIdx: g.stepIdx });
  }
  return out;
}

function buildMergedTombstones(doc, dismissedSet) {
  const out = [];
  const seenText = new Set();
  const pushUnique = (item) => {
    if (!item?.id || !item?.text || dismissedSet.has(item.id)) return;
    if (item.source !== 'user' && matchesDismissedText(item.text, doc.dismissedTexts)) return;
    const key = item.text.toLowerCase();
    if (seenText.has(key)) return;
    seenText.add(key);
    out.push(item);
  };
  for (const t of doc.userTombstones || []) {
    pushUnique({ id: t.id, text: t.text, source: 'user', createdAtMs: t.createdAtMs || 0 });
  }
  const tombstoneIds = doc.derivedSummary?.tombstoneIds;
  for (const t of doc.derivedSummary?.tombstones || []) {
    const clean = normalizeCharterText(t, 140);
    if (!clean) continue;
    const id =
      tombstoneIds?.[clean] ||
      tombstoneIds?.[t] ||
      `${CHARTER_ID_PREFIXES.distilledTombstone}${sha1Short(clean)}`;
    pushUnique({ id, text: clean, source: 'distilled' });
  }
  const hasV3 = doc.derivedSummary?.distillVersion === CHARTER_DISTILL_VERSION && (doc.derivedSummary?.tombstones?.length || 0) > 0;
  if (!hasV3) {
    for (const d of doc.decisions || []) {
      if (!d?.supersededBy) continue;
      const id = `${CHARTER_ID_PREFIXES.supersededDecision}${d.hopCid}#${d.stepIdx}`;
      const txt = normalizeCharterText(`${d.userVerdict} (superseded by ${d.supersededBy})`, 160);
      pushUnique({ id, text: txt, source: 'auto', hopCid: d.hopCid, stepIdx: d.stepIdx, supersededBy: d.supersededBy });
    }
  }
  return out;
}

function buildDeterministicDistillSignals(doc) {
  const dismissedSet = new Set(Array.isArray(doc.dismissedIds) ? doc.dismissedIds : []);
  return {
    decisionKeys: (doc.decisions || [])
      .filter(
        (d) =>
          d &&
          (d.topicKey ||
            d.isPivot ||
            d.supersededBy ||
            (d.proposalAnchor && SHORT_APPROVAL_RE.test(d.userVerdict || '')))
      )
      .map((d) => `${d.hopCid}#${d.stepIdx}:${d.supersededBy || ''}`),
    guardrailKeys: (doc.guardrails || []).map((g) => `${g.hopCid}#${g.stepIdx}`),
    pinnedTargetKeys: (doc.pinnedTargets || [])
      .filter((t) => t && !dismissedSet.has(t.id))
      .map((t) => `${t.id}:${t.text}`),
  };
}

export function syncAndBuildLineageCharter(
  cidRaw,
  paths,
  {
    gitRoots = null,
    cleanNextStep = '',
    waitForInput = false,
    persist = true,
    currentTitle = '',
    opts = {},
  } = {}
) {
  const cid = getSafeCid(cidRaw);
  if (!cid || !paths?.stateDir || !paths?.brainDir) {
    const emptyNodes = cid ? [{ hopIndex: 0, cid, title: cid.slice(0, 8), isCurrent: true }] : [];
    return {
      rootCid: cid || '',
      tipCid: cid || '',
      isAncestorView: false,
      hopIndex: 0,
      hopChainCids: cid ? [cid] : [],
      hopNodes: emptyNodes,
      tipHopNodes: emptyNodes,
      rootUserGoal: '',
      effectiveGoal: '',
      revision: 0,
      decisions: [],
      guardrails: [],
      pinnedTargets: [],
      milestones: [],
      mergedGuardrails: [],
      tombstones: [],
      phase: waitForInput ? 'DISCUSS_PENDING' : 'EXECUTING',
      activeSubWorktree: null,
      chainArtifacts: [],
      docDrifts: [],
      lastUserEditSummary: '',
      hasUserEdits: false,
      currentState: '',
      distillStatus: 'fallback',
      distilledAtMs: 0,
      charterMarkdown: '',
    };
  }

  const baseOpts = opts && typeof opts === 'object' ? opts : {};
  const lineageOpts = baseOpts.stateDir ? baseOpts : { ...baseOpts, stateDir: paths.stateDir };
  const lineage =
    baseOpts.lineageChain !== undefined ? baseOpts.lineageChain : resolveHandoffLineageForCid(cid, lineageOpts);
  const chainTip = resolveLineageChainTip(cid, lineage, {
    brainDir: paths.brainDir,
    conversationsDir: paths.conversationsDir || baseOpts.conversationsDir || '',
    currentTitle,
    opts: lineageOpts,
  });
  const rootCid = chainTip.rootCid || cid;
  const tipCid = chainTip.tipCid || cid;
  const isAncestorView = Boolean(chainTip.isAncestorView);
  const tipHopChainCids = chainTip.tipHopChainCids?.length > 0 ? chainTip.tipHopChainCids : [cid];
  const tipHopNodes =
    chainTip.tipHopNodes?.length > 0
      ? chainTip.tipHopNodes
      : [{ hopIndex: 0, cid, title: currentTitle || cid.slice(0, 8), isCurrent: true }];
  const hopChainCids = tipHopChainCids;
  const hopNodes = tipHopNodes.map((n) => ({
    ...n,
    isCurrent: n.cid === cid,
    isTip: n.cid === tipCid,
  }));
  const viewedIdx = tipHopNodes.findIndex((n) => n.cid === cid);
  const hopIndex = viewedIdx >= 0 ? viewedIdx : Math.max(0, (lineage?.ancestors || []).length);

  const charterFile = getCharterFilePath(paths.stateDir, rootCid);
  const stored = readJsonOrFallback(charterFile, null);
  const doc = normalizeStoredCharterDoc(stored, rootCid);
  const needsTargetBackfill = !(stored && Array.isArray(stored.pinnedTargets));
  const dismissedSet = new Set(doc.dismissedIds);
  const hopOrderMap = new Map(
    tipHopNodes.map((n, idx) => [n.cid, Number.isFinite(Number(n.hopIndex)) ? Number(n.hopIndex) : idx])
  );

  let lastUser = null;
  let lastAssistant = null;
  const recentObservedPaths = [];
  const scannedPinnedTargets = [];
  let dirty = false;

  for (let i = 0; i < tipHopChainCids.length; i += 1) {
    const hCid = tipHopChainCids[i];
    const tfPath = path.join(paths.brainDir, hCid, '.system_generated', 'logs', 'transcript_full.jsonl');
    const prevWm = doc.hopWatermarks[hCid] || { offset: 0, size: 0 };
    // Keep ancestor hops on the watermark skip path so rescanning an ancestor tail cannot
    // resurrect decisions pruned past MAX_STORED_DECISIONS and supersede newer tip verdicts.
    const isViewedHop = hCid === cid && !isAncestorView;
    let curSize = 0;
    try {
      curSize = fs.statSync(tfPath).size;
    } catch {
      curSize = 0;
    }

    // Re-scan active tip hop tail (last 256 KB) to always know live phase & active worktree paths,
    // while skipping already-watermarked ancestor/sibling hops in 0ms!
    // If migrating a legacy charter before `pinnedTargets`, run one-time read-only target backfill at offset 0.
    const watermarkFresh = !isViewedHop && curSize > 0 && prevWm.size === curSize && prevWm.offset === curSize && (i > 0 || doc.rootUserGoal);
    const targetBackfillOnly = watermarkFresh && needsTargetBackfill;
    if (watermarkFresh && !targetBackfillOnly) {
      continue;
    }

    const startOffset = targetBackfillOnly
      ? 0
      : isViewedHop
        ? Math.max(0, Math.min(prevWm.offset || 0, Math.max(0, curSize - 256 * 1024)))
        : prevWm.size <= curSize
          ? prevWm.offset || 0
          : 0;

    if (needsTargetBackfill && isViewedHop && curSize > 256 * 1024) {
      const backfillTipScan = scanHopTranscriptSignals(hCid, tfPath, { startOffset: 0, isRootHop: false });
      if (backfillTipScan.pinnedTargets.length > 0) {
        scannedPinnedTargets.push(...backfillTipScan.pinnedTargets);
      }
    }

    const scanned = scanHopTranscriptSignals(hCid, tfPath, {
      startOffset,
      isRootHop: i === 0 && !doc.rootUserGoal,
    });

    if (scanned.pinnedTargets.length > 0) {
      scannedPinnedTargets.push(...scanned.pinnedTargets);
    }
    if (targetBackfillOnly) {
      continue;
    }

    if (i === 0 && scanned.hopFirstGoal && !doc.rootUserGoal) {
      doc.rootUserGoal = scanned.hopFirstGoal;
      dirty = true;
    }
    if (scanned.decisions.length > 0) {
      doc.decisions = mergeDecisionsWithSupersession(doc.decisions, scanned.decisions);
      dirty = true;
    }
    if (scanned.guardrails.length > 0) {
      doc.guardrails = mergeGuardrails(doc.guardrails, scanned.guardrails);
      dirty = true;
    }
    if (scanned.kvAssertions.length > 0) {
      const idxByKv = new Map();
      doc.kvAssertions.forEach((x, idx) => idxByKv.set(`${x.hopCid}:${x.stepIdx}:${x.key}`, idx));
      for (const kv of scanned.kvAssertions) {
        const k = `${kv.hopCid}:${kv.stepIdx}:${kv.key}`;
        const existingIdx = idxByKv.get(k);
        if (existingIdx !== undefined) {
          doc.kvAssertions[existingIdx] = kv;
        } else {
          idxByKv.set(k, doc.kvAssertions.length);
          doc.kvAssertions.push(kv);
        }
      }
      doc.kvAssertions = doc.kvAssertions.slice(-24);
      dirty = true;
    }
    if (isViewedHop) {
      lastUser = scanned.lastSubstantiveUser;
      lastAssistant = scanned.lastSubstantiveAssistant;
      recentObservedPaths.push(...scanned.observedPaths.slice(-16));
    }
    if (scanned.fileSize > 0 && (prevWm.offset !== scanned.nextOffset || prevWm.size !== scanned.fileSize)) {
      doc.hopWatermarks[hCid] = { offset: scanned.nextOffset, size: scanned.fileSize };
      dirty = true;
    }
  }

  const nextPinnedTargets = mergePinnedTargets(doc.pinnedTargets, scannedPinnedTargets, {
    dismissedSet,
    hopOrderMap,
    maxTargets: 4,
  });
  if (needsTargetBackfill || JSON.stringify(nextPinnedTargets) !== JSON.stringify(doc.pinnedTargets)) {
    doc.pinnedTargets = nextPinnedTargets;
    dirty = true;
  }
  const activePinnedTargets = (doc.pinnedTargets || []).filter((t) => !dismissedSet.has(t.id));

  const deterministicSignals = buildDeterministicDistillSignals(doc);
  const evidence = collectChainDistillEvidence(tipHopNodes, paths, {
    cachedDigests: doc.hopEvidenceCache,
    deterministicSignals,
  });
  if (evidence.updatedDigests && Object.keys(evidence.updatedDigests).length > 0) {
    for (const [dCid, entry] of Object.entries(evidence.updatedDigests)) {
      doc.hopEvidenceCache[dCid] = entry;
    }
    const cacheKeys = Object.keys(doc.hopEvidenceCache);
    if (cacheKeys.length > 32) {
      const keep = new Set(tipHopChainCids);
      for (const k of cacheKeys) {
        if (!keep.has(k) && Object.keys(doc.hopEvidenceCache).length > 32) {
          delete doc.hopEvidenceCache[k];
        }
      }
    }
    dirty = true;
  }

  if (persist && dirty) {
    try {
      fs.mkdirSync(path.dirname(charterFile), { recursive: true });
      writeAtomicUtf8(charterFile, `${JSON.stringify(doc, null, 2)}\n`);
    } catch {}
  }

  const effectiveSkipDistill = Boolean(opts.skipDistill || isAncestorView);
  const hasV3 = doc.derivedSummary?.distillVersion === CHARTER_DISTILL_VERSION;
  const structuralFresh = Boolean(hasV3 && doc.derivedSummary?.evidenceHash === evidence.evidenceHash);
  const nowMs = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const prevTurnCount = Number(doc.derivedSummary?.tipUserTurnCount || 0);
  const prevDerivedAt = Number(doc.derivedSummary?.derivedAtMs || 0);
  const midHopRefreshDue = Boolean(
    hasV3 &&
      structuralFresh &&
      evidence.tipUserTurnCount - prevTurnCount >= 3 &&
      nowMs - prevDerivedAt >= 20 * 60 * 1000
  );
  const hasStoredCharter = Boolean(stored) || fs.existsSync(charterFile);
  const shouldDistill = Boolean(
    !effectiveSkipDistill &&
      (opts.triggerDistill || tipHopChainCids.length >= 2 || hasStoredCharter || doc.decisions.length >= 2)
  );
  let scheduledDistillNow = false;
  if (
    shouldDistill &&
    (!structuralFresh || midHopRefreshDue || Boolean(opts.forceDistill)) &&
    (!process.env.NODE_TEST_CONTEXT || opts.charterFetchImpl)
  ) {
    const sched = scheduleBackgroundCharterDistill(charterFile, doc, evidence, {
      ...opts,
      now: nowMs,
      prevDerived: doc.derivedSummary,
      forceMidHopRefresh: midHopRefreshDue,
      pinnedTargets: activePinnedTargets,
    });
    scheduledDistillNow = sched.scheduled;
  }
  const hasApiKey = Boolean(loadProjectSuggestionsConfig(opts)?.apiKey);
  const distillStatus =
    inFlightDistillations.has(charterFile) || scheduledDistillNow
      ? 'distilling'
      : hasV3
        ? 'ready'
        : !hasApiKey
          ? 'no_api_key'
          : 'fallback';

  // Discover real active sub-worktree (conv-worktrees binding OR recent tool paths inside a linked worktree)
  let activeSubWorktree = null;
  const convWt = readJsonOrFallback(path.join(paths.stateDir, 'conv-worktrees', `${cid}.json`), null);
  if (convWt?.worktreePath && fs.existsSync(convWt.worktreePath)) {
    const wtInfo = resolveGitWorktreeRootFromPath(convWt.worktreePath);
    if (wtInfo?.isLinkedWorktree) activeSubWorktree = wtInfo;
  }
  if (!activeSubWorktree && recentObservedPaths.length > 0) {
    for (let i = recentObservedPaths.length - 1; i >= 0; i -= 1) {
      const wtInfo = resolveGitWorktreeRootFromPath(recentObservedPaths[i]);
      if (wtInfo?.isLinkedWorktree) {
        activeSubWorktree = wtInfo;
        break;
      }
    }
  }

  const fallbackInfo = buildCleanFallbackCharter({
    hopNodes: tipHopNodes,
    evidence,
    rootUserGoal: doc.rootUserGoal,
    dismissedSet,
  });
  const baseGoal =
    (hasV3 && doc.derivedSummary?.goal) ||
    fallbackInfo.goal ||
    cleanCharterSnippet(doc.rootUserGoal, 200, { stripUuid: true });
  const effectiveGoal = doc.userGoalOverride
    ? doc.userGoalOverride
    : applyPinnedTargetsToGoal(baseGoal, activePinnedTargets, { maxLen: 260 });
  const currentState =
    (hasV3 && fallbackInfo.liveActiveStepText) ||
    (hasV3 && doc.derivedSummary?.currentState) ||
    fallbackInfo.currentState ||
    '';
  const activeDecisions = doc.decisions.filter((d) => !dismissedSet.has(`dec:${d.hopCid}#${d.stepIdx}`));
  const milestones = resolveCharterMilestones({
    doc,
    hopNodes: tipHopNodes,
    evidence,
    dismissedSet,
  });
  const mergedGuardrails = buildMergedGuardrails(doc, dismissedSet);
  const tombstones = buildMergedTombstones(doc, dismissedSet);

  const effectiveGitRoots = activeSubWorktree || gitRoots;
  const docDrifts = detectRepoDocDrift(effectiveGitRoots, doc.kvAssertions);
  const chainArtifacts = collectChainBrainArtifacts(paths.brainDir, tipHopChainCids);
  const phase =
    doc.phaseOverride && !cleanNextStep && waitForInput !== true
      ? doc.phaseOverride
      : classifyHandoffPhase({ cleanNextStep, waitForInput, lastUser, lastAssistant });
  const hasUserEdits = Boolean(
    doc.revision > 0 ||
      doc.userGoalOverride ||
      doc.phaseOverride ||
      doc.userGuardrails.length > 0 ||
      doc.userTombstones.length > 0 ||
      doc.milestones.some((m) => m.source === 'user')
  );

  const charterSections = [];
  if (effectiveGoal) {
    const goalLabel = doc.userGoalOverride ? 'Authoritative Root Goal (User-Edited, ' : 'Original Root Goal (';
    charterSections.push(`- **${goalLabel}Hop 0 \`${rootCid.slice(0, 8)}\`)**: ${effectiveGoal}`);
  }
  if (!doc.userGoalOverride && activePinnedTargets.length > 0) {
    const tgtList = activePinnedTargets
      .map((t) => `${t.text}${t.hopCid ? ` (\`${t.hopCid.slice(0, 8)}#${t.stepIdx}\`)` : ''}`)
      .join(' · ');
    charterSections.push(`- **Pinned Quantitative Targets**: ${tgtList}`);
  }
  if (hopIndex > 0) {
    charterSections.push(`- **Lineage Depth**: Hop ${hopIndex + 1} (Root \`${rootCid.slice(0, 8)}\` -> Current \`${cid.slice(0, 8)}\`)`);
  }
  if (activeSubWorktree?.topLevel) {
    charterSections.push(`- **Active Sub-Worktree (Use This Path, Not Primary Checkout)**: \`${activeSubWorktree.topLevel}\``);
  }
  if (milestones.length > 0) {
    const msGlyph = { done: '✓', active: '▶', pending: '○' };
    const msLines = milestones.slice(-10).map((m) => {
      const stagePrefix = m.stage ? `[${m.stage}] ` : '';
      return `  - [${msGlyph[m.status] || '○'}] ${stagePrefix}${m.text}`;
    });
    charterSections.push(`- **Execution Path / Milestones**:\n${msLines.join('\n')}`);
  }
  if (currentState) {
    charterSections.push(`- **Current State**: ${currentState}`);
  }
  if (docDrifts.length > 0) {
    const driftBullets = docDrifts
      .map((d) => `  - \`${d.relPath}:L${d.lineNo}\` has stale \`${d.key}=${d.docValue}\` -> **Authoritative Active Value**: \`${d.key}=${d.sessionValue}\``)
      .join('\n');
    charterSections.push(`- **Stale Repo Doc Overrides (Session Verdicts Win Over Repo Files)**:\n${driftBullets}`);
  }
  if (mergedGuardrails.length > 0 || tombstones.length > 0) {
    const items = [
      ...tombstones.slice(-6).map((t) => `  - [Tombstone] ${t.text}`),
      ...mergedGuardrails.slice(-MAX_RENDERED_GUARDRAILS).map((g) => {
        const tag = g.hopCid ? `${g.hopCid.slice(0, 8)}#${g.stepIdx}` : g.source === 'user' ? 'User' : 'Distilled';
        return `  - [${tag}] ${g.rule}`;
      }),
    ];
    charterSections.push(`- **Explicit User Guardrails, Taste & Negative Knowledge**:\n${items.join('\n')}`);
  }
  if (activeDecisions.length > 0) {
    const decLines = activeDecisions.slice(-MAX_RENDERED_DECISIONS).map((d) => {
      const sup = d.supersededBy ? ` *(SUPERSEDED by ${d.supersededBy} — do NOT revert to this)*` : '';
      const anchor = d.proposalAnchor ? ` [Context: ${d.proposalAnchor}] ->` : '';
      return `  - \`${d.hopCid.slice(0, 8)}#${d.stepIdx}\`${anchor} **User**: ${d.userVerdict}${sup}`;
    });
    charterSections.push(`- **Lineage Decision Ledger (Proposal -> Explicit User Verdict)**:\n${decLines.join('\n')}`);
  }

  const res = {
    rootCid,
    tipCid,
    isAncestorView,
    hopIndex,
    hopChainCids,
    hopNodes,
    tipHopNodes,
    rootUserGoal: doc.rootUserGoal,
    effectiveGoal,
    revision: doc.revision,
    decisions: activeDecisions,
    guardrails: doc.guardrails.filter((g) => !dismissedSet.has(`grd:${g.hopCid}#${g.stepIdx}`)),
    pinnedTargets: activePinnedTargets,
    milestones,
    mergedGuardrails,
    tombstones,
    phase,
    activeSubWorktree,
    chainArtifacts,
    docDrifts: docDrifts.map(({ rawOldLine, rawNewLine, ...publicFields }) => publicFields),
    rawDocDrifts: docDrifts,
    lastUserEditSummary: doc.lastUserEditSummary,
    hasUserEdits,
    currentState,
    distillStatus,
    distilledAtMs: Number(doc.derivedSummary?.derivedAtMs || 0),
    charterMarkdown: charterSections.join('\n').slice(0, 6000),
  };
  res.summary = charterResultToSummaryAndView(cid, res, gitRoots).summary;
  return res;
}

function charterResultToSummaryAndView(cid, c, gitRoots = null) {
  const milestoneDone = c.milestones.filter((m) => m.status === 'done').length;
  const activeMs = c.milestones.find((m) => m.status === 'active') || c.milestones.find((m) => m.status === 'pending');
  const rootGoalText = c.effectiveGoal || c.rootUserGoal || '';
  const summary = {
    rootCid: c.rootCid,
    tipCid: c.tipCid || cid,
    isAncestorView: Boolean(c.isAncestorView),
    cid,
    revision: c.revision || 0,
    hopIndex: c.hopIndex || 0,
    hopCount: c.hopChainCids?.length || 1,
    rootGoal: rootGoalText.length > 140 ? `${rootGoalText.slice(0, 139)}…` : rootGoalText,
    milestoneDone,
    milestoneTotal: c.milestones.length,
    activeMilestone: activeMs?.text || '',
    guardrailCount: c.mergedGuardrails.length,
    tombstoneCount: c.tombstones.length,
    pinnedTargetCount: (c.pinnedTargets || []).length,
    artifactCount: c.chainArtifacts.length,
    phase: c.phase || 'EXECUTING',
    hasUserEdits: Boolean(c.hasUserEdits),
    currentState: c.currentState || '',
    distillStatus: c.distillStatus || 'fallback',
    distilledAtMs: Number(c.distilledAtMs || 0),
  };
  const view = {
    rootCid: c.rootCid,
    tipCid: c.tipCid || cid,
    isAncestorView: Boolean(c.isAncestorView),
    cid,
    revision: c.revision || 0,
    hopIndex: c.hopIndex || 0,
    hopNodes: c.hopNodes || [],
    rootGoal: c.rootUserGoal || '',
    effectiveGoal: rootGoalText,
    currentState: c.currentState || '',
    distillStatus: c.distillStatus || 'fallback',
    distilledAtMs: Number(c.distilledAtMs || 0),
    phase: c.phase || 'EXECUTING',
    activeWorktreeRoot: c.activeSubWorktree?.topLevel || gitRoots?.topLevel || '',
    milestones: c.milestones,
    guardrails: c.mergedGuardrails,
    tombstones: c.tombstones,
    pinnedTargets: c.pinnedTargets || [],
    decisions: (c.decisions || []).slice(-MAX_RENDERED_DECISIONS),
    chainArtifacts: c.chainArtifacts,
    docDrifts: c.docDrifts || [],
    lastUserEditSummary: c.lastUserEditSummary || '',
  };
  return { summary, view };
}

export function buildCharterViewModel(cidRaw, paths, { gitRoots = null, currentTitle = '', opts = {} } = {}) {
  const cid = getSafeCid(cidRaw);
  const built = syncAndBuildLineageCharter(cid, paths, {
    gitRoots,
    persist: opts.persist !== false,
    currentTitle,
    opts: { triggerDistill: true, ...opts },
  });
  return charterResultToSummaryAndView(cid, built, gitRoots);
}

function appendDismissedId(doc, rawId) {
  const id = typeof rawId === 'string' ? rawId.trim().slice(0, 120) : '';
  if (!id) return;
  if (!doc.dismissedIds.includes(id)) {
    doc.dismissedIds = [...doc.dismissedIds, id].slice(-MAX_DISMISSED_IDS);
  }
}

function appendDismissedText(doc, rawText) {
  const clean = normalizeCharterText(rawText, 200);
  if (!clean) return;
  const norm = clean.toLowerCase();
  const existing = Array.isArray(doc.dismissedTexts) ? doc.dismissedTexts : [];
  if (!existing.some((t) => String(t || '').toLowerCase() === norm)) {
    doc.dismissedTexts = [...existing, clean].slice(-MAX_DISMISSED_IDS);
  }
}

export function updateLineageCharter(payload = {}, paths, opts = {}) {
  const cid = getSafeCid(payload.cascadeId || payload.cid);
  if (!cid || !paths?.stateDir || !paths?.brainDir) {
    return { ok: false, error: 'invalid_charter_context' };
  }
  const op = typeof payload.op === 'string' ? payload.op.trim() : '';
  const baseline = syncAndBuildLineageCharter(cid, paths, {
    gitRoots: opts.gitRoots || null,
    persist: true,
    currentTitle: payload.currentTitle || '',
    opts,
  });
  const rootCid = baseline.rootCid || cid;
  const charterFile = getCharterFilePath(paths.stateDir, rootCid);
  const stored = readJsonOrFallback(charterFile, null);
  const doc = normalizeStoredCharterDoc(stored, rootCid);
  if (!doc.rootUserGoal && baseline.rootUserGoal) {
    doc.rootUserGoal = baseline.rootUserGoal;
  }

  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const makeUserId = (prefix) => `${prefix}:${now.toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  let editSummary = '';

  switch (op) {
    case 'setGoal': {
      const nextGoal = normalizeCharterText(payload.text, 320);
      doc.userGoalOverride = nextGoal;
      editSummary = nextGoal ? `Updated goal: ${nextGoal.slice(0, 80)}` : 'Cleared goal override';
      break;
    }
    case 'addMilestone': {
      const text = normalizeCharterText(payload.text, 160);
      if (!text) return { ok: false, error: 'empty_milestone_text' };
      const status = VALID_MILESTONE_STATUSES.has(payload.status) ? payload.status : 'pending';
      doc.milestones = [
        ...doc.milestones,
        { id: makeUserId('ms:u'), text, status, hopIndex: baseline.hopIndex || 0, source: 'user', updatedAtMs: now },
      ].slice(-MAX_STORED_MILESTONES);
      editSummary = `Added milestone: ${text.slice(0, 80)}`;
      break;
    }
    case 'toggleMilestone': {
      const targetId = typeof payload.id === 'string' ? payload.id.trim().slice(0, 120) : '';
      if (!targetId) return { ok: false, error: 'missing_milestone_id' };
      const nextCycle = { pending: 'active', active: 'done', done: 'pending' };
      let found = doc.milestones.find((m) => m.id === targetId);
      if (!found) {
        const autoMatch = (baseline.milestones || []).find((m) => m.id === targetId);
        if (!autoMatch) return { ok: false, error: 'milestone_not_found' };
        found = { ...autoMatch, updatedAtMs: now };
        doc.milestones = [...doc.milestones, found].slice(-MAX_STORED_MILESTONES);
      }
      const nextStatus = VALID_MILESTONE_STATUSES.has(payload.status)
        ? payload.status
        : nextCycle[found.status] || 'active';
      found.status = nextStatus;
      found.updatedAtMs = now;
      editSummary = `Milestone [${nextStatus}]: ${found.text.slice(0, 80)}`;
      break;
    }
    case 'removeMilestone': {
      const targetId = typeof payload.id === 'string' ? payload.id.trim().slice(0, 120) : '';
      if (!targetId) return { ok: false, error: 'missing_milestone_id' };
      const removedMs =
        doc.milestones.find((m) => m.id === targetId) ||
        (baseline.milestones || []).find((m) => m.id === targetId);
      if (removedMs?.text) appendDismissedText(doc, removedMs.text);
      doc.milestones = doc.milestones.filter((m) => m.id !== targetId);
      appendDismissedId(doc, targetId);
      editSummary = `Removed milestone ${targetId.slice(0, 32)}`;
      break;
    }
    case 'addGuardrail': {
      const rule = normalizeCharterText(payload.text, 200);
      if (!rule) return { ok: false, error: 'empty_guardrail_text' };
      doc.userGuardrails = [
        ...doc.userGuardrails,
        { id: makeUserId('grd:u'), rule, createdAtMs: now },
      ].slice(-MAX_STORED_USER_ITEMS);
      editSummary = `Added guardrail: ${rule.slice(0, 80)}`;
      break;
    }
    case 'removeGuardrail': {
      const targetId = typeof payload.id === 'string' ? payload.id.trim().slice(0, 120) : '';
      if (!targetId) return { ok: false, error: 'missing_guardrail_id' };
      const removedGrd =
        doc.userGuardrails.find((g) => g.id === targetId) ||
        (baseline.mergedGuardrails || []).find((g) => g.id === targetId);
      if (removedGrd?.rule || removedGrd?.text) appendDismissedText(doc, removedGrd.rule || removedGrd.text);
      doc.userGuardrails = doc.userGuardrails.filter((g) => g.id !== targetId);
      appendDismissedId(doc, targetId);
      editSummary = `Removed guardrail ${targetId.slice(0, 32)}`;
      break;
    }
    case 'addTombstone': {
      const text = normalizeCharterText(payload.text, 200);
      if (!text) return { ok: false, error: 'empty_tombstone_text' };
      doc.userTombstones = [
        ...doc.userTombstones,
        { id: makeUserId('tomb:u'), text, createdAtMs: now },
      ].slice(-MAX_STORED_USER_ITEMS);
      editSummary = `Added dead-end: ${text.slice(0, 80)}`;
      break;
    }
    case 'removeTombstone': {
      const targetId = typeof payload.id === 'string' ? payload.id.trim().slice(0, 120) : '';
      if (!targetId) return { ok: false, error: 'missing_tombstone_id' };
      const removedTomb =
        doc.userTombstones.find((t) => t.id === targetId) ||
        (baseline.tombstones || []).find((t) => t.id === targetId);
      if (removedTomb?.text) appendDismissedText(doc, removedTomb.text);
      doc.userTombstones = doc.userTombstones.filter((t) => t.id !== targetId);
      appendDismissedId(doc, targetId);
      editSummary = `Removed dead-end ${targetId.slice(0, 32)}`;
      break;
    }
    case 'removeTarget':
    case 'dismissTarget':
    case 'dismiss': {
      const targetId = typeof payload.id === 'string' ? payload.id.trim().slice(0, 120) : '';
      if (!targetId) return { ok: false, error: 'missing_target_id' };
      if (op === 'dismiss' && /^(?:ms:|dms:|fb:)/.test(targetId)) {
        const removedMs =
          doc.milestones.find((m) => m.id === targetId) ||
          (baseline.milestones || []).find((m) => m.id === targetId);
        if (removedMs?.text) appendDismissedText(doc, removedMs.text);
        doc.milestones = doc.milestones.filter((m) => m.id !== targetId);
      } else if (op === 'dismiss' && /^(?:grd:|dgrd:|inv:)/.test(targetId)) {
        const removedGrd =
          doc.userGuardrails.find((g) => g.id === targetId) ||
          (baseline.mergedGuardrails || []).find((g) => g.id === targetId);
        if (removedGrd?.rule || removedGrd?.text) appendDismissedText(doc, removedGrd.rule || removedGrd.text);
        doc.userGuardrails = doc.userGuardrails.filter((g) => g.id !== targetId);
      } else if (op === 'dismiss' && /^(?:tomb:|dtomb:|sup:)/.test(targetId)) {
        const removedTomb =
          doc.userTombstones.find((t) => t.id === targetId) ||
          (baseline.tombstones || []).find((t) => t.id === targetId);
        if (removedTomb?.text) appendDismissedText(doc, removedTomb.text);
        doc.userTombstones = doc.userTombstones.filter((t) => t.id !== targetId);
      } else {
        doc.pinnedTargets = (doc.pinnedTargets || []).filter((t) => t.id !== targetId);
      }
      appendDismissedId(doc, targetId);
      editSummary = `Dismissed ${targetId.slice(0, 32)}`;
      break;
    }
    case 'setPhase': {
      const phase = typeof payload.phase === 'string' ? payload.phase.trim() : '';
      if (!VALID_PHASE_OVERRIDES.has(phase)) return { ok: false, error: 'invalid_phase' };
      doc.phaseOverride = phase;
      editSummary = phase ? `Phase -> ${phase}` : 'Cleared phase override';
      break;
    }
    default:
      return { ok: false, error: 'unsupported_charter_op' };
  }

  doc.revision = (Number(doc.revision) || 0) + 1;
  doc.lastUserEditSummary = editSummary.slice(0, 240);
  doc.updatedAtMs = now;

  fs.mkdirSync(path.dirname(charterFile), { recursive: true });
  writeAtomicUtf8(charterFile, `${JSON.stringify(doc, null, 2)}\n`);

  const { summary, view } = buildCharterViewModel(cid, paths, {
    gitRoots: opts.gitRoots || null,
    currentTitle: payload.currentTitle || '',
    opts: { ...opts, skipDistill: true },
  });
  return { ok: true, revision: doc.revision, summary, view };
}

export async function redistillLineageCharter(payload = {}, paths, opts = {}) {
  const cid = getSafeCid(payload.cascadeId || payload.cid);
  if (!cid || !paths?.stateDir || !paths?.brainDir) {
    return { ok: false, error: 'invalid_charter_context' };
  }
  const baseline = syncAndBuildLineageCharter(cid, paths, {
    gitRoots: opts.gitRoots || null,
    persist: true,
    currentTitle: payload.currentTitle || '',
    opts: { ...opts, skipDistill: true },
  });
  const rootCid = baseline.rootCid || cid;
  const charterFile = getCharterFilePath(paths.stateDir, rootCid);
  const stored = readJsonOrFallback(charterFile, null);
  const doc = normalizeStoredCharterDoc(stored, rootCid);
  if (!doc.rootUserGoal && baseline.rootUserGoal) {
    doc.rootUserGoal = baseline.rootUserGoal;
  }
  if (!fs.existsSync(charterFile)) {
    fs.mkdirSync(path.dirname(charterFile), { recursive: true });
    writeAtomicUtf8(charterFile, `${JSON.stringify(doc, null, 2)}\n`);
  }

  const evidence = collectChainDistillEvidence(baseline.tipHopNodes || baseline.hopNodes || [], paths, {
    cachedDigests: doc.hopEvidenceCache,
    deterministicSignals: buildDeterministicDistillSignals(doc),
  });
  const nowMs = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  inFlightDistillations.add(charterFile);
  let distillRes;
  try {
    distillRes = await distillCharterWithFlash(evidence, {
      ...opts,
      now: nowMs,
      prevDerived: doc.derivedSummary,
      forceFullSealedRebuild: opts.forceFullSealedRebuild !== false,
      pinnedTargets: baseline.pinnedTargets || [],
    });
  } finally {
    inFlightDistillations.delete(charterFile);
  }

  if (distillRes?.ok && distillRes.distilled) {
    distillCooldowns.delete(charterFile);
    const latestRaw = readJsonOrFallback(charterFile, null);
    const latestDoc = normalizeStoredCharterDoc(latestRaw || doc, rootCid);
    const mergedDoc = mergeDistilledSummaryIntoDoc(latestDoc, {
      distilled: distillRes.distilled,
      rootUserGoal: baseline.rootUserGoal,
      now: nowMs,
    });
    writeAtomicUtf8(charterFile, `${JSON.stringify(mergedDoc, null, 2)}\n`);
  } else {
    distillCooldowns.set(charterFile, { ts: nowMs, hash: evidence.evidenceHash });
  }

  const { summary, view } = buildCharterViewModel(cid, paths, {
    gitRoots: opts.gitRoots || null,
    currentTitle: payload.currentTitle || '',
    opts: { ...opts, skipDistill: true },
  });
  return {
    ok: true,
    distilled: Boolean(distillRes?.ok && distillRes.distilled),
    ...(distillRes?.ok ? {} : { distillError: distillRes?.reason || 'distill_failed' }),
    revision: summary.revision || 0,
    distillStatus: view.distillStatus,
    summary,
    view,
  };
}
