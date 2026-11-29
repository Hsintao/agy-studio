/**
 * AGY Studio v2.0 — Desktop Keyboard-First Global Decision & Landing Inbox (`#agy-decision-inbox`)
 *
 * Invariants:
 * - Single-observer `MagaKernel` citizen (zero standalone `MutationObserver`).
 * - Root host carries `data-maga-own="1"` and is registered in `OWN_HOST_IDS`.
 * - Pure DOM construction (`createElement` + `textContent`, zero unsafe HTML injection).
 * - Safe Host Red Line: NEVER blind-clicks hidden/virtualized approval buttons or crafts unverified
 *   approval wire writes; uses Jump-and-Act (`openConversation` / `openSubagent`) to mount native cards.
 * - Headless landing (`m`) enforces 40-char `expectedHeadSha` CAS, respects `recommendedMode`, and
 *   NEVER silently auto-retries on hook block or SHA mismatch.
 */
import { markOwn, setAttr } from '../core/dom.mjs';
import { getActiveRouteCid, isZhUi, L } from '../core/env.mjs';

export const DECISION_INBOX_ID = 'agy-decision-inbox';
export const INBOX_COUNT_EVENT = 'agy:autonomy-inbox-count';
export const OPEN_INBOX_EVENT = 'agy:open-decision-inbox';
export const DECISION_STATE_CHANGED_EVENT = 'agy:decision-state-changed';

const SHA40_RE = /^[0-9a-f]{40}$/i;
const BLOCKING_KINDS = new Set(['lock', 'approval', 'question']);
const DEFAULT_POLL_MS = 20_000;
const DEFAULT_LIVE_WATCH_MS = 3_000;
const RECEIPT_FRESH_MAX_MS = 60_000;

export function isMacPlatform(platformHint = '') {
  const raw =
    platformHint ||
    (typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent || '' : '');
  return /mac|darwin/i.test(String(raw));
}

export function getInboxShortcutLabel(platformHint = '') {
  return isMacPlatform(platformHint) ? '⌘J' : 'Ctrl+J';
}

export function isInboxToggleShortcut(ev, platformHint = '') {
  if (!ev || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey) return false;
  const key = String(ev.key || '').toLowerCase();
  if (key !== 'j') return false;
  if (isMacPlatform(platformHint)) {
    return Boolean(ev.metaKey && !ev.ctrlKey);
  }
  return Boolean(ev.ctrlKey && !ev.metaKey);
}

function isEditableTarget(target) {
  if (!target || target.nodeType !== 1) return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

const KIND_META = {
  lock: { tone: 'danger', icon: '🔒', zh: '锁确认', en: 'Lock Guard' },
  approval: { tone: 'warn', icon: '⏳', zh: '待审批', en: 'Approval' },
  question: { tone: 'blue', icon: '❓', zh: '待回复', en: 'Question' },
  swarm_alert: { tone: 'alert', icon: '⚡', zh: '协作告警', en: 'Swarm Alert' },
  review: { tone: 'review', icon: '✦', zh: '待审查', en: 'Review' },
  landable: { tone: 'ok', icon: '⎇', zh: '可合入', en: 'Landable' },
};

const VERIFICATION_BADGES = {
  passed: { tone: 'ok', icon: '✓', zh: '测试通过', en: 'Verified' },
  failed: { tone: 'danger', icon: '✕', zh: '测试失败', en: 'Failed' },
  unverified_after_edit: { tone: 'warn', icon: '⚠', zh: '改后未测', en: 'Unverified' },
  no_tests: { tone: 'neutral', icon: '○', zh: '无测试记录', en: 'No Tests' },
};

const FILTER_TABS = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'blocking', zh: '阻塞决策', en: 'Blocking' },
  { id: 'alerts', zh: '告警与审查', en: 'Alerts & Review' },
  { id: 'landable', zh: '可合入', en: 'Landable' },
];

function dom(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k === 'value') node.value = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function fmtRelTime(tsMs) {
  const ts = Number(tsMs || 0);
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return L(`${diffSec}秒前`, `${diffSec}s ago`);
  if (diffSec < 3600) return L(`${Math.floor(diffSec / 60)}分钟前`, `${Math.floor(diffSec / 60)}m ago`);
  if (diffSec < 86400) return L(`${Math.floor(diffSec / 3600)}小时前`, `${Math.floor(diffSec / 3600)}h ago`);
  return L(`${Math.floor(diffSec / 86400)}天前`, `${Math.floor(diffSec / 86400)}d ago`);
}

function defaultCommitMessage(rs, mode) {
  if (!rs?.branch) return '';
  const base = rs.baseBranch || 'main';
  return mode === 'squash'
    ? `feat: squash-merge ${rs.branch} into ${base}`
    : `Merge branch '${rs.branch}' into ${base}`;
}

function formatLandError(res) {
  const code = String(res?.error || 'land_failed');
  if (code === 'git_commit_blocked_by_hook') {
    return L(
      '主仓 pre-commit 钩子拦截了 Squash 提交（主仓已回滚）。请手动切换为 Merge (--no-ff) 并重新确认合入。',
      'Repository pre-commit hook blocked direct squash commit on main (safely rolled back). Switch to Merge (--no-ff) and confirm again.'
    );
  }
  if (code === 'head_sha_mismatch') {
    return L(
      '分支 HEAD 已发生变化，为防误合已中止。请刷新收件箱核对最新 SHA 后重试。',
      'Branch HEAD changed since receipt loaded; aborted safely. Refresh inbox and retry.'
    );
  }
  if (code === 'merge_conflict') {
    const files = Array.isArray(res?.conflictFiles) && res.conflictFiles.length
      ? `: ${res.conflictFiles.slice(0, 4).join(', ')}`
      : '';
    return L(`检测到合并冲突（主仓未改动）${files}`, `Merge conflict detected (main untouched)${files}`);
  }
  if (code === 'worktree_conversation_active') {
    return L(
      '该 Worktree 仍有对话或子代理正在运行中，为防误合半成品已阻止合入。请等待任务结束后重试。',
      'A conversation or subagent is still active in this worktree; wait for it to finish before landing.'
    );
  }
  if (code === 'active_state_check_failed') {
    return L(
      '无法校验该 Worktree 绑定对话的运行状态，为防误合已中止。请刷新收件箱后重试。',
      'Unable to verify bound conversation status; landing aborted safely. Refresh inbox and retry.'
    );
  }
  if (code === 'worktree_dirty') return L('Worktree 存在未提交改动，已中止合入。', 'Worktree has uncommitted changes.');
  if (code === 'main_worktree_dirty') return L('主工作区存在未提交改动，已阻止合入以保护主仓。', 'Primary checkout is dirty; landing blocked.');
  if (code === 'git_index_locked') return L('检测到 .git/index.lock，请确认无运行中 git 进程后重试。', 'Found .git/index.lock; confirm no git process is active and retry.');
  if (code === 'repo_landing_busy') return L('该仓库正在执行另一项合入操作，请稍后再试。', 'Another landing operation is active for this repo.');
  return res?.detail ? `${code}: ${res.detail}` : code;
}

