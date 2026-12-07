/**
 * AGY Studio Remote PWA — Read-Only Decision & Landing Inbox View
 * Strict invariants:
 * - Zero unsafe HTML injection (`createElement` + `textContent` only via `el()`).
 * - Zero inline `style=""` attributes (pure CSSOM classes & data attributes).
 * - Strict Invariant I11: NEVER exposes worktree landing/merge writes on Remote;
 *   only allows jumping to conversations (existing CAS `convo.approve`) or opening Evidence Receipts.
 */
import { clearNode, el, formatRelativeTime } from './ui-helpers.mjs';

const BLOCKING_KINDS = new Set(['lock', 'approval', 'question']);
const INBOX_DISMISSED_STORAGE_KEY = 'maga.remote.inboxDismissed.v1';
const MAX_STORED_DISMISSALS = 200;

export function isInboxItemDismissible(item) {
  return Boolean(item && typeof item.id === 'string' && item.id.trim() && !BLOCKING_KINDS.has(item.kind));
}

export function computeRemoteInboxItemFingerprint(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.kind === 'landable') {
    const rs = item.receiptSummary && typeof item.receiptSummary === 'object' ? item.receiptSummary : {};
    return `${rs.headShortSha || ''}|${Number(rs.ahead || 0)}|${Number(rs.dirtyCount || 0)}|${Number(item.updatedAt || 0)}`;
  }
  if (item.kind === 'swarm_alert' && item.meta?.alertType === 'collision') {
    const files = Array.isArray(item.meta?.collisionFiles)
      ? item.meta.collisionFiles.slice().sort().join(',')
      : '';
    return `${files}|${String(item.meta?.collisionMode || '')}`;
  }
  return `${Number(item.updatedAt || 0)}|${String(item.summary || '').slice(0, 120)}`;
}

