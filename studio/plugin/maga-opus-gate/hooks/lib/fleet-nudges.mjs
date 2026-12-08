/**
 * Low-friction `maga-fleet` Runtime Delegation Levers & Subagent Cluster Safety Guard.
 * Standalone hook helper (Node built-ins + `./git-landing.mjs` + `./escalation.mjs` only).
 *
 * - P0 `exit_plan_mode` Execution License overwrite (dual-model Plan-Execute alignment)
 * - Red-team Subagent SSH destructive/job-control command `ask` gate
 * - P1 Single-channel `PreInvocation` context-pressure (200k/300k) & planner read-spin nudges
 */
import fs from 'node:fs';
import { extractRemoteSubcommands, readTranscriptTailUtf8 } from './escalation.mjs';
import { isComplexPlanText, matchesLongRunning, sanitizePromptText, sha1Short } from './git-landing.mjs';

const PLAN_MENTIONS_DELEGATION_RE =
  /(?:Execution license:|\binvoke_subagent\b|\bsubagents?\b|子代理|`(?:runner|scout|worker|verifier)`|\b(?:runner|scout|worker|verifier)\s+subagent\b)/i;
const REMOTE_OR_LOOP_SIGNAL_RE = /\b(?:ssh|scp|docker|smoke|benchmark|container|cluster)\b/i;
const TEST_LOOP_SIGNAL_RE = /\b(?:pytest|npm\s+test|cargo\s+test|go\s+test|vitest|jest)\b/i;

const HAZARD_PROC_BINS = new Set(['pkill', 'killall', 'reboot', 'shutdown']);
const DOCKER_DESTRUCTIVE_VERBS = new Set(['rm', 'stop', 'kill', 'restart']);
const SAFE_REMOTE_TMP_TARGET_RE = /^\/tmp\/(?!\*(?:\/|$))(?!\.\.?(?:\/|$))[^/\s]+(?:\/[^\s]*)?$/;

const PLAN_BOUNDARY_TYPES = new Set(['USER_INPUT']);
const PLAN_BOUNDARY_TOOLS = new Set(['exit_plan_mode', 'enter_plan_mode', 'invoke_subagent', 'swarm']);
const EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);
const PLAN_EXPLORE_TOOLS = new Set([
  'read_file',
  'view_file',
  'grep_search',
  'find_by_name',
  'list_dir',
  'search_web',
  'run_command',
]);
const NEUTRAL_PLANNER_TOOLS = new Set(['update_focus', 'update_steps']);
const NEUTRAL_MCP_STATUS_RE = /(?:^|[_:/.-])codex_(?:status|quota)$/i;

function isNeutralPlannerToolCall(tc) {
  const rawName = String(tc?.name || '').trim();
  if (!rawName) return false;
  const name = rawName === 'call_mcp_tool'
    ? String(tc?.args?.ToolName || tc?.args?.tool_name || tc?.args?.name || '').trim()
    : rawName;
  if (!name) return false;
  if (NEUTRAL_PLANNER_TOOLS.has(name) || NEUTRAL_MCP_STATUS_RE.test(name)) return true;
  if (name.toLowerCase() === 'manage_task') {
    const action = String(tc?.args?.Action ?? tc?.args?.action ?? '').trim().toLowerCase();
    return action === 'status' || action === 'list';
  }
  return false;
}

export function ensureFleetNudgeState(conv) {
  const src = conv?.fleetNudges && typeof conv.fleetNudges === 'object' ? conv.fleetNudges : {};
  const epoch = src.plannerScoutEpoch;
  const plannerScoutEpoch =
    Number.isInteger(epoch) || (typeof epoch === 'string' && epoch.length > 0) ? epoch : -1;
  const lastCheckpointEpoch =
    typeof src.lastCheckpointEpoch === 'string' && src.lastCheckpointEpoch.length > 0
      ? src.lastCheckpointEpoch
      : Number.isInteger(src.lastCheckpointEpoch)
        ? String(src.lastCheckpointEpoch)
        : '';
  const state = {
    ctx200kSent: Boolean(src.ctx200kSent),
    ctx300kSent: Boolean(src.ctx300kSent),
    plannerScoutEpoch,
    lastCheckpointEpoch,
  };
  if (conv && typeof conv === 'object') conv.fleetNudges = state;
  return state;
}

/**
 * Append a concise <=320B `Execution license` footer via `PreToolUse(exit_plan_mode)` `overwrite`
 * so execution models treat delegating loops/research to `runner`/`scout` as executing the plan.
 */
