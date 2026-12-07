/**
 * AGY Studio Remote Control PWA Entry (Zero-XSS, strict CSP, mobile + desktop responsive).
 * Strict invariant: NEVER use unsafe HTML injection APIs; build DOM with createElement + textContent only.
 */
import {
  autoResizeTextarea,
  extractLatestStepPlan,
  renderComposerFooterBar,
  renderMediaPreviewStrip,
  renderStepPlanBar,
} from './composer-bar.mjs';
import { createConvoActionHandlers, createConvoActionSheetController } from './convo-actions.mjs';
import { downloadRemoteFile } from './file-transfer.mjs';
import { openNewProjectModal } from './project-modal.mjs';
import {
  clearDeviceIdentity,
  defaultDeviceName,
  loadDeviceIdentity,
} from './crypto-store.mjs';
import { renderOverviewPanel } from './overview-panel.mjs';
import {
  computeRemoteInboxBadgeCount,
  dismissRemoteInboxItem,
  renderDecisionInboxView,
  restoreRemoteInboxDismissals,
} from './inbox-view.mjs';
import { createPairViewController } from './pair-view.mjs';
import {
  renderFilterChipsView,
  renderSidebarListView,
  resolveConversationProjectInfo,
} from './sidebar-view.mjs';
import {
  buildOpusReviewPrompt,
  renderMobileMoreMenu,
  renderOpusGateBanner,
  renderResumeBanner,
} from './studio-panel.mjs';
import {
  GLASS_LEVELS,
  applyAppearanceTuning,
  applyLiquidGlassLevel,
  applyProjectGapPref,
  applyWallpaperPrefs,
  backfillCustomThemes,
  compressCustomWallpaperFile,
  deleteCustomTheme,
  formatCustomThemeDesc,
  getVisualThemePack,
  getWallpaperSummaryLabel,
  getWallpaperToneLabel,
  normalizeLayoutPref,
  normalizeListStyle,
  readActiveCustomThemeId,
  readCustomThemes,
  readInitialAppearanceTuning,
  readInitialWallpaperPrefs,
  readLiquidGlassLevel,
  saveCustomTheme,
  writeActiveCustomThemeId,
  writeAppearanceTuning,
  writeLiquidGlassLevel,
  writeProjectGap,
  writeWallpaperPrefs,
} from './wallpaper.mjs';
import {
  STORAGE_KEYS,
  applyLiquidGlassPref, applyNativeThemeSync, applyThemePref, bindLiquidGlassMediaListener, normalizePaletteId, readInitialAppearancePrefs,
  bindNativeAndroidBridge,
  bindViewportHeightSync,
  createAlertManager,
  createMobileHistoryController,
  createMoreMenuController,
  createNewChatController,
  createOpusGateActions,
  defaultOverviewCollapsed,
  layoutButtonLabel,
  loadComposerFooterVis,
  navigateToReauth,
  readStoredJsonSet,
  readStoredPref,
  renderConnectionNoticeBar,
  renderSlashCommandBar,
  saveComposerFooterVis,
  saveConversationDraft,
  saveNewChatTurboDefault,
  saveTurboConfirmedCid,
  syncTurboConfirmBar,
  themeButtonLabel,
  writeStoredJsonSet,
  writeStoredPref,
} from './mobile-enhancements.mjs';
import { createTapSessionController } from './tap-session.mjs';
import { renderDetailTimeline as renderTimelineView } from './timeline-view.mjs';
import { createInitialViewerState, createViewerController } from './viewer-drawer.mjs';
import {
  DESKTOP_BREAKPOINT_PX,
  PANE_WIDTH_BOUNDS,
  UUID_RE,
  clampPaneWidth,
  collectPendingApprovals,
  copyTextWithFeedback,
  formatPresetBadge,
  getDefaultPaneWidth,
  isConversationTurnActive,
  isRunningStatus,
  isSafeNonTurboPreset,
  normalizeWsStatus,
  requiresTurboAck,
  resolveLayoutMode,
} from './ui-helpers.mjs';
import {
  createWorkspaceShellDom,
  renderSidebarProjectsBar as renderSidebarProjectsBarView,
} from './workspace-shell.mjs';
import { createIdempotencyKey } from './ws-client.mjs';

const storedLayoutPref = readStoredPref(STORAGE_KEYS.layoutPref, 'auto');
const initialLayoutPref =
  storedLayoutPref === 'desktop' || storedLayoutPref === 'mobile' ? storedLayoutPref : 'auto';
const { themePref: initialThemePref, palettePref: initialPalettePref, liquidGlassPref: initialLiquidGlassPref } =
  readInitialAppearancePrefs();
const {
  wallpaperId: initialWallpaperId,
  wallpaperTone: initialWallpaperTone,
  wallpaperOpacity: initialWallpaperOpacity,
  wallpaperCustomUrl: initialWallpaperCustomUrl,
} = readInitialWallpaperPrefs();
const {
  projectGapPx: initialProjectGapPx,
  wallpaperBlurPx: initialWallpaperBlurPx,
  cardRadiusPx: initialCardRadiusPx,
  surfaceAlpha: initialSurfaceAlpha,
} = readInitialAppearanceTuning();
const initialCustomThemes = readCustomThemes();
const initialActiveCustomThemeId = readActiveCustomThemeId(initialCustomThemes);
const storedGroupBy = readStoredPref(STORAGE_KEYS.sidebarGroupBy, 'auto');
const storedOverviewCol = readStoredPref(STORAGE_KEYS.overviewCollapsed, '');

const state = {
  identity: null,
  health: null,
  pairingCode: '',
  deviceName: defaultDeviceName(),
  turboAcknowledged: false,
  pairingBusy: false,
  pairingError: '',
  showFullFingerprint: false,
  wsStatus: 'disconnected',
  wsDetail: '',
  wsRttMs: null,
  hostAttached: false,
  source: 'cdp',
  globalPreset: null,
  capabilities: null,
  conversations: [],
  filter: 'all', // all | running | waiting
  includeSubagents: false,
  searchQuery: '',
  selectedId: null,
  snapshots: new Map(), // cascadeId -> snapshot object
  streams: new Map(), // cascadeId -> streaming text string
  snapshotLoading: false,
  snapshotError: '',
  mobileView: 'list', // list | detail
  mobileTab: 'chats', // chats | approvals | overview
  layoutPref: initialLayoutPref, // auto | desktop | mobile
  themePref: initialThemePref, // auto | light | dark
  palettePref: initialPalettePref,
  liquidGlassPref: initialLiquidGlassPref,
  liquidGlassLevel: readLiquidGlassLevel(),
  wallpaperId: initialWallpaperId,
  wallpaperTone: initialWallpaperTone,
  wallpaperOpacity: initialWallpaperOpacity,
  wallpaperCustomUrl: initialWallpaperCustomUrl,
  wallpaperBlurPx: initialWallpaperBlurPx,
  cardRadiusPx: initialCardRadiusPx,
  surfaceAlpha: initialSurfaceAlpha,
  projectGapPx: initialProjectGapPx,
  customThemes: initialCustomThemes,
  activeCustomThemeId: initialActiveCustomThemeId,
  sidebarCollapsed: readStoredPref(STORAGE_KEYS.sidebarCollapsed, 'false') === 'true',
  overviewCollapsed:
    storedOverviewCol === 'true' || storedOverviewCol === 'false'
      ? storedOverviewCol === 'true'
      : defaultOverviewCollapsed(),
  sidebarGroupBy: storedGroupBy === 'project' || storedGroupBy === 'recent' ? storedGroupBy : 'auto',
  composerFooterVis: loadComposerFooterVis(),
  pinnedCollapsed: false,
  collapsedProjects: readStoredJsonSet(STORAGE_KEYS.collapsedProjects),
  expandedProjectGroups: new Set(),
  loadingOlderCid: '',
  draftText: '',
  draftMedia: [],
  draftMediaByCid: new Map(),
  draftIdempotencyKey: createIdempotencyKey(),
  turboWriteConfirmed: false,
  turboConfirmedCids: new Set(),
  newChatTurboDefault: false,
  pendingApproveKeys: new Map(),
  pendingResumeKeys: new Map(),
  cancelConfirmArmedCid: '',
  studioOverview: null,
  inboxOpen: false,
  inboxFilter: 'all',
  inboxData: null,
  inboxLoading: false,
  inboxError: '',
  studioDrawerOpen: false,
  moreMenuOpen: false,
  selectedProjectId: '',
  resumeState: null,
  modelCatalog: null,
  slashCommands: null,
  usageRange: 'day',
  viewer: createInitialViewerState(),
  modelPopoverOpen: false,
  contextPopoverOpen: false,
  showHiddenModels: false,
  modelSelectBusy: false,
  streamStartedAt: 0,
  sendBusy: false,
  cancelBusy: false,
  resumeBusy: false,
  compactBusy: false,
  opusDismissBusy: false,
  approvingHash: '',
  approvingByCid: new Map(),
  actionError: '',
  actionNotice: '',
  newChatOpen: false,
  newChatBusy: false,
  newChatProjectId: '',
  newChatPrompt: '',
  newChatTurboConfirmed: false,
  newChatError: '',
};

const alertManager = createAlertManager({
  resolveProjectName: (c) => resolveConversationProjectInfo(state, c)?.name || '',
  getSnapshot: (cid) => state.snapshots.get(cid) || null,
  getActiveViewedCid: () => (getResolvedLayoutMode() === 'desktop' || state.mobileView === 'detail' ? state.selectedId || '' : ''),
});

