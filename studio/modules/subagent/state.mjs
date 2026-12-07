/**
 * Pure Subagent Collection, Metadata Enrichment & Smart Retirement Lifecycle Store.
 */
const SEEN_KEY = 'agy_studio_subagent_seen_v2';
let cachedStore = null;
let lastScanTs = 0;
const trim = (v) => String(v || '').trim();

function tsToMs(ts) {
  if (!ts) return 0;
  const n = typeof ts === 'number' ? ts : typeof ts === 'string' ? Number(ts.trim()) : Number(ts?.seconds);
  if (Number.isFinite(n) && n > 0) return Math.floor(n > 1e12 ? n : n * 1000);
  if (typeof ts !== 'string') return 0;
  const p = Date.parse(ts.includes('T') ? ts.trim() : ts.trim().replace(' ', 'T'));
  return Number.isFinite(p) && p > 0 ? p : 0;
}

export function readLiveReduxSummaries() {
  if (typeof document === 'undefined') return null;
  try {
    const c = cachedStore?.getState?.()?.trajectorySummaries?.summaries;
    if (c) return c;
    const now = Date.now();
    if (now - lastScanTs < 4000) return null;
    lastScanTs = now;
    const roots = [document.getElementById('root'), document.querySelector('[data-testid="overview-panel"]'), document.querySelector('.bg-sidebar'), document.body?.firstElementChild].filter(Boolean);
    for (const r of roots) {
      const fk = Object.keys(r).find((k) => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
      if (!fk) continue;
      const st = [r[fk]];
      const seen = new Set();
      for (let i = 0; st.length && i < 180; i++) {
        const f = st.pop();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        const mp = f.memoizedProps;
        const store = mp?.store || mp?.sidebarStore || mp?.value?.store;
        const sums = store?.getState?.()?.trajectorySummaries?.summaries;
        if (sums) { cachedStore = store; return sums; }
        if (f.child) st.push(f.child);
        if (f.sibling) st.push(f.sibling);
      }
    }
  } catch {}
  return null;
}

export function resetReduxStoreCache() { cachedStore = null; lastScanTs = 0; }

export function computeLiveTaskState(data, liveDeltaMs = 0) {
  if (!data) return { data: null, liveDeltaMs: 0, primary: null, elapsedMs: 0, silentMs: 0, isStale: false, isBg: false, isLlm: false, stateAttr: 'done' };
  const delta = Math.max(0, Number(liveDeltaMs || 0));
  const tasks = Array.isArray(data.bgTasks) ? data.bgTasks : [];
  const primary = tasks.find((t) => t?.isStale) || tasks[0] || null;
  const hasBg = Number(data.activeBgCount || 0) > 0;
  const elapsedMs = Number(primary?.elapsedMs ?? data.elapsedMs ?? 0) + (hasBg ? delta : 0);
  const silentMs = Number(primary?.silentMs ?? data.silentMs ?? 0) + (hasBg ? delta : 0);
  const cap = Number(primary?.effectiveStaleMs || 0);
  const isStale = Boolean(data.state === 'stale' || primary?.isStale || (hasBg && cap > 0 && silentMs >= cap));
  const isBg = Boolean(hasBg && !isStale);
  const isLlm = Boolean(data.llmRunning || data.state === 'running');
  const stateAttr = isStale ? 'stale' : isLlm ? 'running' : isBg ? 'bg-running' : data.state || (data.running ? 'running' : 'done');
  return { data, liveDeltaMs: delta, primary, elapsedMs, silentMs, isStale, isBg, isLlm, stateAttr };
}

export function getSubagentDisplayMeta(ch) {
  const role = trim(ch?.role);
  const m = role.match(/^Swarm Worker\s*\(([^)]+)\)$/i);
  if (m?.[1].trim()) return { primary: m[1].trim(), tag: 'swarm', full: role };
  const ag = trim(ch?.agentName);
  const tp = trim(ch?.typeName);
  const primary = role || trim(ch?.title) || ag || tp || String(ch?.id || '').slice(0, 8) || 'subagent';
  const raw = ag || tp;
  const tag = raw && raw.toLowerCase() !== primary.toLowerCase() ? raw : '';
  return { primary, tag, full: tag ? `${primary} (${tag})` : primary };
}

