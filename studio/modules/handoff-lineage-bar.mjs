/**
 * Old-Conversation Composer-Top Handoff Lineage Strip (`#agy-handoff-lineage-bar`):
 * - Single-observer MagaKernel citizen (`data-maga-own="1"` + `OWN_HOST_IDS`).
 * - Appears above the main composer when the active conversation has a verified live
 *   continuation target (`handoffTarget.cid`) and has not been dismissed by the user.
 * - Uses leaf-text updates and signature gating for zero DOM churn.
 */
import { markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { getActiveRouteCid, isZhUi, L } from '../core/env.mjs';
import { renderAutonomyIconInto } from '../shared/autonomy-icons.mjs';

export const HANDOFF_LINEAGE_BAR_ID = 'agy-handoff-lineage-bar';

function getMainBox() {
  if (typeof document === 'undefined') return null;
  return (
    document.getElementById('antigravity.agentSidePanelInputBox') ||
    document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]') ||
    null
  );
}

function getSafeFlexDirection(el) {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return '';
  try {
    return String(window.getComputedStyle(el).flexDirection || '').toLowerCase();
  } catch {
    return '';
  }
}

export function createHandoffLineageBarRuntime({ handoffController } = {}) {
  let disposed = false;
  let barEl = null;
  let icoEl = null;
  let textEl = null;
  let jumpBtn = null;
  let dismissBtn = null;
  let currentCid = '';
  let currentTargetCid = '';

  function ensureBarEl() {
    if (barEl && barEl.isConnected) return barEl;
    const existing = typeof document !== 'undefined' ? document.getElementById(HANDOFF_LINEAGE_BAR_ID) : null;
    if (existing) {
      markOwn(existing);
      barEl = existing;
      icoEl = existing.querySelector('.agy-hlb-ico');
      textEl = existing.querySelector('.agy-hlb-text');
      jumpBtn = existing.querySelector('.agy-hlb-jump');
      dismissBtn = existing.querySelector('.agy-hlb-dismiss');
      if (icoEl && textEl && jumpBtn && dismissBtn) return barEl;
    }

    barEl = existing || document.createElement('div');
    barEl.id = HANDOFF_LINEAGE_BAR_ID;
    barEl.className = 'agy-handoff-lineage-bar';
    markOwn(barEl);
    barEl.setAttribute('role', 'status');
    barEl.setAttribute('data-ag-i18n-ignore', '1');
    barEl.setAttribute('data-no-drag', '');
    barEl.replaceChildren();

    const left = document.createElement('div');
    left.className = 'agy-hlb-left';
    icoEl = document.createElement('span');
    icoEl.className = 'agy-hlb-ico';
    icoEl.setAttribute('aria-hidden', 'true');
    renderAutonomyIconInto(icoEl, 'handed_off', { size: 12.5, className: 'agy-hlb-svg' });

    textEl = document.createElement('span');
    textEl.className = 'agy-hlb-text';
    left.append(icoEl, textEl);

    const actions = document.createElement('div');
    actions.className = 'agy-hlb-actions';

    jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'agy-hlb-jump';
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!disposed && currentTargetCid) {
        handoffController?.openHandoffTarget?.(currentTargetCid);
      }
    });

    dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'agy-hlb-dismiss';
    dismissBtn.setAttribute('aria-label', L('隐藏交接提示', 'Dismiss handoff notice'));
    setLeafText(dismissBtn, '×');
    dismissBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!disposed && currentCid && currentTargetCid) {
        handoffController?.dismissStrip?.(currentCid, currentTargetCid);
      }
    });

    actions.append(jumpBtn, dismissBtn);
    barEl.append(left, actions);
    return barEl;
  }

  function mountBarNearBox(bar, mainBox) {
    const parent = mainBox.parentElement;
    const useParent =
      parent &&
      parent !== document.documentElement &&
      !getSafeFlexDirection(parent).startsWith('row');
    if (useParent) {
      if (bar.parentElement !== parent || bar.nextElementSibling !== mainBox) {
        parent.insertBefore(bar, mainBox);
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
    const handoff = cid && handoffController?.getSignal ? handoffController.getSignal(cid) : null;
    return { cid, isZh, mainBox, handoff };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed || typeof document === 'undefined') return false;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return false;

    const { cid, isZh, mainBox, handoff } = plan;
    const target = handoff?.handoffTarget || null;
    const visible = Boolean(cid && mainBox && handoff?.enabled && target?.cid && !handoff?.stripDismissed);

    if (!visible) {
      const existing = barEl || document.getElementById(HANDOFF_LINEAGE_BAR_ID);
      if (existing && !existing.hidden) {
        existing.hidden = true;
      }
      currentCid = cid || '';
      currentTargetCid = '';
      return false;
    }

    currentCid = cid;
    currentTargetCid = target.cid;

    const bar = ensureBarEl();
    mountBarNearBox(bar, mainBox);
    if (bar.hidden) bar.hidden = false;

    const title = String(target.title || target.cid.slice(0, 8));
    const langTag = isZh ? 'zh' : 'en';
    const sig = `${cid}|${target.cid}|${title}|${langTag}|${handoff.handedOff ? 1 : 0}`;
    if (bar.getAttribute('data-sig') !== sig) {
      setAttr(bar, 'data-sig', sig);
      setAttr(bar, 'data-target-cid', target.cid);
      const text = isZh ? `本会话已在「${title}」中继续` : `Continued in "${title}"`;
      const jumpLbl = isZh ? '前往继续 →' : 'Open →';
      const dismissTitle = isZh ? '隐藏交接提示' : 'Dismiss handoff notice';
      setLeafText(textEl, text);
      if (textEl && textEl.title !== text) textEl.title = text;
      setLeafText(jumpBtn, jumpLbl);
      if (dismissBtn) {
        if (dismissBtn.title !== dismissTitle) dismissBtn.title = dismissTitle;
        setAttr(dismissBtn, 'aria-label', dismissTitle);
      }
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
    if (typeof document !== 'undefined') {
      (barEl || document.getElementById(HANDOFF_LINEAGE_BAR_ID))?.remove();
    }
    barEl = null;
    icoEl = null;
    textEl = null;
    jumpBtn = null;
    dismissBtn = null;
    currentCid = '';
    currentTargetCid = '';
  }

  return {
    topics: ['composer', 'route', 'prefs'],
    read,
    write,
    sync,
    dispose,
  };
}
