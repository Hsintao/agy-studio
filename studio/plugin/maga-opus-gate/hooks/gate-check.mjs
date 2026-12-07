/**
 * Synchronous, zero-dependency Antigravity Lifecycle Hook Sentinel, Semantic Preflight & Clear Gate.
 * - Appends file touches atomically (`<cid>.touched.log`) to prevent parallel PostToolUse lost updates.
 * - Computes strict per-conversation attribution (`touched ∩ gitChanged`), no-spawn worktree root,
 *   set-based `risk` dedup & delta-based `stop` dedup with `GIT_OPTIONAL_LOCKS=0`.
 * - Writes isolated per-conversation proposals (`opus-gate-proposals/<cid>.json`), eliminating shared-file RMW races.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HIGH_RISK_PATH_RE,
  detectLandingAction,
  findGitRootSync,
  inspectGitSummary,
  isComplexPlanText,
  normalizeRelPath,
  pruneDirFiles,
  readJsonSafe,
  resolveAbsPath,
  resolveEffectiveGateMode,
  resolveEffectiveGitRoot,
  resolveLandingGitRoot,
  sanitizePathDisplay,
  sanitizePromptText,
  sha1Short,
} from './lib/git-landing.mjs';

import {
  consumePreInvocationEscalationHint,
  ensureEscalationState,
  getActiveRung2Escalation,
  recordCommandFailure,
  recordCommandSuccess,
  recordFileEditForEscalation,
  syncEscalationFromTranscript,
} from './lib/escalation.mjs';

import {
  buildPlanDelegationOverwrite,
  checkSubagentClusterGuard,
  checkSubagentRunCommandWaitGuard,
  ensureFleetNudgeState,
  evaluateFleetPreInvocationNudge,
} from './lib/fleet-nudges.mjs';

import {
  GATE_DEFAULT_PREFS,
  evaluateQuotaPolicy,
  isSelfOrHigherModel,
  loadPrefs,
  resolvePaths,
  resolveQuotaSnapshot,
  resolveReviewerSpec,
  withReadOnlySqliteImmutable,
} from './lib/quota-probe.mjs';

import {
  applyAuditBaselineSnapshot,
  buildProposalRecord,
  computeAttribution,
  computeAttributionHash,
  dismissProposalIfActive,
  getProposalPath,
  persistConvState,
  publishProposal,
  removeProposalFile,
  writeProposalFile,
} from './lib/proposal-builder.mjs';

export {
  GATE_DEFAULT_PREFS,
  computeAttributionHash,
  detectLandingAction,
  isComplexPlanText,
  isSelfOrHigherModel,
  resolveEffectiveGateMode,
  resolveReviewerSpec,
};

const PLAN_PATH_RE =
  /(?:^|[\\/])(?:implementation_plan|plan|design|architecture|rfc|spec)(?:[._-][^\\/]*)?\.md$/i;
const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const VALID_KINDS = new Set(['plan', 'risk', 'debug', 'stop', 'review']);
const FILE_EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

function getSafeCid(raw) {
  const cid = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(cid) ? path.basename(cid) : '';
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
  const { conversationsDir } = resolvePaths(opts);
  const dbPath = path.join(conversationsDir, `${safeCid}.db`);
  if (!fs.existsSync(dbPath)) return false;
  try {
    return Boolean(
      withReadOnlySqliteImmutable(dbPath, (db) => {
        const row = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
        if (!row?.data) return false;
        const meta = parseProtoFields(row.data);
        const parentVal = meta.get(5);
        const rootVal = meta.get(6);
        const parentId = parentVal instanceof Uint8Array ? Buffer.from(parentVal).toString('utf8').trim() : '';
        const rootId = rootVal instanceof Uint8Array ? Buffer.from(rootVal).toString('utf8').trim() : '';
        return Boolean(parentId || (rootId && rootId !== safeCid));
      })
    );
  } catch {
    return false;
  }
}

function defaultConvState() {
  return {
    consecutiveErrors: 0,
    lastErrorSig: '',
    touchedAbsFiles: [],
    planFiles: [],
    pendingPlanHash: '',
    pendingPlanReason: '',
    lastAuditedPlanHash: '',
    lastSuggestedPlanHash: '',
    blockingPlanHash: '',
    acknowledgedPlanHash: '',
    lastAuditedRiskHash: '',
    lastSuggestedRiskHash: '',
    lastAuditedStopFiles: 0,
    lastAuditedStopLines: 0,
    lastSuggestedStopFiles: 0,
    lastSuggestedStopLines: 0,
    blockingLandingHash: '',
    acknowledgedLandingHash: '',
    lastAuditedLandingHash: '',
    activeReviewWorker: '',
    autoCalls: 0,
    execEpoch: 0,
    planGateDeniedEpoch: -1,
    exitPlanCalls: 0,
    lastPlanFile: '',
    lastAutoSemanticHash: '',
    lastSuggestedSemanticHash: '',
    escalation: {
      errorCounts: {},
      familyEpisodes: {},
      editRunFail: { pendingFile: '', activeFile: '', count: 0, firstAt: 0, lastAt: 0, rung1Injected: false },
      pendingHintSig: '',
      pendingHintKind: '',
      pendingHintMeta: { count: 0, label: '', cmdFamily: '', file: '' },
      lastClearedAt: 0,
      lastTranscriptStepIdx: -1,
    },
    fleetNudges: { ctx200kSent: false, ctx300kSent: false, plannerScoutEpoch: -1 },
  };
}

function loadConvState(pluginDataDir, cid) {
  if (!cid) {
    return { convFile: '', touchLogFile: '', conv: defaultConvState(), hadLog: false };
  }
  const convFile = path.join(pluginDataDir, `${cid}.json`);
  const touchLogFile = path.join(pluginDataDir, `${cid}.touched.log`);
  const conv = { ...defaultConvState(), ...(readJsonSafe(convFile, null) || {}) };
  if (!Array.isArray(conv.touchedAbsFiles)) conv.touchedAbsFiles = [];
  if (!Array.isArray(conv.planFiles)) conv.planFiles = [];
  if (!Number.isFinite(conv.execEpoch)) conv.execEpoch = 0;
  if (!Number.isFinite(conv.planGateDeniedEpoch)) conv.planGateDeniedEpoch = -1;
  if (!Number.isFinite(conv.exitPlanCalls)) conv.exitPlanCalls = 0;
  ensureEscalationState(conv);
  ensureFleetNudgeState(conv);
  const hadLog = foldTouchLog(conv, touchLogFile);
  return { convFile, touchLogFile, conv, hadLog };
}

function foldTouchLog(conv, touchLogFile) {
  if (!touchLogFile || !fs.existsSync(touchLogFile)) return false;
  let raw = '';
  try {
    raw = fs.readFileSync(touchLogFile, 'utf8');
  } catch {
    return false;
  }
  if (!raw) return false;
  let dirty = false;
  const seen = new Set(conv.touchedAbsFiles);
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed);
      if (typeof rec.abs === 'string' && rec.abs) {
        if (!seen.has(rec.abs)) {
          seen.add(rec.abs);
          conv.touchedAbsFiles.push(rec.abs);
        }
        dirty = true;
      }
      if (rec.isPlan && rec.planHash) {
        if (rec.abs && !conv.planFiles.includes(rec.abs)) {
          conv.planFiles = conv.planFiles.concat(rec.abs).slice(-10);
        }
        conv.pendingPlanHash = rec.planHash;
        if (rec.planReason) conv.pendingPlanReason = rec.planReason;
        if (rec.suggestedPlanHash) conv.lastSuggestedPlanHash = rec.suggestedPlanHash;
        dirty = true;
      }
      if (rec.hasCodeEdit === true) {
        if (rec.abs) recordFileEditForEscalation(conv, rec.abs, { isPlan: Boolean(rec.isPlan) });
        if (conv.execEpoch <= conv.planGateDeniedEpoch) {
          conv.execEpoch = conv.planGateDeniedEpoch + 1;
        }
        dirty = true;
      }
    } catch {}
  }
  if (conv.touchedAbsFiles.length > 120) {
    conv.touchedAbsFiles = conv.touchedAbsFiles.slice(-120);
  }
  return dirty;
}

function resolveLineageRootFromStore(lineage, cid) {
  const safeCid = getSafeCid(cid);
  if (!safeCid || !lineage || typeof lineage !== 'object') {
    return { rootCid: safeCid || cid, edgeMeta: null };
  }
  const byTo = lineage.byTo && typeof lineage.byTo === 'object' ? lineage.byTo : null;
  const byFrom = lineage.byFrom && typeof lineage.byFrom === 'object' ? lineage.byFrom : null;
  let rootCid = safeCid;
  let edgeMeta = null;
  if (byTo || byFrom) {
    const visited = new Set([safeCid]);
    let cur = safeCid;
    for (let hop = 0; hop < 32; hop += 1) {
      const parentEdge = byTo?.[cur];
      const parentCid = getSafeCid(parentEdge?.fromCid);
      if (!parentCid || visited.has(parentCid)) break;
      if (!edgeMeta) edgeMeta = parentEdge;
      visited.add(parentCid);
      cur = parentCid;
    }
    rootCid = cur;
    if (!edgeMeta && Array.isArray(byFrom?.[safeCid]) && byFrom[safeCid].length > 0) {
      edgeMeta = byFrom[safeCid][byFrom[safeCid].length - 1];
    }
  }
  if (rootCid === safeCid && !edgeMeta && Array.isArray(lineage.edges)) {
    const match = lineage.edges.find((e) => e && (e.toCid === safeCid || e.fromCid === safeCid));
    if (match) {
      edgeMeta = match;
      rootCid = getSafeCid(match.rootCid || match.fromCid || '') || safeCid;
    }
  }
  return { rootCid, edgeMeta };
}

function detectDiscussPendingMarker(stateDir, cid, conv) {
  const lineage = stateDir ? readJsonSafe(path.join(stateDir, 'handoff-lineage.json'), null) : null;
  const { rootCid, edgeMeta } = resolveLineageRootFromStore(lineage, cid);
  const charter = rootCid && stateDir ? readJsonSafe(path.join(stateDir, 'lineage-charter', `${rootCid}.json`), null) : null;
  if (edgeMeta?.phase === 'DISCUSS_PENDING' || charter?.phaseOverride === 'DISCUSS_PENDING' || charter?.phase === 'DISCUSS_PENDING') {
    const rev = charter?.revision ?? edgeMeta?.ts ?? 1;
    return { hash: sha1Short(`discuss:charter:${rootCid}:${rev}`), reason: 'DISCUSS_PENDING marker in Lineage Charter awaiting confirmation' };
  }
  const latestPlan = conv.lastPlanFile || conv.planFiles?.[conv.planFiles.length - 1] || '';
  if (latestPlan && fs.existsSync(latestPlan)) {
    try {
      const txt = fs.readFileSync(latestPlan, 'utf8').slice(0, 8000);
      if (/\bDISCUSS_PENDING\b/.test(txt)) return { hash: sha1Short(`discuss:plan:${txt}`), reason: 'Plan artifact marked DISCUSS_PENDING awaiting confirmation' };
    } catch {}
  }
  return null;
}

const DEFAULT_FLEET_PLUGIN_JSON = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'maga-fleet',
  'plugin.json'
);

export function isFleetPluginActive(opts = {}) {
  if (opts?.fleetEnabled === false) return false;
  if (opts?.fleetEnabled === true) return true;
  if (typeof opts?.pluginsDir === 'string') {
    const dir = opts.pluginsDir.trim();
    return Boolean(dir && fs.existsSync(path.join(dir, 'maga-fleet', 'plugin.json')));
  }
  return fs.existsSync(DEFAULT_FLEET_PLUGIN_JSON);
}

const SWARM_NAME_MODEL_FAMILY_RE = /^(?:review-)?(opus|carbon)(?!-gate\b)(?:$|[-_\d])/i;
const SWARM_BRIEF_MODEL_FAMILY_RE =
  /(?:^|\n)\s*(?:role|persona|reviewer|身份|角色)?\s*[:：]?\s*(?:(?:你是\s*|you\s+are\s+)\*{0,2}(claude\s*opus|gemini\s*4\s*carbon)|[^\n.]{0,40}\(\s*`?(claude-opus-\d|gemini-4-carbon)[^)\n]*`?\s*\))/im;

function normalizeSwarmModelToken(raw) {
  return String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function detectSwarmModelFamily(norm) {
  if (!norm) return '';
  if (/claudeopus/.test(norm)) return 'opus';
  if (/gemini4carbon/.test(norm)) return 'carbon';
  return '';
}

/**
 * Guard `swarm` `add` / `model` declarations so workers named or briefed as Opus/Carbon
 * cannot silently fall back to the coordinator's default model when `model` is omitted or mismatched,
 * and unpinned generic workers on Carbon/Opus/Fleet sessions never silently inherit an expensive coordinator model.
 */
