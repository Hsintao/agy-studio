/**
 * Quiet collapsible Workspace Maintenance Digest card for Overview.
 * Zero-DOM default: renders nothing when disabled, snoozed, or empty.
 */
import { markOwn, setAttr, setLeafText } from '../core/dom.mjs';
import { isZhUi, L } from '../core/env.mjs';

export const CARD_ID = 'agy-ov-digest-card';
const STORAGE_KEY = 'agy_studio_ov_digest_ui_v1';
const CACHE_TTL_MS = 60_000;
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, className, text, attrs) {
  const node = tag === 'svg' || tag === 'path' ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  if (className) setAttr(node, 'class', className);
  if (text !== undefined) setLeafText(node, text);
  if (attrs) for (const [k, v] of Object.entries(attrs)) setAttr(node, k, v);
  return node;
}

function hasLearnCandidate(list) {
  return list.some((r) => {
    if (!r || typeof r !== 'object') return false;
    const total = Number(r.correctionPairCount || 0) + Number(r.structuralRotCount || 0);
    return total > 0 || (r.correctionPairCount === undefined && r.structuralRotCount === undefined && Boolean(r.repoRoot || r.projectId));
  });
}

const countOf = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);

function formatSummaryRows(d) {
  const stale = Array.isArray(d.staleChats) ? d.staleChats : [];
  const trees = Array.isArray(d.orphanWorktrees) ? d.orphanWorktrees : [];
  const rel = Array.isArray(d.releaseRadar) ? d.releaseRadar : [];
  const learn = Array.isArray(d.learnRadar) ? d.learnRadar : [];
  const bursts = Array.isArray(d.guardFriction?.recentBursts)
    ? d.guardFriction.recentBursts.reduce((s, b) => s + Number(b?.count || 1), 0)
    : Number(d.guardFriction?.recentBursts || 0);
  const friction = Number(d.guardFriction?.zombieCronDenies || 0) + bursts;
  const rows = [];
  if (stale.length > 0) {
    const preview = stale.slice(0, 2).map((c) => String(c?.title || c?.cid || '').trim()).filter(Boolean).join(' · ');
    const val = preview ? `${stale.length} (${preview.slice(0, 36)}${stale.length > 2 || preview.length > 36 ? '…' : ''})` : String(stale.length);
    rows.push([L('可归档过期对话', 'Stale / merged chats'), val]);
  }
  if (trees.length > 0) rows.push([L('可清理工作树', 'Clean orphan worktrees'), String(trees.length)]);
  const unreleased = rel.reduce((s, r) => s + Number(r?.unreleasedCount || 0), 0);
  const prs = rel.reduce((s, r) => s + countOf(r?.openPrs), 0);
  if (unreleased > 0 || prs > 0) {
    const val = unreleased > 0 && prs > 0 ? L(`${unreleased} 项待发 · ${prs} PR`, `${unreleased} unreleased · ${prs} PRs`)
      : prs > 0 ? L(`${prs} 个待审 PR`, `${prs} open PRs`)
      : L(`${unreleased} 项待发布`, `${unreleased} unreleased`);
    rows.push([L('待发版 / 开放 PR', 'Release & PR radar'), val]);
  }
  if (bursts > 0 || (friction > 0 && rows.length > 0)) {
    rows.push([L('护栏拦截摩擦', 'Guard friction'), String(friction)]);
  }
  const learnReady = hasLearnCandidate(learn);
  if (learnReady) {
    const pairs = learn.reduce((s, r) => s + Number(r?.correctionPairCount || 0), 0);
    const rots = learn.reduce((s, r) => s + Number(r?.structuralRotCount || 0), 0);
    const val = pairs > 0 && rots > 0 ? L(`${pairs} 提炼 · ${rots} 过期`, `${pairs} distill · ${rots} stale`)
      : pairs > 0 ? L(`${pairs} 处纠偏`, `${pairs} pairs`)
      : rots > 0 ? L(`${rots} 处过期引用`, `${rots} stale refs`) : String(learn.length);
    rows.push([L('规范待提炼 / 过期引用', 'Rule distill / stale refs'), val]);
  }
  return { rows, stale, learn, learnReady };
}