let inboxReqSeq = 0;
let modelReqSeq = 0;
let actionNoticeTimer = null;
let swReloading = false;
let workspaceRefs = null;
let globalListenersBound = false;
let lastResolvedLayoutMode = '';
const rootEl = document.getElementById('app');

function setActionNotice(msg) {
  state.actionNotice = String(msg || '');
  if (actionNoticeTimer) {
    clearTimeout(actionNoticeTimer);
    actionNoticeTimer = null;
  }
  if (state.actionNotice) {
    actionNoticeTimer = setTimeout(() => {
      actionNoticeTimer = null;
      if (state.actionNotice && state.identity && workspaceRefs) {
        state.actionNotice = '';
        syncComposerControls();
      }
    }, 3400);
  }
}

function getResolvedLayoutMode() {
  const w = typeof window !== 'undefined' ? window.innerWidth : DESKTOP_BREAKPOINT_PX;
  return resolveLayoutMode(state.layoutPref, w);
}

function syncPaneAriaValues(viewportWidth, sbRes, ovRes) {
  if (!workspaceRefs) return;
  if (workspaceRefs.sidebarResizer) {
    workspaceRefs.sidebarResizer.setAttribute('aria-valuemin', String(sbRes.min));
    workspaceRefs.sidebarResizer.setAttribute('aria-valuemax', String(sbRes.max));
    workspaceRefs.sidebarResizer.setAttribute('aria-valuenow', String(sbRes.value));
  }
  if (workspaceRefs.overviewResizer) {
    workspaceRefs.overviewResizer.setAttribute('aria-valuemin', String(ovRes.min));
    workspaceRefs.overviewResizer.setAttribute('aria-valuemax', String(ovRes.max));
    workspaceRefs.overviewResizer.setAttribute('aria-valuenow', String(ovRes.value));
  }
}

function applyLayoutAttrs() {
  if (!rootEl) return;
  applyThemePref(state.themePref, state.palettePref);
  const resolvedMode = getResolvedLayoutMode();
  lastResolvedLayoutMode = resolvedMode;
  const vw = typeof window !== 'undefined' ? Number(window.innerWidth || DESKTOP_BREAKPOINT_PX) : DESKTOP_BREAKPOINT_PX;
  rootEl.setAttribute('data-layout-mode', resolvedMode);
  rootEl.setAttribute('data-mobile-view', state.mobileView);
  rootEl.setAttribute('data-mobile-tab', state.mobileTab);
  rootEl.setAttribute('data-sidebar-collapsed', state.sidebarCollapsed ? 'true' : 'false');
  rootEl.setAttribute('data-overview-collapsed', state.overviewCollapsed ? 'true' : 'false');

  const rawSb = Number(readStoredPref(STORAGE_KEYS.sidebarWidth, ''));
  const rawOv = Number(readStoredPref(STORAGE_KEYS.overviewWidth, ''));
  const hasStoredSb = Number.isFinite(rawSb) && rawSb >= PANE_WIDTH_BOUNDS.sidebar.min;
  const hasStoredOv = Number.isFinite(rawOv) && rawOv >= PANE_WIDTH_BOUNDS.overview.min;
  const defSb = getDefaultPaneWidth('sidebar', vw);
  const defOv = getDefaultPaneWidth('overview', vw);
  const initOv = hasStoredOv ? Math.min(PANE_WIDTH_BOUNDS.overview.max, Math.round(rawOv)) : defOv;
  const sbRes = clampPaneWidth('sidebar', hasStoredSb ? rawSb : defSb, {
    viewportWidth: vw,
    otherPaneWidth: state.overviewCollapsed ? 0 : initOv,
    otherCollapsed: state.overviewCollapsed,
  });
  const ovRes = clampPaneWidth('overview', hasStoredOv ? rawOv : defOv, {
    viewportWidth: vw,
    otherPaneWidth: state.sidebarCollapsed ? 0 : sbRes.value,
    otherCollapsed: state.sidebarCollapsed,
  });

  if (rootEl.style?.setProperty) {
    if (resolvedMode === 'desktop' && (hasStoredSb || sbRes.value < defSb)) {
      rootEl.style.setProperty('--rc-sidebar-w', `${sbRes.value}px`);
    } else {
      rootEl.style.removeProperty('--rc-sidebar-w');
    }
    if (resolvedMode === 'desktop' && (hasStoredOv || ovRes.value < defOv)) {
      rootEl.style.setProperty('--rc-overview-w', `${ovRes.value}px`);
    } else {
      rootEl.style.removeProperty('--rc-overview-w');
    }
  }
  syncPaneAriaValues(vw, sbRes, ovRes);

  if (workspaceRefs && rootEl.contains(workspaceRefs.topbar)) {
    workspaceRefs.layoutModeBtn.textContent = layoutButtonLabel(state.layoutPref);
    workspaceRefs.sidebarToggleBtn.setAttribute('aria-pressed', state.sidebarCollapsed ? 'false' : 'true');
    workspaceRefs.overviewToggleBtn.setAttribute('aria-pressed', state.overviewCollapsed ? 'false' : 'true');
    workspaceRefs.navChatsBtn.setAttribute('aria-pressed', state.mobileTab === 'chats' ? 'true' : 'false');
    workspaceRefs.navApprovalsBtn.setAttribute('aria-pressed', state.mobileTab === 'approvals' ? 'true' : 'false');
    workspaceRefs.navOverviewBtn.setAttribute('aria-pressed', state.mobileTab === 'overview' ? 'true' : 'false');
    workspaceRefs.draftInput.placeholder =
      resolvedMode === 'mobile'
        ? '输入指令…'
        : vw <= 1260
          ? '输入指令继续当前会话（⌘/Ctrl+Enter 发送，支持粘贴截图）…'
          : '输入指令继续当前会话（Ctrl/Cmd + Enter 发送，可 Ctrl/Cmd+V 粘贴截图）…';
    workspaceRefs.searchInput.placeholder =
      resolvedMode === 'mobile' ? '搜索会话 / ID…' : '搜索会话 (⌘K) / ID…';
    renderMoreMenu();
  }
}

function ensureGlobalUiListeners() {
  if (globalListenersBound || typeof window === 'undefined') return;
  globalListenersBound = true;
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    if (resizeRaf) return;
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      const prevMode = lastResolvedLayoutMode;
      const nextMode = getResolvedLayoutMode();
      applyLayoutAttrs();
      if (state.identity && prevMode && prevMode !== nextMode) {
        renderFilterChips();
        renderSidebarList();
        renderDecisionInbox();
      }
    });
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Escape' && (state.modelPopoverOpen || state.contextPopoverOpen || state.moreMenuOpen || state.newChatOpen || state.viewer.open || state.inboxOpen)) {
      state.modelPopoverOpen = false;
      state.contextPopoverOpen = false;
      state.moreMenuOpen = false;
      if (!state.newChatBusy) state.newChatOpen = false;
      if (state.viewer.open) state.viewer.open = false;
      if (state.inboxOpen) state.inboxOpen = false;
      renderMoreMenu();
      renderNewChatOverlay();
      viewerCtrl.render();
      renderDecisionInbox();
      syncComposerControls();
      return;
    }
    if (!(ev.metaKey || ev.ctrlKey) || ev.altKey) return;
    if (!state.identity || !workspaceRefs || !rootEl?.contains(workspaceRefs.topbar)) return;
    const key = String(ev.key || '').toLowerCase();
    if (key === 'j' && !ev.shiftKey) {
      ev.preventDefault();
      if (getResolvedLayoutMode() === 'mobile') {
        state.mobileTab = 'approvals';
        state.mobileView = 'list';
        applyLayoutAttrs();
        renderSidebarList();
        refreshDecisionInbox({ force: false });
      } else {
        state.inboxOpen = !state.inboxOpen;
        renderDecisionInbox();
        if (state.inboxOpen) refreshDecisionInbox({ force: false });
      }
      return;
    }
    if (key === 'k') {
      ev.preventDefault();
      if (getResolvedLayoutMode() === 'desktop' && state.sidebarCollapsed) {
        state.sidebarCollapsed = false;
        writeStoredPref(STORAGE_KEYS.sidebarCollapsed, 'false');
        applyLayoutAttrs();
      } else if (getResolvedLayoutMode() === 'mobile') {
        state.mobileTab = 'chats';
        state.mobileView = 'list';
        applyLayoutAttrs();
        renderSidebarList();
      }
      workspaceRefs.searchInput?.focus();
    } else if (key === 'b' && !ev.shiftKey) {
      if (getResolvedLayoutMode() !== 'desktop') return;
      ev.preventDefault();
      state.sidebarCollapsed = !state.sidebarCollapsed;
      writeStoredPref(STORAGE_KEYS.sidebarCollapsed, state.sidebarCollapsed ? 'true' : 'false');
      applyLayoutAttrs();
    } else if (ev.key === '.' && !ev.shiftKey) {
      if (getResolvedLayoutMode() !== 'desktop') return;
      ev.preventDefault();
      state.overviewCollapsed = !state.overviewCollapsed;
      writeStoredPref(STORAGE_KEYS.overviewCollapsed, state.overviewCollapsed ? 'true' : 'false');
      applyLayoutAttrs();
    }
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('click', (ev) => {
      const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
      if (state.moreMenuOpen && workspaceRefs?.moreMenu) {
        const targetDetached = Boolean(ev.target && ev.target.isConnected === false);
        const insideMenu =
          targetDetached ||
          path.includes(workspaceRefs.moreMenu) ||
          path.some((n) => n?.classList?.contains?.('rc-more-sheet')) ||
          workspaceRefs.moreMenu.contains(ev.target);
        if (!insideMenu) {
          state.moreMenuOpen = false;
          renderMoreMenu();
        }
      }
      if ((!state.modelPopoverOpen && !state.contextPopoverOpen) || !workspaceRefs?.composerCard) return;
      if (path.includes(workspaceRefs.composerCard) || workspaceRefs.composerCard.contains(ev.target)) {
        return;
      }
      state.modelPopoverOpen = false;
      state.contextPopoverOpen = false;
      syncComposerControls();
    });
  }
}

