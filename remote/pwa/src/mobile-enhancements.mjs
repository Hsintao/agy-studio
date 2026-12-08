/**
 * AGY Studio Remote PWA — Mobile Enhancements Facade & More Menu Controller
 * Strict invariant: NEVER use unsafe HTML injection APIs; build DOM with createElement + textContent only.
 */
import {
  DEFAULT_PALETTE_ID,
  getPaletteMeta,
  normalizePaletteId,
  THEME_PALETTES,
} from './theme-palettes.mjs';
import {
  bindNativeAndroidBridge,
  checkNativeAppUpdate,
  getNativeAppVersion,
  isNativeAndroidApp,
  isNativeKeepAliveEnabled,
  openNativeSettingsDialog,
  setNativeKeepAliveEnabled,
  syncNativeAppTheme,
  syncNativeWatcherBinding,
  updateNativeKeepAliveState,
} from './native-bridge.mjs';
import {
  STORAGE_KEYS,
  applyLiquidGlassPref,
  applyNativeThemeSync,
  applyPalettePref,
  applyThemePref,
  bindLiquidGlassMediaListener,
  bindViewportHeightSync,
  defaultOverviewCollapsed,
  isLiquidGlassSupported,
  isReducedTransparencyEnabled,
  layoutButtonLabel,
  loadComposerFooterVis,
  loadNewChatTurboDefault,
  loadTurboConfirmedCids,
  mergeStepsByIdx,
  readInitialAppearancePrefs,
  readLiquidGlassPref,
  readStoredJsonSet,
  readStoredPref,
  saveComposerFooterVis,
  saveNewChatTurboDefault,
  saveTurboConfirmedCid,
  themeButtonLabel,
  writeStoredJsonSet,
  writeStoredPref,
} from './mobile-appearance.mjs';
import {
  buildKeepAliveState,
  createAlertManager,
  formatAlertNotificationContent,
  navigateToReauth,
  renderConnectionNoticeBar,
  resolveKeepAliveFocusTarget,
  triggerGuardedAuthReload,
} from './mobile-alerts.mjs';
import {
  createMobileHistoryController,
  createNewChatController,
  createOpusGateActions,
  formatWriteError,
  loadConversationDraft,
  renderNewChatModal,
  renderSlashCommandBar,
  saveConversationDraft,
  syncTurboConfirmBar,
} from './mobile-sheets.mjs';

export {
  DEFAULT_PALETTE_ID,
  STORAGE_KEYS,
  THEME_PALETTES,
  applyLiquidGlassPref,
  applyNativeThemeSync,
  applyPalettePref,
  applyThemePref,
  bindLiquidGlassMediaListener,
  bindNativeAndroidBridge,
  bindViewportHeightSync,
  buildKeepAliveState,
  createAlertManager,
  createMobileHistoryController,
  createNewChatController,
  createOpusGateActions,
  defaultOverviewCollapsed,
  formatAlertNotificationContent,
  formatWriteError,
  getPaletteMeta,
  isLiquidGlassSupported,
  isReducedTransparencyEnabled,
  layoutButtonLabel,
  loadComposerFooterVis,
  loadConversationDraft,
  loadNewChatTurboDefault,
  loadTurboConfirmedCids,
  mergeStepsByIdx,
  navigateToReauth,
  normalizePaletteId,
  readInitialAppearancePrefs,
  readLiquidGlassPref,
  readStoredJsonSet,
  readStoredPref,
  renderConnectionNoticeBar,
  renderNewChatModal,
  renderSlashCommandBar,
  resolveKeepAliveFocusTarget,
  saveComposerFooterVis,
  saveConversationDraft,
  saveNewChatTurboDefault,
  saveTurboConfirmedCid,
  syncNativeWatcherBinding,
  syncTurboConfirmBar,
  themeButtonLabel,
  triggerGuardedAuthReload,
  writeStoredJsonSet,
  writeStoredPref,
};

