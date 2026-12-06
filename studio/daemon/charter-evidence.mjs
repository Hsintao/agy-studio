/**
 * Acyclic Leaf Helpers for Lineage Tip Resolution, Text Tokenization/Jaccard,
 * Stable Distilled ID Inheritance & Race-Free Charter Merging
 * (`studio/daemon/charter-evidence.mjs`).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  CHARTER_ID_PREFIXES,
  redactSensitiveText,
  sha1Short,
} from '../plugin/maga-anchors/hooks/anchor-guard.mjs';
import { resolveHandoffLineageForCid } from './handoff-lineage.mjs';

const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const MAX_FORWARD_HOPS = 16;

function getSafeCid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(s) ? path.basename(s) : '';
}

function readMtimeMs(filePath) {
  if (!filePath) return 0;
  try {
    const st = fs.statSync(filePath, { throwIfNoEntry: false });
    return st && st.isFile() ? Number(st.mtimeMs) || 0 : 0;
  } catch {
    return 0;
  }
}

function normalizeInline(raw, maxLen = 200) {
  return redactSensitiveText(String(raw || ''))
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function pickNewestForkedChild(children, visited, { brainDir = '', conversationsDir = '' } = {}) {
  const valid = [];
  for (const edge of Array.isArray(children) ? children : []) {
    const childCid = getSafeCid(edge?.toCid);
    if (!childCid || visited.has(childCid)) continue;
    valid.push({ ...edge, toCid: childCid });
  }
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];

  let best = null;
  let bestFileMtime = -1;
  let bestEdgeTs = -1;
  for (const edge of valid) {
    const fileMtime = Math.max(
      conversationsDir ? readMtimeMs(path.join(conversationsDir, `${edge.toCid}.db`)) : 0,
      conversationsDir ? readMtimeMs(path.join(conversationsDir, `${edge.toCid}.db-wal`)) : 0,
      brainDir ? readMtimeMs(path.join(brainDir, edge.toCid, '.system_generated', 'logs', 'transcript_full.jsonl')) : 0
    );
    const edgeTs = Number(edge.ts) > 0 ? Number(edge.ts) : 0;
    if (
      !best ||
      fileMtime > bestFileMtime ||
      (fileMtime === bestFileMtime && edgeTs >= bestEdgeTs)
    ) {
      best = edge;
      bestFileMtime = fileMtime;
      bestEdgeTs = edgeTs;
    }
  }
  return best;
}

/**
 * Walks backward & forward across `handoff-lineage.json` from `cid` to resolve the
 * full `rootCid -> ... -> tipCid` lineage chain, selecting the most recently active
 * branch on forks via `.db`/`.db-wal`/`transcript_full.jsonl` mtime with `edge.ts` fallback.
 */
