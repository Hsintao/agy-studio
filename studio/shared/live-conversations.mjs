/**
 * Shared Pure-JS helpers for evaluating active Antigravity conversations/subagents
 * across Decision Inbox, Evidence Receipt Drawer, and Worktree Fork & Race.
 *
 * Distinction:
 * - Returns `undefined` when live tap summaries are unavailable or fail (unverified).
 * - Returns `[]` when live tap summaries succeeded and confirmed zero active chats.
 */

export function isLiveConversationActive(c) {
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

export function collectActiveConversationCidsFromList(list) {
  if (!Array.isArray(list)) return undefined;
  if (list.length === 0) return [];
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

export function collectLiveActiveConversationCids(tapOverride = null) {
  try {
    const tap = tapOverride || (typeof window !== 'undefined' ? window.__agRemoteTap : null);
    if (!tap || typeof tap.listSummaries !== 'function') return undefined;
    const res = tap.listSummaries({ includeSubagents: true });
    if (!res?.ok || !Array.isArray(res.conversations)) return undefined;
    return collectActiveConversationCidsFromList(res.conversations);
  } catch {
    return undefined;
  }
}
