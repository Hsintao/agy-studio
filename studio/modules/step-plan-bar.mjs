/**
 * Composer-Top Pinned Step Plan Bar (`#agy-step-plan-bar`):
 * - Single-observer MagaKernel citizen (`data-maga-own="1"` + `OWN_HOST_IDS`).
 * - Mirrors Remote PWA's docked `update_steps` progress bar onto Antigravity Desktop above the main composer.
 * - Pure DOM (`createElement` + `setLeafText` + `setAttr`), signature-gated, zero `innerHTML`.
 */
import { markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { getActiveRouteCid, isComposerRunning, isZhUi } from '../core/env.mjs';

export const STEP_PLAN_BAR_ID = 'agy-step-plan-bar';
const MAX_TRACKED_CIDS = 120;
const REFRESH_THROTTLE_MS = 800;

function setBounded(map, key, val, maxEntries = MAX_TRACKED_CIDS) {
  if (!key) return;
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  if (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function getMainBox() {
  if (typeof document === 'undefined') return null;
  return (
    document.getElementById('antigravity.agentSidePanelInputBox') ||
    document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]') ||
    null
  );
}

function isRowFlexParent(el) {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false;
  try {
    const cs = window.getComputedStyle(el);
    const disp = String(cs.display || '').toLowerCase();
    if (disp !== 'flex' && disp !== 'inline-flex') return false;
    return String(cs.flexDirection || '').toLowerCase().startsWith('row');
  } catch {
    return false;
  }
}

function readStepPlanChipSig() {
  if (typeof document === 'undefined') return '';
  const chips = document.querySelectorAll?.('button[data-testid="step-plan-chip"]');
  if (!chips || chips.length === 0) return '';
  const last = chips[chips.length - 1];
  const txt = String(last?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${chips.length}:${txt}`;
}

export function buildStepPlanSummary(rawPlan) {
  if (!rawPlan || typeof rawPlan !== 'object' || !Array.isArray(rawPlan.items) || rawPlan.items.length === 0) {
    return null;
  }
  const items = [];
  for (const s of rawPlan.items.slice(0, 24)) {
    if (!s || typeof s !== 'object') continue;
    const title = String(s.title || s.Title || s.description || s.text || '').trim().slice(0, 160);
    if (!title) continue;
    const status = String(s.status || s.Status || 'pending').trim().toLowerCase().slice(0, 24) || 'pending';
    items.push({ title, status });
  }
  if (items.length === 0) return null;

  const done = items.filter((x) => x.status === 'done').length;
  const inProgress = items.filter((x) => x.status === 'in_progress').length;
  const failed = items.filter((x) => x.status === 'failed').length;
  const skipped = items.filter((x) => x.status === 'skipped').length;
  const activeItem = items.find((x) => x.status === 'in_progress') || items.find((x) => x.status === 'pending') || null;
  const allDone = done + skipped === items.length && failed === 0;
  if (allDone && rawPlan.hasLaterUserTurn) {
    return null;
  }
  return {
    items,
    done,
    inProgress,
    failed,
    skipped,
    total: items.length,
    activeTitle: activeItem ? activeItem.title : '',
    allDone,
    signature: items.map((x) => `${x.status}:${x.title}`).join('|'),
  };
}

function statusIconFor(status) {
  switch (status) {
    case 'done':
      return '✓';
    case 'in_progress':
      return '●';
    case 'failed':
      return '✕';
    case 'skipped':
      return '–';
    default:
      return '○';
  }
}

export function createStepPlanBarRuntime({ studioPrefs } = {}) {
  let disposed = false;
  let barEl = null;
  let headEl = null;
  let pulseEl = null;
  let glyphEl = null;
  let tagEl = null;
  let headlineEl = null;
  let countEl = null;
  let chevEl = null;
  let dismissBtn = null;
  let progressFillEl = null;
  let bodyEl = null;
  let currentCid = '';
  let currentPlanSig = '';
  const expandedByCid = new Map();
  const dismissedSigByCid = new Map();
  const lastChipSigByCid = new Map();
  const lastRefreshAtByCid = new Map();

  function makeEl(tag, className, text = '') {
    const el = document.createElement(tag);
    markOwn(el);
    if (className) el.className = className;
    if (text) setLeafText(el, text);
    return el;
  }

  function ensureBarEl() {
    if (barEl && barEl.isConnected && headEl && bodyEl) return barEl;
    const existing = typeof document !== 'undefined' ? document.getElementById(STEP_PLAN_BAR_ID) : null;
    if (existing) {
      markOwn(existing);
      barEl = existing;
      headEl = existing.querySelector('.agy-spb-head');
      pulseEl = existing.querySelector('.agy-spb-pulse');
      glyphEl = existing.querySelector('.agy-spb-glyph');
      tagEl = existing.querySelector('.agy-spb-tag');
      headlineEl = existing.querySelector('.agy-spb-headline');
      countEl = existing.querySelector('.agy-spb-count');
      chevEl = existing.querySelector('.agy-spb-chev');
      dismissBtn = existing.querySelector('.agy-spb-dismiss');
      progressFillEl = existing.querySelector('.agy-spb-progress-fill');
      bodyEl = existing.querySelector('.agy-spb-body');
      if (
        headEl &&
        pulseEl &&
        glyphEl &&
        tagEl &&
        headlineEl &&
        countEl &&
        chevEl &&
        dismissBtn &&
        progressFillEl &&
        bodyEl
      ) {
        return barEl;
      }
    }

    barEl = existing || document.createElement('div');
    barEl.id = STEP_PLAN_BAR_ID;
    barEl.className = 'agy-step-plan-bar';
    markOwn(barEl);
    barEl.setAttribute('role', 'region');
    barEl.setAttribute('data-ag-i18n-ignore', '1');
    barEl.setAttribute('data-no-drag', '');
    barEl.replaceChildren();

    headEl = makeEl('div', 'agy-spb-head');
    headEl.setAttribute('role', 'button');
    headEl.setAttribute('tabindex', '0');
    headEl.setAttribute('aria-expanded', 'false');

    const toggleExpanded = () => {
      if (disposed || !currentCid) return;
      const curExpanded = headEl?.getAttribute('aria-expanded') === 'true';
      setBounded(expandedByCid, currentCid, !curExpanded);
      write(null, read(null));
    };

    headEl.addEventListener('click', () => toggleExpanded());
    headEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        toggleExpanded();
      }
    });

    const leftEl = makeEl('span', 'agy-spb-left');
    pulseEl = makeEl('span', 'agy-spb-pulse');
    pulseEl.setAttribute('aria-hidden', 'true');
    glyphEl = makeEl('span', 'agy-spb-glyph');
    glyphEl.setAttribute('aria-hidden', 'true');
    tagEl = makeEl('span', 'agy-spb-tag');
    headlineEl = makeEl('span', 'agy-spb-headline');
    leftEl.append(pulseEl, glyphEl, tagEl, headlineEl);

    const rightEl = makeEl('span', 'agy-spb-right');
    countEl = makeEl('span', 'agy-spb-count');
    chevEl = makeEl('span', 'agy-spb-chev');
    chevEl.setAttribute('aria-hidden', 'true');

    dismissBtn = makeEl('button', 'agy-spb-dismiss', '×');
    dismissBtn.type = 'button';
    dismissBtn.hidden = true;
    dismissBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (disposed || !currentCid || !currentPlanSig) return;
      setBounded(dismissedSigByCid, currentCid, currentPlanSig);
      write(null, read(null));
    });
    rightEl.append(countEl, chevEl, dismissBtn);

    const progressEl = makeEl('span', 'agy-spb-progress');
    progressEl.setAttribute('aria-hidden', 'true');
    progressFillEl = makeEl('span', 'agy-spb-progress-fill');
    progressEl.appendChild(progressFillEl);

    headEl.append(leftEl, rightEl, progressEl);

    bodyEl = makeEl('div', 'agy-spb-body');
    bodyEl.hidden = true;

    barEl.append(headEl, bodyEl);
    return barEl;
  }

  function mountBarNearBox(bar, mainBox) {
    const parent = mainBox.parentElement;
    const useParent =
      parent &&
      parent !== document.documentElement &&
      !isRowFlexParent(parent);
    setAttr(bar, 'data-agy-mount', useParent ? 'outside' : 'inside');
    if (useParent) {
      const lineageBar = typeof document !== 'undefined' ? document.getElementById('agy-handoff-lineage-bar') : null;
      const anchor = lineageBar && lineageBar.parentElement === parent ? lineageBar : mainBox;
      if (bar.parentElement !== parent || bar.nextElementSibling !== anchor) {
        parent.insertBefore(bar, anchor);
      }
    } else if (bar.parentElement !== mainBox || bar !== mainBox.firstElementChild) {
      mainBox.insertBefore(bar, mainBox.firstChild);
    }
  }

  function read(snapshot = null) {
    if (disposed) return null;
    const cid = snapshot ? snapshot.cid : getActiveRouteCid();
    const isZh = snapshot ? snapshot.isZh : isZhUi();
    const mainBox = snapshot ? snapshot.mainBox : getMainBox();
    const metrics = snapshot ? snapshot.metrics : (typeof window !== 'undefined' ? window.__ag_last_metrics || null : null);
    const isRunning = snapshot ? snapshot.isRunning : isComposerRunning();
    const now = snapshot ? snapshot.now : Date.now();
    const enabled = studioPrefs?.get?.()?.stepPlanDockEnabled !== false;
    const chipSig = enabled && cid && isRunning ? readStepPlanChipSig() : '';
    return { cid, isZh, mainBox, metrics, isRunning, now, enabled, chipSig };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed || typeof document === 'undefined') return false;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return false;

    const { cid, isZh, mainBox, metrics, isRunning, now, enabled, chipSig } = plan;

    if (enabled && cid && isRunning && chipSig) {
      const prevChipSig = lastChipSigByCid.get(cid) || '';
      if (prevChipSig !== chipSig) {
        setBounded(lastChipSigByCid, cid, chipSig);
        const lastReqAt = lastRefreshAtByCid.get(cid) || 0;
        if (now - lastReqAt >= REFRESH_THROTTLE_MS && typeof window !== 'undefined' && typeof window.__agRequestMetrics === 'function') {
          setBounded(lastRefreshAtByCid, cid, now);
          try {
            window.__agRequestMetrics(cid);
          } catch {}
        }
      }
    }

    const rawPlan = cid && metrics && metrics.cascadeId === cid ? metrics.latestStepPlan : null;
    const summary = enabled && mainBox ? buildStepPlanSummary(rawPlan) : null;
    const dismissedSig = cid ? dismissedSigByCid.get(cid) || '' : '';
    const visible = Boolean(summary && !(summary.allDone && dismissedSig === summary.signature));

    if (!visible) {
      const existing = barEl || document.getElementById(STEP_PLAN_BAR_ID);
      if (existing && !existing.hidden) existing.hidden = true;
      currentCid = cid || '';
      currentPlanSig = '';
      return false;
    }

    currentCid = cid;
    currentPlanSig = summary.signature;

    const userPref = expandedByCid.get(cid);
    const expanded = userPref !== undefined ? Boolean(userPref) : !summary.allDone;
    const langTag = isZh ? 'zh' : 'en';
    const nextSig = `${cid}|${langTag}|${expanded ? 1 : 0}|${summary.allDone ? 1 : 0}|${summary.signature}`;

    const bar = ensureBarEl();
    mountBarNearBox(bar, mainBox);
    if (bar.hidden) bar.hidden = false;

    if (bar.getAttribute('data-sig') === nextSig) {
      return false;
    }

    setAttr(bar, 'data-sig', nextSig);
    setAttr(bar, 'data-expanded', expanded ? '1' : '0');
    setAttr(bar, 'aria-label', isZh ? '步骤计划' : 'Step Plan');

    const pct = Math.max(0, Math.min(100, Math.round(((summary.done + summary.skipped) / Math.max(1, summary.total)) * 100)));
    const tone = summary.failed > 0 ? 'danger' : summary.allDone ? 'ok' : summary.inProgress > 0 ? 'info' : 'neutral';
    const headline = summary.inProgress > 0 && summary.activeTitle
      ? summary.activeTitle
      : summary.allDone
        ? isZh
          ? '执行步骤已全部完成'
          : 'All steps completed'
        : summary.activeTitle
          ? isZh
            ? `待执行：${summary.activeTitle}`
            : `Up next: ${summary.activeTitle}`
          : isZh
            ? '步骤计划'
            : 'Step Plan';

    setAttr(headEl, 'aria-expanded', expanded ? 'true' : 'false');
    const showPulse = summary.inProgress > 0;
    pulseEl.hidden = !showPulse;
    glyphEl.hidden = showPulse;
    if (!showPulse) {
      setAttr(glyphEl, 'data-tone', tone);
      setLeafText(glyphEl, summary.allDone ? '✓' : summary.failed > 0 ? '!' : '☰');
    }
    setLeafText(tagEl, isZh ? '步骤计划' : 'Step Plan');
    setLeafText(headlineEl, headline);
    if (headlineEl.title !== headline) headlineEl.title = headline;

    setAttr(countEl, 'data-tone', tone);
    setLeafText(countEl, `${summary.done}/${summary.total}`);
    setLeafText(chevEl, expanded ? '▾' : '▸');

    const canDismiss = Boolean(summary.allDone);
    dismissBtn.hidden = !canDismiss;
    if (canDismiss) {
      const dismissLabel = isZh ? '关闭已完成计划' : 'Dismiss completed plan';
      if (dismissBtn.title !== dismissLabel) dismissBtn.title = dismissLabel;
      setAttr(dismissBtn, 'aria-label', dismissLabel);
    }

    setAttr(progressFillEl, 'data-tone', tone);
    progressFillEl.style.width = `${pct}%`;

    bodyEl.hidden = !expanded;
    if (expanded) {
      const rows = [];
      for (let i = 0; i < summary.items.length; i += 1) {
        const item = summary.items[i];
        const row = makeEl('div', 'agy-spb-item');
        setAttr(row, 'data-status', item.status);
        const iconEl = makeEl('span', 'agy-spb-icon', statusIconFor(item.status));
        iconEl.setAttribute('aria-hidden', 'true');
        const textEl = makeEl('span', 'agy-spb-text', item.title);
        row.append(iconEl, textEl);
        rows.push(row);
      }
      bodyEl.replaceChildren(...rows);
    } else if (bodyEl.childNodes.length > 0) {
      bodyEl.replaceChildren();
    }
    return true;
  }

  function sync() {
    if (disposed) return false;
    return write(null, read(null));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    expandedByCid.clear();
    dismissedSigByCid.clear();
    lastChipSigByCid.clear();
    lastRefreshAtByCid.clear();
    if (typeof document !== 'undefined') {
      (barEl || document.getElementById(STEP_PLAN_BAR_ID))?.remove();
    }
    barEl = null;
    headEl = null;
    pulseEl = null;
    glyphEl = null;
    tagEl = null;
    headlineEl = null;
    countEl = null;
    chevEl = null;
    dismissBtn = null;
    progressFillEl = null;
    bodyEl = null;
    currentCid = '';
    currentPlanSig = '';
  }

  return {
    topics: ['metrics', 'composer', 'route', 'prefs', 'stream'],
    read,
    write,
    sync,
    dispose,
  };
}