export function isSubagentChildActive(ch) {
  return Boolean(ch && !ch.killed && (ch.needsAttention || ch.running || ch.bgRunning || ch.stale || ch.state === 'running' || ch.state === 'bg-running' || ch.state === 'stale'));
}

const mkChild = (id) => ({ id, title: '', role: '', agentName: '', typeName: '', running: false, killed: false, needsAttention: false, calls: 0, outTok: 0, lastModifiedMs: 0, bgRunning: false, stale: false, activeBgCount: 0, elapsedMs: 0, silentMs: 0, state: 'done' });

export function collectEnrichedChildren(parentCid, { metricsPayload = null, reduxSummaries = null, subCacheByCid = null, now = Date.now() } = {}) {
  if (!parentCid) return [];
  const byId = new Map();
  const getOr = (id) => byId.get(id) || (byId.set(id, mkChild(id)), byId.get(id));
  if (metricsPayload && (!metricsPayload.cascadeId || metricsPayload.cascadeId === parentCid)) {
    for (const ch of Array.isArray(metricsPayload?.stats?.children) ? metricsPayload.stats.children : []) {
      if (!ch?.id) continue;
      const killed = Boolean(ch.killed), running = Boolean(ch.running && !killed);
      Object.assign(getOr(ch.id), {
        title: trim(ch.title), role: trim(ch.role), agentName: trim(ch.agentName), typeName: trim(ch.typeName),
        running, killed, needsAttention: Boolean(ch.needsAttention), calls: Number(ch.calls || 0), outTok: Number(ch.outTok || 0),
        lastModifiedMs: Number(ch.lastModifiedMs || 0), state: killed ? 'killed' : running ? 'running' : 'done',
      });
    }
  }
  if (reduxSummaries && typeof reduxSummaries === 'object') {
    for (const [id, s] of Object.entries(reduxSummaries)) {
      if (!s || id === parentCid || (s.parentConversationId || s.trajectoryMetadata?.parentConversationId || '') !== parentCid) continue;
      const tm = s.trajectoryMetadata, spec = tm?.subagentSpec, sp = tm?.sourceMetadata?.payload;
      const tp = trim(spec?.typeName), killed = Boolean(s.killed);
      const attn = Boolean(!killed && s.waitingSteps?.length > 0);
      const st = s.status ?? '', rRun = Boolean(!killed && (s.notFullyIdle || st === 2 || st === 3 || st === 4 || /RUNNING|IN_PROGRESS|ACTIVE/i.test(String(st))));
      const prev = getOr(id), mk = killed || prev.killed, mr = !mk && (rRun || prev.running);
      Object.assign(prev, {
        role: trim(spec?.role) || prev.role, typeName: tp || prev.typeName,
        title: trim(s.annotations?.title || (!spec && sp?.case === 'tool' ? sp.value?.title : '') || s.summary) || prev.title,
        agentName: trim(s.agentName) || tp || prev.agentName, killed: mk, needsAttention: !mk && (attn || prev.needsAttention),
        running: mr, lastModifiedMs: Math.max(tsToMs(s.lastModifiedTime), tsToMs(s.createdTime), prev.lastModifiedMs),
        state: mk ? 'killed' : attn ? 'needs-attention' : mr ? 'running' : prev.state,
      });
    }
  }
  if (typeof subCacheByCid?.get === 'function') {
    for (const [id, item] of byId) {
      const entry = subCacheByCid.get(id), d = entry?.data;
      if (!d?.ok) continue;
      const live = computeLiveTaskState(d, entry.fetchedAt > 0 ? Math.max(0, now - entry.fetchedAt) : 0);
      const bg = !item.killed && live.isBg, llm = !item.killed && live.isLlm, stale = !item.killed && live.isStale;
      const activeBgCount = Number(d.activeBgCount || 0);
      Object.assign(item, {
        running: !item.killed && (llm || bg || item.running), bgRunning: bg, stale, activeBgCount,
        elapsedMs: activeBgCount > 0 ? live.elapsedMs : 0, silentMs: activeBgCount > 0 ? live.silentMs : 0,
        state: item.killed ? 'killed' : item.needsAttention ? 'needs-attention' : stale ? 'stale' : llm ? 'running' : bg ? 'bg-running' : 'done',
      });
    }
  }
  const rank = (x) => (x.killed ? 0 : x.needsAttention ? 5 : x.stale ? 4 : x.state === 'running' || (x.running && !x.bgRunning) ? 3 : x.bgRunning ? 2 : 1);
  return Array.from(byId.values()).sort((a, b) => rank(b) - rank(a) || (b.lastModifiedMs || 0) - (a.lastModifiedMs || 0) || (b.calls || 0) - (a.calls || 0));
}