export function evaluateSwarmModelDecl(args = {}, { parentModelName = '', fleetActive = false } = {}) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const action = String(safeArgs.action || '').trim().toLowerCase();
  if (action !== 'add' && action !== 'model') return { decision: 'allow' };
  // Allow explicit non-empty model switches via `action: 'model'` (e.g. quota-exhaustion fallback).
  if (action === 'model' && String(safeArgs.model || '').trim()) return { decision: 'allow' };

  const name = String(safeArgs.name || '').trim();
  const nameMatch = SWARM_NAME_MODEL_FAMILY_RE.exec(name);
  let expected = nameMatch ? nameMatch[1].toLowerCase() : '';
  if (!expected) {
    const briefHead = String(safeArgs.brief || '').slice(0, 250);
    const briefMatch = SWARM_BRIEF_MODEL_FAMILY_RE.exec(briefHead);
    if (briefMatch) {
      const fam = briefMatch[1] || briefMatch[2] || '';
      expected = /opus/i.test(fam) ? 'opus' : 'carbon';
    }
  }
  if (!expected) {
    if (
      action === 'add' &&
      !String(safeArgs.model || '').trim() &&
      (fleetActive || /carbon|opus/i.test(String(parentModelName || '')))
    ) {
      const defaultModel = /^(?:verifier|audit|auditor|checker)(?:$|[-_\d])/i.test(name)
        ? 'gemini-4-hydrogen-xhigh'
        : 'gemini-4-neon-high';
      return { decision: 'allow', overwrite: { model: defaultModel } };
    }
    return { decision: 'allow' };
  }

  const norm = normalizeSwarmModelToken(safeArgs.model);
  const ok = expected === 'opus' ? /claudeopus/.test(norm) : /gemini4carbon/.test(norm);
  if (ok) return { decision: 'allow' };

  const recommended = expected === 'opus' ? 'claude-opus-5-5-high' : 'gemini-4-carbon-high';
  const expectedLabel = expected === 'opus' ? 'Claude Opus' : 'Gemini 4 Carbon';
  const actualDesc = safeArgs.model ? `got \`${String(safeArgs.model)}\`` : 'omitted `model`';
  return {
    decision: 'deny',
    reason:
      `[MAGA Swarm Model Guard] Worker \`${name || expected}\` declares ${expectedLabel} but ${actualDesc}. ` +
      `Explicitly pass \`model: "${recommended}"\` (omitting \`model\` silently inherits the coordinator default).`,
  };
}

