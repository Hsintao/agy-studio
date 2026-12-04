/**
 * Old-Conversation Composer-Top Handoff Lineage Strip (`#agy-handoff-lineage-bar`):
 * - Single-observer MagaKernel citizen (`data-maga-own="1"` + `OWN_HOST_IDS`).
 * - Appears above the main composer when the active conversation has a verified live
 *   continuation target (`handoffTarget.cid`) and has not been dismissed by the user.
 * - Uses leaf-text updates and signature gating for zero DOM churn.
 */
import { markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { getActiveRouteCid, isZhUi, L } from '../core/env.mjs';
import { createAutonomyIconSvg, renderAutonomyIconInto } from '../shared/autonomy-icons.mjs';

export const HANDOFF_LINEAGE_BAR_ID = 'agy-handoff-lineage-bar';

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

function isMotionReduced() {
  if (typeof document !== 'undefined' && document.documentElement?.getAttribute?.('data-agy-motion') === 'off') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(prefers-reduced-motion: reduce)')?.matches) return true;
    } catch {}
  }
  return false;
}

export function createHandoffLineageBarRuntime({ handoffController } = {}) {
  let disposed = false;
  let barEl = null;
  let icoEl = null;
  let textEl = null;
  let tagEl = null;
  let prefixEl = null;
  let targetEl = null;
  let jumpBtn = null;
  let jumpLblEl = null;
  let dismissBtn = null;
  let linkedBox = null;
  let dismissTimer = 0;
  let dismissingCid = '';
  let currentCid = '';
  let currentTargetCid = '';

  function setLinkedBox(nextBox) {
    if (linkedBox && linkedBox !== nextBox) {
      try {
        linkedBox.removeAttribute?.('data-agy-lineage');
      } catch {}
    }
    if (nextBox && nextBox.getAttribute?.('data-agy-lineage') !== '1') {
      setAttr(nextBox, 'data-agy-lineage', '1');
    }
    linkedBox = nextBox || null;
  }

  function clearDismissAnim() {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = 0;
    }
    dismissingCid = '';
    if (barEl && barEl.hasAttribute?.('data-dismissing')) {
      barEl.removeAttribute('data-dismissing');
    }
  }

  function ensureBarEl() {
    if (barEl && barEl.isConnected) return barEl;
    const existing = typeof document !== 'undefined' ? document.getElementById(HANDOFF_LINEAGE_BAR_ID) : null;
    if (existing) {
      markOwn(existing);
      barEl = existing;
      icoEl = existing.querySelector('.agy-hlb-ico');
      textEl = existing.querySelector('.agy-hlb-text');
      tagEl = existing.querySelector('.agy-hlb-tag');
      prefixEl = existing.querySelector('.agy-hlb-prefix');
      targetEl = existing.querySelector('.agy-hlb-target');
      jumpBtn = existing.querySelector('.agy-hlb-jump');
      jumpLblEl = existing.querySelector('.agy-hlb-jump-lbl');
      dismissBtn = existing.querySelector('.agy-hlb-dismiss');
      if (icoEl && textEl && tagEl && prefixEl && targetEl && jumpBtn && jumpLblEl && dismissBtn) return barEl;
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
    renderAutonomyIconInto(icoEl, 'handed_off', { size: 12, className: 'agy-hlb-svg' });

    textEl = document.createElement('span');
    textEl.className = 'agy-hlb-text';
    tagEl = document.createElement('span');
    tagEl.className = 'agy-hlb-tag';
    prefixEl = document.createElement('span');
    prefixEl.className = 'agy-hlb-prefix';
    targetEl = document.createElement('span');
    targetEl.className = 'agy-hlb-target';
    textEl.append(tagEl, prefixEl, targetEl);
    left.append(icoEl, textEl);

    const actions = document.createElement('div');
    actions.className = 'agy-hlb-actions';

    jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'agy-hlb-jump';
    jumpLblEl = document.createElement('span');
    jumpLblEl.className = 'agy-hlb-jump-lbl';
    const chevSvg = createAutonomyIconSvg('chevron_right', {
      size: 11,
      className: 'agy-hlb-chev',
      doc: jumpBtn.ownerDocument,
    });
    jumpBtn.append(jumpLblEl, ...(chevSvg ? [chevSvg] : []));
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const navCid = barEl?.getAttribute?.('data-target-cid') || currentTargetCid.replace(/^anc:/, '');
      if (!disposed && navCid) {
        handoffController?.openHandoffTarget?.(navCid);
      }
    });

    dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'agy-hlb-dismiss';
    dismissBtn.setAttribute('aria-label', L('隐藏交接提示', 'Dismiss handoff notice'));
    const closeSvg = createAutonomyIconSvg('close', {
      size: 12,
      className: 'agy-hlb-x',
      doc: dismissBtn.ownerDocument,
    });
    if (closeSvg) dismissBtn.append(closeSvg);
    else setLeafText(dismissBtn, '×');
    dismissBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (disposed || !currentCid || !currentTargetCid) return;
      const cidToDismiss = currentCid;
      const targetToDismiss = currentTargetCid;
      const shouldAnimate = Boolean(!isMotionReduced() && barEl && !barEl.hidden);
      if (shouldAnimate) {
        clearDismissAnim();
        dismissingCid = cidToDismiss;
        setAttr(barEl, 'data-dismissing', '1');
      }
      setLinkedBox(null);
      handoffController?.dismissStrip?.(cidToDismiss, targetToDismiss);
      if (shouldAnimate && barEl) {
        dismissTimer = setTimeout(() => {
          dismissTimer = 0;
          dismissingCid = '';
          if (barEl) {
            barEl.removeAttribute('data-dismissing');
            barEl.hidden = true;
          }
        }, 120);
      } else if (barEl && !barEl.hidden) {
        barEl.hidden = true;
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
      !isRowFlexParent(parent);
    setAttr(bar, 'data-agy-mount', useParent ? 'outside' : 'inside');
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
    const forwardTarget = handoff?.handoffTarget || null;
    const ancestors = Array.isArray(handoff?.ancestors) ? handoff.ancestors : [];
    const parentTarget = !forwardTarget?.cid && ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
    const isAncestorMode = Boolean(!forwardTarget?.cid && parentTarget?.cid);
    const activeTarget = forwardTarget?.cid ? forwardTarget : parentTarget;
    const dismissKeyTarget = isAncestorMode && activeTarget ? `anc:${activeTarget.cid}` : activeTarget?.cid || '';
    const isDismissed = isAncestorMode ? Boolean(handoff?.ancestorStripDismissed) : Boolean(handoff?.stripDismissed);
    const visible = Boolean(cid && mainBox && handoff?.enabled && activeTarget?.cid && !isDismissed);

    if (!visible) {
      setLinkedBox(null);
      if (dismissingCid && cid && dismissingCid === cid && barEl && !barEl.hidden) {
        currentCid = cid || '';
        currentTargetCid = '';
        return false;
      }
      clearDismissAnim();
      const existing = barEl || document.getElementById(HANDOFF_LINEAGE_BAR_ID);
      if (existing && !existing.hidden) {
        existing.hidden = true;
      }
      currentCid = cid || '';
      currentTargetCid = '';
      return false;
    }

    clearDismissAnim();
    currentCid = cid;
    currentTargetCid = dismissKeyTarget;

    const bar = ensureBarEl();
    mountBarNearBox(bar, mainBox);
    setLinkedBox(mainBox);
    if (bar.hidden) bar.hidden = false;

    const title = String(activeTarget.title || activeTarget.cid.slice(0, 8));
    const hopNum = Number(handoff?.hopIndex || ancestors.length || 1);
    const langTag = isZh ? 'zh' : 'en';
    const modeTag = isAncestorMode ? `anc:${hopNum}` : 'fwd';
    const sig = `${cid}|${modeTag}|${activeTarget.cid}|${title}|${langTag}|${handoff.handedOff ? 1 : 0}`;
    if (bar.getAttribute('data-sig') !== sig) {
      setAttr(bar, 'data-sig', sig);
      setAttr(bar, 'data-target-cid', activeTarget.cid);
      setAttr(bar, 'data-lineage-mode', isAncestorMode ? 'ancestor' : 'forward');
      const tagTxt = isAncestorMode
        ? isZh
          ? `谱系 H${hopNum}`
          : `Hop ${hopNum}`
        : isZh
          ? '旧会话'
          : 'Handed off';
      const prefixTxt = isAncestorMode
        ? isZh
          ? '续自'
          : 'From'
        : isZh
          ? '已在'
          : 'Continued in';
      const fullTitle = isAncestorMode
        ? isZh
          ? `谱系第 ${hopNum} 跳 · 续自「${title}」（点击回看上一跳旧窗口）`
          : `Lineage Hop ${hopNum} · Continued from "${title}"`
        : isZh
          ? `旧会话 · 已在 ${title} 中继续`
          : `Continued in ${title}`;
      const jumpLbl = isAncestorMode
        ? isZh
          ? '回看上跳'
          : 'Open parent'
        : isZh
          ? '前往新会话'
          : 'Open new';
      const dismissTitle = isZh ? '隐藏谱系提示' : 'Dismiss lineage notice';
      setLeafText(tagEl, tagTxt);
      setLeafText(prefixEl, prefixTxt);
      setLeafText(targetEl, title);
      if (textEl && textEl.title !== fullTitle) textEl.title = fullTitle;
      setLeafText(jumpLblEl, jumpLbl);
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
    clearDismissAnim();
    setLinkedBox(null);
    if (typeof document !== 'undefined') {
      (barEl || document.getElementById(HANDOFF_LINEAGE_BAR_ID))?.remove();
    }
    barEl = null;
    icoEl = null;
    textEl = null;
    tagEl = null;
    prefixEl = null;
    targetEl = null;
    jumpBtn = null;
    jumpLblEl = null;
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