export function createOverviewDigestRuntime({ studioPrefs } = {}) {
  let disposed = false, cardEl = null, statusEl = null, digestData = null;
  let fetchInFlight = false, lastFetchTs = 0, lastIsZh = isZhUi(), lastRenderSig = '', statusText = '', busyAction = '';
  let open = (() => {
    try { const p = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); return typeof p.open === 'boolean' ? p.open : true; } catch { return true; }
  })();

  const isEnabled = () => studioPrefs?.get?.()?.maintenanceDigestEnabled !== false;
  const shouldShowCard = () => Boolean(isEnabled() && digestData && digestData.ok !== false && digestData.enabled !== false && !digestData.snoozed && Number(digestData.actionableCount || 0) > 0);
  const setStatus = (msg) => {
    statusText = String(msg || '');
    if (statusEl) { setLeafText(statusEl, statusText); statusEl.hidden = !statusText; }
  };
  const removeCardElement = () => {
    if (cardEl) { try { cardEl.remove(); } catch {} cardEl = null; }
    statusEl = null; lastRenderSig = ''; statusText = '';
  };
  const recentlyArchivedUntil = new Map();
  const pruneExpiredArchiveCache = (now = Date.now()) => {
    for (const [id, exp] of recentlyArchivedUntil) {
      if (exp <= now) recentlyArchivedUntil.delete(id);
    }
  };
  const pruneLocalStale = (doneIds) => {
    const now = Date.now();
    pruneExpiredArchiveCache(now);
    for (const id of Array.isArray(doneIds) ? doneIds : []) {
      if (id) recentlyArchivedUntil.set(id, now + CACHE_TTL_MS);
    }
    if (!recentlyArchivedUntil.size || !digestData || !Array.isArray(digestData.staleChats)) return 0;
    const before = digestData.staleChats.length;
    digestData.staleChats = digestData.staleChats.filter((c) => !recentlyArchivedUntil.has(c?.cid));
    const removed = before - digestData.staleChats.length;
    if (removed > 0 && typeof digestData.actionableCount === 'number') {
      digestData.actionableCount = Math.max(0, digestData.actionableCount - removed);
    }
    return removed;
  };

  function renderCard() {
    if (!cardEl || !shouldShowCard()) return;
    const { rows, stale, learnReady } = formatSummaryRows(digestData);
    const sig = `${lastIsZh ? 'zh' : 'en'}|${open ? 1 : 0}|${busyAction}|${digestData.actionableCount}|${rows.map(([k, v]) => `${k}:${v}`).join(';')}`;
    if (sig === lastRenderSig && cardEl.firstElementChild) { setStatus(statusText); return; }
    lastRenderSig = sig;

    const chev = el('svg', 'ag-ov-chev', undefined, { 'data-open': open ? 'true' : 'false', width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    chev.appendChild(el('path', '', undefined, { d: 'M4.5 2.5L8 6L4.5 9.5' }));
    const toggleBtn = el('button', 'ag-ov-hdr-toggle', undefined, { type: 'button', 'data-agy-digest-action': 'toggle', 'aria-expanded': open ? 'true' : 'false' });
    toggleBtn.appendChild(chev);
    toggleBtn.appendChild(el('span', '', L('工作区待办简报', 'Workspace Maintenance')));
    const hdr = el('div', 'ag-ov-card-hdr');
    hdr.appendChild(toggleBtn);
    hdr.appendChild(el('span', 'agy-digest-count ag-ov-tabular', String(digestData.actionableCount)));

    const nodes = [hdr];
    if (open) {
      const body = el('div', 'ag-ov-card-body agy-digest-body');
      if (rows.length > 0) {
        const list = el('div', 'agy-digest-rows');
        for (const [lbl, val] of rows) {
          const row = el('div', 'agy-digest-row');
          row.appendChild(el('span', 'agy-digest-lbl', lbl));
          row.appendChild(el('span', 'agy-digest-val ag-ov-tabular', val));
          list.appendChild(row);
        }
        body.appendChild(list);
      }
      statusEl = el('div', 'agy-digest-status ag-ov-muted', statusText);
      statusEl.hidden = !statusText;
      body.appendChild(statusEl);
      const actions = el('div', 'agy-digest-actions');
      const addBtn = (act, label, primary = false) => {
        const btn = el('button', primary ? 'agy-digest-btn is-primary' : 'agy-digest-btn', label, { type: 'button', 'data-agy-digest-action': act });
        btn.disabled = Boolean(busyAction);
        actions.appendChild(btn);
      };
      if (stale.length > 0) addBtn('archive', busyAction === 'archive' ? L('归档中…', 'Archiving…') : L('批量归档', 'Batch Archive'), true);
      if (learnReady) addBtn('distill', busyAction === 'distill' ? L('扫描中…', 'Scanning…') : L('提炼规范', 'Distill Rules'));
      addBtn('snooze', L('静默 7 天', 'Snooze 7d'));
      body.appendChild(actions);
      nodes.push(body);
    } else { statusEl = null; }
    cardEl.replaceChildren(...nodes);
  }

  async function runBusy(act, errText, fn) {
    if (busyAction || typeof window.__agProjectCall !== 'function') return;
    busyAction = act; setStatus(''); renderCard();
    try { await fn(); } catch { if (!disposed) setStatus(errText); } finally {
      busyAction = '';
      if (!disposed && cardEl) {
        if (!shouldShowCard()) sync();
        else renderCard();
      }
    }
  }

  async function handleAction(act) {
    if (act === 'toggle') { open = !open; try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ open })); } catch {} renderCard(); return; }
    if (act === 'snooze') {
      if (busyAction) return;
      digestData = { ...(digestData || {}), snoozed: true, snoozedUntilMs: Date.now() + 7 * 86_400_000 };
      lastFetchTs = Date.now();
      removeCardElement();
      if (typeof window.__agProjectCall === 'function') {
        Promise.resolve(window.__agProjectCall('snoozeMaintenanceDigest', { days: 7 }, 5000))
          .then((r) => { if (!disposed && r?.ok && r.snoozedUntilMs && digestData) digestData.snoozedUntilMs = r.snoozedUntilMs; }).catch(() => {});
      }
      return;
    }
    if (act === 'archive') {
      const getOpenCid = () =>
        String(window.__agClaudeUxBridge?.getActiveConversationId?.() || '').trim() ||
        (String(window.location?.pathname || '').match(/\/(?:c|conversation)\/([^/?#]+)/i)?.[1] || '');
      const activeCid = getOpenCid();
      const isActiveCid = (id) => {
        if (!id) return false;
        const cur = getOpenCid();
        return Boolean(id === activeCid || (cur && id === cur));
      };
      const excludeCids = activeCid ? [activeCid] : [];
      pruneExpiredArchiveCache();
      const cids = (Array.isArray(digestData?.staleChats) ? digestData.staleChats : [])
        .map((c) => c?.cid)
        .filter((id) => id && !isActiveCid(id) && !recentlyArchivedUntil.has(id));
      if (!cids.length) { setStatus(L('暂无可归档对话', 'No eligible chats to archive')); return; }

      const finishArchiveSuccess = async (archivedIds) => {
        pruneLocalStale(archivedIds);
        lastFetchTs = Date.now();
        setStatus(L(`已归档 ${archivedIds.length} 个对话`, `Archived ${archivedIds.length} chats`));
        const refreshed = await window.__agProjectCall('refreshMaintenanceDigest', { force: true }, 15000).catch(() => null);
        if (disposed) return;
        if (refreshed?.ok) {
          digestData = refreshed;
          pruneLocalStale(archivedIds);
          lastFetchTs = Date.now();
          sync();
        } else {
          await fetchDigest(true);
        }
      };

      await runBusy('archive', L('归档失败，请稍后重试', 'Archive failed — try again'), async () => {
        const archiveBridge = window.__agClaudeUxBridge?.archiveConversation;
        let rendererAttemptedWithCandidates = false;
        if (typeof archiveBridge === 'function') {
          const vetted = await window.__agProjectCall('archiveStaleConversations', { cids, dryRun: true, excludeCids }, 15000).catch(() => null);
          if (disposed) return;
          if (vetted && vetted.ok !== false) {
            const candidates = (Array.isArray(vetted?.candidates) ? vetted.candidates : []).filter((id) => !isActiveCid(id));
            if (!candidates.length) {
              setStatus(L('暂无可归档对话', 'No eligible chats to archive'));
              await fetchDigest(true);
              return;
            }
            rendererAttemptedWithCandidates = true;
            const archived = [];
            for (const cid of candidates) {
              if (isActiveCid(cid)) continue;
              try {
                const ok = await archiveBridge(cid, true);
                if (ok !== false) archived.push(cid);
              } catch {}
            }
            if (disposed) return;
            if (archived.length > 0) {
              await finishArchiveSuccess(archived);
              return;
            }
          }
        }
        const res = await window.__agProjectCall('archiveStaleConversations', { cids, excludeCids }, 15000).catch(() => null);
        if (disposed) return;
        const daemonArchived = Array.isArray(res?.archived) ? res.archived.filter(Boolean) : null;
        if (res?.ok) {
          if (daemonArchived && daemonArchived.length === 0) {
            const noCandidates = !rendererAttemptedWithCandidates && Array.isArray(res.candidates) && res.candidates.length === 0;
            setStatus(
              noCandidates
                ? L('暂无可归档对话', 'No eligible chats to archive')
                : L('归档未生效，请打开主窗口重试', 'Archive failed — retry in main window')
            );
            return;
          }
          await finishArchiveSuccess(daemonArchived || cids);
          return;
        }
        if (rendererAttemptedWithCandidates) {
          setStatus(L('归档未生效，请打开主窗口重试', 'Archive failed — retry in main window'));
          return;
        }
        setStatus(
          res?.reason === 'needs_window'
            ? L('需在活跃桌面窗口内执行', 'Open an active window to archive')
            : L('归档失败，请稍后重试', 'Archive failed — try again')
        );
      });
    } else if (act === 'distill') {
      const top = (Array.isArray(digestData?.learnRadar) ? digestData.learnRadar : [])[0];
      if (!top) return;
      const projectId = top.projectId || '', projectName = top.projectName || '', dirPath = top.repoRoot || top.dirPath || '';
      await runBusy('distill', L('提炼扫描失败', 'Rule distill scan failed'), async () => {
        const res = await window.__agProjectCall('buildLearnPack', { projectId, projectName, dirPath, days: 14, lang: isZhUi() ? 'zh' : 'en' }, 20000);
        if (disposed) return;
        if (!res?.ok) { setStatus(L('提炼扫描失败', 'Rule distill scan failed')); return; }
        if (res.empty) { setStatus(L('暂无可提炼的新增规范', 'No new rule candidates found')); return; }
        const launcher = window.__agClaudeUxBridge?.launchMilestoneHandoffChat;
        if (typeof launcher !== 'function') { setStatus(L('请在桌面窗口内执行规范提炼', 'Open a desktop chat window to launch distill')); return; }
        const launchRes = await launcher({ projectId, repoRoot: dirPath, prompt: res.prompt, matchToken: '[agy-learn-pack:v1]' });
        if (disposed) return;
        setStatus(launchRes?.ok ? L('已发起规范提炼会话', 'Rule distill session launched') : L('未能拉起提炼会话', 'Could not launch distill session'));
        if (launchRes?.ok && launchRes.newConversationId) {
          Promise.resolve(window.__agProjectCall('recordLearnPackSession', { projectId, dirPath, cid: launchRes.newConversationId, packId: res.packId || '', watermarkMs: res.nextWatermarkMs || Date.now(), targetHashes: res.targetHashes || {} }, 6000))
            .then(() => window.__agProjectCall('refreshMaintenanceDigest', { force: true, forceWeekly: true }, 15000))
            .then((refreshed) => { if (!disposed && refreshed?.ok) { digestData = refreshed; lastFetchTs = Date.now(); sync(); } })
            .catch(() => {});
        }
      });
    }
  }

  function anchorCardInSections(sections) {
    if (!cardEl) {
      cardEl = el('section', 'ag-ov-card agy-digest-card', undefined, { id: CARD_ID, 'data-ov-card': 'digest', 'data-ag-i18n-ignore': '1' });
      markOwn(cardEl);
      cardEl.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('[data-agy-digest-action]');
        if (btn && cardEl?.contains(btn)) handleAction(btn.getAttribute('data-agy-digest-action'));
      });
    }
    const usageCard = Array.from(sections.children || []).find((c) => c.id === 'agy-ov-usage-card');
    if (usageCard) { if (cardEl.parentElement !== sections || usageCard.nextElementSibling !== cardEl) sections.insertBefore(cardEl, usageCard.nextSibling); }
    else if (cardEl.parentElement !== sections) sections.appendChild(cardEl);
  }

  function fetchDigest(force = false) {
    if (disposed || fetchInFlight || typeof window.__agProjectCall !== 'function') return Promise.resolve(null);
    if (!force && digestData && Date.now() - lastFetchTs < CACHE_TTL_MS) return Promise.resolve(digestData);
    fetchInFlight = true;
    return Promise.resolve(window.__agProjectCall('getMaintenanceDigest', {}, 12000))
      .then((res) => {
        if (!disposed && res && res.ok) {
          digestData = res;
          pruneLocalStale();
          lastFetchTs = Date.now();
        }
        return res;
      })
      .catch(() => null)
      .finally(() => { fetchInFlight = false; if (!disposed) sync(); });
  }

  function applySections(sections, now = Date.now()) {
    if (!sections) { removeCardElement(); return; }
    if (shouldShowCard()) { anchorCardInSections(sections); renderCard(); } else { removeCardElement(); }
    if (!digestData || now - lastFetchTs >= CACHE_TTL_MS) fetchDigest(false);
  }

  const offStudioPrefs = studioPrefs?.subscribe?.((nextPrefs) => {
    if (disposed) return;
    if (nextPrefs?.maintenanceDigestEnabled === false) { removeCardElement(); return; }
    const curZh = isZhUi();
    if (curZh !== lastIsZh) { lastIsZh = curZh; if (cardEl) renderCard(); }
    sync();
  });

  const onOverviewRendered = () => {
    if (disposed || !isEnabled()) { removeCardElement(); return; }
    const sections = document.getElementById('ag-claude-ov-sections');
    if (sections && sections.isConnected) applySections(sections);
  };
  window.addEventListener('agy:overview-rendered', onOverviewRendered);

  function read(snapshot = null) {
    if (disposed) return null;
    if (!isEnabled()) return { enabled: false };
    const panel = !snapshot ? document.querySelector('[data-testid="overview-panel"]') : null;
    const overviewOpen = snapshot ? snapshot.overviewOpen : Boolean(panel && !panel.hidden && panel.getAttribute('aria-hidden') !== 'true');
    if (!overviewOpen) return { enabled: true, overviewOpen: false };
    return { enabled: true, overviewOpen: true, sections: document.getElementById('ag-claude-ov-sections'), curZh: snapshot ? snapshot.isZh : isZhUi(), now: snapshot ? snapshot.now : Date.now() };
  }

  function write(snapshot = null, planArg = undefined) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;
    if (!plan.enabled) { removeCardElement(); return; }
    if (!plan.overviewOpen) return;
    if (plan.curZh !== lastIsZh) { lastIsZh = plan.curZh; if (cardEl) renderCard(); }
    applySections(plan.sections, plan.now);
  }

  function sync() { if (!disposed) write(null, read(null)); }
  function dispose() {
    if (disposed) return;
    disposed = true; offStudioPrefs?.(); window.removeEventListener('agy:overview-rendered', onOverviewRendered); removeCardElement();
  }

  return { topics: ['overview'], read, write, sync, dispose };
}
