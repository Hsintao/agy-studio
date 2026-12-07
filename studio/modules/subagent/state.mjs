/**
 * Pure Subagent Collection, Metadata Enrichment & Smart Retirement Lifecycle Store.
 */
const SEEN_KEY = 'agy_studio_subagent_seen_v2';
const MAX_SEEN = 200;
const AUTO_RETIRE_MS = 600_000;

let cachedStore = null;
let lastScanTs = 0;

const trimStr = (v) => String(v || '').trim();

function tsToMs(ts) {
  if (!ts) return 0;
  if (typeof ts === 'number' && Number.isFinite(ts)) return Math.floor(ts > 1e12 ? ts : ts * 1000);
  if (typeof ts === 'string') {
    const s = ts.trim();
    if (!s) return 0;
    const n = Number(s);
    if (Number.isFinite(n) && n > 0) return Math.floor(n > 1e12 ? n : n * 1000);
    const p = Date.parse(s.includes('T') ? s : s.replace(' ', 'T'));
    return Number.isFinite(p) && p > 0 ? p : 0;
  }
  const sec = Number(ts?.seconds);
  return Number.isFinite(sec) && sec > 0 ? Math.floor(sec * 1000) : 0;
}

export function readLiveReduxSummaries() {
  if (typeof document === 'undefined') return null;
  try {
    const cached = cachedStore?.getState?.()?.trajectorySummaries?.summaries;
    if (cached) return cached;
    const now = Date.now();
    if (now - lastScanTs < 4000) return null;
    lastScanTs = now;
    const roots = [
      document.getElementById('root'),
      document.querySelector('[data-testid="overview-panel"]'),
      document.querySelector('.bg-sidebar'),
      document.body?.firstElementChild,
    ].filter(Boolean);
    for (const root of roots) {
      const fk = Object.keys(root).find((k) => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
      if (!fk) continue;
      const stack = [root[fk]];
      const seen = new Set();
      for (let steps = 0; stack.length && steps < 180; steps += 1) {
        const f = stack.pop();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        const mp = f.memoizedProps;
        const st = mp?.store || mp?.sidebarStore || mp?.value?.store;
        const sums = st?.getState?.()?.trajectorySummaries?.summaries;
        if (sums) {
          cachedStore = st;
          return sums;
        }
        if (f.child) stack.push(f.child);
        if (f.sibling) stack.push(f.sibling);
      }
    }
  } catch {}
  return null;
}

export function resetReduxStoreCache() {
  cachedStore = null;
  lastScanTs = 0;
}

export function computeLiveTaskState(data, liveDeltaMs = 0) {
  if (!data) {
    return { data: null, liveDeltaMs: 0, primary: null, elapsedMs: 0, silentMs: 0, isStale: false, isBg: false, isLlm: false, stateAttr: 'done' };
  }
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
  const role = trimStr(ch?.role);
  const m = role.match(/^Swarm Worker\s*\(([^)]+)\)$/i);
  if (m && m[1].trim()) return { primary: m[1].trim(), tag: 'swarm', full: role };
  const agentName = trimStr(ch?.agentName);
  const typeName = trimStr(ch?.typeName);
  const primary = role || trimStr(ch?.title) || agentName || typeName || String(ch?.id || '').slice(0, 8) || 'subagent';
  const rawTag = agentName || typeName;
  const tag = rawTag && rawTag.toLowerCase() !== primary.toLowerCase() ? rawTag : '';
  return { primary, tag, full: tag ? `${primary} (${tag})` : primary };
}

export function isSubagentChildActive(ch) {
  if (!ch || ch.killed) return false;
  return Boolean(
    ch.needsAttention || ch.running || ch.bgRunning || ch.stale ||
    ch.state === 'running' || ch.state === 'bg-running' || ch.state === 'stale'
  );
}

