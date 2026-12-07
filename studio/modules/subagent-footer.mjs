/**
 * Subagent Footer, Side-Panel Metrics/Live-Ticker & Split-Pane Coordinator.
 * Delegates panel handoff & auto-follow to `./subagent/panel-handoff.mjs`,
 * main-composer smart capsule to `./subagent/main-pill.mjs`, and pill HTML to `./subagent/pills.mjs`.
 */
import { markOwn } from '../core/dom.mjs';
import { getActiveRouteCid, isComposerRunning, L } from '../core/env.mjs';
import { createMainSubagentPillController } from './subagent/main-pill.mjs';
import {
  SUBAGENT_NODE_SEL,
  createPanelHandoffController,
  extractSubagentNodeCascadeId,
  getActiveSubagentTabId,
  isAuxPanelOpen,
} from './subagent/panel-handoff.mjs';
import {
  fmtElapsed,
  renderSubCtxPill,
  renderSubModelPill,
  renderSubSpeedPill,
  renderSubTaskPill,
} from './subagent/pills.mjs';
import { computeLiveTaskState } from './subagent/state.mjs';

export function createSubagentFooterRuntime({ motionThemes, shortenModelName, shortenEffortBadge, studioPrefs, onLayoutChange } = {}) {
  const SUB_ATTR = 'data-agy-sub-pill';
  const NODE_STATE_ATTR = 'data-agy-sub-node-state';
  const ORIG_TITLE_ATTR = 'data-agy-orig-title';
  const MAX_CACHE = 32;
  const MAX_NODES = 24;

  let disposed = false;
  let lastSideTabCid = '';
  let liveTickTimer = 0;
  const subCacheByCid = new Map();
  let reqSeq = 0;

  const isEnabled = () => studioPrefs?.get?.()?.subagentFooterEnabled !== false;

  function setCache(cid, entry) {
    if (!cid) return;
    if (subCacheByCid.has(cid)) subCacheByCid.delete(cid);
    subCacheByCid.set(cid, entry);
    if (subCacheByCid.size > MAX_CACHE) {
      const oldest = subCacheByCid.keys().next().value;
      if (oldest !== undefined) subCacheByCid.delete(oldest);
    }
  }

  function hideSubPills(root) {
    root?.querySelectorAll?.(`:scope > [${SUB_ATTR}]`)?.forEach((el) => { if (!el.hidden) el.hidden = true; });
  }

  function resetNativeChips(left) {
    if (!left) return;
    for (const ch of left.children) {
      if (ch.getAttribute?.('data-agy-native-sub-chip') === '1') ch.removeAttribute('data-agy-sub-state');
    }
  }

  function restoreNode(node) {
    if (!node) return;
    if (node.hasAttribute(NODE_STATE_ATTR)) node.removeAttribute(NODE_STATE_ATTR);
    if (node.hasAttribute(ORIG_TITLE_ATTR)) {
      const orig = node.getAttribute(ORIG_TITLE_ATTR) || '';
      if (orig) node.setAttribute('title', orig);
      else node.removeAttribute('title');
      node.removeAttribute(ORIG_TITLE_ATTR);
    }
  }

  function clearNodes() {
    document
      .querySelectorAll(`${SUBAGENT_NODE_SEL}[${NODE_STATE_ATTR}], ${SUBAGENT_NODE_SEL}[${ORIG_TITLE_ATTR}]`)
      .forEach(restoreNode);
  }

  function clearSideDom() {
    document.querySelectorAll(`[${SUB_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll('[data-agy-sub-active]').forEach((el) => el.removeAttribute('data-agy-sub-active'));
    clearNodes();
  }

  let mainPill = null;
  const handoff = createPanelHandoffController({
    studioPrefs,
    isDisposed: () => disposed,
    closeMenu: () => mainPill?.closeMenu?.(),
    onAfterPanelSync: () => {
      mainPill?.syncMainEntry?.();
      syncSidePanelSubagentFooter();
      updateLiveTicker();
    },
  });

  mainPill = createMainSubagentPillController({
    subCacheByCid,
    isEnabled,
    isDisposed: () => disposed,
    onOpenSubagent: (id, label) => handoff.openOrToggleSubagentSidePanel(id, { label, allowToggleClose: true }),
    onPollActiveChild: (id) => fetchSubagentMetrics(id, { parentPoll: true }),
    onLayoutChange,
  });

  const offPrefs = studioPrefs?.subscribe?.(() => {
    if (disposed) return;
    if (!isEnabled()) {
      stopTicker();
      mainPill.removeDom();
      clearSideDom();
    } else {
      sync();
    }
  });

  const onDocClick = (e) => {
    if (!handoff.handleToggleClick(e)) mainPill.handleDocClickOutside(e);
  };
  const onDocKey = (e) => mainPill.handleDocKey(e);
  const onVis = () => {
    if (disposed) return;
    if (document.hidden) stopTicker();
    else {
      updateLiveTicker();
      syncSidePanelSubagentFooter();
      syncParentSubagentNodes();
    }
  };
  document.addEventListener('click', onDocClick, true);
  document.addEventListener('keydown', onDocKey, true);
  document.addEventListener('visibilitychange', onVis);

  function fetchSubagentMetrics(cid, opts = {}) {
    if (!cid || disposed || typeof window.__agProjectCall !== 'function') return;
    const now = Date.now();
    const prev = subCacheByCid.get(cid) || null;
    const bgOrStale = prev?.data?.state === 'bg-running' || prev?.data?.state === 'stale';
    const ttl = opts.parentPoll
      ? bgOrStale ? 2000 : 4000
      : (prev?.data?.state && prev.data.state !== 'done') || prev?.data?.running ? 1400 : 3500;
    if (prev && (prev.inFlight || now - prev.ts < ttl)) return;

    const myGen = ++reqSeq;
    let ok = false;
    setCache(cid, { ts: prev?.ts || 0, fetchedAt: prev?.fetchedAt || 0, reqGen: myGen, inFlight: true, data: prev?.data || null });
    Promise.resolve(window.__agProjectCall('getSubagentMetrics', { cascadeId: cid }, 4000))
      .then((res) => {
        const cur = subCacheByCid.get(cid);
        if (disposed || !cur || cur.reqGen !== myGen) return;
        if (res?.ok) {
          ok = true;
          const stamp = Date.now();
          setCache(cid, { ...cur, data: res, ts: stamp, fetchedAt: stamp });
        }
      })
      .catch(() => {})
      .finally(() => {
        const cur = subCacheByCid.get(cid);
        if (cur && cur.reqGen === myGen) setCache(cid, { ...cur, inFlight: false, ...(ok ? {} : { ts: Date.now() }) });
        if (!disposed) {
          syncSidePanelSubagentFooter();
          syncParentSubagentNodes();
          mainPill.syncMainEntry();
          updateLiveTicker();
        }
      });
  }

  function getPrioritizedNodes() {
    const raw = Array.from(document.querySelectorAll(SUBAGENT_NODE_SEL));
    if (raw.length <= MAX_NODES) return raw;
    const inOv = [];
    const rest = [];
    for (const n of raw) (n.closest?.('[data-testid="overview-panel"]') ? inOv : rest).push(n);
    const rem = Math.max(0, MAX_NODES - inOv.length);
    return inOv.slice(0, MAX_NODES).concat(rem > 0 ? rest.slice(-rem) : []);
  }

  const liveEntry = (entry, now) => computeLiveTaskState(entry?.data || null, entry?.fetchedAt > 0 ? Math.max(0, now - entry.fetchedAt) : 0);

  function syncParentSubagentNodes() {
    if (disposed || !isEnabled()) return clearNodes();
    const nodes = getPrioritizedNodes();
    const now = Date.now();
    for (const node of nodes) {
      const nodeCid = extractSubagentNodeCascadeId(node);
      if (!nodeCid) {
        restoreNode(node);
        continue;
      }
      fetchSubagentMetrics(nodeCid, { parentPoll: true });
      const { data, primary, elapsedMs, silentMs, stateAttr } = liveEntry(subCacheByCid.get(nodeCid), now);
      if (data && (stateAttr === 'bg-running' || stateAttr === 'stale')) {
        if (!node.hasAttribute(ORIG_TITLE_ATTR)) node.setAttribute(ORIG_TITLE_ATTR, node.getAttribute('title') ?? '');
        if (node.getAttribute(NODE_STATE_ATTR) !== stateAttr) node.setAttribute(NODE_STATE_ATTR, stateAttr);
        const preview = String(primary?.detail || primary?.toolName || '').trim();
        const suffix = preview ? ` · ${preview}` : '';
        const title =
          stateAttr === 'stale'
            ? L(`子代理后台静默 ${Math.max(1, Math.round(silentMs / 60_000))} 分钟${suffix}`, `Subagent background silent ${Math.max(1, Math.round(silentMs / 60_000))}m${suffix}`)
            : L(`子代理后台任务运行中 (${fmtElapsed(elapsedMs)})${suffix}`, `Subagent background task running (${fmtElapsed(elapsedMs)})${suffix}`);
        if (node.getAttribute('title') !== title) node.setAttribute('title', title);
      } else {
        restoreNode(node);
      }
    }
  }

  function syncSidePanelSubagentFooter() {
    const conv = document.querySelector('[data-testid="subagent-tab-conversation"]');
    if (!isEnabled()) {
      clearSideDom();
      return;
    }
    const left = document.querySelector('[data-testid="subagent-tab-composer"]')?.querySelector('.agy-composer-footer')?.children?.[0];
    if (!left) {
      conv?.removeAttribute?.('data-agy-sub-active');
      return;
    }
    const cid = getActiveSubagentTabId();
    if (!cid) {
      lastSideTabCid = '';
      hideSubPills(left);
      resetNativeChips(left);
      conv?.removeAttribute?.('data-agy-sub-active');
      return;
    }
    if (cid !== lastSideTabCid) {
      lastSideTabCid = cid;
      resetNativeChips(left);
    }

    fetchSubagentMetrics(cid);
    const { data, liveDeltaMs, stateAttr } = liveEntry(subCacheByCid.get(cid), Date.now());
    if (!data?.hasData) {
      hideSubPills(left);
      conv?.removeAttribute?.('data-agy-sub-active');
      return;
    }

    if (conv) {
      const live = stateAttr === 'running' || stateAttr === 'bg-running' || stateAttr === 'stale';
      if (live) {
        if (conv.getAttribute('data-agy-sub-active') !== '1') conv.setAttribute('data-agy-sub-active', '1');
      } else {
        conv.removeAttribute('data-agy-sub-active');
      }
    }

    const firstBtn = left.querySelector(':scope > button:first-of-type');
    for (const ch of left.children) {
      if (ch.hasAttribute(SUB_ATTR) || ch.tagName === 'INPUT' || ch === firstBtn || ch.querySelector?.('button[data-deck-model-bubble="hidden"]')) continue;
      if (ch.getAttribute('data-agy-sub-state') !== stateAttr) ch.setAttribute('data-agy-sub-state', stateAttr);
      if (ch.getAttribute('data-agy-native-sub-chip') !== '1') ch.setAttribute('data-agy-native-sub-chip', '1');
    }

    const ensurePill = (kind, cls) => {
      let el = left.querySelector(`:scope > [${SUB_ATTR}="${kind}"]`);
      if (!el) {
        el = document.createElement('span');
        markOwn(el);
        el.setAttribute(SUB_ATTR, kind);
        el.setAttribute('data-ag-i18n-ignore', '1');
        el.className = `agy-sub-pill ${cls}`;
        left.appendChild(el);
      } else {
        markOwn(el);
        if (el.hidden) el.hidden = false;
      }
      return el;
    };

    renderSubModelPill(ensurePill('model', 'agy-sub-model'), data, { motionThemes, shortenModelName, shortenEffortBadge });
    renderSubCtxPill(ensurePill('ctx', 'agy-sub-ctx'), data);
    renderSubSpeedPill(ensurePill('speed', 'agy-sub-speed'), data);
    renderSubTaskPill(ensurePill('task', 'agy-sub-task'), data, { liveDeltaMs });
  }

  function hasLiveWork() {
    if (disposed || !isEnabled() || (typeof document !== 'undefined' && document.hidden)) return false;
    const tabCid = isAuxPanelOpen() ? getActiveSubagentTabId() : '';
    if (tabCid) {
      const d = subCacheByCid.get(tabCid)?.data;
      if (!d || d.running || d.activeBgCount > 0 || d.state === 'bg-running' || d.state === 'stale' || d.state === 'running') return true;
    }
    const now = Date.now();
    for (const [, entry] of subCacheByCid) {
      const d = entry?.data;
      if (d && now - (entry.ts || 0) < 15_000 && (d.activeBgCount > 0 || d.state === 'bg-running' || d.state === 'stale')) return true;
    }
    return false;
  }

  function stopTicker() {
    if (liveTickTimer) {
      clearInterval(liveTickTimer);
      liveTickTimer = 0;
    }
  }

  function updateLiveTicker() {
    if (!hasLiveWork()) return stopTicker();
    if (liveTickTimer) return;
    liveTickTimer = setInterval(() => {
      if (disposed || (typeof document !== 'undefined' && document.hidden) || !hasLiveWork()) return stopTicker();
      syncSidePanelSubagentFooter();
      syncParentSubagentNodes();
      mainPill.syncMainEntry();
      handoff.syncSubagentAutoFollow();
    }, 1000);
    liveTickTimer?.unref?.();
  }

  const read = (snapshot = null) =>
    disposed
      ? null
      : {
          cid: snapshot ? snapshot.cid : getActiveRouteCid(),
          isRunning: snapshot ? snapshot.isRunning : isComposerRunning(),
          mainBox: snapshot ? snapshot.mainBox : null,
          subComp: document.querySelector('[data-testid="subagent-tab-composer"]'),
        };

  function write(snapshot = null, planArg = undefined) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;
    handoff.enforcePanelMutualExclusion();
    handoff.ensureDefaultOverviewOpen();
    mainPill.syncTurnAdvanceRetirement(plan.isRunning);
    mainPill.syncMainEntry(plan.mainBox, plan.cid);
    syncSidePanelSubagentFooter();
    syncParentSubagentNodes();
    handoff.syncSubagentAutoFollow();
    updateLiveTicker();
  }

  const sync = () => { if (!disposed) write(null, read(null)); };

  function dispose() {
    if (disposed) return;
    disposed = true;
    reqSeq += 1;
    stopTicker();
    subCacheByCid.clear();
    offPrefs?.();
    handoff.dispose();
    mainPill.dispose();
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onDocKey, true);
    document.removeEventListener('visibilitychange', onVis);
    clearSideDom();
  }

  return {
    topics: ['composer', 'subagent', 'metrics', 'route', 'overview', 'prefs'],
    read,
    write,
    sync,
    openSubagent(id, label = '') {
      if (!id || disposed) return;
      mainPill.closeMenu();
      handoff.openOrToggleSubagentSidePanel(id, { label, allowToggleClose: true });
    },
    isSubagentOpen: (id) => Boolean(id && !disposed && isAuxPanelOpen() && getActiveSubagentTabId() === id),
    dispose,
  };
}