function extractSwarmOutputModel(payload) {
  const candidates = [payload?.toolResult?.output, payload?.output, payload?.toolResult];
  for (const cand of candidates) {
    if (!cand) continue;
    if (typeof cand === 'object') {
      const m = cand.model || cand.model_display_name || cand.modelDisplayName;
      if (typeof m === 'string' && m.trim()) return m.trim();
      continue;
    }
    if (typeof cand === 'string') {
      const trimmed = cand.trim();
      if (!trimmed) continue;
      for (const line of [trimmed, ...trimmed.split(/\r?\n/).reverse()]) {
        const s = line.trim();
        if (!s.startsWith('{') || !s.endsWith('}')) continue;
        try {
          const obj = JSON.parse(s);
          const m = obj?.model || obj?.model_display_name || obj?.modelDisplayName;
          if (typeof m === 'string' && m.trim()) return m.trim();
        } catch {}
      }
    }
  }
  return '';
}

function inspectSwarmAddModelMismatch(payload, args) {
  const reqNorm = normalizeSwarmModelToken(args?.model);
  const reqFamily = detectSwarmModelFamily(reqNorm);
  if (!reqFamily) return null;
  const actualModel = extractSwarmOutputModel(payload);
  if (!actualModel) return null;
  const actNorm = normalizeSwarmModelToken(actualModel);
  if (!actNorm) return null;
  const matched = reqFamily === 'opus' ? /claudeopus/.test(actNorm) : /gemini4carbon/.test(actNorm);
  if (matched) return null;
  const workerName = String(args?.name || 'swarm').trim() || 'swarm';
  return {
    systemMessage: '',
    metadata: {
      user_markdown:
        `⚠️ **AGY Studio Swarm Model Mismatch**: Worker \`${workerName}\` requested \`${String(args.model)}\` ` +
        `but host spawned \`${actualModel}\`.`,
    },
  };
}

/**
 * Evaluate a single Antigravity lifecycle hook payload synchronously.
 * Accepts optional path/clock overrides via `opts` for isolated unit tests.
 */