function isLiveConversationActive(c) {
  if (!c || typeof c !== 'object') return false;
  const st = String(c.status || '').trim().toUpperCase();
  return (
    st === 'RUNNING' ||
    st === 'WAITING' ||
    Boolean(c.notFullyIdle) ||
    Number(c.backgroundTaskCount || 0) > 0 ||
    Boolean(c.hasRunningSubagents) ||
    Boolean(c.hasActiveChildren) ||
    (Array.isArray(c.waitingSteps) && c.waitingSteps.length > 0) ||
    (Array.isArray(c.waitingSubagents) && c.waitingSubagents.length > 0)
  );
}

function collectDefaultLiveConversations() {
  try {
    const tap = typeof window !== 'undefined' ? window.__agRemoteTap : null;
    if (!tap || typeof tap.listSummaries !== 'function') return undefined;
    const res = tap.listSummaries({ includeSubagents: true });
    if (!res?.ok || !Array.isArray(res.conversations)) return undefined;
    const raw = res.conversations;
    const ordered =
      raw.length > 200
        ? [...raw].sort((a, b) => {
            const actDiff = (isLiveConversationActive(b) ? 1 : 0) - (isLiveConversationActive(a) ? 1 : 0);
            if (actDiff !== 0) return actDiff;
            return Number(b?.lastModifiedTime || 0) - Number(a?.lastModifiedTime || 0);
          })
        : raw;
    return ordered.slice(0, 200).map((c) => ({
      id: c.id,
      title: c.title,
      summary: c.summary,
      status: c.status,
      lastModifiedTime: c.lastModifiedTime,
      parentConversationId: c.parentConversationId,
      notFullyIdle: Boolean(c.notFullyIdle),
      backgroundTaskCount: Number(c.backgroundTaskCount || 0),
      hasRunningSubagents: Boolean(c.hasRunningSubagents),
      hasActiveChildren: Boolean(c.hasActiveChildren),
      waitingSteps: Array.isArray(c.waitingSteps) ? c.waitingSteps : [],
      waitingSubagents: Array.isArray(c.waitingSubagents) ? c.waitingSubagents : [],
    }));
  } catch {
    return undefined;
  }
}

function computeLiveStateSig(list) {
  if (!Array.isArray(list)) return '__unready__';
  const parts = [];
  for (const c of list) {
    if (!c?.id) continue;
    if (!isLiveConversationActive(c)) continue;
    const st = String(c.status || 'IDLE').toUpperCase();
    const wLen = Array.isArray(c.waitingSteps) ? c.waitingSteps.length : 0;
    const wsLen = Array.isArray(c.waitingSubagents) ? c.waitingSubagents.length : 0;
    parts.push(
      `${c.id}:${st}:${c.notFullyIdle ? 1 : 0}:${Number(c.backgroundTaskCount || 0) > 0 ? 1 : 0}:${c.hasRunningSubagents ? 1 : 0}:${wLen}:${wsLen}`
    );
  }
  parts.sort();
  return parts.join('|');
}

function collectActiveConversationCidsFromList(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const parentByCid = new Map();
  for (const c of list) {
    if (c?.id && c?.parentConversationId) parentByCid.set(c.id, c.parentConversationId);
  }
  const active = new Set();
  for (const c of list) {
    if (!c?.id || !isLiveConversationActive(c)) continue;
    let cur = c.id;
    const visited = new Set();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      active.add(cur);
      cur = parentByCid.get(cur) || '';
    }
  }
  return Array.from(active);
}

