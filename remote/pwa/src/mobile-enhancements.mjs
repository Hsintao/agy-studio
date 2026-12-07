/**
 * AGY Studio Remote PWA — Mobile Enhancements:
 * - New Conversation Modal (Project selector + prompt + TURBO ack)
 * - Completion & Pending-Approval Alert Manager (Title badge + Haptics + Web Notification)
 * - Collapsible Per-Session TURBO Confirmation UI Helper
 * Strict invariant: NEVER use unsafe HTML injection APIs; build DOM with createElement + textContent only.
 */
import { appendNodes, clearNode, el, hasBackgroundTasks, isConversationTurnActive, isRunningStatus } from './ui-helpers.mjs';
import {
  DEFAULT_PALETTE_ID,
  getPaletteMeta,
  getThemeColorForPalette,
  normalizePaletteId,
  THEME_PALETTES,
} from './theme-palettes.mjs';
import {
  bindNativeAndroidBridge,
  checkNativeAppUpdate,
  getNativeAppVersion,
  isNativeAndroidApp,
  isNativeKeepAliveEnabled,
  markNativeConversationRead,
  openNativeSettingsDialog,
  requestNativeNotificationPermission,
  sendNativeNotification,
  setNativeKeepAliveEnabled,
  syncNativeAppTheme,
  syncNativeWatcherBinding,
  syncNativeWatcherConfig,
  updateNativeKeepAliveState,
  updateNativeKeepAliveStatus,
  vibrateNative,
} from './native-bridge.mjs';
export { bindNativeAndroidBridge, syncNativeWatcherBinding };
export { DEFAULT_PALETTE_ID, getPaletteMeta, normalizePaletteId, THEME_PALETTES };

const ALERTS_STORAGE_KEY = 'rc:alertsEnabled';
const ALERTS_PROJECT_STORAGE_KEY = 'rc:alertsIncludeProject';

export const STORAGE_KEYS = {
  layoutPref: 'agy_remote_layout_mode',
  themePref: 'agy_remote_theme_v2',
  palettePref: 'agy_remote_palette_v1',
  liquidGlass: 'ui.liquidGlass',
  sidebarCollapsed: 'agy_remote_sidebar_collapsed',
  overviewCollapsed: 'agy_remote_overview_collapsed',
  sidebarWidth: 'agy_remote_sidebar_w',
  overviewWidth: 'agy_remote_overview_w',
  sidebarGroupBy: 'agy_remote_sidebar_group_v3',
  collapsedProjects: 'agy_remote_collapsed_projects',
  composerFooterVis: 'agy_remote_composer_footer_vis_v1',
  turboConfirmedCids: 'agy_remote_turbo_ack_cids_v1',
  newChatTurboDefault: 'agy_remote_new_chat_turbo_default_v1',
};

function matchesIdentityScope(obj, identity) {
  if (!obj || !identity || !identity.deviceId) return false;
  if (String(obj.deviceId || '') !== String(identity.deviceId)) return false;
  const expectedFp = String(identity.gatewayFingerprint || '');
  if (expectedFp && String(obj.gatewayFingerprint || '') !== expectedFp) return false;
  return true;
}

export function loadTurboConfirmedCids(identity) {
  if (!identity || !identity.deviceId) return new Set();
  try {
    const raw = readStoredPref(STORAGE_KEYS.turboConfirmedCids, '');
    if (!raw) return new Set();
    const obj = JSON.parse(raw);
    if (!matchesIdentityScope(obj, identity) || !Array.isArray(obj.cids)) return new Set();
    return new Set(obj.cids.map(String).filter(Boolean));
  } catch {
    return new Set();
  }
}

export function saveTurboConfirmedCid(identity, cascadeId, confirmed) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (!identity?.deviceId) {
      window.localStorage.removeItem(STORAGE_KEYS.turboConfirmedCids);
      return;
    }
    const cid = String(cascadeId || '').trim();
    if (!cid) return;
    const set = loadTurboConfirmedCids(identity);
    if (confirmed) {
      set.delete(cid);
      set.add(cid);
    } else {
      set.delete(cid);
    }
    const cids = Array.from(set).slice(-120);
    writeStoredPref(
      STORAGE_KEYS.turboConfirmedCids,
      JSON.stringify({
        deviceId: String(identity.deviceId),
        gatewayFingerprint: String(identity.gatewayFingerprint || ''),
        cids,
        updatedAt: Date.now(),
      })
    );
  } catch {}
}

export function loadNewChatTurboDefault(identity) {
  if (!identity || !identity.deviceId) return false;
  try {
    const raw = readStoredPref(STORAGE_KEYS.newChatTurboDefault, '');
    if (!raw) return false;
    const obj = JSON.parse(raw);
    return Boolean(matchesIdentityScope(obj, identity) && obj.enabled === true);
  } catch {
    return false;
  }
}

export function saveNewChatTurboDefault(identity, enabled) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (!identity?.deviceId) {
      window.localStorage.removeItem(STORAGE_KEYS.newChatTurboDefault);
      return;
    }
    writeStoredPref(
      STORAGE_KEYS.newChatTurboDefault,
      JSON.stringify({
        deviceId: String(identity.deviceId),
        gatewayFingerprint: String(identity.gatewayFingerprint || ''),
        enabled: Boolean(enabled),
        updatedAt: Date.now(),
      })
    );
  } catch {}
}

export function loadComposerFooterVis() {
  const def = { context: true, speed: true, quota: true };
  try {
    const raw = readStoredPref(STORAGE_KEYS.composerFooterVis, '');
    if (!raw) return def;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return def;
    return {
      context: obj.context !== false,
      speed: obj.speed !== false,
      quota: obj.quota !== false,
    };
  } catch {
    return def;
  }
}

export function saveComposerFooterVis(vis) {
  const clean = {
    context: vis?.context !== false,
    speed: vis?.speed !== false,
    quota: vis?.quota !== false,
  };
  writeStoredPref(STORAGE_KEYS.composerFooterVis, JSON.stringify(clean));
  return clean;
}

export function readStoredJsonSet(key) {
  try {
    const raw = readStoredPref(key, '');
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

export function writeStoredJsonSet(key, setObj) {
  try {
    const arr = setObj instanceof Set ? Array.from(setObj).slice(0, 80) : [];
    writeStoredPref(key, JSON.stringify(arr));
  } catch {}
}

export function readStoredPref(key, fallback) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const val = window.localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

export function writeStoredPref(key, value) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, String(value));
  } catch {}
}

export function layoutButtonLabel(pref) {
  if (pref === 'desktop') return '视图: 桌面';
  if (pref === 'mobile') return '视图: 移动';
  return '视图: 自动';
}

export function themeButtonLabel(pref) {
  if (pref === 'light') return '外观: 浅色';
  if (pref === 'dark') return '外观: 深色';
  return '外观: 跟随系统';
}

export function mergeStepsByIdx(olderSteps, newerSteps) {
  const byIdx = new Map();
  for (const s of Array.isArray(olderSteps) ? olderSteps : []) {
    if (s && Number.isInteger(s.idx)) byIdx.set(s.idx, s);
  }
  for (const s of Array.isArray(newerSteps) ? newerSteps : []) {
    if (s && Number.isInteger(s.idx)) byIdx.set(s.idx, s);
  }
  return Array.from(byIdx.values()).sort((a, b) => a.idx - b.idx);
}