export function evaluateHookEvent(payload = {}, opts = {}) {
  const event = String(payload?.hookEventName || '');
  const emptyResult = event === 'PreToolUse' ? { decision: 'allow' } : {};
  if (!payload || typeof payload !== 'object') return emptyResult;

  if (event === 'PreToolUse') {
    const toolName = String(payload.toolCall?.name || '').trim().toLowerCase();
    const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
    if (toolName === 'swarm') {
      if (payload.isSubagent === true || payload.parentConversationId || payload.parent_conversation_id) return emptyResult;
      return evaluateSwarmModelDecl(args, {
        parentModelName: payload.modelName,
        fleetActive: isFleetPluginActive(opts),
      });
    }
  }

  const { stateDir, conversationsDir, prefsFile, quotaFile, proposalsDir, pluginDataDir } = resolvePaths(opts);
  const cid = getSafeCid(payload.conversationId);
  if (!cid) return emptyResult;

  const fleetActive = isFleetPluginActive(opts);

  // Subagent / child conversations never publish standalone review proposals or trigger delegation nudges,
  // while PreToolUse guards shared-cluster destructive/job-control SSH commands via `ask` whenever maga-fleet is installed,
  // and enforces bounded run_command waits (<=120s timeout/sleep/loop) via `deny`.
  if (isChildConversation(cid, payload, { conversationsDir })) {
    if (event === 'PreToolUse' && fleetActive) {
      const toolName = String(payload.toolCall?.name || '').trim();
      const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
      return (
        checkSubagentClusterGuard(toolName, args) ||
        checkSubagentRunCommandWaitGuard(toolName, args) ||
        emptyResult
      );
    }
    return emptyResult;
  }

  const basePrefs = loadPrefs(prefsFile);
  // Global/project review gate (`off` | `semi` | `auto`), independent from zero-friction `maga-fleet` levers.
  const effectiveGate = resolveEffectiveGateMode(basePrefs, payload.cwd || '', stateDir);
  const opusReviewEnabled =
    basePrefs.opusGateMode !== 'off' &&
    effectiveGate.mode !== 'off' &&
    !isSelfOrHigherModel(basePrefs.opusGateModel, payload.modelName);
  if (!opusReviewEnabled && !fleetActive) {
    if (event === 'PostToolUse' && String(payload.toolCall?.name || '').trim().toLowerCase() === 'swarm') {
      const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
      if (String(args.action || '').trim().toLowerCase() === 'add') {
        return inspectSwarmAddModelMismatch(payload, args) || {};
      }
    }
    return emptyResult;
  }
  const prefs = effectiveGate.mode !== basePrefs.opusGateMode ? { ...basePrefs, opusGateMode: effectiveGate.mode } : basePrefs;

  const { convFile, touchLogFile, conv, hadLog } = loadConvState(pluginDataDir, cid);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const quota = resolveQuotaSnapshot(quotaFile);

  const allowWithExitPlanLicense = (rawPlan, exitCallsVal) => {
    if (!fleetActive) return emptyResult;
    const ow = buildPlanDelegationOverwrite(rawPlan, exitCallsVal);
    return ow ? { decision: 'allow', overwrite: ow } : emptyResult;
  };

  const handleRung2Proposal = (escRes) => {
    if (!opusReviewEnabled || !prefs.opusGateCheckpoints.debug || !escRes?.emitProposal) return;
    const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
    if (curProp?.dismissed === true && curProp?.dismissedDiffHash === escRes.diffHash) return;
    const qp = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
    const gitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
    publishProposal(proposalsDir, cid, {
      kind: 'debug', source: 'hook', diffHash: escRes.diffHash,
      reason: `Repeated command failures (${escRes.count}x: ${escRes.sigLabel.slice(0, 80)})`,
      changedFiles: conv.touchedAbsFiles.length,
      highRiskFiles: conv.touchedAbsFiles.map((p) => normalizeRelPath(p, gitRoot) || p).filter((r) => HIGH_RISK_PATH_RE.test(r)).slice(0, 10),
      worktreeRoot: gitRoot, escalationRung: 2, recommendBoost: true, errorSig: escRes.sigLabel, errorSigCount: escRes.count,
      conv, quota, quotaPolicy: qp, now,
    });
  };
  const syncTranscriptEscalation = () => {
    const res = syncEscalationFromTranscript(conv, payload.transcriptPath, { now });
    if (opusReviewEnabled) {
      if (res.shouldDismissDebug && res.rung2Events.length === 0) dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'debug');
      for (const r2 of res.rung2Events) handleRung2Proposal(r2);
    }
    return res;
  };

  if (event === 'PreToolUse') {
    const toolName = String(payload.toolCall?.name || '').trim();
    const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};

    if (toolName === 'exit_plan_mode') {
      const rawPlan = typeof args.plan === 'string' ? args.plan : '';
      if (!opusReviewEnabled) {
        const res = allowWithExitPlanLicense(rawPlan, conv.exitPlanCalls);
        conv.exitPlanCalls += 1;
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return res;
      }
      if (!prefs.opusGateCheckpoints.plan || !rawPlan.trim()) {
        const res = rawPlan.trim() ? allowWithExitPlanLicense(rawPlan, conv.exitPlanCalls) : emptyResult;
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return res;
      }
      const planHash = sha1Short(`exit_plan_mode:${rawPlan.slice(0, 8000)}`);
      if (
        conv.planGateDeniedEpoch === conv.execEpoch ||
        conv.lastAuditedPlanHash === planHash ||
        conv.acknowledgedPlanHash === planHash
      ) {
        const effCalls = conv.planGateDeniedEpoch === conv.execEpoch ? 0 : conv.exitPlanCalls;
        conv.blockingPlanHash = '';
        conv.acknowledgedPlanHash = planHash;
        if (conv.planGateDeniedEpoch === conv.execEpoch && conv.pendingPlanHash) {
          conv.lastAuditedPlanHash = conv.pendingPlanHash;
          conv.pendingPlanHash = '';
          conv.pendingPlanReason = '';
        }
        conv.exitPlanCalls += 1;
        dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'plan');
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return allowWithExitPlanLicense(rawPlan, effCalls);
      }
      if (!isComplexPlanText(rawPlan, conv.exitPlanCalls)) {
        const res = allowWithExitPlanLicense(rawPlan, conv.exitPlanCalls);
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return res;
      }
      let planFilePath = '';
      try {
        fs.mkdirSync(pluginDataDir, { recursive: true });
        const candidatePath = path.join(pluginDataDir, `${cid}.plan-${planHash}.md`);
        fs.writeFileSync(candidatePath, rawPlan, 'utf8');
        planFilePath = candidatePath;
        conv.lastPlanFile = planFilePath;
        if (!conv.planFiles.includes(planFilePath)) {
          conv.planFiles = conv.planFiles.concat(planFilePath).slice(-10);
        }
      } catch {}

      const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
      if (prefs.opusGateMode === 'auto' && quotaPolicy.healthy && conv.autoCalls < prefs.opusGateMaxAutoPerSession) {
        conv.autoCalls += 1;
        conv.exitPlanCalls += 1;
        conv.planGateDeniedEpoch = conv.execEpoch;
        conv.pendingPlanHash = planHash;
        conv.pendingPlanReason = 'Plan finalized via exit_plan_mode';
        conv.blockingPlanHash = planHash;
        removeProposalFile(proposalsDir, cid);
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        const fallbackNote = quotaPolicy.fallbackFrom ? ' [Quota Fallback: Opus -> Carbon High]' : '';
        const dispatchInstr =
          quotaPolicy.reviewerModel === 'codex'
            ? `Invoke the read-only \`codex_review\` MCP tool from \`maga-codex\` (do NOT call \`swarm\`) to review this plan before implementing; if \`codex_review\` errors (missing binary, relay allowlist block, timeout, or invalid schema), treat the gate as failed and fall back to Carbon/Opus rather than approving.`
            : `Load the \`opus-gate\` skill and invoke \`swarm\` with one read-only ${quotaPolicy.label} worker \`${quotaPolicy.workerName}\` (\`model: "${quotaPolicy.recommendedModelId}"\`) to review this plan before implementing. Omit fork.`;
        return {
          decision: 'deny',
          reason:
            `[MAGA Review Gate · plan] Complex plan detected before execution.${fallbackNote}` +
            (planFilePath ? ` Plan saved to: ${sanitizePathDisplay(planFilePath)}.` : '') +
            ` ${dispatchInstr}` +
            ` After applying review feedback (or to proceed without review), re-call \`exit_plan_mode\` — it will be allowed through.`,
        };
      }

      const prevExitCalls = conv.exitPlanCalls;
      conv.exitPlanCalls += 1;
      conv.pendingPlanHash = planHash;
      conv.pendingPlanReason = 'Plan finalized via exit_plan_mode';
      if (prefs.opusGateMode === 'auto') {
        conv.acknowledgedPlanHash = planHash;
      }
      const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
      if (
        conv.lastSuggestedPlanHash !== planHash &&
        !(curProp?.dismissed === true && curProp?.dismissedDiffHash === planHash)
      ) {
        const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
        publishProposal(proposalsDir, cid, {
          kind: 'plan', source: 'hook', reason: 'Plan finalized via exit_plan_mode',
          diffHash: planHash, changedFiles: conv.touchedAbsFiles.length,
          planFiles: planFilePath ? [planFilePath] : [], worktreeRoot: effectiveGitRoot,
          conv, quota, quotaPolicy, now,
        });
        conv.lastSuggestedPlanHash = planHash;
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return allowWithExitPlanLicense(rawPlan, prevExitCalls);
    }

    if (!opusReviewEnabled) {
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return emptyResult;
    }

    if (FILE_EDIT_TOOLS.has(toolName)) {
      const rawFile = args.Path || args.path || args.TargetFile || args.AbsolutePath || '';
      const absPath = resolveAbsPath(rawFile, payload.cwd || '');
      const isPlanTarget = Boolean(args.ArtifactMetadata?.RequestFeedback) || (absPath ? PLAN_PATH_RE.test(absPath) : false);
      if (!prefs.opusGateCheckpoints.plan || !conv.pendingPlanHash) {
        if (!isPlanTarget) dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'plan');
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      if (isPlanTarget) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      // PreToolUse NEVER blocks coding after a plan write with `decision: 'deny'` in ANY mode.
      // Surface the non-blocking dock pill once if unacknowledged, then allow execution seamlessly.
      const planHash = conv.pendingPlanHash;
      const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
      if (
        prefs.opusGateMode === 'auto' &&
        conv.lastAuditedPlanHash !== planHash &&
        conv.acknowledgedPlanHash !== planHash &&
        !(curProp?.dismissed === true && curProp?.dismissedDiffHash === planHash)
      ) {
        const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
        const planDisplayList = conv.planFiles
          .map((p) => sanitizePathDisplay(normalizeRelPath(p, effectiveGitRoot) || p))
          .filter(Boolean)
          .slice(-5);
        const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
        const planNames = planDisplayList.length ? planDisplayList.join(', ') : 'plan artifact';
        publishProposal(proposalsDir, cid, {
          kind: 'plan', source: 'hook',
          reason: `Plan artifact ready for optional review (${sanitizePromptText(planNames, 120)})`,
          diffHash: planHash, changedFiles: conv.touchedAbsFiles.length,
          planFiles: planDisplayList, worktreeRoot: effectiveGitRoot,
          conv, quota, quotaPolicy, now,
        });
      } else {
        dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'plan');
      }
      conv.acknowledgedPlanHash = planHash;
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return emptyResult;
    }

    if (toolName === 'run_command') {
      const commandLine = String(args.CommandLine || args.command || '');
      const landing = detectLandingAction(commandLine, payload.cwd || '');
      if (!landing) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return emptyResult;
      }
      // PreToolUse NEVER blocks reversible local `git merge`, `git push`, or `deploy` with `deny` in ANY mode.
      // In `auto` mode, optionally publish a non-blocking dock suggestion pill for unreviewed high-risk diffs.
      if (prefs.opusGateMode === 'auto' && (conv.touchedAbsFiles.length > 0 || opts.gitSummary)) {
        const effectiveGitRoot = resolveLandingGitRoot(conv.touchedAbsFiles, landing.repoDir, payload.cwd || '');
        const git =
          opts.gitSummary ||
          inspectGitSummary(effectiveGitRoot, {
            includeBranchDiff: true,
            mergeRepoDir: landing.repoDir,
            mergeSourceRef: landing.sourceRef,
            includeUpstreamOnMain: landing.action === 'push' || landing.action === 'deploy',
          });
        if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
        const attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
        const riskHit = prefs.opusGateCheckpoints.risk && attr.stopFiles > 0 && attr.highRiskRel.length > 0;
        const landingHash = riskHit ? computeAttributionHash(attr) : '';
        const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
        if (
          riskHit &&
          conv.lastAuditedLandingHash !== landingHash &&
          conv.acknowledgedLandingHash !== landingHash &&
          !(curProp?.dismissed === true && curProp?.dismissedDiffHash === landingHash)
        ) {
          const reason = `Optional pre-${landing.action} high-risk review (${attr.highRiskRel.slice(0, 3).join(', ')})`;
          const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
          publishProposal(proposalsDir, cid, {
            kind: 'risk', source: 'hook', reason, diffHash: landingHash,
            changedFiles: attr.stopFiles, changedLines: attr.stopLines,
            highRiskFiles: attr.highRiskRel, worktreeRoot: effectiveGitRoot,
            conv, quota, quotaPolicy, now,
          });
          conv.acknowledgedLandingHash = landingHash;
          persistConvState(convFile, conv, touchLogFile, pluginDataDir);
          return emptyResult;
        }
      }
      dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'risk' || p.kind === 'stop');
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return emptyResult;
    }

    if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return emptyResult;
  }

  if (event === 'PreInvocation') {
    if (!fleetActive && basePrefs.opusGateCheckpoints.debug === false) {
      return {};
    }
    const syncRes = syncTranscriptEscalation();
    const allowDebugHint = !opusReviewEnabled || prefs.opusGateCheckpoints.debug !== false;
    let nudge = allowDebugHint && (fleetActive || opusReviewEnabled) ? consumePreInvocationEscalationHint(conv) : null;
    if (!nudge && fleetActive) nudge = evaluateFleetPreInvocationNudge(conv, payload.transcriptPath);
    if (syncRes.processed > 0 || syncRes.cursorAdvanced || nudge || hadLog) {
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    }
    return nudge || {};
  }

  if (event === 'PostToolUse') {
    const toolName = String(payload.toolCall?.name || '').trim();
    if (toolName === 'run_command') {
      const errText = typeof payload.error === 'string' ? payload.error.trim() : '';
      const cmdLine = String(payload.toolCall?.args?.CommandLine || payload.toolCall?.args?.command || '');
      if (errText) {
        if (payload.transcriptPath && fs.existsSync(payload.transcriptPath)) syncTranscriptEscalation();
        const alreadySyncedStep =
          Number.isInteger(payload.stepIdx) && conv.escalation.lastTranscriptStepIdx >= payload.stepIdx;
        if (!alreadySyncedStep) {
          handleRung2Proposal(recordCommandFailure(conv, { errText, cmdLine, now }));
          if (Number.isInteger(payload.stepIdx) && payload.stepIdx > conv.escalation.lastTranscriptStepIdx) {
            conv.escalation.lastTranscriptStepIdx = payload.stepIdx;
          }
        }
      } else if (payload.transcriptPath && fs.existsSync(payload.transcriptPath)) {
        syncTranscriptEscalation();
      } else {
        const okRes = recordCommandSuccess(conv, { cmdLine, now });
        if (opusReviewEnabled && okRes.shouldDismissDebug) {
          dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'debug');
        }
      }
      if (opusReviewEnabled && detectLandingAction(cmdLine, payload.cwd || '')) {
        dismissProposalIfActive(proposalsDir, cid, (p) => p.kind === 'risk' || p.kind === 'stop');
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    if (toolName === 'swarm') {
      const errText = typeof payload.error === 'string' ? payload.error.trim() : '';
      if (errText) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return {};
      }
      const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
      const action = String(args.action || '').trim().toLowerCase();
      const mismatchWarn = action === 'add' ? inspectSwarmAddModelMismatch(payload, args) : null;
      if (!opusReviewEnabled) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return mismatchWarn || {};
      }
      const name = String(args.name || '').trim();
      const isReviewName = /(?:^|[-_])(?:opus|carbon|review)(?:[-_]|$)/i.test(name);
      const isReviewAdd = action === 'add' && isReviewName;
      const isReviewKill =
        action === 'kill' && ((Boolean(conv.activeReviewWorker) && conv.activeReviewWorker === name) || isReviewName);

      if (!isReviewAdd && !isReviewKill) {
        if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return mismatchWarn || {};
      }

      if (isReviewAdd) {
        conv.activeReviewWorker = name;
        conv.planGateDeniedEpoch = conv.execEpoch;
        removeProposalFile(proposalsDir, cid);
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
        return mismatchWarn || {};
      }

      conv.activeReviewWorker = '';
      const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
      const git = opts.gitSummary || (effectiveGitRoot ? inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true }) : null);
      if (git && !git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
      const attr = git ? computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) }) : null;
      applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr);
      return {};
    }

    const mcpArgs = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
    const mcpName = toolName === 'call_mcp_tool' ? String(mcpArgs.ToolName || mcpArgs.tool_name || mcpArgs.name || '').trim() : toolName;
    if (mcpName === 'codex_review' || mcpName.endsWith('_codex_review')) {
      if (!payload.error && opusReviewEnabled) {
        conv.activeReviewWorker = '';
        const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
        const git = opts.gitSummary || (effectiveGitRoot ? inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true }) : null);
        if (git && !git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
        const attr = git ? computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) }) : null;
        applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr);
      }
      return {};
    }

    if (FILE_EDIT_TOOLS.has(toolName)) {
      const args = payload.toolCall?.args && typeof payload.toolCall.args === 'object' ? payload.toolCall.args : {};
      const rawFile = args.Path || args.path || args.TargetFile || args.AbsolutePath || '';
      const absPath = resolveAbsPath(rawFile, payload.cwd || '');
      const isPlan = Boolean(args.ArtifactMetadata?.RequestFeedback) || (absPath ? PLAN_PATH_RE.test(absPath) : false);
      if (!absPath && !isPlan) return {};

      const planBody = isPlan
        ? String(
            args.Content ??
              args.CodeContent ??
              args.Replacement ??
              args.ReplacementContent ??
              (Array.isArray(args.ReplacementChunks) ? JSON.stringify(args.ReplacementChunks) : '')
          ).slice(0, 4000)
        : '';
      const planHash = isPlan ? sha1Short(`${absPath || 'plan'}:${planBody}`) : '';
      const planReason = isPlan
        ? absPath
          ? `Plan artifact updated (${sanitizePathDisplay(path.basename(absPath))})`
          : 'Plan artifact ready for review'
        : '';

      let suggestedPlanHash = '';
      if (opusReviewEnabled && isPlan && prefs.opusGateCheckpoints.plan && prefs.opusGateMode === 'semi') {
        const curProp = readJsonSafe(getProposalPath(proposalsDir, cid), null);
        if (curProp?.diffHash !== planHash && conv.lastSuggestedPlanHash !== planHash) {
          const qp = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
          const gitRoot = findGitRootSync(absPath || payload.cwd || '');
          const dispPlan = absPath ? normalizeRelPath(absPath, gitRoot) || absPath : '';
          const planList = Array.from(
            new Set([
              ...conv.planFiles.map((p) => normalizeRelPath(p, gitRoot) || p),
              ...(dispPlan ? [dispPlan] : []),
            ])
          ).slice(-5);
          publishProposal(proposalsDir, cid, {
            kind: 'plan', source: 'hook', reason: planReason, diffHash: planHash,
            changedFiles: conv.touchedAbsFiles.length, planFiles: planList, worktreeRoot: gitRoot,
            conv, quota, quotaPolicy: qp, now,
          });
          suggestedPlanHash = planHash;
        }
      }
      fs.mkdirSync(pluginDataDir, { recursive: true });
      fs.appendFileSync(
        touchLogFile,
        `${JSON.stringify({ abs: absPath, isPlan, hasCodeEdit: !isPlan, planHash, planReason, suggestedPlanHash })}\n`,
        'utf8'
      );
      return {};
    }
    return {};
  }

  if (event === 'Stop') {
    if (!opusReviewEnabled) {
      const syncRes = syncTranscriptEscalation();
      if (syncRes.processed > 0 || syncRes.cursorAdvanced || hadLog) {
        persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      }
      return {};
    }
    if (payload.terminationReason !== 'NO_TOOL_CALL' || payload.continuationActive === true) {
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    let justPausedLanding = false;
    let justPausedPlan = false;
    if (conv.blockingLandingHash) {
      conv.acknowledgedLandingHash = conv.blockingLandingHash;
      conv.blockingLandingHash = '';
      justPausedLanding = true;
    }
    if (conv.blockingPlanHash) {
      conv.acknowledgedPlanHash = conv.blockingPlanHash;
      conv.blockingPlanHash = '';
      if (prefs.opusGateMode === 'semi') {
        conv.lastSuggestedPlanHash = conv.acknowledgedPlanHash;
      }
      justPausedPlan = true;
    }
    if (conv.pendingPlanHash) {
      conv.acknowledgedPlanHash = conv.pendingPlanHash;
    }

    const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, payload.cwd || '');
    const git = opts.gitSummary || inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true });
    if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;

    const attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
    const riskHash = attr.highRiskRel.length ? sha1Short(attr.highRiskRel.slice().sort().join('\n')) : '';

    if (justPausedLanding || justPausedPlan) {
      if (justPausedLanding) {
        if (riskHash) conv.lastSuggestedRiskHash = riskHash;
        conv.lastSuggestedStopFiles = Math.max(conv.lastSuggestedStopFiles, attr.stopFiles);
        conv.lastSuggestedStopLines = Math.max(conv.lastSuggestedStopLines, attr.stopLines);
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    const discussMarker = prefs.opusGateCheckpoints.plan ? detectDiscussPendingMarker(stateDir, cid, conv) : null;
    if (discussMarker && !conv.pendingPlanHash) {
      conv.pendingPlanHash = discussMarker.hash;
      conv.pendingPlanReason = discussMarker.reason;
    }

    const planPending = Boolean(conv.pendingPlanHash);
    const existingSemiPlan =
      prefs.opusGateMode === 'semi' ? readJsonSafe(getProposalPath(proposalsDir, cid), null) : null;
    const planEligible =
      prefs.opusGateCheckpoints.plan &&
      planPending &&
      ((prefs.opusGateMode === 'auto' && conv.lastAuditedPlanHash !== conv.pendingPlanHash) ||
        (prefs.opusGateMode === 'semi' &&
          conv.lastSuggestedPlanHash !== conv.pendingPlanHash &&
          existingSemiPlan?.diffHash !== conv.pendingPlanHash));

    const riskNotSeen =
      prefs.opusGateMode === 'auto'
        ? conv.lastAuditedRiskHash !== riskHash
        : conv.lastSuggestedRiskHash !== riskHash;
    const riskEligible =
      prefs.opusGateCheckpoints.risk && attr.stopFiles > 0 && attr.highRiskRel.length > 0 && riskNotSeen;

    // Mechanical line-count stop trigger retired; use semantic plan/DISCUSS_PENDING, high-risk, or >=3 error loop triggers.
    const stopEligible = false;

    syncTranscriptEscalation();
    const rung2Debug = prefs.opusGateCheckpoints.debug ? getActiveRung2Escalation(conv) : null;
    const curStopProp = rung2Debug ? readJsonSafe(getProposalPath(proposalsDir, cid), null) : null;
    const debugNotDismissed = Boolean(rung2Debug && !(curStopProp?.dismissed === true && curStopProp?.dismissedDiffHash === rung2Debug.rung2DiffHash));
    let kind = '';
    let reason = '';
    if (debugNotDismissed) {
      kind = 'debug';
      reason = `Repeated command failures (${rung2Debug.count}x: ${String(rung2Debug.sigLabel || '').slice(0, 80)})`;
    } else if (planEligible) {
      kind = 'plan';
      reason = conv.pendingPlanReason || 'Plan artifact ready for review';
    } else if (riskEligible) {
      kind = 'risk';
      reason = `High-risk file changes (${attr.highRiskRel.slice(0, 3).join(', ')})`;
    } else if (stopEligible) {
      kind = 'stop';
      reason = `Substantial workspace diff (${attr.stopFiles} files, ${attr.stopLines} lines)`;
    }

    if (!kind) {
      dismissProposalIfActive(proposalsDir, cid, (p) => {
        if (p.source !== 'hook') return false;
        if (p.kind === 'risk' || p.kind === 'stop') return true;
        if (p.kind === 'debug') return !rung2Debug;
        if (p.kind === 'plan') return !hadLog;
        return false;
      });
      if (hadLog || conv.pendingPlanHash) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return {};
    }

    const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: payload.modelName });
    const canAutoContinue =
      prefs.opusGateMode === 'auto' &&
      quotaPolicy.healthy &&
      conv.autoCalls < prefs.opusGateMaxAutoPerSession;

    const planDisplayList = conv.planFiles
      .map((p) => sanitizePathDisplay(normalizeRelPath(p, effectiveGitRoot) || p))
      .filter(Boolean)
      .slice(-5);

    if (canAutoContinue) {
      conv.autoCalls += 1;
      if (kind === 'plan') {
        conv.lastAuditedPlanHash = conv.pendingPlanHash;
        conv.pendingPlanHash = '';
        conv.pendingPlanReason = '';
      } else {
        if (riskHash) conv.lastAuditedRiskHash = riskHash;
        conv.lastAuditedStopFiles = Math.max(conv.lastAuditedStopFiles, attr.stopFiles);
        conv.lastAuditedStopLines = Math.max(conv.lastAuditedStopLines, attr.stopLines);
      }
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      removeProposalFile(proposalsDir, cid);

      const safeReason = sanitizePromptText(reason, 200);
      const wtNote = effectiveGitRoot ? ` Worktree: ${sanitizePathDisplay(effectiveGitRoot)}.` : '';
      const planNote = kind === 'plan' && planDisplayList.length ? ` Plan artifacts: ${planDisplayList.join(', ')}.` : '';
      const riskNote =
        kind !== 'plan' && attr.highRiskRel.length ? ` High-risk files: ${attr.highRiskRel.slice(0, 5).join(', ')}.` : '';
      const fallbackNote = quotaPolicy.fallbackFrom
        ? ' [Quota Fallback: Opus -> Carbon High]'
        : '';
      const forkNote =
        kind === 'debug' ? ' You may use fork: "coordinator" if warm error context is needed.' : ' Omit fork to keep context compact.';
      const dispatchText =
        quotaPolicy.reviewerModel === 'codex'
          ? `Invoke the read-only \`codex_review\` MCP tool from \`maga-codex\` (not \`swarm\`) and report Verdict (APPROVE/REVISE/HOLD) and P0/P1/P2 findings.`
          : `Load the \`opus-gate\` skill and invoke \`swarm\` with one read-only ${quotaPolicy.label} worker \`${quotaPolicy.workerName}\` (\`model: "${quotaPolicy.recommendedModelId}"\`).${forkNote} ` +
            `Instruct it to post \`@coordinator [done]\` with Verdict (APPROVE/REVISE/HOLD) and P0/P1/P2 findings.`;
      return {
        decision: 'continue',
        reason: `[MAGA Review Gate · ${kind}] ${safeReason}.${fallbackNote}${wtNote}${planNote}${riskNote} ${dispatchText}`,
      };
    }

    const landingHash = attr.stopFiles > 0 ? computeAttributionHash(attr) : '';
    const diffHash = kind === 'plan' ? conv.pendingPlanHash : kind === 'debug' ? (rung2Debug?.rung2DiffHash || '') : landingHash || riskHash || git.diffHash || '';
    publishProposal(proposalsDir, cid, {
      kind, source: 'hook', reason, diffHash,
      changedFiles: attr.stopFiles, changedLines: attr.stopLines,
      highRiskFiles: attr.highRiskRel, planFiles: kind === 'plan' ? planDisplayList : [],
      worktreeRoot: effectiveGitRoot,
      ...(kind === 'debug' && rung2Debug ? { escalationRung: 2, recommendBoost: true, errorSig: rung2Debug.sigLabel, errorSigCount: rung2Debug.count } : {}),
      conv, quota, quotaPolicy, now,
    });

    if (kind === 'plan') {
      conv.lastSuggestedPlanHash = conv.pendingPlanHash;
    } else {
      if (riskHash) conv.lastSuggestedRiskHash = riskHash;
      conv.lastSuggestedStopFiles = Math.max(conv.lastSuggestedStopFiles, attr.stopFiles);
      conv.lastSuggestedStopLines = Math.max(conv.lastSuggestedStopLines, attr.stopLines);
      if (landingHash) conv.acknowledgedLandingHash = landingHash;
    }
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return {};
  }

  return {};
}