function updateGlobalPreset(nextPreset) {
  if (nextPreset === undefined) return;
  if (nextPreset !== state.globalPreset) {
    state.globalPreset = nextPreset;
  }
}

const pairView = createPairViewController({
  state,
  rootEl,
  render,
  onPaired: () => tapSession.startWorkspaceSession(),
});

async function handleUnpairDevice() {
  state.moreMenuOpen = false;
  tapSession.dispose();
  await clearDeviceIdentity().catch(() => {});
  state.identity = null;
  state.conversations = [];
  state.snapshots.clear();
  state.streams.clear();
  state.selectedId = null;
  state.mobileView = 'list';
  state.mobileTab = 'chats';
  state.turboAcknowledged = false;
  state.turboWriteConfirmed = false;
  state.turboConfirmedCids = new Set();
  state.newChatTurboDefault = false;
  saveTurboConfirmedCid(null, '', false);
  saveNewChatTurboDefault(null, false);
  state.draftMedia = [];
  state.draftMediaByCid.clear();
  state.loadingOlderCid = '';
  state.draftIdempotencyKey = createIdempotencyKey();
  state.pendingApproveKeys.clear();
  state.pendingResumeKeys.clear();
  state.approvingByCid.clear();
  state.approvingHash = '';
  state.studioOverview = null;
  state.inboxOpen = false;
  state.inboxFilter = 'all';
  state.inboxData = null;
  state.inboxLoading = false;
  state.inboxError = '';
  state.studioDrawerOpen = false;
  state.selectedProjectId = '';
  state.resumeState = null;
  state.modelCatalog = null;
  state.slashCommands = null;
  state.viewer = createInitialViewerState();
  state.modelPopoverOpen = false;
  state.contextPopoverOpen = false;
  state.newChatOpen = false;
  state.newChatBusy = false;
  state.newChatTurboConfirmed = false;
  alertManager.reset();
  state.showHiddenModels = false;
  state.modelSelectBusy = false;
  state.streamStartedAt = 0;
  setActionNotice('');
  resetCancelConfirm();
  workspaceRefs = null;
  pairView.loadHealthForPairing();
}

function captureCurrentThemeSnapshot(extra = {}) {
  return {
    theme: state.themePref,
    palette: state.palettePref,
    listStyle: state.sidebarGroupBy,
    layout: state.layoutPref,
    glass: state.liquidGlassPref,
    glassLevel: state.liquidGlassLevel,
    wallpaper: state.wallpaperId,
    customUrl: state.wallpaperId === 'custom' ? state.wallpaperCustomUrl : '',
    opacity: state.wallpaperOpacity,
    blur: state.wallpaperBlurPx,
    radius: state.cardRadiusPx,
    surfaceAlpha: state.surfaceAlpha,
    projectGap: state.projectGapPx,
    composerFooter: { ...(state.composerFooterVis || { context: true, speed: true, quota: true }) },
    ...extra,
  };
}

function ensureCustomThemesBackfilled() {
  const res = backfillCustomThemes(captureCurrentThemeSnapshot());
  if (!res.changed) return false;
  state.customThemes = res.list;
  if (state.activeCustomThemeId && !res.list.some((t) => t.id === state.activeCustomThemeId)) {
    state.activeCustomThemeId = '';
    writeActiveCustomThemeId('');
  }
  return true;
}

function syncActiveCustomTheme() {
  ensureCustomThemesBackfilled();
  if (!state.activeCustomThemeId) return null;
  const cur = (state.customThemes || []).find((t) => t.id === state.activeCustomThemeId);
  if (!cur) {
    state.activeCustomThemeId = '';
    writeActiveCustomThemeId('');
    return null;
  }
  const res = saveCustomTheme(captureCurrentThemeSnapshot({ id: cur.id, name: cur.name }), state.customThemes);
  if (!res.ok) return null;
  state.customThemes = res.list;
  const descEl = workspaceRefs?.moreMenu?.querySelector?.(`.rc-tp-card[data-custom-theme="${cur.id}"] .rc-tp-desc`);
  if (descEl) descEl.textContent = formatCustomThemeDesc(res.theme);
  return res;
}

function applyThemeSpec(pack, isCustom = false) {
  if (!pack) return;
  state.activeCustomThemeId = isCustom ? pack.id : '';
  writeActiveCustomThemeId(state.activeCustomThemeId);
  state.themePref = pack.theme;
  state.palettePref = normalizePaletteId(pack.palette);
  writeStoredPref(STORAGE_KEYS.themePref, state.themePref);
  writeStoredPref(STORAGE_KEYS.palettePref, state.palettePref);
  applyThemePref(state.themePref, state.palettePref);
  if (isCustom || (pack.wallpaper !== 'none' && !state.liquidGlassPref)) {
    const nextGlass = isCustom ? pack.glass !== false : true;
    state.liquidGlassPref = nextGlass;
    writeStoredPref(STORAGE_KEYS.liquidGlass, nextGlass ? 'on' : 'off');
    applyLiquidGlassPref(nextGlass);
  }
  if (isCustom && pack.glassLevel !== undefined) {
    state.liquidGlassLevel = applyLiquidGlassLevel(pack.glassLevel);
    writeLiquidGlassLevel(state.liquidGlassLevel);
  }
  if (pack.wallpaper === 'custom' && pack.customUrl) {
    state.wallpaperCustomUrl = pack.customUrl;
    writeWallpaperPrefs({ customUrl: pack.customUrl });
  }
  const wpApplied = applyWallpaperPrefs({
    id: pack.wallpaper,
    opacity: pack.opacity,
    customUrl: state.wallpaperCustomUrl,
  });
  state.wallpaperId = wpApplied.id;
  state.wallpaperTone = wpApplied.tone;
  state.wallpaperOpacity = wpApplied.opacity;
  writeWallpaperPrefs({ id: wpApplied.id, opacity: wpApplied.opacity });
  const tuneReq = { wallpaperBlurPx: pack.blur, cardRadiusPx: pack.radius, surfaceAlpha: pack.surfaceAlpha };
  if (pack.projectGap !== undefined) tuneReq.projectGapPx = pack.projectGap;
  const tuned = applyAppearanceTuning(tuneReq);
  Object.assign(state, tuned);
  writeAppearanceTuning(tuned);
  if (isCustom) {
    if (pack.layout !== undefined) {
      state.layoutPref = normalizeLayoutPref(pack.layout);
      writeStoredPref(STORAGE_KEYS.layoutPref, state.layoutPref);
      applyLayoutAttrs();
    }
    if (pack.listStyle !== undefined) {
      state.sidebarGroupBy = normalizeListStyle(pack.listStyle);
      writeStoredPref(STORAGE_KEYS.sidebarGroupBy, state.sidebarGroupBy);
      renderFilterChips();
      renderSidebarList();
    }
    if (pack.composerFooter !== undefined) {
      state.composerFooterVis = saveComposerFooterVis(pack.composerFooter);
      syncComposerControls();
    }
  }
  setActionNotice(isCustom ? `已应用自定义主题：${pack.name}` : `已切换主题：${pack.name}（${pack.desc}）`);
}