export function resolveKeepAliveFocusTarget(state, target, unreadIds = []) {
  if (!Array.isArray(state?.conversations) || state.conversations.length === 0) return '';
  const ka = buildKeepAliveState(state, { unreadIds });
  if (target === '__first_running__') return ka.firstRunningId;
  if (target === '__first_unread__') return ka.firstUnreadId;
  return ka.firstDefaultId;
}

export function applyPalettePref(palettePref = DEFAULT_PALETTE_ID) {
  const normalized = normalizePaletteId(palettePref);
  if (typeof document === 'undefined') return normalized;
  const root = document.documentElement;
  if (root) {
    if (normalized === DEFAULT_PALETTE_ID) root.removeAttribute('data-palette');
    else root.setAttribute('data-palette', normalized);
  }
  return normalized;
}

export function isLiquidGlassSupported() {
  try {
    if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return true;
    return CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)');
  } catch {
    return true;
  }
}

export function isReducedTransparencyEnabled() {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return Boolean(window.matchMedia('(prefers-reduced-transparency: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function readLiquidGlassPref() {
  return readStoredPref(STORAGE_KEYS.liquidGlass, 'on') !== 'off';
}

export function applyLiquidGlassPref(wanted = undefined) {
  const wantedBool = typeof wanted === 'boolean' ? wanted : readLiquidGlassPref();
  const supported = isLiquidGlassSupported();
  const reduced = isReducedTransparencyEnabled();
  const effectiveOn = Boolean(wantedBool && supported && !reduced);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-glass', effectiveOn ? 'on' : 'off');
  }
  return { wanted: wantedBool, on: effectiveOn, supported, reduced };
}

export function bindLiquidGlassMediaListener(onChange) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  try {
    const mql = window.matchMedia('(prefers-reduced-transparency: reduce)');
    if (!mql) return () => {};
    const handler = () => onChange?.();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler);
      return () => mql.removeEventListener('change', handler);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(handler);
      return () => mql.removeListener(handler);
    }
  } catch {}
  return () => {};
}

export function readInitialAppearancePrefs() {
  const rawTheme = readStoredPref(STORAGE_KEYS.themePref, 'dark');
  const themePref = rawTheme === 'light' || rawTheme === 'auto' ? rawTheme : 'dark';
  const palettePref = normalizePaletteId(readStoredPref(STORAGE_KEYS.palettePref, DEFAULT_PALETTE_ID));
  const liquidGlassPref = readLiquidGlassPref();
  return { themePref, palettePref, liquidGlassPref };
}

export function applyNativeThemeSync(state, mode, palette, onUpdated) {
  const nextMode = mode === 'light' || mode === 'dark' ? mode : 'auto';
  const nextPalette = normalizePaletteId(palette);
  state.themePref = nextMode;
  state.palettePref = nextPalette;
  writeStoredPref(STORAGE_KEYS.themePref, nextMode);
  writeStoredPref(STORAGE_KEYS.palettePref, nextPalette);
  applyThemePref(nextMode, nextPalette);
  onUpdated?.();
}

export function applyThemePref(pref = 'auto', palettePref = undefined) {
  if (typeof document === 'undefined') return 'auto';
  const normalized = pref === 'light' || pref === 'dark' ? pref : 'auto';
  const root = document.documentElement;
  if (root) {
    if (normalized === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', normalized);
  }
  const activePalette =
    palettePref !== undefined
      ? applyPalettePref(palettePref)
      : normalizePaletteId(root?.getAttribute('data-palette') || DEFAULT_PALETTE_ID);
  try {
    const darkMql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const dark = normalized === 'dark' || (normalized === 'auto' && Boolean(darkMql?.matches));
    const color = getThemeColorForPalette(activePalette, dark);
    let liveMeta = document.getElementById('rc-theme-color-live');
    if (!liveMeta && document.head) {
      liveMeta = document.createElement('meta');
      liveMeta.id = 'rc-theme-color-live';
      liveMeta.setAttribute('name', 'theme-color');
      document.head.appendChild(liveMeta);
    }
    if (liveMeta) liveMeta.setAttribute('content', color);
  } catch {}
  return normalized;
}

export function defaultOverviewCollapsed() {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 1180;
}

export function bindViewportHeightSync() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let rafId = 0;
  const apply = () => {
    rafId = 0;
    const innerH = Number(window.innerHeight || 0);
    const vvH = Number(window.visualViewport?.height || 0);
    const h = vvH > 0 && innerH > 0 ? Math.min(innerH, vvH) : vvH || innerH;
    if (h > 100) {
      document.documentElement.style.setProperty('--rc-app-h', `${Math.round(h)}px`);
    }
  };
  const schedule = () => {
    if (rafId) return;
    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(apply);
    } else {
      apply();
    }
  };
  const darkMql =
    typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const syncThemeMeta = () => {
    applyThemePref(
      readStoredPref(STORAGE_KEYS.themePref, 'dark'),
      readStoredPref(STORAGE_KEYS.palettePref, DEFAULT_PALETTE_ID)
    );
  };
  apply();
  syncThemeMeta();
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (darkMql && typeof darkMql.addEventListener === 'function') {
    darkMql.addEventListener('change', syncThemeMeta);
  }
  if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
    window.visualViewport.addEventListener('resize', schedule);
  }
  return () => {
    window.removeEventListener('resize', schedule);
    window.removeEventListener('orientationchange', schedule);
    if (darkMql && typeof darkMql.removeEventListener === 'function') {
      darkMql.removeEventListener('change', syncThemeMeta);
    }
    if (window.visualViewport && typeof window.visualViewport.removeEventListener === 'function') {
      window.visualViewport.removeEventListener('resize', schedule);
    }
  };
}

