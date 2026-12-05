/**
 * Composer-Top Handoff Lineage & Live Charter Bar (`#agy-handoff-lineage-bar`):
 * - Single-observer MagaKernel citizen (`data-maga-own="1"` + `OWN_HOST_IDS`).
 * - Renders `forward` (old chat handed off), `ancestor` (new multi-hop chat with expandable
 *   Live Lineage Charter), and `charter` (Hop-0 user-edited charter) modes above main composer.
 * - Uses leaf-text updates and signature gating for zero DOM churn.
 */
import { isRowFlexParent, markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { getActiveRouteCid, isZhUi, L } from '../core/env.mjs';
import { createAutonomyIconSvg, renderAutonomyIconInto } from '../shared/autonomy-icons.mjs';
import { createLineageCharterCardView } from './lineage-charter-card.mjs';

export const HANDOFF_LINEAGE_BAR_ID = 'agy-handoff-lineage-bar';

function getMainBox() {
  if (typeof document === 'undefined') return null;
  return (
    document.getElementById('antigravity.agentSidePanelInputBox') ||
    document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]') ||
    null
  );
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

export function createHandoffLineageBarRuntime({ handoffController, onVisibilityChange } = {}) {
  let disposed = false;
  let barEl = null;
  let topRowEl = null;
  let icoEl = null;
  let textEl = null;
  let tagEl = null;
  let prefixEl = null;
  let targetEl = null;
  let chipsWrapEl = null;
  let msChipEl = null;
  let grdChipEl = null;
  let tombChipEl = null;
  let phaseChipEl = null;
  let expandBtn = null;
  let jumpBtn = null;
  let jumpLblEl = null;
  let dismissBtn = null;
  let charterCardView = null;
  let linkedBox = null;
  let dismissTimer = 0;
  let dismissingCid = '';
  let currentCid = '';
  let currentTargetCid = '';
  let lastLangZh = true;
  let lastRenderedPlan = null;
  const expandedByCid = new Map();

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
    if (barEl && barEl.isConnected && charterCardView) return barEl;
    const existing = typeof document !== 'undefined' ? document.getElementById(HANDOFF_LINEAGE_BAR_ID) : null;
    if (existing) {
      markOwn(existing);
      barEl = existing;
      topRowEl = existing.querySelector('.agy-hlb-top');
      icoEl = existing.querySelector('.agy-hlb-ico');
      textEl = existing.querySelector('.agy-hlb-text');
      tagEl = existing.querySelector('.agy-hlb-tag');
      prefixEl = existing.querySelector('.agy-hlb-prefix');
      targetEl = existing.querySelector('.agy-hlb-target');
      chipsWrapEl = existing.querySelector('.agy-hlb-chips');
      msChipEl = existing.querySelector('.agy-hlb-chip-ms');
      grdChipEl = existing.querySelector('.agy-hlb-chip-grd');
      tombChipEl = existing.querySelector('.agy-hlb-chip-tomb');
      phaseChipEl = existing.querySelector('.agy-hlb-chip-phase');
      expandBtn = existing.querySelector('.agy-hlb-expand');
      jumpBtn = existing.querySelector('.agy-hlb-jump');
      jumpLblEl = existing.querySelector('.agy-hlb-jump-lbl');
      dismissBtn = existing.querySelector('.agy-hlb-dismiss');
      if (
        topRowEl &&
        icoEl &&
        textEl &&
        tagEl &&
        prefixEl &&
        targetEl &&
        chipsWrapEl &&
        msChipEl &&
        grdChipEl &&
        tombChipEl &&
        phaseChipEl &&
        expandBtn &&
        jumpBtn &&
        jumpLblEl &&
        dismissBtn &&
        charterCardView &&
        charterCardView.el.parentElement === existing
      ) {
        return barEl;
      }
    }

    barEl = existing || document.createElement('div');
    barEl.id = HANDOFF_LINEAGE_BAR_ID;
    barEl.className = 'agy-handoff-lineage-bar';
    markOwn(barEl);
    barEl.setAttribute('role', 'status');
    barEl.setAttribute('data-ag-i18n-ignore', '1');
    barEl.setAttribute('data-no-drag', '');
    barEl.replaceChildren();

    topRowEl = document.createElement('div');
    topRowEl.className = 'agy-hlb-top';
    markOwn(topRowEl);

    const left = document.createElement('div');
    left.className = 'agy-hlb-left';
    markOwn(left);
    icoEl = document.createElement('span');
    icoEl.className = 'agy-hlb-ico';
    markOwn(icoEl);
    icoEl.setAttribute('aria-hidden', 'true');
    renderAutonomyIconInto(icoEl, 'handed_off', { size: 12, className: 'agy-hlb-svg' });

    textEl = document.createElement('span');
    textEl.className = 'agy-hlb-text';
    markOwn(textEl);
    tagEl = document.createElement('span');
    tagEl.className = 'agy-hlb-tag';
    markOwn(tagEl);
    prefixEl = document.createElement('span');
    prefixEl.className = 'agy-hlb-prefix';
    markOwn(prefixEl);
    targetEl = document.createElement('span');
    targetEl.className = 'agy-hlb-target';
    markOwn(targetEl);
    textEl.append(tagEl, prefixEl, targetEl);

    chipsWrapEl = document.createElement('span');
    chipsWrapEl.className = 'agy-hlb-chips';
    markOwn(chipsWrapEl);
    chipsWrapEl.hidden = true;
    const mkChip = (cls) => {
      const sp = document.createElement('span');
      sp.className = `agy-hlb-chip ${cls}`;
      markOwn(sp);
      return sp;
    };
    msChipEl = mkChip('agy-hlb-chip-ms');
    grdChipEl = mkChip('agy-hlb-chip-grd');
    tombChipEl = mkChip('agy-hlb-chip-tomb');
    phaseChipEl = mkChip('agy-hlb-chip-phase');
    chipsWrapEl.append(msChipEl, grdChipEl, tombChipEl, phaseChipEl);

    left.append(icoEl, textEl, chipsWrapEl);

    const actions = document.createElement('div');
    actions.className = 'agy-hlb-actions';
    markOwn(actions);

    expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'agy-hlb-expand';
    markOwn(expandBtn);
    expandBtn.hidden = true;
    expandBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (disposed || !currentCid) return;
      const nextExpanded = !Boolean(expandedByCid.get(currentCid));
      expandedByCid.set(currentCid, nextExpanded);
      if (nextExpanded) {
        void handoffController?.fetchCharterView?.(currentCid, false);
      }
      const livePlan = read(null);
      if (livePlan?.cid === currentCid) {
        write(null, livePlan);
      } else if (lastRenderedPlan && lastRenderedPlan.cid === currentCid) {
        const freshHandoff = handoffController?.getSignal?.(currentCid) || lastRenderedPlan.handoff;
        write(null, { ...lastRenderedPlan, handoff: freshHandoff });
      }
    });

    jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'agy-hlb-jump';
    markOwn(jumpBtn);
    jumpLblEl = document.createElement('span');
    jumpLblEl.className = 'agy-hlb-jump-lbl';
    markOwn(jumpLblEl);
    const chevSvg = createAutonomyIconSvg('chevron_right', {
      size: 11,
      className: 'agy-hlb-chev',
      doc: jumpBtn.ownerDocument,
    });
    jumpBtn.append(jumpLblEl);
    if (chevSvg) jumpBtn.appendChild(chevSvg);
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const navCid = barEl?.getAttribute?.('data-target-cid') || currentTargetCid.replace(/^anc:/, '');
      if (!disposed && navCid && navCid !== 'charter') {
        handoffController?.openHandoffTarget?.(navCid);
      }
    });

    dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'agy-hlb-dismiss';
    markOwn(dismissBtn);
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
      expandedByCid.delete(cidToDismiss);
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
          onVisibilityChange?.();
        }, 120);
      } else if (barEl && !barEl.hidden) {
        barEl.hidden = true;
        onVisibilityChange?.();
      }
    });

    actions.append(expandBtn, jumpBtn, dismissBtn);
    topRowEl.append(left, actions);

    charterCardView = createLineageCharterCardView({
      onOpenHop: (hopCid) => {
        if (!disposed && hopCid) handoffController?.openHandoffTarget?.(hopCid);
      },
      onMutate: async (patch) => {
        if (disposed || !currentCid || typeof handoffController?.updateCharter !== 'function') return false;
        return handoffController.updateCharter(currentCid, patch);
      },
    });

    barEl.append(topRowEl, charterCardView.el);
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
    lastLangZh = isZh;
    const forwardTarget = handoff?.handoffTarget || null;
    const ancestors = Array.isArray(handoff?.ancestors) ? handoff.ancestors : [];
    const parentTarget = !forwardTarget?.cid && ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
    const isAncestorMode = Boolean(!forwardTarget?.cid && parentTarget?.cid);
    const hasHop0Charter = Boolean(
      !forwardTarget?.cid &&
        !isAncestorMode &&
        handoff?.statusReady !== false &&
        (handoff?.charterSummary?.hasUserEdits || handoff?.charterForceVisible)
    );
    const isCharterMode = isAncestorMode || hasHop0Charter;
    const activeTarget = forwardTarget?.cid ? forwardTarget : parentTarget;
    const dismissKeyTarget =
      isAncestorMode && activeTarget ? `anc:${activeTarget.cid}` : hasHop0Charter ? 'charter' : activeTarget?.cid || '';
    const isDismissed = isAncestorMode
      ? Boolean(handoff?.ancestorStripDismissed)
      : hasHop0Charter
        ? Boolean(handoff?.charterStripDismissed)
        : Boolean(handoff?.stripDismissed);
    const visible = Boolean(cid && mainBox && handoff?.enabled && (activeTarget?.cid || hasHop0Charter) && !isDismissed);
    const existingBar = barEl || document.getElementById(HANDOFF_LINEAGE_BAR_ID);
    const wasVisible = Boolean(existingBar && !existingBar.hidden);

    if (!visible) {
      setLinkedBox(null);
      if (dismissingCid && cid && dismissingCid === cid && barEl && !barEl.hidden) {
        currentCid = cid || '';
        currentTargetCid = '';
        return false;
      }
      clearDismissAnim();
      if (existingBar && !existingBar.hidden) {
        existingBar.hidden = true;
      }
      if (charterCardView) {
        charterCardView.render({
          cid: cid || '',
          expanded: false,
          loading: false,
          view: null,
          isZh: lastLangZh,
          saveNotice: '',
        });
      }
      currentCid = cid || '';
      currentTargetCid = '';
      if (wasVisible && !snapshot) onVisibilityChange?.();
      return wasVisible;
    }

    clearDismissAnim();
    currentCid = cid;
    currentTargetCid = dismissKeyTarget;
    lastRenderedPlan = { cid, isZh, mainBox, handoff };

    if (isCharterMode && handoffController?.consumeExpandCharterRequest?.(cid)) {
      expandedByCid.set(cid, true);
    }
    const expanded = isCharterMode && Boolean(expandedByCid.get(cid));
    if (expanded && !handoff?.charterView && !handoff?.charterLoading) {
      void handoffController?.fetchCharterView?.(cid, false);
    }

    const bar = ensureBarEl();
    mountBarNearBox(bar, mainBox);
    setLinkedBox(mainBox);
    const becameVisible = Boolean(bar.hidden || !wasVisible);
    if (bar.hidden) bar.hidden = false;

    const title = activeTarget ? String(activeTarget.title || activeTarget.cid.slice(0, 8)) : '';
    const hopNum = Number(handoff?.hopIndex || ancestors.length || 1);
    const cs = handoff?.charterSummary || null;
    const langTag = isZh ? 'zh' : 'en';
    const modeAttr = forwardTarget?.cid ? 'forward' : isAncestorMode ? 'ancestor' : 'charter';
    const csSig = cs
      ? `${cs.revision || 0}:${cs.milestoneDone || 0}/${cs.milestoneTotal || 0}:${cs.guardrailCount || 0}:${cs.tombstoneCount || 0}:${cs.phase || ''}:${cs.distillStatus || ''}:${cs.distilledAtMs || 0}:${cs.rootGoal || ''}`
      : '';
    const sig = `${cid}|${modeAttr}:${hopNum}|${activeTarget?.cid || ''}|${title}|${langTag}|${handoff.handedOff ? 1 : 0}|${expanded ? 1 : 0}|${csSig}`;
    if (bar.getAttribute('data-sig') !== sig) {
      setAttr(bar, 'data-sig', sig);
      setAttr(bar, 'data-target-cid', activeTarget?.cid || 'charter');
      setAttr(bar, 'data-lineage-mode', modeAttr);
      if (isCharterMode) {
        setAttr(bar, 'data-agy-charter', '1');
        setAttr(bar, 'data-expanded', expanded ? '1' : '0');
      } else {
        bar.removeAttribute('data-agy-charter');
        bar.removeAttribute('data-expanded');
      }

      const hasSummaryGoal = Boolean(isCharterMode && cs?.rootGoal);
      const tagTxt = isAncestorMode
        ? isZh
          ? `谱系 H${hopNum}`
          : `Hop ${hopNum}`
        : hasHop0Charter
          ? isZh
            ? '任务宪章'
            : 'Charter'
          : isZh
            ? '旧会话'
            : 'Handed off';
      const prefixTxt = isCharterMode
        ? hasSummaryGoal
          ? isZh
            ? '目标'
            : 'Goal'
          : isAncestorMode
            ? isZh
              ? '续自'
              : 'From'
            : isZh
              ? '目标'
              : 'Goal'
        : isZh
          ? '已在'
          : 'Continued in';
      const displayTarget = isCharterMode
        ? hasSummaryGoal
          ? cs.rootGoal
          : isAncestorMode
            ? title
            : isZh
              ? '点击展开查看 / 编辑任务宪章'
              : 'Expand to inspect / edit charter'
        : title;
      const fullTitle = isAncestorMode
        ? isZh
          ? `谱系第 ${hopNum} 跳 · 续自「${title}」（点击展开查看活态宪章或回看上跳）`
          : `Lineage Hop ${hopNum} · Continued from "${title}"`
        : hasHop0Charter
          ? isZh
            ? '活态谱系宪章 · 可展开编辑目标、推进顺序、铁律与死路'
            : 'Live Lineage Charter · Expand to edit goal, milestones, guardrails & dead-ends'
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
      setLeafText(targetEl, displayTarget);
      if (textEl && textEl.title !== fullTitle) textEl.title = fullTitle;

      if (isCharterMode && cs) {
        chipsWrapEl.hidden = false;
        setLeafText(
          msChipEl,
          isZh ? `路线 ${cs.milestoneDone || 0}/${cs.milestoneTotal || 0}` : `Path ${cs.milestoneDone || 0}/${cs.milestoneTotal || 0}`
        );
        setLeafText(grdChipEl, isZh ? `${cs.guardrailCount || 0} 铁律` : `${cs.guardrailCount || 0} rules`);
        setLeafText(tombChipEl, isZh ? `${cs.tombstoneCount || 0} 死路` : `${cs.tombstoneCount || 0} dead`);
        const isDiscuss = (cs.phase || handoff.phase) === 'DISCUSS_PENDING';
        setLeafText(phaseChipEl, isDiscuss ? (isZh ? '待拍板' : 'Discuss') : isZh ? '执行中' : 'Exec');
        phaseChipEl.classList.toggle('is-discuss', isDiscuss);
      } else {
        chipsWrapEl.hidden = true;
      }

      if (expandBtn) {
        expandBtn.hidden = !isCharterMode;
        if (isCharterMode) {
          setLeafText(expandBtn, expanded ? (isZh ? '收起 ▴' : 'Hide ▴') : isZh ? '展开 ▾' : 'Charter ▾');
          expandBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        }
      }
      if (jumpBtn) {
        jumpBtn.hidden = !activeTarget?.cid;
        setLeafText(jumpLblEl, jumpLbl);
      }
      if (dismissBtn) {
        if (dismissBtn.title !== dismissTitle) dismissBtn.title = dismissTitle;
        setAttr(dismissBtn, 'aria-label', dismissTitle);
      }
    }

    if (charterCardView) {
      charterCardView.render({
        cid,
        expanded,
        loading: Boolean(handoff?.charterLoading),
        view: handoff?.charterView || null,
        isZh: lastLangZh,
        saveNotice: handoff?.charterSaveNotice || '',
      });
    }
    if (becameVisible && !snapshot) onVisibilityChange?.();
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
    expandedByCid.clear();
    if (typeof document !== 'undefined') {
      (barEl || document.getElementById(HANDOFF_LINEAGE_BAR_ID))?.remove();
    }
    barEl = null;
    topRowEl = null;
    icoEl = null;
    textEl = null;
    tagEl = null;
    prefixEl = null;
    targetEl = null;
    chipsWrapEl = null;
    msChipEl = null;
    grdChipEl = null;
    tombChipEl = null;
    phaseChipEl = null;
    expandBtn = null;
    jumpBtn = null;
    jumpLblEl = null;
    dismissBtn = null;
    charterCardView = null;
    lastRenderedPlan = null;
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