/**
 * Evaluate a model-initiated semantic checkpoint request before calling `swarm`.
 * Enforces user mode (`off`/`semi`/`auto`), checkpoint switches, quota thresholds & per-session auto cap.
 */
export function evaluatePreflight(params = {}, opts = {}) {
  const rawKind = String(params?.kind || '').trim().toLowerCase();
  const kind = VALID_KINDS.has(rawKind) ? rawKind : 'review';

  const { stateDir, conversationsDir, prefsFile, quotaFile, proposalsDir, pluginDataDir } = resolvePaths(opts);
  const basePrefs = loadPrefs(prefsFile);
  if (basePrefs.opusGateMode === 'off') {
    return { action: 'skip', reason: 'mode_off', mode: 'off' };
  }
  const effectiveCwd = params?.cwd || opts?.cwd || '';
  const effectiveGate = resolveEffectiveGateMode(basePrefs, effectiveCwd, stateDir);
  if (effectiveGate.mode === 'off') {
    return {
      action: 'skip',
      reason: effectiveGate.source === 'project' ? 'project_mode_off' : 'mode_off',
      mode: 'off',
    };
  }
  const prefs =
    effectiveGate.mode !== basePrefs.opusGateMode ? { ...basePrefs, opusGateMode: effectiveGate.mode } : basePrefs;
  if (isSelfOrHigherModel(prefs.opusGateModel, params?.model)) {
    return { action: 'skip', reason: 'already_self_or_higher', reviewerModel: prefs.opusGateModel };
  }

  const cpEnabled =
    kind === 'review' ? prefs.opusGateCheckpoints.stop !== false : prefs.opusGateCheckpoints[kind] !== false;
  if (!cpEnabled) {
    return { action: 'skip', reason: 'checkpoint_disabled', kind, mode: prefs.opusGateMode };
  }

  const cid = getSafeCid(params?.cid);
  if (cid && isChildConversation(cid, params, { conversationsDir })) {
    return { action: 'skip', reason: 'subagent_conversation', kind, mode: prefs.opusGateMode };
  }
  const { convFile, touchLogFile, conv, hadLog } = loadConvState(pluginDataDir, cid);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const quota = resolveQuotaSnapshot(quotaFile);
  const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: params?.model });

  const reasonText = sanitizePromptText(params?.reason || '', 220) || `Semantic ${kind} checkpoint`;
  const fileList = (Array.isArray(params?.files) ? params.files : String(params?.files || '').split(','))
    .map((s) => sanitizePathDisplay(s))
    .filter(Boolean)
    .slice(0, 10);
  const semanticHash = sha1Short(`${kind}|${reasonText}|${fileList.join(',')}`);
  const recommendedModelId = quotaPolicy.recommendedModelId;
  const proposalPublished = Boolean(cid);
  const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, effectiveCwd);

  const writeSemanticProposal = () => {
    if (!cid) return;
    writeProposalFile(
      proposalsDir,
      cid,
      buildProposalRecord({
        kind,
        source: 'semantic',
        reason: reasonText,
        diffHash: semanticHash,
        changedFiles: conv.touchedAbsFiles.length,
        highRiskFiles: kind === 'plan' ? [] : fileList,
        planFiles: kind === 'plan' ? fileList : [],
        worktreeRoot: effectiveGitRoot,
        conv,
        quota,
        quotaPolicy,
        now,
      })
    );
  };

  const preflightBase = () => ({
    kind,
    reviewerModel: quotaPolicy.reviewerModel,
    workerName: quotaPolicy.workerName,
    quotaPool: quotaPolicy.quotaPool,
    recommendedTier: 'high',
    recommendedModelId,
    dispatchTool: quotaPolicy.reviewerModel === 'codex' ? 'codex_review' : 'swarm',
    ...(quotaPolicy.reviewerModel === 'codex'
      ? { dispatchGuidance: 'Invoke the read-only codex_review MCP tool from maga-codex (do NOT call swarm).' }
      : {}),
    fallbackAvailable: Boolean(quotaPolicy.fallbackAvailable),
    fallbackModel: quotaPolicy.fallbackModel || '',
    fallbackModelId: quotaPolicy.fallbackModelId || '',
    pool5hPct: quotaPolicy.pool5hPct,
    poolWeeklyPct: quotaPolicy.poolWeeklyPct,
    claude5hPct: quota.claude5hPct,
    claudeWeeklyPct: quota.claudeWeeklyPct,
    gemini5hPct: quota.gemini5hPct,
    geminiWeeklyPct: quota.geminiWeeklyPct,
  });

  if (prefs.opusGateMode === 'auto') {
    if (cid && conv.lastAutoSemanticHash === semanticHash) {
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return { action: 'skip', reason: 'already_audited', mode: 'auto', kind };
    }
    if (quotaPolicy.healthy && conv.autoCalls < prefs.opusGateMaxAutoPerSession) {
      conv.autoCalls += 1;
      conv.lastAutoSemanticHash = semanticHash;
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      if (cid) removeProposalFile(proposalsDir, cid);
      return {
        action: 'run_swarm',
        mode: 'auto',
        ...preflightBase(),
        fallbackFrom: quotaPolicy.fallbackFrom || '',
        fallbackReason: quotaPolicy.fallbackReason || '',
        autoCallsUsed: conv.autoCalls,
        autoCallsMax: prefs.opusGateMaxAutoPerSession,
      };
    }

    const downgradedReason = !quotaPolicy.healthy ? 'quota_blocked' : 'auto_cap_reached';
    writeSemanticProposal();
    conv.lastSuggestedSemanticHash = semanticHash;
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return {
      action: 'propose',
      mode: 'auto',
      downgradedReason,
      ...preflightBase(),
      quotaBlocked: !quotaPolicy.healthy,
      proposalPublished,
    };
  }

  if (cid && conv.lastSuggestedSemanticHash !== semanticHash) {
    writeSemanticProposal();
    conv.lastSuggestedSemanticHash = semanticHash;
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
  } else if (hadLog) {
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
  }
  return {
    action: 'propose',
    mode: 'semi',
    ...preflightBase(),
    quotaBlocked: !quotaPolicy.healthy,
    proposalPublished,
  };
}