const moreMenuCtrl = createMoreMenuController({
  state,
  getMenuEl: () => workspaceRefs?.moreMenu,
  getWsClient: () => tapSession.getWsClient(),
  renderMenu: renderMobileMoreMenu,
  formatPresetBadge,
  layoutButtonLabel,
  themeButtonLabel,
  writeThemePref: (v) => writeStoredPref(STORAGE_KEYS.themePref, v),
  writePalettePref: (v) => writeStoredPref(STORAGE_KEYS.palettePref, normalizePaletteId(v)),
  writeLiquidGlassPref: (v) => writeStoredPref(STORAGE_KEYS.liquidGlass, v ? 'on' : 'off'),
  onSelectGlassLevel: (lvl) => {
    const next = applyLiquidGlassLevel(lvl);
    state.liquidGlassLevel = next;
    writeLiquidGlassLevel(next);
    syncActiveCustomTheme();
    const meta = GLASS_LEVELS.find((x) => x.id === next);
    setActionNotice(`液态效果已切至：${meta ? meta.hint : next}`);
  },
  onApplyThemePack: (packId) => applyThemeSpec(getVisualThemePack(packId), false),
  onApplyCustomTheme: (id) => {
    ensureCustomThemesBackfilled();
    applyThemeSpec((state.customThemes || []).find((t) => t.id === id), true);
  },
  onSaveCustomTheme: (name) => {
    ensureCustomThemesBackfilled();
    const res = saveCustomTheme(captureCurrentThemeSnapshot({ name }), state.customThemes);
    if (!res.ok) {
      setActionNotice('本地存储空间不足，请先删除旧主题或换较小壁纸后再保存');
      return;
    }
    state.customThemes = res.list;
    state.activeCustomThemeId = res.theme.id;
    writeActiveCustomThemeId(res.theme.id);
    setActionNotice(`${res.updated ? '已更新' : '已保存'}主题：${res.theme.name}`);
  },
  onDeleteCustomTheme: (id) => {
    const res = deleteCustomTheme(id, state.customThemes);
    if (!res.ok) return;
    state.customThemes = res.list;
    if (state.activeCustomThemeId === id) {
      state.activeCustomThemeId = '';
      writeActiveCustomThemeId('');
    }
    setActionNotice(`已删除主题：${res.removed.name}`);
  },
  onOpenAppearanceSection: ensureCustomThemesBackfilled,
  onThemeConfigEdited: syncActiveCustomTheme,
  onSelectWallpaper: (nextId) => {
    const applied = applyWallpaperPrefs({
      id: nextId,
      tone: state.wallpaperTone,
      opacity: state.wallpaperOpacity,
      customUrl: state.wallpaperCustomUrl,
    });
    state.wallpaperId = applied.id;
    writeWallpaperPrefs({ id: applied.id });
    syncActiveCustomTheme();
    setActionNotice(`背景壁纸已切换：${getWallpaperSummaryLabel(applied.id)}`);
  },
  onSelectWallpaperTone: (nextTone) => {
    const applied = applyWallpaperPrefs({
      id: state.wallpaperId,
      tone: nextTone,
      customUrl: state.wallpaperCustomUrl,
    });
    state.wallpaperTone = applied.tone;
    state.wallpaperOpacity = applied.opacity;
    writeWallpaperPrefs({ tone: applied.tone, opacity: applied.opacity });
    syncActiveCustomTheme();
    setActionNotice(`背景遮罩已切换：${getWallpaperToneLabel(applied.tone, applied.opacity)}`);
  },
  onSelectWallpaperOpacity: (nextOpacity, { commit = true } = {}) => {
    const applied = applyWallpaperPrefs({
      id: state.wallpaperId,
      opacity: nextOpacity,
      customUrl: state.wallpaperCustomUrl,
    });
    state.wallpaperTone = applied.tone;
    state.wallpaperOpacity = applied.opacity;
    if (commit) {
      writeWallpaperPrefs({ opacity: applied.opacity });
      syncActiveCustomTheme();
    }
  },
  onPickCustomWallpaper: async (file) => {
    try {
      const dataUrl = await compressCustomWallpaperFile(file);
      const saved = writeWallpaperPrefs({ id: 'custom', customUrl: dataUrl });
      if (!saved) {
        setActionNotice('图片体积过大，浏览器本地空间不足，请换一张较小的图片');
        return;
      }
      state.wallpaperCustomUrl = dataUrl;
      const applied = applyWallpaperPrefs({
        id: 'custom',
        tone: state.wallpaperTone,
        opacity: state.wallpaperOpacity,
        customUrl: dataUrl,
      });
      state.wallpaperId = applied.id;
      syncActiveCustomTheme();
      setActionNotice('已更换为自定义背景壁纸');
    } catch (err) {
      setActionNotice(err?.message || '自定义壁纸读取失败');
    }
  },
  onSelectWallpaperBlur: (nextBlur, { commit = true } = {}) => {
    const { wallpaperBlurPx } = applyAppearanceTuning({ wallpaperBlurPx: nextBlur });
    state.wallpaperBlurPx = wallpaperBlurPx;
    if (commit) {
      writeAppearanceTuning({ wallpaperBlurPx });
      syncActiveCustomTheme();
    }
  },
  onSelectCardRadius: (nextRadius, { commit = true } = {}) => {
    const { cardRadiusPx } = applyAppearanceTuning({ cardRadiusPx: nextRadius });
    state.cardRadiusPx = cardRadiusPx;
    if (commit) {
      writeAppearanceTuning({ cardRadiusPx });
      syncActiveCustomTheme();
    }
  },
  onSelectSurfaceAlpha: (nextAlpha, { commit = true } = {}) => {
    const { surfaceAlpha } = applyAppearanceTuning({ surfaceAlpha: nextAlpha });
    state.surfaceAlpha = surfaceAlpha;
    if (commit) {
      writeAppearanceTuning({ surfaceAlpha });
      syncActiveCustomTheme();
    }
  },
  onSelectProjectGap: (nextGap, { commit = true } = {}) => {
    const applied = applyProjectGapPref(nextGap);
    state.projectGapPx = applied;
    if (commit) {
      writeProjectGap(applied);
      syncActiveCustomTheme();
    }
  },
  getLayoutMode: getResolvedLayoutMode,
  onToggleDesktopOverview: () => {
    state.overviewCollapsed = !state.overviewCollapsed;
    writeStoredPref(STORAGE_KEYS.overviewCollapsed, state.overviewCollapsed ? 'true' : 'false');
    applyLayoutAttrs();
  },
  onToggleSidebarGroupBy: () => {
    const order = ['auto', 'project', 'recent'];
    const cur = order.includes(state.sidebarGroupBy) ? state.sidebarGroupBy : 'auto';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    state.sidebarGroupBy = next;
    writeStoredPref(STORAGE_KEYS.sidebarGroupBy, next);
    renderFilterChips();
    renderSidebarList();
    setActionNotice(
      next === 'auto'
        ? '列表风格已切换：跟随桌面端'
        : next === 'project'
          ? '列表风格已切换：按项目（官方）'
          : '列表风格已切换：平铺'
    );
  },
  onToggleNewChatTurboDefault: () => {
    state.newChatTurboDefault = !state.newChatTurboDefault;
    saveNewChatTurboDefault(state.identity, state.newChatTurboDefault);
    setActionNotice(
      state.newChatTurboDefault ? '已开启：新会话默认确认 TURBO' : '已关闭：新会话需手动确认 TURBO'
    );
  },
  alertManager,
  setActionNotice,
  writeLayoutPref: (v) => writeStoredPref(STORAGE_KEYS.layoutPref, v),
  applyLayoutAttrs,
  renderSidebarList,
  renderStudioPanels,
  syncComposerControls: () => syncComposerControls(),
  refreshAllData: () => tapSession.refreshAllData(),
  handleUnpairDevice,
});
const renderMoreMenu = () => moreMenuCtrl.render();

function toggleMoreMenu(ev) {
  ev?.stopPropagation?.();
  state.moreMenuOpen = !state.moreMenuOpen;
  if (state.moreMenuOpen && (state.modelPopoverOpen || state.contextPopoverOpen)) {
    state.modelPopoverOpen = false;
    state.contextPopoverOpen = false;
    syncComposerControls();
  }
  renderMoreMenu();
}

function ensureWorkspaceShell() {
  if (workspaceRefs && rootEl.contains(workspaceRefs.topbar)) {
    return workspaceRefs;
  }
  const { topbar, ...restRefs } = createWorkspaceShellDom({
    rootEl,
    state,
    layoutButtonLabel,
    handlers: {
      onToggleSidebar: () => {
        state.sidebarCollapsed = !state.sidebarCollapsed;
        writeStoredPref(STORAGE_KEYS.sidebarCollapsed, state.sidebarCollapsed ? 'true' : 'false');
        applyLayoutAttrs();
      },
      onCycleLayoutMode: () => {
        const order = ['auto', 'desktop', 'mobile'];
        const next = order[(order.indexOf(state.layoutPref) + 1) % order.length];
        state.layoutPref = next;
        writeStoredPref(STORAGE_KEYS.layoutPref, next);
        syncActiveCustomTheme();
        applyLayoutAttrs();
        renderSidebarList();
      },
      onToggleOverview: () => {
        state.overviewCollapsed = !state.overviewCollapsed;
        writeStoredPref(STORAGE_KEYS.overviewCollapsed, state.overviewCollapsed ? 'true' : 'false');
        applyLayoutAttrs();
      },
      onToggleInbox: () => {
        state.inboxOpen = !state.inboxOpen;
        renderDecisionInbox();
        if (state.inboxOpen) refreshDecisionInbox({ force: false });
      },
      onResizePane: (kind, widthPx, { commit = false } = {}) => {
        const cssVar = kind === 'sidebar' ? '--rc-sidebar-w' : '--rc-overview-w';
        const storeKey = kind === 'sidebar' ? STORAGE_KEYS.sidebarWidth : STORAGE_KEYS.overviewWidth;
        const vw = typeof window !== 'undefined' ? Number(window.innerWidth || DESKTOP_BREAKPOINT_PX) : DESKTOP_BREAKPOINT_PX;
        if (widthPx === null) {
          rootEl?.style?.removeProperty?.(cssVar);
          if (commit) {
            writeStoredPref(storeKey, '');
            applyLayoutAttrs();
          }
          return;
        }
        const otherPane = kind === 'sidebar' ? workspaceRefs?.overviewPane : workspaceRefs?.sidebar;
        const otherCollapsed = kind === 'sidebar' ? state.overviewCollapsed : state.sidebarCollapsed;
        const clamped = clampPaneWidth(kind, widthPx, {
          viewportWidth: vw,
          otherPaneWidth: otherCollapsed ? 0 : Math.round(otherPane?.getBoundingClientRect?.().width || 0),
          otherCollapsed,
        });
        rootEl?.style?.setProperty?.(cssVar, `${clamped.value}px`);
        const resizerEl = kind === 'sidebar' ? workspaceRefs?.sidebarResizer : workspaceRefs?.overviewResizer;
        resizerEl?.setAttribute('aria-valuemax', String(clamped.max));
        resizerEl?.setAttribute('aria-valuenow', String(clamped.value));
        if (commit) writeStoredPref(storeKey, String(clamped.value));
      },
      onRefreshAll: async () => {
        const ok = await tapSession.refreshAllData({ manual: true });
        if (ok) setActionNotice(state.wsStatus === 'connected' ? '已刷新最新状态' : '正在尝试重连…');
      },
      onUnpair: () => handleUnpairDevice(),
      onToggleMoreMenu: toggleMoreMenu,
      onSearchInput: (q) => {
        state.searchQuery = q;
        renderSidebarList();
      },
      onOpenNewChat: () => {
        state.newChatOpen = true;
        state.newChatProjectId = state.selectedProjectId || '';
        state.newChatError = '';
        state.newChatTurboConfirmed = Boolean(state.newChatTurboDefault);
        mobileHistory.enterModal();
        renderNewChatOverlay();
      },
      onBackToList: () => mobileHistory.leaveDetail(),
      onOpenArtifacts: () => viewerCtrl.openArtifacts(state.selectedId || ''),
      onOpenGitDiff: () => viewerCtrl.openGit({ cascadeId: state.selectedId || '' }),
      onOpenReceipt: () => viewerCtrl.openReceipt(state.selectedId || ''),
      onRefreshSelectedSnapshot: () => {
        if (state.selectedId) {
          tapSession.fetchAndRenderSnapshot(state.selectedId);
          tapSession.refreshStudioOverview(state.selectedId);
        }
      },
      onOpenSelectedConvoActions: () => {
        if (state.selectedId) convoActionSheet.open(state.selectedId);
      },
      onDismissActionBanner: () => {
        state.actionError = '';
        setActionNotice('');
        syncComposerControls();
      },
      onToggleTurboWrite: (checked) => {
        state.turboWriteConfirmed = Boolean(checked);
        if (state.selectedId) {
          if (state.turboWriteConfirmed) state.turboConfirmedCids.add(state.selectedId);
          else state.turboConfirmedCids.delete(state.selectedId);
          saveTurboConfirmedCid(state.identity, state.selectedId, state.turboWriteConfirmed);
        }
        syncComposerControls();
      },
      onDraftInput: (val, target) => {
        state.draftText = val;
        if (state.selectedId) saveConversationDraft(state.selectedId, state.draftText);
        state.draftIdempotencyKey = createIdempotencyKey();
        state.actionError = '';
        autoResizeTextarea(target);
        syncComposerControls();
      },
      onSendDraft: () => handleSendDraft(),
      onAttachImageFiles: (files) => attachImageFiles(files),
      onCancelConvo: () => handleCancelConvo(),
      onSwitchMobileTab: (tab) => {
        state.mobileTab = tab;
        state.mobileView = 'list';
        applyLayoutAttrs();
        renderSidebarList();
        if (tab === 'approvals') {
          refreshDecisionInbox({ force: false });
        } else if (tab === 'overview') {
          renderStudioPanels();
        }
      },
    },
  });
  workspaceRefs = {
    topbar,
    ...restRefs,
  };
  applyLayoutAttrs();
  return workspaceRefs;
}