const baseChild = (id) => ({
  id, title: '', role: '', agentName: '', typeName: '', running: false, killed: false, needsAttention: false,
  calls: 0, outTok: 0, lastModifiedMs: 0, bgRunning: false, stale: false, activeBgCount: 0, elapsedMs: 0, silentMs: 0, state: 'done',
});

export function collectEnrichedChildren(
  parentCid,
  { metricsPayload = null, reduxSummaries = null, subCacheByCid = null, now = Date.now() } = {}
) {
  if (!parentCid) return [];
  const byId = new Map();

  if (metricsPayload && (!metricsPayload.cascadeId || metricsPayload.cascadeId === parentCid)) {
    for (const ch of Array.isArray(metricsPayload?.stats?.children) ? metricsPayload.stats.children : []) {
      if (!ch?.id) continue;
      const killed = Boolean(ch.killed);
      const running = Boolean(ch.running && !killed);
      byId.set(ch.id, {
        ...baseChild(ch.id),
        title: trimStr(ch.title),
        role: trimStr(ch.role),
        agentName: trimStr(ch.agentName),
        typeName: trimStr(ch.typeName),
        running,
        killed,
        needsAttention: Boolean(ch.needsAttention),
        calls: Number(ch.calls || 0),
        outTok: Number(ch.outTok || 0),
        lastModifiedMs: Number(ch.lastModifiedMs || 0),
        state: killed ? 'killed' : running ? 'running' : 'done',
      });
    }
  }

  if (reduxSummaries && typeof reduxSummaries === 'object') {
    for (const [id, sum] of Object.entries(reduxSummaries)) {
      if (!sum || id === parentCid) continue;
      const tm = sum.trajectoryMetadata;
      if ((sum.parentConversationId || tm?.parentConversationId || '') !== parentCid) continue;
      const spec = tm?.subagentSpec;
      const sp = tm?.sourceMetadata?.payload;
      const toolTitle = !spec && sp?.case === 'tool' ? trimStr(sp.value?.title) : '';
      const typeName = trimStr(spec?.typeName);
      const killed = Boolean(sum.killed);
      const attn = Boolean(!killed && Array.isArray(sum.waitingSteps) && sum.waitingSteps.length > 0);
      const st = sum.status ?? '';
      const rRun = Boolean(!killed && (sum.notFullyIdle || st === 2 || st === 3 || st === 4 || /RUNNING|IN_PROGRESS|ACTIVE/i.test(String(st))));
      const prev = byId.get(id) || baseChild(id);
      const mk = killed || prev.killed;
      const mr = !mk && (rRun || prev.running);
      byId.set(id, {
        ...prev,
        role: trimStr(spec?.role) || prev.role,
        typeName: typeName || prev.typeName,
        title: trimStr(sum.annotations?.title || toolTitle || sum.summary) || prev.title,
        agentName: trimStr(sum.agentName) || typeName || prev.agentName,
        killed: mk,
        needsAttention: !mk && (attn || prev.needsAttention),
        running: mr,
        lastModifiedMs: Math.max(tsToMs(sum.lastModifiedTime), tsToMs(sum.createdTime), prev.lastModifiedMs),
        state: mk ? 'killed' : attn ? 'needs-attention' : mr ? 'running' : prev.state,
      });
    }
  }

  if (typeof subCacheByCid?.get === 'function') {
    for (const [id, item] of byId.entries()) {
      const entry = subCacheByCid.get(id);
      const d = entry?.data;
      if (!d?.ok) continue;
      const delta = entry.fetchedAt > 0 ? Math.max(0, now - entry.fetchedAt) : 0;
      const live = computeLiveTaskState(d, delta);
      const bg = !item.killed && live.isBg;
      const llm = !item.killed && live.isLlm;
      const stale = !item.killed && live.isStale;
      const hasBg = Number(d.activeBgCount || 0) > 0;
      byId.set(id, {
        ...item,
        running: !item.killed && (llm || bg || item.running),
        bgRunning: bg,
        stale,
        activeBgCount: Number(d.activeBgCount || 0),
        elapsedMs: hasBg ? live.elapsedMs : 0,
        silentMs: hasBg ? live.silentMs : 0,
        state: item.killed ? 'killed' : item.needsAttention ? 'needs-attention' : stale ? 'stale' : llm ? 'running' : bg ? 'bg-running' : 'done',
      });
    }
  }

  const rank = (x) => (x.killed ? 0 : x.needsAttention ? 5 : x.stale ? 4 : x.state === 'running' || (x.running && !x.bgRunning) ? 3 : x.bgRunning ? 2 : 1);
  return Array.from(byId.values()).sort(
    (a, b) => rank(b) - rank(a) || (b.lastModifiedMs || 0) - (a.lastModifiedMs || 0) || (b.calls || 0) - (a.calls || 0)
  );
}

