/**
 * Composer-Top Pinned Step Plan Bar (`#agy-step-plan-bar`):
 * - Single-observer MagaKernel citizen (`data-maga-own="1"` + `OWN_HOST_IDS`).
 * - Renders a single deduplicated, desktop-monochrome `update_steps` drawer docked
 *   seamlessly onto the composer top edge while hiding the duplicate inline native card.
 * - Pure DOM (`createElement` / `createElementNS` + `setLeafText` + `setAttr`), zero `innerHTML`.
 */
import { isRowFlexParent, markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { getActiveRouteCid, isZhUi } from '../core/env.mjs';

export const STEP_PLAN_BAR_ID = 'agy-step-plan-bar';
const SVG_NS = 'http://www.w3.org/2000/svg';
const DOCKED_ATTR = 'data-agy-step-plan-docked';
const MAX_TRACKED_CIDS = 120;
const REFRESH_THROTTLE_MS = 350;

const STEP_SVG_SPECS = Object.freeze({
  done: Object.freeze({
    strokeWidth: '1.5',
    shapes: Object.freeze([
      Object.freeze(['circle', Object.freeze({ cx: '8', cy: '8', r: '5.75' })]),
      Object.freeze(['path', Object.freeze({ d: 'M5.6 8.15l1.6 1.6 3.25-3.4' })]),
    ]),
  }),
  in_progress: Object.freeze({
    strokeWidth: '1.5',
    shapes: Object.freeze([
      Object.freeze(['circle', Object.freeze({ cx: '5.5', cy: '5.5', r: '1.35', fill: 'currentColor', stroke: 'none', class: 'agy-spb-dot-1' })]),
      Object.freeze(['circle', Object.freeze({ cx: '10.5', cy: '5.5', r: '1.35', fill: 'currentColor', stroke: 'none', class: 'agy-spb-dot-2' })]),
      Object.freeze(['circle', Object.freeze({ cx: '10.5', cy: '10.5', r: '1.35', fill: 'currentColor', stroke: 'none', class: 'agy-spb-dot-3' })]),
      Object.freeze(['circle', Object.freeze({ cx: '5.5', cy: '10.5', r: '1.35', fill: 'currentColor', stroke: 'none', class: 'agy-spb-dot-4' })]),
    ]),
  }),
  pending: Object.freeze({
    strokeWidth: '1.5',
    shapes: Object.freeze([
      Object.freeze(['circle', Object.freeze({ cx: '8', cy: '8', r: '5.75' })]),
    ]),
  }),
  failed: Object.freeze({
    strokeWidth: '1.5',
    shapes: Object.freeze([
      Object.freeze(['circle', Object.freeze({ cx: '8', cy: '8', r: '5.75' })]),
      Object.freeze(['path', Object.freeze({ d: 'M6 6l4 4M10 6l-4 4' })]),
    ]),
  }),
  skipped: Object.freeze({
    strokeWidth: '1.5',
    shapes: Object.freeze([
      Object.freeze(['circle', Object.freeze({ cx: '8', cy: '8', r: '5.75' })]),
      Object.freeze(['path', Object.freeze({ d: 'M5.5 8h5' })]),
    ]),
  }),
  chevron: Object.freeze({
    strokeWidth: '1.6',
    shapes: Object.freeze([
      Object.freeze(['path', Object.freeze({ d: 'M4.5 6.25L8 9.75l3.5-3.5' })]),
    ]),
  }),
  close: Object.freeze({
    strokeWidth: '1.6',
    shapes: Object.freeze([
      Object.freeze(['path', Object.freeze({ d: 'M4.5 4.5l7 7M11.5 4.5l-7 7' })]),
    ]),
  }),
});

function setBounded(map, key, val, maxEntries = MAX_TRACKED_CIDS) {
  if (!key) return;
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  if (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function fnv1aHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function createStepSvg(
  kind,
  { size = 14, className = 'agy-spb-svg', doc = typeof document !== 'undefined' ? document : null } = {}
) {
  if (!doc || typeof doc.createElementNS !== 'function') return null;
  const norm = Object.prototype.hasOwnProperty.call(STEP_SVG_SPECS, kind) ? kind : 'pending';
  const spec = STEP_SVG_SPECS[norm];
  const svg = doc.createElementNS(SVG_NS, 'svg');
  if (className) svg.setAttribute('class', className);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', spec.strokeWidth);
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-agy-spb-icon', norm);
  markOwn(svg);
  for (const [tag, attrs] of spec.shapes) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [attr, val] of Object.entries(attrs)) {
      node.setAttribute(attr, val);
    }
    svg.appendChild(node);
  }
  return svg;
}

function renderStepSvgInto(container, kind, opts = {}) {
  if (!container) return false;
  const norm = Object.prototype.hasOwnProperty.call(STEP_SVG_SPECS, kind) ? kind : 'pending';
  const size = opts.size ?? 14;
  const key = `${norm}:${size}`;
  if (
    container.getAttribute?.('data-icon-key') === key &&
    container.firstElementChild?.tagName?.toLowerCase() === 'svg'
  ) {
    return false;
  }
  const doc = opts.doc || container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const svg = createStepSvg(norm, { ...opts, size, doc });
  if (!svg) return false;
  container.setAttribute?.('data-icon-key', key);
  container.replaceChildren(svg);
  return true;
}

function setNativePlanDocked(active) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  if (active) {
    if (root.getAttribute(DOCKED_ATTR) !== '1') {
      root.setAttribute(DOCKED_ATTR, '1');
    }
  } else if (root.hasAttribute(DOCKED_ATTR)) {
    root.removeAttribute(DOCKED_ATTR);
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

function readStepPlanDomSig(mainBox) {
  if (typeof document === 'undefined' || document.hidden || !mainBox) return '';
  const scope =
    mainBox.closest?.('[data-testid="conversation-view"]') ||
    mainBox.closest?.('[data-main-content-body]') ||
    document;
  const plans = scope.querySelectorAll?.('[data-testid="step-plan"]');
  const chips = scope.querySelectorAll?.('button[data-testid="step-plan-chip"]');
  const planCount = plans ? plans.length : 0;
  const chipCount = chips ? chips.length : 0;
  if (planCount === 0 && chipCount === 0) return '';

  let planSig = '';
  if (planCount > 0) {
    const lastPlan = plans[planCount - 1];
    const pTxt = String(lastPlan?.textContent || '').replace(/\s+/g, ' ').trim();
    const itemCount = lastPlan?.querySelectorAll?.('[data-testid="step-plan-item"], li')?.length || 0;
    planSig = `P${planCount}:${itemCount}:${pTxt.length}:${fnv1aHash(pTxt)}`;
  }

  let chipSig = '';
  if (chipCount > 0) {
    const lastChip = chips[chipCount - 1];
    const cTxt = String(lastChip?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    chipSig = `C${chipCount}:${cTxt}`;
  }

  return `${planSig}|${chipSig}`;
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
  const activeItem =
    items.find((x) => x.status === 'in_progress') ||
    items.find((x) => x.status === 'pending') ||
    items.find((x) => x.status === 'failed') ||
    null;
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

export function createStepPlanBarRuntime({ studioPrefs } = {}) {
  let disposed = false;
  let barEl = null;
  let headEl = null;
  let statusEl = null;
  let headlineEl = null;
  let countEl = null;
  let chevEl = null;
  let dismissBtn = null;
  let progressFillEl = null;
  let bodyEl = null;
  let currentCid = '';
  let currentStateKey = '';
  let currentPlanSig = '';
  const expandedByStateKey = new Map();
  const dismissedSigByCid = new Map();
  const lastDomSigByCid = new Map();
  const lastRefreshAtByCid = new Map();

  function makeEl(tag, className, text = '') {
    const el = document.createElement(tag);
    markOwn(el);
    if (className) el.className = className;
    if (text) setLeafText(el, text);
    return el;
  }

  function ensureBarEl() {
    if (barEl && barEl.isConnected && headEl && statusEl && bodyEl) return barEl;
    const existing = typeof document !== 'undefined' ? document.getElementById(STEP_PLAN_BAR_ID) : null;
    if (existing) {
      markOwn(existing);
      barEl = existing;
      headEl = existing.querySelector('.agy-spb-head');
      statusEl = existing.querySelector('.agy-spb-status');
      headlineEl = existing.querySelector('.agy-spb-headline');
      countEl = existing.querySelector('.agy-spb-count');
      chevEl = existing.querySelector('.agy-spb-chev');
      dismissBtn = existing.querySelector('.agy-spb-dismiss');
      progressFillEl = existing.querySelector('.agy-spb-progress-fill');
      bodyEl = existing.querySelector('.agy-spb-body');
      const chevHasSvg = chevEl?.firstElementChild?.tagName?.toLowerCase() === 'svg';
      if (headEl && statusEl && headlineEl && countEl && chevEl && chevHasSvg && dismissBtn && progressFillEl && bodyEl) {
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
      if (disposed || !currentCid || !currentStateKey) return;
      const curExpanded = headEl?.getAttribute('aria-expanded') === 'true';
      setBounded(expandedByStateKey, currentStateKey, !curExpanded);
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
    statusEl = makeEl('span', 'agy-spb-status');
    statusEl.setAttribute('aria-hidden', 'true');
    headlineEl = makeEl('span', 'agy-spb-headline');
    leftEl.append(statusEl, headlineEl);

    const rightEl = makeEl('span', 'agy-spb-right');
    countEl = makeEl('span', 'agy-spb-count');
    chevEl = makeEl('span', 'agy-spb-chev');
    chevEl.setAttribute('aria-hidden', 'true');
    const chevSvg = createStepSvg('chevron', {
      size: 12,
      className: 'agy-spb-chev-svg',
      doc: barEl.ownerDocument,
    });
    if (chevSvg) chevEl.appendChild(chevSvg);

    dismissBtn = makeEl('button', 'agy-spb-dismiss');
    dismissBtn.type = 'button';
    dismissBtn.hidden = true;
    const closeSvg = createStepSvg('close', {
      size: 12,
      className: 'agy-spb-close-svg',
      doc: barEl.ownerDocument,
    });
    if (closeSvg) dismissBtn.appendChild(closeSvg);
    else setLeafText(dismissBtn, '×');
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
      const lineageSameParent = Boolean(lineageBar && lineageBar.parentElement === parent);
      const lineageVisible = Boolean(lineageSameParent && !lineageBar.hidden);
      setAttr(bar, 'data-agy-stacked', lineageVisible ? '1' : '0');
      const anchor = lineageSameParent ? lineageBar : mainBox;
      if (bar.parentElement !== parent || bar.nextElementSibling !== anchor) {
        parent.insertBefore(bar, anchor);
      }
    } else {
      setAttr(bar, 'data-agy-stacked', '0');
      if (bar.parentElement !== mainBox || bar !== mainBox.firstElementChild) {
        mainBox.insertBefore(bar, mainBox.firstChild);
      }
    }
  }

  function read(snapshot = null) {
    if (disposed) return null;
    const cid = snapshot ? snapshot.cid : getActiveRouteCid();
    const isZh = snapshot ? snapshot.isZh : isZhUi();
    const mainBox = snapshot ? snapshot.mainBox : getMainBox();
    const metrics = snapshot ? snapshot.metrics : (typeof window !== 'undefined' ? window.__ag_last_metrics || null : null);
    const now = snapshot ? snapshot.now : Date.now();
    const enabled = studioPrefs?.get?.()?.stepPlanDockEnabled !== false;
    const domSig = enabled && cid && mainBox ? readStepPlanDomSig(mainBox) : '';
    return { cid, isZh, mainBox, metrics, now, enabled, domSig };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed || typeof document === 'undefined') return false;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return false;

    const { cid, isZh, mainBox, metrics, now, enabled, domSig } = plan;

    if (enabled && cid && domSig) {
      const prevDomSig = lastDomSigByCid.get(cid) || '';
      if (prevDomSig !== domSig) {
        setBounded(lastDomSigByCid, cid, domSig);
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
    const shouldHideNative = Boolean(enabled && mainBox && summary);
    setNativePlanDocked(shouldHideNative);

    const dismissedSig = cid ? dismissedSigByCid.get(cid) || '' : '';
    const visible = Boolean(summary && !(summary.allDone && dismissedSig === summary.signature));

    if (!visible) {
      const existing = barEl || document.getElementById(STEP_PLAN_BAR_ID);
      if (existing && !existing.hidden) existing.hidden = true;
      currentCid = cid || '';
      currentStateKey = '';
      currentPlanSig = '';
      return false;
    }

    const stateKey = `${cid}|${summary.allDone ? 'done' : 'active'}`;
    currentCid = cid;
    currentStateKey = stateKey;
    currentPlanSig = summary.signature;

    const userPref = expandedByStateKey.get(stateKey);
    const expanded = userPref !== undefined ? Boolean(userPref) : false;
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
    setAttr(bar, 'aria-label', isZh ? '步骤进度' : 'Steps');

    const pct = Math.max(0, Math.min(100, Math.round(((summary.done + summary.skipped) / Math.max(1, summary.total)) * 100)));
    const tone = summary.failed > 0 ? 'danger' : summary.allDone ? 'ok' : summary.inProgress > 0 ? 'info' : 'neutral';
    const headKind =
      summary.inProgress > 0
        ? 'in_progress'
        : summary.failed > 0
          ? 'failed'
          : summary.allDone
            ? 'done'
            : 'pending';

    let headline;
    if (expanded) {
      if (summary.failed > 0) headline = isZh ? '步骤执行异常' : 'Step failed';
      else if (summary.allDone) headline = isZh ? '已完成全部步骤' : 'All steps completed';
      else headline = isZh ? '步骤进度' : 'Steps';
    } else if (summary.allDone) {
      headline = isZh ? '已完成全部步骤' : 'All steps completed';
    } else if (summary.activeTitle) {
      headline = summary.activeTitle;
    } else if (summary.failed > 0) {
      headline = isZh ? '步骤执行异常' : 'Step failed';
    } else {
      headline = isZh ? '步骤进度' : 'Steps';
    }

    setAttr(headEl, 'aria-expanded', expanded ? 'true' : 'false');
    setAttr(bar, 'data-tone', tone);
    setAttr(statusEl, 'data-tone', tone);
    renderStepSvgInto(statusEl, headKind, {
      size: 14,
      className: 'agy-spb-svg',
      doc: bar.ownerDocument,
    });

    setLeafText(headlineEl, headline);
    if (headlineEl.title !== headline) headlineEl.title = headline;

    setAttr(countEl, 'data-tone', tone);
    setLeafText(countEl, `${summary.done}/${summary.total}`);

    const canDismiss = Boolean(summary.allDone);
    dismissBtn.hidden = !canDismiss;
    if (canDismiss) {
      const dismissLabel = isZh ? '收起已完成进度' : 'Dismiss completed steps';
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
        const iconEl = makeEl('span', 'agy-spb-icon');
        iconEl.setAttribute('aria-hidden', 'true');
        const rowSvg = createStepSvg(item.status, {
          size: 14,
          className: 'agy-spb-svg',
          doc: bar.ownerDocument,
        });
        if (rowSvg) iconEl.appendChild(rowSvg);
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
    setNativePlanDocked(false);
    expandedByStateKey.clear();
    dismissedSigByCid.clear();
    lastDomSigByCid.clear();
    lastRefreshAtByCid.clear();
    if (typeof document !== 'undefined') {
      (barEl || document.getElementById(STEP_PLAN_BAR_ID))?.remove();
    }
    barEl = null;
    headEl = null;
    statusEl = null;
    headlineEl = null;
    countEl = null;
    chevEl = null;
    dismissBtn = null;
    progressFillEl = null;
    bodyEl = null;
    currentCid = '';
    currentStateKey = '';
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