function canSteer() {
  const role = state.identity?.role || 'observe';
  return role === 'steer' || role === 'admin';
}

const handleDownloadFile = (cid, filePath) =>
  downloadRemoteFile({ wsClient: tapSession.getWsClient(), cascadeId: cid || state.selectedId || '', filePath, setActionNotice, setActionError: (msg) => { state.actionError = msg; syncComposerControls(); } });

const openProjectCreator = () =>
  openNewProjectModal({
    wsClient: tapSession.getWsClient(),
    canWrite: canSteer(),
    onCreated: (proj) => { setActionNotice(proj?.name ? `已创建项目「${proj.name}」` : '项目已创建'); tapSession.refreshAllData(); },
  });

const viewerCtrl = createViewerController({
  state,
  getHostEl: () => workspaceRefs?.viewerDrawer || null,
  getWsClient: () => tapSession.getWsClient(),
  canSteer,
  onEnterModal: () => mobileHistory.enterModal(),
  onLeaveModal: () => mobileHistory.leaveModal(),
  onDownloadFile: handleDownloadFile,
  onInsertQuickReply: (text) => {
    if (!state.selectedId || !text) return;
    state.draftText = text;
    saveConversationDraft(state.selectedId, text);
    state.draftIdempotencyKey = createIdempotencyKey();
    syncComposerControls();
    workspaceRefs?.draftInput?.focus();
  },
});

const convoActions = createConvoActionHandlers({
  state,
  getWsClient: () => tapSession.getWsClient(),
  canSteer,
  createIdempotencyKey,
  setActionNotice,
  syncComposerControls: () => syncComposerControls(),
  renderDetailTimeline: () => renderDetailTimeline(),
  fetchAndRenderSnapshot: (cid) => tapSession.fetchAndRenderSnapshot(cid),
  refreshAllData: () => tapSession.refreshAllData(),
  renderSidebar: () => {
    renderFilterChips();
    renderSidebarList();
  },
  onArchivedSelected: () => {
    state.selectedId = null;
    if (getResolvedLayoutMode() === 'mobile') {
      state.mobileView = 'list';
      applyLayoutAttrs();
    }
  },
});
const {
  resetCancelConfirm,
  attachImageFiles,
  handleSelectModelOption,
  handleSendDraft,
  handleApproveStep,
  handleCancelConvo,
  handleResumeConvo,
  handleCompactConvo,
  handleAnnotateConvo,
  handleCopyConvoId,
  handleCopyConvoTranscript,
} = convoActions;
const convoActionSheet = createConvoActionSheetController({
  state,
  getRefs: () => workspaceRefs,
  canSteer,
  handleAnnotateConvo,
  handleCopyConvoId,
  handleCopyConvoTranscript,
  onEnterModal: () => mobileHistory.enterModal(),
  onLeaveModal: () => mobileHistory.leaveModal(),
});

const newChatCtrl = createNewChatController({
  state,
  getRefs: () => workspaceRefs,
  getWsClient: () => tapSession.getWsClient(),
  canSteer,
  isTurboPreset: requiresTurboAck,
  createIdempotencyKey,
  uuidRe: UUID_RE,
  setActionNotice,
  selectConversation: (cid, opts) => tapSession.selectConversation(cid, opts),
  refreshAllData: () => tapSession.refreshAllData(),
  onCreatedWithTurbo: (cid) => {
    if (!cid) return;
    state.turboConfirmedCids.add(cid);
    saveTurboConfirmedCid(state.identity, cid, true);
  },
  onRequestClose: () => mobileHistory.leaveModal(),
});
const renderNewChatOverlay = () => newChatCtrl.render();
const mobileHistory = createMobileHistoryController({
  state,
  getLayoutMode: getResolvedLayoutMode,
  onNavigateToList: () => {
    state.mobileView = 'list';
    state.moreMenuOpen = state.modelPopoverOpen = state.contextPopoverOpen = false;
    renderMoreMenu();
    applyLayoutAttrs();
    syncComposerControls();
  },
  onNavigateToDetail: (cid) => {
    if (cid && UUID_RE.test(cid)) tapSession.selectConversation(cid, { skipHistoryPush: true });
  },
  onCloseOverlays: () => {
    state.moreMenuOpen = state.modelPopoverOpen = state.contextPopoverOpen = false;
    renderMoreMenu();
    syncComposerControls();
  },
  onCloseModal: () => {
    if (convoActionSheet.isOpen()) {
      convoActionSheet.close({ fromHistory: true });
      return;
    }
    if (state.viewer.open) {
      state.viewer.open = false;
      viewerCtrl.render();
      return;
    }
    if (state.newChatBusy) return;
    state.newChatOpen = false;
    state.newChatError = '';
    renderNewChatOverlay();
  },
});

function refreshModels(cascadeId = state.selectedId) {
  const ws = tapSession.getWsClient();
  if (!ws) return;
  const seq = ++modelReqSeq;
  const reqCid = cascadeId || '';
  ws
    .fetchModels(reqCid)
    .then((res) => {
      if (!res?.ok || !tapSession.getWsClient() || seq !== modelReqSeq) return;
      if (reqCid && state.selectedId !== reqCid) return;
      state.modelCatalog = res;
      if (Array.isArray(res.slashCommands) && res.slashCommands.length > 0) {
        state.slashCommands = res.slashCommands;
      }
      if (state.identity) syncComposerControls();
    })
    .catch(() => {});
}

function getEffectiveResumeState(cid) {
  if (!cid) return null;
  const snap = state.snapshots.get(cid);
  const direct = state.resumeState && state.resumeState.cascadeId === cid ? state.resumeState : null;
  const rs = direct || snap?.resumeState || null;
  if (!rs || rs.interrupted !== true || rs.active === true) return null;
  const convo = state.conversations.find((c) => c.id === cid);
  const statusStr = String(snap?.status ?? convo?.status ?? '');
  if (/RUNNING|BUSY|CANCEL|WAIT/i.test(statusStr)) return null;
  if ((snap?.waitingSteps?.length || 0) > 0 || (convo?.waitingSteps?.length || 0) > 0) return null;
  return rs;
}

function renderSidebarProjectsBar() {
  renderSidebarProjectsBarView(ensureWorkspaceShell(), state, {
    onSelectProject: (nextPid) => {
      state.selectedProjectId = nextPid || '';
      renderStudioPanels();
      renderSidebarList();
    },
  });
}

