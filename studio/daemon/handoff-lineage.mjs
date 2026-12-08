/**
 * Milestone Handoff Lineage Store & Async AI Title Service (`studio/daemon/handoff-lineage.mjs`).
 *
 * - Persists verified `fromCid -> toCid` continuation lineage atomically in `handoff-lineage.json`.
 * - Enforces one-time nonce issuance (`registerPendingHandoffNonce` -> `recordHandoffLineage`) with
 *   idempotent retries and cycle-safe `A -> B -> C` chain resolution.
 * - Provides deterministic chain-incrementing fallback titles (`Foo` -> `Foo · 续` -> `Foo · 续2`)
 *   and non-blocking Gemini Flash async title refinement (strictly zero CoT, bounded 5s timeout).
 */
import { redactSensitiveText } from '../../core/shared/redact.mjs';
import path from 'node:path';
import { readJsonOrFallback, writeAtomicUtf8 } from '../../core/daemon/env.mjs';
import { resolveAnchorPaths } from '../../core/shared/anchor-paths.mjs';
import { extractLosslessHandoffTranscript } from './handoff-transcript.mjs';
import {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_SUGGESTIONS_MODEL,
  buildThinkingConfig,
  loadProjectSuggestionsConfig,
} from './project-suggestions.mjs';

const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const NONCE_RE = /^[0-9a-f]{8}$/i;
const PENDING_NONCE_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_NONCES = 64;
const MAX_LINEAGE_FROM_ENTRIES = 200;
const MAX_CHILDREN_PER_FROM = 20;
const MAX_CHAIN_HOPS = 16;
const DEFAULT_TITLE_TIMEOUT_MS = 5000;

const pendingNonces = new Map();

function getSafeCid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(s) ? path.basename(s) : '';
}