export function createSubagentLifecycleStore({ storageKey = SEEN_KEY, maxSeenEntries = 200, autoRetireAgeMs = 600_000 } = {}) {
  const seen = new Map();
  try {
    const raw = typeof localStorage === 'object' && localStorage?.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) for (const p of parsed) if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') seen.set(p[0], p[1]);
  } catch {}

  const persist = () => {
    try {
      if (typeof localStorage !== 'object' || !localStorage) return;
      const arr = Array.from(seen.entries());
      localStorage.setItem(storageKey, JSON.stringify(arr.length > maxSeenEntries ? arr.slice(-maxSeenEntries) : arr));
    } catch {}
  };

  const sigOf = (c) => `${Number(c?.calls || 0)}:${Number(c?.outTok || 0)}:${Number(c?.lastModifiedMs || 0)}`;
  const isSeen = (c) => !c?.id || seen.get(c.id) === sigOf(c);

  function markSeen(c) {
    if (!c?.id || isSubagentChildActive(c)) return false;
    const s = sigOf(c);
    if (seen.get(c.id) === s) return false;
    seen.delete(c.id);
    seen.set(c.id, s);
    persist();
    return true;
  }

  function markManySeen(list, { excludeId = '' } = {}) {
    let chg = false;
    for (const c of list || []) if (c?.id && c.id !== excludeId && !isSubagentChildActive(c) && markSeen(c)) chg = true;
    return chg;
  }

  const agedOut = (c, now) => Boolean(c && !isSubagentChildActive(c) && autoRetireAgeMs > 0 && Number(c.lastModifiedMs || 0) > 0 && now - Number(c.lastModifiedMs) > autoRetireAgeMs);

  function classify(allChildren, { auxOpen = false, activeTabId = '', now = Date.now() } = {}) {
    const all = Array.isArray(allChildren) ? allChildren : [];
    const active = [], unreadDone = [];
    const linkedOpenChild = auxOpen && activeTabId ? all.find((c) => c.id === activeTabId) || null : null;
    if (linkedOpenChild && !isSubagentChildActive(linkedOpenChild)) markSeen(linkedOpenChild);
    for (const c of all) {
      if (isSubagentChildActive(c)) active.push(c);
      else if (!c.killed && !isSeen(c) && !agedOut(c, now)) unreadDone.push(c);
    }
    const relIds = new Set([...active, ...unreadDone].map((c) => c.id));
    if (linkedOpenChild) relIds.add(linkedOpenChild.id);
    const relevant = [...active, ...unreadDone, ...(linkedOpenChild && !active.includes(linkedOpenChild) && !unreadDone.includes(linkedOpenChild) ? [linkedOpenChild] : [])];
    return { all, active, unreadDone, relevant, history: all.filter((c) => !relIds.has(c.id)), linkedOpenChild, shouldShowMainPill: relevant.length > 0 };
  }

  return { isSeen, markSeen, markManySeen, classify };
}
