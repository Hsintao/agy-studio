/**
 * Headless Turn-Settle Verify & Land Signal Controller (`studio/modules/verify-land-signal.mjs`):
 * - Single-observer MagaKernel citizen (zero standalone DOM, zero MutationObserver).
 * - Watches conversation busy -> idle settle transitions on linked Git worktrees according to
 *   `fleetVerifyMode` (`off` | `semi` | `auto`), queries cached `getTopbarVerifyLandStatus`,
 *   broadcasts `agy:verify-land-status` to the Topbar indicator dot, and feeds one concise
 *   actionable `verify_land` slot into `#agy-autonomy-pill` when settled.
 */
import { getActiveRouteCid, isComposerRunning, isConversationBusy, L } from '../core/env.mjs';

const CONV_MAP_TTL_MS = 10_000;
const STATUS_TTL_MS = 15_000;
const SETTLE_DEBOUNCE_MS = 800;

function normPathKey(p) {
  return String(p || '').replace(/[\\/]+$/, '').toLowerCase();
}

function dispatchWindowCustomEvent(name, detail) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return false;
  const EventCtor =
    typeof window.CustomEvent === 'function'
      ? window.CustomEvent
      : typeof CustomEvent === 'function'
        ? CustomEvent
        : null;
  if (!EventCtor) return false;
  try {
    window.dispatchEvent(new EventCtor(name, { detail }));
    return true;
  } catch {
    return false;
  }
}

function isLinkedWorktreeRecord(rec) {
  if (!rec || !rec.worktreePath) return false;
  const branch = String(rec.branch || '').trim();
  if (!branch || branch === 'main' || branch === 'master') return false;
  if (rec.repoRoot && normPathKey(rec.worktreePath) === normPathKey(rec.repoRoot)) return false;
  return true;
}

