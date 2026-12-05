/**
 * Side-Panel Subagent Metrics & Overview <-> Aux Split-Pane Coordinator.
 * Delegates panel handoff choreography to `./subagent/panel-handoff.mjs` and
 * side-panel capsule rendering to `./subagent/pills.mjs`.
 */
import { markOwn } from '../core/dom.mjs';
import {
  createPanelHandoffController,
  getActiveSubagentTabId,
  isAuxPanelOpen,
} from './subagent/panel-handoff.mjs';
import {
  renderSubCtxPill,
  renderSubModelPill,
  renderSubSpeedPill,
} from './subagent/pills.mjs';

export function createSubagentFooterRuntime({ motionThemes, shortenModelName, shortenEffortBadge, studioPrefs } = {}) {
  const LEGACY_MAIN_PILL_ID = 'agy-main-subagent-pill';
  const LEGACY_MENU_ID = 'agy-subagent-menu';
  const SUB_GROUP_ATTR = 'data-agy-sub-pill';
  const MAX_SUB_CACHE = 32;

  let disposed = false;
  const subCacheByCid = new Map();
  let reqSeq = 0;

  function setBoundedSubCache(cid, entry) {
    if (!cid) return;
    if (subCacheByCid.has(cid)) subCacheByCid.delete(cid);
    subCacheByCid.set(cid, entry);
    if (subCacheByCid.size > MAX_SUB_CACHE) {
      const oldest = subCacheByCid.keys().next().value;
      if (oldest !== undefined) subCacheByCid.delete(oldest);
    }
  }

  function hideSubPills(root) {
    root?.querySelectorAll?.(`:scope > [${SUB_GROUP_ATTR}]`)?.forEach((el) => {
      if (!el.hidden) el.hidden = true;
    });
  }

  const isSubagentFooterEnabled = () => studioPrefs?.get?.()?.subagentFooterEnabled !== false;

  function removeLegacyMainSubagentDom() {
    document.getElementById(LEGACY_MAIN_PILL_ID)?.remove();
    document.getElementById(LEGACY_MENU_ID)?.remove();
  }

  const handoff = createPanelHandoffController({
    studioPrefs,
    isDisposed: () => disposed,
    closeMenu: () => {},
    onAfterPanelSync: () => syncSidePanelSubagentFooter(),
  });

  const offStudioPrefs = studioPrefs?.subscribe?.(() => {
    if (disposed) return;
    removeLegacyMainSubagentDom();
    if (!isSubagentFooterEnabled()) {
      document.querySelectorAll(`[${SUB_GROUP_ATTR}]`).forEach((el) => el.remove());
    } else {
      sync();
    }
  });

  const onDocClick = (e) => {
    handoff.handleToggleClick(e);
  };
  document.addEventListener('click', onDocClick, true);

  /* ---- Side-Panel Subagent Composer 3 Capsules (4-Tier Responsive) ---- */

  function fetchSubagentMetrics(cid) {
    if (!cid || disposed || typeof window.__agProjectCall !== 'function') return;
    const now = Date.now();
    const prev = subCacheByCid.get(cid) || null;
    const ttl = prev?.data?.running ? 1400 : 3500;
    if (prev && (prev.inFlight || now - prev.ts < ttl)) return;

    const myGen = ++reqSeq;
    setBoundedSubCache(cid, {
      ts: prev?.ts || 0,
      reqGen: myGen,
      inFlight: true,
      data: prev?.data || null,
    });
    Promise.resolve(window.__agProjectCall('getSubagentMetrics', { cascadeId: cid }, 4000))
      .then((res) => {
        const cur = subCacheByCid.get(cid);
        if (disposed || !cur || cur.reqGen !== myGen) return;
        if (res && res.ok) {
          setBoundedSubCache(cid, { ...cur, data: res, ts: Date.now() });
        }
      })
      .catch(() => {})
      .finally(() => {
        const cur = subCacheByCid.get(cid);
        if (cur && cur.reqGen === myGen) {
          setBoundedSubCache(cid, { ...cur, inFlight: false });
        }
        if (!disposed) syncSidePanelSubagentFooter();
      });
  }

  function syncSidePanelSubagentFooter() {
    if (!isSubagentFooterEnabled()) {
      document.querySelectorAll(`[${SUB_GROUP_ATTR}]`).forEach((el) => el.remove());
      return;
    }
    const comp = document.querySelector('[data-testid="subagent-tab-composer"]');
    const footer = comp?.querySelector('.agy-composer-footer');
    const leftGroup = footer?.children?.[0];
    if (!footer || !leftGroup) return;

    const cid = getActiveSubagentTabId();
    if (!cid) {
      hideSubPills(leftGroup);
      return;
    }

    fetchSubagentMetrics(cid);
    const data = subCacheByCid.get(cid)?.data || null;
    if (!data || !data.hasData) {
      hideSubPills(leftGroup);
      return;
    }

    const stateAttr = data.running ? 'running' : 'done';
    for (const ch of leftGroup.children) {
      if (ch.hasAttribute(SUB_GROUP_ATTR) || ch.tagName === 'INPUT') continue;
      if (ch === leftGroup.querySelector(':scope > button:first-of-type')) continue;
      if (ch.querySelector?.('button[data-deck-model-bubble="hidden"]')) continue;
      if (ch.getAttribute('data-agy-sub-state') !== stateAttr) {
        ch.setAttribute('data-agy-sub-state', stateAttr);
      }
      if (ch.getAttribute('data-agy-native-sub-chip') !== '1') {
        ch.setAttribute('data-agy-native-sub-chip', '1');
      }
    }

    const ensurePill = (kind, cls) => {
      let el = leftGroup.querySelector(`:scope > [${SUB_GROUP_ATTR}="${kind}"]`);
      if (!el) {
        el = document.createElement('span');
        markOwn(el);
        el.setAttribute(SUB_GROUP_ATTR, kind);
        el.setAttribute('data-ag-i18n-ignore', '1');
        el.className = `agy-sub-pill ${cls}`;
        leftGroup.appendChild(el);
      } else {
        markOwn(el);
        if (el.hidden) el.hidden = false;
      }
      return el;
    };

    renderSubModelPill(ensurePill('model', 'agy-sub-model'), data, {
      motionThemes,
      shortenModelName,
      shortenEffortBadge,
    });
    renderSubCtxPill(ensurePill('ctx', 'agy-sub-ctx'), data);
    renderSubSpeedPill(ensurePill('speed', 'agy-sub-speed'), data);
  }

  function read() {
    if (disposed) return null;
    const subComp = document.querySelector('[data-testid="subagent-tab-composer"]');
    return { subComp };
  }

  function write(_snapshot = null, planArg = undefined) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read();
    if (!plan) return;
    handoff.enforcePanelMutualExclusion();
    handoff.ensureDefaultOverviewOpen();
    removeLegacyMainSubagentDom();
    syncSidePanelSubagentFooter();
  }

  function sync() {
    if (disposed) return;
    write(null, read());
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    reqSeq += 1;
    subCacheByCid.clear();
    offStudioPrefs?.();
    handoff.dispose();
    document.removeEventListener('click', onDocClick, true);
    removeLegacyMainSubagentDom();
    document.querySelectorAll(`[${SUB_GROUP_ATTR}]`).forEach((el) => el.remove());
  }

  function openSubagent(id, label = '') {
    if (!id || disposed) return;
    handoff.openOrToggleSubagentSidePanel(id, { label, allowToggleClose: true });
  }

  function isSubagentOpen(id) {
    if (!id || disposed) return false;
    return Boolean(isAuxPanelOpen() && getActiveSubagentTabId() === id);
  }

  return {
    topics: ['composer', 'subagent', 'metrics', 'route', 'overview', 'prefs'],
    read,
    write,
    sync,
    openSubagent,
    isSubagentOpen,
    dispose,
  };
}