export function buildPlanDelegationOverwrite(rawPlan, exitPlanCalls = 0, repoPolicy) {
  const text = typeof rawPlan === 'string' ? rawPlan : '';
  const trimmed = text.trim();
  if (!trimmed || PLAN_MENTIONS_DELEGATION_RE.test(trimmed)) return null;

  const isMultiStep = (trimmed.match(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S/g) || []).length >= 2;
  const hasRemoteSignal = REMOTE_OR_LOOP_SIGNAL_RE.test(trimmed) || matchesLongRunning(trimmed, repoPolicy);
  const hasTestLoopSignal = TEST_LOOP_SIGNAL_RE.test(trimmed) && (trimmed.length >= 220 || isMultiStep);
  const hasOffloadSignal = hasRemoteSignal || hasTestLoopSignal;

  if (!isComplexPlanText(trimmed, exitPlanCalls) && !hasOffloadSignal) return null;

  let suffix =
    '\n\n---\nExecution license: delegating remote/cluster smoke tests, >=3-step run-fix loops (`runner`), or multi-file/log/doc lookups (`scout`) via `invoke_subagent` IS executing this plan.';
  if (hasOffloadSignal) {
    suffix += '\nOffload hint: detected remote/smoke/research steps above - prefer `runner`/`scout`.';
  }
  return { plan: `${text.trimEnd()}${suffix}` };
}

function isKillSignalZeroProbe(tokens) {
  let hasZero = false;
  let hasNonZeroSig = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const t = String(tokens[i] || '');
    if (t === '--') break;
    if (t === '-0' || /^-(?:SIGNULL|NULL)$/i.test(t)) {
      hasZero = true;
      continue;
    }
    if ((t === '-s' || t === '--signal') && i + 1 < tokens.length) {
      const sig = String(tokens[i + 1] || '');
      if (/^(?:0|SIGNULL|NULL)$/i.test(sig)) hasZero = true;
      else hasNonZeroSig = true;
      i += 1;
      continue;
    }
    if (t.startsWith('-')) hasNonZeroSig = true;
  }
  return hasZero && !hasNonZeroSig;
}

function isDestructiveRemoteRm(tokens) {
  let recursive = false;
  let force = false;
  let afterDoubleDash = false;
  const targets = [];
  for (let i = 1; i < tokens.length; i += 1) {
    const t = String(tokens[i] || '');
    if (!afterDoubleDash && t === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && t.startsWith('-')) {
      if (t === '--recursive') recursive = true;
      else if (t === '--force') force = true;
      else if (!t.startsWith('--')) {
        if (/r/i.test(t)) recursive = true;
        if (/f/.test(t)) force = true;
      }
      continue;
    }
    targets.push(t);
  }
  if (!recursive) return false;
  if (!targets.length) return true;
  return !targets.every((p) => SAFE_REMOTE_TMP_TARGET_RE.test(p) && !p.includes('..') && !/(?:^|\/)\.\.?$/.test(p));
}

function isRemoteSubcommandHazardous({ bin, tokens }, repoPolicy) {
  if (!bin) return false;
  if (HAZARD_PROC_BINS.has(bin) || repoPolicy?.hazardBins.has(bin)) return true;
  if (bin === 'kill') return !isKillSignalZeroProbe(tokens);
  if (bin === 'rm') return isDestructiveRemoteRm(tokens);
  if (bin === 'find') return tokens.slice(1).includes('-delete');
  if (bin === 'docker-compose') return (tokens[1] || '').toLowerCase() === 'down';
  if (bin === 'docker') {
    const t1 = (tokens[1] || '').toLowerCase();
    const t2 = (tokens[2] || '').toLowerCase();
    if (DOCKER_DESTRUCTIVE_VERBS.has(t1)) return true;
    if (t1 === 'container' && DOCKER_DESTRUCTIVE_VERBS.has(t2)) return true;
    if (t1 === 'compose' && t2 === 'down') return true;
    return false;
  }
  if (bin === 'kubectl') return tokens.slice(1).some((t) => String(t).toLowerCase() === 'delete');
  return false;
}

/**
 * Guard subagent conversations against destructive or cluster job-control SSH commands.
 */