export function loadRemoteInboxDismissals() {
  try {
    const raw = globalThis?.localStorage?.getItem(INBOX_DISMISSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const entries = parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object'
      ? parsed.entries
      : {};
    const out = {};
    for (const [id, rec] of Object.entries(entries)) {
      if (!id || !rec || typeof rec !== 'object') continue;
      out[id] = {
        fp: typeof rec.fp === 'string' ? rec.fp : '',
        at: Number(rec.at || 0),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function saveRemoteInboxDismissals(entries) {
  try {
    const pairs = Object.entries(entries || {})
      .filter(([id, rec]) => id && rec && typeof rec === 'object')
      .sort((a, b) => Number(b[1].at || 0) - Number(a[1].at || 0))
      .slice(0, MAX_STORED_DISMISSALS);
    const pruned = {};
    for (const [id, rec] of pairs) {
      pruned[id] = { fp: String(rec.fp || ''), at: Number(rec.at || 0) };
    }
    globalThis?.localStorage?.setItem(INBOX_DISMISSED_STORAGE_KEY, JSON.stringify({ v: 1, entries: pruned }));
    return true;
  } catch {
    return false;
  }
}

export function dismissRemoteInboxItem(item) {
  if (!isInboxItemDismissible(item)) return false;
  const entries = loadRemoteInboxDismissals();
  entries[item.id] = {
    fp: computeRemoteInboxItemFingerprint(item),
    at: Date.now(),
  };
  saveRemoteInboxDismissals(entries);
  return true;
}

export function restoreRemoteInboxDismissals(itemId = '') {
  try {
    const targetId = typeof itemId === 'string' ? itemId.trim() : '';
    if (targetId) {
      const entries = loadRemoteInboxDismissals();
      if (!(targetId in entries)) return false;
      delete entries[targetId];
      if (Object.keys(entries).length === 0) {
        globalThis?.localStorage?.removeItem(INBOX_DISMISSED_STORAGE_KEY);
      } else {
        saveRemoteInboxDismissals(entries);
      }
      return true;
    }
    globalThis?.localStorage?.removeItem(INBOX_DISMISSED_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function applyRemoteInboxDismissals(items, dismissedMap = null) {
  const list = Array.isArray(items) ? items : [];
  const map = dismissedMap && typeof dismissedMap === 'object' ? dismissedMap : loadRemoteInboxDismissals();
  const visibleItems = [];
  const dismissedItems = [];
  for (const item of list) {
    if (isInboxItemDismissible(item)) {
      const rec = map[item.id];
      if (rec && (!rec.fp || rec.fp === computeRemoteInboxItemFingerprint(item))) {
        dismissedItems.push(item);
        continue;
      }
    }
    visibleItems.push(item);
  }
  return { visibleItems, dismissedItems, dismissedCount: dismissedItems.length };
}

const KIND_META = {
  lock: { tone: 'danger', icon: '🔒', label: '锁确认' },
  approval: { tone: 'warn', icon: '⏳', label: '待审批' },
  question: { tone: 'info', icon: '❓', label: '待回复' },
  swarm_alert: { tone: 'alert', icon: '⚡', label: '协作告警' },
  review: { tone: 'review', icon: '✦', label: '待审查' },
  landable: { tone: 'ok', icon: '⎇', label: '可合入' },
};

const VERIFICATION_META = {
  passed: { tone: 'ok', label: '✓ 测试通过' },
  failed: { tone: 'danger', label: '✕ 测试失败' },
  unverified_after_edit: { tone: 'warn', label: '⚠ 改后未测' },
  no_tests: { tone: 'neutral', label: '○ 无测试记录' },
};

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'blocking', label: '阻塞决策' },
  { id: 'alerts', label: '告警与审查' },
  { id: 'landable', label: '可合入回执' },
  { id: 'dismissed', label: '已隐藏' },
];

export function computeRemoteInboxBadgeCount(inboxData, fallbackPendingCount = 0, dismissedMap = null) {
  if (inboxData?.ok && Array.isArray(inboxData.items)) {
    const { visibleItems } = applyRemoteInboxDismissals(inboxData.items, dismissedMap);
    return Math.max(0, Math.min(99, visibleItems.length));
  }
  const fromServer = Number(inboxData?.counts?.total);
  if (Number.isFinite(fromServer) && inboxData?.ok) {
    return Math.max(0, Math.min(99, Math.floor(fromServer)));
  }
  const fb = Number(fallbackPendingCount || 0);
  return Number.isFinite(fb) && fb > 0 ? Math.min(99, Math.floor(fb)) : 0;
}

function mapFallbackPendingToItems(fallbackPending = []) {
  if (!Array.isArray(fallbackPending) || fallbackPending.length === 0) return [];
  return fallbackPending.map((p, idx) => ({
    schema: 1,
    id: `approval:${p.cascadeId || 'chat'}:${p.waitingStepHash || idx}`,
    kind: p.interactionCase === 'askQuestion' ? 'question' : 'approval',
    priority: p.interactionCase === 'askQuestion' ? 85 : 90,
    cid: String(p.cascadeId || ''),
    parentCid: p.parentId ? String(p.parentId) : '',
    title: String(p.title || p.cascadeId || '会话'),
    project: '',
    repoRoot: '',
    worktreePath: '',
    branch: '',
    summary: String(p.commandLine || p.action || p.interactionCase || '等待确认'),
    receiptSummary: null,
    updatedAt: 0,
    actions: [{ id: 'jump', label: '跳转审批' }],
    meta: {
      isSubagent: Boolean(p.parentTitle),
      ...(p.parentTitle ? { parentTitle: String(p.parentTitle) } : {}),
      ...(p.toolName ? { toolName: String(p.toolName) } : {}),
    },
  }));
}

function filterInboxItems(items, activeFilter) {
  if (activeFilter === 'blocking') return items.filter((it) => BLOCKING_KINDS.has(it.kind));
  if (activeFilter === 'alerts') return items.filter((it) => it.kind === 'swarm_alert' || it.kind === 'review');
  if (activeFilter === 'landable') return items.filter((it) => it.kind === 'landable');
  return items;
}

function renderInboxCard(
  item,
  { onJumpToConversation, onOpenReceipt, onDismissItem, onRestoreDismissed, isDismissed = false }
) {
  const km = KIND_META[item.kind] || KIND_META.approval;
  const headerChildren = [
    el('span', { className: 'rc-inbox-kind-pill', 'data-tone': km.tone, text: `${km.icon} ${km.label}` }),
  ];
  if (item.meta?.isSubagent) {
    headerChildren.push(el('span', { className: 'rc-inbox-tag', 'data-tone': 'review', text: '子代理冒泡' }));
  }
  if (item.kind === 'swarm_alert' && item.meta?.alertType === 'collision' && item.meta?.collisionMode) {
    const modeLabel =
      item.meta.collisionMode === 'merge_conflict'
        ? { tone: 'danger', text: '合并冲突' }
        : item.meta.collisionMode === 'mixed'
          ? { tone: 'danger', text: '并发编辑+冲突' }
          : { tone: 'warn', text: '并发编辑' };
    headerChildren.push(el('span', { className: 'rc-inbox-tag', 'data-tone': modeLabel.tone, text: modeLabel.text }));
  }
  if (item.project) {
    headerChildren.push(el('span', { className: 'rc-inbox-tag', text: item.project }));
  }
  if (item.branch) {
    headerChildren.push(el('span', { className: 'rc-inbox-tag is-mono', 'data-tone': 'info', text: `⎇ ${item.branch}` }));
  }
  if (item.updatedAt) {
    headerChildren.push(
      el('span', { className: 'rc-inbox-time', text: formatRelativeTime(new Date(item.updatedAt).toISOString()) })
    );
  }

  const cardChildren = [
    el('div', { className: 'rc-inbox-card-top' }, ...headerChildren),
    el('div', { className: 'rc-inbox-card-title', text: item.title || item.cid || '未命名条目' }),
  ];

  if (item.meta?.parentTitle) {
    cardChildren.push(
      el('div', { className: 'rc-inbox-card-parent', text: `父会话：${item.meta.parentTitle}` })
    );
  }

  if (item.summary) {
    cardChildren.push(el('div', { className: 'rc-inbox-card-summary', text: item.summary }));
  }

  if (item.kind === 'swarm_alert' && Array.isArray(item.meta?.collisionFiles) && item.meta.collisionFiles.length > 0) {
    const filesRow = el(
      'div',
      { className: 'rc-inbox-files' },
      ...item.meta.collisionFiles.slice(0, 5).map((f) => el('span', { className: 'rc-inbox-file-chip is-mono', text: f }))
    );
    cardChildren.push(filesRow);
  }

  if (item.receiptSummary) {
    const rs = item.receiptSummary;
    const vm = VERIFICATION_META[rs.verificationState] || VERIFICATION_META.no_tests;
    cardChildren.push(
      el(
        'div',
        { className: 'rc-inbox-receipt-row' },
        el('span', { className: 'rc-inbox-tag', 'data-tone': vm.tone, text: vm.label }),
        el('span', { className: 'rc-inbox-mono-dim', text: `${rs.headShortSha || ''} · ${rs.ahead || 0} 领先` }),
        el('span', { className: 'rc-inbox-stat-add', text: `+${rs.added || 0}` }),
        el('span', { className: 'rc-inbox-stat-del', text: `-${rs.deleted || 0}` })
      )
    );
  }

  const actions = [];
  if (item.cid) {
    actions.push(
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm is-primary',
        'data-rc-inbox-action': 'jump',
        text: BLOCKING_KINDS.has(item.kind) ? '跳转审批 / 回复' : '打开会话',
        onClick: () => onJumpToConversation?.(item.cid, item.parentCid || ''),
      })
    );
  }
  if (item.cid && (item.kind === 'landable' || item.kind === 'review' || item.kind === 'swarm_alert')) {
    actions.push(
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm',
        'data-rc-inbox-action': 'receipt',
        text: '查看回执',
        onClick: () => onOpenReceipt?.(item.cid, item.meta?.projectId || ''),
      })
    );
  }
  if (isDismissed && typeof onRestoreDismissed === 'function') {
    actions.push(
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm rc-inbox-restore-btn',
        'data-rc-inbox-action': 'restore',
        title: '恢复显示到收件箱',
        text: '恢复显示',
        onClick: () => onRestoreDismissed(item),
      })
    );
  } else if (!isDismissed && isInboxItemDismissible(item) && typeof onDismissItem === 'function') {
    actions.push(
      el('button', {
        type: 'button',
        className: 'rc-btn is-sm rc-inbox-dismiss-btn',
        'data-rc-inbox-action': 'dismiss',
        title: '从收件箱移除（仅隐藏展示，不删除本机分支或文件；有新变化会自动重现）',
        text: '移除',
        onClick: () => onDismissItem(item),
      })
    );
  }
  if (item.kind === 'landable') {
    actions.push(
      el('span', {
        className: 'rc-inbox-readonly-hint',
        text: '仅 Antigravity 桌面客户端 (Ctrl+J / ⌘J) 可执行合入',
      })
    );
  }

  if (actions.length > 0) {
    cardChildren.push(el('div', { className: 'rc-inbox-card-actions' }, ...actions));
  }

  return el(
    'article',
    {
      className: 'rc-inbox-card',
      'data-inbox-kind': item.kind,
      'data-inbox-id': item.id,
      'data-inbox-dismissed': isDismissed ? 'true' : null,
    },
    ...cardChildren
  );
}