function readAlertsPref() {
  try {
    const raw = window.localStorage.getItem(ALERTS_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function writeAlertsPref(enabled) {
  try {
    window.localStorage.setItem(ALERTS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {}
}

function readAlertsProjectPref() {
  try {
    const raw = window.localStorage.getItem(ALERTS_PROJECT_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function writeAlertsProjectPref(enabled) {
  try {
    window.localStorage.setItem(ALERTS_PROJECT_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {}
}

function truncateAlertChars(raw, maxChars, suffix) {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, maxChars).join('')}${suffix}`;
}

function cleanNotificationSnippet(raw, maxChars = 88) {
  const clean = String(raw || '')
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_>`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return truncateAlertChars(clean, maxChars, '…');
}

function extractResultFromSnapshot(snapshot, statusUpper = '') {
  const steps = Array.isArray(snapshot?.steps) ? snapshot.steps : [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const s = steps[i];
    if (!s) continue;
    const t = String(s.type || '');
    if (statusUpper.includes('ERROR') && (t === 'ERROR_MESSAGE' || t === '17')) {
      const msg = String(s.text || s.error?.message || '').trim();
      if (msg) return cleanNotificationSnippet(msg, 88);
    }
    if (t === 'PLANNER_RESPONSE' || t === '15') {
      const txt = String(s.text || '').trim();
      if (txt) return cleanNotificationSnippet(txt, 88);
    }
  }
  return '';
}

export function formatAlertNotificationContent({
  kind = 'completed',
  conversation = null,
  projectName = '',
  includeProject = true,
  snapshot = null,
} = {}) {
  const c = conversation || {};
  const rawTitle = String(c.title || c.summary || (c.id ? c.id.slice(0, 8) : '') || '会话').trim();
  const shortSession = truncateAlertChars(rawTitle, 5, '..');
  const cleanProj = String(projectName || '').trim();
  const useProj = Boolean(includeProject && cleanProj && cleanProj !== '独立会话');
  const targetLabel = useProj ? `${shortSession}(${truncateAlertChars(cleanProj, 5, '.')})` : shortSession;

  if (kind === 'approval') {
    const ownWaiting = Array.isArray(c.waitingSteps) ? c.waitingSteps : [];
    const subWaiting = Array.isArray(c.waitingSubagents)
      ? c.waitingSubagents.flatMap((s) => (Array.isArray(s?.waitingSteps) ? s.waitingSteps : []))
      : [];
    const allWaiting = ownWaiting.concat(subWaiting);
    const first = allWaiting[0] || null;
    let detail = '需要确认桌面端操作';
    if (first) {
      if (first.interactionCase === 'askQuestion' && first.questions?.[0]?.question) {
        detail = `等待回答：${cleanNotificationSnippet(first.questions[0].question, 72)}`;
      } else if (first.commandLine) {
        detail = `等待执行：${cleanNotificationSnippet(first.commandLine, 72)}`;
      } else if (first.toolName || first.action) {
        detail = `等待确认：${[first.toolName, first.action].filter(Boolean).join(' · ')}`;
      }
    }
    const isQuestion = first?.interactionCase === 'askQuestion';
    const countSuffix = allWaiting.length > 1 ? `（共 ${allWaiting.length} 项）` : '';
    return {
      title: isQuestion ? '❓ 等待你的回复' : '⏳ 等待桌面端审批',
      body: `${targetLabel} · ${detail}${countSuffix}`,
      targetLabel,
    };
  }

  const stUpper = String(c.status || '').toUpperCase();
  const title = stUpper.includes('ERROR')
    ? '⚠ 执行出错'
    : stUpper.includes('CANCEL')
      ? '⏹ 任务已取消'
      : '✓ 任务已完成';

  let resultText = extractResultFromSnapshot(snapshot, stUpper);
  if (!resultText && c.lastReplyPreview) {
    resultText = cleanNotificationSnippet(c.lastReplyPreview, 88);
  }
  if (!resultText) {
    const stepCount = Number(c.stepCount || 0);
    if (stUpper.includes('ERROR')) {
      resultText = stepCount > 0 ? `执行遇到错误（共 ${stepCount} 步）` : '执行遇到错误，点击查看详情';
    } else if (stUpper.includes('CANCEL')) {
      resultText = stepCount > 0 ? `任务已取消（共 ${stepCount} 步）` : '任务已取消';
    } else {
      resultText = stepCount > 0 ? `本轮处理已完成（共 ${stepCount} 步）` : '本轮处理已完成';
    }
  }
  return {
    title,
    body: `${targetLabel} · ${resultText}`,
    targetLabel,
  };
}

export function createAlertManager({
  baseTitle = 'AGY Studio Remote',
  resolveProjectName = null,
  getSnapshot = null,
  getActiveViewedCid = null,
  completionSettleMs = 4500,
  completionCooldownMs = 20_000,
} = {}) {
  let enabled = readAlertsPref();
  let includeProject = readAlertsProjectPref();
  let seeded = false;
  const prevStateById = new Map(); // id -> { running, waitingCount, waitingSig, stepCount }
  const pendingCompletions = new Map(); // id -> timerId
  const lastCompletedNotifAt = new Map(); // id -> ts
  const latestConvoById = new Map(); // id -> latest convo object
  const unreadIds = new Set();

  const cancelPendingCompletion = (cid) => {
    const t = pendingCompletions.get(cid);
    if (t) {
      clearTimeout(t);
      pendingCompletions.delete(cid);
    }
  };

  const buildWaitingSig = (c) => {
    const parts = [];
    for (const w of Array.isArray(c?.waitingSteps) ? c.waitingSteps : []) {
      parts.push(`${w?.stepIndex ?? ''}:${w?.interactionCase || ''}:${w?.toolName || ''}:${w?.commandLine || ''}`);
    }
    for (const sub of Array.isArray(c?.waitingSubagents) ? c.waitingSubagents : []) {
      for (const w of Array.isArray(sub?.waitingSteps) ? sub.waitingSteps : []) {
        parts.push(`s:${sub?.id || ''}:${w?.stepIndex ?? ''}:${w?.interactionCase || ''}:${w?.commandLine || ''}`);
      }
    }
    return parts.join('|');
  };

  const emitCompletionAlert = (convo) => {
    if (!enabled || !convo || !convo.id) return;
    const nowTs = Date.now();
    const lastTs = lastCompletedNotifAt.get(convo.id) || 0;
    if (completionCooldownMs > 0 && nowTs - lastTs < completionCooldownMs) return;
    lastCompletedNotifAt.set(convo.id, nowTs);
    const proj = typeof resolveProjectName === 'function' ? resolveProjectName(convo) : convo?.projectName || '';
    const formatted = formatAlertNotificationContent({
      kind: 'completed',
      conversation: convo,
      projectName: proj,
      includeProject,
      snapshot: typeof getSnapshot === 'function' ? getSnapshot(convo.id) : null,
    });
    if (isDocHidden() || isNativeAndroidApp()) {
      setDocTitle(`${formatted.title} · ${baseTitle}`);
      fireWebNotification(formatted.title, formatted.body, `agy-done-${convo.id}`, {
        category: 'completed',
        cascadeId: convo.id,
      });
    }
    vibratePattern([35, 50, 35]);
  };

  const isDocHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  const vibratePattern = (pattern) => {
    if (vibrateNative(pattern)) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {}
  };

  const fireWebNotification = (title, body, tag, { category = 'completed', cascadeId = '' } = {}) => {
    if (sendNativeNotification({ title, body, tag, category, cascadeId })) return;
    try {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      new Notification(title, { body, tag, silent: false });
    } catch {}
  };

  const setDocTitle = (nextTitle) => {
    try {
      if (typeof document !== 'undefined') document.title = nextTitle;
    } catch {}
  };

  const clearTitleBadge = () => {
    setDocTitle(baseTitle);
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!isDocHidden()) clearTitleBadge();
    });
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => clearTitleBadge());
  }

  function observeConversations(conversations = []) {
    if (!Array.isArray(conversations)) return { completed: [], approvals: [] };
    const completed = [];
    const approvals = [];
    const seenIds = new Set();

    const activeCid =
      !isDocHidden() && typeof getActiveViewedCid === 'function' ? String(getActiveViewedCid() || '') : '';
    if (activeCid) unreadIds.delete(activeCid);

    for (const c of conversations) {
      if (!c || !c.id) continue;
      seenIds.add(c.id);
      latestConvoById.set(c.id, c);
      const running = typeof c.turnActive === 'boolean' ? c.turnActive : isRunningStatus(c.status);
      const stepCount = Number(c.stepCount || 0);
      const isSubagent = Boolean(c.parentConversationId);
      let waitingCount = Array.isArray(c.waitingSteps) ? c.waitingSteps.length : 0;
      if (Array.isArray(c.waitingSubagents)) {
        for (const sub of c.waitingSubagents) {
          if (Array.isArray(sub?.waitingSteps)) waitingCount += sub.waitingSteps.length;
        }
      }
      const waitingSig = waitingCount > 0 ? buildWaitingSig(c) : '';
      if (running || waitingCount > 0) {
        cancelPendingCompletion(c.id);
      }
      const prev = prevStateById.get(c.id);
      if (!seeded) {
        if (waitingCount > 0 && c.id !== activeCid && !isSubagent) {
          unreadIds.add(c.id);
        }
      } else if (prev) {
        if (waitingCount > 0 && (waitingCount > prev.waitingCount || waitingSig !== prev.waitingSig)) {
          approvals.push({
            id: c.id,
            title: c.title || c.summary || c.id.slice(0, 8),
            count: waitingCount,
            convo: c,
          });
          if (c.id !== activeCid && !isSubagent) unreadIds.add(c.id);
        } else if (!isSubagent && prev.running && !running && waitingCount === 0) {
          completed.push({
            id: c.id,
            title: c.title || c.summary || c.id.slice(0, 8),
            convo: c,
          });
          if (c.id !== activeCid) unreadIds.add(c.id);
        } else if (!isSubagent && !running && stepCount > prev.stepCount && c.id !== activeCid) {
          unreadIds.add(c.id);
        }
      }
      prevStateById.set(c.id, { running, waitingCount, waitingSig, stepCount });
    }

    for (const id of Array.from(prevStateById.keys())) {
      if (!seenIds.has(id)) {
        cancelPendingCompletion(id);
        prevStateById.delete(id);
        latestConvoById.delete(id);
        unreadIds.delete(id);
      }
    }

    if (!seeded) {
      seeded = true;
      return { completed: [], approvals: [] };
    }

    if (!enabled) return { completed, approvals };

    if (approvals.length > 0) {
      const total = approvals.reduce((acc, a) => acc + a.count, 0);
      const first = approvals[0];
      const proj = typeof resolveProjectName === 'function' ? resolveProjectName(first.convo) : first.convo?.projectName || '';
      const formatted = formatAlertNotificationContent({
        kind: 'approval',
        conversation: first.convo,
        projectName: proj,
        includeProject,
        snapshot: typeof getSnapshot === 'function' ? getSnapshot(first.id) : null,
      });
      setDocTitle(`${formatted.title} (${total}) · ${baseTitle}`);
      vibratePattern([80, 60, 80]);
      if (isDocHidden() || isNativeAndroidApp()) {
        fireWebNotification(formatted.title, formatted.body, `agy-wait-${first.id}`, {
          category: 'approval',
          cascadeId: first.id,
        });
      }
    } else if (completed.length > 0) {
      const first = completed[0];
      const stUpper = String(first.convo?.status || '').toUpperCase();
      const isImmediateStatus = stUpper.includes('ERROR') || stUpper.includes('CANCEL');
      if (completionSettleMs <= 0 || isImmediateStatus) {
        cancelPendingCompletion(first.id);
        emitCompletionAlert(first.convo);
      } else if (!pendingCompletions.has(first.id)) {
        const cid = first.id;
        const timerId = setTimeout(() => {
          pendingCompletions.delete(cid);
          const curState = prevStateById.get(cid);
          if (!curState || curState.running || curState.waitingCount > 0) return;
          const latestConvo = latestConvoById.get(cid) || first.convo;
          emitCompletionAlert(latestConvo);
        }, completionSettleMs);
        pendingCompletions.set(cid, timerId);
      }
    }
    return { completed, approvals };
  }

  function toggleAlerts() {
    enabled = !enabled;
    writeAlertsPref(enabled);
    syncNativeWatcherConfig({ alertsEnabled: enabled, alertIncludeProject: includeProject });
    if (!enabled) {
      clearTitleBadge();
    } else {
      requestNativeNotificationPermission();
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          Promise.resolve(Notification.requestPermission()).catch(() => {});
        }
      } catch {}
    }
    return enabled;
  }

  function toggleIncludeProject() {
    includeProject = !includeProject;
    writeAlertsProjectPref(includeProject);
    syncNativeWatcherConfig({ alertsEnabled: enabled, alertIncludeProject: includeProject });
    return includeProject;
  }

  function getAlertLabel() {
    return enabled ? '完成与审批提醒：已开启' : '完成与审批提醒：已关闭';
  }

  function getAlertProjectLabel() {
    return includeProject ? '通知显示项目名：已开启' : '通知显示项目名：已关闭';
  }

  function markRead(cid) {
    const id = String(cid || '').trim();
    if (!id) return false;
    markNativeConversationRead(id);
    return unreadIds.delete(id);
  }

  function getUnreadIds() {
    return Array.from(unreadIds);
  }

  function getUnreadCount() {
    return unreadIds.size;
  }

  function reset() {
    seeded = false;
    for (const cid of Array.from(pendingCompletions.keys())) cancelPendingCompletion(cid);
    prevStateById.clear();
    latestConvoById.clear();
    lastCompletedNotifAt.clear();
    unreadIds.clear();
    clearTitleBadge();
  }

  return {
    isEnabled: () => enabled,
    isIncludeProjectEnabled: () => includeProject,
    getAlertLabel,
    getAlertProjectLabel,
    toggleAlerts,
    toggleIncludeProject,
    markRead,
    getUnreadIds,
    getUnreadCount,
    observeConversations,
    clearTitleBadge,
    reset,
  };
}

export function syncTurboConfirmBar(labelEl, checkboxEl, textEl, { writable = false, needTurboConfirm = false, confirmed = false, busy = false } = {}) {
  if (!labelEl || !checkboxEl) return;
  const active = Boolean(writable && needTurboConfirm);
  checkboxEl.checked = Boolean(active && confirmed);
  checkboxEl.disabled = Boolean(busy);
  if (!active) {
    labelEl.classList.add('rc-hidden');
    labelEl.setAttribute('data-confirmed', 'false');
    return;
  }
  labelEl.classList.remove('rc-hidden');
  labelEl.setAttribute('data-confirmed', confirmed ? 'true' : 'false');
  if (textEl) {
    textEl.textContent = confirmed
      ? 'TURBO 本会话已确认（点击可撤销）'
      : 'TURBO 模式：勾选允许本会话直接执行本机操作';
  }
}

const newChatModalDom = new WeakMap();

export function renderNewChatModal(
  container,
  {
    open = false,
    projects = [],
    selectedProjectId = '',
    promptText = '',
    busy = false,
    errorText = '',
    needTurboConfirm = false,
    turboConfirmed = false,
    online = false,
    onProjectChange = null,
    onPromptChange = null,
    onTurboChange = null,
    onSubmit = null,
    onClose = null,
  } = {}
) {
  if (!container) return;
  if (!open) {
    if (newChatModalDom.has(container) || container.childNodes.length > 0) {
      clearNode(container);
      newChatModalDom.delete(container);
    }
    container.classList.add('rc-hidden');
    return;
  }
  container.classList.remove('rc-hidden');

  let dom = newChatModalDom.get(container);
  if (!dom || !dom.backdrop || dom.backdrop.parentNode !== container) {
    const handlers = {
      busy: false,
      onProjectChange: null,
      onPromptChange: null,
      onTurboChange: null,
      onSubmit: null,
      onClose: null,
    };

    const selectEl = el('select', {
      className: 'rc-select',
      onChange: (ev) => handlers.onProjectChange?.(ev.target.value),
    });

    const textareaEl = el('textarea', {
      className: 'rc-modal-textarea',
      rows: '4',
      placeholder: '输入首条指令，直接启动新会话…',
      onInput: (ev) => handlers.onPromptChange?.(ev.target.value),
    });
    textareaEl.addEventListener('keydown', (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        handlers.onSubmit?.();
      }
    });

    const turboCheckbox = el('input', {
      type: 'checkbox',
      onChange: (ev) => handlers.onTurboChange?.(Boolean(ev.target.checked)),
    });
    const turboText = el('span');
    const turboRow = el('label', { className: 'rc-turbo-inline rc-hidden' }, turboCheckbox, turboText);

    const errorEl = el('div', { className: 'rc-action-banner rc-hidden', 'data-tone': 'danger' });

    const closeBtn = el('button', {
      type: 'button',
      className: 'rc-btn is-sm is-ghost',
      text: '关闭',
      onClick: () => handlers.onClose?.(),
    });
    const cancelBtn = el('button', {
      type: 'button',
      className: 'rc-btn is-sm',
      text: '取消',
      onClick: () => handlers.onClose?.(),
    });
    const submitBtn = el('button', {
      type: 'button',
      className: 'rc-btn is-sm is-primary rc-new-chat-submit',
      text: '开始对话',
      onClick: () => handlers.onSubmit?.(),
    });

    const card = el(
      'div',
      {
        className: 'rc-modal-card',
        onClick: (ev) => ev?.stopPropagation?.(),
      },
      el('div', { className: 'rc-model-pop-head' }, el('strong', { text: '新建会话' }), closeBtn),
      el('div', { className: 'rc-modal-field' }, el('label', { className: 'rc-modal-label', text: '所属项目' }), selectEl),
      el('div', { className: 'rc-modal-field' }, el('label', { className: 'rc-modal-label', text: '首条指令' }), textareaEl),
      turboRow,
      errorEl,
      el('div', { className: 'rc-modal-actions' }, cancelBtn, submitBtn)
    );

    const backdrop = el(
      'div',
      {
        className: 'rc-modal-backdrop',
        onClick: () => {
          if (!handlers.busy) handlers.onClose?.();
        },
      },
      card
    );

    clearNode(container);
    appendNodes(container, backdrop);
    dom = {
      handlers,
      backdrop,
      selectEl,
      textareaEl,
      turboRow,
      turboCheckbox,
      turboText,
      errorEl,
      closeBtn,
      cancelBtn,
      submitBtn,
      projectsSig: null,
    };
    newChatModalDom.set(container, dom);
  }

  dom.handlers.busy = Boolean(busy);
  dom.handlers.onProjectChange = onProjectChange;
  dom.handlers.onPromptChange = onPromptChange;
  dom.handlers.onTurboChange = onTurboChange;
  dom.handlers.onSubmit = onSubmit;
  dom.handlers.onClose = onClose;

  const doc = container.ownerDocument;
  const activeEl = doc?.activeElement || null;

  const projectList = Array.isArray(projects) ? projects : [];
  const projectsSig = projectList
    .map((p) => `${String(p?.id || '')}\u0000${String(p?.name || p?.shortPath || p?.id || 'Project')}`)
    .join('\u0001');
  if (dom.projectsSig !== projectsSig && activeEl !== dom.selectEl) {
    clearNode(dom.selectEl);
    appendNodes(
      dom.selectEl,
      el('option', { value: '', text: '默认独立会话（不绑定项目）' }),
      ...projectList.map((p) =>
        el('option', {
          value: String(p.id || ''),
          text: p.name || p.shortPath || p.id || 'Project',
        })
      )
    );
    dom.projectsSig = projectsSig;
  }
  const nextProjectId = String(selectedProjectId || '');
  dom.selectEl.disabled = Boolean(busy);
  if (dom.selectEl.value !== nextProjectId && activeEl !== dom.selectEl) {
    dom.selectEl.value = nextProjectId;
  }

  const nextPrompt = String(promptText || '');
  dom.textareaEl.disabled = Boolean(busy);
  if (dom.textareaEl.value !== nextPrompt && (activeEl !== dom.textareaEl || nextPrompt === '')) {
    dom.textareaEl.value = nextPrompt;
  }

  dom.turboRow.classList.toggle('rc-hidden', !needTurboConfirm);
  dom.turboRow.setAttribute('data-confirmed', turboConfirmed ? 'true' : 'false');
  dom.turboCheckbox.checked = Boolean(needTurboConfirm && turboConfirmed);
  dom.turboCheckbox.disabled = Boolean(busy);
  const nextTurboText = turboConfirmed
    ? 'TURBO 新会话已确认'
    : 'TURBO 模式：勾选允许新会话直接执行本机操作';
  if (dom.turboText.textContent !== nextTurboText) {
    dom.turboText.textContent = nextTurboText;
  }

  const nextError = String(errorText || '');
  dom.errorEl.classList.toggle('rc-hidden', !nextError);
  if (dom.errorEl.textContent !== nextError) {
    dom.errorEl.textContent = nextError;
  }

  const submitDisabled =
    !online || busy || !nextPrompt.trim() || (needTurboConfirm && !turboConfirmed);
  dom.closeBtn.disabled = Boolean(busy);
  dom.cancelBtn.disabled = Boolean(busy);
  dom.submitBtn.disabled = submitDisabled;
  const nextSubmitText = busy ? '创建中…' : '开始对话';
  if (dom.submitBtn.textContent !== nextSubmitText) {
    dom.submitBtn.textContent = nextSubmitText;
  }
}

export function formatWriteError(err) {
  const code = String(err?.code || err?.message || '操作失败');
  if (code === 'forbidden_role_observe') return '当前设备为只读角色 (observe)，无法执行远程写操作';
  if (code === 'host_not_attached' || code === 'host_offline') return 'Antigravity 桌面宿主未连接，无法执行写操作';
  if (code === 'turbo_write_confirmation_required') return '本机处于 TURBO 或未知权限模式，请先勾选高危确认框后再发送';
  if (code === 'waiting_step_mismatch') return '目标审批步骤已变化或已失效，已自动刷新最新状态';
  if (code === 'write_rate_limited') return '写操作过于频繁，请稍后再试';
  if (code === 'too_many_concurrent_writes') return '并发写请求过多，请等待当前操作完成';
  if (code === 'idempotency_key_conflict') return '请求幂等键冲突，已重置请求标识，请重新确认后发送';
  if (code === 'outcome_unknown') return '远端执行结果未知（请求超时或连接中断），已自动刷新会话状态，请确认是否已生效后再决定是否重发';
  if (code === 'cascade_write_busy') return '桌面端或另一请求正在操作该会话，请稍后再试';
  if (code === 'resume_state_changed') return '会话状态已更新，当前无需续跑，已自动刷新状态';
  if (code === 'compact_requires_active_pane') return '请先在桌面端激活对应会话窗口，或使用发送框触发压缩';
  if (code === 'compact_rejected_or_busy') return '当前会话正在运行或等待审批，请稍后再压缩上下文';
  if (code === 'compact_unavailable') return '当前宿主版本暂不支持远程触发 /compact';
  if (code === 'artifact_not_found') return '未找到对应的文档 Artifact';
  if (code === 'sensitive_file_blocked') return '该文件属于敏感凭据/环境变量，已按安全策略禁止查看';
  if (code === 'not_a_git_repo') return '当前目录不是 Git 仓库';
  if (code === 'project_not_authorized') return '该项目目录未在桌面端授权列表中';
  if (code === 'create_not_supported') return '当前宿主版本暂不支持远程新建会话，请重启桌面端后重试';
  if (code === 'project_not_found') return '未找到目标项目，请刷新后重试';
  if (code === 'model_not_found' || code === 'invalid_model') return '未找到目标模型选项，已保持当前模型';
  if (code === 'unsupported_media_mime') return '仅支持 PNG / JPEG / WebP / GIF 格式图片';
  if (code === 'media_payload_too_large' || code === 'image_too_large') return '图片附件体积过大，请减少张数或换小尺寸截图';
  if (code === 'too_many_media_items') return '单次最多附带 4 张图片';
  if (code === 'annotate_not_supported') return '当前桌面宿主暂不支持远程修改会话属性，请重启桌面端后重试';
  if (code === 'invalid_title') return '会话标题不能为空';
  return code;
}

export function createNewChatController({
  state,
  getRefs,
  getWsClient,
  canSteer,
  isTurboPreset,
  createIdempotencyKey,
  uuidRe,
  setActionNotice,
  selectConversation,
  refreshAllData,
  onRequestClose,
  onCreatedWithTurbo = null,
}) {
  function render() {
    const refs = getRefs();
    if (!refs?.newChatModal) return;
    const online = Boolean(state.hostAttached && state.wsStatus === 'connected');
    renderNewChatModal(refs.newChatModal, {
      open: state.newChatOpen && canSteer(),
      projects: state.studioOverview?.projects || [],
      selectedProjectId: state.newChatProjectId,
      promptText: state.newChatPrompt,
      busy: state.newChatBusy,
      errorText: state.newChatError,
      needTurboConfirm: isTurboPreset(state.globalPreset),
      turboConfirmed: state.newChatTurboConfirmed,
      online,
      onProjectChange: (pid) => {
        state.newChatProjectId = pid;
      },
      onPromptChange: (txt) => {
        state.newChatPrompt = txt;
        state.newChatError = '';
        const btn = refs.newChatModal.querySelector('.rc-new-chat-submit');
        if (btn) {
          const isOnline = Boolean(state.hostAttached && state.wsStatus === 'connected');
          btn.disabled =
            !isOnline ||
            state.newChatBusy ||
            !String(txt || '').trim() ||
            (isTurboPreset(state.globalPreset) && !state.newChatTurboConfirmed);
        }
      },
      onTurboChange: (checked) => {
        state.newChatTurboConfirmed = checked;
        render();
      },
      onSubmit: submit,
      onClose: () => {
        if (state.newChatBusy) return;
        if (typeof onRequestClose === 'function') {
          onRequestClose();
          return;
        }
        state.newChatOpen = false;
        state.newChatError = '';
        render();
      },
    });
  }

  async function submit() {
    const wsClient = getWsClient();
    if (!wsClient || !canSteer() || state.newChatBusy) return;
    const text = String(state.newChatPrompt || '').trim();
    if (!text) return;
    const needTurbo = isTurboPreset(state.globalPreset);
    if (needTurbo && !state.newChatTurboConfirmed) return;
    state.newChatBusy = true;
    state.newChatError = '';
    render();
    try {
      const usedTurbo = Boolean(needTurbo && state.newChatTurboConfirmed);
      const res = await wsClient.createConversation({
        projectId: state.newChatProjectId || '',
        text,
        idempotencyKey: createIdempotencyKey(),
        turboWriteConfirmed: usedTurbo,
      });
      state.newChatOpen = false;
      state.newChatPrompt = '';
      state.newChatTurboConfirmed = Boolean(state.newChatTurboDefault);
      setActionNotice('新会话已启动');
      if (res?.cascadeId && uuidRe.test(res.cascadeId)) {
        if (usedTurbo) onCreatedWithTurbo?.(res.cascadeId);
        selectConversation(res.cascadeId);
      }
      refreshAllData();
    } catch (err) {
      state.newChatError = formatWriteError(err);
    } finally {
      state.newChatBusy = false;
      render();
    }
  }

  return { render, submit };
}

export function createMobileHistoryController({
  state,
  getLayoutMode,
  onNavigateToList,
  onNavigateToDetail,
  onCloseOverlays,
  onCloseModal,
}) {
  let bound = false;

  const isMobile = () => getLayoutMode() === 'mobile';
  const hasHistory = () => typeof window !== 'undefined' && window.history && typeof window.history.pushState === 'function';

  function ensureBaseState() {
    if (!hasHistory()) return;
    try {
      const cur = window.history.state;
      if (!cur || !cur.rcView) {
        window.history.replaceState({ rcView: 'list' }, '');
      }
    } catch {}
  }

  function enterDetail(cid) {
    if (!isMobile() || !hasHistory() || !cid) return;
    try {
      ensureBaseState();
      const cur = window.history.state;
      if (cur && cur.rcView === 'detail') {
        window.history.replaceState({ rcView: 'detail', cid }, '');
      } else {
        window.history.pushState({ rcView: 'detail', cid }, '');
      }
    } catch {}
  }

  function leaveDetail() {
    if (isMobile() && hasHistory() && window.history.state?.rcView === 'detail') {
      try {
        window.history.back();
        return;
      } catch {}
    }
    onNavigateToList?.();
  }

  function enterModal() {
    if (!isMobile() || !hasHistory()) return;
    try {
      ensureBaseState();
      if (window.history.state?.rcView !== 'modal') {
        window.history.pushState(
          { rcView: 'modal', fromView: state.mobileView || 'list', cid: state.selectedId || '' },
          ''
        );
      }
    } catch {}
  }

  function leaveModal() {
    if (isMobile() && hasHistory() && window.history.state?.rcView === 'modal') {
      try {
        window.history.back();
        return;
      } catch {}
    }
    onCloseModal?.();
  }

  function handlePopState(ev) {
    if (!isMobile()) return;
    const nextState = ev?.state || {};
    const hadOverlay = Boolean(state.modelPopoverOpen || state.contextPopoverOpen || state.moreMenuOpen);

    // 1. If a bottom popover or overflow menu is open, back gesture closes it first without leaving detail view
    if (hadOverlay) {
      onCloseOverlays?.();
      if (state.mobileView === 'detail' && state.selectedId && nextState.rcView !== 'detail') {
        try {
          window.history.pushState({ rcView: 'detail', cid: state.selectedId }, '');
        } catch {}
      }
      return;
    }

    // 2. If viewer drawer or new-chat modal is open, back gesture closes it cleanly
    if ((state.viewer?.open || state.newChatOpen) && nextState.rcView !== 'modal') {
      onCloseModal?.();
      return;
    }

    // 3. Forward/restore into detail view
    if (nextState.rcView === 'detail' && nextState.cid) {
      onNavigateToDetail?.(nextState.cid);
      return;
    }

    // 4. Back from detail view -> return to conversation list instead of exiting PWA
    if (state.mobileView === 'detail') {
      onNavigateToList?.();
    }
  }

  function bind() {
    if (bound || typeof window === 'undefined') return;
    bound = true;
    ensureBaseState();
    window.addEventListener('popstate', handlePopState);
  }

  return {
    bind,
    enterDetail,
    leaveDetail,
    enterModal,
    leaveModal,
    handlePopState,
    closeOverlays: () => onCloseOverlays?.(),
    closeModal: () => onCloseModal?.(),
    navigateToList: () => onNavigateToList?.(),
  };
}

export function createOpusGateActions({
  state,
  getWsClient,
  canSteer,
  requiresTurboAck,
  createIdempotencyKey,
  buildPrompt,
  setActionNotice,
  syncComposerControls,
  refreshStudioOverview,
  refreshAllData,
}) {
  async function dismiss(prop) {
    const wsClient = getWsClient();
    if (!wsClient || !state.selectedId || !canSteer() || state.opusDismissBusy || !prop?.id) return;
    const targetCid = state.selectedId;
    state.opusDismissBusy = true;
    state.actionError = '';
    state.actionNotice = '';
    syncComposerControls();
    try {
      await wsClient.dismissOpusProposal(targetCid, prop.id, { ts: prop.ts });
      if (state.selectedId === targetCid) setActionNotice('已忽略 Opus Gate 检查点建议');
      refreshStudioOverview(targetCid);
    } catch (err) {
      if (state.selectedId === targetCid) state.actionError = formatWriteError(err);
    } finally {
      state.opusDismissBusy = false;
      syncComposerControls();
    }
  }

  async function triggerReview(prop, reviewerModel = 'carbon') {
    const wsClient = getWsClient();
    if (!wsClient || !state.selectedId || !canSteer() || state.opusDismissBusy || !prop?.id) return;
    const targetCid = state.selectedId;
    const needTurbo = requiresTurboAck(state.globalPreset);
    const confirmed = Boolean(needTurbo && state.turboWriteConfirmed);
    if (needTurbo && !confirmed) {
      state.actionError = '请先勾选 TURBO / 未知权限高危确认框后再发起审查';
      state.actionNotice = '';
      syncComposerControls();
      return;
    }
    state.opusDismissBusy = true;
    state.actionError = '';
    state.actionNotice = '';
    syncComposerControls();
    try {
      const prompt = buildPrompt(prop, reviewerModel);
      await wsClient.sendMessage(targetCid, prompt, {
        turboWriteConfirmed: confirmed,
        idempotencyKey: createIdempotencyKey(),
      });
      await wsClient.dismissOpusProposal(targetCid, prop.id, { ts: prop.ts }).catch(() => {});
      if (state.selectedId === targetCid) {
        setActionNotice(reviewerModel === 'opus' ? '已发起 Opus High 审查' : '已发起 Carbon High 审查');
      }
      refreshAllData();
    } catch (err) {
      if (state.selectedId === targetCid) state.actionError = formatWriteError(err);
    } finally {
      state.opusDismissBusy = false;
      syncComposerControls();
    }
  }

  return { dismiss, triggerReview };
}

const DRAFTS_STORAGE_KEY = 'agy_remote_drafts_v1';
const AUTH_RELOAD_TS_KEY = 'agy_remote_auth_reload_ts';
const MAX_SAVED_DRAFTS = 30;
const MAX_DRAFT_CHARS = 8000;
const SLASH_COMMANDS = [
  { cmd: '/compact', desc: '压缩上下文', trailingSpace: false },
  { cmd: '/plan', desc: '先规划方案', trailingSpace: true },
  { cmd: '/goal', desc: '持续执行到底', trailingSpace: true },
  { cmd: '/grill-me', desc: '交互式对齐需求', trailingSpace: true },
  { cmd: '/boost', desc: '深度分析与验证', trailingSpace: true },
  { cmd: '/teamwork', desc: '多智能体协作', trailingSpace: true },
];

function readDraftStore() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadConversationDraft(cascadeId) {
  if (!cascadeId) return '';
  const store = readDraftStore();
  const entry = store[cascadeId];
  return typeof entry?.text === 'string' ? entry.text : '';
}

export function saveConversationDraft(cascadeId, text) {
  if (!cascadeId) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const store = readDraftStore();
    const clean = String(text || '');
    if (!clean.trim()) {
      if (!(cascadeId in store)) return;
      delete store[cascadeId];
    } else {
      store[cascadeId] = {
        text: clean.slice(0, MAX_DRAFT_CHARS),
        ts: Date.now(),
      };
      const entries = Object.entries(store);
      if (entries.length > MAX_SAVED_DRAFTS) {
        entries.sort((a, b) => Number(b[1]?.ts || 0) - Number(a[1]?.ts || 0));
        const pruned = Object.fromEntries(entries.slice(0, MAX_SAVED_DRAFTS));
        window.localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(pruned));
        return;
      }
    }
    window.localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(store));
  } catch {}
}