export function createDecisionInboxRuntime({
  rpcCall,
  openConversation,
  openSubagent,
  openReceipt,
  openReviewMenu,
  showNotice,
  getLiveConversations,
  platform = '',
  pollIntervalMs = DEFAULT_POLL_MS,
  liveWatchIntervalMs = DEFAULT_LIVE_WATCH_MS,
  nowFn = () => Date.now(),
} = {}) {
  let disposed = false;
  let hostEl = null;
  let backdropEl = null;
  let reqSeq = 0;
  let lastLangZh = isZhUi();
  let lastEmittedCount = -1;
  let lastLiveStateSig = '';
  let pollTimer = 0;
  let liveWatchTimer = 0;
  let syncDebounceTimer = 0;
  let routeRetryTimer = 0;
  let deferredRenderTimer = 0;
  let pointerDownInInbox = false;
  let pointerDownInsideModal = false;
  let pendingSilentRender = false;
  let previousFocusEl = null;

  function readLiveConversations() {
    return typeof getLiveConversations === 'function' ? getLiveConversations() : collectDefaultLiveConversations();
  }

  function dispatchDecisionStateChanged(detail = {}) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    try {
      window.dispatchEvent(
        new CustomEvent(DECISION_STATE_CHANGED_EVENT, {
          detail: { source: 'decision-inbox', ...detail },
        })
      );
    } catch {}
  }

  const state = {
    open: false,
    loading: false,
    error: '',
    notice: '',
    noticeTone: 'ok',
    filter: 'all', // all | blocking | alerts | landable
    items: [],
    counts: { total: 0, lock: 0, approval: 0, question: 0, swarm_alert: 0, review: 0, landable: 0, blocking: 0 },
    generatedAt: 0,
    gitScannedAt: 0,
    selectedId: '',
    landConfirmOpen: false,
    landTarget: null,
    landMode: 'merge',
    commitMessage: '',
    deleteBranch: true,
    landing: false,
    landError: '',
    landErrorCode: '',
    landRecommendedMode: '',
  };

  const shortcutLabel = getInboxShortcutLabel(platform);

  const callRpc = (action, payload, timeoutMs = 15_000) => {
    const fn = typeof rpcCall === 'function' ? rpcCall : typeof window !== 'undefined' ? window.__agProjectCall : null;
    if (typeof fn !== 'function') {
      return Promise.resolve({ ok: false, error: 'daemon_rpc_unavailable' });
    }
    return Promise.resolve(fn(action, payload, timeoutMs));
  };

  const notifyUser = (msg) => {
    if (!msg) return;
    if (typeof showNotice === 'function') {
      try {
        showNotice(msg);
        return;
      } catch {}
    }
    try {
      window.__agClaudeUxBridge?.showProjectsFloatingNotice?.(msg);
    } catch {}
  };

  const navigateToConversation = (cid) => {
    if (!cid) return false;
    if (typeof openConversation === 'function') {
      try {
        openConversation(cid);
        return true;
      } catch {}
    }
    if (typeof window !== 'undefined' && typeof window.__agClaudeUxBridge?.openConversationFromProject === 'function') {
      try {
        window.__agClaudeUxBridge.openConversationFromProject(cid);
        return true;
      } catch {}
    }
    if (typeof history === 'object' && typeof history.pushState === 'function') {
      history.pushState(null, '', `/c/${cid}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
      return true;
    }
    return false;
  };

  function clearRouteRetryTimer() {
    if (routeRetryTimer) {
      clearTimeout(routeRetryTimer);
      routeRetryTimer = 0;
    }
  }

  function emitInboxCount(count, blocking = 0) {
    const n = Math.max(0, Math.min(99, Math.floor(Number(count) || 0)));
    if (n === lastEmittedCount) return;
    lastEmittedCount = n;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent(INBOX_COUNT_EVENT, { detail: { count: n, blocking } }));
      } catch {}
    }
  }

  function getFilteredItems() {
    if (state.filter === 'blocking') {
      return state.items.filter((it) => BLOCKING_KINDS.has(it.kind));
    }
    if (state.filter === 'alerts') {
      return state.items.filter((it) => it.kind === 'swarm_alert' || it.kind === 'review');
    }
    if (state.filter === 'landable') {
      return state.items.filter((it) => it.kind === 'landable');
    }
    return state.items;
  }

  function getSelectedItem() {
    const list = getFilteredItems();
    if (list.length === 0) return null;
    const matched = list.find((it) => it.id === state.selectedId);
    if (matched) return matched;
    state.selectedId = list[0].id;
    return list[0];
  }

  function resetLandConfirmForItem(item) {
    state.landConfirmOpen = false;
    state.landTarget = null;
    state.landing = false;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    const rs = item?.receiptSummary || null;
    state.landMode = rs?.recommendedMode === 'squash' ? 'squash' : 'merge';
    state.commitMessage = rs ? defaultCommitMessage(rs, state.landMode) : '';
    state.deleteBranch = true;
  }

  function selectByIndex(nextIdx) {
    const list = getFilteredItems();
    if (list.length === 0) {
      state.selectedId = '';
      return;
    }
    const clamped = Math.max(0, Math.min(list.length - 1, nextIdx));
    const nextItem = list[clamped];
    if (nextItem.id !== state.selectedId) {
      state.selectedId = nextItem.id;
      resetLandConfirmForItem(nextItem);
    }
    render();
    try {
      const row = hostEl?.querySelector?.('[data-agy-inbox-selected="true"]');
      row?.scrollIntoView?.({ block: 'nearest' });
    } catch {}
  }

  function moveSelection(delta) {
    const list = getFilteredItems();
    if (list.length === 0) return;
    const curIdx = list.findIndex((it) => it.id === state.selectedId);
    const base = curIdx >= 0 ? curIdx : 0;
    const next = (base + delta + list.length) % list.length;
    selectByIndex(next);
  }

  function ensureHost() {
    if (hostEl && hostEl.isConnected) return hostEl;
    const existing = document.getElementById(DECISION_INBOX_ID);
    if (existing) {
      hostEl = existing;
      markOwn(hostEl);
      return hostEl;
    }
    if (!document.body) return null;
    hostEl = document.createElement('div');
    hostEl.id = DECISION_INBOX_ID;
    hostEl.setAttribute('data-ag-i18n-ignore', '1');
    hostEl.setAttribute('data-open', 'false');
    markOwn(hostEl);
    document.body.appendChild(hostEl);
    return hostEl;
  }

  function computeInboxItemsSig(items, counts) {
    const c = counts || {};
    const head = `${c.total || 0}|${c.lock || 0}|${c.approval || 0}|${c.question || 0}|${c.swarm_alert || 0}|${c.review || 0}|${c.landable || 0}|${c.blocking || 0}`;
    if (!Array.isArray(items) || items.length === 0) return head;
    return `${head}::${items.map((it) => `${it.id}:${it.kind}:${it.title || ''}:${it.summary || ''}:${it.fingerprint || ''}:${it.receiptSummary?.headSha || ''}:${it.receiptSummary?.verificationState || ''}`).join('|')}`;
  }

  function clearDeferredRenderTimer() {
    if (deferredRenderTimer) {
      clearTimeout(deferredRenderTimer);
      deferredRenderTimer = 0;
    }
  }

  async function refresh({ force = false, silent = false, fastOnly = false } = {}) {
    if (disposed) return null;
    const seq = ++reqSeq;
    const prevItemsSig = computeInboxItemsSig(state.items, state.counts);
    const prevSelectedId = state.selectedId;
    if (!silent) {
      state.loading = true;
      state.error = '';
      if (state.open) render();
    }
    try {
      const liveConversations = readLiveConversations();
      lastLiveStateSig = computeLiveStateSig(liveConversations);
      const res = await callRpc(
        'getDecisionInbox',
        {
          force: Boolean(force),
          ...(fastOnly ? { fastOnly: true } : {}),
          ...(Array.isArray(liveConversations) ? { liveConversations } : {}),
        },
        15_000
      );
      if (disposed || seq !== reqSeq) return res;
      if (!res || !res.ok) {
        if (!silent) {
          state.error = String(res?.error || L('加载决策收件箱失败', 'Failed to load Decision Inbox'));
        }
      } else {
        state.items = Array.isArray(res.items) ? res.items : [];
        state.counts = res.counts || {
          total: state.items.length,
          lock: 0,
          approval: 0,
          question: 0,
          swarm_alert: 0,
          review: 0,
          landable: 0,
          blocking: 0,
        };
        state.generatedAt = Number(res.generatedAt || nowFn());
        state.gitScannedAt = Number(res.gitScannedAt || res.generatedAt || nowFn());
        state.error = '';
        emitInboxCount(state.counts.total, state.counts.blocking);

        if (!state.landConfirmOpen && !state.landing) {
          const list = getFilteredItems();
          if (!list.some((it) => it.id === state.selectedId)) {
            state.selectedId = list[0]?.id || '';
            resetLandConfirmForItem(list[0] || null);
          }
        }
      }
      return res;
    } catch (err) {
      if (disposed || seq !== reqSeq) return null;
      if (!silent) {
        state.error = String(err?.message || err || 'inbox_error');
      }
      return null;
    } finally {
      if (!disposed && seq === reqSeq) {
        state.loading = false;
        if (state.open) {
          const nextItemsSig = computeInboxItemsSig(state.items, state.counts);
          const changed = !silent || nextItemsSig !== prevItemsSig || state.selectedId !== prevSelectedId;
          if (changed) {
            if (silent && pointerDownInInbox) {
              pendingSilentRender = true;
            } else {
              render();
            }
          }
        }
      }
    }
  }

  function scheduleLiveWatch() {
    if (liveWatchTimer) {
      clearTimeout(liveWatchTimer);
      liveWatchTimer = 0;
    }
    if (disposed || !(liveWatchIntervalMs > 0)) return;
    const baseDelayMs =
      !state.open && liveWatchIntervalMs >= 1000 ? Math.max(liveWatchIntervalMs, 10_000) : liveWatchIntervalMs;
    const delayMs = lastLiveStateSig === '__unready__' ? Math.min(1500, baseDelayMs) : baseDelayMs;
    liveWatchTimer = setTimeout(() => {
      liveWatchTimer = 0;
      if (disposed) return;
      if ((typeof document !== 'undefined' && document.hidden) || state.landConfirmOpen || state.landing) {
        scheduleLiveWatch();
        return;
      }
      const nextSig = computeLiveStateSig(readLiveConversations());
      if (nextSig !== lastLiveStateSig && nextSig !== '__unready__') {
        lastLiveStateSig = nextSig;
        void refresh({ force: false, silent: true, fastOnly: true }).finally(() => {
          if (!disposed) scheduleLiveWatch();
        });
        return;
      }
      scheduleLiveWatch();
    }, delayMs);
    if (typeof liveWatchTimer.unref === 'function') liveWatchTimer.unref();
  }

  function schedulePoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = 0;
    }
    if (disposed || !(pollIntervalMs > 0)) return;
    pollTimer = setTimeout(() => {
      pollTimer = 0;
      if (disposed) return;
      if ((typeof document !== 'undefined' && document.hidden) || state.landConfirmOpen || state.landing) {
        schedulePoll();
        return;
      }
      void refresh({ force: false, silent: true }).finally(() => {
        if (!disposed) schedulePoll();
      });
    }, pollIntervalMs);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
  }

  function open({ filter = '' } = {}) {
    if (disposed || typeof document === 'undefined') return;
    if (filter && FILTER_TABS.some((t) => t.id === filter)) {
      state.filter = filter;
    }
    previousFocusEl = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    state.open = true;
    state.notice = '';
    state.landConfirmOpen = false;
    state.landTarget = null;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    ensureHost();
    render();
    scheduleLiveWatch();
    void refresh({ force: false, silent: false });
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    scheduleLiveWatch();
    state.landConfirmOpen = false;
    state.landTarget = null;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    pointerDownInInbox = false;
    pointerDownInsideModal = false;
    pendingSilentRender = false;
    clearDeferredRenderTimer();
    if (hostEl) {
      setAttr(hostEl, 'data-open', 'false');
      hostEl.textContent = '';
    }
    backdropEl = null;
    if (previousFocusEl && previousFocusEl.isConnected && typeof previousFocusEl.focus === 'function') {
      try {
        previousFocusEl.focus();
      } catch {}
    }
    previousFocusEl = null;
  }

  function toggle() {
    if (state.open) close();
    else open();
  }

  function jumpToItem(item) {
    if (!item) return;
    if (!item.cid) {
      if (item.kind === 'landable') {
        openLandConfirmForSelected();
      } else {
        openReceiptForItem(item);
      }
      return;
    }

    const isSubagent = Boolean(item.meta?.isSubagent && (item.meta?.rootCid || item.parentCid));
    const rootCid = isSubagent ? String(item.meta?.rootCid || item.parentCid) : '';
    close();
    clearRouteRetryTimer();

    if (isSubagent && rootCid) {
      navigateToConversation(rootCid);
      const startedAt = nowFn();
      const attemptOpenSub = () => {
        if (disposed) return;
        // Strict route match (P2-3): never open subagent against a previous conversation's footer
        const routeReady = getActiveRouteCid() === rootCid;
        const opener = typeof openSubagent === 'function' ? openSubagent : null;
        if (routeReady && opener) {
          let opened = false;
          try {
            opened = Boolean(opener(item.cid, { label: item.title }));
          } catch {
            opened = false;
          }
          if (opened) return;
        }
        if (nowFn() - startedAt < 1500) {
          routeRetryTimer = setTimeout(attemptOpenSub, 80);
        } else {
          notifyUser(
            L(
              `已跳转至主会话，请在底栏打开子代理「${item.title}」完成确认。`,
              `Navigated to parent chat; open subagent "${item.title}" in footer to act.`
            )
          );
        }
      };
      routeRetryTimer = setTimeout(attemptOpenSub, 60);
      return;
    }

    navigateToConversation(item.cid);
  }

  function openReceiptForItem(item) {
    if (!item) return;
    if (item.kind === 'review' && item.meta?.proposalKind) {
      const targetCid = item.cid;
      close();
      clearRouteRetryTimer();
      if (targetCid && getActiveRouteCid() !== targetCid) {
        navigateToConversation(targetCid);
        const startedAt = nowFn();
        const attemptOpenReview = () => {
          if (disposed) return;
          if (getActiveRouteCid() === targetCid) {
            openReviewMenu?.({ section: 'review' });
            return;
          }
          if (nowFn() - startedAt < 1500) {
            routeRetryTimer = setTimeout(attemptOpenReview, 80);
          } else {
            openReviewMenu?.({ section: 'review' });
          }
        };
        routeRetryTimer = setTimeout(attemptOpenReview, 60);
      } else {
        openReviewMenu?.({ section: 'review' });
      }
      return;
    }

    const params = {
      cid: item.cid || '',
      repoRoot: item.repoRoot || '',
      worktreePath: item.worktreePath || '',
      dirPath: item.repoRoot || '',
      title: item.title || '',
    };
    close();
    if (typeof openReceipt === 'function') {
      openReceipt(params);
    } else if (typeof window !== 'undefined' && typeof window.__agyReceiptDrawer?.open === 'function') {
      window.__agyReceiptDrawer.open(params);
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('agy:open-receipt', { detail: params }));
    }
  }

  function canInlineLandItem(item) {
    if (!item || item.kind !== 'landable') return false;
    const rs = item.receiptSummary;
    if (!rs || rs.canLand !== true) return false;
    if (!SHA40_RE.test(String(rs.headSha || ''))) return false;
    return true;
  }

  function openLandConfirmForSelected() {
    const item = getSelectedItem();
    if (!canInlineLandItem(item)) return;
    const rs = item.receiptSummary;
    // Measure receipt age from Git Layer scan timestamp (P2-1), not inbox assembly timestamp
    const scannedAt = Number(rs.scannedAt || state.gitScannedAt || state.generatedAt || 0);
    const ageMs = scannedAt > 0 ? nowFn() - scannedAt : 0;
    if (ageMs > RECEIPT_FRESH_MAX_MS) {
      state.notice = L('回执已超过 60 秒，正在自动刷新最新 SHA…', 'Receipt is over 60s old; refreshing latest SHA…');
      state.noticeTone = 'warn';
      render();
      void refresh({ force: true, silent: false });
      return;
    }
    // Pin immutable land target snapshot so background re-sorts can NEVER redirect landing (P1-2)
    state.landTarget = {
      id: item.id,
      cid: item.cid || '',
      repoRoot: item.repoRoot,
      worktreePath: item.worktreePath,
      branch: item.branch || rs.branch,
      baseBranch: rs.baseBranch || 'main',
      headSha: String(rs.headSha || '').trim(),
      headShortSha: String(rs.headShortSha || String(rs.headSha || '').slice(0, 7)),
      recommendedMode: rs.recommendedMode === 'squash' ? 'squash' : 'merge',
    };
    state.landConfirmOpen = true;
    state.landMode = state.landTarget.recommendedMode;
    state.commitMessage = defaultCommitMessage(state.landTarget, state.landMode);
    state.deleteBranch = true;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    render();
    try {
      hostEl?.querySelector?.('[data-agy-inbox-commit-msg]')?.focus?.();
    } catch {}
  }

  async function executeInlineLand() {
    const target = state.landTarget;
    if (!state.landConfirmOpen || !target || state.landing) return;
    const expectedHeadSha = String(target.headSha || '').trim();
    if (!SHA40_RE.test(expectedHeadSha)) {
      state.landError = L('缺少有效的 40 位 HEAD SHA，已拒绝合入。', 'Missing valid 40-char HEAD SHA; landing refused.');
      render();
      return;
    }

    state.landing = true;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    render();

    try {
      const activeConversationCids = collectActiveConversationCidsFromList(readLiveConversations());
      const res = await callRpc(
        'landWorktreeFromReceipt',
        {
          repoRoot: target.repoRoot,
          worktreePath: target.worktreePath,
          branch: target.branch,
          mode: state.landMode,
          commitMessage: state.commitMessage.trim(),
          deleteBranch: state.deleteBranch,
          removeWorktree: state.deleteBranch,
          cid: target.cid || '',
          expectedHeadSha,
          activeConversationCids,
        },
        130_000
      );
      if (disposed) return;
      if (!res || !res.ok) {
        state.landError = formatLandError(res);
        state.landErrorCode = String(res?.error || '');
        state.landRecommendedMode = String(res?.recommendedMode || '');
      } else {
        state.landConfirmOpen = false;
        state.landTarget = null;
        state.notice = L(
          `已合入 ${res.branch} → ${res.baseBranch} (${res.landedShortSha || ''})`,
          `Landed ${res.branch} → ${res.baseBranch} (${res.landedShortSha || ''})`
        );
        state.noticeTone = 'ok';
        try {
          window.dispatchEvent(new CustomEvent('agy:receipt-landed', { detail: res }));
        } catch {}
        dispatchDecisionStateChanged({ action: 'land', cid: target.cid || '' });
        await refresh({ force: true, silent: false });
      }
    } catch (err) {
      if (disposed) return;
      state.landError = String(err?.message || err || 'land_error');
    } finally {
      if (!disposed) {
        state.landing = false;
        if (state.open) render();
      }
    }
  }

  async function dismissSelectedItem(itemArg = null) {
    const item = itemArg || getSelectedItem();
    if (!item) return;
    if (BLOCKING_KINDS.has(item.kind)) {
      state.notice = L(
        '阻塞审批/锁确认项不可忽略，请按 Enter 跳转至对话处理。',
        'Blocking items cannot be dismissed; press Enter to Jump & Act.'
      );
      state.noticeTone = 'warn';
      render();
      return;
    }
    const res = await callRpc(
      'dismissInboxItem',
      {
        id: item.id,
        kind: item.kind,
        cid: item.cid || '',
        fingerprint: item.fingerprint || '',
        diffHash: item.meta?.proposalDiffHash || '',
        ts: Number(item.meta?.proposalTs || 0),
      },
      8000
    );
    if (disposed) return;
    if (res?.ok) {
      state.landConfirmOpen = false;
      state.notice = L('已忽略该条目', 'Item dismissed');
      state.noticeTone = 'ok';
      dispatchDecisionStateChanged({ action: 'dismiss', kind: item.kind, cid: item.cid || '' });
      await refresh({ force: false, silent: false, fastOnly: true });
    } else if (res?.error === 'proposal_updated') {
      state.notice = L('该审查建议刚刚已更新，已为你刷新最新内容', 'Review proposal was updated; refreshed latest state');
      state.noticeTone = 'warn';
      await refresh({ force: false, silent: false, fastOnly: true });
    } else {
      state.notice = String(res?.error || L('忽略失败', 'Dismiss failed'));
      state.noticeTone = 'danger';
      if (state.open) render();
    }
  }

  function renderDetailPane(item) {
    if (!item) {
      return dom(
        'div',
        { className: 'agy-inbox-detail-empty' },
        dom('div', { className: 'agy-inbox-empty-ico', text: '✓' }),
        dom('div', { className: 'agy-inbox-empty-title', text: L('当前没有待处理决策', 'All caught up') }),
        dom(
          'div',
          {
            className: 'agy-inbox-empty-sub',
            text: L(
              '跨对话审批、锁确认、协作碰撞与可合入 Worktree 都会在此统一汇总。',
              'Cross-chat approvals, lock guards, worktree collisions, and landable branches appear here.'
            ),
          }
        )
      );
    }

    const km = KIND_META[item.kind] || KIND_META.approval;
    const wrap = dom('div', { className: 'agy-inbox-detail' });

    // Header badge + metadata
    const metaBadges = [
      dom('span', { className: 'agy-inbox-pill', 'data-tone': km.tone, text: `${km.icon} ${L(km.zh, km.en)}` }),
    ];
    if (item.meta?.isSubagent) {
      metaBadges.push(
        dom('span', {
          className: 'agy-inbox-pill',
          'data-tone': 'review',
          text: L('子代理冒泡', 'Subagent Bubble-up'),
        })
      );
    }
    if (item.project) {
      metaBadges.push(dom('span', { className: 'agy-inbox-pill', 'data-tone': 'neutral', text: item.project }));
    }
    if (item.branch) {
      metaBadges.push(dom('span', { className: 'agy-inbox-pill is-mono', 'data-tone': 'info', text: `⎇ ${item.branch}` }));
    }

    wrap.appendChild(dom('div', { className: 'agy-inbox-detail-badges' }, ...metaBadges));
    wrap.appendChild(dom('div', { className: 'agy-inbox-detail-title', text: item.title || item.cid }));
    if (item.meta?.parentTitle) {
      wrap.appendChild(
        dom('div', {
          className: 'agy-inbox-detail-parent',
          text: `${L('父会话', 'Parent')}: ${item.meta.parentTitle}`,
        })
      );
    }
    if (item.summary) {
      wrap.appendChild(dom('div', { className: 'agy-inbox-detail-summary', text: item.summary }));
    }

    // Extra details per kind
    if (item.kind === 'swarm_alert' && Array.isArray(item.meta?.collisionFiles) && item.meta.collisionFiles.length > 0) {
      const box = dom('div', { className: 'agy-inbox-section' });
      box.appendChild(
        dom('div', {
          className: 'agy-inbox-sec-lbl',
          text: L(
            `重叠修改文件 (${item.meta.collisionFiles.length})`,
            `Overlapping Files (${item.meta.collisionFiles.length})`
          ),
        })
      );
      const ul = dom('ul', { className: 'agy-inbox-file-list' });
      for (const f of item.meta.collisionFiles.slice(0, 8)) {
        ul.appendChild(dom('li', { className: 'is-mono', text: f }));
      }
      box.appendChild(ul);
      wrap.appendChild(box);
    }

    if (item.receiptSummary) {
      const rs = item.receiptSummary;
      const vb = VERIFICATION_BADGES[rs.verificationState] || VERIFICATION_BADGES.no_tests;
      const card = dom('div', { className: 'agy-inbox-receipt-card' });
      card.appendChild(
        dom(
          'div',
          { className: 'agy-inbox-rcpt-top' },
          dom('span', { className: 'agy-inbox-pill', 'data-tone': vb.tone, text: `${vb.icon} ${L(vb.zh, vb.en)}` }),
          dom('span', { className: 'agy-inbox-mono-dim', text: `${rs.headShortSha} · ${rs.branch} → ${rs.baseBranch}` })
        )
      );
      card.appendChild(
        dom(
          'div',
          { className: 'agy-inbox-rcpt-stats' },
          dom('span', { text: L(`${rs.ahead} 领先`, `${rs.ahead} ahead`) }),
          dom('span', { text: L(`${rs.filesChanged} 文件`, `${rs.filesChanged} files`) }),
          dom('span', { className: 'is-add', text: `+${rs.added}` }),
          dom('span', { className: 'is-del', text: `-${rs.deleted}` }),
          rs.reviewStatus && rs.reviewStatus !== 'none'
            ? dom('span', { text: `Review: ${rs.reviewStatus}` })
            : null
        )
      );
      wrap.appendChild(card);
    }

    // Inline CAS Land Confirmation Box (strictly bound to pinned `state.landTarget`, P1-2)
    if (state.landConfirmOpen && state.landTarget) {
      const target = state.landTarget;
      const confirmBox = dom('div', { className: 'agy-inbox-land-box', 'data-agy-inbox-land-confirm': '1' });
      confirmBox.appendChild(
        dom('div', {
          className: 'agy-inbox-land-hdr',
          text: L(
            `无头合入确认 · ${target.branch} → ${target.baseBranch} (${target.headShortSha})`,
            `Confirm Headless Land · ${target.branch} → ${target.baseBranch} (${target.headShortSha})`
          ),
        })
      );

      const modeRow = dom('div', { className: 'agy-inbox-mode-row' });
      for (const modeKey of ['merge', 'squash']) {
        const active = state.landMode === modeKey;
        modeRow.appendChild(
          dom('button', {
            type: 'button',
            className: `agy-inbox-mode-btn${active ? ' is-active' : ''}`,
            'data-agy-inbox-land-mode': modeKey,
            disabled: state.landing,
            text: modeKey === 'merge' ? 'Merge (--no-ff)' : 'Squash',
            onClick: () => {
              state.landMode = modeKey;
              state.commitMessage = defaultCommitMessage(target, modeKey);
              state.landError = '';
              state.landErrorCode = '';
              render();
            },
          })
        );
      }
      confirmBox.appendChild(modeRow);

      const msgInput = dom('input', {
        type: 'text',
        className: 'agy-inbox-input',
        'data-agy-inbox-commit-msg': '1',
        value: state.commitMessage,
        disabled: state.landing,
        placeholder: L('提交信息（可选）', 'Commit message (optional)'),
        onInput: (e) => {
          state.commitMessage = e.target.value;
        },
      });
      confirmBox.appendChild(msgInput);

      const cleanRow = dom(
        'label',
        { className: 'agy-inbox-check' },
        dom('input', {
          type: 'checkbox',
          checked: state.deleteBranch,
          disabled: state.landing,
          onChange: (e) => {
            state.deleteBranch = Boolean(e.target.checked);
          },
        }),
        dom('span', { text: L('合入后清理 Worktree 与分支（不推送远端）', 'Clean worktree & branch after land (no git push)') })
      );
      confirmBox.appendChild(cleanRow);

      if (state.landError) {
        const errWrap = dom('div', { className: 'agy-inbox-land-err' }, dom('div', { text: state.landError }));
        if (state.landErrorCode === 'git_commit_blocked_by_hook' && state.landRecommendedMode === 'merge' && state.landMode !== 'merge') {
          errWrap.appendChild(
            dom('button', {
              type: 'button',
              className: 'agy-inbox-btn is-ghost',
              'data-agy-inbox-switch-merge': '1',
              text: L('切换为 Merge (--no-ff) 后手动重确认', 'Switch to Merge (--no-ff) to confirm'),
              onClick: () => {
                state.landMode = 'merge';
                state.commitMessage = defaultCommitMessage(target, 'merge');
                state.landError = '';
                state.landErrorCode = '';
                state.landRecommendedMode = '';
                render();
              },
            })
          );
        }
        confirmBox.appendChild(errWrap);
      }

      const btnRow = dom(
        'div',
        { className: 'agy-inbox-btn-row' },
        dom('button', {
          type: 'button',
          className: 'agy-inbox-btn is-primary',
          'data-agy-inbox-confirm-land': '1',
          disabled: state.landing,
          text: state.landing
            ? L('正在合入…', 'Landing…')
            : L(`确认合入 (${state.landMode})`, `Confirm Land (${state.landMode})`),
          onClick: () => void executeInlineLand(),
        }),
        dom('button', {
          type: 'button',
          className: 'agy-inbox-btn is-ghost',
          disabled: state.landing,
          text: L('取消 (Esc)', 'Cancel (Esc)'),
          onClick: () => {
            state.landConfirmOpen = false;
            state.landTarget = null;
            state.landError = '';
            render();
          },
        })
      );
      confirmBox.appendChild(btnRow);
      wrap.appendChild(confirmBox);
    }

    // Action Bar
    const actRow = dom('div', { className: 'agy-inbox-actions' });
    if (item.cid) {
      actRow.appendChild(
        dom('button', {
          type: 'button',
          className: 'agy-inbox-btn is-primary',
          'data-agy-inbox-action': 'jump',
          text: BLOCKING_KINDS.has(item.kind)
            ? L('跳转并处理 (Enter / a)', 'Jump & Act (Enter / a)')
            : L('打开对话 (Enter)', 'Open Chat (Enter)'),
          onClick: () => jumpToItem(item),
        })
      );
    }
    if (canInlineLandItem(item) && !state.landConfirmOpen) {
      actRow.appendChild(
        dom('button', {
          type: 'button',
          className: 'agy-inbox-btn is-ok',
          'data-agy-inbox-action': 'land',
          text: L('一键合入 (m)', 'Land (m)'),
          onClick: () => openLandConfirmForSelected(),
        })
      );
    }
    if (item.kind === 'landable' || item.kind === 'review' || item.repoRoot) {
      actRow.appendChild(
        dom('button', {
          type: 'button',
          className: 'agy-inbox-btn is-ghost',
          'data-agy-inbox-action': 'receipt',
          text: item.kind === 'review' && item.meta?.proposalKind
            ? L('打开审查面板 (r)', 'Review Panel (r)')
            : L('查看交付回执 (r)', 'Evidence Receipt (r)'),
          onClick: () => openReceiptForItem(item),
        })
      );
    }
    if (!BLOCKING_KINDS.has(item.kind)) {
      actRow.appendChild(
        dom('button', {
          type: 'button',
          className: 'agy-inbox-btn is-ghost',
          'data-agy-inbox-action': 'dismiss',
          text: L('忽略 (d)', 'Dismiss (d)'),
          onClick: () => void dismissSelectedItem(item),
        })
      );
    }

    wrap.appendChild(actRow);
    return wrap;
  }

  function render() {
    if (disposed || typeof document === 'undefined') return;
    const host = ensureHost();
    if (!host) return;
    setAttr(host, 'data-open', state.open ? 'true' : 'false');
    if (!state.open) {
      host.textContent = '';
      backdropEl = null;
      return;
    }

    const prevListScroll = host.querySelector('.agy-inbox-list')?.scrollTop || 0;
    const prevDetailScroll = host.querySelector('.agy-inbox-detail')?.scrollTop || 0;

    const list = getFilteredItems();
    const selected = getSelectedItem();

    const filterRow = dom('div', { className: 'agy-inbox-filters', role: 'tablist' });
    for (const tab of FILTER_TABS) {
      const cnt =
        tab.id === 'all'
          ? state.counts.total
          : tab.id === 'blocking'
            ? state.counts.blocking
            : tab.id === 'alerts'
              ? state.counts.swarm_alert + state.counts.review
              : state.counts.landable;
      const active = state.filter === tab.id;
      filterRow.appendChild(
        dom('button', {
          type: 'button',
          role: 'tab',
          className: `agy-inbox-filter-btn${active ? ' is-active' : ''}`,
          'aria-selected': active ? 'true' : 'false',
          'data-agy-inbox-filter': tab.id,
          text: `${L(tab.zh, tab.en)} (${cnt})`,
          onClick: () => {
            state.filter = tab.id;
            const nextList = getFilteredItems();
            state.selectedId = nextList[0]?.id || '';
            resetLandConfirmForItem(nextList[0] || null);
            render();
          },
        })
      );
    }

    const listPane = dom('div', { className: 'agy-inbox-list', role: 'listbox' });
    if (state.loading && list.length === 0) {
      listPane.appendChild(dom('div', { className: 'agy-inbox-status-msg', text: L('正在聚合跨对话决策项…', 'Aggregating decisions…') }));
    } else if (state.error && list.length === 0) {
      listPane.appendChild(dom('div', { className: 'agy-inbox-status-msg is-err', text: state.error }));
    } else if (list.length === 0) {
      listPane.appendChild(dom('div', { className: 'agy-inbox-status-msg', text: L('当前筛选下无待办项', 'No items in this view') }));
    } else {
      for (let i = 0; i < list.length; i += 1) {
        const it = list[i];
        const km = KIND_META[it.kind] || KIND_META.approval;
        const isSel = selected?.id === it.id;
        const verBadge = it.receiptSummary
          ? VERIFICATION_BADGES[it.receiptSummary.verificationState] || VERIFICATION_BADGES.no_tests
          : null;
        const row = dom(
          'button',
          {
            type: 'button',
            role: 'option',
            className: `agy-inbox-row${isSel ? ' is-selected' : ''}`,
            'aria-selected': isSel ? 'true' : 'false',
            'data-agy-inbox-item': it.id,
            'data-agy-inbox-kind': it.kind,
            'data-agy-inbox-selected': isSel ? 'true' : 'false',
            onClick: () => selectByIndex(i),
            onDblclick: () => jumpToItem(it),
          },
          dom(
            'div',
            { className: 'agy-inbox-row-top' },
            dom('span', { className: 'agy-inbox-badge', 'data-tone': km.tone, text: `${km.icon} ${L(km.zh, km.en)}` }),
            dom('span', { className: 'agy-inbox-row-title', text: it.title || it.cid }),
            it.updatedAt ? dom('span', { className: 'agy-inbox-row-time', text: fmtRelTime(it.updatedAt) }) : null
          ),
          dom('div', { className: 'agy-inbox-row-sub', text: it.summary || '' }),
          dom(
            'div',
            { className: 'agy-inbox-row-meta' },
            it.meta?.isSubagent ? dom('span', { className: 'agy-inbox-tag is-sub', text: L('子代理', 'Subagent') }) : null,
            it.project ? dom('span', { className: 'agy-inbox-tag', text: it.project }) : null,
            it.branch ? dom('span', { className: 'agy-inbox-tag is-mono', text: `⎇ ${it.branch}` }) : null,
            verBadge
              ? dom('span', { className: 'agy-inbox-tag', 'data-tone': verBadge.tone, text: `${verBadge.icon} ${L(verBadge.zh, verBadge.en)}` })
              : null
          )
        );
        listPane.appendChild(row);
      }
    }

    const noticeBanner = state.notice
      ? dom('div', { className: 'agy-inbox-notice', 'data-tone': state.noticeTone, text: state.notice })
      : null;

    const modal = dom(
      'div',
      {
        className: 'agy-inbox-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': L('决策与合入收件箱', 'Decision & Landing Inbox'),
        onClick: (e) => e.stopPropagation(),
      },
      dom(
        'div',
        { className: 'agy-inbox-hdr' },
        dom(
          'div',
          { className: 'agy-inbox-hdr-l' },
          dom('span', { className: 'agy-inbox-title', text: L('决策与合入收件箱', 'Decision & Landing Inbox') }),
          dom('span', { className: 'agy-inbox-kbd-chip', text: shortcutLabel })
        ),
        dom(
          'div',
          { className: 'agy-inbox-hdr-r' },
          dom('button', {
            type: 'button',
            className: 'agy-inbox-icon-btn',
            title: L('刷新队列', 'Refresh inbox'),
            'aria-label': L('刷新队列', 'Refresh inbox'),
            disabled: state.loading || state.landing,
            text: '↻',
            onClick: () => void refresh({ force: true, silent: false }),
          }),
          dom('button', {
            type: 'button',
            className: 'agy-inbox-icon-btn',
            title: L('关闭 (Esc)', 'Close (Esc)'),
            'aria-label': L('关闭', 'Close'),
            text: '✕',
            onClick: () => close(),
          })
        )
      ),
      filterRow,
      noticeBanner,
      dom('div', { className: 'agy-inbox-body' }, listPane, renderDetailPane(selected)),
      dom(
        'div',
        { className: 'agy-inbox-foot' },
        dom('span', {
          className: 'agy-inbox-hint',
          text: L(
            'j/k 或 ↑/↓ 切项 · Enter/a 跳转处理 · r 回执/审查 · m 合入 · d 忽略 · Esc 关闭',
            'j/k or ↑/↓ navigate · Enter/a jump & act · r receipt/review · m land · d dismiss · Esc close'
          ),
        })
      )
    );

    if (!backdropEl || backdropEl.parentElement !== host) {
      backdropEl = dom('div', {
        className: 'agy-inbox-backdrop',
        onMousedown: (ev) => {
          if (ev.button === 0) {
            pointerDownInInbox = true;
            pointerDownInsideModal = ev.target !== backdropEl;
          }
        },
        onClick: (ev) => {
          const startedInModal = pointerDownInsideModal;
          pointerDownInsideModal = false;
          if (!startedInModal && ev.target === backdropEl && !state.landing) close();
        },
      });
      host.replaceChildren(backdropEl);
    }
    backdropEl.replaceChildren(modal);

    if (prevListScroll > 0) {
      const nextList = backdropEl.querySelector('.agy-inbox-list');
      if (nextList) nextList.scrollTop = prevListScroll;
    }
    if (prevDetailScroll > 0) {
      const nextDetail = backdropEl.querySelector('.agy-inbox-detail');
      if (nextDetail) nextDetail.scrollTop = prevDetailScroll;
    }
  }

  function onKeyDown(ev) {
    if (disposed) return;
    if (ev.isComposing || ev.keyCode === 229) return;

    if (isInboxToggleShortcut(ev, platform)) {
      ev.preventDefault();
      ev.stopPropagation();
      toggle();
      return;
    }

    if (!state.open) return;

    const editing = isEditableTarget(ev.target);
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      if (state.landConfirmOpen && !state.landing) {
        state.landConfirmOpen = false;
        state.landTarget = null;
        state.landError = '';
        render();
      } else if (!state.landing) {
        close();
      }
      return;
    }

    if (editing) {
      if (state.landConfirmOpen && (ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        void executeInlineLand();
      }
      return;
    }

    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

    const key = String(ev.key || '');
    const lower = key.toLowerCase();

    if (key === 'ArrowDown' || lower === 'j') {
      ev.preventDefault();
      ev.stopPropagation();
      moveSelection(1);
      return;
    }
    if (key === 'ArrowUp' || lower === 'k') {
      ev.preventDefault();
      ev.stopPropagation();
      moveSelection(-1);
      return;
    }
    if (key === 'Enter' || lower === 'a') {
      ev.preventDefault();
      ev.stopPropagation();
      if (state.landConfirmOpen) {
        void executeInlineLand();
      } else {
        jumpToItem(getSelectedItem());
      }
      return;
    }
    if (lower === 'r') {
      ev.preventDefault();
      ev.stopPropagation();
      openReceiptForItem(getSelectedItem());
      return;
    }
    if (lower === 'm') {
      ev.preventDefault();
      ev.stopPropagation();
      openLandConfirmForSelected();
      return;
    }
    if (lower === 'd') {
      ev.preventDefault();
      ev.stopPropagation();
      void dismissSelectedItem();
    }
  }

  const onOpenEvent = (ev) => {
    open(ev?.detail && typeof ev.detail === 'object' ? ev.detail : {});
  };
  const onDecisionStateChanged = (ev) => {
    if (disposed || ev?.detail?.source === 'decision-inbox') return;
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      syncDebounceTimer = 0;
      if (!disposed && !state.landConfirmOpen && !state.landing) {
        void refresh({ force: false, silent: true, fastOnly: true });
      }
    }, 120);
    if (typeof syncDebounceTimer.unref === 'function') syncDebounceTimer.unref();
  };
  const onReceiptLanded = () => {
    if (!disposed) void refresh({ force: true, silent: !state.open });
  };
  const onWindowFocus = () => {
    if (!disposed && !state.landConfirmOpen && !state.landing) {
      void refresh({ force: false, silent: true });
    }
  };
  const onWindowPointerRelease = (ev) => {
    if (ev?.type === 'blur') pointerDownInsideModal = false;
    if (!pointerDownInInbox) return;
    pointerDownInInbox = false;
    if (pendingSilentRender && state.open && !disposed) {
      pendingSilentRender = false;
      clearDeferredRenderTimer();
      deferredRenderTimer = setTimeout(() => {
        deferredRenderTimer = 0;
        if (!disposed && state.open && !pointerDownInInbox) render();
      }, 0);
    }
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', onKeyDown, true);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(OPEN_INBOX_EVENT, onOpenEvent);
    window.addEventListener(DECISION_STATE_CHANGED_EVENT, onDecisionStateChanged);
    window.addEventListener('agy:receipt-landed', onReceiptLanded);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('mouseup', onWindowPointerRelease, true);
    window.addEventListener('blur', onWindowPointerRelease);
  }

  const publicApi = {
    open,
    close,
    toggle,
    refresh,
    isOpen: () => state.open,
    getCount: () => state.counts.total,
    getState: () => ({ ...state, items: [...state.items] }),
  };

  if (typeof window !== 'undefined') {
    window.__agyDecisionInbox = publicApi;
  }

  return {
    topics: ['route'],
    mount() {
      if (disposed) return;
      void refresh({ force: false, silent: true });
      schedulePoll();
      scheduleLiveWatch();
    },
    write() {
      if (disposed) return;
      const zhNow = isZhUi();
      if (zhNow !== lastLangZh) {
        lastLangZh = zhNow;
        if (state.open) render();
      }
    },
    open,
    close,
    toggle,
    refresh,
    isOpen: () => state.open,
    getCount: () => state.counts.total,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = 0;
      }
      if (liveWatchTimer) {
        clearTimeout(liveWatchTimer);
        liveWatchTimer = 0;
      }
      if (syncDebounceTimer) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = 0;
      }
      clearRouteRetryTimer();
      clearDeferredRenderTimer();
      pointerDownInInbox = false;
      pointerDownInsideModal = false;
      pendingSilentRender = false;
      backdropEl = null;
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('keydown', onKeyDown, true);
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(OPEN_INBOX_EVENT, onOpenEvent);
        window.removeEventListener(DECISION_STATE_CHANGED_EVENT, onDecisionStateChanged);
        window.removeEventListener('agy:receipt-landed', onReceiptLanded);
        window.removeEventListener('focus', onWindowFocus);
        window.removeEventListener('mouseup', onWindowPointerRelease, true);
        window.removeEventListener('blur', onWindowPointerRelease);
      }
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
      }
      if (typeof window !== 'undefined' && window.__agyDecisionInbox === publicApi) {
        window.__agyDecisionInbox = null;
      }
    },
  };
}