export function resolveLineageChainTip(
  rawCid,
  lineage,
  { brainDir = '', conversationsDir = '', currentTitle = '', opts = {} } = {}
) {
  const cid = getSafeCid(rawCid);
  const cleanCurrentTitle = typeof currentTitle === 'string' ? currentTitle.trim() : '';
  if (!cid) {
    return {
      rootCid: '',
      tipCid: '',
      isAncestorView: false,
      tipHopChainCids: [],
      tipHopNodes: [],
      lineage: null,
    };
  }

  const effOpts = opts && typeof opts === 'object' ? opts : {};
  const effBrainDir = brainDir || effOpts.brainDir || '';
  const effConversationsDir = conversationsDir || effOpts.conversationsDir || '';
  const effLineage = lineage === undefined ? resolveHandoffLineageForCid(cid, effOpts) : lineage;

  if (!effLineage || typeof effLineage !== 'object') {
    return {
      rootCid: cid,
      tipCid: cid,
      isAncestorView: false,
      tipHopChainCids: [cid],
      tipHopNodes: [
        {
          hopIndex: 0,
          cid,
          title: cleanCurrentTitle || cid.slice(0, 8),
          isCurrent: true,
        },
      ],
      lineage: null,
    };
  }

  const nodes = [];
  const visited = new Set();

  for (const anc of Array.isArray(effLineage.ancestors) ? effLineage.ancestors : []) {
    const aCid = getSafeCid(anc?.cid);
    if (!aCid || visited.has(aCid)) continue;
    visited.add(aCid);
    const title = typeof anc?.title === 'string' && anc.title.trim() ? anc.title.trim() : aCid.slice(0, 8);
    nodes.push({ hopIndex: nodes.length, cid: aCid, title, isCurrent: false });
  }

  if (!visited.has(cid)) {
    let selfTitle = cleanCurrentTitle;
    if (!selfTitle && effLineage.handedOffFrom?.fromCid) {
      const parentLin = resolveHandoffLineageForCid(effLineage.handedOffFrom.fromCid, effOpts);
      const parentEdge = parentLin?.directChildren?.find?.((e) => e?.toCid === cid);
      if (parentEdge?.title) selfTitle = String(parentEdge.title).trim();
    }
    visited.add(cid);
    nodes.push({
      hopIndex: nodes.length,
      cid,
      title: selfTitle || cid.slice(0, 8),
      isCurrent: false,
    });
  }

  const syntheticChain = Array.isArray(effLineage.chain) ? effLineage.chain : [];
  let cursor = cid;
  for (let hop = 0; hop < MAX_FORWARD_HOPS; hop += 1) {
    let children =
      cursor === cid && Array.isArray(effLineage.directChildren)
        ? effLineage.directChildren
        : resolveHandoffLineageForCid(cursor, effOpts)?.directChildren;

    if ((!Array.isArray(children) || children.length === 0) && syntheticChain.length > 0) {
      const seq = [cid, ...syntheticChain.map((c) => getSafeCid(c?.cid)).filter(Boolean)];
      const curIdx = seq.indexOf(cursor);
      if (curIdx >= 0 && curIdx + 1 < seq.length) {
        const nextSynthetic = syntheticChain[curIdx];
        if (nextSynthetic?.cid) {
          children = [{ toCid: nextSynthetic.cid, title: nextSynthetic.title || '', ts: nextSynthetic.ts || 0 }];
        }
      }
    }

    const winner = pickNewestForkedChild(children, visited, {
      brainDir: effBrainDir,
      conversationsDir: effConversationsDir,
    });
    if (!winner) break;
    visited.add(winner.toCid);
    const title = typeof winner.title === 'string' && winner.title.trim() ? winner.title.trim() : winner.toCid.slice(0, 8);
    nodes.push({ hopIndex: nodes.length, cid: winner.toCid, title, isCurrent: false });
    cursor = winner.toCid;
  }

  if (nodes.length === 0) {
    nodes.push({ hopIndex: 0, cid, title: cleanCurrentTitle || cid.slice(0, 8), isCurrent: true });
  } else {
    nodes[nodes.length - 1].isCurrent = true;
  }

  const rootCid = nodes[0].cid;
  const tipCid = nodes[nodes.length - 1].cid;
  return {
    rootCid,
    tipCid,
    isAncestorView: cid !== tipCid,
    tipHopChainCids: nodes.map((n) => n.cid),
    tipHopNodes: nodes,
    lineage: effLineage,
  };
}

/**
 * Extracts normalized ASCII word tokens (`>=2` chars) and CJK 2-grams (or 1-char for
 * single-char CJK runs) after lowercasing and stripping punctuation & UUID placeholders.
 */
export function computeTextTokenSet(rawText) {
  const tokens = new Set();
  const s = String(rawText || '')
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/\[chat\]/gi, ' ');
  if (!s.trim()) return tokens;

  const asciiMatches = s.match(/[a-z0-9]{2,}/g);
  if (asciiMatches) {
    for (const tok of asciiMatches) tokens.add(tok);
  }

  const cjkRuns = s.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.add(run);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) {
          tokens.add(run.slice(i, i + 2));
        }
      }
    }
  }
  return tokens;
}