export function createMoreMenuController({
  state, getMenuEl, getWsClient, renderMenu, formatPresetBadge, layoutButtonLabel: formatLayoutLabel,
  themeButtonLabel: formatThemeLabel = null, writeThemePref = null, writePalettePref = null,
  writeLiquidGlassPref = null, onSelectGlassLevel = null,
  onApplyThemePack = null, onApplyCustomTheme = null, onSaveCustomTheme = null, onDeleteCustomTheme = null,
  onOpenAppearanceSection = null, onThemeConfigEdited = null,
  onSelectWallpaper = null, onSelectWallpaperTone = null, onSelectWallpaperOpacity = null,
  onSelectWallpaperBlur = null, onSelectCardRadius = null, onSelectSurfaceAlpha = null,
  onPickCustomWallpaper = null, onSelectProjectGap = null,
  getLayoutMode = null, onToggleDesktopOverview = null, onToggleSidebarGroupBy = null,
  onToggleNewChatTurboDefault = null, alertManager, setActionNotice,
  writeLayoutPref, applyLayoutAttrs, renderSidebarList, renderStudioPanels,
  syncComposerControls = null, refreshAllData, handleUnpairDevice,
}) {
  let activeSection = '';
  let appearanceRev = 0;
  function render() {
    if (!state.moreMenuOpen) activeSection = '';
    const rttSuffix = state.wsStatus === 'connected' && state.wsRttMs > 0 ? ` · ${state.wsRttMs}ms` : '';
    const baseHostLine = state.hostAttached ? `CDP 在线 (${state.source || 'cdp'})` : '宿主离线 · 只读';
    const nativeMode = isNativeAndroidApp();
    const nativeVer = nativeMode ? getNativeAppVersion() : '';
    const keepAliveOn = nativeMode ? isNativeKeepAliveEnabled() : false;
    const canSwitchTheme = typeof formatThemeLabel === 'function' && typeof writeThemePref === 'function';
    const canSwitchPalette = typeof writePalettePref === 'function';
    const canSwitchLiquidGlass = typeof writeLiquidGlassPref === 'function';
    const glassState = applyLiquidGlassPref(
      typeof state.liquidGlassPref === 'boolean' ? state.liquidGlassPref : undefined
    );
    const currentPalette = normalizePaletteId(state.palettePref || DEFAULT_PALETTE_ID);
    const darkMql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const isDarkTheme =
      state.themePref === 'dark' || (state.themePref !== 'light' && Boolean(darkMql?.matches));
    const isDesktopMode = typeof getLayoutMode === 'function' && getLayoutMode() === 'desktop';
    renderMenu(getMenuEl(), {
      open: state.moreMenuOpen,
      section: activeSection,
      onSelectSection: (nextSection) => {
        activeSection = nextSection || '';
        if (['appearance', 'wallpaper', 'palette', 'composerFooter'].includes(activeSection) && onOpenAppearanceSection?.()) {
          appearanceRev += 1;
        }
        render();
      },
      onClose: () => {
        state.moreMenuOpen = false;
        activeSection = '';
        render();
      },
      hostLine: `${baseHostLine}${rttSuffix}`,
      hostOnline: Boolean(state.hostAttached && state.wsStatus === 'connected'),
      deviceLine: state.identity?.deviceName || '',
      role: state.identity?.role || 'observe',
      presetLabel: formatPresetBadge(state.globalPreset).label,
      newChatTurboEnabled: Boolean(state.newChatTurboDefault),
      alertsEnabled: typeof alertManager.isEnabled === 'function' ? alertManager.isEnabled() : true,
      keepAliveEnabled: keepAliveOn,
      listStyle: state.sidebarGroupBy || 'auto',
      listStyleLabel:
        typeof onToggleSidebarGroupBy === 'function'
          ? state.sidebarGroupBy === 'auto'
            ? `列表风格: 跟随桌面 (${state.studioOverview?.studioPrefs?.desktopSidebarListStyle === 'flat' ? '平铺' : '按项目'})`
            : state.sidebarGroupBy === 'project'
              ? '列表风格: 按项目 (官方)'
              : '列表风格: 平铺'
          : '',
      newChatTurboLabel:
        typeof onToggleNewChatTurboDefault === 'function'
          ? state.newChatTurboDefault
            ? '新会话默认确认 TURBO: 开启'
            : '新会话默认确认 TURBO: 关闭'
          : '',
      themePref: state.themePref || 'auto',
      themeLabel: canSwitchTheme ? formatThemeLabel(state.themePref || 'auto') : '',
      paletteId: currentPalette,
      paletteLabel: canSwitchPalette ? getPaletteMeta(currentPalette).name : '',
      palettePresets: canSwitchPalette ? THEME_PALETTES : [],
      liquidGlassWanted: canSwitchLiquidGlass ? glassState.wanted : null, liquidGlassEffective: canSwitchLiquidGlass ? glassState.on : null,
      liquidGlassFallback: canSwitchLiquidGlass ? Boolean(glassState.wanted && !glassState.on) : false,
      liquidGlassLevel: state.liquidGlassLevel || 'medium',
      onSelectGlassLevel: typeof onSelectGlassLevel === 'function' ? (lvl) => { onSelectGlassLevel(lvl); render(); } : null,
      wallpaperId: state.wallpaperId || 'none',
      wallpaperTone: state.wallpaperTone || 'balanced',
      wallpaperOpacity: Number.isFinite(Number(state.wallpaperOpacity)) ? Number(state.wallpaperOpacity) : 82,
      wallpaperBlurPx: Number.isFinite(Number(state.wallpaperBlurPx)) ? Number(state.wallpaperBlurPx) : 0,
      cardRadiusPx: Number.isFinite(Number(state.cardRadiusPx)) ? Number(state.cardRadiusPx) : 18,
      surfaceAlpha: Number.isFinite(Number(state.surfaceAlpha)) ? Number(state.surfaceAlpha) : 64,
      wallpaperCustomUrl: state.wallpaperCustomUrl || '',
      projectGapPx: Number.isFinite(Number(state.projectGapPx)) ? Number(state.projectGapPx) : 6,
      customThemes: Array.isArray(state.customThemes) ? state.customThemes : [],
      activeCustomThemeId: state.activeCustomThemeId || '',
      appearanceRev,
      onApplyThemePack:
        typeof onApplyThemePack === 'function'
          ? (packId) => {
              onApplyThemePack(packId);
              if (nativeMode) syncNativeAppTheme(state.themePref || 'auto', normalizePaletteId(state.palettePref));
              appearanceRev += 1;
              render();
            }
          : null,
      onApplyCustomTheme:
        typeof onApplyCustomTheme === 'function'
          ? (id) => {
              onApplyCustomTheme(id);
              if (nativeMode) syncNativeAppTheme(state.themePref || 'auto', normalizePaletteId(state.palettePref));
              appearanceRev += 1;
              render();
            }
          : null,
      onSaveCustomTheme:
        typeof onSaveCustomTheme === 'function'
          ? (name) => {
              onSaveCustomTheme(name);
              appearanceRev += 1;
              render();
            }
          : null,
      onDeleteCustomTheme:
        typeof onDeleteCustomTheme === 'function'
          ? (id) => {
              onDeleteCustomTheme(id);
              appearanceRev += 1;
              render();
            }
          : null,
      onSelectWallpaper:
        typeof onSelectWallpaper === 'function'
          ? (id) => {
              onSelectWallpaper(id);
              appearanceRev += 1;
              render();
            }
          : null,
      onSelectWallpaperTone:
        typeof onSelectWallpaperTone === 'function'
          ? (tone) => {
              onSelectWallpaperTone(tone);
              appearanceRev += 1;
              render();
            }
          : null,
      onSelectWallpaperOpacity:
        typeof onSelectWallpaperOpacity === 'function' ? (opacity, opts) => onSelectWallpaperOpacity(opacity, opts) : null,
      onSelectWallpaperBlur:
        typeof onSelectWallpaperBlur === 'function' ? (blur, opts) => onSelectWallpaperBlur(blur, opts) : null,
      onSelectCardRadius:
        typeof onSelectCardRadius === 'function' ? (radius, opts) => onSelectCardRadius(radius, opts) : null,
      onSelectSurfaceAlpha:
        typeof onSelectSurfaceAlpha === 'function' ? (alpha, opts) => onSelectSurfaceAlpha(alpha, opts) : null,
      onPickCustomWallpaper:
        typeof onPickCustomWallpaper === 'function'
          ? (file) => {
              Promise.resolve(onPickCustomWallpaper(file)).finally(() => {
                appearanceRev += 1;
                render();
              });
            }
          : null,
      onSelectProjectGap:
        typeof onSelectProjectGap === 'function' ? (gap, opts) => onSelectProjectGap(gap, opts) : null,
      isDarkTheme,
      layoutPref: state.layoutPref || 'auto',
      layoutLabel: formatLayoutLabel(state.layoutPref),
      overviewLabel: isDesktopMode
        ? state.overviewCollapsed
          ? '展开概览面板'
          : '收起概览面板'
        : '查看配额与概览',
      alertLabel: alertManager.getAlertLabel(),
      alertProjectLabel: typeof alertManager.getAlertProjectLabel === 'function' ? alertManager.getAlertProjectLabel() : '',
      alertProjectEnabled: typeof alertManager.isIncludeProjectEnabled === 'function' ? alertManager.isIncludeProjectEnabled() : true,
      composerFooterVis: state.composerFooterVis || { context: true, speed: true, quota: true },
      onToggleComposerFooterItem:
        typeof syncComposerControls === 'function'
          ? (key) => {
              if (!key || !['context', 'speed', 'quota'].includes(key)) return;
              const cur = state.composerFooterVis || { context: true, speed: true, quota: true };
              const next = saveComposerFooterVis({ ...cur, [key]: cur[key] === false });
              state.composerFooterVis = next;
              syncComposerControls();
              onThemeConfigEdited?.();
              render();
              const names = { context: '上下文占用', speed: 'Token 速度', quota: '剩余额度' };
              setActionNotice(`${next[key] ? '已显示' : '已隐藏'}输入框底部：${names[key]}`);
            }
          : null,
      nativeVersion: nativeVer,
      keepAliveLabel: nativeMode
        ? keepAliveOn
          ? '后台常驻监听：已开启'
          : '后台常驻监听：已关闭'
        : '',
      updateLabel: nativeMode ? (nativeVer ? `检查 App 更新 (v${nativeVer})` : '检查 App 更新') : '',
      onToggleListStyle:
        typeof onToggleSidebarGroupBy === 'function'
          ? () => {
              onToggleSidebarGroupBy();
              onThemeConfigEdited?.();
              render();
            }
          : null,
      onToggleNewChatTurboDefault:
        typeof onToggleNewChatTurboDefault === 'function'
          ? () => {
              onToggleNewChatTurboDefault();
              render();
            }
          : null,
      onReconnectNow:
        state.wsStatus !== 'connected'
          ? () => {
              state.moreMenuOpen = false;
              render();
              if (state.wsStatus === 'auth_expired') {
                navigateToReauth();
              } else {
                getWsClient?.()?.reconnectNow?.();
              }
            }
          : null,
      onToggleKeepAlive: nativeMode
        ? () => {
            const want = !isNativeKeepAliveEnabled();
            const actual = setNativeKeepAliveEnabled(want);
            if (actual) {
              updateNativeKeepAliveState(buildKeepAliveState(state, { unreadIds: alertManager?.getUnreadIds?.() || [] }));
            }
            render();
            if (want && !actual) {
              setActionNotice('系统当前限制开启后台常驻监听，请检查电池优化设置');
            } else {
              setActionNotice(actual ? '已开启后台常驻监听（通知栏可查看状态）' : '已关闭后台常驻监听');
            }
          }
        : null,
      onCheckForUpdate: nativeMode
        ? () => {
            state.moreMenuOpen = false;
            render();
            checkNativeAppUpdate(false);
          }
        : null,
      onToggleAlerts: () => {
        const next = alertManager.toggleAlerts();
        render();
        setActionNotice(next ? '已开启完成与审批提醒' : '已关闭完成与审批提醒');
      },
      onToggleAlertProject:
        typeof alertManager.toggleIncludeProject === 'function'
          ? () => {
              const next = alertManager.toggleIncludeProject();
              render();
              setActionNotice(next ? '通知已开启显示项目名' : '通知已关闭显示项目名');
            }
          : null,
      onSelectTheme: canSwitchTheme
        ? (nextMode) => {
            const next = nextMode === 'light' || nextMode === 'dark' ? nextMode : 'auto';
            if (state.themePref === next) return;
            state.themePref = next;
            writeThemePref(next);
            applyThemePref(next, currentPalette);
            if (nativeMode) syncNativeAppTheme(next, currentPalette);
            onThemeConfigEdited?.();
            render();
            setActionNotice(`已切换${formatThemeLabel(next)}`);
          }
        : null,
      onCycleTheme: canSwitchTheme
        ? () => {
            const order = ['auto', 'light', 'dark'];
            const cur = order.includes(state.themePref) ? state.themePref : 'auto';
            const next = order[(order.indexOf(cur) + 1) % order.length];
            state.themePref = next;
            writeThemePref(next);
            applyThemePref(next, currentPalette);
            if (nativeMode) syncNativeAppTheme(next, currentPalette);
            onThemeConfigEdited?.();
            render();
            setActionNotice(`已切换${formatThemeLabel(next)}`);
          }
        : null,
      onToggleLiquidGlass: canSwitchLiquidGlass
        ? () => {
            const nextWanted = !(typeof state.liquidGlassPref === 'boolean' ? state.liquidGlassPref : readLiquidGlassPref());
            state.liquidGlassPref = nextWanted;
            writeLiquidGlassPref(nextWanted);
            const applied = applyLiquidGlassPref(nextWanted);
            onThemeConfigEdited?.();
            render();
            if (nextWanted && !applied.on) {
              setActionNotice('当前设备不支持模糊或已开启「降低透明度」，已按关闭显示');
            } else {
              setActionNotice(nextWanted ? '已开启液态玻璃效果' : '已关闭液态玻璃效果');
            }
          }
        : null,
      onSelectPalette: canSwitchPalette
        ? (paletteId) => {
            const next = normalizePaletteId(paletteId);
            state.palettePref = next;
            writePalettePref(next);
            applyThemePref(state.themePref || 'auto', next);
            if (nativeMode) syncNativeAppTheme(state.themePref || 'auto', next);
            onThemeConfigEdited?.();
            render();
            setActionNotice(`已切换配色：${getPaletteMeta(next).name}`);
          }
        : null,
      onCycleLayout: () => {
        const order = ['auto', 'desktop', 'mobile'];
        const next = order[(order.indexOf(state.layoutPref) + 1) % order.length];
        state.layoutPref = next;
        writeLayoutPref(next);
        onThemeConfigEdited?.();
        state.moreMenuOpen = false;
        applyLayoutAttrs();
        renderSidebarList();
      },
      onOpenOverview: () => {
        state.moreMenuOpen = false;
        if (typeof getLayoutMode === 'function' && getLayoutMode() === 'desktop' && typeof onToggleDesktopOverview === 'function') {
          onToggleDesktopOverview();
          render();
          return;
        }
        state.mobileTab = 'overview';
        state.mobileView = 'list';
        applyLayoutAttrs();
        renderStudioPanels();
      },
      onRefreshAll: () => {
        state.moreMenuOpen = false;
        render();
        refreshAllData();
      },
      onOpenNativeSettings: isNativeAndroidApp()
        ? () => {
            state.moreMenuOpen = false;
            render();
            openNativeSettingsDialog();
          }
        : null,
      onUnpair: () => handleUnpairDevice(),
    });
  }
  return { render };
}
