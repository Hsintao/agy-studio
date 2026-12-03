/**
 * Unified Row-1 Autonomy Status Capsule (`#agy-autonomy-pill`) & Action Popover (`#agy-autonomy-menu`):
 * - Single-observer MagaKernel citizen (zero standalone MutationObserver).
 * - Consolidates Resume, Review Gate, Auto-Compact, and Compaction Handoff (`G >= 3`) into ONE calm
 *   Row-1 `<div>` capsule (`OWN_ROW1_PILL_IDS`) that never steals `:scope > button:first-of-type`.
 * - Priority hierarchy: `reviewing` > `resume` > `review` > `compact` > `handoff` > `idle` (profile).
 * - Reserves `inboxCount` (default 0) + `setInboxCount()` / `agy:autonomy-inbox-count` for Wave 2 Decision Inbox.
 */
import { markOwn, setAttr, setLeafText, setStyle } from '../core/dom.mjs';
import { getActiveRouteCid, isComposerRunning, isZhUi, L } from '../core/env.mjs';
import { createAutonomyIconSvg, renderAutonomyIconInto } from '../shared/autonomy-icons.mjs';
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
  const handoffGen = Math.max(0, Number(input.handoff?.compactionCount || 0));
  const handoffTargetCid = String(input.handoff?.handoffTarget?.cid || '');
  const handoffTargetTitle = String(input.handoff?.handoffTarget?.title || '');
  const handedOff = Boolean(cid && input.handoff?.enabled && input.handoff?.handedOff && handoffTargetCid);
  const handoffRec = Boolean(
    cid &&
      input.handoff?.enabled &&
      (input.handoff?.recommended !== undefined ? input.handoff.recommended : handoffGen >= 3) &&
      !handedOff
  );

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
      iconKind: 'reviewing',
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
      iconKind: 'resume',
      label: tr('继续任务', 'Resume'),
      tightLabel: tr('续跑', 'Resume'),
      badgeText: extra > 0 ? (inboxCount > 0 ? String(inboxCount) : `+${extra}`) : '',
      tip: input.resume.tip || tr('检测到未完成任务，点击展开操作', 'Unfinished task detected'),
      canDismiss: true,
      dismissTarget: 'resume',
      dismissPayload: input.resume?.lastIdx ?? null,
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
      iconKind: 'review',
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
      iconKind: 'compact',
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
      iconKind: 'handoff',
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

  if (handedOff) {
    const tgtName = handoffTargetTitle || handoffTargetCid.slice(0, 8);
    return {
      cid,
      state: 'handed_off',
      tone: 'lineage',
      profile,
      isCustom,
      inboxCount,
      icon: '↪',
      iconKind: 'handed_off',
      label: tr('已交接', 'Handed off'),
      tightLabel: tr('交接', 'Moved'),
      badgeText: inboxCount > 0 ? String(inboxCount) : '',
      tip: tr(
        `本会话已在「${tgtName}」中继续，点击打开交接面板`,
        `Continued in "${tgtName}" — click to open handoff panel`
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
    iconKind: profile,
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
  onPillVisualChange,
} = {}) {
  const PILL_ID = AUTONOMY_PILL_ID;
  const MENU_ID = AUTONOMY_MENU_ID;

  let disposed = false;
  let menuOpen = false;
  let menuEl = null;
  let menuParts = null;
  let prevCid = '';
  let localInboxCount = 0;
  let lastViewModel = null;
  let lastMenuSnap = null;
  let lastCardsSig = '';
  let activeFocusSection = '';
  let pointerDownInMenu = false;
  let pendingMenuRefresh = false;
  let resizeRaf = 0;
  let fxRaf = 0;
  let fxDelayTimer = 0;
  let fxRo = null;
  let fxActiveModel = '';
  let fxClock = 0;
  let fxFlow = 0;
  let fxLastTs = 0;
  let fxLastDrawTs = 0;
  let fxCanvas = null;
  let fxTickFn = null;
  let fxCachedW = 116;
  let fxCachedH = 28;
  let fxFrameCounter = 0;
  let fxMediaReduced = false;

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
    const changedLocal = norm !== localInboxCount;
    localInboxCount = norm;
    if (!disposed && (changedLocal || typeof getInboxCount === 'function')) {
      const pillChanged = sync();
      if (pillChanged) onPillVisualChange?.();
    }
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
    if (fxDelayTimer) {
      clearTimeout(fxDelayTimer);
      fxDelayTimer = 0;
    }
    if (fxRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(fxRaf);
    }
    try {
      fxRo?.disconnect?.();
    } catch {}
    fxRo = null;
    fxRaf = 0;
    fxActiveModel = '';
    fxLastTs = 0;
    fxLastDrawTs = 0;
    fxCanvas = null;
    fxTickFn = null;
  }

  function paintFxFrame(canvas, model, measureRect = false) {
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

    if (measureRect) {
      const parent = canvas.parentElement;
      const cw = parent?.clientWidth || canvas.clientWidth || 0;
      const ch = parent?.clientHeight || canvas.clientHeight || 0;
      if (cw > 0 && ch > 0) {
        fxCachedW = Math.round(cw);
        fxCachedH = Math.round(ch);
      } else {
        const rect = parent?.getBoundingClientRect?.() || canvas.getBoundingClientRect?.() || { width: 0, height: 0 };
        fxCachedW = rect.width > 0 ? Math.round(rect.width) : 116;
        fxCachedH = rect.height > 0 ? Math.round(rect.height) : 28;
      }
    }
    fxFrameCounter += 1;
    const w = fxCachedW;
    const h = fxCachedH;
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
    fxMediaReduced = Boolean(typeof window === 'object' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const staticOnly = motionLevel === 'off' || effortMotion === 'off' || fxMediaReduced;

    if (fxCanvas === canvas && fxActiveModel === model && (fxRaf || fxDelayTimer || fxTickFn || staticOnly)) {
      if (staticOnly) {
        if (fxRaf || fxDelayTimer || fxTickFn) stopFxLoop();
        paintFxFrame(canvas, model, true);
      }
      return;
    }

    stopFxLoop();
    fxFrameCounter = 0;
    const painted = paintFxFrame(canvas, model, true);
    if (!painted || staticOnly || typeof requestAnimationFrame !== 'function') return;

    fxCanvas = canvas;
    fxActiveModel = model;
    fxLastTs = 0;
    fxLastDrawTs = 0;

    if (typeof ResizeObserver === 'function') {
      try {
        fxRo = new ResizeObserver((entries) => {
          if (disposed || fxCanvas !== canvas) return;
          const cr = entries?.[0]?.contentRect;
          if (cr && cr.width > 0 && cr.height > 0) {
            fxCachedW = Math.round(cr.width);
            fxCachedH = Math.round(cr.height);
          }
        });
        fxRo.observe(canvas.parentElement || canvas);
      } catch {
        fxRo = null;
      }
    }

    const scheduleNextFx = (waitMs) => {
      if (fxDelayTimer) {
        clearTimeout(fxDelayTimer);
        fxDelayTimer = 0;
      }
      fxRaf = 0;
      fxDelayTimer = setTimeout(() => {
        fxDelayTimer = 0;
        if (!disposed && fxCanvas === canvas && canvas.isConnected && !(typeof document === 'object' && document.hidden) && !fxRaf) {
          fxRaf = requestAnimationFrame(tickFx);
        }
      }, Math.max(4, Math.ceil(waitMs)));
    };

    const tickFx = (ts) => {
      fxRaf = 0;
      if (disposed || fxCanvas !== canvas || !canvas.isConnected) {
        stopFxLoop();
        return;
      }
      if (typeof document === 'object' && document.hidden) {
        fxLastTs = 0;
        return;
      }
      const curPrefs = studioPrefs?.get?.() || {};
      const curMotion = curPrefs.motionLevel || 'full';
      const curEffort = curPrefs.effortMotion || 'full';
      if (fxFrameCounter % 60 === 0) {
        fxMediaReduced = Boolean(typeof window === 'object' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      }
      if (curMotion === 'off' || curEffort === 'off' || fxMediaReduced) {
        paintFxFrame(canvas, fxActiveModel, false);
        stopFxLoop();
        return;
      }
      const rootEl = typeof document === 'object' ? document.documentElement : null;
      const isLiteOrWin = Boolean(
        rootEl && (rootEl.getAttribute('data-agy-platform') === 'win32' || rootEl.getAttribute('data-agy-perf') === 'lite')
      );
      const minInterval = curMotion === 'reduced' || isLiteOrWin ? 48 : 33;
      const nowTs =
        typeof ts === 'number' && ts > 0
          ? ts
          : typeof performance === 'object' && typeof performance.now === 'function'
            ? performance.now()
            : Date.now();
      if (fxLastDrawTs > 0 && nowTs - fxLastDrawTs < minInterval) {
        scheduleNextFx(minInterval - (nowTs - fxLastDrawTs));
        return;
      }
      fxLastDrawTs = nowTs;
      const dt = fxLastTs > 0 ? Math.min(0.08, Math.max(0.001, (nowTs - fxLastTs) / 1000)) : 0.016;
      fxLastTs = nowTs;
      const slow = curMotion === 'reduced' ? 0.45 : 1;
      const speedMul = Number(painted.pal?.speedMul || 1);
      fxClock += dt * slow;
      fxFlow += dt * slow * speedMul;
      paintFxFrame(canvas, fxActiveModel, false);
      scheduleNextFx(minInterval);
    };
    fxTickFn = tickFx;
    if (typeof document === 'object' && document.hidden) {
      fxRaf = 0;
    } else {
      fxRaf = requestAnimationFrame(tickFx);
    }
  }

  let deferredRefreshTimer = 0;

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
      if (!disposed && menuOpen && !pointerDownInMenu) {
        const cardsRebuilt = renderMenuContents({ force: false });
        if (cardsRebuilt) {
          const pill = document.getElementById(PILL_ID);
          if (pill) positionMenu(pill);
        }
      }
    }, 0);
  }

  function notifyFailure(msg) {
    if (!msg) return;
    try {
      window?.__agClaudeUxBridge?.showProjectsFloatingNotice?.(msg);
    } catch {}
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
    const pill = typeof document !== 'undefined' ? document.getElementById(PILL_ID) : null;
    if (pill) setAttr(pill, 'data-menu-open', '0');
  }

  function syncActivatedPlugins(prev, after) {
    if (typeof window?.__agProjectCall !== 'function') return;
    if (prev?.opusGateMode === 'off' && after?.opusGateMode !== 'off') {
      window.__agProjectCall('syncOpusGatePlugin', {}, 5000).catch(() => {});
    }
    if (prev?.autoCompactMode === 'off' && after?.autoCompactMode !== 'off') {
      window.__agProjectCall('syncAutoCompactPlugin', {}, 5000).catch(() => {});
    }
    if (prev?.anchorsMode === 'off' && after?.anchorsMode !== 'off') {
      window.__agProjectCall('syncAnchorsPlugin', {}, 5000).catch(() => {});
    }
  }

  function applyProfileWithPluginSync(nextProfile) {
    const prev = studioPrefs?.get?.() || {};
    if (typeof studioPrefs?.applyAutonomyProfile === 'function') {
      studioPrefs.applyAutonomyProfile(nextProfile);
    } else {
      studioPrefs?.patch?.({ autonomyProfile: nextProfile });
    }
    syncActivatedPlugins(prev, studioPrefs?.get?.() || {});
  }

  function applyResetProfileWithPluginSync() {
    const prev = studioPrefs?.get?.() || {};
    studioPrefs?.resetAutonomyProfile?.();
    syncActivatedPlugins(prev, studioPrefs?.get?.() || {});
  }

  function openInboxTrigger() {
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

  function handleMenuDelegatedClick(e) {
    if (disposed) return;
    const btn = e.target?.closest?.('button');
    if (!btn || btn.disabled || !menuEl?.contains?.(btn)) return;

    const snap = lastMenuSnap || collectSignals(getActiveRouteCid());
    const { cid, prefs, resume, review, compact, handoff, isZh } = snap;
    const tr = (zh, en) => (isZh ? zh : en);
    const selectedModel = normalizeReviewerModel(prefs?.opusGateModel, 'opus');

    const profileKey = btn.getAttribute('data-agy-auto-profile');
    if (profileKey === 'solo' || profileKey === 'guarded' || profileKey === 'fleet') {
      applyProfileWithPluginSync(profileKey);
      renderMenuContents({ force: true });
      return;
    }

    const modelKey = btn.getAttribute('data-agy-auto-model');
    if (modelKey === 'carbon' || modelKey === 'opus') {
      studioPrefs?.patch?.({ opusGateModel: modelKey });
      renderMenuContents({ force: true });
      return;
    }

    const action = btn.getAttribute('data-agy-auto-action') || '';
    if (!action) return;

    switch (action) {
      case 'close':
        closeMenu();
        return;
      case 'open-review':
        closeMenu();
        reviewController?.openActiveReview?.(cid);
        return;
      case 'resume':
        closeMenu();
        resumeController?.triggerResume?.(cid, resume?.lastIdx);
        return;
      case 'dismiss-resume':
        resumeController?.dismissResume?.(cid, resume?.lastIdx);
        renderMenuContents({ force: true });
        return;
      case 'review':
        closeMenu();
        void Promise.resolve(reviewController?.runReview?.(review?.proposal?.kind || 'review', selectedModel)).then((ok) => {
          if (ok === false) notifyFailure(tr('发起审查失败，请确认当前对话空闲且 Daemon 在线', 'Failed to start review'));
        });
        return;
      case 'review-carbon':
        closeMenu();
        void Promise.resolve(reviewController?.runReview?.(review?.proposal?.kind || 'review', 'carbon')).then((ok) => {
          if (ok === false) notifyFailure(tr('发起 Carbon 审查失败，请确认当前对话空闲且 Daemon 在线', 'Failed to start Carbon review'));
        });
        return;
      case 'dismiss-review':
        reviewController?.dismissProposal?.(cid, review?.proposal || null);
        renderMenuContents({ force: true });
        return;
      case 'compact':
        closeMenu();
        void Promise.resolve(compactController?.triggerCompact?.(cid, compact?.request || null)).then((ok) => {
          if (ok === false) notifyFailure(tr('执行压缩失败，请确认输入框无草稿且对话空闲', 'Failed to trigger /compact'));
        });
        return;
      case 'dismiss-compact':
        compactController?.dismissCompact?.(cid, compact?.request || null, { persist: true });
        renderMenuContents({ force: true });
        return;
      case 'handoff-draft':
        if (handoff?.composerDraft) {
          handoffController?.setNextStep?.(cid, handoff.composerDraft.slice(0, 2000));
          renderMenuContents({ force: true });
          menuEl?.querySelector('.agy-am-input')?.focus?.();
        }
        return;
      case 'handoff-open-target': {
        const targetCid = handoff?.handoffTarget?.cid;
        closeMenu();
        if (targetCid) handoffController?.openHandoffTarget?.(targetCid);
        return;
      }
      case 'handoff-launch':
        void handoffController?.executeHandoff?.({ cid, copyOnly: false, onSuccessClose: closeMenu });
        return;
      case 'handoff-copy':
        void handoffController?.executeHandoff?.({ cid, copyOnly: true });
        return;
      case 'cleanup-legacy-anchors':
        btn.disabled = true;
        void Promise.resolve(handoffController?.cleanupLegacyAnchors?.(cid)).finally(() => {
          if (!disposed && menuOpen) renderMenuContents({ force: true });
        });
        return;
      case 'reset-profile':
        applyResetProfileWithPluginSync();
        renderMenuContents({ force: true });
        return;
      case 'manual-review':
        closeMenu();
        void Promise.resolve(reviewController?.runReview?.('manual', selectedModel)).then((ok) => {
          if (ok === false) notifyFailure(tr('发起手动审查失败，请确认当前对话空闲且 Daemon 在线', 'Failed to start review'));
        });
        return;
      case 'manual-review-carbon':
        closeMenu();
        void Promise.resolve(reviewController?.runReview?.('manual', 'carbon')).then((ok) => {
          if (ok === false) notifyFailure(tr('发起 Carbon 手动审查失败，请确认当前对话空闲且 Daemon 在线', 'Failed to start Carbon review'));
        });
        return;
      case 'manual-compact':
        closeMenu();
        void Promise.resolve(compactController?.triggerCompactNow?.(cid)).then((ok) => {
          if (ok === false) notifyFailure(tr('当前会话暂不可压缩', 'Cannot compact right now'));
        });
        return;
      case 'open-settings':
        closeMenu();
        if (typeof window?.__agyStudioSettings?.openDrawer === 'function') {
          window.__agyStudioSettings.openDrawer();
        } else {
          document.getElementById('agy-maga-settings-trigger')?.click?.();
        }
        return;
      case 'open-inbox':
        openInboxTrigger();
        return;
      default:
        return;
    }
  }

  function ensureMenuEl() {
    if (menuEl && menuEl.isConnected && menuParts && menuParts.root === menuEl) return menuEl;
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
      menuEl.className = 'agy-autonomy-popover';
      menuEl.setAttribute('role', 'dialog');
      menuEl.setAttribute('data-ag-i18n-ignore', '1');
      menuEl.setAttribute('data-no-drag', '');
    }

    // Build persistent skeleton once so interactive controls never tear down mid-hover/mid-click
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
    const revGrid = makeEl('div', 'agy-am-seg is-2');
    revGrid.setAttribute('role', 'group');
    const modelBtns = {};
    for (const key of ['carbon', 'opus']) {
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

    // 6. Decision Inbox Button
    const inboxBtn = makeEl('button', 'agy-am-inbox-btn agy-am-inbox-note', '');
    inboxBtn.type = 'button';
    inboxBtn.setAttribute('data-agy-auto-action', 'open-inbox');

    menuEl.append(hdr, actionsWrap, profSection, revSection, footRow, inboxBtn);

    if (!menuEl.__agyAutonomyBound) {
      menuEl.__agyAutonomyBound = true;
      menuEl.addEventListener('mousedown', (e) => {
        if (e.button === 0) pointerDownInMenu = true;
      });
      menuEl.addEventListener('focusout', (e) => {
        if (disposed || !menuOpen) return;
        if (!pendingMenuRefresh && !menuParts?.actionsWrap?.contains?.(e.target)) return;
        if (pointerDownInMenu) {
          pendingMenuRefresh = true;
          return;
        }
        pendingMenuRefresh = false;
        scheduleDeferredMenuRefresh();
      });
      menuEl.addEventListener('click', handleMenuDelegatedClick);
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
      inboxBtn,
    };

    return menuEl;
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

  function computeContextCardsSig({ cid, isZh, isRunning, selectedModel, livePool, resume, review, compact, handoff }) {
    const ar = review?.activeReview;
    const prop = review?.proposal;
    const genCount = cid && handoff?.enabled ? Number(handoff?.compactionCount || 0) : 0;
    const showHandoff = Boolean(
      cid && handoff?.enabled && (genCount >= 1 || handoff?.handedOff || handoff?.handoffTarget?.cid)
    );
    const metaSig = handoff?.handoffMeta
      ? `${handoff.handoffMeta.approxKb || 0}:${handoff.handoffMeta.hasCheckpoint ? 1 : 0}:${handoff.handoffMeta.postTurnCount || 0}`
      : '';
    return [
      cid,
      isZh ? 'zh' : 'en',
      isRunning ? '1' : '0',
      selectedModel,
      livePool?.quotaBlocked ? '1' : '0',
      review?.computePoolState?.('carbon')?.quotaBlocked ? '1' : '0',
      livePool?.spec?.shortLabel || '',
      ar ? `ar:${ar.id || ''}:${ar.model || ''}:${ar.tip || ''}` : '',
      resume?.available ? `res:${resume.lastIdx ?? ''}:${resume.reasonText || ''}` : '',
      prop ? `rev:${prop.key || prop.diffHash || prop.ts || ''}:${prop.kind || ''}:${prop.kindLabel || ''}:${prop.formattedReason || prop.reason || ''}` : '',
      compact?.available && compact.request
        ? `cmp:${compact.request.id || ''}:${compact.label || ''}:${compact.tip || ''}:${compact.inFlight ? 1 : 0}`
        : '',
      showHandoff
        ? `ho:${genCount}:${handoff.handedOff ? 1 : 0}:${handoff.handoffTarget?.cid || ''}:${handoff.handoffTarget?.title || ''}:${metaSig}:${handoff.projectName || ''}:${handoff.repoRoot || ''}:${handoff.composerDraft || ''}:${handoff.nextStep || ''}:${handoff.inFlight ? 1 : 0}:${handoff.feedback?.tone || ''}:${handoff.feedback?.text || ''}`
        : '',
      handoff?.legacyAnchorsFile ? `leg:${handoff.legacyAnchorsFile}` : '',
    ].join('||');
  }

  function rebuildContextCards(actionsWrap, snap, livePool, selectedModel) {
    const { cid, resume, review, compact, handoff, isZh, isRunning } = snap;
    const tr = (zh, en) => (isZh ? zh : en);
    const frag = document.createDocumentFragment();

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
      row.appendChild(openBtn);
      card.appendChild(row);
      frag.appendChild(card);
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
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-resume');
      row.append(goBtn, disBtn);
      card.appendChild(row);
      frag.appendChild(card);
    }

    // 2c. Pending Review Proposal
    if (review?.proposal) {
      const prop = review.proposal;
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
      const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
      disBtn.type = 'button';
      disBtn.setAttribute('data-agy-auto-action', 'dismiss-compact');
      row.append(goBtn, disBtn);
      card.appendChild(row);
      frag.appendChild(card);
    }

    // 2e. Compaction Handoff Card (G >= 1 or handed off visible in menu; highlighted when recommended)
    const genCount = Number(handoff?.compactionCount || 0);
    if (cid && handoff?.enabled && (genCount >= 1 || handoff?.handedOff || handoff?.handoffTarget?.cid)) {
      const highlightWarn = Boolean(handoff?.recommended ?? genCount >= 3) && !handoff?.handedOff;
      const card = makeEl('div', `agy-am-card${highlightWarn ? ' is-warn' : ''}`);
      const scopeLabel =
        handoff.projectName || (handoff.repoRoot ? String(handoff.repoRoot).split(/[\\/]/).filter(Boolean).pop() : '');
      card.append(
        makeEl(
          'div',
          'agy-am-card-title',
          highlightWarn
            ? tr(`⚓ 已历经 G=${genCount} 次压缩 · 建议换窗`, `⚓ Compaction G=${genCount} · Handoff Suggested`)
            : tr(`⚓ 里程碑交接 (G=${genCount})`, `⚓ Milestone Handoff (G=${genCount})`)
        ),
        makeEl(
          'div',
          'agy-am-card-desc',
          highlightWarn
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

      if (handoff?.handoffTarget?.cid) {
        const tgtTitle = handoff.handoffTarget.title || handoff.handoffTarget.cid.slice(0, 8);
        const banner = makeEl('div', 'agy-am-handed-banner');
        const lbl = makeEl(
          'span',
          'agy-am-handed-label',
          tr(`已交接至「${tgtTitle}」`, `Handed off to "${tgtTitle}"`)
        );
        lbl.title = tgtTitle;
        const jumpBtn = makeEl('button', 'agy-am-btn is-lineage');
        jumpBtn.type = 'button';
        jumpBtn.setAttribute('data-agy-auto-action', 'handoff-open-target');
        const jumpLbl = makeEl('span', 'agy-am-handed-jump-lbl', tr('前往新会话', 'Open new'));
        jumpBtn.append(jumpLbl);
        const chevSvg = createAutonomyIconSvg('chevron_right', {
          size: 11,
          className: 'agy-am-handed-chev',
          doc: jumpBtn.ownerDocument,
        });
        if (chevSvg) jumpBtn.append(chevSvg);
        banner.append(lbl, jumpBtn);
        card.appendChild(banner);
        card.appendChild(
          makeEl(
            'div',
            'agy-am-handed-sub',
            tr('仍要基于当前会话再开一个新窗口？', 'Need another handoff from this chat?')
          )
        );
      }

      const nextInput = document.createElement('textarea');
      nextInput.className = 'agy-am-input agy-am-textarea';
      nextInput.rows = 2;
      nextInput.maxLength = 2000;
      nextInput.placeholder = tr(
        '新窗口重点做什么？（可选 · 留空则自动接续未完成的下一步）',
        'What should the new chat focus on? (optional · blank continues the next unfinished step)'
      );
      nextInput.value = handoff.nextStep || '';
      nextInput.disabled = Boolean(handoff.inFlight);
      const syncTextareaHeight = () => {
        if (!nextInput.style || !nextInput.scrollHeight) return;
        nextInput.style.height = 'auto';
        nextInput.style.height = `${Math.max(44, Math.min(120, nextInput.scrollHeight))}px`;
      };
      nextInput.addEventListener('input', () => {
        handoffController?.setNextStep?.(cid, nextInput.value);
        syncTextareaHeight();
      });
      card.appendChild(nextInput);

      const meta = handoff.handoffMeta;
      if (meta && (meta.approxKb > 0 || meta.hasCheckpoint || meta.postTurnCount > 0)) {
        const metaText = tr(
          `交接单 ~${meta.approxKb || 1} KB · ${meta.hasCheckpoint ? 'CHECKPOINT ✓' : '无压缩快照'} · ${meta.postTurnCount || 0} 轮对话`,
          `Brief ~${meta.approxKb || 1} KB · ${meta.hasCheckpoint ? 'CHECKPOINT ✓' : 'No checkpoint'} · ${meta.postTurnCount || 0} turns`
        );
        card.appendChild(makeEl('div', 'agy-am-trust-meta', metaText));
      }

      if (handoff.composerDraft && handoff.composerDraft !== String(handoff.nextStep || '').trim()) {
        const draftChip = makeEl('button', 'agy-am-draft-chip', tr('带入当前草稿', 'Use unsent draft'));
        draftChip.type = 'button';
        draftChip.setAttribute('data-agy-auto-action', 'handoff-draft');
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

      const copyBtn = makeEl('button', 'agy-am-btn is-ghost', tr('仅复制', 'Copy Only'));
      copyBtn.type = 'button';
      copyBtn.disabled = Boolean(handoff.inFlight);
      copyBtn.setAttribute('data-agy-auto-action', 'handoff-copy');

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

      frag.appendChild(card);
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
      lRow.appendChild(cleanBtn);
      legacyCard.appendChild(lRow);
      frag.appendChild(legacyCard);
    }

    actionsWrap.replaceChildren(frag);
    actionsWrap.hidden = actionsWrap.childNodes.length === 0;
  }

  function renderMenuContents({ force = false, focusSection = undefined, snapArg = null } = {}) {
    if (disposed || typeof document === 'undefined') return false;
    const pop = ensureMenuEl();
    const parts = menuParts;
    if (!parts) return false;

    if (focusSection !== undefined) {
      activeFocusSection = focusSection || '';
    }

    const snap = snapArg || collectSignals(getActiveRouteCid());
    lastMenuSnap = snap;
    const { cid, prefs, profileState, review, compact, isZh, isRunning, vm } = snap;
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

    // 2. Dynamic Context Cards (only reconciled when cardsSig actually changes, never mid-input or mid-click)
    const cardsSig = computeContextCardsSig({
      cid,
      isZh,
      isRunning,
      selectedModel,
      livePool,
      resume: snap.resume,
      review,
      compact,
      handoff: snap.handoff,
    });
    let cardsRebuilt = false;
    if (force || cardsSig !== lastCardsSig) {
      const editingInput =
        !force &&
        parts.actionsWrap.contains(document.activeElement) &&
        Boolean(document.activeElement?.matches?.('input, textarea, select'));
      if (editingInput) {
        // Keep active handoff input untouched while user types, but sync interactive button/feedback state in-place
        const launchBtn = parts.actionsWrap.querySelector('[data-agy-auto-action="handoff-launch"]');
        if (launchBtn) {
          const handoffInFlight = Boolean(snap.handoff?.inFlight);
          launchBtn.disabled = Boolean(handoffInFlight || isRunning);
          setLeafText(
            launchBtn,
            handoffInFlight
              ? tr('正在新建并交接…', 'Handing off…')
              : isRunning
                ? tr('等待回复完成', 'Wait for reply')
                : tr('一键新建并交接', 'Start Handoff')
          );
        }
        const copyBtn = parts.actionsWrap.querySelector('[data-agy-auto-action="handoff-copy"]');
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

    // 3. Autonomy Profile 3-Way Switcher (persistent buttons, zero DOM replacement)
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

    // 4. Reviewer Model Switch + Live Pool Quota (persistent buttons, in-place quota leaf update)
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
    for (const key of ['carbon', 'opus']) {
      const btn = parts.modelBtns[key];
      const active = selectedModel === key;
      btn.classList.toggle('is-active', active);
      setAttr(btn, 'aria-pressed', active ? 'true' : 'false');
    }

    // 5. Quick Actions Footer (persistent buttons, toggle hidden/disabled in-place)
    const showManualRev = Boolean(cid && !review?.activeReview && !review?.proposal);
    const carbonFootPool =
      selectedModel === 'opus' && livePool.quotaBlocked ? review?.computePoolState?.('carbon') || null : null;
    const showManualCarbon = Boolean(showManualRev && carbonFootPool && !carbonFootPool.quotaBlocked);
    parts.manualRevBtn.hidden = !showManualRev;
    parts.manualRevBtn.disabled = Boolean(isRunning);
    setLeafText(
      parts.manualRevLblEl,
      showManualCarbon ? tr('Opus 审查', 'Opus Review') : tr('手动审查', 'Review')
    );
    parts.manualCarbonRevBtn.hidden = !showManualCarbon;
    parts.manualCarbonRevBtn.disabled = Boolean(isRunning);
    setLeafText(parts.manualCarbonRevLblEl, tr('Carbon 审查', 'Carbon Review'));

    const showManualAc = Boolean(cid && !compact?.available);
    parts.manualAcBtn.hidden = !showManualAc;
    parts.manualAcBtn.disabled = Boolean(isRunning);
    setLeafText(parts.manualAcLblEl, tr('压缩', 'Compact'));

    setLeafText(parts.settingsBtn, tr('设置…', 'Settings…'));

    // 6. Decision Inbox Button (persistent button, in-place class + leaf text)
    const isMac = typeof navigator !== 'undefined' && /mac|darwin/i.test(navigator.platform || navigator.userAgent || '');
    const kbdHint = isMac ? '⌘J' : 'Ctrl+J';
    parts.inboxBtn.classList.toggle('has-items', vm.inboxCount > 0);
    setLeafText(
      parts.inboxBtn,
      vm.inboxCount > 0
        ? tr(`打开决策收件箱 · ${vm.inboxCount} 项 (${kbdHint})`, `Open Decision Inbox · ${vm.inboxCount} pending (${kbdHint})`)
        : tr(`打开决策收件箱 (${kbdHint})`, `Open Decision Inbox (${kbdHint})`)
    );

    return cardsRebuilt;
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
    const cid = getActiveRouteCid();
    reviewController?.fetchStatus?.(cid || '', { force: false });
    if (cid) handoffController?.fetchStatus?.(cid, false);
    const pop = ensureMenuEl();
    renderMenuContents({ force: true, focusSection: section || '' });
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
      resumeController?.dismissResume?.(cid, vm.dismissPayload ?? null);
    } else if (vm.dismissTarget === 'review') {
      reviewController?.dismissProposal?.(cid, vm.dismissPayload || null);
    } else if (vm.dismissTarget === 'compact') {
      compactController?.dismissCompact?.(cid, vm.dismissPayload || null, { persist: true });
    }
    const pillChanged = sync();
    if (pillChanged) onPillVisualChange?.();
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
    if (disposed || typeof document === 'undefined') return false;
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
      if (existing && !existing.hidden) {
        existing.hidden = true;
        return true;
      }
      return false;
    }

    const snap = collectSignals(cid);
    const { vm } = snap;
    lastViewModel = vm;

    const pill = ensurePillEl();
    let pillVisualChanged = false;
    if (pill.parentElement !== leftGroup) {
      leftGroup.insertBefore(pill, leftGroup.firstChild);
      pillVisualChanged = true;
    }
    if (pill.hidden) {
      pill.hidden = false;
      pillVisualChanged = true;
    }

    const langTag = snap.isZh ? 'zh' : 'en';
    const sig = [
      cid,
      langTag,
      vm.state,
      vm.tone,
      vm.profile,
      vm.iconKind,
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
      pillVisualChanged = true;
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

      if (icoEl) renderAutonomyIconInto(icoEl, vm.iconKind, { size: 13, className: 'agy-auto-svg' });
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
      const cardsRebuilt = renderMenuContents({ force: false, snapArg: snap });
      if (cardsRebuilt || pillVisualChanged) {
        positionMenu(pill);
      }
    }

    return pillVisualChanged;
  }

  const isHigherModalOpen = () =>
    Boolean(
      typeof document !== 'undefined' &&
        document.querySelector?.(
          '#agy-decision-inbox[data-open="true"], #agy-receipt-drawer[data-open="true"], #agy-fork-race-modal[data-open="true"]'
        )
    );

  const onDocClick = (e) => {
    if (!menuOpen) return;
    const pill = document.getElementById(PILL_ID);
    if (menuEl?.contains(e.target) || pill?.contains(e.target)) return;
    closeMenu();
  };
  const onWinPointerRelease = () => {
    if (!pointerDownInMenu) return;
    pointerDownInMenu = false;
    if (pendingMenuRefresh && menuOpen && !disposed) {
      pendingMenuRefresh = false;
      scheduleDeferredMenuRefresh();
    }
  };
  const onDocKey = (e) => {
    if (!menuOpen || e.key !== 'Escape') return;
    if (isHigherModalOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  };
  const onWinResize = () => {
    if (disposed || !menuOpen) return;
    if (resizeRaf || typeof requestAnimationFrame !== 'function') {
      if (typeof requestAnimationFrame !== 'function') {
        const pill = document.getElementById(PILL_ID);
        if (pill) positionMenu(pill);
      }
      return;
    }
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (disposed || !menuOpen) return;
      const pill = document.getElementById(PILL_ID);
      if (pill) positionMenu(pill);
    });
  };
  const onInboxEvent = (e) => {
    if (disposed) return;
    setInboxCount(e?.detail?.count ?? e?.detail ?? 0);
  };
  const onExternalOpenInbox = () => {
    if (menuOpen) closeMenu();
  };
  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.hidden) {
      if (fxDelayTimer) {
        clearTimeout(fxDelayTimer);
        fxDelayTimer = 0;
      }
      if (fxRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(fxRaf);
        fxRaf = 0;
      }
      fxLastTs = 0;
      return;
    }
    if (fxCanvas && fxActiveModel && fxTickFn && !fxRaf && !fxDelayTimer && fxCanvas.isConnected && typeof requestAnimationFrame === 'function') {
      const curPrefs = studioPrefs?.get?.() || {};
      const curMotion = curPrefs.motionLevel || 'full';
      const curEffort = curPrefs.effortMotion || 'full';
      fxMediaReduced = Boolean(typeof window === 'object' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      if (curMotion !== 'off' && curEffort !== 'off' && !fxMediaReduced) {
        fxLastTs = 0;
        fxLastDrawTs = 0;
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
    window.addEventListener('mouseup', onWinPointerRelease, true);
    window.addEventListener('blur', onWinPointerRelease);
    window.addEventListener('resize', onWinResize, { passive: true });
    window.addEventListener('agy:autonomy-inbox-count', onInboxEvent);
    window.addEventListener('agy:open-decision-inbox', onExternalOpenInbox);
  }

  const offStudioPrefs = studioPrefs?.subscribe?.(() => {
    if (disposed) return;
    const pillChanged = sync();
    if (pillChanged) onPillVisualChange?.();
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
    if (disposed) return false;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return false;
    return render(plan);
  }

  function sync() {
    if (disposed) return false;
    return write(null, read(null));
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
      window.removeEventListener('mouseup', onWinPointerRelease, true);
      window.removeEventListener('blur', onWinPointerRelease);
      window.removeEventListener('resize', onWinResize);
      window.removeEventListener('agy:autonomy-inbox-count', onInboxEvent);
      window.removeEventListener('agy:open-decision-inbox', onExternalOpenInbox);
    }
    menuEl = null;
    menuParts = null;
    lastMenuSnap = null;
    lastCardsSig = '';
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