export function createSubagentLifecycleStore({
  storageKey = SEEN_KEY,
  maxSeenEntries = MAX_SEEN,
  autoRetireAgeMs = AUTO_RETIRE_MS,
} = {}) {
  const seenMap = new Map();
  try {
    const raw = typeof localStorage === 'object' && localStorage?.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      for (const p of parsed) {
        if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') seenMap.set(p[0], p[1]);
      }
    }
  } catch {}

  const persist = () => {
    try {
      if (typeof localStorage !== 'object' || !localStorage) return;
      const entries = Array.from(seenMap.entries());
      localStorage.setItem(storageKey, JSON.stringify(entries.length > maxSeenEntries ? entries.slice(-maxSeenEntries) : entries));
    } catch {}
  };

  const sigOf = (ch) => `${Number(ch?.calls || 0)}:${Number(ch?.outTok || 0)}:${Number(ch?.lastModifiedMs || 0)}`;
  const isSeen = (ch) => !ch?.id || seenMap.get(ch.id) === sigOf(ch);

  function markSeen(ch) {
    if (!ch?.id || isSubagentChildActive(ch)) return false;
    const sig = sigOf(ch);
    if (seenMap.get(ch.id) === sig) return false;
    seenMap.delete(ch.id);
    seenMap.set(ch.id, sig);
    persist();
    return true;
  }

  function markManySeen(list, { excludeId = '' } = {}) {
    let changed = false;
    for (const ch of list || []) {
      if (ch?.id && ch.id !== excludeId && !isSubagentChildActive(ch) && markSeen(ch)) changed = true;
    }
    return changed;
  }

  function isAgedOut(ch, now = Date.now()) {
    if (!ch || isSubagentChildActive(ch) || !(autoRetireAgeMs > 0)) return false;
    const lm = Number(ch.lastModifiedMs || 0);
    return lm > 0 && now - lm > autoRetireAgeMs;
  }

  function classify(allChildren, { auxOpen = false, activeTabId = '', now = Date.now() } = {}) {
    const all = Array.isArray(allChildren) ? allChildren : [];
    const active = [];
    const unreadDone = [];
    const linkedOpenChild = auxOpen && activeTabId ? all.find((c) => c.id === activeTabId) || null : null;
    if (linkedOpenChild && !isSubagentChildActive(linkedOpenChild)) markSeen(linkedOpenChild);

    for (const ch of all) {
      if (isSubagentChildActive(ch)) active.push(ch);
      else if (!ch.killed && !isSeen(ch) && !isAgedOut(ch, now)) unreadDone.push(ch);
    }

    const relevant = [...active];
    const relIds = new Set(active.map((c) => c.id));
    for (const ch of unreadDone) {
      if (!relIds.has(ch.id)) {
        relevant.push(ch);
        relIds.add(ch.id);
      }
    }
    if (linkedOpenChild && !relIds.has(linkedOpenChild.id)) {
      relevant.push(linkedOpenChild);
      relIds.add(linkedOpenChild.id);
    }
    const history = all.filter((c) => !relIds.has(c.id));
    return { all, active, unreadDone, relevant, history, linkedOpenChild, shouldShowMainPill: relevant.length > 0 };
  }

  return { isSeen, markSeen, markManySeen, classify };
}
