/**
 * Headless MAGA Review Gate Controller:
 * - Single-observer MagaKernel citizen (zero standalone MutationObserver, zero standalone Row-1 pill).
 * - Polls daemon `getOpusGateStatus` on route/turn-settle transitions to supply active review status,
 *   pending checkpoint proposals, and live per-pool quota state to `#agy-autonomy-pill`.
 * - Supports Carbon High (`gemini-4-carbon-high`) & Opus High (`claude-opus-5-5-high`) with
 *   on-demand invocation via `window.__agyOpusGateTrigger` delegating to the unified autonomy menu.
 * - Intentionally retained under this filename/kernel ID as a headless state controller;
 *   legacy Row-1 pill DOM cleanup is owned centrally by `cleanupLegacyRow1Pills` in `autonomy-pill.mjs`.
 */
import { getActiveRouteCid, isComposerRunning, isConversationBusy, isZhUi, L } from '../core/env.mjs';
import { dispatchNativeBoostSlash, hasNativeBoostSlashCommand } from './boost-escalate-card.mjs';

export const REVIEWER_META = Object.freeze({
  opus: Object.freeze({
    key: 'opus',
    modelId: 'claude-opus-5-5-high',
    shortLabel: 'Opus High',
    pool: 'claude',
    poolLabel: 'Claude',
  }),
  carbon: Object.freeze({
    key: 'carbon',
    modelId: 'gemini-4-carbon-high',
    shortLabel: 'Carbon High',
    pool: 'gemini',
    poolLabel: 'Gemini',
  }),
  codex: Object.freeze({
    key: 'codex',
    modelId: 'codex-cli',
    shortLabel: 'Codex',
    pool: 'codex',
    poolLabel: 'Codex',
  }),
});

export function normalizeReviewerModel(raw, fallback = 'opus') {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'carbon') return 'carbon';
  if (s === 'codex') return 'codex';
  if (s === 'opus') return 'opus';
  return fallback === 'carbon' ? 'carbon' : fallback === 'codex' ? 'codex' : 'opus';
}

