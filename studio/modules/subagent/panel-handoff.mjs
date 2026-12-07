/**
 * Overview <-> Auxiliary Side-Panel Choreography, Mutual Exclusion & 50/50 Split Pre-Arming.
 */
import { getActiveRouteCid } from '../../core/env.mjs';

export const SUBAGENT_NODE_SEL = '[data-testid="subagent-node"]';
const getAuxBtn = () => document.querySelector('button[data-testid="toggle-aux-sidebar"]');
const getOvBtn = () => document.querySelector('button[data-testid="toggle-overview-panel"]');

export function isAuxPanelOpen() {
  const btn = getAuxBtn();
  if (btn) return btn.getAttribute('aria-expanded') === 'true';
  const aux = document.querySelector('[data-testid="aux-pane-split"]')?.children?.[2];
  return Boolean(aux && aux.getBoundingClientRect().width > 40);
}

export const isOverviewOpen = () => getOvBtn()?.getAttribute('aria-pressed') === 'true';

export function getActiveSubagentTabId() {
  try {
    const m = (new URLSearchParams(location.search).get('tab') || '').match(/^subagent_convo__(.+)$/);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

export function extractSubagentNodeCascadeId(node) {
  if (!node) return '';
  const direct = String(node.getAttribute?.('data-cascade-id') || '').trim();
  if (direct) return direct;
  try {
    const fk = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
    let f = fk ? node[fk] : null;
    for (let i = 0; i < 6 && f; i += 1, f = f.return) {
      const p = f.memoizedProps || {};
      const raw = p.conversationId || p.cascadeId || p.id;
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    }
  } catch {}
  return '';
}

export function findNativeSubagentNode(subId, label) {
  const nodes = document.querySelectorAll(SUBAGENT_NODE_SEL);
  for (const n of nodes) {
    if (extractSubagentNodeCascadeId(n) === subId) return n;
  }
  if (label) {
    const lower = label.toLowerCase();
    for (const n of nodes) {
      const txt = (n.textContent || '').trim().toLowerCase();
      if (txt === lower || txt.includes(`(${lower})`)) return n;
    }
  }
  return null;
}

export function pushSubagentTab(subId) {
  try {
    const url = new URL(location.href);
    url.searchParams.set('tab', `subagent_convo__${subId}`);
    history.pushState(history.state, '', url.pathname + url.search + url.hash);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  } catch {}
}

export function createPanelHandoffController({ studioPrefs, isDisposed, closeMenu, onAfterPanelSync }) {
  let prevAuxOpen = null;
  let prevOvOpen = null;
  let mutualGuardUntil = 0;
  let restoreCid = '';
  let holdRes = '0px';
  let holdGut = '0px';
  const autoOpenedCids = new Set();

  const activeTimers = new Set();
  const handoffTimers = new Set();
  const autoFollowTimers = new Set();
  const activeRafs = new Set();
  let replaying = false;
  let bootedPreArm = false;
  let preArmTimer = 0;
  let subSwitchTimer = 0;
  let af = { cid: '', vp: null, detached: false, lastClickTs: 0, cleanup: null };

  const isDrawerOpen = () => Boolean(document.documentElement?.hasAttribute?.('data-agy-maga-settings-open'));
  const routeKey = () => getActiveRouteCid() || '__current__';
  const resetHold = () => {
    restoreCid = '';
    holdRes = '0px';
    holdGut = '0px';
  };

  function reducedMotion() {
    const ml = studioPrefs?.get?.()?.motionLevel || document.documentElement?.getAttribute?.('data-agy-motion');
    if (ml === 'reduced' || ml === 'off') return true;
    try {
      return Boolean(window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  }

  function trackTimeout(fn, ms, pool = activeTimers) {
    const id = setTimeout(() => {
      pool.delete(id);
      if (!isDisposed()) fn();
    }, ms);
    pool.add(id);
    return id;
  }

  function trackRaf(fn) {
    const id = requestAnimationFrame(() => {
      activeRafs.delete(id);
      if (!isDisposed()) fn();
    });
    activeRafs.add(id);
    return id;
  }

  const clearPool = (pool) => {
    for (const id of pool) clearTimeout(id);
    pool.clear();
  };

  function unbindAf() {
    try { af.cleanup?.(); } catch {}
    af.vp = null;
    af.cleanup = null;
  }

  function isScrollBtnVisible(btn) {
    if (!btn?.isConnected || btn.getAttribute?.('aria-hidden') === 'true') return false;
    if (btn.classList?.contains?.('opacity-0') || btn.classList?.contains?.('pointer-events-none')) return false;
    try {
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(btn) : null;
      if (cs && (cs.opacity === '0' || cs.pointerEvents === 'none' || cs.display === 'none')) return false;
    } catch {}
    return true;
  }

  function reattachAf() {
    af.detached = false;
    af.lastClickTs = 0;
  }

  function bindAfViewport(conv, cid) {
    const vp = conv?.querySelector?.('[data-testid="autoscroll-viewport"]') || null;
    if (!vp) {
      unbindAf();
      return null;
    }
    if (af.vp === vp && af.cid === cid) return vp;
    unbindAf();
    const isNew = af.cid !== cid;
    af.cid = cid;
    af.vp = vp;
    if (isNew) reattachAf();

    const host = vp.closest?.('[data-autoscroll-overlay-host]') || conv;
    let lastTop = vp.scrollTop || 0;
    const listeners = [
      [vp, 'wheel', (e) => { if (Number(e?.deltaY || 0) < 0) af.detached = true; }, { passive: true }],
      [vp, 'pointerdown', (e) => { if (e?.target?.closest?.('.agy-scroll-bottom')) reattachAf(); else if (e?.target === vp) af.detached = true; }, { passive: true }],
      [vp, 'keydown', (e) => {
        if (e?.key === 'PageUp' || e?.key === 'ArrowUp' || e?.key === 'Home') af.detached = true;
        else if (e?.key === 'End') reattachAf();
      }, { passive: true }],
      [vp, 'scroll', () => {
        const top = vp.scrollTop || 0;
        const dist = Math.max(0, (vp.scrollHeight || 0) - (vp.clientHeight || 0) - top);
        if (dist <= 28) {
          if (af.detached) reattachAf();
        } else if (top < lastTop - 4) {
          af.detached = true;
        }
        lastTop = top;
      }, { passive: true }],
      [host, 'click', (e) => { if (!replaying && e?.target?.closest?.('.agy-scroll-bottom')) reattachAf(); }, true],
    ];
    for (const [t, ev, fn, opt] of listeners) t?.addEventListener?.(ev, fn, opt);
    af.cleanup = () => {
      for (const [t, ev, fn, opt] of listeners) t?.removeEventListener?.(ev, fn, opt);
    };
    return vp;
  }

  function syncSubagentAutoFollow({ forceReset = false } = {}) {
    if (isDisposed() || !isAuxPanelOpen()) {
      unbindAf();
      clearPool(autoFollowTimers);
      return false;
    }
    const conv = document.querySelector('[data-testid="subagent-tab-conversation"]');
    const cid = conv?.getAttribute?.('data-cascade-id') || getActiveSubagentTabId();
    if (!conv || !cid) return false;
    if (forceReset) reattachAf();
    const vp = bindAfViewport(conv, cid);
    if (!vp || af.detached) return false;
    const btn = conv.querySelector('.agy-scroll-bottom');
    const now = Date.now();
    if (isScrollBtnVisible(btn) && now - af.lastClickTs >= 180) {
      af.lastClickTs = now;
      safeClick(btn);
      return true;
    }
    return false;
  }

  function settleAutoFollow(cid = '') {
    clearPool(autoFollowTimers);
    if (cid) {
      af.cid = cid;
      reattachAf();
    }
    trackRaf(() => syncSubagentAutoFollow());
    for (const ms of [140, 360, 580]) {
      trackTimeout(() => syncSubagentAutoFollow(), ms, autoFollowTimers);
    }
  }

  function setHoldCss(root, res, gut, attr) {
    if (!root) return;
    try {
      if (res === null) {
        if (typeof root.style?.removeProperty === 'function') {
          root.style.removeProperty('--agy-hold-ov-reserve');
          root.style.removeProperty('--agy-hold-ov-gutter');
        } else {
          root.style?.setProperty?.('--agy-hold-ov-reserve', '');
          root.style?.setProperty?.('--agy-hold-ov-gutter', '');
        }
        root.removeAttribute?.('data-agy-panel-handoff');
      } else {
        root.style?.setProperty?.('--agy-hold-ov-reserve', res);
        root.style?.setProperty?.('--agy-hold-ov-gutter', gut);
        if (attr) root.setAttribute?.('data-agy-panel-handoff', attr);
      }
    } catch {}
  }

  function clearHandoffState() {
    clearPool(handoffTimers);
    setHoldCss(document.documentElement, null);
  }

  function safeClick(el) {
    if (!el || typeof el.click !== 'function') return;
    replaying = true;
    try { el.click(); } finally { replaying = false; }
  }

  function getOverviewContextInfo() {
    const host = document.querySelector('[data-testid="overview-panel-host"]');
    if (!host) return null;
    const fk = Object.keys(host).find((k) => k.startsWith('__reactFiber$'));
    let f = fk ? host[fk] : null;
    for (let i = 0; i < 14 && f; i++, f = f.return) {
      const v = f.memoizedProps?.value;
      if (v && typeof v === 'object' && 'breakpoint' in v && 'presentation' in v) {
        return {
          breakpoint: v.breakpoint,
          presentation: v.presentation,
          cascadeId: v.cascadeId,
          hydrated: v.hydrated !== false,
        };
      }
    }
    return null;
  }

  function getAuxSplitFiberInfo() {
    const split = document.querySelector('[data-testid="aux-pane-split"]');
    if (!split) return null;
    const fk = Object.keys(split).find((k) => k.startsWith('__reactFiber$'));
    let f = fk ? split[fk] : null;
    let onResize = null;
    let unit = '%';
    let hasUnit = false;
    let sideW = null;
    let baseW = null;
    for (let i = 0; i < 16 && f; i++, f = f.return) {
      const p = f.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      if (!onResize && typeof p.onResize === 'function') onResize = p.onResize;
      if (!hasUnit && typeof p.auxPaneWidthUnit === 'string' && p.auxPaneWidthUnit) {
        unit = p.auxPaneWidthUnit;
        hasUnit = true;
      } else if (!hasUnit && typeof p.baseSizing?.unit === 'string' && p.baseSizing.unit) {
        unit = p.baseSizing.unit;
      }
      if (sideW === null && typeof p.sidePanelWidth === 'number' && Number.isFinite(p.sidePanelWidth)) sideW = p.sidePanelWidth;
      if (baseW === null && typeof p.baseSizing?.size === 'number' && Number.isFinite(p.baseSizing.size) && p.baseSizing.size > 0) baseW = p.baseSizing.size;
    }
    const curW = sideW !== null ? sideW : baseW;
    const targetW = unit === '%' ? 50 : Math.round((split.getBoundingClientRect?.().width || 0) / 2) || 480;
    return { split, onResize, targetW, needsResize: typeof onResize === 'function' && (curW === null || Math.abs(curW - targetW) >= 0.5) };
  }

  function preArmAuxEqualWidth() {
    const info = getAuxSplitFiberInfo();
    if (!info?.needsResize || isAuxPanelOpen() || info.split.hasAttribute('data-split-transition')) return false;
    try {
      info.onResize(info.targetW);
      return true;
    } catch {
      return false;
    }
  }

  function schedulePreArmAfterClose() {
    if (preArmTimer) {
      clearTimeout(preArmTimer);
      activeTimers.delete(preArmTimer);
    }
    preArmTimer = trackTimeout(() => {
      preArmTimer = 0;
      const split = document.querySelector('[data-testid="aux-pane-split"]');
      if (!isAuxPanelOpen() && !split?.hasAttribute('data-split-transition')) preArmAuxEqualWidth();
    }, 560);
  }

  function readHostOvHold() {
    const host = document.querySelector('[data-testid="overview-panel-host"]');
    if (!host) return { reserve: '0px', gutter: '0px' };
    let cs = null;
    try { cs = typeof getComputedStyle === 'function' ? getComputedStyle(host) : null; } catch {}
    const readVar = (name) => (host.style?.getPropertyValue?.(name) || cs?.getPropertyValue?.(name) || '').trim() || '0px';
    return { reserve: readVar('--overview-panel-reserve'), gutter: readVar('--overview-panel-gutter-reserve') };
  }

  function armAuxToOvHold(allowFallback = false) {
    if (reducedMotion()) return false;
    let res = holdRes || '0px';
    let gut = holdGut || '0px';
    if (res === '0px' && gut === '0px' && allowFallback) {
      const splitW = document.querySelector('[data-testid="aux-pane-split"]')?.getBoundingClientRect?.().width || window?.innerWidth || 0;
      if (splitW >= 960) gut = '336px';
    }
    if (res === '0px' && gut === '0px') return false;
    setHoldCss(document.documentElement, res, gut, 'aux-to-ov-closing');
    return true;
  }

  function runOverviewToAuxHandoff(openAction) {
    clearPool(handoffTimers);
    const root = document.documentElement;
    const { reserve, gutter } = readHostOvHold();
    holdRes = reserve;
    holdGut = gutter;
    setHoldCss(root, reserve, gutter, 'ov-to-aux-closing');

    mutualGuardUntil = Date.now() + 750;
    const ovBtn = getOvBtn();
    if (ovBtn && isOverviewOpen()) {
      restoreCid = routeKey();
      safeClick(ovBtn);
      prevOvOpen = false;
    }
    preArmAuxEqualWidth();

    const reduced = reducedMotion();
    trackTimeout(() => {
      root?.setAttribute?.('data-agy-panel-handoff', 'ov-to-aux-opening');
      openAction?.();
    }, reduced ? 0 : 120, handoffTimers);
    trackTimeout(clearHandoffState, reduced ? 60 : 640, handoffTimers);
  }

  function scheduleOverviewReplay({ routeCheck = '', held = false, clearRestoreOnFirst = false } = {}) {
    let sentAt = 0;
    const okRoute = () => !routeCheck || routeKey() === routeCheck;
    const clickOv = () => {
      const ob = getOvBtn();
      if (!ob || ob.disabled || isOverviewOpen()) return false;
      sentAt = Date.now();
      safeClick(ob);
      prevOvOpen = isOverviewOpen();
      return true;
    };
    trackTimeout(() => {
      if ((!routeCheck || !isAuxPanelOpen()) && okRoute()) {
        clickOv();
        if (clearRestoreOnFirst && isOverviewOpen()) restoreCid = '';
      }
    }, reducedMotion() ? 0 : 240, handoffTimers);
    trackTimeout(() => {
      const canRetry = !sentAt || Date.now() - sentAt >= 200;
      if (canRetry && !isAuxPanelOpen() && okRoute() && !isOverviewOpen()) clickOv();
      resetHold();
      if (held) clearHandoffState();
    }, 540, handoffTimers);
  }

  function scheduleOverviewRestoreIfNeeded() {
    if (isDrawerOpen() || !restoreCid) return false;
    const rk = routeKey();
    if (restoreCid !== rk || isOverviewOpen()) {
      resetHold();
      return false;
    }
    mutualGuardUntil = Date.now() + 750;
    clearPool(handoffTimers);
    scheduleOverviewReplay({ routeCheck: rk, held: armAuxToOvHold(false), clearRestoreOnFirst: true });
    return true;
  }

  function ensureDefaultOverviewOpen({ ignoreGuard = false } = {}) {
    if (isDrawerOpen()) return;
    const cid = getActiveRouteCid();
    if (!cid || autoOpenedCids.has(cid) || isAuxPanelOpen()) return;
    if (!ignoreGuard && Date.now() < mutualGuardUntil) return;
    if (handoffTimers.size > 0 || document.documentElement?.hasAttribute?.('data-agy-panel-handoff')) return;
    if (document.querySelector('[data-testid="aux-pane-split"][data-split-transition]')) return;
    const ovBtn = getOvBtn();
    if (!ovBtn || ovBtn.disabled) return;
    const ctx = getOverviewContextInfo();
    if (ctx && ((ctx.cascadeId && ctx.cascadeId !== cid) || !ctx.hydrated || ctx.presentation === 'dropdown' || ctx.breakpoint === 'small')) return;
    autoOpenedCids.add(cid);
    if (!isOverviewOpen()) {
      safeClick(ovBtn);
      prevOvOpen = isOverviewOpen();
    }
  }

  function enforcePanelMutualExclusion() {
    const auxOpen = isAuxPanelOpen();
    const ovOpen = isOverviewOpen();
    const now = Date.now();
    if (prevAuxOpen === null || prevOvOpen === null) {
      prevAuxOpen = auxOpen;
      prevOvOpen = ovOpen;
      if (!auxOpen && !bootedPreArm) {
        bootedPreArm = true;
        preArmAuxEqualWidth();
      }
      return;
    }
    const auxOpened = !prevAuxOpen && auxOpen;
    const auxClosed = prevAuxOpen && !auxOpen;
    const ovClosed = prevOvOpen && !ovOpen;
    const ovOpened = !prevOvOpen && ovOpen;
    prevAuxOpen = auxOpen;
    prevOvOpen = ovOpen;

    if (isDrawerOpen()) return;
    if (ovClosed && now >= mutualGuardUntil && !restoreCid) {
      const cid = getActiveRouteCid();
      if (cid) autoOpenedCids.add(cid);
    }
    if (auxClosed) {
      schedulePreArmAfterClose();
      if (!scheduleOverviewRestoreIfNeeded()) {
        const cid = getActiveRouteCid();
        if (cid && !autoOpenedCids.has(cid)) {
          const delay = reducedMotion() ? 0 : 280;
          mutualGuardUntil = Math.max(mutualGuardUntil, now + delay);
          trackTimeout(() => ensureDefaultOverviewOpen({ ignoreGuard: true }), delay);
        }
      }
    }
    if (now < mutualGuardUntil) return;

    if (auxOpened) {
      if (document.documentElement?.getAttribute?.('data-agy-panel-handoff') === 'aux-to-ov-closing') clearHandoffState();
      if (ovOpen) {
        mutualGuardUntil = now + 500;
        const { reserve, gutter } = readHostOvHold();
        holdRes = reserve;
        holdGut = gutter;
        const ovBtn = getOvBtn();
        if (ovBtn) {
          restoreCid = routeKey();
          safeClick(ovBtn);
          prevOvOpen = false;
        }
      }
    } else if (ovOpened && auxOpen) {
      mutualGuardUntil = now + 500;
      const auxBtn = getAuxBtn();
      if (auxBtn) {
        safeClick(auxBtn);
        prevAuxOpen = false;
      }
    }
  }

  function pulseSubagentSwitch() {
    const conv = document.querySelector('[data-testid="subagent-tab-conversation"]');
    if (!conv) return;
    conv.removeAttribute('data-agy-sub-switching');
    try { void conv.offsetWidth; } catch {}
    conv.setAttribute('data-agy-sub-switching', '1');
    if (subSwitchTimer) {
      clearTimeout(subSwitchTimer);
      activeTimers.delete(subSwitchTimer);
    }
    subSwitchTimer = trackTimeout(() => {
      subSwitchTimer = 0;
      conv.removeAttribute?.('data-agy-sub-switching');
    }, 200);
  }

  function openTargetTab(subId, label, { toggleAuxIfClosed = false } = {}) {
    const node = findNativeSubagentNode(subId, label);
    if (node) safeClick(node);
    else {
      pushSubagentTab(subId);
      if (toggleAuxIfClosed && !isAuxPanelOpen()) safeClick(getAuxBtn());
    }
    if (!toggleAuxIfClosed) pulseSubagentSwitch();
    trackRaf(() => {
      if (toggleAuxIfClosed && !isAuxPanelOpen()) safeClick(getAuxBtn());
      if (getActiveSubagentTabId() !== subId) pushSubagentTab(subId);
      if (toggleAuxIfClosed) prevAuxOpen = isAuxPanelOpen();
      settleAutoFollow(subId);
      onAfterPanelSync?.();
    });
  }

  function openOrToggleSubagentSidePanel(subId, { label = '', allowToggleClose = true } = {}) {
    if (!subId) return;
    const auxOpen = isAuxPanelOpen();
    if (allowToggleClose && auxOpen && getActiveSubagentTabId() === subId) {
      clearHandoffState();
      const auxBtn = getAuxBtn();
      if (auxBtn) {
        safeClick(auxBtn);
        trackRaf(() => {
          enforcePanelMutualExclusion();
          onAfterPanelSync?.();
        });
      }
      return;
    }
    if (auxOpen) return openTargetTab(subId, label);
    if (isOverviewOpen()) return runOverviewToAuxHandoff(() => openTargetTab(subId, label, { toggleAuxIfClosed: true }));
    clearHandoffState();
    if (preArmAuxEqualWidth()) {
      trackRaf(() => trackRaf(() => openTargetTab(subId, label, { toggleAuxIfClosed: true })));
    } else {
      openTargetTab(subId, label, { toggleAuxIfClosed: true });
    }
  }

  function handleToggleClick(e) {
    if (replaying) return true;
    const auxBtn = e.target?.closest?.('button[data-testid="toggle-aux-sidebar"]');
    const ovBtn = e.target?.closest?.('button[data-testid="toggle-overview-panel"]');
    const ignoreSubCtrl = Boolean(e.target?.closest?.('[data-testid="subagent-expand"], button[aria-label*="Stop" i]'));
    const subNode = ignoreSubCtrl ? null : e.target?.closest?.(SUBAGENT_NODE_SEL);

    if (ovBtn && isAuxPanelOpen() && !isOverviewOpen()) {
      e.preventDefault?.();
      e.stopPropagation?.();
      closeMenu?.();
      restoreCid = '';
      clearHandoffState();
      const held = armAuxToOvHold(true);
      mutualGuardUntil = Date.now() + 750;
      const a = getAuxBtn();
      if (a) {
        safeClick(a);
        prevAuxOpen = false;
      }
      scheduleOverviewReplay({ held });
      return true;
    }
    if (ovBtn && isOverviewOpen()) {
      const cid = getActiveRouteCid();
      if (cid) autoOpenedCids.add(cid);
      resetHold();
      clearPool(handoffTimers);
    }
    if ((auxBtn || subNode) && isOverviewOpen() && !isAuxPanelOpen()) {
      const targetBtn = auxBtn || subNode;
      const targetCid = subNode ? extractSubagentNodeCascadeId(subNode) : '';
      e.preventDefault?.();
      e.stopPropagation?.();
      closeMenu?.();
      runOverviewToAuxHandoff(() => {
        if (targetBtn && targetBtn.isConnected !== false) {
          safeClick(targetBtn);
          settleAutoFollow(targetCid);
        } else if (targetCid) {
          openTargetTab(targetCid, '', { toggleAuxIfClosed: true });
        }
      });
      return true;
    }
    if (auxBtn || ovBtn || subNode) {
      const targetCid = subNode ? extractSubagentNodeCascadeId(subNode) : '';
      trackRaf(() => {
        enforcePanelMutualExclusion();
        if (subNode) settleAutoFollow(targetCid);
        onAfterPanelSync?.();
      });
    }
    return false;
  }

  function dispose() {
    resetHold();
    autoOpenedCids.clear();
    clearHandoffState();
    clearPool(autoFollowTimers);
    unbindAf();
    af = { cid: '', vp: null, detached: false, lastClickTs: 0, cleanup: null };
    clearPool(activeTimers);
    for (const id of activeRafs) cancelAnimationFrame(id);
    activeRafs.clear();
    preArmTimer = 0;
    subSwitchTimer = 0;
  }

  return {
    enforcePanelMutualExclusion,
    ensureDefaultOverviewOpen,
    openOrToggleSubagentSidePanel,
    syncSubagentAutoFollow,
    handleToggleClick,
    dispose,
  };
}
