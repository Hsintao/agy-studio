/**
 * Unified Row-1 Autonomy Status Capsule (`#agy-autonomy-pill`) & Action Popover (`#agy-autonomy-menu`):
 * - Single-observer MagaKernel citizen (zero standalone MutationObserver).
 * - Consolidates Resume, Review Gate, Auto-Compact, and Compaction Handoff (`G >= 3`) into ONE calm
 *   Row-1 `<div>` capsule (`OWN_ROW1_PILL_IDS`) that never steals `:scope > button:first-of-type`.
 * - Priority hierarchy: `reviewing` > `resume` > `review` > `compact` > `handoff` > `idle` (profile).
 * - Reserves `inboxCount` (default 0) + `setInboxCount()` / `agy:autonomy-inbox-count` for Wave 2 Decision Inbox.
 */
import { markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { getActiveRouteCid, isComposerRunning, isZhUi, L } from '../core/env.mjs';
import { resolveAutonomyProfileState } from '../shared/prefs-schema.mjs';
import { REVIEWER_META, normalizeReviewerModel } from './opus-gate-pill.mjs';

export const AUTONOMY_PILL_ID = 'agy-autonomy-pill';
export const AUTONOMY_MENU_ID = 'agy-autonomy-menu';

export const LEGACY_ROW1_NODE_IDS = Object.freeze([
  'agy-resume-pill',
  'agy-opus-gate-pill',
  'agy-opus-gate-menu',
  'agy-auto-compact-pill',
  'agy-anchors-pill',
  'agy-anchors-menu',
]);

export function cleanupLegacyRow1Pills(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.getElementById !== 'function') return 0;
  let removed = 0;
  for (const id of LEGACY_ROW1_NODE_IDS) {
    const el = doc.getElementById(id);
    if (el) {
      try {
        el.remove();
        removed += 1;
      } catch {}
    }
  }
  return removed;
}

export function normalizeInboxCount(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(99, Math.floor(n));
}

export function getProfileDisplayLabel(profile, isZh = false) {
  if (profile === 'solo') return isZh ? '专注' : 'Solo';
  if (profile === 'fleet') return isZh ? '舰队' : 'Fleet';
  return isZh ? '护航' : 'Guarded';
}

/**
 * Pure priority & presentation resolver for `#agy-autonomy-pill`.
 * Priority: reviewing > resume > review > compact > handoff (G >= 3) > idle (profile + optional inbox badge).
 */
export function resolveAutonomyPillViewModel(input = {}) {
  const isZh = Boolean(input.isZh);
  const tr = (zh, en) => (isZh ? zh : en);
  const cid = String(input.cid || '');
  const profileState =
    input.profileState ||
    resolveAutonomyProfileState(input.prefs || { autonomyProfile: input.profile || 'guarded' });
  const profile = profileState.baseProfile || 'guarded';
  const isCustom = Boolean(profileState.isCustom);
  const inboxCount = normalizeInboxCount(input.inboxCount);

  const activeReview = input.review?.activeReview || null;
  const resumeAvail = Boolean(cid && input.resume?.available);
  const reviewProp = cid && !activeReview ? input.review?.proposal || null : null;
  const compactAvail = Boolean(cid && input.compact?.available && input.compact?.request);
  const handoffRec = Boolean(cid && input.handoff?.enabled && Number(input.handoff?.compactionCount || 0) >= 3);
  const handoffGen = Math.max(0, Number(input.handoff?.compactionCount || 0));

  const readyActionCount =
    (resumeAvail ? 1 : 0) +
    (reviewProp ? 1 : 0) +
    (compactAvail ? 1 : 0) +
    (handoffRec ? 1 : 0);

  const profileLbl = getProfileDisplayLabel(profile, isZh);
  const customSuffix = isCustom ? (isZh ? ' · 自定义覆盖' : ' · Custom overrides') : '';

  if (activeReview) {
    const revModel = activeReview.model === 'carbon' ? 'carbon' : 'opus';
    const label =
      revModel === 'carbon'
        ? tr('Carbon 审查中', 'Carbon Reviewing')
        : tr('Opus 审查中', 'Opus Reviewing');
    return {
      cid,
      state: 'reviewing',
      tone: 'reviewing',
      profile,
      isCustom,
      inboxCount,
      icon: '✦',
      label,
      tightLabel: revModel === 'carbon' ? 'Carbon' : 'Opus',
      badgeText: inboxCount > 0 ? String(inboxCount) : '',
      tip: activeReview.tip || label,
      canDismiss: false,
      dismissTarget: '',
      reviewing: true,
      reviewerModel: revModel,
      quotaBlocked: false,
      linkedOpen: Boolean(activeReview.linkedOpen),
      readyActionCount,
    };
  }

  if (resumeAvail) {
    const extra = readyActionCount - 1 + inboxCount;
    return {
      cid,
      state: 'resume',
      tone: 'warn',
      profile,
      isCustom,
      inboxCount,
      icon: '▶',
      label: tr('继续任务', 'Resume'),
      tightLabel: tr('续跑', 'Resume'),
      badgeText: extra > 0 ? (inboxCount > 0 ? String(inboxCount) : `+${extra}`) : '',
      tip: input.resume.tip || tr('检测到未完成任务，点击展开操作', 'Unfinished task detected'),
      canDismiss: true,
      dismissTarget: 'resume',
      reviewing: false,
      reviewerModel: input.review?.defaultModel || 'opus',
      quotaBlocked: false,
      linkedOpen: false,
      readyActionCount,
    };
  }

  if (reviewProp) {
    const extra = readyActionCount - 1 + inboxCount;
    const revModel = normalizeReviewerModel(reviewProp.model || input.review?.defaultModel, 'opus');
    const quotaBlocked = Boolean(reviewProp.quotaBlocked);
    return {
      cid,
      state: 'review',
      tone: quotaBlocked ? 'danger' : 'review',
      profile,
      isCustom,
      inboxCount,
      icon: '✦',
      label: quotaBlocked ? tr('审查配额紧', 'Review · Low Quota') : tr('请求审查', 'Review'),
      tightLabel: tr('审查', 'Review'),
      badgeText: extra > 0 ? (inboxCount > 0 ? String(inboxCount) : `+${extra}`) : '',
      tip: reviewProp.tip || tr('有待确认的审查建议', 'Review checkpoint ready'),
      canDismiss: true,
      dismissTarget: 'review',
      dismissPayload: reviewProp,
      reviewing: false,
      reviewerModel: revModel,
      quotaBlocked,
      linkedOpen: false,
      readyActionCount,
    };
  }

  if (compactAvail) {
    const extra = readyActionCount - 1 + inboxCount;
    const pct = Number(input.compact?.ctxPct || input.compact?.request?.ctxPct || 0);
    return {
      cid,
      state: 'compact',
      tone: 'compact',
      profile,
      isCustom,
      inboxCount,
      icon: '⚡',
      label: pct > 0 ? tr(`建议压缩 (${pct}%)`, `Compact (${pct}%)`) : tr('建议压缩', 'Compact'),
      tightLabel: pct > 0 ? `${pct}%` : tr('压缩', 'Compact'),
      badgeText: extra > 0 ? (inboxCount > 0 ? String(inboxCount) : `+${extra}`) : '',
      tip: input.compact.tip || tr('建议趁热执行 /compact', 'Suggested /compact while cache is warm'),
      canDismiss: true,
      dismissTarget: 'compact',
      dismissPayload: input.compact?.request || null,
      reviewing: false,
      reviewerModel: input.review?.defaultModel || 'opus',
      quotaBlocked: false,
      linkedOpen: false,
      readyActionCount,
    };
  }

  if (handoffRec) {
    return {
      cid,
      state: 'handoff',
      tone: 'warn',
      profile,
      isCustom,
      inboxCount,
      icon: '⚓',
      label: tr(`G${handoffGen} · 建议换窗`, `G${handoffGen} · Handoff`),
      tightLabel: `G${handoffGen}`,
      badgeText: inboxCount > 0 ? String(inboxCount) : '',
      tip: tr(
        `当前会话已历经 G=${handoffGen} 次压缩，点击打开无损里程碑交接`,
        `Compaction G=${handoffGen}; click to open Milestone Handoff`
      ),
      canDismiss: false,
      dismissTarget: '',
      reviewing: false,
      reviewerModel: input.review?.defaultModel || 'opus',
      quotaBlocked: false,
      linkedOpen: false,
      readyActionCount,
    };
  }

  const idleIcon = profile === 'fleet' ? '◈' : profile === 'solo' ? '○' : '◉';
  return {
    cid,
    state: 'idle',
    tone: 'neutral',
    profile,
    isCustom,
    inboxCount,
    icon: idleIcon,
    label: profileLbl,
    tightLabel: profileLbl,
    badgeText: inboxCount > 0 ? String(inboxCount) : '',
    tip: `${tr('自治档位', 'Autonomy Profile')}: ${profileLbl}${customSuffix}${
      inboxCount > 0 ? ` · ${tr(`${inboxCount} 项待决策`, `${inboxCount} pending`)}` : ''
    }`,
    canDismiss: false,
    dismissTarget: '',
    reviewing: false,
    reviewerModel: input.review?.defaultModel || 'opus',
    quotaBlocked: false,
    linkedOpen: false,
    readyActionCount: 0,
  };
}