export function textJaccard(a, b) {
  if (a === b) return String(a || '').trim() ? 1 : 0;
  const setA = a instanceof Set ? a : computeTextTokenSet(a);
  const setB = b instanceof Set ? b : computeTextTokenSet(b);
  if (setA.size === 0 || setB.size === 0) {
    const na = String(a || '').toLowerCase().trim();
    const nb = String(b || '').toLowerCase().trim();
    return na && na === nb ? 1 : 0;
  }
  let intersection = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const tok of smaller) {
    if (larger.has(tok)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function buildPriorMilestoneCandidates(prevDoc) {
  const byId = new Map();
  const add = (m) => {
    if (!m || typeof m !== 'object' || !m.id || !m.text) return;
    const prev = byId.get(m.id);
    if (!prev) {
      byId.set(m.id, { ...m });
    } else {
      byId.set(m.id, {
        ...prev,
        ...m,
        updatedAtMs: Math.max(Number(prev.updatedAtMs) || 0, Number(m.updatedAtMs) || 0),
      });
    }
  };
  for (const m of Array.isArray(prevDoc?.derivedSummary?.sealedMilestones) ? prevDoc.derivedSummary.sealedMilestones : []) {
    add(m);
  }
  for (const m of Array.isArray(prevDoc?.derivedSummary?.milestones) ? prevDoc.derivedSummary.milestones : []) {
    add(m);
  }
  for (const m of Array.isArray(prevDoc?.milestones) ? prevDoc.milestones : []) {
    add(m);
  }
  return Array.from(byId.values());
}

/**
 * Matches newly distilled milestones, guardrails, and tombstones against prior `prevDoc`
 * items + `dismissedTexts` via token Jaccard similarity (`>= jaccardThreshold`), preserving
 * stable IDs (`dms:` / `dgrd:` / `dtomb:`) and preventing dismissed items from resurrecting.
 */
export function inheritStableDistilledIds(nextDistilled, prevDoc, { jaccardThreshold = 0.6 } = {}) {
  if (!nextDistilled || typeof nextDistilled !== 'object') return nextDistilled;

  const prev = prevDoc && typeof prevDoc === 'object' ? prevDoc : {};
  const dismissedIds = new Set(Array.isArray(prev.dismissedIds) ? prev.dismissedIds : []);
  const dismissedEntries = (Array.isArray(prev.dismissedTexts) ? prev.dismissedTexts : [])
    .map((entry) => {
      if (typeof entry === 'string') {
        const text = normalizeInline(entry, 200);
        return text ? { id: '', text, tokens: computeTextTokenSet(text) } : null;
      }
      if (entry && typeof entry === 'object') {
        const text = normalizeInline(entry.text || entry.rule || '', 200);
        if (!text) return null;
        return {
          id: typeof entry.id === 'string' ? entry.id.trim() : '',
          text,
          tokens: computeTextTokenSet(text),
        };
      }
      return null;
    })
    .filter(Boolean);

  const matchesDismissedText = (text) => {
    if (dismissedEntries.length === 0) return null;
    const tokSet = computeTextTokenSet(text);
    let best = null;
    let bestScore = -1;
    for (const entry of dismissedEntries) {
      const score = textJaccard(tokSet, entry.tokens);
      if (score >= jaccardThreshold && score > bestScore) {
        best = entry;
        bestScore = score;
      }
    }
    return best;
  };

  // 1. Milestones (inheriting across `derivedSummary.milestones`, `sealedMilestones`, and `prevDoc.milestones`)
  const priorMs = buildPriorMilestoneCandidates(prev);
  const priorMsTokens = priorMs.map((c) => ({ cand: c, tokens: computeTextTokenSet(c.text) }));
  const priorMsById = new Map(priorMs.map((c) => [c.id, c]));
  const usedMsIds = new Set();

  const resolveMilestone = (m) => {
    if (!m || typeof m !== 'object' || !m.text) return null;
    if (matchesDismissedText(m.text)) return null;

    const exactCand = m.id ? priorMsById.get(m.id) : null;
    if (exactCand && !usedMsIds.has(exactCand.id)) {
      usedMsIds.add(exactCand.id);
      if (dismissedIds.has(exactCand.id)) return null;
      return {
        ...m,
        id: exactCand.id,
        updatedAtMs: Math.max(Number(exactCand.updatedAtMs) || 0, Number(m.updatedAtMs) || 0),
      };
    }

    const mTokens = computeTextTokenSet(m.text);
    let bestCand = null;
    let bestRank = -1;
    for (const { cand, tokens } of priorMsTokens) {
      if (usedMsIds.has(cand.id)) continue;
      const score = textJaccard(mTokens, tokens);
      if (score < jaccardThreshold) continue;
      const sameScope =
        (cand.stage && m.stage && cand.stage === m.stage) ||
        (Number.isFinite(Number(cand.hopIndex)) && Number(cand.hopIndex) === Number(m.hopIndex));
      const rank = (sameScope ? 10 : 0) + score;
      if (rank > bestRank) {
        bestRank = rank;
        bestCand = cand;
      }
    }

    if (bestCand) {
      usedMsIds.add(bestCand.id);
      if (dismissedIds.has(bestCand.id)) return null;
      return {
        ...m,
        id: bestCand.id,
        updatedAtMs: Math.max(Number(bestCand.updatedAtMs) || 0, Number(m.updatedAtMs) || 0),
      };
    }

    if (m.id && dismissedIds.has(m.id)) return null;
    if (m.id) usedMsIds.add(m.id);
    return {
      ...m,
      updatedAtMs: Number(m.updatedAtMs) || 0,
    };
  };

  const sealedInput = Array.isArray(nextDistilled.sealedMilestones) ? nextDistilled.sealedMilestones : null;
  const sealedResolvedByKey = new Map();
  let nextSealedMilestones;
  if (sealedInput) {
    nextSealedMilestones = [];
    for (const sm of sealedInput) {
      const resolved = resolveMilestone(sm);
      const key = `${sm?.stage || ''}|${sm?.hopIndex ?? ''}|${sm?.text || ''}`;
      sealedResolvedByKey.set(key, resolved);
      if (resolved) nextSealedMilestones.push(resolved);
    }
  }

  const nextMilestones = [];
  for (const m of Array.isArray(nextDistilled.milestones) ? nextDistilled.milestones : []) {
    const key = `${m?.stage || ''}|${m?.hopIndex ?? ''}|${m?.text || ''}`;
    if (sealedResolvedByKey.has(key)) {
      const cached = sealedResolvedByKey.get(key);
      if (cached) nextMilestones.push({ ...cached });
      continue;
    }
    const resolved = resolveMilestone(m);
    if (resolved) nextMilestones.push(resolved);
  }

  // 2. Guardrails & Tombstones stable `dgrd:` / `dtomb:` ID inheritance + anti-resurrection
  const resolveStringListWithIds = (items, prevItems, prevIdMap, nextIdMap, prefix, legacyPrefix = '') => {
    const prevPool = [];
    const seenPrev = new Set();
    for (const raw of Array.isArray(prevItems) ? prevItems : []) {
      const clean = normalizeInline(raw, 160);
      if (!clean || seenPrev.has(clean.toLowerCase())) continue;
      seenPrev.add(clean.toLowerCase());
      const storedId =
        prevIdMap?.[clean] ||
        prevIdMap?.[raw] ||
        `${prefix}${sha1Short(clean)}`;
      prevPool.push({
        raw,
        clean,
        id: storedId,
        legacyId: legacyPrefix ? `${legacyPrefix}${sha1Short(raw)}` : '',
        tokens: computeTextTokenSet(clean),
      });
    }

    const usedIds = new Set();
    const outItems = [];
    const outIds = {};
    for (const rawItem of Array.isArray(items) ? items : []) {
      const clean = normalizeInline(rawItem, 160);
      if (!clean) continue;
      if (matchesDismissedText(clean)) continue;

      const curTokens = computeTextTokenSet(clean);
      let matchedPrev = null;
      let bestScore = -1;
      for (const p of prevPool) {
        if (usedIds.has(p.id)) continue;
        if (p.clean === clean) {
          matchedPrev = p;
          bestScore = 2;
          break;
        }
        const score = textJaccard(curTokens, p.tokens);
        if (score >= jaccardThreshold && score > bestScore) {
          matchedPrev = p;
          bestScore = score;
        }
      }

      const candidateId = matchedPrev
        ? matchedPrev.id
        : nextIdMap?.[clean] || nextIdMap?.[rawItem] || `${prefix}${sha1Short(clean)}`;
      const candidateLegacy = matchedPrev?.legacyId || (legacyPrefix ? `${legacyPrefix}${sha1Short(rawItem)}` : '');
      if (dismissedIds.has(candidateId) || (candidateLegacy && dismissedIds.has(candidateLegacy))) {
        usedIds.add(candidateId);
        continue;
      }

      usedIds.add(candidateId);
      outItems.push(clean);
      outIds[clean] = candidateId;
    }
    return { items: outItems, ids: outIds };
  };

  const prevGuards = [
    ...(Array.isArray(prev.derivedSummary?.guardrails) ? prev.derivedSummary.guardrails : []),
    ...(Array.isArray(prev.derivedSummary?.activeInvariants) ? prev.derivedSummary.activeInvariants : []),
  ];
  const grdRes = resolveStringListWithIds(
    nextDistilled.guardrails,
    prevGuards,
    prev.derivedSummary?.guardrailIds,
    nextDistilled.guardrailIds,
    CHARTER_ID_PREFIXES.distilledGuardrail,
    CHARTER_ID_PREFIXES.legacyInvariant
  );

  const tombRes = resolveStringListWithIds(
    nextDistilled.tombstones,
    prev.derivedSummary?.tombstones,
    prev.derivedSummary?.tombstoneIds,
    nextDistilled.tombstoneIds,
    CHARTER_ID_PREFIXES.distilledTombstone
  );

  return {
    ...nextDistilled,
    ...(nextSealedMilestones !== undefined ? { sealedMilestones: nextSealedMilestones } : {}),
    milestones: nextMilestones,
    guardrails: grdRes.items,
    guardrailIds: grdRes.ids,
    tombstones: tombRes.items,
    tombstoneIds: tombRes.ids,
    activeInvariants: grdRes.items.slice(0, 5),
  };
}

/**
 * Race-free disk merge helper: inherits stable IDs against `latestDoc`, writes ONLY
 * `derivedSummary`, fills `rootUserGoal` only when empty, updates `updatedAtMs`, and
 * never overwrites watermarks, caches, user edits, or dismissals.
 */
export function mergeDistilledSummaryIntoDoc(
  latestDoc,
  { distilled, rootUserGoal = '', now = Date.now() } = {}
) {
  const base = latestDoc && typeof latestDoc === 'object' ? { ...latestDoc } : {};
  const inheritedDistilled = distilled ? inheritStableDistilledIds(distilled, base) : base.derivedSummary;
  if (!base.rootUserGoal && rootUserGoal) {
    base.rootUserGoal = rootUserGoal;
  }
  base.derivedSummary = inheritedDistilled || null;
  base.updatedAtMs = Number(now) > 0 ? Math.floor(Number(now)) : Date.now();
  return base;
}
