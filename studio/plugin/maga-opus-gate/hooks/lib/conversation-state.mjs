import fs from 'node:fs';
import path from 'node:path';
import { ensureEscalationState, recordFileEditForEscalation } from './escalation.mjs';
import { ensureFleetNudgeState } from './fleet-nudges.mjs';
import { readJsonSafe, sha1Short } from './git-landing.mjs';

const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;

export function getSafeCid(raw) {
  const cid = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(cid) ? path.basename(cid) : '';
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

export function loadConvState(pluginDataDir, cid) {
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

export function detectDiscussPendingMarker(stateDir, cid, conv) {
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