export function createAutonomyPillRuntime({
  studioPrefs,
  motionThemes,
  resumeController,
  reviewController,
  compactController,
  handoffController,
  getInboxCount,
  onOpenInbox,
} = {}) {
  const PILL_ID = AUTONOMY_PILL_ID;
  const MENU_ID = AUTONOMY_MENU_ID;

  let disposed = false;
  let menuOpen = false;
  let menuEl = null;
  let prevCid = '';
  let localInboxCount = 0;
  let lastViewModel = null;
  let fxRaf = 0;
  let fxActiveModel = '';
  let fxClock = 0;
  let fxFlow = 0;
  let fxLastTs = 0;
  let fxCanvas = null;
  let fxTickFn = null;

  function readInboxCount() {
    if (typeof getInboxCount === 'function') {
      try {
        return normalizeInboxCount(getInboxCount());
      } catch {}
    }
    return localInboxCount;
  }

  function setInboxCount(next) {
    const norm = normalizeInboxCount(next);
    if (norm === localInboxCount) return norm;
    localInboxCount = norm;
    if (!disposed) sync();
    return norm;
  }

  function isLightTheme() {
    if (typeof document !== 'object' || !document.documentElement) return false;
    const root = document.documentElement;
    if (root.getAttribute('data-ag-theme-mode') === 'dark') return false;
    if (root.classList.contains('dark')) return false;
    if (document.body?.classList?.contains('dark')) return false;
    return true;
  }

  function getMainBox() {
    return (
      document.getElementById('antigravity.agentSidePanelInputBox') ||
      document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]')
    );
  }

  function stopFxLoop() {
    if (fxRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(fxRaf);
    }
    fxRaf = 0;
    fxActiveModel = '';
    fxLastTs = 0;
    fxCanvas = null;
    fxTickFn = null;
  }

  function paintFxFrame(canvas, model) {
    if (disposed || !canvas) return false;
    let mt = null;
    try {
      mt = typeof motionThemes === 'function' ? motionThemes() : motionThemes;
    } catch {
      mt = null;
    }
    if (!mt) return false;
    let ctx = null;
    try {
      ctx = canvas.getContext?.('2d') || null;
    } catch {
      ctx = null;
    }
    if (!ctx) return false;

    const rect = canvas.parentElement?.getBoundingClientRect?.() || canvas.getBoundingClientRect?.() || { width: 0, height: 0 };
    const w = rect.width > 0 ? Math.round(rect.width) : 116;
    const h = rect.height > 0 ? Math.round(rect.height) : 28;
    const dpr = Math.min((typeof window === 'object' && window.devicePixelRatio) || 1, 2);
    const pxW = Math.max(1, Math.round(w * dpr));
    const pxH = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;
    if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const prefs = studioPrefs?.get?.() || {};
    const pal = model === 'carbon' ? mt.GEMINI_PALETTES?.carbon : mt.CLAUDE_PALETTES?.opus;
    const isLight = isLightTheme();
    if (model === 'carbon' && typeof mt.paintGeminiSlider === 'function') {
      mt.paintGeminiSlider(ctx, pal, prefs.geminiTheme || 'physical', w, h, fxFlow, fxClock, 0.78, { isLight });
    } else if (typeof mt.paintClaudeSlider === 'function') {
      mt.paintClaudeSlider(ctx, pal, prefs.claudeTheme || 'matrix', w, h, fxFlow, fxClock, 0.76, { isLight });
    }
    return { mt, pal, prefs };
  }

  function startFxLoop(canvas, model) {
    if (disposed || !canvas) return;
    const prefs = studioPrefs?.get?.() || {};
    const motionLevel = prefs.motionLevel || 'full';
    const effortMotion = prefs.effortMotion || 'full';
    const mediaReduced = Boolean(typeof window === 'object' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const staticOnly = motionLevel === 'off' || effortMotion === 'off' || mediaReduced;

    if (fxCanvas === canvas && fxActiveModel === model && (fxRaf || fxTickFn || staticOnly)) {
      if (staticOnly) {
        if (fxRaf || fxTickFn) stopFxLoop();
        paintFxFrame(canvas, model);
      }
      return;
    }

    stopFxLoop();
    const painted = paintFxFrame(canvas, model);
    if (!painted || staticOnly || typeof requestAnimationFrame !== 'function') return;

    fxCanvas = canvas;
    fxActiveModel = model;
    fxLastTs = 0;

    const tickFx = (ts) => {
      if (disposed || fxCanvas !== canvas || !canvas.isConnected) {
        stopFxLoop();
        return;
      }
      if (typeof document === 'object' && document.hidden) {
        fxRaf = 0;
        fxLastTs = 0;
        return;
      }
      const curPrefs = studioPrefs?.get?.() || {};
      const curMotion = curPrefs.motionLevel || 'full';
      const curEffort = curPrefs.effortMotion || 'full';
      const curMediaReduced = Boolean(typeof window === 'object' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      if (curMotion === 'off' || curEffort === 'off' || curMediaReduced) {
        paintFxFrame(canvas, fxActiveModel);
        stopFxLoop();
        return;
      }
      const dt = fxLastTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - fxLastTs) / 1000)) : 0.016;
      fxLastTs = ts;
      const slow = curMotion === 'reduced' ? 0.45 : 1;
      const speedMul = Number(painted.pal?.speedMul || 1);
      fxClock += dt * slow;
      fxFlow += dt * slow * speedMul;
      paintFxFrame(canvas, fxActiveModel);
      fxRaf = requestAnimationFrame(tickFx);
    };
    fxTickFn = tickFx;
    if (typeof document === 'object' && document.hidden) {
      fxRaf = 0;
    } else {
      fxRaf = requestAnimationFrame(tickFx);
    }
  }

  function closeMenu() {
    menuOpen = false;
    if (menuEl) menuEl.removeAttribute('data-open');
    const pill = typeof document !== 'undefined' ? document.getElementById(PILL_ID) : null;
    if (pill) setAttr(pill, 'data-menu-open', '0');
  }

  function ensureMenuEl() {
    if (menuEl && menuEl.isConnected) return menuEl;
    menuEl = document.getElementById(MENU_ID);
    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.id = MENU_ID;
      menuEl.className = 'agy-autonomy-popover';
      markOwn(menuEl);
      menuEl.setAttribute('role', 'dialog');
      menuEl.setAttribute('aria-label', L('自治护航控制面板', 'Autonomy Control'));
      menuEl.setAttribute('data-ag-i18n-ignore', '1');
      menuEl.setAttribute('data-no-drag', '');
      document.body.appendChild(menuEl);
    } else {
      markOwn(menuEl);
    }
    return menuEl;
  }

  function positionMenu(anchorEl) {
    const pop = ensureMenuEl();
    if (!anchorEl) return;
    const r = anchorEl.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return;
    const popW = pop.offsetWidth || 312;
    const left = Math.round(Math.max(10, Math.min(r.left, window.innerWidth - popW - 12)));
    const bottom = Math.round(Math.max(10, window.innerHeight - r.top + 8));
    pop.style.left = `${left}px`;
    pop.style.bottom = `${bottom}px`;
  }

  function applyProfileWithPluginSync(nextProfile) {
    const prev = studioPrefs?.get?.() || {};
    if (typeof studioPrefs?.applyAutonomyProfile === 'function') {
      studioPrefs.applyAutonomyProfile(nextProfile);
    } else {
      studioPrefs?.patch?.({ autonomyProfile: nextProfile });
    }
    const after = studioPrefs?.get?.() || {};
    if (typeof window?.__agProjectCall === 'function') {
      if (prev.opusGateMode === 'off' && after.opusGateMode !== 'off') {
        window.__agProjectCall('syncOpusGatePlugin', {}, 5000).catch(() => {});
      }
      if (prev.autoCompactMode === 'off' && after.autoCompactMode !== 'off') {
        window.__agProjectCall('syncAutoCompactPlugin', {}, 5000).catch(() => {});
      }
      if (prev.anchorsMode === 'off' && after.anchorsMode !== 'off') {
        window.__agProjectCall('syncAnchorsPlugin', {}, 5000).catch(() => {});
      }
    }
  }

  function collectSignals(cid = getActiveRouteCid()) {
    const prefs = studioPrefs?.get?.() || {};
    const profileState = resolveAutonomyProfileState(prefs);
    const resume = resumeController?.getSignal?.(cid) || null;
    const review = reviewController?.getSignal?.(cid) || null;
    const compact = compactController?.getSignal?.(cid) || null;
    const handoff = handoffController?.getSignal?.(cid) || null;
    const inboxCount = readInboxCount();
    const isZh = isZhUi();
    const isRunning = isComposerRunning();
    const vm = resolveAutonomyPillViewModel({
      cid,
      prefs,
      profileState,
      inboxCount,
      isZh,
      isRunning,
      resume,
      review,
      compact,
      handoff,
    });
    return { cid, prefs, profileState, resume, review, compact, handoff, inboxCount, isZh, isRunning, vm };
  }

  function makeEl(tag, className, text = null) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== null) setLeafText(el, text);
    return el;
  }

  function renderMenuContents({ force = false, focusSection = '' } = {}) {
    if (disposed || typeof document === 'undefined') return;
    const pop = ensureMenuEl();
    if (
      !force &&
      pop.contains(document.activeElement) &&
      document.activeElement?.matches?.('input, textarea, select')
    ) {
      return;
    }

    const snap = collectSignals(getActiveRouteCid());
    const { cid, prefs, profileState, resume, review, compact, handoff, isZh, isRunning, vm } = snap;
    const tr = (zh, en) => (isZh ? zh : en);
    const selectedModel = normalizeReviewerModel(prefs.opusGateModel, 'opus');
    const livePool = review?.computePoolState
      ? review.computePoolState(selectedModel)
      : { spec: REVIEWER_META[selectedModel], fiveHourPct: null, weeklyPct: null, quotaBlocked: false, quotaText: REVIEWER_META[selectedModel].shortLabel };

    setAttr(pop, 'data-reviewer-model', selectedModel);
    setAttr(pop, 'data-profile', profileState.baseProfile);
    pop.replaceChildren();

    // 1. Header
    const hdr = makeEl('div', 'agy-am-hdr');
    const titleWrap = makeEl('div', 'agy-am-title-wrap');
    titleWrap.append(
      makeEl('span', 'agy-am-title', tr('自治护航', 'Autonomy')),
      makeEl(
        'span',
        `agy-am-status-chip${profileState.isCustom ? ' is-custom' : ''}`,
        `${getProfileDisplayLabel(profileState.baseProfile, isZh)}${profileState.isCustom ? tr(' · 自定义', ' · Custom') : ''}`
      )
    );
    const closeBtn = makeEl('button', 'agy-am-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', tr('关闭', 'Close'));
    closeBtn.addEventListener('click', () => closeMenu());
    hdr.append(titleWrap, closeBtn);
    pop.appendChild(hdr);

    // 2. Active Contextual Action Cards (priority ordered)
    const actionsWrap = makeEl('div', 'agy-am-context-stack');

    // 2a. Active Review Subagent
    if (review?.activeReview) {
      const card = makeEl('div', 'agy-am-card is-reviewing');
      const revTitle =
        review.activeReview.model === 'carbon'
          ? tr('✦ Carbon High 审查进行中', '✦ Carbon High Reviewing')
          : tr('✦ Opus High 审查进行中', '✦ Opus High Reviewing');
      card.append(
        makeEl('div', 'agy-am-card-title', revTitle),
        makeEl('div', 'agy-am-card-desc', review.activeReview.tip || '')
      );
      const row = makeEl('div', 'agy-am-btn-row');
      const openBtn = makeEl('button', 'agy-am-btn is-primary', tr('查看审查侧栏', 'Open Reviewer Panel'));
      openBtn.type = 'button';
      openBtn.setAttribute('data-agy-auto-action', 'open-review');
      openBtn.addEventListener('click', () => {
        closeMenu();
        reviewController?.openActiveReview?.(cid);
      });
      row.appendChild(openBtn);
      card.appendChild(row);
      actionsWrap.appendChild(card);
    }

    // 2b. Interrupted Resume
    if (resume?.available) {
      const card = makeEl('div', 'agy-am-card is-warn');
      card.append(
        makeEl('div', 'agy-am-card-title', tr('▶ 检测到任务意外中断', '▶ Interrupted Task Ready')),
        makeEl('div', 'agy-am-card-desc', resume.reasonText || '')
      );
      const row = makeEl('div', 'agy-am-btn-row');
      const goBtn = makeEl('button', 'agy-am-btn is-primary', tr('继续任务', 'Resume Task'));
      goBtn.type = 'button';
      goBtn.setAttribute('data-agy-auto-action', 'resume');
      goBtn.addEventListener('click', () => {
        closeMenu();
        resumeController?.triggerResume?.(cid, resume.lastIdx);
      });
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-resume');
      disBtn.addEventListener('click', () => {
        resumeController?.dismissResume?.(cid, resume.lastIdx);
        renderMenuContents({ force: true });
      });
      row.append(goBtn, disBtn);
      card.appendChild(row);
      actionsWrap.appendChild(card);
    }

    // 2c. Pending Review Proposal
    if (review?.proposal) {
      const prop = review.proposal;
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
            tr(
              `${livePool.spec.poolLabel} 配额低于熔断水位，已暂停自动拉起（仍可手动发起）`,
              `${livePool.spec.poolLabel} quota below breaker floor; manual confirmation required`
            )
          )
        );
      }
      const row = makeEl('div', 'agy-am-btn-row');
      const goBtn = makeEl(
        'button',
        'agy-am-btn is-primary',
        tr(`发起 ${livePool.spec.shortLabel} 审查`, `Review with ${livePool.spec.shortLabel}`)
      );
      goBtn.type = 'button';
      goBtn.setAttribute('data-agy-auto-action', 'review');
      goBtn.addEventListener('click', () => {
        closeMenu();
        void reviewController?.runReview?.(prop.kind || 'review', selectedModel);
      });
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-review');
      disBtn.addEventListener('click', () => {
        reviewController?.dismissProposal?.(cid, prop);
        renderMenuContents({ force: true });
      });
      row.append(goBtn, disBtn);
      card.appendChild(row);
      actionsWrap.appendChild(card);
    }

    // 2d. Pending Auto-Compact
    if (compact?.available && compact.request) {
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
      goBtn.addEventListener('click', () => {
        closeMenu();
        void compactController?.triggerCompact?.(cid, compact.request);
      });
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-compact');
      disBtn.addEventListener('click', () => {
        compactController?.dismissCompact?.(cid, compact.request, { persist: true });
        renderMenuContents({ force: true });
      });
      row.append(goBtn, disBtn);
      card.appendChild(row);
      actionsWrap.appendChild(card);
    }

    // 2e. Compaction Handoff Card (G >= 1 visible in menu; highlighted when G >= 3)
    const genCount = Number(handoff?.compactionCount || 0);
    if (cid && handoff?.enabled && genCount >= 1) {
      const card = makeEl('div', `agy-am-card${genCount >= 3 ? ' is-warn' : ''}`);
      const scopeLabel =
        handoff.projectName || (handoff.repoRoot ? String(handoff.repoRoot).split(/[\\/]/).filter(Boolean).pop() : '');
      card.append(
        makeEl(
          'div',
          'agy-am-card-title',
          genCount >= 3
            ? tr(`⚓ 已历经 G=${genCount} 次压缩 · 建议换窗`, `⚓ Compaction G=${genCount} · Handoff Suggested`)
            : tr(`⚓ 里程碑交接 (G=${genCount})`, `⚓ Milestone Handoff (G=${genCount})`)
        ),
        makeEl(
          'div',
          'agy-am-card-desc',
          genCount >= 3
            ? tr(
                `未固化约束半衰期 2–3 次压缩${scopeLabel ? ` · ${scopeLabel}` : ''}，一键打包进展与 Git 快照至新会话。`,
                `Constraints decay after 2–3 compactions${scopeLabel ? ` · ${scopeLabel}` : ''}. Package progress & Git snapshot into a fresh chat.`
              )
            : tr(
                `随时可将当前进展与 Git 快照无损交接至新会话${scopeLabel ? ` · ${scopeLabel}` : ''}。`,
                `Package current progress & Git snapshot into a fresh chat${scopeLabel ? ` · ${scopeLabel}` : ''}.`
              )
        )
      );

      const nextInput = document.createElement('input');
      nextInput.type = 'text';
      nextInput.className = 'agy-am-input';
      nextInput.maxLength = 500;
      nextInput.placeholder = tr(
        '新窗口接着做什么？（可选，留空则接管后待命）',
        'Next instruction for new chat (optional; blank = standby)'
      );
      nextInput.value = handoff.nextStep || '';
      nextInput.disabled = Boolean(handoff.inFlight);
      nextInput.addEventListener('input', () => {
        handoffController?.setNextStep?.(cid, nextInput.value);
      });
      card.appendChild(nextInput);

      if (handoff.composerDraft && handoff.composerDraft !== String(handoff.nextStep || '').trim()) {
        const draftChip = makeEl('button', 'agy-am-draft-chip', tr('带入当前草稿', 'Use unsent draft'));
        draftChip.type = 'button';
        draftChip.addEventListener('click', () => {
          handoffController?.setNextStep?.(cid, handoff.composerDraft.slice(0, 500));
          renderMenuContents({ force: true });
          menuEl?.querySelector('.agy-am-input')?.focus?.();
        });
        card.appendChild(draftChip);
      }

      const row = makeEl('div', 'agy-am-btn-row');
      const launchBtn = makeEl(
        'button',
        'agy-am-btn is-primary',
        handoff.inFlight
          ? tr('正在新建并交接…', 'Handing off…')
          : isRunning
            ? tr('等待回复完成', 'Wait for reply')
            : tr('一键新建并交接', 'Start Handoff')
      );
      launchBtn.type = 'button';
      launchBtn.disabled = Boolean(handoff.inFlight || isRunning);
      launchBtn.setAttribute('data-agy-auto-action', 'handoff-launch');
      launchBtn.addEventListener('click', () => {
        void handoffController?.executeHandoff?.({ cid, copyOnly: false, onSuccessClose: closeMenu });
      });

      const copyBtn = makeEl('button', 'agy-am-btn is-ghost', tr('仅复制', 'Copy Only'));
      copyBtn.type = 'button';
      copyBtn.disabled = Boolean(handoff.inFlight);
      copyBtn.setAttribute('data-agy-auto-action', 'handoff-copy');
      copyBtn.addEventListener('click', () => {
        void handoffController?.executeHandoff?.({ cid, copyOnly: true });
      });

      nextInput.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          if (!launchBtn.disabled) launchBtn.click();
        }
      });

      row.append(launchBtn, copyBtn);
      card.appendChild(row);

      if (handoff.feedback?.text) {
        const fb = makeEl('div', 'agy-am-feedback', handoff.feedback.text);
        setAttr(fb, 'data-tone', handoff.feedback.tone || 'ok');
        card.appendChild(fb);
      }

      actionsWrap.appendChild(card);
    }

    if (handoff?.legacyAnchorsFile) {
      const legacyCard = makeEl('div', 'agy-am-card is-warn');
      legacyCard.setAttribute('data-agy-auto-card', 'legacy-anchors');
      const lTop = makeEl('div', 'agy-am-card-top');
      lTop.appendChild(makeEl('span', 'agy-am-card-title', tr('旧版自动规则待清理', 'Retired Legacy Rules')));
      lTop.appendChild(makeEl('span', 'agy-am-card-tag', 'anchors.local.md'));
      legacyCard.appendChild(lTop);
      legacyCard.appendChild(
        makeEl(
          'div',
          'agy-am-card-desc',
          tr(
            '检测到已退休的 .agents/rules/anchors.local.md（仍会被每轮注入），可一键安全清理。',
            'Found retired .agents/rules/anchors.local.md (still injected each turn). Remove safely in 1 click.'
          )
        )
      );
      const lRow = makeEl('div', 'agy-am-btn-row');
      const cleanBtn = makeEl('button', 'agy-am-btn is-ghost', tr('清理旧版 anchors.local.md', 'Remove legacy anchors'));
      cleanBtn.type = 'button';
      cleanBtn.setAttribute('data-agy-auto-action', 'cleanup-legacy-anchors');
      cleanBtn.addEventListener('click', () => {
        cleanBtn.disabled = true;
        void Promise.resolve(handoffController?.cleanupLegacyAnchors?.(cid)).finally(() => {
          if (!disposed && menuOpen) renderMenuContents({ force: true });
        });
      });
      lRow.appendChild(cleanBtn);
      legacyCard.appendChild(lRow);
      actionsWrap.appendChild(legacyCard);
    }

    if (actionsWrap.childNodes.length > 0) {
      pop.appendChild(actionsWrap);
    }

    // 3. Autonomy Profile 3-Way Switcher
    const profSection = makeEl('div', 'agy-am-sec');
    const profHdr = makeEl('div', 'agy-am-sec-hdr');
    profHdr.appendChild(makeEl('span', 'agy-am-sec-lbl', tr('自治档位', 'Autonomy Profile')));
    if (profileState.isCustom) {
      const resetBtn = makeEl('button', 'agy-am-link', tr('还原预设', 'Reset'));
      resetBtn.type = 'button';
      resetBtn.setAttribute('data-agy-auto-action', 'reset-profile');
      resetBtn.addEventListener('click', () => {
        studioPrefs?.resetAutonomyProfile?.();
        renderMenuContents({ force: true });
      });
      profHdr.appendChild(resetBtn);
    }
    profSection.appendChild(profHdr);

    const profGrid = makeEl('div', 'agy-am-seg is-3');
    profGrid.setAttribute('role', 'radiogroup');
    profGrid.setAttribute('aria-label', tr('自治档位', 'Autonomy Profile'));
    const profiles = [
      ['solo', tr('专注', 'Solo'), tr('最小打扰 · 保留续跑与交接', 'Minimal · Resume & handoff')],
      ['guarded', tr('护航', 'Guarded'), tr('低摩擦提示 · 默认推荐', 'Balanced · Non-blocking')],
      ['fleet', tr('舰队', 'Fleet'), tr('多线并行 · 自动复核与热压缩', 'Parallel · Auto review & compact')],
    ];
    for (const [key, lbl, desc] of profiles) {
      const active = profileState.baseProfile === key;
      const btn = makeEl('button', `agy-am-seg-btn${active ? ' is-active' : ''}`, lbl);
      btn.type = 'button';
      btn.title = desc;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('data-agy-auto-profile', key);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.addEventListener('click', () => {
        applyProfileWithPluginSync(key);
        renderMenuContents({ force: true });
      });
      profGrid.appendChild(btn);
    }
    profSection.appendChild(profGrid);
    pop.appendChild(profSection);

    // 4. Reviewer Model Switch + Live Pool Quota
    const revSection = makeEl('div', `agy-am-sec${focusSection === 'review' ? ' is-focus' : ''}`);
    const revHdr = makeEl('div', 'agy-am-sec-hdr');
    revHdr.appendChild(makeEl('span', 'agy-am-sec-lbl', tr('审查模型 (High)', 'Review Model (High)')));
    if (livePool.fiveHourPct !== null || livePool.weeklyPct !== null) {
      const qParts = [];
      if (livePool.fiveHourPct !== null) qParts.push(`5h ${Math.round(livePool.fiveHourPct)}%`);
      if (livePool.weeklyPct !== null) qParts.push(`${tr('周', 'Wk')} ${Math.round(livePool.weeklyPct)}%`);
      const qChip = makeEl('span', `agy-am-quota${livePool.quotaBlocked ? ' is-low' : ''}`, qParts.join(' · '));
      revHdr.appendChild(qChip);
    }
    revSection.appendChild(revHdr);

    const revGrid = makeEl('div', 'agy-am-seg is-2');
    revGrid.setAttribute('role', 'group');
    revGrid.setAttribute('aria-label', tr('审查模型', 'Review Model'));
    for (const key of ['carbon', 'opus']) {
      const meta = REVIEWER_META[key];
      const active = selectedModel === key;
      const btn = makeEl('button', `agy-am-seg-btn${active ? ' is-active' : ''}`, meta.shortLabel);
      btn.type = 'button';
      btn.setAttribute('data-agy-auto-model', key);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.addEventListener('click', () => {
        studioPrefs?.patch?.({ opusGateModel: key });
        renderMenuContents({ force: true });
      });
      revGrid.appendChild(btn);
    }
    revSection.appendChild(revGrid);
    pop.appendChild(revSection);

    // 5. Quick Actions Footer (on-demand Review / Compact / Settings)
    const footRow = makeEl('div', 'agy-am-foot-actions');
    if (cid && !review?.activeReview && !review?.proposal) {
      const manualRevBtn = makeEl(
        'button',
        'agy-am-foot-btn',
        `✦ ${tr('手动审查', 'Review')}`
      );
      manualRevBtn.type = 'button';
      manualRevBtn.disabled = isRunning;
      manualRevBtn.setAttribute('data-agy-auto-action', 'manual-review');
      manualRevBtn.addEventListener('click', () => {
        closeMenu();
        void reviewController?.runReview?.('manual', selectedModel);
      });
      footRow.appendChild(manualRevBtn);
    }

    if (cid && !compact?.available) {
      const manualAcBtn = makeEl('button', 'agy-am-foot-btn', `⚡ ${tr('压缩', 'Compact')}`);
      manualAcBtn.type = 'button';
      manualAcBtn.disabled = isRunning;
      manualAcBtn.setAttribute('data-agy-auto-action', 'manual-compact');
      manualAcBtn.addEventListener('click', () => {
        closeMenu();
        void compactController?.triggerCompactNow?.(cid);
      });
      footRow.appendChild(manualAcBtn);
    }

    const settingsBtn = makeEl('button', 'agy-am-foot-btn is-muted', tr('设置…', 'Settings…'));
    settingsBtn.type = 'button';
    settingsBtn.setAttribute('data-agy-auto-action', 'open-settings');
    settingsBtn.addEventListener('click', () => {
      closeMenu();
      if (typeof window?.__agyStudioSettings?.openDrawer === 'function') {
        window.__agyStudioSettings.openDrawer();
      } else {
        document.getElementById('agy-maga-settings-trigger')?.click?.();
      }
    });
    footRow.appendChild(settingsBtn);
    pop.appendChild(footRow);

    const openInboxTrigger = () => {
      closeMenu();
      if (typeof onOpenInbox === 'function') {
        try {
          onOpenInbox();
          return;
        } catch {}
      }
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('agy:open-decision-inbox'));
        } catch {}
      }
    };

    const isMac = typeof navigator !== 'undefined' && /mac|darwin/i.test(navigator.platform || navigator.userAgent || '');
    const kbdHint = isMac ? '⌘J' : 'Ctrl+J';
    const inboxBtn = makeEl(
      'button',
      `agy-am-inbox-btn agy-am-inbox-note${vm.inboxCount > 0 ? ' has-items' : ''}`,
      vm.inboxCount > 0
        ? tr(`打开决策收件箱 · ${vm.inboxCount} 项 (${kbdHint})`, `Open Decision Inbox · ${vm.inboxCount} pending (${kbdHint})`)
        : tr(`打开决策收件箱 (${kbdHint})`, `Open Decision Inbox (${kbdHint})`)
    );
    inboxBtn.type = 'button';
    inboxBtn.setAttribute('data-agy-auto-action', 'open-inbox');
    inboxBtn.addEventListener('click', openInboxTrigger);
    pop.appendChild(inboxBtn);
  }

  function openMenu({ anchorEl = null, section = '' } = {}) {
    if (disposed || typeof document === 'undefined') return;
    const anchor =
      anchorEl ||
      document.getElementById(PILL_ID) ||
      document.getElementById('ag-claude-ctx-ring') ||
      getMainBox()?.querySelector('.agy-composer-footer');
    if (!anchor) return;
    menuOpen = true;
    const pop = ensureMenuEl();
    renderMenuContents({ force: true, focusSection: section });
    setAttr(pop, 'data-open', 'true');
    positionMenu(anchor);
    const pill = document.getElementById(PILL_ID);
    if (pill) setAttr(pill, 'data-menu-open', '1');
  }

  function handleDismissClick() {
    const vm = lastViewModel;
    if (!vm || !vm.canDismiss) return;
    const cid = getActiveRouteCid();
    if (!cid) return;
    if (vm.dismissTarget === 'resume') {
      resumeController?.dismissResume?.(cid);
    } else if (vm.dismissTarget === 'review') {
      reviewController?.dismissProposal?.(cid, vm.dismissPayload || null);
    } else if (vm.dismissTarget === 'compact') {
      compactController?.dismissCompact?.(cid, vm.dismissPayload || null, { persist: true });
    }
    sync();
  }

  function ensurePillEl() {
    let pill = document.getElementById(PILL_ID);
    if (pill && pill.tagName !== 'DIV') {
      // Defensive Row-1 invariant: top-level Row-1 pill MUST be a <div>, never a <button>
      pill.remove();
      pill = null;
    }
    if (!pill) {
      pill = document.createElement('div');
      pill.id = PILL_ID;
      pill.className = 'agy-autonomy-pill';
      markOwn(pill);
      pill.setAttribute('data-no-drag', '');
      pill.setAttribute('data-ag-i18n-ignore', '1');

      const canvas = document.createElement('canvas');
      canvas.className = 'agy-auto-fx';
      canvas.setAttribute('aria-hidden', 'true');

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'agy-auto-main';
      const ico = document.createElement('span');
      ico.className = 'agy-auto-ico';
      ico.setAttribute('aria-hidden', 'true');
      const lbl = document.createElement('span');
      lbl.className = 'agy-auto-label';
      const tight = document.createElement('span');
      tight.className = 'agy-auto-tight';
      const badge = document.createElement('span');
      badge.className = 'agy-auto-badge';
      badge.hidden = true;
      mainBtn.append(ico, lbl, tight, badge);

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'agy-auto-dismiss';
      dismissBtn.hidden = true;
      dismissBtn.setAttribute('aria-label', 'Dismiss');
      setLeafText(dismissBtn, '×');

      pill.append(canvas, mainBtn, dismissBtn);

      badge.addEventListener('click', (e) => {
        if (lastViewModel?.reviewing || readInboxCount() <= 0) return;
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        if (typeof onOpenInbox === 'function') {
          try {
            onOpenInbox();
            return;
          } catch {}
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          try {
            window.dispatchEvent(new CustomEvent('agy:open-decision-inbox'));
          } catch {}
        }
      });

      mainBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (lastViewModel?.reviewing) {
          closeMenu();
          reviewController?.openActiveReview?.(getActiveRouteCid());
          return;
        }
        if (menuOpen) closeMenu();
        else openMenu({ anchorEl: pill });
      });

      dismissBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handleDismissClick();
      });
    } else {
      markOwn(pill);
    }
    return pill;
  }

  function render(plan = null) {
    if (disposed || typeof document === 'undefined') return;
    cleanupLegacyRow1Pills(document);

    const cid = plan ? plan.cid : getActiveRouteCid();
    const box = plan ? plan.box : getMainBox();
    const footer = plan ? plan.footer : box?.querySelector?.('.agy-composer-footer') || null;
    const leftGroup = plan ? plan.leftGroup : footer?.children?.[0] || null;

    if (cid !== prevCid) {
      prevCid = cid;
      closeMenu();
      stopFxLoop();
    }

    if (!footer || !leftGroup) {
      stopFxLoop();
      closeMenu();
      const existing = document.getElementById(PILL_ID);
      if (existing) existing.hidden = true;
      return;
    }

    const snap = collectSignals(cid);
    const { vm } = snap;
    lastViewModel = vm;

    const pill = ensurePillEl();
    if (pill.parentElement !== leftGroup) {
      leftGroup.insertBefore(pill, leftGroup.firstChild);
    }
    if (pill.hidden) pill.hidden = false;

    const langTag = snap.isZh ? 'zh' : 'en';
    const sig = [
      cid,
      langTag,
      vm.state,
      vm.tone,
      vm.profile,
      vm.isCustom ? '1' : '0',
      vm.label,
      vm.tightLabel,
      vm.badgeText,
      vm.inboxCount,
      vm.reviewing ? '1' : '0',
      vm.reviewerModel,
      vm.quotaBlocked ? '1' : '0',
      vm.linkedOpen ? '1' : '0',
      vm.canDismiss ? '1' : '0',
    ].join('|');

    if (pill.getAttribute('data-sig') !== sig) {
      setAttr(pill, 'data-sig', sig);
      setAttr(pill, 'data-state', vm.state);
      setAttr(pill, 'data-tone', vm.tone);
      setAttr(pill, 'data-profile', vm.profile);
      setAttr(pill, 'data-custom', vm.isCustom ? '1' : '0');
      setAttr(pill, 'data-reviewing', vm.reviewing ? '1' : '0');
      setAttr(pill, 'data-reviewer-model', vm.reviewerModel);
      setAttr(pill, 'data-quota-blocked', vm.quotaBlocked ? '1' : '0');
      setAttr(pill, 'data-linked-open', vm.linkedOpen ? '1' : '0');
      setAttr(pill, 'data-has-inbox', vm.inboxCount > 0 ? '1' : '0');
      setAttr(pill, 'data-inbox-count', String(vm.inboxCount));

      const icoEl = pill.querySelector('.agy-auto-ico');
      const lblEl = pill.querySelector('.agy-auto-label');
      const tightEl = pill.querySelector('.agy-auto-tight');
      const badgeEl = pill.querySelector('.agy-auto-badge');
      const mainBtn = pill.querySelector('.agy-auto-main');
      const disBtn = pill.querySelector('.agy-auto-dismiss');

      if (icoEl) setLeafText(icoEl, vm.icon);
      if (lblEl) setLeafText(lblEl, vm.label);
      if (tightEl) setLeafText(tightEl, vm.tightLabel);
      if (badgeEl) {
        if (vm.badgeText) {
          setLeafText(badgeEl, vm.badgeText);
          if (badgeEl.hidden) badgeEl.hidden = false;
        } else if (!badgeEl.hidden) {
          badgeEl.hidden = true;
          setLeafText(badgeEl, '');
        }
      }
      if (mainBtn) {
        if (mainBtn.title !== vm.tip) mainBtn.title = vm.tip;
        setAttr(mainBtn, 'aria-label', `${vm.label}${vm.badgeText ? ` (${vm.badgeText})` : ''}`);
      }
      if (disBtn) {
        const wantHidden = !vm.canDismiss;
        if (disBtn.hidden !== wantHidden) disBtn.hidden = wantHidden;
        const dismissLbl = L('忽略提示', 'Dismiss');
        if (disBtn.title !== dismissLbl) disBtn.title = dismissLbl;
        setAttr(disBtn, 'aria-label', dismissLbl);
      }
    }

    if (vm.reviewing) {
      closeMenu();
      startFxLoop(pill.querySelector('.agy-auto-fx'), vm.reviewerModel);
    } else {
      stopFxLoop();
    }

    if (menuOpen) {
      renderMenuContents({ force: false });
      positionMenu(pill);
    }
  }

  const onDocClick = (e) => {
    if (!menuOpen) return;
    const pill = document.getElementById(PILL_ID);
    if (menuEl?.contains(e.target) || pill?.contains(e.target)) return;
    closeMenu();
  };
  const onDocKey = (e) => {
    if (menuOpen && e.key === 'Escape') closeMenu();
  };
  const onInboxEvent = (e) => {
    if (disposed) return;
    setInboxCount(e?.detail?.count ?? e?.detail ?? 0);
  };
  const onVisibilityChange = () => {
    if (disposed || document.hidden) return;
    if (fxCanvas && fxActiveModel && fxTickFn && !fxRaf && fxCanvas.isConnected && typeof requestAnimationFrame === 'function') {
      const curPrefs = studioPrefs?.get?.() || {};
      const curMotion = curPrefs.motionLevel || 'full';
      const curEffort = curPrefs.effortMotion || 'full';
      const mediaReduced = Boolean(typeof window === 'object' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      if (curMotion !== 'off' && curEffort !== 'off' && !mediaReduced) {
        fxLastTs = 0;
        fxRaf = requestAnimationFrame(fxTickFn);
      }
    }
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('mousedown', onDocClick, true);
    document.addEventListener('keydown', onDocKey, true);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('agy:autonomy-inbox-count', onInboxEvent);
  }

  const offStudioPrefs = studioPrefs?.subscribe?.(() => {
    if (!disposed) sync();
  });

  function mount() {
    if (disposed) return;
    cleanupLegacyRow1Pills();
  }

  function read(snapshot = null) {
    if (disposed) return null;
    const cid = snapshot ? snapshot.cid : getActiveRouteCid();
    const box = snapshot ? snapshot.mainBox : getMainBox();
    const footer = box?.querySelector?.('.agy-composer-footer') || null;
    const leftGroup = footer?.children?.[0] || null;
    return { cid, box, footer, leftGroup };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;
    render(plan);
  }

  function sync() {
    if (disposed) return;
    write(null, read(null));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopFxLoop();
    closeMenu();
    offStudioPrefs?.();
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('mousedown', onDocClick, true);
      document.removeEventListener('keydown', onDocKey, true);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.getElementById(PILL_ID)?.remove();
      document.getElementById(MENU_ID)?.remove();
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('agy:autonomy-inbox-count', onInboxEvent);
    }
    menuEl = null;
    lastViewModel = null;
  }

  return {
    topics: ['composer', 'route', 'prefs', 'metrics', 'subagent'],
    mount,
    read,
    write,
    sync,
    dispose,
    openMenu,
    closeMenu,
    setInboxCount,
    getInboxCount: readInboxCount,
    getViewModel: () => lastViewModel || collectSignals(getActiveRouteCid()).vm,
  };
}