function renderStudioPanels() {
  const refs = ensureWorkspaceShell();
  const selectedConvo =
    state.selectedId ? state.conversations.find((c) => c.id === state.selectedId) || null : null;
  const snapshot = state.selectedId ? state.snapshots.get(state.selectedId) || null : null;
  renderOverviewPanel(refs.overviewPane, {
    overview: state.studioOverview,
    selectedConvo,
    snapshot,
    wsStatus: state.wsStatus,
    hostAttached: state.hostAttached,
    globalPreset: state.globalPreset,
    deviceName: state.identity?.deviceName || '',
    role: state.identity?.role || 'observe',
    selectedProjectId: state.selectedProjectId,
    usageRange: state.usageRange,
    onChangeUsageRange: (nextRange) => {
      state.usageRange = nextRange;
      renderStudioPanels();
    },
    onSelectProject: (nextPid) => {
      state.selectedProjectId = nextPid || '';
      renderStudioPanels();
      renderSidebarList();
    },
    onOpenProjectGit: ({ projectId }) => {
      viewerCtrl.openGit({ projectId, cascadeId: '' });
    },
    onCopyId: (cid, btn) => copyTextWithFeedback(btn, cid, { idleText: '复制 ID', doneText: '已复制' }),
  });
  renderSidebarProjectsBar();
}

function syncComposerControls() {
  const refs = ensureWorkspaceShell();
  const writable = canSteer();
  const online = Boolean(state.hostAttached && state.wsStatus === 'connected');
  const hasSelection = Boolean(state.selectedId);
  const needTurboConfirm = requiresTurboAck(state.globalPreset);

  refs.composerCard.setAttribute('data-writable', writable ? 'true' : 'false');
  refs.composerCard.setAttribute('data-has-selection', hasSelection ? 'true' : 'false');
  refs.roleBanner.setAttribute('data-writable', writable ? 'true' : 'false');
  if (writable) {
    refs.roleBannerText.textContent = '受控远程操控模式：支持远程发送消息、停止当前任务与仅本次 (Allow Once) / 拒绝审批。';
    refs.roleBannerPill.setAttribute('data-tone', 'ok');
    refs.roleBannerPill.textContent = String(state.identity?.role || 'steer').toUpperCase();
    refs.composerRow.classList.remove('rc-hidden');
  } else {
    refs.roleBannerText.textContent = '只读观察模式 · 如需发送或审批，请在电脑端「设置 → 远程控制」升为协作 (steer)';
    refs.roleBannerPill.setAttribute('data-tone', 'info');
    refs.roleBannerPill.textContent = 'READ-ONLY';
    refs.composerRow.classList.add('rc-hidden');
  }

  syncTurboConfirmBar(refs.turboWriteLabel, refs.turboWriteCheckbox, refs.turboWriteText, {
    writable,
    needTurboConfirm,
    confirmed: state.turboWriteConfirmed,
    busy: state.sendBusy || state.resumeBusy,
  });
  if (refs.newChatBtn) {
    refs.newChatBtn.classList.toggle('rc-hidden', !writable);
    refs.newChatBtn.disabled = !online || state.newChatBusy;
  }
  renderNewChatOverlay();

  const activeConvo = hasSelection ? state.conversations.find((c) => c.id === state.selectedId) || null : null;
  const activeSnap = hasSelection ? state.snapshots.get(state.selectedId) || null : null;
  const authStatus = activeSnap?.status ?? activeConvo?.status;
  let streamEntry = hasSelection ? state.streams.get(state.selectedId) || null : null;
  if (
    streamEntry &&
    typeof streamEntry === 'object' &&
    authStatus &&
    !isRunningStatus(authStatus) &&
    streamEntry.updatedAt &&
    Date.now() - streamEntry.updatedAt > 15_000
  ) {
    state.streams.delete(state.selectedId);
    streamEntry = null;
  }
  const streamText = typeof streamEntry === 'string' ? streamEntry : streamEntry?.text ?? '';
  const isStreaming = Boolean(hasSelection && isConversationTurnActive(activeConvo, activeSnap, streamEntry));
  const rawStepPlan = hasSelection ? extractLatestStepPlan(activeSnap?.steps, activeSnap?.latestStepPlan) : null;
  const dismissedPlanSig = state.selectedId && state.stepPlanDismissedByCid ? state.stepPlanDismissedByCid.get(state.selectedId) : '';
  const stepPlan = rawStepPlan && !(rawStepPlan.allDone && dismissedPlanSig === rawStepPlan.signature) ? rawStepPlan : null;
  const userPlanPref = state.selectedId && state.stepPlanToggleByCid ? state.stepPlanToggleByCid.get(state.selectedId) : undefined;
  const stepPlanExpanded = userPlanPref !== undefined ? Boolean(userPlanPref) : Boolean(stepPlan && !stepPlan.allDone);
  renderStepPlanBar(refs.stepPlanBar, {
    plan: stepPlan,
    expanded: stepPlanExpanded,
    onToggle: (nextOpen) => {
      if (!state.selectedId) return;
      if (!state.stepPlanToggleByCid) state.stepPlanToggleByCid = new Map();
      state.stepPlanToggleByCid.set(state.selectedId, Boolean(nextOpen));
      syncComposerControls();
    },
    onDismiss: (planObj) => {
      if (!state.selectedId || !planObj?.signature) return;
      if (!state.stepPlanDismissedByCid) state.stepPlanDismissedByCid = new Map();
      state.stepPlanDismissedByCid.set(state.selectedId, planObj.signature);
      syncComposerControls();
    },
  });

  renderResumeBanner(refs.resumeBanner, {
    resumeState: isStreaming ? null : getEffectiveResumeState(state.selectedId),
    canWrite: writable,
    online,
    needTurboConfirm,
    turboConfirmed: state.turboWriteConfirmed,
    busy: state.resumeBusy,
    onResume: handleResumeConvo,
  });

  const activeOpusGate =
    !isStreaming && state.selectedId && state.studioOverview?.activeCascade?.cascadeId === state.selectedId
      ? state.studioOverview.activeCascade.opusGate
      : null;
  renderOpusGateBanner(refs.opusBanner, {
    opusGate: activeOpusGate,
    canWrite: writable,
    online,
    busy: state.opusDismissBusy,
    reviewerModel: state.studioOverview?.studioPrefs?.opusGateModel || 'opus',
    studioPrefs: state.studioOverview?.studioPrefs || null,
    quota: state.studioOverview?.quota || null,
    onReview: opusGateActions.triggerReview,
    onDismiss: opusGateActions.dismiss,
  });

  renderMediaPreviewStrip(refs.mediaStrip, state.draftMedia, {
    disabled: state.sendBusy,
    onRemove: (imgId) => {
      state.draftMedia = state.draftMedia.filter((m) => m.id !== imgId);
      state.draftIdempotencyKey = createIdempotencyKey();
      syncComposerControls();
    },
  });

  if (refs.draftInput.value !== state.draftText) {
    refs.draftInput.value = state.draftText;
  }
  autoResizeTextarea(refs.draftInput);
  renderSlashCommandBar(refs.slashBar, {
    draftText: state.draftText,
    slashCommands: state.slashCommands,
    writable,
    online: Boolean(online && hasSelection && !state.sendBusy),
    onPick: (nextCmd) => {
      state.draftText = nextCmd;
      if (state.selectedId) saveConversationDraft(state.selectedId, nextCmd);
      state.draftIdempotencyKey = createIdempotencyKey();
      refs.draftInput.value = nextCmd;
      autoResizeTextarea(refs.draftInput);
      syncComposerControls();
      refs.draftInput.focus();
    },
  });
  refs.draftInput.disabled = !writable || !online || !hasSelection || state.sendBusy;
  refs.sendBtn.textContent = state.sendBusy ? '发送中…' : '发送';
  const hasDraftPayload = Boolean(state.draftText.trim()) || state.draftMedia.length > 0;
  refs.sendBtn.disabled =
    !writable ||
    !online ||
    !hasSelection ||
    state.sendBusy ||
    !hasDraftPayload ||
    (needTurboConfirm && !state.turboWriteConfirmed);
  if (state.cancelBusy) {
    refs.cancelBtn.textContent = '停止中…';
  } else if (state.cancelConfirmArmedCid && state.cancelConfirmArmedCid === state.selectedId) {
    refs.cancelBtn.textContent = '确认停止？';
  } else {
    refs.cancelBtn.textContent = '停止';
  }
  refs.cancelBtn.disabled = !writable || !online || !hasSelection || state.cancelBusy;

  const showCancelControl = Boolean(
    isStreaming || state.cancelBusy || (state.cancelConfirmArmedCid && state.cancelConfirmArmedCid === state.selectedId)
  );
  refs.composerCard.setAttribute('data-streaming', showCancelControl ? 'true' : 'false');
  const activeMetrics =
    hasSelection && state.studioOverview?.activeCascade?.cascadeId === state.selectedId
      ? state.studioOverview.activeCascade.metrics || null
      : null;

  renderComposerFooterBar(refs, {
    catalog: state.modelCatalog,
    studioPrefs: state.studioOverview?.studioPrefs || state.modelCatalog?.studioPrefs || null,
    modelPopoverOpen: state.modelPopoverOpen,
    contextPopoverOpen: state.contextPopoverOpen,
    showHiddenModels: state.showHiddenModels,
    modelBusy: state.modelSelectBusy,
    metrics: activeMetrics,
    quota: state.studioOverview?.quota || null,
    footerVis: state.composerFooterVis,
    canWrite: writable,
    online,
    hasSelection,
    sendBusy: state.sendBusy,
    compactBusy: state.compactBusy,
    compactSupported: state.capabilities?.compact !== false,
    mediaCount: state.draftMedia.length,
    onToggleModelPopover: () => {
      state.modelPopoverOpen = !state.modelPopoverOpen;
      if (state.modelPopoverOpen) state.contextPopoverOpen = false;
      if (!state.modelPopoverOpen) state.showHiddenModels = false;
      if (state.modelPopoverOpen && (!state.modelCatalog || !state.modelCatalog.families?.length)) {
        refreshModels(state.selectedId);
      }
      syncComposerControls();
    },
    onToggleContextPopover: () => {
      state.contextPopoverOpen = !state.contextPopoverOpen;
      if (state.contextPopoverOpen) {
        state.modelPopoverOpen = false;
        state.showHiddenModels = false;
      }
      syncComposerControls();
    },
    onToggleShowHiddenModels: () => {
      state.showHiddenModels = !state.showHiddenModels;
      syncComposerControls();
    },
    onSelectModelOption: handleSelectModelOption,
    onCloseModelPopover: () => {
      state.modelPopoverOpen = false;
      state.showHiddenModels = false;
      syncComposerControls();
    },
    onCloseContextPopover: () => {
      state.contextPopoverOpen = false;
      syncComposerControls();
    },
    onCompact: handleCompactConvo,
    onPickCamera: () => refs.mediaCameraInput?.click(),
    onPickImages: () => refs.mediaImageInput?.click(),
    onPickFiles: () => refs.mediaFileInput?.click(),
    onScrollBottom: (act) => {
      if (act === 'back') {
        state.mobileView = 'list';
        applyLayoutAttrs();
      } else {
        refs.timeline.scrollTop = refs.timeline.scrollHeight;
      }
    },
  });

  if (state.actionError) {
    refs.actionBanner.classList.remove('rc-hidden');
    refs.actionBanner.setAttribute('data-tone', 'danger');
    refs.actionBanner.textContent = state.actionError;
  } else if (state.actionNotice) {
    refs.actionBanner.classList.remove('rc-hidden');
    refs.actionBanner.setAttribute('data-tone', 'ok');
    refs.actionBanner.textContent = state.actionNotice;
  } else {
    refs.actionBanner.classList.add('rc-hidden');
    refs.actionBanner.textContent = '';
  }
}