export function navigateToReauth(ts = Date.now()) {
  if (typeof window === 'undefined' || !window.location) return false;
  const target = `/?reauth=${ts}`;
  if (typeof window.location.assign === 'function') {
    try {
      window.location.assign(target);
      return true;
    } catch {
      // Fall back to reload when assign is unavailable or throws
    }
  }
  if (typeof window.location.reload === 'function') {
    try {
      window.location.reload();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function triggerGuardedAuthReload({ hasUnsentDraft = false } = {}) {
  if (hasUnsentDraft || typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const last = Number(window.sessionStorage?.getItem(AUTH_RELOAD_TS_KEY) || 0);
    if (Number.isFinite(last) && now - last < 60_000) return false;
    window.sessionStorage?.setItem(AUTH_RELOAD_TS_KEY, String(now));
    return navigateToReauth(now);
  } catch {
    return false;
  }
}

function countConvoWaiting(c) {
  let n = Array.isArray(c?.waitingSteps) ? c.waitingSteps.length : 0;
  if (Array.isArray(c?.waitingSubagents)) {
    for (const s of c.waitingSubagents) {
      if (Array.isArray(s?.waitingSteps)) n += s.waitingSteps.length;
    }
  }
  return n;
}

export function buildKeepAliveState(state, { unreadIds = [] } = {}) {
  const list = Array.isArray(state?.conversations) ? state.conversations.filter((c) => c && c.id && !c.parentConversationId) : [];
  const unreadSet = new Set(Array.isArray(unreadIds) ? unreadIds : []);
  const sortNewest = (a, b) => {
    const wa = countConvoWaiting(a) > 0 ? 1 : 0;
    const wb = countConvoWaiting(b) > 0 ? 1 : 0;
    if (wa !== wb) return wb - wa;
    return String(b.lastModifiedTime || '').localeCompare(String(a.lastModifiedTime || ''));
  };
  const runningList = list
    .filter((c) => isConversationTurnActive(c) || isRunningStatus(c.status) || hasBackgroundTasks(c))
    .sort(sortNewest);
  const unreadList = list.filter((c) => unreadSet.has(c.id) || countConvoWaiting(c) > 0).sort(sortNewest);
  const defaultList = list.slice().sort(sortNewest);

  const runningCount = runningList.length;
  const unreadCount = unreadList.length;
  let waitingCount = 0;
  for (const c of list) waitingCount += countConvoWaiting(c);

  const firstDefaultId = unreadList[0]?.id || runningList[0]?.id || defaultList[0]?.id || '';
  const firstRunningId = runningList[0]?.id || firstDefaultId;
  const firstUnreadId = unreadList[0]?.id || firstDefaultId;

  let connHint = '';
  const ws = state?.wsStatus || '';
  if (ws === 'offline') connHint = '离线';
  else if (ws === 'reconnecting') connHint = '重连中';
  else if (ws === 'auth_expired') connHint = '需重登';
  else if (ws === 'revoked') connHint = '需配对';
  else if (ws && ws !== 'connected') connHint = '连接中';

  const summary = `进行中 ${runningCount} · 未读 ${unreadCount}`;
  return {
    statusText: connHint ? `${summary} · ${connHint}` : summary,
    connHint,
    runningCount,
    unreadCount,
    waitingCount,
    firstRunningId,
    firstUnreadId,
    firstDefaultId,
  };
}

export function renderConnectionNoticeBar(noticeBar, { state, alertManager = null, onRepair, onReconnect, onRelogin } = {}) {
  if (state && isNativeAndroidApp()) {
    updateNativeKeepAliveState(buildKeepAliveState(state, { unreadIds: alertManager?.getUnreadIds?.() || [] }));
  }
  if (!noticeBar || !state) return;
  clearNode(noticeBar);
  if (state.wsStatus === 'revoked') {
    noticeBar.classList.remove('rc-hidden');
    noticeBar.setAttribute('data-tone', 'danger');
    noticeBar.append(
      el('span', { text: `当前设备密钥已吊销或网关身份已变更（${state.wsDetail || '请重新配对'}）。` }),
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm is-primary',
        text: '重新配对',
        onClick: () => onRepair?.(),
      })
    );
  } else if (state.wsStatus === 'auth_expired') {
    noticeBar.classList.remove('rc-hidden');
    noticeBar.setAttribute('data-tone', 'danger');
    noticeBar.append(
      el('span', { text: 'Cloudflare Access 登录会话已过期，需要重新验证后恢复连接。' }),
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm is-primary',
        text: '重新登录',
        onClick: () => onRelogin?.(),
      })
    );
  } else if (state.wsStatus === 'offline') {
    noticeBar.classList.remove('rc-hidden');
    noticeBar.setAttribute('data-tone', 'warn');
    noticeBar.append(
      el('span', { text: '当前网络已断开，网络恢复后将自动重连。' }),
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm',
        text: '立即重试',
        onClick: () => onReconnect?.(),
      })
    );
  } else if (state.wsStatus === 'reconnecting' || state.wsStatus === 'error') {
    noticeBar.classList.remove('rc-hidden');
    noticeBar.setAttribute('data-tone', state.wsStatus === 'error' ? 'danger' : 'warn');
    noticeBar.append(
      el('span', { text: `远程连接中断（${state.wsDetail || '正在自动重连…'}）。` }),
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm',
        text: '立即重连',
        onClick: () => onReconnect?.(),
      })
    );
  } else if (!state.hostAttached && state.wsStatus === 'connected') {
    noticeBar.classList.remove('rc-hidden');
    noticeBar.setAttribute('data-tone', 'warn');
    noticeBar.append(
      el('span', {
        text: 'Antigravity 桌面窗口当前未挂载 CDP，已自动降级为 SQLite / Transcript 只读历史模式（无实时流与审批态）。',
      })
    );
  } else {
    noticeBar.classList.add('rc-hidden');
  }
}

