/**
 * AGY Studio Remote PWA — App Theme Snapshots, Custom Themes & Settings Menu Wiring
 * Strict invariant: NEVER use unsafe HTML injection APIs; build DOM with createElement + textContent only.
 */
import {
  STORAGE_KEYS,
  applyLiquidGlassPref,
  applyThemePref,
  createMoreMenuController,
  layoutButtonLabel,
  normalizePaletteId,
  saveComposerFooterVis,
  saveNewChatTurboDefault,
  themeButtonLabel,
  writeStoredPref,
} from './mobile-enhancements.mjs';
import { renderMobileMoreMenu } from './studio-panel.mjs';
import { formatPresetBadge } from './ui-helpers.mjs';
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
  saveCustomTheme,
  writeActiveCustomThemeId,
  writeAppearanceTuning,
  writeLiquidGlassLevel,
  writeProjectGap,
  writeWallpaperPrefs,
} from './wallpaper.mjs';

export function createAppAppearanceController({
  state,
  alertManager,
  getWorkspaceRefs,
  getTapSession,
  getResolvedLayoutMode,
  applyLayoutAttrs,
  renderFilterChips,
  renderSidebarList,
  renderStudioPanels,
  syncComposerControls,
  setActionNotice,
  handleUnpairDevice,
}) {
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
    const descEl = getWorkspaceRefs()?.moreMenu?.querySelector?.(`.rc-tp-card[data-custom-theme="${cur.id}"] .rc-tp-desc`);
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
    getMenuEl: () => getWorkspaceRefs()?.moreMenu,
    getWsClient: () => getTapSession().getWsClient(),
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
    refreshAllData: () => getTapSession().refreshAllData(),
    handleUnpairDevice,
  });

  return {
    syncActiveCustomTheme,
    renderMoreMenu: () => moreMenuCtrl.render(),
  };
}