const opusGateActions = createOpusGateActions({
  state,
  getWsClient: () => tapSession.getWsClient(),
  canSteer,
  requiresTurboAck,
  createIdempotencyKey,
  buildPrompt: buildOpusReviewPrompt,
  setActionNotice,
  syncComposerControls,
  refreshStudioOverview: (cid) => tapSession.refreshStudioOverview(cid),
  refreshAllData: () => tapSession.refreshAllData(),
});

function renderTopStatus() {
  const refs = ensureWorkspaceShell();
  applyLayoutAttrs();

  const wsInfo = normalizeWsStatus(state.wsStatus, state.wsDetail);
  refs.brandDot.setAttribute('data-state', state.wsStatus);
  refs.wsPill.setAttribute('data-tone', wsInfo.tone);
  refs.wsPill.textContent =
    state.wsStatus === 'connected' && state.wsRttMs > 0 ? `${wsInfo.label} · ${state.wsRttMs}ms` : wsInfo.label;

  refs.hostPill.setAttribute('data-tone', state.hostAttached ? 'ok' : 'warn');
  refs.hostPill.setAttribute('data-connected', state.hostAttached && state.wsStatus === 'connected' ? 'true' : 'false');
  refs.hostPill.textContent = state.hostAttached ? 'CDP' : '只读离线';
  refs.hostPill.title = state.hostAttached
    ? `CDP 实时 (${state.source || 'cdp'})`
    : '宿主离线 · 磁盘只读';

  const presetInfo = formatPresetBadge(state.globalPreset);
  const isSafePreset = isSafeNonTurboPreset(state.globalPreset);
  refs.presetPill.setAttribute('data-tone', presetInfo.tone);
  refs.presetPill.setAttribute('data-safe', isSafePreset ? 'true' : 'false');
  refs.presetPill.textContent = Number(state.globalPreset) === 3 ? 'TURBO' : presetInfo.label;
  refs.presetPill.title = `本机权限策略：${presetInfo.label}`;

  const devName = state.identity?.deviceName || '已配对设备';
  const role = state.identity?.role || 'observe';
  refs.devicePill.textContent = `${devName} (${role})`;

  renderConnectionNoticeBar(refs.noticeBar, {
    state,
    alertManager,
    onRepair: () => handleUnpairDevice(),
    onReconnect: () => tapSession.getWsClient()?.reconnectNow?.(),
    onRelogin: () => navigateToReauth(),
  });
  syncComposerControls();
}

function renderFilterChips() {
  renderFilterChipsView({
    state,
    refs: ensureWorkspaceShell(),
    resolvedLayoutMode: getResolvedLayoutMode(),
    unreadIds: new Set(alertManager.getUnreadIds()),
    onSelectFilter: (id) => {
      state.filter = id;
      renderFilterChips();
      renderSidebarList();
    },
    onSelectGroupBy: (id) => {
      state.sidebarGroupBy = id;
      writeStoredPref(STORAGE_KEYS.sidebarGroupBy, id);
      syncActiveCustomTheme();
      renderFilterChips();
      renderSidebarList();
    },
    onToggleSubagents: () => {
      state.includeSubagents = !state.includeSubagents;
      renderFilterChips();
      renderSidebarList();
      const ws = tapSession.getWsClient();
      if (ws) {
        ws.refreshList(state.includeSubagents).then(tapSession.applyConvoListResult).catch(() => {});
      }
    },
    onSelectProject: (nextPid) => {
      state.selectedProjectId = nextPid || '';
      renderStudioPanels();
      renderFilterChips();
      renderSidebarList();
    },
  });
}

function handleDismissInboxItem(item) {
  if (!dismissRemoteInboxItem(item)) return;
  setActionNotice('已从收件箱移除（仅隐藏展示，不影响本机文件）');
  renderDecisionInbox();
  renderFilterChips();
  if (getResolvedLayoutMode() === 'mobile' && state.mobileTab === 'approvals') {
    renderSidebarList();
  }
}

function handleRestoreInboxDismissals(item = null) {
  const id = typeof item === 'string' ? item : item?.id || '';
  restoreRemoteInboxDismissals(id);
  setActionNotice(id ? '已恢复该收件箱条目' : '已恢复全部已隐藏条目');
  renderDecisionInbox();
  renderFilterChips();
  if (getResolvedLayoutMode() === 'mobile' && state.mobileTab === 'approvals') {
    renderSidebarList();
  }
}

function renderDecisionInbox() {
  if (!state.identity) return;
  const refs = ensureWorkspaceShell();
  const fallbackPending = collectPendingApprovals(state);
  const badgeCount = computeRemoteInboxBadgeCount(state.inboxData, fallbackPending.length);

  if (refs.inboxToggleBadge) {
    refs.inboxToggleBadge.textContent = String(badgeCount);
    if (badgeCount > 0) refs.inboxToggleBadge.classList.remove('rc-hidden');
    else refs.inboxToggleBadge.classList.add('rc-hidden');
  }
  if (refs.inboxToggleBtn) {
    refs.inboxToggleBtn.setAttribute('aria-pressed', state.inboxOpen ? 'true' : 'false');
  }
  if (refs.navApprovalsBadge) {
    refs.navApprovalsBadge.textContent = String(badgeCount);
    if (badgeCount > 0) refs.navApprovalsBadge.classList.remove('rc-hidden');
    else refs.navApprovalsBadge.classList.add('rc-hidden');
  }

  const jumpHandler = (cid, parentCid) => {
    const target = cid && UUID_RE.test(cid) ? cid : parentCid && UUID_RE.test(parentCid) ? parentCid : '';
    if (!target) return;
    state.inboxOpen = false;
    renderDecisionInbox();
    tapSession.selectConversation(target);
  };
  const receiptHandler = (cid) => {
    const target = cid && UUID_RE.test(cid) ? cid : '';
    if (!target) return;
    state.inboxOpen = false;
    renderDecisionInbox();
    viewerCtrl.openReceipt(target);
  };

  if (refs.inboxHost) {
    if (state.inboxOpen && getResolvedLayoutMode() === 'desktop') {
      refs.inboxHost.classList.remove('rc-hidden');
      renderDecisionInboxView({
        containerEl: refs.inboxHost,
        inboxData: state.inboxData,
        fallbackPending,
        loading: state.inboxLoading,
        error: state.inboxError,
        activeFilter: state.inboxFilter,
        isOverlay: true,
        onSelectFilter: (f) => {
          state.inboxFilter = f;
          renderDecisionInbox();
        },
        onRefresh: () => refreshDecisionInbox({ force: true }),
        onJumpToConversation: jumpHandler,
        onOpenReceipt: receiptHandler,
        onDismissItem: handleDismissInboxItem,
        onRestoreDismissed: handleRestoreInboxDismissals,
        onClose: () => {
          state.inboxOpen = false;
          renderDecisionInbox();
        },
      });
    } else {
      refs.inboxHost.classList.add('rc-hidden');
      refs.inboxHost.textContent = '';
    }
  }
}