export function renderSlashCommandBar(
  container,
  { draftText = '', slashCommands = null, writable = false, online = false, onPick = null } = {}
) {
  if (!container) return;
  const raw = String(draftText || '');
  const show = Boolean(writable && online && raw.startsWith('/') && !raw.includes('\n') && !/\s/.test(raw) && raw.length <= 48);
  if (!show) {
    if (!container.classList.contains('rc-hidden')) {
      clearNode(container);
      container.classList.add('rc-hidden');
    }
    return;
  }
  const source =
    Array.isArray(slashCommands) && slashCommands.length > 0 ? slashCommands : SLASH_COMMANDS;
  const needle = raw.trim().toLowerCase();
  const needleBare = needle.slice(1);
  const matches = source
    .filter((item) => {
      if (!item) return false;
      const cmd = String(item.cmd || (item.name ? `/${item.name}` : '')).toLowerCase();
      if (!cmd || cmd === needle) return false;
      if (!needleBare) return true;
      const desc = String(item.desc || '').toLowerCase();
      return cmd.startsWith(needle) || cmd.includes(needleBare) || desc.includes(needleBare);
    })
    .slice(0, 16);
  if (matches.length === 0) {
    clearNode(container);
    container.classList.add('rc-hidden');
    return;
  }
  clearNode(container);
  container.classList.remove('rc-hidden');
  for (const item of matches) {
    const cmdText = String(item.cmd || `/${item.name}`);
    const kindLabel = item.kind === 'skill' ? '技能' : '';
    container.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'rc-slash-chip',
          onClick: () => onPick?.(item.trailingSpace !== false ? `${cmdText} ` : cmdText),
        },
        el('span', { className: 'rc-slash-cmd', text: cmdText }),
        kindLabel ? el('span', { className: 'rc-slash-kind', text: kindLabel }) : null,
        el('span', { className: 'rc-slash-desc', text: String(item.desc || '') })
      )
    );
  }
}

export function createMoreMenuController({
  state, getMenuEl, getWsClient, renderMenu, formatPresetBadge, layoutButtonLabel,
  themeButtonLabel = null, writeThemePref = null, writePalettePref = null,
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
    const canSwitchTheme = typeof themeButtonLabel === 'function' && typeof writeThemePref === 'function';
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
      themeLabel: canSwitchTheme ? themeButtonLabel(state.themePref || 'auto') : '',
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
      layoutLabel: layoutButtonLabel(state.layoutPref),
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
            setActionNotice(`已切换${themeButtonLabel(next)}`);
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
            setActionNotice(`已切换${themeButtonLabel(next)}`);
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