export function renderDecisionInboxView({
  containerEl,
  inboxData = null,
  fallbackPending = [],
  loading = false,
  error = '',
  activeFilter = 'all',
  isOverlay = false,
  dismissedMap = null,
  onSelectFilter = null,
  onRefresh = null,
  onJumpToConversation = null,
  onOpenReceipt = null,
  onDismissItem = null,
  onRestoreDismissed = null,
  onClose = null,
} = {}) {
  if (!containerEl) return;
  clearNode(containerEl);

  const rawItems = inboxData?.ok && Array.isArray(inboxData.items)
    ? inboxData.items
    : mapFallbackPendingToItems(fallbackPending);

  const { visibleItems: items, dismissedItems, dismissedCount } = applyRemoteInboxDismissals(rawItems, dismissedMap);

  const counts = {
    total: items.length,
    blocking: items.filter((i) => BLOCKING_KINDS.has(i.kind)).length,
    swarm_alert: items.filter((i) => i.kind === 'swarm_alert').length,
    review: items.filter((i) => i.kind === 'review').length,
    landable: items.filter((i) => i.kind === 'landable').length,
    dismissed: dismissedCount,
  };

  const isDismissedTab = activeFilter === 'dismissed';
  const filtered = isDismissedTab ? dismissedItems : filterInboxItems(items, activeFilter);

  const gitAgeText =
    inboxData?.ok && Number(inboxData.gitScannedAt) > 0
      ? `Git ${formatRelativeTime(inboxData.gitScannedAt)}`
      : '';
  const headerRight = [
    ...(gitAgeText
      ? [el('span', { className: 'rc-pill', 'data-tone': 'neutral', title: '最近一次只读 Git 扫描时间', text: gitAgeText })]
      : []),
    el('button', {
      type: 'button',
      className: 'rc-btn is-sm',
      disabled: loading ? 'true' : null,
      text: loading ? '刷新中…' : '↻ 刷新',
      onClick: () => onRefresh?.(),
    }),
  ];
  if (isOverlay && typeof onClose === 'function') {
    headerRight.push(
      el('button', {
        type: 'button',
        className: 'rc-icon-btn',
        'aria-label': '关闭收件箱',
        title: '关闭 (Esc)',
        text: '✕',
        onClick: () => onClose(),
      })
    );
  }

  const filterBar = el(
    'div',
    { className: 'rc-inbox-filters', role: 'tablist' },
    ...FILTERS.map((f) => {
      const cnt =
        f.id === 'all'
          ? counts.total || items.length
          : f.id === 'blocking'
            ? counts.blocking || 0
            : f.id === 'alerts'
              ? (counts.swarm_alert || 0) + (counts.review || 0)
              : f.id === 'dismissed'
                ? counts.dismissed || 0
                : counts.landable || 0;
      const active = activeFilter === f.id;
      return el('button', {
        type: 'button',
        role: 'tab',
        className: 'rc-chip is-compact',
        'aria-pressed': active ? 'true' : 'false',
        'aria-selected': active ? 'true' : 'false',
        'data-rc-inbox-filter': f.id,
        text: `${f.label} (${cnt})`,
        onClick: () => onSelectFilter?.(f.id),
      });
    })
  );

  const listWrap = el('div', { className: 'rc-inbox-list' });
  if (error) {
    listWrap.appendChild(el('div', { className: 'rc-inbox-status is-err', text: `加载失败：${error}` }));
  } else if (loading && filtered.length === 0) {
    listWrap.appendChild(el('div', { className: 'rc-inbox-status', text: '正在加载跨对话决策收件箱…' }));
  } else if (filtered.length === 0) {
    const emptyText = isDismissedTab
      ? '暂无已隐藏条目。'
      : activeFilter === 'all'
        ? '当前没有待处理决策或可合入回执。'
        : '当前分类下暂无条目。';
    listWrap.appendChild(
      el('div', { className: 'rc-empty rc-inbox-empty' }, el('div', { className: 'rc-inbox-empty-text', text: emptyText }))
    );
  } else {
    for (const item of filtered) {
      listWrap.appendChild(
        renderInboxCard(item, {
          onJumpToConversation,
          onOpenReceipt,
          onDismissItem,
          onRestoreDismissed,
          isDismissed: isDismissedTab,
        })
      );
    }
    if (isDismissedTab && dismissedCount > 1 && typeof onRestoreDismissed === 'function') {
      listWrap.appendChild(
        el(
          'div',
          { className: 'rc-inbox-dismissed-bar' },
          el('span', { className: 'rc-inbox-dismissed-text', text: `共隐藏 ${dismissedCount} 条` }),
          el('button', {
            type: 'button',
            className: 'rc-inbox-restore-btn',
            'data-rc-inbox-action': 'restore-all',
            text: '全部恢复',
            onClick: () => onRestoreDismissed(),
          })
        )
      );
    }
  }

  const panel = el(
    'section',
    {
      className: isOverlay ? 'rc-inbox-modal' : 'rc-inbox-inline',
      role: isOverlay ? 'dialog' : 'region',
      ...(isOverlay ? { 'aria-modal': 'true' } : {}),
      'aria-label': '决策与合入收件箱',
      onClick: isOverlay ? (ev) => ev.stopPropagation() : null,
    },
    el(
      'div',
      { className: 'rc-inbox-head' },
      el(
        'div',
        { className: 'rc-inbox-head-l' },
        el('strong', { className: 'rc-inbox-title', text: '决策收件箱' }),
        el('span', { className: 'rc-pill', 'data-tone': counts.blocking > 0 ? 'warn' : 'info', text: `${counts.total || items.length} 项` })
      ),
      el('div', { className: 'rc-inbox-head-r' }, ...headerRight)
    ),
    filterBar,
    listWrap
  );

  if (isOverlay) {
    containerEl.appendChild(
      el(
        'div',
        {
          className: 'rc-inbox-backdrop',
          onClick: () => onClose?.(),
        },
        panel
      )
    );
  } else {
    containerEl.appendChild(panel);
  }
}