export function checkSubagentClusterGuard(toolName, args, repoPolicy) {
  if (toolName !== 'run_command') return null;
  const cmdLine = String(args?.CommandLine || args?.command || '').trim();
  if (!cmdLine) return null;
  const subcmds = extractRemoteSubcommands(cmdLine);
  if (subcmds.some((sub) => isRemoteSubcommandHazardous(sub, repoPolicy))) {
    return {
      decision: 'ask',
      reason:
        '[MAGA Fleet · Cluster Guard] Subagent attempted destructive or job-control remote command over SSH; user confirmation required on shared cluster.',
    };
  }
  return null;
}

const MAX_SUBAGENT_WAIT_SEC = 120;

function parseLoopMultiplier(cmd) {
  let maxMult = 1;
  for (const m of cmd.matchAll(/\\?\$\(\s*seq\s+(\d+)(?:\s+(\d+))?(?:\s+(\d+))?\s*\)/g)) {
    const nums = [m[1], m[2], m[3]].filter(Boolean).map(Number);
    const [start, step, end] =
      nums.length === 1 ? [1, 1, nums[0]] : nums.length === 2 ? [nums[0], 1, nums[1]] : [nums[0], nums[1], nums[2]];
    if (step > 0 && end >= start) maxMult = Math.max(maxMult, Math.floor((end - start) / step) + 1);
  }
  for (const m of cmd.matchAll(/\{(\d+)\.\.(\d+)(?:\.\.(\d+))?\}/g)) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    const step = Math.max(1, Number(m[3] || 1));
    if (end >= start) maxMult = Math.max(maxMult, Math.floor((end - start) / step) + 1);
  }
  for (const m of cmd.matchAll(/\bfor\s*\(\([^;]*;[^;<]*(<=|<)\s*(\d+)[^)]*\)\)/g)) {
    const limit = Number(m[2]);
    maxMult = Math.max(maxMult, m[1] === '<' ? limit : limit + 1);
  }
  for (const m of cmd.matchAll(/\bfor\s+[A-Za-z_]\w*\s+in\s+([^;\n]+?)(?=\s*(?:;|\bdo\b))/g)) {
    const rawList = m[1].trim();
    if (!rawList || /[$`{]/.test(rawList)) continue;
    const items = rawList.split(/\s+/).filter(Boolean);
    if (items.length > 1) maxMult = Math.max(maxMult, items.length);
  }
  return maxMult;
}

export function estimateWaitCommandSeconds(cmdLine) {
  const scrubbed = String(cmdLine || '')
    .replace(/\bcat\s+<<['"]?([A-Za-z0-9_-]+)['"]?[\s\S]*?\r?\n\1\b/g, ' ')
    .replace(/\b(?:grep|egrep|fgrep|rg|sed|awk|echo|printf)\s+(?:-[A-Za-z]+\s+)*(?:'[^']*'|"(?:\\.|[^"$`])*")/g, ' ')
    .replace(/--\S*sleep(?:=|\s+)\S+/gi, ' ');

  const sleeps = [];
  for (const m of scrubbed.matchAll(/(?:^|[;&|(\n"'`\s])sleep\s+(\d+(?:\.\d+)?)([smhd]?)(?=$|[\s;&|)"'`])/gi)) {
    const n = Number(m[1]);
    const unit = (m[2] || 's').toLowerCase();
    const mult = unit === 'h' ? 3600 : unit === 'm' ? 60 : unit === 'd' ? 86400 : 1;
    if (Number.isFinite(n) && n > 0) sleeps.push(n * mult);
  }
  if (!sleeps.length) return 0;

  const totalSleep = sleeps.reduce((sum, s) => sum + s, 0);
  if (/\b(?:while\s+(?:true|:|\[\s*1\s*\]|1\b)|until\b)/i.test(scrubbed)) {
    return Infinity;
  }
  return totalSleep * parseLoopMultiplier(scrubbed);
}

/**
 * Guard subagent `run_command` calls against long sleep/polling loops (>120s).
 * Leaves bare NotificationTimeoutSeconds unblocked so build/test commands are never rejected.
 */
export function checkSubagentRunCommandWaitGuard(toolName, args) {
  if (toolName !== 'run_command') return null;
  if (args?.IsDaemon === true || String(args?.IsDaemon || '').toLowerCase() === 'true') {
    return null;
  }
  const cmdLine = String(args?.CommandLine || args?.command || '').trim();
  if (!cmdLine) return null;
  if (estimateWaitCommandSeconds(cmdLine) > MAX_SUBAGENT_WAIT_SEC) {
    return {
      decision: 'deny',
      reason:
        '[MAGA Fleet · Bounded Wait Guard] Subagent run_command contains a long sleep/polling loop (>120s). ' +
        'Use <=90s bounded checks, inspect tail logs first to confirm format, print 1 progress line per poll, and return >5m waits to the parent.',
    };
  }
  return null;
}

function parseRowsTail(transcriptPath, fsModule = fs) {
  if (!transcriptPath || typeof transcriptPath !== 'string' || !fsModule.existsSync(transcriptPath)) {
    return [];
  }
  let text = '';
  try {
    text = readTranscriptTailUtf8(transcriptPath, fsModule);
  } catch {
    return [];
  }
  const rows = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const t = rawLine.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (obj && typeof obj === 'object') rows.push(obj);
    } catch {}
  }
  return rows;
}

function getRowToolCalls(row) {
  return Array.isArray(row?.tool_calls) ? row.tool_calls : Array.isArray(row?.toolCalls) ? row.toolCalls : [];
}

export function getPromptContextTokens(row) {
  if (!row || typeof row !== 'object') return 0;
  const rawInput = Number(row.input_tokens ?? row.inputTokens);
  const rawCache = Number(row.cache_read_tokens ?? row.cacheReadTokens);
  const inTok = Number.isFinite(rawInput) ? rawInput : 0;
  const cacheTok = Number.isFinite(rawCache) ? rawCache : 0;
  return inTok + cacheTok;
}

function buildCheckpointEpochKey(row) {
  if (Number.isInteger(row?.step_index)) return String(row.step_index);
  const ts = String(row?.created_at ?? row?.createdAt ?? row?.timestamp ?? '').trim();
  const content = typeof row?.content === 'string' ? row.content : '';
  return `cp:${sha1Short(`${ts}|${content}`)}`;
}

function buildBoundaryEpochKey(row, boundaryKind, boundaryTc = null) {
  if (Number.isInteger(row?.step_index)) return row.step_index;
  const ts = String(row?.created_at ?? row?.createdAt ?? row?.timestamp ?? '').trim();
  const contentHead = typeof row?.content === 'string' ? row.content.slice(0, 80) : '';
  const tcAnchor = boundaryTc
    ? `${String(boundaryTc.id || '')}:${String(boundaryTc.name || '')}:${JSON.stringify(boundaryTc.args || '').slice(0, 80)}`
    : '';
  return `${boundaryKind}:${sha1Short(ts || contentHead || tcAnchor)}`;
}

/**
 * Single-channel `PreInvocation` delegation nudge:
 * 1) Context >= 200k / >= 300k while recent 10 planner steps are >=70% noisy `run_command`/`read_file` with 0 subagents.
 * 2) Read-spin check: >=6 pure explore steps after `enter_plan_mode`, or >=8 after `user`/`start` boundary.
 */
export function evaluateFleetPreInvocationNudge(conv, transcriptPath, { fsModule = fs, onStateChange } = {}) {
  const st = ensureFleetNudgeState(conv);
  const rows = parseRowsTail(transcriptPath, fsModule);
  if (!rows.length) return null;

  const markChanged = () => {
    if (typeof onStateChange === 'function') onStateChange();
  };

  // Detect latest completed compaction checkpoint and evaluate token pressure strictly after it.
  let lastCpIdx = -1;
  let cpEpoch = '';
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const r = rows[i];
    if (r.type === 'CHECKPOINT' && (!r.status || String(r.status).toUpperCase() === 'DONE')) {
      lastCpIdx = i;
      cpEpoch = buildCheckpointEpochKey(r);
      break;
    }
  }
  if (cpEpoch && cpEpoch !== st.lastCheckpointEpoch) {
    st.lastCheckpointEpoch = cpEpoch;
    st.ctx200kSent = false;
    st.ctx300kSent = false;
    markChanged();
  }

  const rowsAfterCp = lastCpIdx >= 0 ? rows.slice(lastCpIdx + 1) : rows;
  const plannerRows = rowsAfterCp.filter((r) => r.type === 'PLANNER_RESPONSE');
  if (!plannerRows.length) return null;

  // 1. Context-pressure one-shot check (200k & 300k bands)
  let latestTokens = 0;
  for (let i = plannerRows.length - 1; i >= 0; i -= 1) {
    const tok = getPromptContextTokens(plannerRows[i]);
    if (tok > 0) {
      latestTokens = tok;
      break;
    }
  }

  const recent10 = plannerRows.slice(-10);
  const recentHasSubagent = recent10.some((r) =>
    getRowToolCalls(r).some((tc) => tc?.name === 'invoke_subagent' || tc?.name === 'swarm')
  );
  const noisyCount = recent10.filter((r) =>
    getRowToolCalls(r).some((tc) => tc?.name === 'run_command' || tc?.name === 'read_file')
  ).length;
  const noisyRatio = recent10.length > 0 ? noisyCount / recent10.length : 0;

  if (latestTokens >= 300_000 && !st.ctx300kSent && recent10.length >= 6 && noisyRatio >= 0.7 && !recentHasSubagent) {
    st.ctx200kSent = true;
    st.ctx300kSent = true;
    markChanged();
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage:
              `[MAGA Fleet · Context ${Math.round(latestTokens / 1000)}k] Main context is heavily loaded while recent steps are mostly inline reads/commands. ` +
              'Offload log mining/research to `scout` and iterative run->fix checks to `runner` via `invoke_subagent` (delegating steps IS executing the plan).',
          },
        },
      ],
    };
  }
  if (latestTokens >= 200_000 && !st.ctx200kSent && recent10.length >= 6 && noisyRatio >= 0.7 && !recentHasSubagent) {
    st.ctx200kSent = true;
    markChanged();
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage:
              `[MAGA Fleet · Context ${Math.round(latestTokens / 1000)}k] Main context passed 200k during heavy inline exploration/command runs. ` +
              'Delegate further exploration to `scout` or test/smoke loops to `runner` via `invoke_subagent` so the parent stays clean.',
          },
        },
      ],
    };
  }

  // 2. Planner / pre-edit read-spin check (>=6 after enter_plan_mode, >=8 after user/start)
  let boundaryIdx = cpEpoch ? `cp:${cpEpoch}` : 0;
  let boundaryKind = 'start';
  let exploreStreak = 0;
  for (let i = rowsAfterCp.length - 1; i >= 0; i -= 1) {
    const r = rowsAfterCp[i];
    if (PLAN_BOUNDARY_TYPES.has(r.type)) {
      boundaryIdx = buildBoundaryEpochKey(r, 'user');
      boundaryKind = 'user';
      break;
    }
    if (r.type !== 'PLANNER_RESPONSE') continue;
    const tcs = getRowToolCalls(r);
    if (!tcs.length) continue;

    let hitBoundaryTool = false;
    let neutralCount = 0;
    let hasExplore = false;
    let hasOther = false;
    for (const tc of tcs) {
      const name = String(tc?.name || '');
      if (PLAN_BOUNDARY_TOOLS.has(name) || EDIT_TOOLS.has(name)) {
        boundaryIdx = buildBoundaryEpochKey(r, name, tc);
        boundaryKind = name;
        hitBoundaryTool = true;
        break;
      }
      if (isNeutralPlannerToolCall(tc)) {
        neutralCount += 1;
        continue;
      }
      if (!PLAN_EXPLORE_TOOLS.has(name)) {
        hasOther = true;
        continue;
      }
      if (name === 'run_command') {
        const cmd = String(tc?.args?.CommandLine ?? tc?.args?.command ?? '');
        if (!cmd) hasOther = true;
        else hasExplore = true;
      } else {
        hasExplore = true;
      }
    }
    if (hitBoundaryTool || hasOther) break;
    if (neutralCount === tcs.length) continue;
    if (hasExplore) exploreStreak += 1;
    else break;
  }

  const minExploreStreak = boundaryKind === 'enter_plan_mode' ? 6 : 8;
  if (
    (boundaryKind === 'user' || boundaryKind === 'enter_plan_mode' || boundaryKind === 'start') &&
    exploreStreak >= minExploreStreak &&
    st.plannerScoutEpoch !== boundaryIdx
  ) {
    st.plannerScoutEpoch = boundaryIdx;
    markChanged();
    const msg =
      boundaryKind === 'enter_plan_mode'
        ? `[MAGA Fleet · Plan Exploration] ${exploreStreak} consecutive inline read/search steps without delegation. ` +
          'Spawn parallel `scout` subagent(s) (`model: "flash"`) for independent branch/log/codebase lookups and include `scout`/`runner`/`worker` steps in your `exit_plan_mode` plan.'
        : `[MAGA Fleet · Exploration] ${exploreStreak} consecutive inline read/search/command steps without delegation. ` +
          'Spawn parallel `scout` subagent(s) (`model: "flash"`) for multi-file/log/doc lookups or `runner` (`model: "pro"`) for iterative checks.';
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: msg,
          },
        },
      ],
    };
  }

  return null;
}

export function sanitizeFleetDisplay(str, maxLen = 120) {
  return sanitizePromptText(str, maxLen);
}