/**
 * Clear pending proposals & snapshot current risk/stop baseline after an Opus review completes.
 * Prevents immediate post-review coordinator fix-ups from re-triggering stale pills.
 */
export function clearGateState(params = {}, opts = {}) {
  const cid = getSafeCid(params?.cid);
  if (!cid) return { ok: false, error: 'invalid_cid' };

  const { proposalsDir, pluginDataDir } = resolvePaths(opts);
  const { convFile, touchLogFile, conv } = loadConvState(pluginDataDir, cid);
  conv.activeReviewWorker = '';

  const effectiveGitRoot = findGitRootSync(params?.dir || '') || resolveEffectiveGitRoot(conv.touchedAbsFiles, '');
  const git =
    opts.gitSummary || (effectiveGitRoot ? inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true }) : null);
  let attr = null;
  if (git) {
    if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
    attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
  }
  applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr);
  pruneDirFiles(proposalsDir);
  return {
    ok: true,
    cid,
    clearedProposal: true,
    worktreeRoot: effectiveGitRoot || '',
  };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = String(argv[i] || '');
    if (!tok.startsWith('--') || tok === '--preflight' || tok === '--clear') continue;
    const eq = tok.indexOf('=');
    let key = '';
    let val = '';
    if (eq !== -1) {
      key = tok.slice(2, eq).trim();
      val = tok.slice(eq + 1);
    } else {
      key = tok.slice(2).trim();
      if (i + 1 < argv.length && !String(argv[i + 1] || '').startsWith('--')) {
        val = argv[++i];
      }
    }
    if (key) out[key] = val;
  }
  return out;
}

function isDirectCli() {
  if (!process.argv[1]) return false;
  const realpathNative = fs.realpathSync.native || fs.realpathSync;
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
}

if (isDirectCli()) {
  const isClear = process.argv.includes('--clear');
  const isPreflight = process.argv.includes('--preflight');
  let rawStdin = '';
  let result = {};
  try {
    if (isClear) {
      const args = parseCliArgs(process.argv.slice(2));
      result = clearGateState({ cid: args.cid, dir: args.dir });
    } else if (isPreflight) {
      const args = parseCliArgs(process.argv.slice(2));
      result = evaluatePreflight({
        kind: args.kind,
        reason: args.reason,
        cid: args.cid,
        files: args.files,
        model: args.model,
        cwd: args.cwd || process.cwd(),
      });
    } else {
      rawStdin = fs.readFileSync(0, 'utf8').trim();
      const payload = rawStdin ? JSON.parse(rawStdin) : {};
      result = evaluateHookEvent(payload);
    }
  } catch {
    result = isClear
      ? { ok: false, error: 'error' }
      : isPreflight
        ? { action: 'skip', reason: 'error' }
        : /PreToolUse/.test(rawStdin)
          ? { decision: 'allow' }
          : {};
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