export function createOpusGatePillRuntime({
  studioPrefs,
  openSubagent,
  isSubagentOpen,
  onStateChange,
  onManualTrigger,
} = {}) {
  const DISMISS_STORAGE_KEY = 'agy_studio_opus_gate_dismissed_v1';
  const MAX_DISMISSED = 120;
  const MAX_STATUS_CACHE = 48;

  let disposed = false;
  let prevCid = '';
  let prevBusy = null;
  let settleTimer = 0;
  let lastQuotaState = null;
  let lastEmittedSignalSig = '';
  const statusByKey = new Map();
  let reqSeq = 0;
  let boostBriefCache = { key: '', cid: '', brief: '', loading: false, error: '', ts: 0 };
  let manualTriggerHandler = typeof onManualTrigger === 'function' ? onManualTrigger : null;
  const fallbackTimers = new Set();

  function cacheKeyForCid(cid) {
    return (typeof cid === 'string' ? cid : '') || '__global__';
  }

  function setBoundedStatus(key, entry) {
    if (!key) return;
    if (statusByKey.has(key)) statusByKey.delete(key);
    statusByKey.set(key, entry);
    if (statusByKey.size > MAX_STATUS_CACHE) {
      const oldest = statusByKey.keys().next().value;
      if (oldest !== undefined) statusByKey.delete(oldest);
    }
  }

  function getCachedEntry(cid) {
    return statusByKey.get(cacheKeyForCid(cid)) || null;
  }

  function fmtCompactTok(n) {
    const v = Number(n || 0);
    if (!Number.isFinite(v) || v <= 0) return '';
    if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 10e6 ? 0 : 1).replace(/\.0$/, '')}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
    return String(Math.round(v));
  }

  const getMode = () => {
    const m = studioPrefs?.get?.()?.opusGateMode;
    return m === 'off' || m === 'semi' || m === 'auto' ? m : 'semi';
  };
  const isEnabled = () => getMode() !== 'off';
  const getDefaultReviewerModel = () => normalizeReviewerModel(studioPrefs?.get?.()?.opusGateModel, 'opus');

  function computeSignalSig(sig) {
    if (!sig) return '';
    const ar = sig.activeReview;
    const prop = sig.proposal;
    const qs = sig.quotaState;
    const arSig = ar ? `${ar.id}|${ar.model}|${ar.calls}|${ar.outTok}|${ar.linkedOpen ? 1 : 0}` : '';
    const propSig = prop ? `${prop.key}|${prop.kind}|${prop.recommendBoost ? 1 : 0}|${prop.quotaBlocked ? 1 : 0}|${prop.quotaText}|${prop.model}` : '';
    const qSig = qs
      ? `${qs.claude?.fiveHourRemainingPct ?? ''}/${qs.claude?.weeklyRemainingPct ?? ''}|${qs.gemini?.fiveHourRemainingPct ?? ''}/${qs.gemini?.weeklyRemainingPct ?? ''}`
      : '';
    return `${sig.enabled ? 1 : 0}|${sig.mode}|${sig.cid}|${sig.defaultModel}|${sig.boostAvailable ? 1 : 0}|${arSig}|${propSig}|${qSig}|${isZhUi() ? 'zh' : 'en'}`;
  }

  function emitChange(force = false, precomputedSig = null) {
    if (disposed) return;
    const sig = precomputedSig !== null ? precomputedSig : computeSignalSig(getSignal());
    if (!force && sig === lastEmittedSignalSig) return;
    lastEmittedSignalSig = sig;
    try {
      onStateChange?.();
    } catch {}
  }

  function trackTimer(fn, ms) {
    if (disposed) return 0;
    const id = setTimeout(() => {
      fallbackTimers.delete(id);
      if (!disposed) fn();
    }, ms);
    fallbackTimers.add(id);
    return id;
  }

  const dismissedSet = new Set();
  try {
    const raw = typeof localStorage === 'object' && localStorage ? localStorage.getItem(DISMISS_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const k of parsed) if (typeof k === 'string') dismissedSet.add(k);
      }
    }
  } catch {}

  function persistDismissed() {
    try {
      if (typeof localStorage !== 'object' || !localStorage) return;
      const arr = Array.from(dismissedSet);
      localStorage.setItem(DISMISS_STORAGE_KEY, JSON.stringify(arr.slice(-MAX_DISMISSED)));
    } catch {}
  }

  function proposalKey(cid, prop) {
    if (!cid || !prop) return '';
    return `${cid}:${prop.kind || 'review'}:${prop.diffHash || prop.ts || 0}`;
  }

  function getMainBox() {
    return (
      document.getElementById('antigravity.agentSidePanelInputBox') ||
      document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]')
    );
  }

  function isEditorEmpty(box = getMainBox()) {
    const editor = box?.querySelector('[data-lexical-editor="true"]');
    if (!editor) return true;
    const text = (editor.textContent || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    return text.length === 0;
  }

  function decodeFileUri(uri) {
    const s = String(uri || '').trim();
    if (!s) return '';
    if (!/^file:\/\//i.test(s)) return s;
    try {
      let p = decodeURIComponent(new URL(s).pathname);
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
      return p;
    } catch {
      return '';
    }
  }

  function resolveActiveDirPath() {
    const cid = getActiveRouteCid();
    if (!cid) return '';
    const anchors = [
      document.querySelector('[data-testid="conversation-list-sidebar"]'),
      document.querySelector('[data-testid="sidebar-navigation-items"]'),
      document.querySelector('.bg-sidebar'),
      document.getElementById('root')?.firstElementChild,
    ].filter(Boolean);
    for (const anchor of anchors) {
      const fk = Object.keys(anchor).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$'));
      let f = fk ? anchor[fk] : null;
      for (let i = 0; i < 40 && f; i++, f = f.return) {
        const mp = f.memoizedProps;
        const candStore = mp?.sidebarStore || mp?.store || mp?.value?.store;
        if (candStore && typeof candStore.getState === 'function') {
          try {
            const st = candStore.getState();
            const sum = st?.trajectorySummaries?.summaries?.[cid];
            const wsList = (sum?.workspaces || []).concat(sum?.trajectoryMetadata?.workspaces || []);
            for (const ws of wsList) {
              const rawUri = ws?.workspaceFolderAbsoluteUri || ws?.uri || ws;
              if (typeof rawUri === 'string' && rawUri.trim()) {
                const decoded = decodeFileUri(rawUri);
                if (decoded) return decoded;
              }
            }
          } catch {}
        }
      }
    }
    return '';
  }

  function findAgentHandleSubmit(box) {
    if (!box) return null;
    const fk = Object.keys(box).find((k) => k.startsWith('__reactFiber$'));
    let fiber = fk ? box[fk] : null;
    for (let i = 0; i < 12 && fiber; i++) {
      const fn = fiber.memoizedProps?.handleSubmit;
      if (typeof fn === 'function') return fn;
      fiber = fiber.return;
    }
    return null;
  }

  function findSendButton(box) {
    return (
      box?.querySelector(
        '.agy-composer-footer button[data-testid="input-send-button"]:not(:disabled), ' +
        '.agy-composer-footer button[data-testid="send-button"]:not(:disabled), ' +
        '.agy-composer-footer button[aria-label="Send"]:not(:disabled), ' +
        '.agy-composer-footer button[aria-label="Send message"]:not(:disabled), ' +
        '.agy-composer-footer button[aria-label*="发送"]:not(:disabled)'
      ) || null
    );
  }

  function submitPromptIntoBox(box, promptText) {
    const prompt = String(promptText || '').trim();
    if (!box || !prompt) return false;
    const handleSubmit = findAgentHandleSubmit(box);
    if (handleSubmit) {
      try {
        const res = handleSubmit([{ chunk: { case: 'text', value: prompt } }], [], () => {});
        Promise.resolve(res).catch(() => {});
        return true;
      } catch {}
    }
    const editor = box.querySelector('[data-lexical-editor="true"]');
    if (!editor) return false;
    try {
      editor.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      document.execCommand('insertText', false, prompt);
    } catch {}
    trackTimer(() => {
      const btn = findSendButton(box);
      if (btn) btn.click();
    }, 60);
    return true;
  }

  function findActiveReviewChild(cid = getActiveRouteCid()) {
    const m = typeof window === 'object' ? window.__ag_last_metrics : null;
    if (!cid || !m || (m.cascadeId && m.cascadeId !== cid)) return null;
    const raw = Array.isArray(m?.stats?.children) ? m.stats.children : [];
    for (let i = raw.length - 1; i >= 0; i--) {
      const ch = raw[i];
      if (!ch || !ch.id || ch.running !== true || ch.killed) continue;
      const rawName = String(ch.agentName || ch.role || ch.title || '').trim();
      if (!/(?:^|[\s@_-])(?:opus|carbon|codex|review)(?:[\s_-]|$)/i.test(rawName)) continue;
      const hint = `${rawName} ${ch.modelName || ''} ${ch.model || ''}`;
      let model = getDefaultReviewerModel();
      if (/carbon|gemini/i.test(hint)) model = 'carbon';
      else if (/codex/i.test(hint)) model = 'codex';
      else if (/opus|claude/i.test(hint)) model = 'opus';
      const calls = Number(ch.calls || 0);
      const outTok = Number(ch.outTok || 0);
      const linkedOpen = Boolean(typeof isSubagentOpen === 'function' && isSubagentOpen(ch.id));
      const tipParts = [rawName || (model === 'carbon' ? 'review-carbon' : model === 'codex' ? 'codex_review' : 'review-opus')];
      if (calls > 0) tipParts.push(L(`${calls} 次调用`, `${calls} calls`));
      if (outTok > 0) {
        const tokText = fmtCompactTok(outTok);
        if (tokText) tipParts.push(`${tokText} tok`);
      }
      tipParts.push(
        linkedOpen
          ? L('点击收起审查侧栏', 'Click to close reviewer panel')
          : L('点击查看审查子代理进度', 'Click to view active reviewer')
      );
      return {
        id: ch.id,
        label: rawName,
        model,
        calls,
        outTok,
        linkedOpen,
        tip: tipParts.join(' · '),
      };
    }
    return null;
  }

  function kindLabel(kind) {
    switch (kind) {
      case 'debug':
        return L('连续报错排障', 'Debug Escalation');
      case 'risk':
        return L('高风险变更', 'High-Risk Diff');
      case 'stop':
        return L('收尾终审', 'Final Audit');
      case 'plan':
        return L('方案定型', 'Plan Review');
      default:
        return L('手动把关', 'On-Demand Check');
    }
  }

  function formatReason(rawReason) {
    const raw = String(rawReason || '').trim();
    if (!raw) return L('对当前工作区发起只读审查', 'Run a focused read-only review');
    if (!isZhUi()) return raw;
    const actMap = { merge: '合并', push: '推送', deploy: '部署' };
    let m = raw.match(/^Pre-(merge|push|deploy) high-risk changes \((.+)\)$/i);
    if (m) return `${actMap[m[1].toLowerCase()] || m[1]}前涉及高风险文件：${m[2]}`;
    m = raw.match(/^Pre-(merge|push|deploy) review \((\d+) files?, (\d+) lines?\)$/i);
    if (m) return `${actMap[m[1].toLowerCase()] || m[1]}前待审 · ${m[2]} 个文件，约 ${m[3]} 行`;
    m = raw.match(/^Plan artifact pending review before coding \((.+)\)$/i);
    if (m) return `方案文档待确认：${m[1]}`;
    m = raw.match(/^Substantial workspace diff \((\d+) files?, (\d+) lines?\)$/i);
    if (m) return `工作区较大改动 · ${m[1]} 个文件，约 ${m[2]} 行`;
    m = raw.match(/^High-risk file changes \((.+)\)$/i);
    if (m) return `涉及高风险文件：${m[1]}`;
    m = raw.match(/^Consecutive command failures \((\d+)\)$/i);
    if (m) return `命令连续失败 ${m[1]} 次`;
    if (/^Plan finalized via exit_plan_mode$/i.test(raw)) return '执行计划已定型';
    m = raw.match(/^Plan artifact updated \((.+)\)$/i);
    if (m) return `方案文档已更新：${m[1]}`;
    if (/^Plan artifact ready for review$/i.test(raw)) return '方案已就绪';
    return raw;
  }

  function computeLivePoolState(
    modelKey,
    quotaState = getCachedEntry(getActiveRouteCid())?.data?.quotaState || lastQuotaState || null,
    prop = null
  ) {
    const key = normalizeReviewerModel(modelKey, 'opus');
    const spec = REVIEWER_META[key];
    if (key === 'codex') {
      return { spec, fiveHourPct: null, weeklyPct: null, quotaBlocked: false, quotaText: 'Codex CLI' };
    }
    const prefs = studioPrefs?.get?.() || {};
    const min5h = Number(prefs.opusGateMinQuota5hPct ?? 20);
    const minWeekly = Number(prefs.opusGateMinQuotaWeeklyPct ?? 15);
    const livePool = quotaState?.[spec.pool] || null;
    const live5h = livePool?.fiveHourRemainingPct ?? null;
    const liveWeekly = livePool?.weeklyRemainingPct ?? null;
    const fallback5h =
      spec.pool === 'gemini'
        ? (prop?.quotaPool === 'gemini' ? prop?.pool5hPct : null) ?? prop?.gemini5hPct ?? null
        : (prop?.quotaPool === 'claude' || !prop?.quotaPool ? prop?.pool5hPct : null) ?? prop?.claude5hPct ?? null;
    const fallbackWeekly =
      spec.pool === 'gemini'
        ? (prop?.quotaPool === 'gemini' ? prop?.poolWeeklyPct : null) ?? prop?.geminiWeeklyPct ?? null
        : (prop?.quotaPool === 'claude' || !prop?.quotaPool ? prop?.poolWeeklyPct : null) ?? prop?.claudeWeeklyPct ?? null;
    const hasLivePool = live5h !== null || liveWeekly !== null;
    const fiveHourPct = live5h ?? fallback5h;
    const weeklyPct = liveWeekly ?? fallbackWeekly;
    const samePoolAsProp = prop?.quotaPool ? prop.quotaPool === spec.pool : spec.pool === 'claude';
    const quotaBlocked = hasLivePool
      ? (fiveHourPct !== null && fiveHourPct < min5h) || (weeklyPct !== null && weeklyPct < minWeekly)
      : fiveHourPct !== null || weeklyPct !== null
        ? (fiveHourPct !== null && fiveHourPct < min5h) || (weeklyPct !== null && weeklyPct < minWeekly)
        : samePoolAsProp
          ? Boolean(prop?.quotaBlocked)
          : false;
    const parts = [];
    if (fiveHourPct !== null && fiveHourPct !== undefined) parts.push(`5h ${Math.round(fiveHourPct)}%`);
    if (weeklyPct !== null && weeklyPct !== undefined) parts.push(`${L('周', 'Wk')} ${Math.round(weeklyPct)}%`);
    const quotaText = parts.length ? `${spec.poolLabel} ${parts.join(' · ')}` : spec.shortLabel;
    return { spec, fiveHourPct, weeklyPct, quotaBlocked, quotaText };
  }

  function dispatchDecisionStateChanged(action, cid = '') {
    if (typeof window !== 'object' || typeof window?.dispatchEvent !== 'function') return;
    try {
      window.dispatchEvent(
        new CustomEvent('agy:decision-state-changed', {
          detail: { source: 'opus-gate-pill', action, cid: cid || '' },
        })
      );
    } catch {}
  }

  function dismissCurrent(cid = getActiveRouteCid(), propArg = null) {
    const cacheKey = cacheKeyForCid(cid);
    const curEntry = statusByKey.get(cacheKey) || null;
    const prop = propArg || curEntry?.data?.proposal || null;
    if (!cid || !prop) return false;
    const key = proposalKey(cid, prop);
    const hadDismissed = Boolean(key && dismissedSet.has(key));
    if (key) {
      dismissedSet.add(key);
      persistDismissed();
    }
    const prevProposal = curEntry?.data?.proposal || null;
    if (curEntry?.data) {
      setBoundedStatus(cacheKey, { ...curEntry, data: { ...curEntry.data, proposal: null } });
    }
    if (typeof window.__agProjectCall === 'function') {
      const diffHash = typeof prop?.diffHash === 'string' ? prop.diffHash : '';
      const ts = Number(prop?.ts || prop?.createdAt || 0);
      Promise.resolve(
        window.__agProjectCall(
          'dismissOpusGateProposal',
          {
            cascadeId: cid,
            diffHash,
            ts,
            strictCas: Boolean(diffHash || ts > 0),
          },
          3000
        )
      )
        .then((res) => {
          if (disposed) return;
          if (!res || !res.ok) {
            // Roll back local dismissal so pill and inbox do not drift when daemon RPC fails
            if (key && !hadDismissed) {
              dismissedSet.delete(key);
              persistDismissed();
            }
            const latestEntry = statusByKey.get(cacheKey);
            if (latestEntry?.data && !latestEntry.data.proposal && prevProposal) {
              setBoundedStatus(cacheKey, { ...latestEntry, data: { ...latestEntry.data, proposal: prevProposal } });
            }
            emitChange(true);
            fetchStatus(cid, { force: true });
            return;
          }
          if (res.matched === false && res.currentPresent) {
            // A newer proposal overwrote this slot between cache and click; refresh immediately
            fetchStatus(cid, { force: true });
          }
          dispatchDecisionStateChanged('dismiss-review', cid);
        })
        .catch(() => {
          if (disposed) return;
          if (key && !hadDismissed) {
            dismissedSet.delete(key);
            persistDismissed();
          }
          const latestEntry = statusByKey.get(cacheKey);
          if (latestEntry?.data && !latestEntry.data.proposal && prevProposal) {
            setBoundedStatus(cacheKey, { ...latestEntry, data: { ...latestEntry.data, proposal: prevProposal } });
          }
          emitChange(true);
          fetchStatus(cid, { force: true });
        });
    } else {
      dispatchDecisionStateChanged('dismiss-review', cid);
    }
    emitChange();
    return true;
  }

  async function runReview(kind = 'review', modelOverride = null) {
    const cid = getActiveRouteCid();
    const curProp = getCachedEntry(cid)?.data?.proposal || null;
    const box = getMainBox();
    if (!box || typeof window.__agProjectCall !== 'function') return false;
    const model = normalizeReviewerModel(modelOverride, getDefaultReviewerModel());
    const res = await window
      .__agProjectCall('buildOpusHandoffBrief', { cascadeId: cid, dirPath: resolveActiveDirPath(), kind: kind || curProp?.kind || 'review', model }, 6000)
      .catch(() => null);
    if (disposed || !res?.ok || !res.swarmPrompt) return false;
    const ok = submitPromptIntoBox(box, res.swarmPrompt);
    if (ok && cid) {
      if (curProp) dismissCurrent(cid, curProp);
      else dispatchDecisionStateChanged('run-review', cid);
    }
    return ok;
  }

  async function fetchBoostBrief(cid = getActiveRouteCid(), { force = false } = {}) {
    if (disposed || !cid || typeof window.__agProjectCall !== 'function') return null;
    const curProp = getCachedEntry(cid)?.data?.proposal || null;
    const cacheKey = `${cid}:${curProp?.diffHash || curProp?.ts || 0}`;
    if (!force && boostBriefCache.key === cacheKey && (boostBriefCache.loading || boostBriefCache.brief)) {
      return boostBriefCache;
    }
    boostBriefCache = { key: cacheKey, cid, brief: '', loading: true, error: '', ts: Date.now() };
    try {
      const res = await window.__agProjectCall(
        'buildBoostHandoffBrief',
        {
          cascadeId: cid,
          dirPath: resolveActiveDirPath(),
          errorSig: curProp?.errorSig || curProp?.lastErrorSig || '',
          errorSigCount: curProp?.errorSigCount || curProp?.consecutiveErrors || 0,
        },
        5000
      );
      if (disposed || boostBriefCache.key !== cacheKey) return null;
      if (res?.ok && res.brief) {
        boostBriefCache = { key: cacheKey, cid, brief: res.brief, loading: false, error: '', ts: Date.now() };
      } else {
        boostBriefCache = { key: cacheKey, cid, brief: '', loading: false, error: '', ts: Date.now() };
      }
    } catch {
      if (!disposed && boostBriefCache.key === cacheKey) {
        boostBriefCache = { key: cacheKey, cid, brief: '', loading: false, error: '', ts: Date.now() };
      }
    }
    if (!disposed) emitChange(true);
    return boostBriefCache;
  }

  async function runBoost(cidArg = getActiveRouteCid(), customBrief = '') {
    const cid = cidArg || getActiveRouteCid();
    const box = getMainBox();
    if (!cid || !box || !hasNativeBoostSlashCommand(box)) return false;
    const curProp = getCachedEntry(cid)?.data?.proposal || null;
    let brief = String(customBrief || '').trim();
    if (!brief) {
      const cacheKey = `${cid}:${curProp?.diffHash || curProp?.ts || 0}`;
      if (boostBriefCache.key === cacheKey && boostBriefCache.brief) {
        brief = boostBriefCache.brief;
      } else if (typeof window.__agProjectCall === 'function') {
        const res = await window
          .__agProjectCall('buildBoostHandoffBrief', { cascadeId: cid, dirPath: resolveActiveDirPath() }, 5000)
          .catch(() => null);
        if (disposed) return false;
        if (res?.ok && res.brief) brief = res.brief;
      }
    }
    if (!brief) {
      const sig = curProp?.errorSig || curProp?.lastErrorSig || curProp?.reason || 'persistent failure';
      brief = `Investigate and fix this persistent failure: ${sig}`;
    }
    const ok = dispatchNativeBoostSlash(box, brief);
    if (ok) {
      if (curProp) dismissCurrent(cid, curProp);
      else dispatchDecisionStateChanged('run-boost', cid);
    }
    return ok;
  }

  function openActiveReview(cid = getActiveRouteCid()) {
    const liveRev = findActiveReviewChild(cid);
    if (!liveRev) return false;
    if (typeof openSubagent === 'function') {
      openSubagent(liveRev.id, liveRev.label);
      return true;
    }
    return false;
  }

  function openManualMenu(kind = 'manual') {
    if (disposed) return;
    const cid = getActiveRouteCid();
    fetchStatus(cid || '', { force: false });
    if (typeof manualTriggerHandler === 'function') {
      manualTriggerHandler({ kind, section: 'review' });
    }
  }

  if (typeof window === 'object' && window) {
    window.__agyOpusGateTrigger = openManualMenu;
  }

  function fetchStatus(cid = '', { force = false } = {}) {
    if (disposed || typeof window.__agProjectCall !== 'function') return;
    const normCid = typeof cid === 'string' ? cid : '';
    const cacheKey = normCid || '__global__';
    const prev = statusByKey.get(cacheKey) || null;
    const now = Date.now();
    const ttl = normCid ? 4000 : 15000;
    if (!force && prev && (prev.inFlight || now - prev.ts < ttl)) return;
    if (prev?.inFlight && !force) return;

    const myGen = ++reqSeq;
    setBoundedStatus(cacheKey, {
      key: cacheKey,
      cid: normCid,
      ts: prev?.ts || 0,
      reqGen: myGen,
      inFlight: true,
      data: prev?.data || null,
    });
    Promise.resolve(window.__agProjectCall('getOpusGateStatus', { cascadeId: normCid }, 3000))
      .then((res) => {
        const cur = statusByKey.get(cacheKey);
        if (disposed || !cur || cur.reqGen !== myGen) return;
        if (res && res.ok) {
          if (res.quotaState) lastQuotaState = res.quotaState;
          setBoundedStatus(cacheKey, { ...cur, data: res, ts: Date.now() });
        }
      })
      .catch(() => {})
      .finally(() => {
        const cur = statusByKey.get(cacheKey);
        if (cur && cur.reqGen === myGen) {
          setBoundedStatus(cacheKey, { ...cur, inFlight: false });
        }
        if (!disposed) emitChange();
      });
  }

  function getSignal(cidArg = getActiveRouteCid(), plan = null) {
    const mode = getMode();
    const enabled = mode !== 'off';
    const cid = plan ? plan.cid : cidArg;
    const defaultModel = getDefaultReviewerModel();
    const entry = cid ? getCachedEntry(cid) : null;
    const quotaState = entry?.data?.quotaState || lastQuotaState;
    const box = plan ? plan.box : getMainBox();
    const boostAvailable = hasNativeBoostSlashCommand(box);
    if (!cid) {
      return {
        enabled,
        mode,
        cid: '',
        defaultModel,
        boostAvailable,
        activeReview: null,
        proposal: null,
        boostBrief: null,
        quotaState,
        computePoolState: (modelKey) => computeLivePoolState(modelKey, quotaState, null),
      };
    }

    const activeReview = findActiveReviewChild(cid);
    const running = plan ? plan.running : isComposerRunning();
    const busy =
      plan && plan.busy !== undefined
        ? Boolean(plan.busy || running)
        : isConversationBusy(cid, { isRunning: running });
    const editorEmpty = plan ? plan.editorEmpty : isEditorEmpty(box);
    const rawProp = entry?.data?.proposal || null;

    let proposal = null;
    if (enabled && !activeReview && !busy && editorEmpty && rawProp && !rawProp.dismissed) {
      const key = proposalKey(cid, rawProp);
      if (!dismissedSet.has(key)) {
        const live = computeLivePoolState(defaultModel, quotaState, rawProp);
        proposal = {
          ...rawProp,
          key,
          kindLabel: kindLabel(rawProp.kind),
          formattedReason: formatReason(rawProp.reason),
          quotaBlocked: live.quotaBlocked,
          quotaText: live.quotaText,
          model: defaultModel,
          tip: `${kindLabel(rawProp.kind)}: ${rawProp.reason || ''} · ${live.spec.shortLabel} · ${live.quotaText}`,
        };
      }
    }

    const briefKey = proposal ? `${cid}:${proposal.diffHash || proposal.ts || 0}` : '';
    const boostBrief = briefKey && boostBriefCache.key === briefKey ? boostBriefCache : null;

    return {
      enabled,
      mode,
      cid,
      defaultModel,
      boostAvailable,
      activeReview,
      proposal,
      boostBrief,
      quotaState,
      computePoolState: (modelKey) => computeLivePoolState(modelKey, quotaState, rawProp),
    };
  }

  const offStudioPrefs = studioPrefs?.subscribe?.(() => {
    if (disposed) return;
    emitChange();
  });

  function read(snapshot = null) {
    if (disposed) return null;
    const enabled = isEnabled();
    const cid = snapshot ? snapshot.cid : getActiveRouteCid();
    const box = snapshot ? snapshot.mainBox : getMainBox();
    const running = snapshot ? snapshot.isRunning : isComposerRunning();
    const busy = snapshot ? Boolean(snapshot.isBusy || running) : isConversationBusy(cid, { isRunning: running });
    const editorEmpty = cid ? isEditorEmpty(box) : true;
    return { enabled, cid, box, running, busy, editorEmpty };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;

    const { cid, running } = plan;
    const busy = plan.busy !== undefined ? Boolean(plan.busy || running) : isConversationBusy(cid, { isRunning: running });
    if (cid !== prevCid) {
      prevCid = cid;
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = 0;
      }
      // Fetch status even when mode is 'off' or on Home '/' so live dual-pool quota stays warm
      if (cid && !busy) fetchStatus(cid, { force: true });
      else if (!lastQuotaState) fetchStatus('', { force: false });
    } else if (prevBusy === true && !busy && cid) {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = 0;
        if (!disposed && !isConversationBusy(cid) && getActiveRouteCid() === cid) {
          fetchStatus(cid, { force: true });
        }
      }, 650);
    } else if (cid && !busy && !getCachedEntry(cid)?.data && !getCachedEntry(cid)?.inFlight) {
      fetchStatus(cid);
    } else if (!cid && !lastQuotaState && !statusByKey.get('__global__')?.inFlight) {
      fetchStatus('', { force: false });
    }

    prevBusy = busy;
    const nextSig = computeSignalSig(getSignal(cid, { ...plan, busy }));
    if (snapshot) {
      lastEmittedSignalSig = nextSig;
    } else {
      emitChange(false, nextSig);
    }
  }

  function sync() {
    if (disposed) return;
    write(null, read(null));
  }

  function setManualTriggerHandler(fn) {
    manualTriggerHandler = typeof fn === 'function' ? fn : null;
  }

  const onDecisionStateChanged = (ev) => {
    if (disposed) return;
    if (ev?.detail?.source === 'opus-gate-pill') return;
    const activeCid = getActiveRouteCid();
    const targetCid = typeof ev?.detail?.cid === 'string' ? ev.detail.cid.trim() : '';
    if (targetCid && activeCid && targetCid !== activeCid) return;
    const invalidateCid = targetCid || activeCid;
    if (invalidateCid) statusByKey.delete(cacheKeyForCid(invalidateCid));
    else statusByKey.clear();
    emitChange(true);
    if (activeCid && !isConversationBusy(activeCid)) fetchStatus(activeCid, { force: true });
  };
  if (typeof window === 'object' && typeof window?.addEventListener === 'function') {
    window.addEventListener('agy:decision-state-changed', onDecisionStateChanged);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    reqSeq += 1;
    statusByKey.clear();
    offStudioPrefs?.();
    if (typeof window === 'object' && typeof window?.removeEventListener === 'function') {
      window.removeEventListener('agy:decision-state-changed', onDecisionStateChanged);
    }
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = 0;
    }
    for (const id of fallbackTimers) clearTimeout(id);
    fallbackTimers.clear();
    if (typeof window === 'object' && window.__agyOpusGateTrigger === openManualMenu) {
      window.__agyOpusGateTrigger = null;
    }
  }

  return {
    topics: ['composer', 'route', 'prefs', 'metrics', 'subagent'],
    read,
    write,
    sync,
    dispose,
    getSignal,
    fetchStatus,
    fetchBoostBrief,
    runBoost,
    runReview,
    dismissProposal: dismissCurrent,
    openActiveReview,
    setManualTriggerHandler,
  };
}
