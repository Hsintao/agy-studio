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
];

export function computeRemoteInboxBadgeCount(inboxData, fallbackPendingCount = 0) {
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

function renderInboxCard(item, { onJumpToConversation, onOpenReceipt }) {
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
  onSelectFilter = null,
  onRefresh = null,
  onJumpToConversation = null,
  onOpenReceipt = null,
  onClose = null,
} = {}) {
  if (!containerEl) return;
  clearNode(containerEl);

  const items = inboxData?.ok && Array.isArray(inboxData.items)
    ? inboxData.items
    : mapFallbackPendingToItems(fallbackPending);

  const counts = inboxData?.ok && inboxData.counts
    ? inboxData.counts
    : {
        total: items.length,
        blocking: items.filter((i) => BLOCKING_KINDS.has(i.kind)).length,
        swarm_alert: 0,
        review: 0,
        landable: 0,
      };

  const filtered = filterInboxItems(items, activeFilter);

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
    listWrap.appendChild(
      el('div', {
        className: 'rc-empty',
        text: activeFilter === 'all' ? '当前没有待处理决策或可合入回执。' : '当前分类下暂无条目。',
      })
    );
  } else {
    for (const item of filtered) {
      listWrap.appendChild(renderInboxCard(item, { onJumpToConversation, onOpenReceipt }));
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
