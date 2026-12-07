/**
 * Pure-DOM Action Popover (`#agy-autonomy-menu`) builder, context-card reconciler, and lifecycle controller.
 * Maintains a persistent interactive skeleton so profile/model/action buttons never tear down mid-click.
 */
import { markOwn, setAttr, setLeafText, setStyle } from '../../core/dom.mjs';
import { getActiveRouteCid, L } from '../../core/env.mjs';
import { renderAutonomyIconInto } from '../../shared/autonomy-icons.mjs';
import { appendHandoffCardsToFragment, computeHandoffCardSig } from '../autonomy-handoff-card.mjs';
import { appendBoostEscalateCardToFragment, computeBoostCardSig } from '../boost-escalate-card.mjs';
import { REVIEWER_META, normalizeReviewerModel } from '../opus-gate-pill.mjs';
import { AUTONOMY_MENU_ID, AUTONOMY_PILL_ID, getProfileDisplayLabel } from './viewmodel.mjs';

function makeEl(tag, className, text = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== null) setLeafText(el, text);
  return el;
}

function readWinTopBarPx() {
  if (typeof document === 'undefined' || !document.documentElement) return 0;
  const inlineVal = document.documentElement.style?.getPropertyValue?.('--ag-win-top-bar');
  const raw =
    inlineVal ||
    (typeof getComputedStyle === 'function'
      ? getComputedStyle(document.documentElement).getPropertyValue('--ag-win-top-bar')
      : '');
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function createAutonomyMenuController({
  reviewController,
  handoffController,
  collectSignals,
  getBoostUiState,
  onDelegatedClick,
  getMainBox,
  isDisposed,
} = {}) {
  let menuOpen = false;
  let menuEl = null;
  let menuParts = null;
  let lastMenuSnap = null;
  let lastCardsSig = '';
  let activeFocusSection = '';
  let pointerDownInMenu = false;
  let pendingMenuRefresh = false;
  let resizeRaf = 0;
  let deferredRefreshTimer = 0;

  const disposedNow = () => Boolean(isDisposed?.());

  function clearDeferredRefreshTimer() {
    if (deferredRefreshTimer) {
      clearTimeout(deferredRefreshTimer);
      deferredRefreshTimer = 0;
    }
  }

  function scheduleDeferredMenuRefresh() {
    clearDeferredRefreshTimer();
    deferredRefreshTimer = setTimeout(() => {
      deferredRefreshTimer = 0;
      if (!disposedNow() && menuOpen && !pointerDownInMenu) {
        const cardsRebuilt = renderMenuContents({ force: false });
        if (cardsRebuilt) {
          const pill = document.getElementById(AUTONOMY_PILL_ID);
          if (pill) positionMenu(pill);
        }
      }
    }, 0);
  }

  function closeMenu() {
    const wasOpen = menuOpen || Boolean(menuEl?.hasAttribute?.('data-open'));
    menuOpen = false;
    activeFocusSection = '';
    pointerDownInMenu = false;
    pendingMenuRefresh = false;
    clearDeferredRefreshTimer();
    if (resizeRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    if (!wasOpen) return;
    if (menuEl) menuEl.removeAttribute('data-open');
    const pill = typeof document !== 'undefined' ? document.getElementById(AUTONOMY_PILL_ID) : null;
    if (pill) setAttr(pill, 'data-menu-open', '0');
  }

  function positionMenu(anchorEl) {
    const pop = ensureMenuEl();
    if (!anchorEl) return;
    const r = anchorEl.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return;
    const winW = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1024;
    const winH = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 768;
    const topBarPx = readWinTopBarPx();
    const safeTop = Math.max(10, Math.round(topBarPx + 10));
    const popW = pop.offsetWidth || 312;
    const left = Math.round(Math.max(10, Math.min(r.left, winW - popW - 12)));
    const availAbove = Math.floor(r.top - safeTop - 8);
    const availBelow = Math.floor(winH - r.bottom - 18);

    setStyle(pop, 'left', `${left}px`);
    if (availAbove >= 220 || availAbove >= availBelow) {
      const bottom = Math.round(Math.max(10, winH - r.top + 8));
      const maxH = Math.max(160, Math.min(490, availAbove > 0 ? availAbove : winH - safeTop - 20));
      setStyle(pop, 'top', '');
      setStyle(pop, 'bottom', `${bottom}px`);
      setStyle(pop, '--agy-am-max-h', `${maxH}px`);
    } else {
      const top = Math.round(Math.max(safeTop, r.bottom + 8));
      const maxH = Math.max(160, Math.min(490, availBelow > 0 ? availBelow : winH - top - 12));
      setStyle(pop, 'bottom', '');
      setStyle(pop, 'top', `${top}px`);
      setStyle(pop, '--agy-am-max-h', `${maxH}px`);
    }
  }

  function ensureMenuEl() {
    if (menuEl && menuEl.isConnected && menuParts && menuParts.root === menuEl) return menuEl;
    menuEl = document.getElementById(AUTONOMY_MENU_ID);
    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.id = AUTONOMY_MENU_ID;
      menuEl.className = 'agy-autonomy-popover';
      markOwn(menuEl);
      menuEl.setAttribute('role', 'dialog');
      menuEl.setAttribute('aria-label', L('自治护航控制面板', 'Autonomy Control'));
      menuEl.setAttribute('data-ag-i18n-ignore', '1');
      menuEl.setAttribute('data-no-drag', '');
      document.body.appendChild(menuEl);
    } else {
      markOwn(menuEl);
      menuEl.className = 'agy-autonomy-popover';
      menuEl.setAttribute('role', 'dialog');
      menuEl.setAttribute('data-ag-i18n-ignore', '1');
      menuEl.setAttribute('data-no-drag', '');
    }

    menuEl.replaceChildren();
    lastCardsSig = '';

    // 1. Header
    const hdr = makeEl('div', 'agy-am-hdr');
    const titleWrap = makeEl('div', 'agy-am-title-wrap');
    const titleEl = makeEl('span', 'agy-am-title', '');
    const statusChipEl = makeEl('span', 'agy-am-status-chip');
    const statusChipIcoEl = makeEl('span', 'agy-am-chip-ico');
    statusChipIcoEl.setAttribute('aria-hidden', 'true');
    const statusChipLblEl = makeEl('span', 'agy-am-chip-lbl', '');
    statusChipEl.append(statusChipIcoEl, statusChipLblEl);
    titleWrap.append(titleEl, statusChipEl);
    const closeBtn = makeEl('button', 'agy-am-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-agy-auto-action', 'close');
    hdr.append(titleWrap, closeBtn);

    // 2. Dynamic Contextual Action Cards container
    const actionsWrap = makeEl('div', 'agy-am-context-stack');
    actionsWrap.hidden = true;

    // 3. Autonomy Profile 3-Way Switcher
    const profSection = makeEl('div', 'agy-am-sec');
    const profHdr = makeEl('div', 'agy-am-sec-hdr');
    const profLblEl = makeEl('span', 'agy-am-sec-lbl', '');
    const resetBtn = makeEl('button', 'agy-am-link', '');
    resetBtn.type = 'button';
    resetBtn.setAttribute('data-agy-auto-action', 'reset-profile');
    resetBtn.hidden = true;
    profHdr.append(profLblEl, resetBtn);
    const profGrid = makeEl('div', 'agy-am-seg is-3');
    profGrid.setAttribute('role', 'radiogroup');
    const profileBtns = {};
    const profileBtnLbls = {};
    for (const key of ['solo', 'guarded', 'fleet']) {
      const btn = makeEl('button', 'agy-am-seg-btn');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('data-agy-auto-profile', key);
      btn.setAttribute('aria-checked', 'false');
      const icoSpan = makeEl('span', 'agy-am-seg-ico');
      icoSpan.setAttribute('aria-hidden', 'true');
      renderAutonomyIconInto(icoSpan, key, { size: 12.5, className: 'agy-am-seg-svg' });
      const lblSpan = makeEl('span', 'agy-am-seg-lbl', '');
      btn.append(icoSpan, lblSpan);
      profGrid.appendChild(btn);
      profileBtns[key] = btn;
      profileBtnLbls[key] = lblSpan;
    }
    profSection.append(profHdr, profGrid);

    // 4. Reviewer Model Switch + Live Pool Quota
    const revSection = makeEl('div', 'agy-am-sec');
    const revHdr = makeEl('div', 'agy-am-sec-hdr');
    const revLblEl = makeEl('span', 'agy-am-sec-lbl', '');
    const quotaChipEl = makeEl('span', 'agy-am-quota', '');
    quotaChipEl.hidden = true;
    revHdr.append(revLblEl, quotaChipEl);
    const revGrid = makeEl('div', 'agy-am-seg is-3');
    revGrid.setAttribute('role', 'group');
    const modelBtns = {};
    for (const key of ['carbon', 'opus', 'codex']) {
      const btn = makeEl('button', 'agy-am-seg-btn', REVIEWER_META[key].shortLabel);
      btn.type = 'button';
      btn.setAttribute('data-agy-auto-model', key);
      btn.setAttribute('aria-pressed', 'false');
      revGrid.appendChild(btn);
      modelBtns[key] = btn;
    }
    revSection.append(revHdr, revGrid);

    // 5. Quick Actions Footer
    const footRow = makeEl('div', 'agy-am-foot-actions');
    const manualRevBtn = makeEl('button', 'agy-am-foot-btn');
    manualRevBtn.type = 'button';
    manualRevBtn.setAttribute('data-agy-auto-action', 'manual-review');
    manualRevBtn.hidden = true;
    const manualRevIcoEl = makeEl('span', 'agy-am-foot-ico');
    manualRevIcoEl.setAttribute('aria-hidden', 'true');
    renderAutonomyIconInto(manualRevIcoEl, 'review', { size: 11.5, className: 'agy-am-foot-svg' });
    const manualRevLblEl = makeEl('span', 'agy-am-foot-lbl', '');
    manualRevBtn.append(manualRevIcoEl, manualRevLblEl);

    const manualCarbonRevBtn = makeEl('button', 'agy-am-foot-btn');
    manualCarbonRevBtn.type = 'button';
    manualCarbonRevBtn.setAttribute('data-agy-auto-action', 'manual-review-carbon');
    manualCarbonRevBtn.hidden = true;
    const manualCarbonRevIcoEl = makeEl('span', 'agy-am-foot-ico');
    manualCarbonRevIcoEl.setAttribute('aria-hidden', 'true');
    renderAutonomyIconInto(manualCarbonRevIcoEl, 'review', { size: 11.5, className: 'agy-am-foot-svg' });
    const manualCarbonRevLblEl = makeEl('span', 'agy-am-foot-lbl', '');
    manualCarbonRevBtn.append(manualCarbonRevIcoEl, manualCarbonRevLblEl);

    const manualAcBtn = makeEl('button', 'agy-am-foot-btn');
    manualAcBtn.type = 'button';
    manualAcBtn.setAttribute('data-agy-auto-action', 'manual-compact');
    manualAcBtn.hidden = true;
    const manualAcIcoEl = makeEl('span', 'agy-am-foot-ico');
    manualAcIcoEl.setAttribute('aria-hidden', 'true');
    renderAutonomyIconInto(manualAcIcoEl, 'compact', { size: 11.5, className: 'agy-am-foot-svg' });
    const manualAcLblEl = makeEl('span', 'agy-am-foot-lbl', '');
    manualAcBtn.append(manualAcIcoEl, manualAcLblEl);

    const settingsBtn = makeEl('button', 'agy-am-foot-btn is-muted', '');
    settingsBtn.type = 'button';
    settingsBtn.setAttribute('data-agy-auto-action', 'open-settings');
    footRow.append(manualRevBtn, manualCarbonRevBtn, manualAcBtn, settingsBtn);

    menuEl.append(hdr, actionsWrap, profSection, revSection, footRow);

    if (!menuEl.__agyAutonomyBound) {
      menuEl.__agyAutonomyBound = true;
      menuEl.addEventListener('mousedown', (e) => {
        if (e.button === 0) pointerDownInMenu = true;
      });
      menuEl.addEventListener('focusout', (e) => {
        if (disposedNow() || !menuOpen) return;
        if (!pendingMenuRefresh && !menuParts?.actionsWrap?.contains?.(e.target)) return;
        if (pointerDownInMenu) {
          pendingMenuRefresh = true;
          return;
        }
        pendingMenuRefresh = false;
        scheduleDeferredMenuRefresh();
      });
      menuEl.addEventListener('click', (e) => onDelegatedClick?.(e));
      menuEl.addEventListener('change', (e) => {
        if (disposedNow()) return;
        const cb = e.target?.closest?.('input[data-agy-handoff-opt]');
        if (!cb || !menuEl?.contains?.(cb)) return;
        const optKey = cb.getAttribute('data-agy-handoff-opt') || '';
        const curCid = getActiveRouteCid();
        if (curCid && (optKey === 'archiveParent' || optKey === 'retireSchedules' || optKey === 'syncDocDrift')) {
          handoffController?.patchHandoffOptions?.(curCid, { [optKey]: Boolean(cb.checked) });
        }
      });
    }

    menuParts = {
      root: menuEl,
      titleEl,
      statusChipEl,
      statusChipIcoEl,
      statusChipLblEl,
      closeBtn,
      actionsWrap,
      profLblEl,
      resetBtn,
      profGrid,
      profileBtns,
      profileBtnLbls,
      revSection,
      revLblEl,
      quotaChipEl,
      revGrid,
      modelBtns,
      manualRevBtn,
      manualRevLblEl,
      manualCarbonRevBtn,
      manualCarbonRevLblEl,
      manualAcBtn,
      manualAcLblEl,
      settingsBtn,
    };

    return menuEl;
  }

  function computeContextCardsSig({
    cid,
    isZh,
    isRunning,
    isBusy,
    isHandoffBusy: isHandoffBusyFlag,
    selectedModel,
    livePool,
    resume,
    review,
    compact,
    handoff,
    verifyLand,
  }) {
    const ar = review?.activeReview;
    const prop = !isBusy ? review?.proposal : null;
    return [
      cid,
      isZh ? 'zh' : 'en',
      isRunning ? '1' : '0',
      isBusy ? '1' : '0',
      isHandoffBusyFlag ? '1' : '0',
      selectedModel,
      livePool?.quotaBlocked ? '1' : '0',
      review?.computePoolState?.('carbon')?.quotaBlocked ? '1' : '0',
      livePool?.spec?.shortLabel || '',
      ar ? `ar:${ar.id || ''}:${ar.model || ''}:${ar.tip || ''}` : '',
      !isBusy && resume?.available ? `res:${resume.lastIdx ?? ''}:${resume.reasonText || ''}` : '',
      prop
        ? prop.recommendBoost && review?.boostAvailable
          ? computeBoostCardSig(prop, { ...getBoostUiState(cid, prop), brief: review?.boostBrief?.brief || '', loading: Boolean(review?.boostBrief?.loading) })
          : `rev:${prop.key || prop.diffHash || prop.ts || ''}:${prop.kind || ''}:${prop.kindLabel || ''}:${prop.formattedReason || prop.reason || ''}`
        : '',
      !isBusy && verifyLand?.active
        ? `vl:${verifyLand.statusKind || ''}:${verifyLand.branch || ''}:${verifyLand.ahead ?? 0}:${verifyLand.collisionCount ?? 0}:${verifyLand.headline || ''}`
        : '',
      !isHandoffBusyFlag && compact?.available && compact.request
        ? `cmp:${compact.request.id || ''}:${compact.label || ''}:${compact.tip || ''}:${compact.inFlight ? 1 : 0}`
        : '',
      cid ? computeHandoffCardSig(handoff) : '',
      handoff?.legacyAnchorsFile ? `leg:${handoff.legacyAnchorsFile}` : '',
    ].join('||');
  }

  function rebuildContextCards(actionsWrap, snap, livePool, selectedModel) {
    const { cid, resume, review, compact, handoff, verifyLand, isZh, isRunning, isBusy, isHandoffBusy: handoffBusy } = snap;
    const tr = (zh, en) => (isZh ? zh : en);
    const frag = document.createDocumentFragment();

    // 2a. Active Review Subagent
    if (review?.activeReview) {
      const card = makeEl('div', 'agy-am-card is-reviewing');
      const activeMeta = REVIEWER_META[normalizeReviewerModel(review.activeReview.model, 'opus')];
      const revTitle = tr(`✦ ${activeMeta.shortLabel} 审查进行中`, `✦ ${activeMeta.shortLabel} Reviewing`);
      card.append(
        makeEl('div', 'agy-am-card-title', revTitle),
        makeEl('div', 'agy-am-card-desc', review.activeReview.tip || '')
      );
      const row = makeEl('div', 'agy-am-btn-row');
      const openBtn = makeEl('button', 'agy-am-btn is-primary', tr('查看审查侧栏', 'Open Reviewer Panel'));
      openBtn.type = 'button';
      openBtn.setAttribute('data-agy-auto-action', 'open-review');
      row.appendChild(openBtn);
      card.appendChild(row);
      frag.appendChild(card);
    }

    // 2b. Interrupted Resume (only when model waits for user input)
    if (!isBusy && resume?.available) {
      const card = makeEl('div', 'agy-am-card is-warn');
      card.append(
        makeEl('div', 'agy-am-card-title', tr('▶ 检测到任务意外中断', '▶ Interrupted Task Ready')),
        makeEl('div', 'agy-am-card-desc', resume.reasonText || '')
      );
      const row = makeEl('div', 'agy-am-btn-row');
      const goBtn = makeEl('button', 'agy-am-btn is-primary', tr('继续任务', 'Resume Task'));
      goBtn.type = 'button';
      goBtn.setAttribute('data-agy-auto-action', 'resume');
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-resume');
      row.append(goBtn, disBtn);
      card.appendChild(row);
      frag.appendChild(card);
    }

    // 2c. Pending Review / Hard-Problem Boost Escalation Proposal (only when model waits for user input)
    if (!isBusy && review?.proposal) {
      const prop = review.proposal;
      if (prop.recommendBoost && review.boostAvailable) {
        const bst = getBoostUiState(cid, prop);
        const bb = review.boostBrief;
        if (!bb || (!bb.brief && !bb.loading)) {
          reviewController?.fetchBoostBrief?.(cid);
        }
        bst.brief = bb?.brief || '';
        bst.loading = Boolean(bb?.loading);
        appendBoostEscalateCardToFragment(frag, {
          cid,
          prop,
          boostState: bst,
          isZh,
          isRunning,
          onDraftChange: (val) => {
            bst.draft = val;
          },
        });
      } else {
        const carbonPool =
          selectedModel === 'opus' && livePool.quotaBlocked && !prop.carbonSelfBlocked
            ? review.computePoolState?.('carbon') || null
            : null;
        const offerCarbonFallback = Boolean(carbonPool && !carbonPool.quotaBlocked);
        const card = makeEl('div', `agy-am-card is-review${livePool.quotaBlocked ? ' is-danger' : ''}`);
        const cardHdr = makeEl('div', 'agy-am-card-hdr');
        cardHdr.append(
          makeEl('span', 'agy-am-card-title', `✦ ${prop.kindLabel || tr('审查建议', 'Review Checkpoint')}`),
          makeEl('span', 'agy-am-card-badge', livePool.spec.shortLabel)
        );
        card.append(cardHdr, makeEl('div', 'agy-am-card-desc', prop.formattedReason || prop.reason || ''));
        if (livePool.quotaBlocked) {
          card.appendChild(
            makeEl(
              'div',
              'agy-am-warn-note',
              offerCarbonFallback
                ? tr(
                    `${livePool.spec.poolLabel} 配额低于熔断水位；建议改用 Gemini 4 Carbon (High) 审查（0 Claude 消耗）`,
                    `${livePool.spec.poolLabel} quota below floor; recommend Gemini 4 Carbon (High) fallback (0 Claude cost)`
                  )
                : tr(
                    `${livePool.spec.poolLabel} 配额低于熔断水位，已暂停自动拉起（仍可手动发起）`,
                    `${livePool.spec.poolLabel} quota below breaker floor; manual confirmation required`
                  )
            )
          );
        }
        const row = makeEl('div', 'agy-am-btn-row');
        if (offerCarbonFallback) {
          const goCarbonBtn = makeEl(
            'button',
            'agy-am-btn is-primary',
            tr('改用 Carbon High 审查', 'Review with Carbon High')
          );
          goCarbonBtn.type = 'button';
          goCarbonBtn.setAttribute('data-agy-auto-action', 'review-carbon');
          const goOpusBtn = makeEl('button', 'agy-am-btn is-ghost', tr('仍用 Opus', 'Use Opus'));
          goOpusBtn.type = 'button';
          goOpusBtn.setAttribute('data-agy-auto-action', 'review');
          const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
          disBtn.type = 'button';
          disBtn.setAttribute('data-agy-auto-action', 'dismiss-review');
          row.append(goCarbonBtn, goOpusBtn, disBtn);
        } else {
          const goBtn = makeEl(
            'button',
            'agy-am-btn is-primary',
            tr(`发起 ${livePool.spec.shortLabel} 审查`, `Review with ${livePool.spec.shortLabel}`)
          );
          goBtn.type = 'button';
          goBtn.setAttribute('data-agy-auto-action', 'review');
          const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
          disBtn.type = 'button';
          disBtn.setAttribute('data-agy-auto-action', 'dismiss-review');
          row.append(goBtn, disBtn);
        }
        card.appendChild(row);
        frag.appendChild(card);
      }
    }

    // 2c-bis. Worktree Verify & Land Signal (only when settled on user input)
    if (!isBusy && verifyLand?.active) {
      const cardTone = verifyLand.statusKind === 'ready' ? 'is-ready' : verifyLand.hasConflict ? 'is-danger' : 'is-warn';
      const card = makeEl('div', `agy-am-card ${cardTone}`);
      const hdr = makeEl('div', 'agy-am-card-hdr');
      hdr.append(
        makeEl('div', 'agy-am-card-title', verifyLand.headline || tr('工作树验收就绪', 'Verify & Land Ready')),
        makeEl('span', 'agy-am-card-badge', verifyLand.badgeText || tr('合入', 'Land'))
      );
      card.append(hdr, makeEl('div', 'agy-am-card-desc', verifyLand.summary || ''));
      const row = makeEl('div', 'agy-am-btn-row');
      const openBtn = makeEl('button', 'agy-am-btn is-primary', tr('打开验收并合入', 'Open Verify & Land'));
      openBtn.type = 'button';
      openBtn.setAttribute('data-agy-auto-action', 'open-verify-land');
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-verify-land');
      row.append(openBtn, disBtn);
      card.appendChild(row);
      frag.appendChild(card);
    }

    // 2d. Pending Auto-Compact (allowed during timer waits, blocked only when generating/subagent/waiting)
    if (!handoffBusy && compact?.available && compact.request) {
      const card = makeEl('div', 'agy-am-card is-compact');
      card.append(
        makeEl('div', 'agy-am-card-title', `⚡ ${compact.label || tr('建议压缩上下文', 'Compact Ready')}`),
        makeEl('div', 'agy-am-card-desc', compact.tip || '')
      );
      const row = makeEl('div', 'agy-am-btn-row');
      const goBtn = makeEl('button', 'agy-am-btn is-primary', tr('趁热执行 /compact', 'Run /compact'));
      goBtn.type = 'button';
      goBtn.disabled = Boolean(compact.inFlight);
      goBtn.setAttribute('data-agy-auto-action', 'compact');
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-compact');
      row.append(goBtn, disBtn);
      card.appendChild(row);
      frag.appendChild(card);
    }

    // 2e. Compaction & Lineage Charter Handoff Card (extracted leaf renderer)
    appendHandoffCardsToFragment(frag, {
      cid,
      handoff,
      isZh,
      isRunning: Boolean(isRunning || handoffBusy),
      handoffController,
    });

    actionsWrap.replaceChildren(frag);
    actionsWrap.hidden = actionsWrap.childNodes.length === 0;
  }

  function syncActiveHandoffControls(actionsWrap, snap, handoffBusyNow, tr) {
    const launchBtn = actionsWrap.querySelector('[data-agy-auto-action="handoff-launch"]');
    if (launchBtn) {
      const handoffInFlight = Boolean(snap.handoff?.inFlight);
      launchBtn.disabled = Boolean(handoffInFlight || handoffBusyNow);
      setLeafText(
        launchBtn,
        handoffInFlight
          ? tr('正在新建并交接…', 'Handing off…')
          : handoffBusyNow
            ? tr('等待回复完成', 'Wait for reply')
            : tr('一键新建并交接', 'Start Handoff')
      );
    }
    const copyBtn = actionsWrap.querySelector('[data-agy-auto-action="handoff-copy"]');
    if (copyBtn) copyBtn.disabled = Boolean(snap.handoff?.inFlight);
    const handoffCard = launchBtn?.closest?.('.agy-am-card') || null;
    if (handoffCard) {
      const existingFb = handoffCard.querySelector('.agy-am-feedback');
      const fbText = snap.handoff?.feedback?.text || '';
      if (fbText) {
        const fbEl = existingFb || makeEl('div', 'agy-am-feedback');
        setLeafText(fbEl, fbText);
        setAttr(fbEl, 'data-tone', snap.handoff?.feedback?.tone || 'ok');
        if (!existingFb) handoffCard.appendChild(fbEl);
      } else if (existingFb) {
        existingFb.remove();
      }
    }
  }

  function renderMenuContents({ force = false, focusSection = undefined, snapArg = null } = {}) {
    if (disposedNow() || typeof document === 'undefined') return false;
    const pop = ensureMenuEl();
    const parts = menuParts;
    if (!parts) return false;

    if (focusSection !== undefined) {
      activeFocusSection = focusSection || '';
    }

    const snap = snapArg || collectSignals(getActiveRouteCid());
    lastMenuSnap = snap;
    const { cid, prefs, profileState, review, compact, isZh, isRunning, isBusy, isHandoffBusy: handoffBusy } = snap;
    const busyNow = Boolean(isRunning || isBusy);
    const handoffBusyNow = Boolean(isRunning || handoffBusy);
    const tr = (zh, en) => (isZh ? zh : en);
    const selectedModel = normalizeReviewerModel(prefs.opusGateModel, 'opus');
    const livePool = review?.computePoolState
      ? review.computePoolState(selectedModel)
      : {
          spec: REVIEWER_META[selectedModel],
          fiveHourPct: null,
          weeklyPct: null,
          quotaBlocked: false,
          quotaText: REVIEWER_META[selectedModel].shortLabel,
        };

    setAttr(pop, 'aria-label', tr('自治护航控制面板', 'Autonomy Control'));
    setAttr(pop, 'data-reviewer-model', selectedModel);
    setAttr(pop, 'data-profile', profileState.baseProfile);

    // 1. Header (in-place leaf updates)
    setLeafText(parts.titleEl, tr('自治护航', 'Autonomy'));
    parts.statusChipEl.classList.toggle('is-custom', Boolean(profileState.isCustom));
    setAttr(parts.statusChipEl, 'data-profile', profileState.baseProfile);
    renderAutonomyIconInto(parts.statusChipIcoEl, profileState.baseProfile, {
      size: 11.5,
      className: 'agy-am-chip-svg',
    });
    setLeafText(
      parts.statusChipLblEl,
      `${getProfileDisplayLabel(profileState.baseProfile, isZh)}${profileState.isCustom ? tr(' · 自定义', ' · Custom') : ''}`
    );
    setAttr(parts.closeBtn, 'aria-label', tr('关闭', 'Close'));

    // 2. Dynamic Context Cards (reconciled only when cardsSig changes, never mid-input or mid-click)
    const cardsSig = computeContextCardsSig({
      cid,
      isZh,
      isRunning,
      isBusy: busyNow,
      isHandoffBusy: handoffBusyNow,
      selectedModel,
      livePool,
      resume: snap.resume,
      review,
      compact,
      handoff: snap.handoff,
      verifyLand: snap.verifyLand,
    });
    let cardsRebuilt = false;
    if (force || cardsSig !== lastCardsSig) {
      const editingInput =
        !force &&
        parts.actionsWrap.contains(document.activeElement) &&
        Boolean(document.activeElement?.matches?.('input, textarea, select'));
      if (editingInput) {
        syncActiveHandoffControls(parts.actionsWrap, snap, handoffBusyNow, tr);
        pendingMenuRefresh = true;
      } else if (!force && pointerDownInMenu) {
        pendingMenuRefresh = true;
      } else {
        const prevScroll = pop.scrollTop || 0;
        rebuildContextCards(parts.actionsWrap, snap, livePool, selectedModel);
        lastCardsSig = cardsSig;
        cardsRebuilt = true;
        if (prevScroll > 0 && pop.scrollTop !== prevScroll) {
          pop.scrollTop = prevScroll;
        }
      }
    }

    // 3. Autonomy Profile 3-Way Switcher
    setLeafText(parts.profLblEl, tr('自治档位', 'Autonomy Profile'));
    parts.resetBtn.hidden = !profileState.isCustom;
    setLeafText(parts.resetBtn, tr('还原预设', 'Reset'));
    setAttr(parts.profGrid, 'aria-label', tr('自治档位', 'Autonomy Profile'));
    const profileMeta = {
      solo: [tr('专注', 'Solo'), tr('最小打扰 · 保留续跑与交接', 'Minimal · Resume & handoff')],
      guarded: [tr('护航', 'Guarded'), tr('低摩擦提示 · 默认推荐', 'Balanced · Non-blocking')],
      fleet: [tr('舰队', 'Fleet'), tr('多线并行 · 非阻断复核与热压缩', 'Parallel · Non-blocking review & compact')],
    };
    for (const key of ['solo', 'guarded', 'fleet']) {
      const btn = parts.profileBtns[key];
      const lblSpan = parts.profileBtnLbls[key];
      const [lbl, desc] = profileMeta[key];
      const active = profileState.baseProfile === key;
      btn.classList.toggle('is-active', active);
      setAttr(btn, 'aria-checked', active ? 'true' : 'false');
      if (btn.title !== desc) btn.title = desc;
      setLeafText(lblSpan, lbl);
    }

    // 4. Reviewer Model Switch + Live Pool Quota
    parts.revSection.classList.toggle('is-focus', activeFocusSection === 'review');
    setLeafText(parts.revLblEl, tr('审查模型 (High)', 'Review Model (High)'));
    const qParts = [];
    if (livePool.fiveHourPct !== null && livePool.fiveHourPct !== undefined) {
      qParts.push(`5h ${Math.round(livePool.fiveHourPct)}%`);
    }
    if (livePool.weeklyPct !== null && livePool.weeklyPct !== undefined) {
      qParts.push(`${tr('周', 'Wk')} ${Math.round(livePool.weeklyPct)}%`);
    }
    if (qParts.length > 0) {
      parts.quotaChipEl.hidden = false;
      parts.quotaChipEl.classList.toggle('is-low', Boolean(livePool.quotaBlocked));
      setLeafText(parts.quotaChipEl, qParts.join(' · '));
    } else if (!parts.quotaChipEl.hidden) {
      parts.quotaChipEl.hidden = true;
      setLeafText(parts.quotaChipEl, '');
    }
    setAttr(parts.revGrid, 'aria-label', tr('审查模型', 'Review Model'));
    for (const key of ['carbon', 'opus', 'codex']) {
      const btn = parts.modelBtns[key];
      const active = selectedModel === key;
      btn.classList.toggle('is-active', active);
      setAttr(btn, 'aria-pressed', active ? 'true' : 'false');
    }

    // 5. Quick Actions Footer
    const showManualRev = Boolean(cid && !review?.activeReview && (!review?.proposal || busyNow));
    const carbonFootPool =
      selectedModel === 'opus' && livePool.quotaBlocked ? review?.computePoolState?.('carbon') || null : null;
    const showManualCarbon = Boolean(showManualRev && carbonFootPool && !carbonFootPool.quotaBlocked);
    parts.manualRevBtn.hidden = !showManualRev;
    parts.manualRevBtn.disabled = Boolean(busyNow);
    setLeafText(
      parts.manualRevLblEl,
      showManualCarbon ? tr('Opus 审查', 'Opus Review') : tr('手动审查', 'Review')
    );
    parts.manualCarbonRevBtn.hidden = !showManualCarbon;
    parts.manualCarbonRevBtn.disabled = Boolean(busyNow);
    setLeafText(parts.manualCarbonRevLblEl, tr('Carbon 审查', 'Carbon Review'));

    const showManualAc = Boolean(cid && (!compact?.available || busyNow));
    parts.manualAcBtn.hidden = !showManualAc;
    parts.manualAcBtn.disabled = Boolean(busyNow);
    setLeafText(parts.manualAcLblEl, tr('压缩', 'Compact'));

    setLeafText(parts.settingsBtn, tr('设置…', 'Settings…'));

    return cardsRebuilt;
  }

  function openMenu({ anchorEl = null, section = '' } = {}) {
    if (disposedNow() || typeof document === 'undefined') return;
    const anchor =
      anchorEl ||
      document.getElementById(AUTONOMY_PILL_ID) ||
      document.getElementById('ag-claude-ctx-ring') ||
      getMainBox?.()?.querySelector('.agy-composer-footer');
    if (!anchor) return;
    menuOpen = true;
    const cid = getActiveRouteCid();
    reviewController?.fetchStatus?.(cid || '', { force: false });
    if (cid) handoffController?.fetchStatus?.(cid, false);
    const pop = ensureMenuEl();
    renderMenuContents({ force: true, focusSection: section || '' });
    setAttr(pop, 'data-open', 'true');
    positionMenu(anchor);
    const pill = document.getElementById(AUTONOMY_PILL_ID);
    if (pill) setAttr(pill, 'data-menu-open', '1');
  }

  const onDocClick = (e) => {
    if (!menuOpen) return;
    const pill = document.getElementById(AUTONOMY_PILL_ID);
    if (menuEl?.contains(e.target) || pill?.contains(e.target)) return;
    closeMenu();
  };
  const onWinPointerRelease = () => {
    if (!pointerDownInMenu) return;
    pointerDownInMenu = false;
    if (pendingMenuRefresh && menuOpen && !disposedNow()) {
      pendingMenuRefresh = false;
      scheduleDeferredMenuRefresh();
    }
  };
  const onDocKey = (e) => {
    if (!menuOpen || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  };
  const onWinResize = () => {
    if (disposedNow() || !menuOpen) return;
    if (resizeRaf || typeof requestAnimationFrame !== 'function') {
      if (typeof requestAnimationFrame !== 'function') {
        const pill = document.getElementById(AUTONOMY_PILL_ID);
        if (pill) positionMenu(pill);
      }
      return;
    }
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (disposedNow() || !menuOpen) return;
      const pill = document.getElementById(AUTONOMY_PILL_ID);
      if (pill) positionMenu(pill);
    });
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('mousedown', onDocClick, true);
    document.addEventListener('keydown', onDocKey, true);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('mouseup', onWinPointerRelease, true);
    window.addEventListener('blur', onWinPointerRelease);
    window.addEventListener('resize', onWinResize, { passive: true });
  }

  function dispose() {
    closeMenu();
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('mousedown', onDocClick, true);
      document.removeEventListener('keydown', onDocKey, true);
      document.getElementById(AUTONOMY_MENU_ID)?.remove();
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('mouseup', onWinPointerRelease, true);
      window.removeEventListener('blur', onWinPointerRelease);
      window.removeEventListener('resize', onWinResize);
    }
    menuEl = null;
    menuParts = null;
    lastMenuSnap = null;
    lastCardsSig = '';
  }

  return {
    isOpen: () => menuOpen,
    getMenuEl: () => menuEl,
    getLastMenuSnap: () => lastMenuSnap,
    openMenu,
    closeMenu,
    positionMenu,
    renderMenuContents,
    dispose,
  };
}
