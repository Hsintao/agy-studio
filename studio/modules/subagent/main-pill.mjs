/**
 * Main Composer Footer Smart Subagent Capsule (#agy-main-subagent-pill) & Selector Menu (#agy-subagent-menu).
 */
import { OWN_FOOTER_PILL_IDS, markOwn } from '../../core/dom.mjs';
import { getActiveRouteCid, isComposerRunning } from '../../core/env.mjs';
import { getActiveSubagentTabId, isAuxPanelOpen } from './panel-handoff.mjs';
import { getSubagentLabel, renderMainSubagentPill, renderSubagentMenu } from './pills.mjs';
import { collectEnrichedChildren, createSubagentLifecycleStore, readLiveReduxSummaries, resetReduxStoreCache } from './state.mjs';

export const MAIN_SUBAGENT_PILL_ID = 'agy-main-subagent-pill';
export const SUBAGENT_MENU_ID = 'agy-subagent-menu';

export function createMainSubagentPillController({ subCacheByCid, isEnabled, isDisposed, onOpenSubagent, onPollActiveChild, onLayoutChange }) {
  const lifecycle = createSubagentLifecycleStore();
  let menuEl = null;
  let menuOpen = false;
  let showHistory = false;
  let prevMainRunning = null;

  function closeMenu() {
    menuOpen = false;
    showHistory = false;
    menuEl?.removeAttribute('data-open');
  }

  function getClassified(cid = getActiveRouteCid()) {
    const metricsPayload = typeof window === 'object' ? window.__ag_last_metrics || null : null;
    const now = Date.now();
    const all = collectEnrichedChildren(cid, { metricsPayload, reduxSummaries: readLiveReduxSummaries(), subCacheByCid, now });
    const auxOpen = isAuxPanelOpen();
    const activeTabId = auxOpen ? getActiveSubagentTabId() : '';
    return { auxOpen, activeTabId, ...lifecycle.classify(all, { auxOpen, activeTabId, now }) };
  }

  function syncTurnAdvanceRetirement(runningArg) {
    const running = runningArg !== undefined ? runningArg : isComposerRunning();
    if (prevMainRunning === null) {
      prevMainRunning = running;
      return;
    }
    const justStarted = !prevMainRunning && running;
    prevMainRunning = running;
    if (justStarted) {
      const st = getClassified();
      lifecycle.markManySeen(st.all, { excludeId: st.auxOpen ? st.activeTabId : '' });
    }
  }

  function refreshAfterRetire() {
    const next = getClassified();
    if (!next.shouldShowMainPill) closeMenu();
    else {
      const pill = document.getElementById(MAIN_SUBAGENT_PILL_ID);
      if (pill) renderOpenMenu(pill, next);
    }
    syncMainEntry();
  }

  function ensureMenuEl() {
    if (menuEl?.isConnected) return menuEl;
    menuEl = document.getElementById(SUBAGENT_MENU_ID);
    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.id = SUBAGENT_MENU_ID;
      markOwn(menuEl);
      menuEl.setAttribute('data-ag-i18n-ignore', '1');
      menuEl.addEventListener('click', (e) => {
        if (e.target?.closest?.('[data-agy-sub-clear-done="1"]')) {
          e.stopPropagation();
          const st = getClassified();
          lifecycle.markManySeen(st.unreadDone, { excludeId: st.auxOpen ? st.activeTabId : '' });
          refreshAfterRetire();
          return;
        }
        const dis = e.target?.closest?.('button[data-agy-dismiss-sub]');
        if (dis) {
          e.stopPropagation();
          const target = getClassified().all.find((c) => c.id === dis.getAttribute('data-agy-dismiss-sub'));
          if (target) lifecycle.markSeen(target);
          refreshAfterRetire();
          return;
        }
        if (e.target?.closest?.('[data-agy-toggle-sub-history="1"]')) {
          e.stopPropagation();
          showHistory = !showHistory;
          const pill = document.getElementById(MAIN_SUBAGENT_PILL_ID);
          if (pill) renderOpenMenu(pill, getClassified());
          return;
        }
        const row = e.target?.closest?.('button[data-agy-open-sub]');
        if (!row) return;
        e.stopPropagation();
        const cid = row.getAttribute('data-agy-open-sub');
        const lbl = row.getAttribute('data-agy-sub-label') || '';
        closeMenu();
        if (cid) onOpenSubagent?.(cid, lbl);
      });
      document.body.appendChild(menuEl);
    } else {
      markOwn(menuEl);
    }
    return menuEl;
  }

  function renderOpenMenu(pill, st) {
    const el = ensureMenuEl();
    renderSubagentMenu(el, {
      active: st.active,
      unreadDone: st.unreadDone,
      history: st.history,
      auxOpen: st.auxOpen,
      activeTabId: st.activeTabId,
      showHistory,
    });
    el.setAttribute('data-open', '1');
    menuOpen = true;
    const r = pill.getBoundingClientRect();
    const mw = el.offsetWidth || 248;
    el.style.left = `${Math.round(Math.max(10, Math.min(r.left, window.innerWidth - mw - 12)))}px`;
    el.style.bottom = `${Math.round(Math.max(10, window.innerHeight - r.top + 8))}px`;
  }

  function handleDocClickOutside(e) {
    if (menuOpen && !menuEl?.contains(e.target) && !e.target?.closest?.(`#${MAIN_SUBAGENT_PILL_ID}`)) closeMenu();
  }

  function handleDocKey(e) {
    if (menuOpen && e.key === 'Escape') closeMenu();
  }

  function syncMainEntry(mainBoxArg = null, cidArg = undefined) {
    if (isDisposed() || !isEnabled()) {
      document.getElementById(MAIN_SUBAGENT_PILL_ID)?.remove();
      closeMenu();
      return;
    }
    const mainBox =
      mainBoxArg ||
      document.getElementById('antigravity.agentSidePanelInputBox') ||
      document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]');
    const leftGroup = mainBox?.querySelector('.agy-composer-footer')?.children?.[0];
    if (!leftGroup) {
      closeMenu();
      return;
    }

    const addBtn = leftGroup.querySelector(':scope > button:first-of-type');
    const hasNative = Array.from(leftGroup.children).some(
      (ch) =>
        ch !== addBtn &&
        !OWN_FOOTER_PILL_IDS.has(ch.id) &&
        ch.id !== 'agy-capsule-picker-host' &&
        !ch.hasAttribute('data-agy-picker-host') &&
        ch.getAttribute?.('data-agy-model-wrap') !== '1' &&
        ch.tagName !== 'INPUT' &&
        !ch.querySelector?.('button[data-deck-model-bubble="hidden"]') &&
        ch.getBoundingClientRect().width > 1
    );

    const state = getClassified(cidArg !== undefined ? cidArg : getActiveRouteCid());
    let pill = document.getElementById(MAIN_SUBAGENT_PILL_ID);
    if (hasNative || !state.shouldShowMainPill) {
      if (pill) {
        pill.remove();
        onLayoutChange?.();
      }
      closeMenu();
      return;
    }
    for (const ch of state.active) onPollActiveChild?.(ch.id);

    if (!pill) {
      pill = document.createElement('button');
      pill.id = MAIN_SUBAGENT_PILL_ID;
      pill.type = 'button';
      markOwn(pill);
      pill.setAttribute('data-no-drag', '');
      pill.setAttribute('data-ag-i18n-ignore', '1');
      pill.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getClassified();
        if (!latest.shouldShowMainPill) return closeMenu();
        if (latest.relevant.length === 1) {
          closeMenu();
          onOpenSubagent?.(latest.relevant[0].id, getSubagentLabel(latest.relevant[0]));
        } else if (menuOpen) {
          closeMenu();
        } else {
          showHistory = false;
          renderOpenMenu(pill, latest);
        }
      });
      pill.addEventListener('contextmenu', (e) => {
        const latest = getClassified();
        if (latest.all.length <= 1) return;
        e.preventDefault();
        e.stopPropagation();
        showHistory = latest.history.length > 0 && latest.relevant.length <= 1;
        renderOpenMenu(pill, latest);
      });
    } else {
      markOwn(pill);
    }

    if (pill.parentElement !== leftGroup) {
      leftGroup.appendChild(pill);
      onLayoutChange?.();
    }
    renderMainSubagentPill(pill, { ...state, historyCount: state.history.length });
    if (menuOpen && menuEl) renderOpenMenu(pill, state);
  }

  function removeDom() {
    closeMenu();
    try { menuEl?.remove(); } catch {}
    menuEl = null;
    document.getElementById(MAIN_SUBAGENT_PILL_ID)?.remove();
    document.getElementById(SUBAGENT_MENU_ID)?.remove();
  }

  return {
    syncTurnAdvanceRetirement,
    syncMainEntry,
    closeMenu,
    isMenuOpen: () => menuOpen,
    handleDocClickOutside,
    handleDocKey,
    removeDom,
    dispose() {
      resetReduxStoreCache();
      removeDom();
    },
  };
}
