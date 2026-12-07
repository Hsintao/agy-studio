/**
 * Internalized Daily & Per-Model Token Usage Card for MAGA's Right Overview Panel.
 * Features:
 * - Slim, baseline-anchored stacked bars across Day (14d), Week (12w), and Month (12m)
 * - Instant floating interactive hover tooltip across chart bars, KPI tiles, and model rows
 * - Incremental SQLite usage history via unified daemon's getUsageStats action
 */

import { markOwn } from '../core/dom.mjs';
import { isZhUi, L } from '../core/env.mjs';
import { h } from '../shared/dom-kit.mjs';
import {
  SPANS,
  fmtTokens,
  localDay,
  computeTotals,
  createModelColorResolver,
  buildChevronSvg,
  buildRefreshIconSvg,
  buildUsageBody,
  resolveUsageInteraction,
  createSharedUsageTooltip,
} from './usage-card-core.mjs';

export function createOverviewUsageRuntime({ motionThemes, studioPrefs } = {}) {
  const CARD_ID = 'agy-ov-usage-card';
  const STORAGE_KEY = 'agy_studio_usage_ui_v1';
  const CACHE_TTL_MS = 25000;

  let disposed = false;
  let cardEl = null;
  let lastRenderSig = '';
  let lastDataRef = null;
  let usageData = null;
  let fetchInFlight = false;
  let lastFetchTs = 0;
  let lastRenderCtx = null;
  const lastTurnSigByCid = new Map();
  const colorForModel = createModelColorResolver(motionThemes);
  const tooltip = createSharedUsageTooltip();

  function removeCardElement() {
    tooltip.hide();
    if (cardEl) {
      try { cardEl.remove(); } catch {}
      cardEl = null;
    }
    lastRenderSig = '';
    lastDataRef = null;
    lastRenderCtx = null;
  }

  const defaultPeriodPref = () => {
    const p = studioPrefs?.get?.()?.overviewUsageDefaultPeriod;
    return SPANS[p] ? p : 'day';
  };
  let lastDefaultPeriod = defaultPeriodPref();
  let lastIsZh = isZhUi();
  const uiState = loadUiState();

  function loadUiState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return {
        open: typeof parsed.open === 'boolean' ? parsed.open : true,
        period: SPANS[parsed.period] ? parsed.period : defaultPeriodPref(),
        shift: 0,
        selectedBarIdx: null,
      };
    } catch {
      return { open: true, period: defaultPeriodPref(), shift: 0, selectedBarIdx: null };
    }
  }

  function saveUiState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ open: uiState.open, period: uiState.period }));
    } catch {}
  }

  const offStudioPrefs = studioPrefs?.subscribe?.((nextPrefs) => {
    if (disposed) return;
    if (nextPrefs.overviewUsageEnabled === false) {
      removeCardElement();
      return;
    }
    const nextDef = SPANS[nextPrefs.overviewUsageDefaultPeriod] ? nextPrefs.overviewUsageDefaultPeriod : 'day';
    let needRerender = false;
    if (nextDef !== lastDefaultPeriod) {
      lastDefaultPeriod = nextDef;
      uiState.period = nextDef;
      uiState.shift = 0;
      uiState.selectedBarIdx = null;
      saveUiState();
      needRerender = true;
    }
    const curZh = isZhUi();
    if (curZh !== lastIsZh) {
      lastIsZh = curZh;
      needRerender = true;
    }
    if (needRerender && cardEl) renderCard();
    sync();
  });

  function renderCard() {
    if (!cardEl) return;
    tooltip.hide();
    const doc = cardEl.ownerDocument;
    const today = localDay();
    let todayTotals = usageData ? computeTotals(usageData, today) : null;
    let bodyEl = null;
    if (uiState.open) {
      const res = buildUsageBody({
        data: usageData,
        today,
        period: uiState.period,
        shift: uiState.shift,
        selectedBarIdx: uiState.selectedBarIdx,
        colorForModel,
        doc,
      });
      todayTotals = res.totals;
      lastRenderCtx = res.renderCtx;
      bodyEl = res.bodyEl;
    }
    const dataStamp = usageData
      ? `${usageData.generatedAt || ''}:${todayTotals?.today || 0}:${todayTotals?.all || 0}:${(usageData.days || []).length}`
      : 'loading';
    const nextSig = `${today}|${isZhUi() ? 'zh' : 'en'}|${uiState.open ? 1 : 0}|${uiState.period}|${uiState.shift}|${uiState.selectedBarIdx ?? ''}|${fetchInFlight ? 1 : 0}|${dataStamp}`;
    if (nextSig === lastRenderSig && lastDataRef === usageData) return;
    lastRenderSig = nextSig;
    lastDataRef = usageData;

    const todayBadge = usageData && todayTotals ? `${L('今日', 'Today')} ${fmtTokens(todayTotals.today)}` : L('读取中…', 'Loading…');
    const refreshLbl = L('刷新用量统计', 'Refresh usage stats');
    const hdrEl = h(
      'div',
      { className: 'ag-ov-card-hdr', doc },
      h(
        'button',
        { type: 'button', className: 'ag-ov-hdr-toggle', 'data-agy-usage-action': 'toggle', doc },
        buildChevronSvg(uiState.open, doc),
        h('span', { doc }, L('用量统计', 'Token Usage'))
      ),
      h(
        'div',
        { className: 'agy-usage-hdr-right', doc },
        h('span', { className: 'ag-ov-muted ag-ov-tabular', doc }, todayBadge),
        h(
          'button',
          {
            doc,
            type: 'button',
            className: 'ag-ov-icon-btn',
            'data-agy-usage-action': 'refresh',
            title: refreshLbl,
            'aria-label': refreshLbl,
          },
          buildRefreshIconSvg(fetchInFlight, doc)
        )
      )
    );
    cardEl.replaceChildren(...(bodyEl ? [hdrEl, bodyEl] : [hdrEl]));
  }

  function applyInteraction(act) {
    if (!act) return;
    if (act.type === 'toggle') {
      uiState.open = !uiState.open;
      saveUiState();
      renderCard();
      if (uiState.open && !usageData) fetchUsage(false);
      return;
    }
    if (act.type === 'refresh') {
      fetchUsage(true);
      return;
    }
    if (act.type === 'period' || act.type === 'kpi') {
      uiState.period = act.period;
      uiState.shift = 0;
      uiState.selectedBarIdx = null;
      saveUiState();
      renderCard();
      return;
    }
    if (act.type === 'shift') {
      uiState.shift = Math.min(0, uiState.shift + act.delta);
      uiState.selectedBarIdx = null;
      renderCard();
      return;
    }
    if (act.type === 'bar') {
      uiState.selectedBarIdx = act.index;
      renderCard();
      return;
    }
    if (act.type === 'reset') {
      uiState.shift = 0;
      uiState.selectedBarIdx = null;
      renderCard();
    }
  }

  function ensureCardElement() {
    if (cardEl) return cardEl;
    cardEl = document.createElement('section');
    cardEl.id = CARD_ID;
    cardEl.className = 'ag-ov-card agy-usage-card';
    markOwn(cardEl);
    cardEl.setAttribute('data-ov-card', 'usage');
    cardEl.setAttribute('data-ag-i18n-ignore', '1');

    cardEl.addEventListener('click', (e) => {
      applyInteraction(resolveUsageInteraction(e.target, cardEl));
    });
    cardEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const barEl = e.target?.closest?.('[data-agy-usage-bar]');
      if (!barEl || !cardEl.contains(barEl) || e.target?.closest?.('button')) return;
      const act = resolveUsageInteraction(barEl, cardEl);
      if (act?.type === 'bar') {
        e.preventDefault();
        applyInteraction(act);
      }
    });

    tooltip.bindCardInteractions(cardEl, () => lastRenderCtx);
    renderCard();
    return cardEl;
  }

  function setRefreshSpin(spinning) {
    const svg = cardEl?.querySelector?.('[data-agy-usage-action="refresh"] svg');
    if (svg) svg.classList.toggle('ag-ov-spinning', Boolean(spinning));
  }

  function fetchUsage(force = false) {
    if (disposed || fetchInFlight) return;
    if (typeof window.__agProjectCall !== 'function') return;
    const now = Date.now();
    if (!force && usageData && now - lastFetchTs < CACHE_TTL_MS) return;

    fetchInFlight = true;
    const shouldSpin = force || !usageData;
    if (shouldSpin) setRefreshSpin(true);
    let dataUpdated = false;
    const activeId = window.__ag_last_metrics?.cascadeId || '';
    Promise.resolve(window.__agProjectCall('getUsageStats', { force, activeId }, 12000))
      .then((res) => {
        if (disposed) return;
        if (res && res.ok) {
          usageData = res;
          lastFetchTs = Date.now();
          dataUpdated = true;
        }
      })
      .catch(() => {})
      .finally(() => {
        fetchInFlight = false;
        if (!disposed) {
          if (dataUpdated || !usageData) renderCard();
          else if (shouldSpin) setRefreshSpin(false);
        }
      });
  }

  function anchorCardInSections(sections) {
    if (!sections) return;
    const el = ensureCardElement();
    const quotaCard = sections.querySelector(':scope > [data-ov-card="quota"]');
    if (quotaCard) {
      if (el.parentElement !== sections || quotaCard.nextElementSibling !== el) {
        quotaCard.insertAdjacentElement('afterend', el);
      }
    } else if (el.parentElement !== sections) {
      sections.appendChild(el);
    }
  }

  const onOverviewRendered = () => {
    if (disposed || studioPrefs?.get?.()?.overviewUsageEnabled === false) return;
    const sections = document.getElementById('ag-claude-ov-sections');
    if (sections && sections.isConnected) {
      anchorCardInSections(sections);
    }
  };
  window.addEventListener('agy:overview-rendered', onOverviewRendered);

  function read(snapshot = null) {
    if (disposed) return null;
    const enabled = studioPrefs?.get?.()?.overviewUsageEnabled !== false;
    if (!enabled) return { enabled: false };
    const overviewOpen = snapshot
      ? snapshot.overviewOpen
      : (() => {
          const panel = document.querySelector('[data-testid="overview-panel"]');
          return Boolean(panel && !panel.hidden && panel.getAttribute('aria-hidden') !== 'true');
        })();
    if (!overviewOpen) return { enabled: true, overviewOpen: false };
    const sections = document.getElementById('ag-claude-ov-sections');
    const curZh = snapshot ? snapshot.isZh : isZhUi();
    const metrics = snapshot ? snapshot.metrics : (typeof window !== 'undefined' ? window.__ag_last_metrics || null : null);
    return { enabled: true, overviewOpen: true, sections, curZh, metrics, now: snapshot ? snapshot.now : Date.now() };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;
    if (!plan.enabled) {
      removeCardElement();
      return;
    }
    if (!plan.overviewOpen) {
      tooltip.hide();
      return;
    }
    if (plan.curZh !== lastIsZh) {
      lastIsZh = plan.curZh;
      if (cardEl) renderCard();
    }
    if (!plan.sections) return;

    anchorCardInSections(plan.sections);

    const m = plan.metrics;
    let turnChanged = false;
    if (m?.hasData && m?.stats) {
      const cid = String(m.cascadeId || '_default');
      const turnSig = `${m.stats.calls || 0}:${m.stats.turns || 0}:${m.stats.childCalls || 0}`;
      const prevSig = lastTurnSigByCid.get(cid);
      if (prevSig === undefined) {
        lastTurnSigByCid.set(cid, turnSig);
        if (m.stats.calls > 0 || m.stats.turns > 0) turnChanged = !usageData;
      } else if (prevSig !== turnSig) {
        lastTurnSigByCid.set(cid, turnSig);
        turnChanged = true;
      }
    }

    if (!usageData || turnChanged || plan.now - lastFetchTs >= CACHE_TTL_MS) {
      fetchUsage(turnChanged);
    }
  }

  function sync() {
    if (disposed) return;
    write(null, read(null));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    offStudioPrefs?.();
    window.removeEventListener('agy:overview-rendered', onOverviewRendered);
    tooltip.dispose();
    removeCardElement();
  }

  return {
    topics: ['overview', 'route', 'metrics', 'prefs'],
    read,
    write,
    sync,
    dispose,
  };
}
