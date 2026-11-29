/**
 * Headless Compaction Generation (`G`) & One-Click Milestone Handoff Controller:
 * - Single-observer MagaKernel citizen (zero standalone Row-1 pill, zero Pillar 2 proposal cards).
 * - Tracks per-conversation compaction generation `G` (live metrics + daemon `getAnchorsStatus`)
 *   and executes 1-click Milestone Handoff chat creation or prompt copy on behalf of `#agy-autonomy-pill`.
 */
import { getActiveRouteCid, isComposerRunning, L } from '../core/env.mjs';

export function createAnchorsPillRuntime({ studioPrefs, onStateChange } = {}) {
  const LEGACY_PILL_ID = 'agy-anchors-pill';
  const LEGACY_MENU_ID = 'agy-anchors-menu';

  let disposed = false;
  let prevCid = '';
  let prevRunning = null;
  let settleTimer = 0;
  let statusCache = { cid: '', ts: 0, inFlight: false, data: null };
  let handoffInFlight = false;
  const nextStepByCid = new Map();
  let handoffFeedback = { cid: '', tone: '', text: '' };
  let handoffFeedbackTimer = 0;
  let lastEmittedSignalSig = '';

  const isEnabled = () => (studioPrefs?.get?.()?.anchorsMode || 'semi') !== 'off';

  function removeLegacyDom() {
    if (typeof document === 'undefined') return;
    document.getElementById(LEGACY_PILL_ID)?.remove();
    document.getElementById(LEGACY_MENU_ID)?.remove();
  }

  function computeSignalSig(sig) {
    if (!sig) return '';
    const fb = sig.feedback ? `${sig.feedback.tone || ''}:${sig.feedback.text || ''}` : '';
    return `${sig.enabled ? 1 : 0}|${sig.cid}|${sig.compactionCount}|${sig.recommended ? 1 : 0}|${sig.repoRoot}|${sig.projectName}|${sig.composerDraft}|${sig.inFlight ? 1 : 0}|${fb}|${sig.legacyAnchorsFile || ''}`;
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

  function readMetricsGenForCid(cid) {
    if (!cid || typeof window === 'undefined') return 0;
    const m = window.__ag_last_metrics;
    if (!m || (m.cascadeId && m.cascadeId !== cid)) return 0;
    return Math.max(0, Number(m.metrics?.compactionCount || m.stats?.compactions || 0));
  }

  function getMainBox() {
    return (
      document.getElementById('antigravity.agentSidePanelInputBox') ||
      document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]')
    );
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

  function detectActiveWorkspaceRoot(cid) {
    const box = getMainBox();
    if (!box) return '';
    const fk = Object.keys(box).find((k) => k.startsWith('__reactFiber$'));
    let cur = fk ? box[fk] : null;
    for (let d = 0; d < 32 && cur; d += 1, cur = cur.return) {
      for (let dep = cur.dependencies?.firstContext; dep; dep = dep.next) {
        const st = dep.memoizedValue?.store?.getState?.();
        const sum = st?.trajectorySummaries?.summaries?.[cid];
        const wsList = (sum?.workspaces || []).concat(sum?.trajectoryMetadata?.workspaces || []);
        for (const ws of wsList) {
          const rawUri = ws?.workspaceFolderAbsoluteUri || ws?.uri || ws;
          if (typeof rawUri === 'string' && rawUri.trim()) {
            const decoded = decodeFileUri(rawUri);
            if (decoded) return decoded;
          }
        }
      }
    }
    return '';
  }

  function setHandoffFeedback(cid, tone, text, ttlMs = 5000) {
    if (handoffFeedbackTimer) {
      clearTimeout(handoffFeedbackTimer);
      handoffFeedbackTimer = 0;
    }
    handoffFeedback = { cid: cid || '', tone: tone || 'ok', text: text || '' };
    if (text && ttlMs > 0) {
      handoffFeedbackTimer = setTimeout(() => {
        handoffFeedbackTimer = 0;
        handoffFeedback = { cid: '', tone: '', text: '' };
        emitChange();
      }, ttlMs);
    }
    emitChange();
  }

  function resolveHandoffContext(cid) {
    const base =
      typeof window !== 'undefined' && typeof window.__agClaudeUxBridge?.resolveActiveConversationContext === 'function'
        ? window.__agClaudeUxBridge.resolveActiveConversationContext(cid)
        : null;
    const repoRoot = String(base?.repoRoot || detectActiveWorkspaceRoot(cid) || '').trim();
    return {
      cid: String(base?.cid || cid || ''),
      projectId: String(base?.projectId || ''),
      projectName: String(base?.projectName || ''),
      repoRoot,
      composerDraft: String(base?.composerDraft || ''),
    };
  }

  function fetchStatus(cid, force = false) {
    if (disposed || !cid || typeof window.__agProjectCall !== 'function') return;
    const now = Date.now();
    if (!force && statusCache.cid === cid && (statusCache.inFlight || now - statusCache.ts < 3500)) return;
    statusCache = { cid, ts: now, inFlight: true, data: statusCache.cid === cid ? statusCache.data : null };
    const repoRoot = detectActiveWorkspaceRoot(cid);
    Promise.resolve(window.__agProjectCall('getAnchorsStatus', { cascadeId: cid, repoRoot }, 3000))
      .then((res) => {
        if (disposed || statusCache.cid !== cid) return;
        statusCache = { cid, ts: Date.now(), inFlight: false, data: res?.ok ? res : null };
        emitChange();
      })
      .catch(() => {
        if (statusCache.cid === cid) statusCache.inFlight = false;
      });
  }

  function getNextStep(cid = getActiveRouteCid()) {
    return cid ? nextStepByCid.get(cid) || '' : '';
  }

  function setNextStep(cid = getActiveRouteCid(), text = '') {
    if (!cid) return;
    nextStepByCid.set(cid, String(text ?? '').slice(0, 500));
  }

  async function executeHandoff({ cid: cidArg = getActiveRouteCid(), copyOnly = false, onSuccessClose = null } = {}) {
    const cid = cidArg || getActiveRouteCid();
    if (disposed || handoffInFlight || !cid || typeof window.__agProjectCall !== 'function') return false;
    const runningNow = !copyOnly && isComposerRunning();
    if (runningNow) {
      setHandoffFeedback(
        cid,
        'warn',
        L('当前对话仍在生成中，请等待完成后再换窗。', 'Wait for the active reply to finish before handing off.')
      );
      return false;
    }

    const hCtx = resolveHandoffContext(cid);
    const cached = statusCache.cid === cid ? statusCache.data : null;
    const repoRoot = cached?.repoRoot || hCtx.repoRoot || '';

    handoffInFlight = true;
    emitChange();

    const nextStep = String(nextStepByCid.get(cid) || '').trim();
    const copyToClipboard = async (text) => {
      if (!text || !navigator?.clipboard?.writeText) return false;
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    };

    try {
      const daemonRes = await window.__agProjectCall(
        'createMilestoneHandoff',
        {
          cascadeId: cid,
          repoRoot,
          projectId: hCtx.projectId || '',
          userInitiated: true,
          nextStep,
          promptOnly: Boolean(copyOnly),
          preferRendererLaunch: Boolean(
            !copyOnly && typeof window.__agClaudeUxBridge?.launchMilestoneHandoffChat === 'function'
          ),
        },
        6000
      );
      if (disposed) return false;
      if (!daemonRes?.ok || !daemonRes.handoffPrompt) {
        setHandoffFeedback(
          cid,
          'error',
          L(
            `生成交接单失败：${daemonRes?.error || 'unknown'}`,
            `Failed to build handoff: ${daemonRes?.error || 'unknown'}`
          )
        );
        return false;
      }

      if (copyOnly) {
        const copied = await copyToClipboard(daemonRes.handoffPrompt);
        setHandoffFeedback(
          cid,
          copied ? 'ok' : 'warn',
          copied
            ? L('已复制无损交接单到剪贴板 ✓', 'Copied lossless handoff prompt ✓')
            : L('交接单已生成，但剪贴板写入受限。', 'Handoff built, but clipboard write failed.')
        );
        return copied;
      }

      if (daemonRes.mode === 'created' && daemonRes.newConversationId) {
        nextStepByCid.delete(cid);
        await copyToClipboard(daemonRes.handoffPrompt);
        window.__agClaudeUxBridge?.openConversationFromProject?.(daemonRes.newConversationId);
        window.__agClaudeUxBridge?.showProjectsFloatingNotice?.(
          L('已完成里程碑换窗交接 ✓', 'Milestone handoff chat started ✓')
        );
        onSuccessClose?.();
        return true;
      }

      const launcher = window.__agClaudeUxBridge?.launchMilestoneHandoffChat;
      if (typeof launcher !== 'function') {
        await copyToClipboard(daemonRes.handoffPrompt);
        setHandoffFeedback(
          cid,
          'warn',
          L(
            '桌面建窗桥接不可用，已复制无损交接单到剪贴板 ✓',
            'Desktop launcher unavailable; copied handoff prompt ✓'
          )
        );
        return false;
      }

      const launchRes = await launcher({
        projectId: hCtx.projectId || '',
        repoRoot: repoRoot || daemonRes.repoRoot || '',
        prompt: daemonRes.handoffPrompt,
        expectedFromCid: cid,
      });
      if (disposed) return false;

      if (launchRes?.ok && launchRes?.status === 'created') {
        nextStepByCid.delete(cid);
        onSuccessClose?.();
        window.__agClaudeUxBridge?.showProjectsFloatingNotice?.(
          L('已新建并切换到交接窗口 ✓', 'Switched to new handoff chat ✓')
        );
        return true;
      }

      await copyToClipboard(daemonRes.handoffPrompt);
      if (launchRes?.status === 'uncertain') {
        setHandoffFeedback(
          cid,
          'warn',
          L(
            '交接已提交但新会话尚未确认出现，请先查看侧边栏避免重复创建；交接单已备份到剪贴板。',
            'Handoff submitted; check the sidebar before pasting to avoid duplicate chats (prompt copied).'
          ),
          8000
        );
      } else if (launchRes?.phase === 'scope_mismatch') {
        setHandoffFeedback(
          cid,
          'warn',
          L(
            '当前会话未绑定项目（或选择器仍指向其他项目/目录），已安全中止并复制交接单到剪贴板 ✓',
            'Aborted due to workspace/project scope mismatch; handoff prompt copied ✓'
          ),
          8000
        );
      } else {
        setHandoffFeedback(
          cid,
          'warn',
          L(
            `自动新建未完成（${launchRes?.error || 'unknown'}），已复制交接单到剪贴板 ✓`,
            `Auto-launch fell back (${launchRes?.error || 'unknown'}); handoff prompt copied ✓`
          ),
          6000
        );
      }
      return false;
    } catch (err) {
      setHandoffFeedback(
        cid,
        'error',
        L(`换窗请求失败：${String(err?.message || err)}`, `Handoff error: ${String(err?.message || err)}`)
      );
      return false;
    } finally {
      handoffInFlight = false;
      if (!disposed) emitChange();
    }
  }

  async function cleanupLegacyAnchors(cidArg = getActiveRouteCid()) {
    if (disposed || typeof window?.__agProjectCall !== 'function') return false;
    const cid = cidArg || getActiveRouteCid();
    const cached = statusCache.cid === cid ? statusCache.data : null;
    const hCtx = cid ? resolveHandoffContext(cid) : {};
    const repoRoot = cached?.repoRoot || hCtx.repoRoot || '';
    if (!cid && !repoRoot) return false;
    try {
      const res = await window.__agProjectCall(
        'cleanupRetiredLocalAnchors',
        { cascadeId: cid || '', repoRoot },
        4000
      );
      if (disposed) return false;
      if (res?.ok) {
        if (statusCache.cid === cid && statusCache.data) {
          statusCache.data = { ...statusCache.data, legacyAnchorsFile: '' };
        }
        emitChange();
        return true;
      }
    } catch {}
    return false;
  }

  function getSignal(cidArg = getActiveRouteCid()) {
    const enabled = isEnabled();
    const cid = cidArg || '';
    if (!enabled || !cid) {
      return {
        enabled,
        cid,
        compactionCount: 0,
        recommended: false,
        repoRoot: '',
        projectName: '',
        composerDraft: '',
        nextStep: '',
        inFlight: false,
        feedback: null,
      };
    }
    const cached = statusCache.cid === cid ? statusCache.data : null;
    const metricsGen = readMetricsGenForCid(cid);
    const compactionCount = Math.max(Number(cached?.compactionCount || 0), metricsGen);
    const hCtx = resolveHandoffContext(cid);
    const repoRoot = cached?.repoRoot || hCtx.repoRoot || '';
    return {
      enabled,
      cid,
      compactionCount,
      recommended: compactionCount >= 3,
      repoRoot,
      projectName: hCtx.projectName || '',
      composerDraft: hCtx.composerDraft || '',
      nextStep: nextStepByCid.get(cid) || '',
      inFlight: handoffInFlight,
      feedback: handoffFeedback.cid === cid && handoffFeedback.text ? { ...handoffFeedback } : null,
      legacyAnchorsFile: cached?.legacyAnchorsFile || '',
    };
  }

  const offStudioPrefs = studioPrefs?.subscribe?.(() => {
    if (disposed) return;
    removeLegacyDom();
    if (isEnabled()) {
      const curCid = getActiveRouteCid();
      if (curCid && statusCache.cid !== curCid) fetchStatus(curCid, true);
    }
    emitChange();
  });

  function read(snapshot) {
    const cid = snapshot ? snapshot.cid : getActiveRouteCid();
    const running = snapshot ? snapshot.isRunning : isComposerRunning();
    return { cid, running };
  }

  function write(snapshot, planArg) {
    if (disposed) return;
    const plan = planArg !== undefined ? planArg : read(snapshot);
    if (!plan) return;
    removeLegacyDom();
    const { cid, running } = plan;
    if (cid !== prevCid) {
      prevCid = cid;
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = 0;
      }
      if (cid && isEnabled()) fetchStatus(cid, true);
    } else if (prevRunning === true && running === false && cid && isEnabled()) {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = 0;
        if (!disposed && isEnabled()) fetchStatus(cid, true);
      }, 450);
    }
    prevRunning = running;
    const nextSig = computeSignalSig(getSignal(cid));
    if (snapshot) lastEmittedSignalSig = nextSig;
    else emitChange(false, nextSig);
  }

  function sync() {
    if (disposed) return;
    write(null, read(null));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    offStudioPrefs?.();
    handoffInFlight = false;
    nextStepByCid.clear();
    handoffFeedback = { cid: '', tone: '', text: '' };
    if (handoffFeedbackTimer) clearTimeout(handoffFeedbackTimer);
    if (settleTimer) clearTimeout(settleTimer);
    removeLegacyDom();
  }

  return {
    topics: ['composer', 'metrics', 'route', 'prefs'],
    read,
    write,
    sync,
    dispose,
    getSignal,
    fetchStatus,
    getNextStep,
    setNextStep,
    executeHandoff,
    cleanupLegacyAnchors,
  };
}