export function createVerifyLandSignalRuntime({ studioPrefs, onStateChange, callProject, clock } = {}) {
  const nowFn = typeof clock?.now === 'function' ? () => clock.now() : () => Date.now();
  const invoke = (action, payload, timeoutMs = 8000) => {
    const fn = callProject || (typeof window !== 'undefined' ? window.__agProjectCall : null);
    if (typeof fn !== 'function') return Promise.resolve(null);
    return Promise.resolve(fn(action, payload, timeoutMs)).catch(() => null);
  };

  let disposed = false;
  let prevCid = '';
  let prevBusy = null;
  let settleTimer = 0;
  let convMapCache = { ts: 0, promise: null, entries: {} };
  const statusByCid = new Map(); // cid -> { ts, data }
  const inFlightCids = new Set();
  const genByCid = new Map(); // cid -> number
  const pendingForceCids = new Set();
  const dismissedKeyByCid = new Map(); // cid -> string
  let lastEmittedSig = '';
  let listenerBound = false;

  function bumpCidGen(cid) {
    if (!cid) return 0;
    const next = (genByCid.get(cid) || 0) + 1;
    genByCid.set(cid, next);
    return next;
  }

  const getMode = () => {
    const m = studioPrefs?.get?.()?.fleetVerifyMode;
    return m === 'off' || m === 'auto' ? m : 'semi';
  };

  function buildDismissKey(st) {
    const cols = Array.isArray(st?.collisions)
      ? st.collisions.map((c) => `${c.otherBranch || ''}${c.hasMergeConflict ? '!' : ''}`).join(',')
      : '';
    return `${st?.headShortSha || st?.headSha || 'nosha'}:${st?.verificationState || ''}:${st?.canLand ? 1 : 0}:${cols}`;
  }

  function computeSignalSig(sig) {
    if (!sig?.active) return '0';
    return `${sig.cid}|${sig.statusKind}|${sig.branch}|${sig.baseBranch}|${sig.ahead}|${sig.filesChanged}|${sig.canLand ? 1 : 0}|${sig.collisionCount}`;
  }

  function emitChange(force = false) {
    if (disposed) return;
    const cid = getActiveRouteCid();
    const nextSig = computeSignalSig(getSignal(cid));
    if (!force && nextSig === lastEmittedSig) return;
    lastEmittedSig = nextSig;
    onStateChange?.();
  }

  async function resolveConvWorktree(cid, { force = false } = {}) {
    if (!cid || disposed) return null;
    const now = nowFn();
    if (!force && convMapCache.ts && now - convMapCache.ts < CONV_MAP_TTL_MS) {
      return convMapCache.entries?.[cid] || null;
    }
    if (!convMapCache.promise) {
      convMapCache.promise = invoke('getConvWorktreeMap', {}, 4000).then((res) => {
        convMapCache.promise = null;
        if (!disposed && res?.ok && res.entries && typeof res.entries === 'object') {
          convMapCache.entries = res.entries;
          convMapCache.ts = nowFn();
        }
        return convMapCache.entries;
      });
    }
    const entries = await convMapCache.promise;
    return entries?.[cid] || null;
  }

  async function refreshForCid(cid, { force = false } = {}) {
    if (!cid || disposed || getMode() === 'off') return null;
    const cached = statusByCid.get(cid);
    if (!force && cached && nowFn() - cached.ts < STATUS_TTL_MS) {
      return cached.data;
    }
    if (inFlightCids.has(cid)) {
      if (force) pendingForceCids.add(cid);
      return null;
    }
    const reqGen = genByCid.get(cid) || 0;
    inFlightCids.add(cid);
    try {
      const rec = await resolveConvWorktree(cid, { force });
      if (disposed || (genByCid.get(cid) || 0) !== reqGen) return null;
      if (!isLinkedWorktreeRecord(rec)) {
        statusByCid.delete(cid);
        emitChange();
        return null;
      }
      const res = await invoke(
        'getTopbarVerifyLandStatus',
        {
          cid,
          repoRoot: rec.repoRoot || '',
          dirPath: rec.repoRoot || '',
          worktreePath: rec.worktreePath,
          force: false,
        },
        8000
      );
      if (disposed || (genByCid.get(cid) || 0) !== reqGen) return null;
      if (!res?.ok || !res.isLinkedWorktree) {
        statusByCid.delete(cid);
        emitChange();
        return null;
      }
      statusByCid.set(cid, { ts: nowFn(), data: res });
      if (statusByCid.size > 32) {
        const oldest = statusByCid.keys().next().value;
        if (oldest !== undefined) statusByCid.delete(oldest);
      }
      dispatchWindowCustomEvent('agy:verify-land-status', {
        dirPath: res.repoRoot || rec.repoRoot || '',
        repoRoot: res.repoRoot || rec.repoRoot || '',
        worktreePath: res.worktreePath || rec.worktreePath || '',
        cid,
        status: res,
        source: 'signal',
      });
      emitChange();
      return res;
    } finally {
      inFlightCids.delete(cid);
      if (!disposed && pendingForceCids.has(cid)) {
        pendingForceCids.delete(cid);
        void refreshForCid(cid, { force: true });
      }
    }
  }

  function onExternalStatusEvent(ev) {
    if (disposed) return;
    const detail = ev?.detail;
    if (!detail || detail.source === 'signal') return;
    const targetCid = String(detail.cid || prevCid || getActiveRouteCid() || '').trim();
    if (detail.status === null) {
      if (targetCid) {
        bumpCidGen(targetCid);
        statusByCid.delete(targetCid);
      }
      if (detail.worktreePath) {
        const wtNorm = normPathKey(detail.worktreePath);
        for (const [k, entry] of statusByCid.entries()) {
          if (normPathKey(entry?.data?.worktreePath) === wtNorm) {
            bumpCidGen(k);
            statusByCid.delete(k);
          }
        }
      }
      convMapCache.ts = 0;
      emitChange(true);
      return;
    }
    if (detail.status?.ok && targetCid) {
      bumpCidGen(targetCid);
      statusByCid.set(targetCid, { ts: nowFn(), data: detail.status });
      emitChange();
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('agy:verify-land-status', onExternalStatusEvent);
    listenerBound = true;
  }

  const offPrefs = studioPrefs?.subscribe?.(() => {
    sync();
  });

  function getSignal(cid = getActiveRouteCid()) {
    const mode = getMode();
    const cleanCid = String(cid || '').trim();
    if (!cleanCid || mode === 'off') return { active: false };
    if (isConversationBusy(cleanCid)) return { active: false };

    const st = statusByCid.get(cleanCid)?.data;
    if (!st?.ok || !st.isLinkedWorktree) return { active: false };

    const collisions = Array.isArray(st.collisions) ? st.collisions : [];
    const hasCollision = collisions.length > 0;
    const hasConflict = collisions.some((c) => c.hasMergeConflict);
    const isReady = Boolean(st.canLand && st.ahead > 0);
    const isFleetCommitIssue =
      mode === 'auto' &&
      !isReady &&
      st.ahead > 0 &&
      st.dirtyCount === 0 &&
      (st.verificationState === 'failed' || st.verificationState === 'stale' || (st.antiCheatAvailable && !st.antiCheatPassed));

    if (!hasCollision && !isReady && !isFleetCommitIssue) {
      return { active: false };
    }

    const dismissKey = buildDismissKey(st);
    if (dismissedKeyByCid.get(cleanCid) === dismissKey) {
      return { active: false };
    }

    const statusKind = hasConflict ? 'collision' : isReady && !hasCollision ? 'ready' : hasCollision ? 'collision' : 'blocked';
    const baseBranch = st.baseBranch || 'main';
    const branch = st.branch || 'worktree';

    let pillLabel = L('可合入', 'Ready to land');
    let headline = L(`工作树 ${branch} 已通过验收`, `Worktree ${branch} is ready to land`);
    let summary = L(
      `领先 ${baseBranch} ${st.ahead} 个提交（+${st.added}/-${st.deleted}，${st.filesChanged} 文件），测试与反作弊均通过，点击打开顶栏验收并合入。`,
      `${st.ahead} commit(s) ahead of ${baseBranch} (+${st.added}/-${st.deleted}, ${st.filesChanged} files). Open Topbar Verify & Land.`
    );
    let badgeText = L('可合入', 'Ready');

    if (statusKind === 'collision') {
      const peers = collisions.map((c) => c.otherBranch).filter(Boolean).slice(0, 2).join(', ');
      pillLabel = hasConflict ? L('分支冲突', 'Conflict') : L('重叠提醒', 'Overlap');
      headline = hasConflict
        ? L(`检测到与 ${peers} 存在合并冲突`, `Merge conflict with ${peers}`)
        : L(`检测到与 ${peers} 修改了重叠文件`, `Overlapping changes with ${peers}`);
      summary = L(
        `当前分支 ${branch} 与并行 worktree 存在共享文件改动，建议在顶栏碰撞雷达确认后合入。`,
        `Branch ${branch} touches files also modified in sibling worktrees. Inspect Collision Radar in Topbar.`
      );
      badgeText = hasConflict ? L('冲突', 'Conflict') : L('重叠', 'Overlap');
    } else if (statusKind === 'blocked') {
      pillLabel = st.verificationState === 'failed' ? L('测试未过', 'Tests failed') : !st.antiCheatPassed ? L('测试拦截', 'Integrity') : L('待重测', 'Retest');
      headline = L(`分支 ${branch} 尚需复核后再合入`, `Branch ${branch} needs verification before landing`);
      summary = L(
        `已积累 ${st.ahead} 个提交但验收未放行（${st.verificationState}），打开顶栏查看详情或重跑测试。`,
        `${st.ahead} commit(s) ahead (${st.verificationState}). Open Topbar Verify & Land for details.`
      );
      badgeText = L('需处理', 'Blocked');
    }

    return {
      active: true,
      cid: cleanCid,
      mode,
      statusKind,
      branch,
      baseBranch,
      ahead: Number(st.ahead || 0),
      filesChanged: Number(st.filesChanged || 0),
      added: Number(st.added || 0),
      deleted: Number(st.deleted || 0),
      canLand: Boolean(st.canLand),
      collisionCount: collisions.length,
      hasConflict,
      repoRoot: st.repoRoot || '',
      worktreePath: st.worktreePath || '',
      pillLabel,
      headline,
      summary,
      badgeText,
    };
  }

  function openLandMenu(cid = getActiveRouteCid()) {
    const cleanCid = String(cid || getActiveRouteCid() || '').trim();
    const st = statusByCid.get(cleanCid)?.data;
    return dispatchWindowCustomEvent('agy:open-verify-land-menu', {
      cid: cleanCid,
      repoRoot: st?.repoRoot || '',
      worktreePath: st?.worktreePath || '',
    });
  }

  function dismiss(cid = getActiveRouteCid()) {
    const cleanCid = String(cid || getActiveRouteCid() || '').trim();
    if (!cleanCid) return false;
    const st = statusByCid.get(cleanCid)?.data;
    if (!st) return false;
    dismissedKeyByCid.set(cleanCid, buildDismissKey(st));
    emitChange(true);
    return true;
  }

  function read(snapshot) {
    const cid = getActiveRouteCid();
    const running = snapshot ? Boolean(snapshot.isRunning) : isComposerRunning();
    const busy =
      snapshot?.isBusy !== undefined ? Boolean(snapshot.isBusy || running) : isConversationBusy(cid, { isRunning: running });
    return { cid, running, busy };
  }

  function write(snapshot, planArg) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;
    const { cid, busy } = plan;
    if (cid !== prevCid) {
      prevCid = cid;
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = 0;
      }
      if (cid && !busy && getMode() !== 'off') {
        const cached = convMapCache.entries?.[cid];
        if (!convMapCache.ts || isLinkedWorktreeRecord(cached)) {
          refreshForCid(cid, { force: false });
        }
      }
    } else if (prevBusy === true && busy === false && cid && getMode() !== 'off') {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = 0;
        if (disposed || getMode() === 'off') return;
        const cur = getActiveRouteCid();
        if (!cur || cur !== cid || isConversationBusy(cur)) return;
        refreshForCid(cur, { force: true });
      }, SETTLE_DEBOUNCE_MS);
    }
    prevBusy = busy;
    const nextSig = computeSignalSig(getSignal(cid));
    if (snapshot) lastEmittedSig = nextSig;
    else emitChange(false);
  }

  function sync() {
    if (disposed) return;
    write(null, read(null));
    emitChange(false);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    offPrefs?.();
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = 0;
    }
    if (listenerBound && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('agy:verify-land-status', onExternalStatusEvent);
      listenerBound = false;
    }
    statusByCid.clear();
    inFlightCids.clear();
    genByCid.clear();
    pendingForceCids.clear();
    dismissedKeyByCid.clear();
  }

  return {
    topics: ['composer', 'route', 'prefs', 'metrics', 'subagent'],
    read,
    write,
    sync,
    dispose,
    refreshForCid,
    getSignal,
    openLandMenu,
    dismiss,
  };
}