function refreshDecisionInbox({ force = false } = {}) {
  const ws = tapSession.getWsClient();
  if (!ws || !state.identity) return;
  const seq = ++inboxReqSeq;
  state.inboxLoading = true;
  state.inboxError = '';
  renderDecisionInbox();
  ws
    .fetchDecisionInbox({ force: Boolean(force), projectId: state.selectedProjectId || '' })
    .then((res) => {
      if (!tapSession.getWsClient() || seq !== inboxReqSeq) return;
      state.inboxLoading = false;
      if (res && res.ok) {
        state.inboxData = res;
        state.inboxError = '';
      } else {
        state.inboxError = String(res?.error || '获取决策收件箱失败');
      }
      if (state.identity) {
        renderDecisionInbox();
        if (getResolvedLayoutMode() === 'mobile' && state.mobileTab === 'approvals') {
          renderSidebarList();
        }
      }
    })
    .catch((err) => {
      if (!tapSession.getWsClient() || seq !== inboxReqSeq) return;
      state.inboxLoading = false;
      state.inboxError = String(err?.message || '获取决策收件箱失败');
      if (state.identity) {
        renderDecisionInbox();
        if (getResolvedLayoutMode() === 'mobile' && state.mobileTab === 'approvals') {
          renderSidebarList();
        }
      }
    });
}

function renderSidebarList() {
  const refs = ensureWorkspaceShell();
  const mode = getResolvedLayoutMode();
  if (mode === 'mobile' && state.mobileTab === 'approvals') {
    const fallbackPending = collectPendingApprovals(state);
    renderDecisionInboxView({
      containerEl: refs.sidebarList,
      inboxData: state.inboxData,
      fallbackPending,
      loading: state.inboxLoading,
      error: state.inboxError,
      activeFilter: state.inboxFilter,
      isOverlay: false,
      onSelectFilter: (f) => {
        state.inboxFilter = f;
        renderSidebarList();
      },
      onRefresh: () => refreshDecisionInbox({ force: true }),
      onJumpToConversation: (cid, parentCid) => {
        const target = cid && UUID_RE.test(cid) ? cid : parentCid && UUID_RE.test(parentCid) ? parentCid : '';
        if (target) tapSession.selectConversation(target);
      },
      onOpenReceipt: (cid) => {
        if (cid && UUID_RE.test(cid)) viewerCtrl.openReceipt(cid);
      },
      onDismissItem: handleDismissInboxItem,
      onRestoreDismissed: handleRestoreInboxDismissals,
    });
    return;
  }
  renderSidebarListView({
    state,
    refs,
    resolvedLayoutMode: mode,
    unreadIds: new Set(alertManager.getUnreadIds()),
    onSelectConversation: (cid, opts) => tapSession.selectConversation(cid, opts),
    onToggleCollapsePinned: () => {
      state.pinnedCollapsed = !state.pinnedCollapsed;
      renderSidebarList();
    },
    onToggleCollapseProject: (projKey) => {
      if (!projKey) return;
      if (state.collapsedProjects.has(projKey)) state.collapsedProjects.delete(projKey);
      else state.collapsedProjects.add(projKey);
      writeStoredJsonSet(STORAGE_KEYS.collapsedProjects, state.collapsedProjects);
      renderSidebarList();
    },
    onExpandProjectGroup: (projKey) => {
      if (!projKey) return;
      state.expandedProjectGroups.add(projKey);
      renderSidebarList();
    },
    onSelectProject: (nextPid) => {
      state.selectedProjectId = nextPid || '';
      renderStudioPanels();
      renderFilterChips();
      renderSidebarList();
    },
    onOpenProjectGit: ({ projectId }) => viewerCtrl.openGit({ projectId }),
    onOpenNewProject: canSteer() ? openProjectCreator : null,
    onOpenNewChatInProject: (projectId) => {
      state.newChatOpen = true;
      state.newChatProjectId = projectId || '';
      state.newChatError = '';
      state.newChatTurboConfirmed = Boolean(state.newChatTurboDefault);
      mobileHistory.enterModal();
      renderNewChatOverlay();
    },
    onOpenConvoActions: (convo) => convoActionSheet.open(convo),
  });
}

function renderDetailTimeline() {
  renderTimelineView({
    state,
    refs: ensureWorkspaceShell(),
    onSelectConversation: (cid, opts) => tapSession.selectConversation(cid, opts),
    onApprove: handleApproveStep,
    onOpenArtifact: (cid, fileName) => viewerCtrl.openArtifacts(cid, fileName),
    onDownloadFile: (href) => handleDownloadFile(state.selectedId || '', href),
    onOpenGitDiff: ({ cascadeId, projectId }) => viewerCtrl.openGit({ cascadeId, projectId }),
    onLoadOlder: (cid, beforeIdx) => tapSession.handleLoadOlderMessages(cid, beforeIdx),
    loadingOlder: Boolean(state.selectedId && state.loadingOlderCid === state.selectedId),
    onTapConnStatus: toggleMoreMenu,
  });
}

function renderWorkspace() {
  renderTopStatus();
  renderStudioPanels();
  renderFilterChips();
  renderSidebarList();
  renderDetailTimeline();
  renderDecisionInbox();
}

function render() {
  if (!state.identity) {
    pairView.renderPairingScreen();
  } else {
    renderWorkspace();
  }
}

const tapSession = createTapSessionController({
  state,
  alertManager,
  mobileHistory,
  getWorkspaceRefs: () => workspaceRefs,
  getResolvedLayoutMode,
  ensureGlobalUiListeners,
  updateGlobalPreset,
  setActionNotice,
  resetCancelConfirm,
  refreshModels,
  refreshDecisionInbox,
  renderWorkspace,
  renderTopStatus,
  renderStudioPanels,
  renderFilterChips,
  renderSidebarProjectsBar,
  renderSidebarList,
  renderDetailTimeline,
  renderDecisionInbox,
  renderMoreMenu,
  syncComposerControls,
});

async function boot() {
  applyThemePref(state.themePref, state.palettePref);
  applyLiquidGlassPref(state.liquidGlassPref);
  applyLiquidGlassLevel(state.liquidGlassLevel);
  applyWallpaperPrefs({
    id: state.wallpaperId,
    tone: state.wallpaperTone,
    opacity: state.wallpaperOpacity,
    customUrl: state.wallpaperCustomUrl,
  });
  applyAppearanceTuning({
    projectGapPx: state.projectGapPx,
    wallpaperBlurPx: state.wallpaperBlurPx,
    cardRadiusPx: state.cardRadiusPx,
    surfaceAlpha: state.surfaceAlpha,
  });
  bindLiquidGlassMediaListener(() => {
    applyLiquidGlassPref(state.liquidGlassPref);
    if (state.identity && state.moreMenuOpen) renderMoreMenu();
  });
  bindViewportHeightSync();
  bindNativeAndroidBridge({
    state,
    canSteer,
    createIdempotencyKey,
    uuidRe: UUID_RE,
    selectConversation: (cid, opts) => tapSession.selectConversation(cid, opts),
    onFocusTarget: (target) => tapSession.focusConversationTarget(target),
    syncComposerControls,
    setActionNotice,
    onCloseOverlays: mobileHistory.closeOverlays,
    onCloseModal: mobileHistory.closeModal,
    onNavigateToList: mobileHistory.navigateToList,
    onNativeResume: () => {
      tapSession.getWsClient()?.handleNativeResume?.();
      if (state.selectedId && (getResolvedLayoutMode() === 'desktop' || state.mobileView === 'detail')) {
        if (alertManager.markRead(state.selectedId) && state.identity) {
          renderTopStatus();
          renderSidebarList();
        }
      }
      if (state.selectedId && state.wsStatus === 'connected') tapSession.scheduleSelectedSnapshotRefresh();
    },
    onNativeNetworkChange: (info) => tapSession.getWsClient()?.handleNetworkChange?.(info),
    onNativeKeepAliveChanged: () => {
      if (state.identity) {
        renderMoreMenu();
        renderTopStatus();
      }
    },
    onNativeThemeChanged: (mode, palette) => applyNativeThemeSync(state, mode, palette, () => state.identity && renderMoreMenu()),
  });
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    if (typeof navigator.serviceWorker.addEventListener === 'function') {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || swReloading) return;
        const hasActiveWork = () =>
          Boolean(
            state.pairingCode ||
              state.pairingBusy ||
              state.sendBusy ||
              (state.draftText && state.draftText.trim()) ||
              (Array.isArray(state.draftMedia) && state.draftMedia.length > 0)
          );
        if (hasActiveWork()) {
          return;
        }
        // Never force-reload mid-session during a deploy/restart window (prevents 502 race & reading jumps);
        // keep current SPA running smoothly and let the user refresh when convenient.
        swReloading = true;
        setActionNotice('服务已更新，点右上角刷新即可应用最新版');
      });
    }
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => reg?.update?.().catch(() => {}))
      .catch(() => {});
  }

  if (window.location.search) {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.has('reauth')) {
      searchParams.delete('reauth');
      const nextSearch = searchParams.toString();
      const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
      try {
        window.history.replaceState(null, '', cleanUrl);
      } catch {}
    }
  }

  const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
  const hashParams = new URLSearchParams(rawHash);
  const pairParam = (hashParams.get('pair') || '').trim();
  if (pairParam) {
    state.pairingCode = pairParam;
    try {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    } catch {}
  }

  let stored = null;
  try {
    stored = await loadDeviceIdentity();
  } catch (err) {
    state.pairingError = String(err?.message || '初始化本地密钥存储失败');
  }

  if (stored && stored.deviceId && stored.privateKey && !pairParam) {
    state.identity = stored;
    tapSession.startWorkspaceSession();
    return;
  }

  // If #pair= was provided while already paired, allow pairing new code cleanly
  if (stored && pairParam) {
    state.identity = null;
  }

  await pairView.loadHealthForPairing();
}

boot();