function sanitizeTitleText(raw, maxLen = 64) {
  return redactSensitiveText(String(raw || ''))
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function getLineageFilePath(opts = {}) {
  if (opts.lineageFile) return opts.lineageFile;
  const paths = resolveAnchorPaths(opts);
  return path.join(paths.stateDir, 'handoff-lineage.json');
}

function readLineageStore(opts = {}) {
  const filePath = getLineageFilePath(opts);
  const raw = readJsonOrFallback(filePath, null);
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const byFrom = {};
  if (src.byFrom && typeof src.byFrom === 'object' && !Array.isArray(src.byFrom)) {
    for (const [k, list] of Object.entries(src.byFrom)) {
      const fromCid = getSafeCid(k);
      if (!fromCid || !Array.isArray(list)) continue;
      const cleanList = list
        .filter((e) => e && typeof e === 'object' && getSafeCid(e.toCid) && getSafeCid(e.toCid) !== fromCid)
        .map((e) => ({
          toCid: getSafeCid(e.toCid),
          title: sanitizeTitleText(e.title || '', 120),
          ts: Number(e.ts) > 0 ? Math.floor(Number(e.ts)) : 0,
          nonce: typeof e.nonce === 'string' ? e.nonce.trim().toLowerCase() : '',
          compactionCount: Math.max(0, Number(e.compactionCount) || 0),
        }));
      if (cleanList.length > 0) byFrom[fromCid] = cleanList;
    }
  }
  const byTo = {};
  if (src.byTo && typeof src.byTo === 'object' && !Array.isArray(src.byTo)) {
    for (const [k, rec] of Object.entries(src.byTo)) {
      const toCid = getSafeCid(k);
      const fromCid = getSafeCid(rec?.fromCid);
      if (!toCid || !fromCid || toCid === fromCid) continue;
      byTo[toCid] = {
        fromCid,
        fromTitle: sanitizeTitleText(rec?.fromTitle || '', 120),
        ts: Number(rec?.ts) > 0 ? Math.floor(Number(rec.ts)) : 0,
        nonce: typeof rec?.nonce === 'string' ? rec.nonce.trim().toLowerCase() : '',
      };
    }
  }
  return { filePath, doc: { schema: 1, byFrom, byTo } };
}

function pruneLineageDoc(doc) {
  for (const [fromKey, list] of Object.entries(doc.byFrom)) {
    if (!Array.isArray(list) || list.length <= MAX_CHILDREN_PER_FROM) continue;
    const splitAt = list.length - MAX_CHILDREN_PER_FROM;
    const dropped = list.slice(0, splitAt);
    const kept = list.slice(splitAt);
    const keptToCids = new Set(kept.map((e) => e.toCid));
    for (const ent of dropped) {
      if (!keptToCids.has(ent.toCid) && doc.byTo[ent.toCid]?.fromCid === fromKey) {
        delete doc.byTo[ent.toCid];
      }
    }
    doc.byFrom[fromKey] = kept;
  }

  const keys = Object.keys(doc.byFrom);
  if (keys.length <= MAX_LINEAGE_FROM_ENTRIES) return doc;
  const scored = keys.map((k) => {
    const list = doc.byFrom[k] || [];
    const maxTs = list.reduce((m, e) => Math.max(m, Number(e?.ts || 0)), 0);
    return { k, maxTs };
  });
  scored.sort((a, b) => a.maxTs - b.maxTs);
  const dropCount = keys.length - MAX_LINEAGE_FROM_ENTRIES;
  for (let i = 0; i < dropCount; i += 1) {
    const victimFrom = scored[i].k;
    const entries = doc.byFrom[victimFrom] || [];
    for (const ent of entries) {
      if (doc.byTo[ent.toCid]?.fromCid === victimFrom) {
        delete doc.byTo[ent.toCid];
      }
    }
    delete doc.byFrom[victimFrom];
  }
  return doc;
}

function writeLineageStore(filePath, doc) {
  pruneLineageDoc(doc);
  writeAtomicUtf8(filePath, `${JSON.stringify(doc, null, 2)}\n`);
}

function prunePendingNonces(now = Date.now()) {
  for (const [k, rec] of pendingNonces.entries()) {
    if (!rec || now - rec.ts > PENDING_NONCE_TTL_MS) {
      pendingNonces.delete(k);
    }
  }
  while (pendingNonces.size > MAX_PENDING_NONCES) {
    const first = pendingNonces.keys().next().value;
    if (first === undefined) break;
    pendingNonces.delete(first);
  }
}

export function registerPendingHandoffNonce({
  nonce,
  fromCid,
  fromTitle = '',
  nextStep = '',
  compactionCount = 0,
  phase = 'EXECUTING',
  retireParentSchedules = false,
  archiveParent = false,
  activeWorktreeRoot = '',
  mainRepoRoot = '',
  now = Date.now(),
} = {}) {
  const cleanCid = getSafeCid(fromCid);
  const cleanNonce = typeof nonce === 'string' ? nonce.trim().toLowerCase() : '';
  if (!cleanCid || !NONCE_RE.test(cleanNonce)) return false;
  prunePendingNonces(now);
  pendingNonces.set(`${cleanCid}:${cleanNonce}`, {
    nonce: cleanNonce,
    fromCid: cleanCid,
    fromTitle: sanitizeTitleText(fromTitle, 120),
    nextStep: sanitizeTitleText(nextStep, 200),
    compactionCount: Math.max(0, Number(compactionCount) || 0),
    phase: phase === 'DISCUSS_PENDING' ? 'DISCUSS_PENDING' : 'EXECUTING',
    retireParentSchedules: Boolean(retireParentSchedules),
    archiveParent: Boolean(archiveParent),
    activeWorktreeRoot: typeof activeWorktreeRoot === 'string' ? activeWorktreeRoot.trim() : '',
    mainRepoRoot: typeof mainRepoRoot === 'string' ? mainRepoRoot.trim() : '',
    ts: now,
  });
  return true;
}

export function clearPendingHandoffNonces() {
  pendingNonces.clear();
}

export function resolveHandoffLineageForCid(rawCid, opts = {}) {
  const cid = getSafeCid(rawCid);
  if (!cid) return null;
  const { doc } = readLineageStore(opts);
  const direct = Array.isArray(doc.byFrom[cid]) ? doc.byFrom[cid].map((e) => ({ ...e })) : [];
  const handedOffFrom = doc.byTo[cid] ? { ...doc.byTo[cid] } : null;
  if (direct.length === 0 && !handedOffFrom) return null;

  // Backward ancestor walk (`Hop 0 -> ... -> Parent`) for multi-hop Charter & Topbar jump-back
  const ancestorsRev = [];
  const backVisited = new Set([cid]);
  let backCursor = cid;
  for (let depth = 1; depth <= MAX_CHAIN_HOPS; depth += 1) {
    const parentEdge = doc.byTo[backCursor];
    if (!parentEdge?.fromCid || backVisited.has(parentEdge.fromCid)) break;
    backVisited.add(parentEdge.fromCid);
    ancestorsRev.push({
      cid: parentEdge.fromCid,
      title: parentEdge.fromTitle || '',
      ts: Number(parentEdge.ts || 0),
      nonce: parentEdge.nonce || '',
    });
    backCursor = parentEdge.fromCid;
  }
  const ancestors = ancestorsRev.reverse().map((node, idx) => ({
    ...node,
    hopIndex: idx,
  }));
  const rootCid = ancestors.length > 0 ? ancestors[0].cid : cid;
  const hopIndex = ancestors.length;

  const chain = [];
  const visited = new Set([cid]);
  let cursor = cid;
  for (let hop = 1; hop <= MAX_CHAIN_HOPS; hop += 1) {
    const children = doc.byFrom[cursor];
    if (!Array.isArray(children) || children.length === 0) break;
    const latest = children[children.length - 1];
    if (!latest?.toCid || visited.has(latest.toCid)) break;
    visited.add(latest.toCid);
    chain.push({
      cid: latest.toCid,
      title: latest.title || '',
      ts: Number(latest.ts || 0),
      nonce: latest.nonce || '',
      compactionCount: Math.max(0, Number(latest.compactionCount) || 0),
      hops: hop,
    });
    cursor = latest.toCid;
  }

  const latestCompactionCountAtHandoff = direct.reduce(
    (max, e) => Math.max(max, Number(e?.compactionCount || 0)),
    0
  );
  const tipNode = chain.length > 0 ? chain[chain.length - 1] : null;
  return {
    directChildren: direct,
    chain,
    chainTip: tipNode ? { ...tipNode } : null,
    latestCompactionCountAtHandoff,
    handedOffFrom,
    ancestors,
    rootCid,
    hopIndex,
  };
}

export function recordHandoffLineage(payload = {}, opts = {}) {
  const fromCid = getSafeCid(payload.fromCid || payload.cascadeId || payload.cid);
  const toCid = getSafeCid(payload.toCid || payload.newConversationId);
  const nonce = typeof payload.nonce === 'string' ? payload.nonce.trim().toLowerCase() : '';
  if (!fromCid || !toCid || fromCid === toCid) {
    return { ok: false, error: 'invalid_handoff_cids' };
  }
  if (!NONCE_RE.test(nonce)) {
    return { ok: false, error: 'invalid_handoff_nonce' };
  }

  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  prunePendingNonces(now);

  const { filePath, doc } = readLineageStore(opts);
  const existingList = Array.isArray(doc.byFrom[fromCid]) ? doc.byFrom[fromCid] : [];
  const existingIdx = existingList.findIndex((e) => e.toCid === toCid || (e.nonce && e.nonce === nonce));
  const alreadyRecordedSame =
    existingIdx >= 0 && existingList[existingIdx].toCid === toCid && existingList[existingIdx].nonce === nonce;

  const pendingKey = `${fromCid}:${nonce}`;
  const pendingRec = pendingNonces.get(pendingKey) || null;
  if (!opts.skipNonceCheck && !pendingRec && !alreadyRecordedSame) {
    return { ok: false, error: 'invalid_handoff_nonce' };
  }

  const cleanTitle = sanitizeTitleText(payload.title || '', 120);
  const cleanFromTitle = sanitizeTitleText(payload.fromTitle || pendingRec?.fromTitle || '', 120);
  const existingComp = existingIdx >= 0 ? Math.max(0, Number(existingList[existingIdx].compactionCount) || 0) : 0;
  const rawComp =
    payload.compactionCountAtHandoff ?? payload.compactionCount ?? pendingRec?.compactionCount ?? 0;
  const compactionCount = Math.max(existingComp, Math.max(0, Number(rawComp) || 0));

  const nextEntry = {
    toCid,
    title: cleanTitle || (existingIdx >= 0 ? existingList[existingIdx].title || '' : ''),
    ts: Number(payload.ts) > 0 ? Math.floor(Number(payload.ts)) : now,
    nonce,
    compactionCount,
  };

  if (existingIdx >= 0) {
    const copy = existingList.slice();
    copy.splice(existingIdx, 1);
    copy.push(nextEntry);
    doc.byFrom[fromCid] = copy;
  } else {
    doc.byFrom[fromCid] = [...existingList, nextEntry];
  }

  doc.byTo[toCid] = {
    fromCid,
    fromTitle: cleanFromTitle || doc.byTo[toCid]?.fromTitle || '',
    ts: nextEntry.ts,
    nonce,
  };

  writeLineageStore(filePath, doc);
  const recordedMeta = pendingRec
    ? {
        phase: pendingRec.phase || 'EXECUTING',
        retireParentSchedules: Boolean(pendingRec.retireParentSchedules),
        archiveParent: Boolean(pendingRec.archiveParent),
        activeWorktreeRoot: pendingRec.activeWorktreeRoot || '',
        mainRepoRoot: pendingRec.mainRepoRoot || '',
      }
    : null;
  if (pendingRec) pendingNonces.delete(pendingKey);
  return {
    ok: true,
    lineage: resolveHandoffLineageForCid(fromCid, opts),
    ...(recordedMeta ? { recordedMeta } : {}),
  };
}

export function updateHandoffLineageTitle({ toCid: rawToCid, title: rawTitle } = {}, opts = {}) {
  const toCid = getSafeCid(rawToCid);
  const cleanTitle = sanitizeTitleText(rawTitle, 120);
  if (!toCid || !cleanTitle) return { ok: false, updated: false };

  const { filePath, doc } = readLineageStore(opts);
  let targetFromCid = doc.byTo[toCid]?.fromCid || '';
  if (!targetFromCid) {
    for (const [fCid, list] of Object.entries(doc.byFrom)) {
      if (Array.isArray(list) && list.some((e) => e.toCid === toCid)) {
        targetFromCid = fCid;
        break;
      }
    }
  }
  if (!targetFromCid || !Array.isArray(doc.byFrom[targetFromCid])) {
    return { ok: false, updated: false };
  }

  let updated = false;
  doc.byFrom[targetFromCid] = doc.byFrom[targetFromCid].map((entry) => {
    if (entry.toCid !== toCid) return entry;
    updated = true;
    return { ...entry, title: cleanTitle };
  });
  if (!updated) return { ok: false, updated: false };

  writeLineageStore(filePath, doc);
  return { ok: true, updated: true, title: cleanTitle };
}

export function buildFallbackHandoffTitle({ oldTitle = '', nextStep = '', lang = 'zh' } = {}) {
  const isZh = String(lang || 'zh').toLowerCase().startsWith('zh');
  const cleanOld = sanitizeTitleText(oldTitle, 120);
  if (cleanOld) {
    const suffixRe = /\s*(?:·\s*续\s*(\d*)|[（(]续\s*(\d*)[）)]|·\s*Cont\.?\s*(\d*))\s*$/i;
    const match = cleanOld.match(suffixRe);
    if (match) {
      const numRaw = match[1] || match[2] || match[3] || '';
      const nextNum = numRaw ? Math.max(2, Number.parseInt(numRaw, 10) + 1) : 2;
      const base = cleanOld.slice(0, match.index).trim();
      const suffix = isZh ? `· 续${nextNum}` : `· Cont. ${nextNum}`;
      const maxBase = Math.max(8, 64 - suffix.length - 1);
      const trimmedBase = base.length > maxBase ? `${base.slice(0, maxBase - 1).trimEnd()}…` : base;
      return trimmedBase ? `${trimmedBase} ${suffix}` : suffix.replace(/^·\s*/, '');
    }
    const suffix = isZh ? '· 续' : '· Cont.';
    const maxBase = Math.max(8, 64 - suffix.length - 1);
    const trimmedBase = cleanOld.length > maxBase ? `${cleanOld.slice(0, maxBase - 1).trimEnd()}…` : cleanOld;
    return `${trimmedBase} ${suffix}`;
  }

  const cleanStep = sanitizeTitleText(nextStep, 80)
    .replace(/^[`"'#*>\-\s]+/, '')
    .replace(/[`"']+$/g, '')
    .trim();
  if (cleanStep) {
    return cleanStep.length > 28 ? `${cleanStep.slice(0, 27).trimEnd()}…` : cleanStep;
  }
  return isZh ? '里程碑交接' : 'Milestone Continuation';
}

function cleanAiGeneratedTitle(rawTitle) {
  let s = sanitizeTitleText(rawTitle, 80);
  s = s
    .replace(/^[`"'「『【\[#*>\-\s]+/, '')
    .replace(/[`"'」』】\]#*.\s]+$/, '')
    .replace(/^(?:title|标题|新标题|续)[:：]\s*/i, '')
    .trim();
  if (!s) return '';
  return s.length > 36 ? s.slice(0, 36).trim() : s;
}

const TITLE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['title'],
  properties: {
    title: { type: 'STRING' },
  },
};

export async function generateHandoffTitle(payload = {}, opts = {}) {
  const fromCid = getSafeCid(payload.fromCid || payload.cascadeId || payload.cid);
  const toCid = getSafeCid(payload.toCid || payload.newConversationId);
  const oldTitle = sanitizeTitleText(payload.oldTitle || payload.fromTitle || '', 120);
  const nextStep = sanitizeTitleText(payload.nextStep || '', 400);
  const lang = String(payload.lang || 'zh');
  const isZh = lang.toLowerCase().startsWith('zh');

  const fallbackTitle = buildFallbackHandoffTitle({ oldTitle, nextStep, lang });
  const cfg = loadProjectSuggestionsConfig(opts);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  if (!cfg.apiKey || typeof fetchImpl !== 'function') {
    return { ok: true, source: 'fallback', title: fallbackTitle, fallbackTitle };
  }

  let contextSnippet = sanitizeTitleText(payload.contextSnippet || '', 3200);
  if (!contextSnippet && fromCid) {
    try {
      const paths = resolveAnchorPaths(opts);
      const tx = extractLosslessHandoffTranscript(fromCid, paths, { maxTotalChars: 4000 });
      const parts = [];
      if (tx.firstUserGoal) parts.push(`Goal: ${tx.firstUserGoal.slice(0, 400)}`);
      if (tx.checkpointText) parts.push(`Checkpoint Tail: ${tx.checkpointText.slice(-1400)}`);
      if (tx.postDialogueText) parts.push(`Recent Dialogue: ${tx.postDialogueText.slice(-1400)}`);
      contextSnippet = redactSensitiveText(parts.join('\n\n')).slice(0, 3400);
    } catch {}
  }

  const cleanModel = cfg.model || DEFAULT_SUGGESTIONS_MODEL;
  const cleanBase = cfg.baseUrl || DEFAULT_GEMINI_BASE_URL;
  const url = `${cleanBase}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

  const systemText = [
    'Generate one ultra-concise, informative conversation sidebar title for a continuation session.',
    `Language: ${isZh ? 'Simplified Chinese (简体中文)' : 'English'}.`,
    `Length constraint: ${isZh ? '6-18 Chinese chars (or short mixed technical tokens), max 30 chars total' : '3-6 words, max 36 chars total'}.`,
    'Prioritize the user next-step focus if given; otherwise summarize the main unfinished task.',
    'Output plain title text only without quotes, brackets, numbering, or prefixes like "续:" or "Title:".',
  ].join('\n');

  const userPayload = {
    previousTitle: oldTitle,
    nextStepFocus: nextStep,
    contextExcerpt: contextSnippet,
  };

  const timeoutMs = Math.max(10, Number(opts.timeoutMs) || DEFAULT_TITLE_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const generationConfig = {
    temperature: 0.2,
    maxOutputTokens: 128,
    responseMimeType: 'application/json',
    responseSchema: TITLE_RESPONSE_SCHEMA,
  };
  const thinkingConfig = buildThinkingConfig(cleanModel);
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

  try {
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { ok: true, source: 'fallback', title: fallbackTitle, fallbackTitle, reason: `http_${resp.status}` };
    }
    const rawBody = await resp.text().catch(() => '');
    const parsedResp = JSON.parse(rawBody);
    const candidateText =
      parsedResp?.candidates?.[0]?.content?.parts
        ?.filter((p) => p && p.thought !== true && typeof p.text === 'string')
        .map((p) => p.text)
        .join('') || '';
    const parsedJson = JSON.parse(candidateText);
    const aiTitle = cleanAiGeneratedTitle(parsedJson?.title);
    if (!aiTitle) {
      return { ok: true, source: 'fallback', title: fallbackTitle, fallbackTitle, reason: 'empty_ai_title' };
    }
    if (toCid) {
      try {
        updateHandoffLineageTitle({ toCid, title: aiTitle }, opts);
      } catch {}
    }
    return { ok: true, source: 'ai', title: aiTitle, fallbackTitle };
  } catch (err) {
    const reason = err?.name === 'AbortError' ? 'timeout' : 'ai_error';
    return { ok: true, source: 'fallback', title: fallbackTitle, fallbackTitle, reason };
  } finally {
    clearTimeout(timer);
  }
}
