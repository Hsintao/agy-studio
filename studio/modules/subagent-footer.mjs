/**
 * Side-Panel Subagent Metrics & Overview <-> Aux Split-Pane Coordinator.
 * Delegates panel handoff choreography to `./subagent/panel-handoff.mjs` and
 * side-panel capsule rendering to `./subagent/pills.mjs`.
 */
import { markOwn } from '../core/dom.mjs';
import { L } from '../core/env.mjs';
import {
  createPanelHandoffController,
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
      clearParentSubagentNodes();
    } else {
      sync();
    }
  });

  const onDocClick = (e) => {
    handoff.handleToggleClick(e);
  };
  document.addEventListener('click', onDocClick, true);

  /* ---- Side-Panel Subagent Composer Capsules & Parent-Side Node Highlights ---- */

  const SUB_NODE_STATE_ATTR = 'data-agy-sub-node-state';
  const SUB_NODE_ORIG_TITLE_ATTR = 'data-agy-orig-title';
  const MAX_PARENT_SUB_NODES = 12;

  function extractSubagentNodeCid(node) {
    if (!node) return '';
    try {
      const fk = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
      let fiber = fk ? node[fk] : null;
      for (let i = 0; i < 6 && fiber; i += 1, fiber = fiber.return) {
        const p = fiber.memoizedProps || {};
        const raw = p.conversationId || p.cascadeId || p.id;
        if (typeof raw === 'string' && raw.trim()) return raw.trim();
      }
    } catch {}
    return '';
  }

  function restoreParentSubagentNode(node) {
    if (!node) return;
    if (node.hasAttribute(SUB_NODE_STATE_ATTR)) {
      node.removeAttribute(SUB_NODE_STATE_ATTR);
    }
    if (node.hasAttribute(SUB_NODE_ORIG_TITLE_ATTR)) {
      const origTitle = node.getAttribute(SUB_NODE_ORIG_TITLE_ATTR) || '';
      if (origTitle) node.setAttribute('title', origTitle);
      else node.removeAttribute('title');
      node.removeAttribute(SUB_NODE_ORIG_TITLE_ATTR);
    }
  }

  function clearParentSubagentNodes() {
    document
      .querySelectorAll(
        `button[data-testid="subagent-node"][${SUB_NODE_STATE_ATTR}], button[data-testid="subagent-node"][${SUB_NODE_ORIG_TITLE_ATTR}]`
      )
      .forEach((node) => restoreParentSubagentNode(node));
  }

  function fetchSubagentMetrics(cid, opts = {}) {
    if (!cid || disposed || typeof window.__agProjectCall !== 'function') return;
    const now = Date.now();
    const prev = subCacheByCid.get(cid) || null;
    const isBgOrStale = prev?.data?.state === 'bg-running' || prev?.data?.state === 'stale';
    const ttl = opts.parentPoll
      ? isBgOrStale
        ? 2000
        : 4000
      : (prev?.data?.state && prev.data.state !== 'done') || prev?.data?.running
        ? 1400
        : 3500;
    if (prev && (prev.inFlight || now - prev.ts < ttl)) return;

    const myGen = ++reqSeq;
    let succeeded = false;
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
          succeeded = true;
          setBoundedSubCache(cid, { ...cur, data: res, ts: Date.now() });
        }
      })
      .catch(() => {})
      .finally(() => {
        const cur = subCacheByCid.get(cid);
        if (cur && cur.reqGen === myGen) {
          setBoundedSubCache(cid, {
            ...cur,
            inFlight: false,
            ...(succeeded ? {} : { ts: Date.now() }),
          });
        }
        if (!disposed) {
          syncSidePanelSubagentFooter();
          syncParentSubagentNodes();
        }
      });
  }

  function syncParentSubagentNodes() {
    if (disposed || !isSubagentFooterEnabled()) {
      clearParentSubagentNodes();
      return;
    }
    const nodes = document.querySelectorAll('button[data-testid="subagent-node"]');
    const limit = Math.min(nodes.length, MAX_PARENT_SUB_NODES);
    for (let i = 0; i < limit; i += 1) {
      const node = nodes[i];
      const nodeCid = extractSubagentNodeCid(node);
      if (!nodeCid) {
        restoreParentSubagentNode(node);
        continue;
      }
      fetchSubagentMetrics(nodeCid, { parentPoll: true });
      const nodeData = subCacheByCid.get(nodeCid)?.data || null;
      const nodeState = nodeData?.state;
      if (nodeState === 'bg-running' || nodeState === 'stale') {
        if (!node.hasAttribute(SUB_NODE_ORIG_TITLE_ATTR)) {
          node.setAttribute(SUB_NODE_ORIG_TITLE_ATTR, node.getAttribute('title') ?? '');
        }
        if (node.getAttribute(SUB_NODE_STATE_ATTR) !== nodeState) {
          node.setAttribute(SUB_NODE_STATE_ATTR, nodeState);
        }
        const tasks = Array.isArray(nodeData.bgTasks) ? nodeData.bgTasks : [];
        const primary = tasks.find((t) => t?.isStale) || tasks[0] || null;
        const preview = String(primary?.detail || primary?.toolName || '').trim();
        const suffix = preview ? ` · ${preview}` : '';
        let nextTitle = '';
        if (nodeState === 'stale') {
          const silentMs = Number(primary?.silentMs ?? nodeData.silentMs ?? 0);
          const mins = Math.max(1, Math.round(silentMs / 60_000));
          nextTitle = L(`子代理后台静默 ${mins} 分钟${suffix}`, `Subagent background silent ${mins}m${suffix}`);
        } else {
          const elapsedMs = Number(primary?.elapsedMs ?? 0);
          nextTitle = L(
            `子代理后台任务运行中 (${fmtElapsed(elapsedMs)})${suffix}`,
            `Subagent background task running (${fmtElapsed(elapsedMs)})${suffix}`
          );
        }
        if (node.getAttribute('title') !== nextTitle) {
          node.setAttribute('title', nextTitle);
        }
      } else {
        restoreParentSubagentNode(node);
      }
    }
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

    const stateAttr = data.state || (data.running ? 'running' : 'done');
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
    renderSubTaskPill(ensurePill('task', 'agy-sub-task'), data);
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
    syncParentSubagentNodes();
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
    clearParentSubagentNodes();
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
