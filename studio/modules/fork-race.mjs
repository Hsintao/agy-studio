/**
 * AGY Studio v2.0 — Desktop Worktree Fork & Race Arena Modal (#agy-fork-race-modal)
 *
 * Invariants:
 * - Registered on single MagaKernel root observer (zero extra MutationObservers).
 * - Root host carries `data-maga-own="1"` and is whitelisted in `OWN_HOST_IDS`.
 * - Strictly Pure DOM construction (`createElement` + `textContent`, zero unsafe HTML or inline styles).
 * - Bilingual EN/ZH i18n via `studio/core/env.mjs` `L()`.
 * - Desktop-only RPC surface (`prepareForkAndRace`, `bindRaceContenderCid`, `listRaces`,
 *   `getRaceStatus`, `landRaceWinner`, `pruneRace`).
 */
import { markOwn, setAttr } from '../core/dom.mjs';
import { isZhUi, L } from '../core/env.mjs';
import { collectLiveActiveConversationCids } from '../shared/live-conversations.mjs';
import { bindBackdropDismiss, defaultCommitMessage, dom } from '../shared/modal-kit.mjs';
import {
  renderCrossTestMatrixPanel,
  renderMergeLoserTestsCheckbox,
  renderQuotaAdviceBanner,
} from './fork-race-crosstest.mjs';
import { fmtTokens } from './usage-card-core.mjs';

export const FORK_RACE_MODAL_ID = 'agy-fork-race-modal';

const POLL_INTERVAL_MS = 8000;

const VERIFICATION_META = {
  passed: { tone: 'ok', icon: '✓', zh: '测试通过', en: 'Tests Passed' },
  failed: { tone: 'danger', icon: '✕', zh: '测试失败', en: 'Tests Failed' },
  unverified_after_edit: { tone: 'warn', icon: '⚠', zh: '改后未复测', en: 'Unverified After Edit' },
  no_tests: { tone: 'neutral', icon: '○', zh: '未跑测试', en: 'No Test Runs' },
};

const RUNTIME_META = {
  prepared: { tone: 'neutral', zh: '已就绪', en: 'Prepared' },
  bound: { tone: 'info', zh: '已建话', en: 'Bound' },
  running: { tone: 'info', zh: '运行中', en: 'Running' },
  ready: { tone: 'ok', zh: '可合入', en: 'Ready' },
  landable: { tone: 'warn', zh: '可合入(未验)', en: 'Landable' },
  needs_attention: { tone: 'warn', zh: '待处理', en: 'Attention' },
  winner_landed: { tone: 'ok', zh: '已合入胜者', en: 'Winner Landed' },
  pruned: { tone: 'neutral', zh: '已清理', en: 'Pruned' },
  missing: { tone: 'danger', zh: '工作树缺失', en: 'Missing' },
};

const LAND_REASON_LABELS = {
  worktree_dirty: ['工作树含未提交改动', 'Worktree has uncommitted changes'],
  main_worktree_dirty: ['主工作区含未提交改动（请先清理主仓再合入）', 'Primary checkout is dirty (clean main before landing)'],
  nothing_to_land: ['分支暂无新提交', 'No commits ahead of base branch'],
  detached_head: ['处于游离 HEAD', 'Detached HEAD'],
  protected_branch: ['受保护分支', 'Protected branch'],
  worktree_missing: ['工作树已不存在', 'Worktree missing'],
  receipt_unavailable: ['回执暂不可用', 'Receipt unavailable'],
};

const FALLBACK_MODEL_PRESETS = [
  { label: '', displayZh: '沿用当前默认模型', displayEn: 'Current default model' },
  { label: 'Gemini 4 Neon (High)', displayZh: 'Gemini 4 Neon (High)', displayEn: 'Gemini 4 Neon (High)' },
  { label: 'Claude Opus 5.5 (High)', displayZh: 'Claude Opus 5.5 (High)', displayEn: 'Claude Opus 5.5 (High)' },
  { label: 'Gemini 4 Carbon (High)', displayZh: 'Gemini 4 Carbon (High)', displayEn: 'Gemini 4 Carbon (High)' },
];

function fmtElapsed(ms) {
  const sec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function defaultCommitMsg(contender, baseBranch, mode) {
  return defaultCommitMessage(
    { branch: contender?.branch, baseBranch },
    mode,
    { squashPrefix: 'feat: land race winner', fallbackBranch: 'race' }
  );
}

async function copyText(text) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.className = 'agy-race-sr-copy';
    markOwn(ta);
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function makeDefaultFormContenders(count = 2) {
  const base = [
    { id: 'a', label: L('方案 A', 'Contender A'), modelHint: '' },
    { id: 'b', label: L('方案 B', 'Contender B'), modelHint: '' },
    { id: 'c', label: L('方案 C', 'Contender C'), modelHint: '' },
  ];
  return base.slice(0, count === 3 ? 3 : 2);
}

export function createForkRaceRuntime({
  rpcCall,
  launchSerialFn,
  listModelsFn,
  openConversationFn,
  openReceiptFn,
} = {}) {
  let disposed = false;
  let hostEl = null;
  let backdropEl = null;
  let backdropGuard = null;
  let pollTimer = 0;
  let reqSeq = 0;
  let listReqSeq = 0;
  let quotaReqSeq = 0;
  let crossTestReqSeq = 0;
  let lastLangZh = isZhUi();

  function clearBackdrop() {
    if (backdropGuard) {
      backdropGuard.dispose();
      backdropGuard = null;
    }
    backdropEl = null;
  }

  const state = {
    open: false,
    view: 'new', // 'new' | 'arena'
    params: null,
    // Launch form state
    formPrompt: '',
    formSlug: '',
    formCount: 2,
    formIncludeDirty: true,
    formContenders: makeDefaultFormContenders(2),
    userEditedModels: false,
    quotaAdvice: null,
    availableModels: [],
    launching: false,
    launchProgress: '',
    launchError: '',
    manualModelWarnings: [],
    // Arena state
    loadingList: false,
    loadingStatus: false,
    races: [],
    activeRaceId: '',
    activeStatus: null,
    statusError: '',
    copiedContenderId: '',
    runningCrossTest: false,
    crossTestError: '',
    // Winner landing inline confirm state
    confirmWinnerId: '',
    landMode: 'merge',
    commitMessage: '',
    pruneLosers: true,
    forcePruneLosers: false,
    mergeLoserTests: false,
    mergeLoserTestsTouched: false,
    landing: false,
    landError: '',
    landRecommendedMode: '',
    landSuccess: null,
    // Prune inline state
    pruning: false,
    pruneWarning: null,
  };

  const callRpc = (action, payload, timeoutMs = 20_000) => {
    const fn = typeof rpcCall === 'function' ? rpcCall : window.__agProjectCall;
    if (typeof fn !== 'function') {
      return Promise.resolve({ ok: false, error: 'daemon_rpc_unavailable' });
    }
    return Promise.resolve(fn(action, payload, timeoutMs));
  };

  const getSerialLauncher = () =>
    typeof launchSerialFn === 'function'
      ? launchSerialFn
      : window.__agClaudeUxBridge?.launchRaceContendersSerial || null;

  const getModelsLister = () =>
    typeof listModelsFn === 'function'
      ? listModelsFn
      : window.__agClaudeUxBridge?.listAvailableRaceModels || null;

  const openChatByCid = (cid) => {
    if (!cid) return;
    const fn =
      typeof openConversationFn === 'function'
        ? openConversationFn
        : window.__agClaudeUxBridge?.openConversationFromProject;
    if (typeof fn === 'function') {
      close();
      fn(cid);
    }
  };

  const openReceiptForContender = (contender, race) => {
    const detail = {
      cid: contender?.cid || '',
      repoRoot: race?.repoRoot || state.params?.repoRoot || '',
      worktreePath: contender?.worktreePath || '',
      title: contender?.branch || contender?.label || '',
    };
    if (typeof openReceiptFn === 'function') {
      openReceiptFn(detail);
      return;
    }
    if (window.__agyReceiptDrawer?.open) {
      window.__agyReceiptDrawer.open(detail);
      return;
    }
    try {
      window.dispatchEvent(new CustomEvent('agy:open-receipt', { detail }));
    } catch {}
  };

  function ensureHost() {
    if (hostEl && hostEl.isConnected) return hostEl;
    const existing = document.getElementById(FORK_RACE_MODAL_ID);
    if (existing) {
      hostEl = existing;
      markOwn(hostEl);
      return hostEl;
    }
    if (!document.body) return null;
    hostEl = document.createElement('div');
    hostEl.id = FORK_RACE_MODAL_ID;
    hostEl.setAttribute('data-ag-i18n-ignore', '1');
    hostEl.setAttribute('data-open', 'false');
    markOwn(hostEl);
    document.body.appendChild(hostEl);
    return hostEl;
  }

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  function syncPolling() {
    stopPolling();
    if (disposed || !state.open || state.view !== 'arena') return;
    if (state.activeStatus?.race?.status !== 'active') return;
    pollTimer = window.setInterval(() => {
      if (disposed || !state.open || state.view !== 'arena') {
        stopPolling();
        return;
      }
      if (state.launching || state.landing || state.pruning || state.loadingStatus || state.runningCrossTest) return;
      if (state.activeRaceId) fetchRaceStatus(state.activeRaceId, { silent: true });
    }, POLL_INTERVAL_MS);
  }

  async function refreshQuotaAwareDefaults({ force = false } = {}) {
    if (disposed || !state.open || state.launching) return;
    if (!force && state.userEditedModels) return;
    const count = state.formCount;
    const qSeq = ++quotaReqSeq;
    const models = buildModelSelectOptions()
      .map((o) => o.value)
      .filter(Boolean);
    try {
      const res = await callRpc('getQuotaAwareRaceDefaults', { availableModels: models, count }, 6000);
      if (disposed || !state.open || state.launching || state.formCount !== count || qSeq !== quotaReqSeq) return;
      if (!force && state.userEditedModels) return;
      if (!res?.ok || !Array.isArray(res.contenders)) return;
      state.quotaAdvice = res;
      for (let i = 0; i < Math.min(state.formContenders.length, res.contenders.length); i += 1) {
        if (!state.userEditedModels && typeof res.contenders[i]?.modelHint === 'string') {
          state.formContenders[i].modelHint = res.contenders[i].modelHint;
        }
      }
      render();
    } catch {}
  }

  function refreshAvailableModels() {
    const fn = getModelsLister();
    if (typeof fn !== 'function') {
      state.availableModels = [];
      return;
    }
    try {
      const list = fn();
      state.availableModels = Array.isArray(list) ? list : [];
    } catch {
      state.availableModels = [];
    }
  }

  function buildModelSelectOptions() {
    const seen = new Set(['']);
    const opts = [{ value: '', text: L('沿用当前默认模型', 'Current default model') }];
    for (const m of state.availableModels) {
      const lbl = String(m?.label || '').trim();
      if (!lbl || seen.has(lbl.toLowerCase())) continue;
      seen.add(lbl.toLowerCase());
      opts.push({ value: lbl, text: lbl });
    }
    if (opts.length === 1) {
      for (const p of FALLBACK_MODEL_PRESETS) {
        if (!p.label || seen.has(p.label.toLowerCase())) continue;
        seen.add(p.label.toLowerCase());
        opts.push({ value: p.label, text: L(p.displayZh, p.displayEn) });
      }
    }
    return opts;
  }

  function formatErrorText(res) {
    const code = String(res?.error || 'race_error');
    if (code === 'empty_prompt') return L('请输入赛马任务说明。', 'Please enter a race task prompt.');
    if (code === 'invalid_race_slug') return L('分支 slug 格式无效（仅支持字母/数字/连字符，最多 40 字符）。', 'Invalid race slug (alphanumeric/hyphens only, <= 40 chars).');
    if (code === 'race_branch_exists' || code === 'worktree_path_exists') {
      return L(`目标分支或工作树已存在：${res?.branch || ''}`, `Branch or worktree already exists: ${res?.branch || ''}`);
    }
    if (code === 'git_commit_blocked_by_hook') {
      return L(
        '仓库主分支 pre-commit 钩子拦截了 Squash 提交（主仓与所有工作树均保持完整）。建议改用 Merge (--no-ff) 合入。',
        'Protected-main pre-commit hook blocked squash commit (all worktrees untouched). Retry with Merge (--no-ff).'
      );
    }
    if (code === 'merge_conflict') {
      const files = Array.isArray(res?.conflictFiles) && res.conflictFiles.length
        ? `: ${res.conflictFiles.slice(0, 4).join(', ')}`
        : '';
      return L(
        `胜者存在合并冲突（主仓与所有参赛工作树完整保留）${files}`,
        `Winner merge conflict detected (main and all contender worktrees untouched)${files}`
      );
    }
    if (code === 'main_worktree_dirty') {
      return L(
        '主工作区存在未提交改动，已中止合入并保留全部参赛工作树。请先清理主工作区后重试。',
        'Primary checkout is dirty; landing aborted and all contender worktrees preserved.'
      );
    }
    if (code === 'worktree_dirty') {
      return L('胜者工作树存在未提交改动，请先在该工作树内提交后再合入。', 'Winner worktree has uncommitted changes; commit before landing.');
    }
    if (code === 'head_sha_mismatch') {
      return L('胜者分支 HEAD 在刷新后已变化，请先刷新竞技场后重试。', 'Winner HEAD changed since last refresh; refresh arena and retry.');
    }
    if (code === 'worktree_conversation_active') {
      return L(
        '胜者工作树仍有对话或子代理正在运行中，为防误合半成品已阻止合入。请等待完成后重试。',
        'A conversation or subagent is still running in the winner worktree; wait for completion before landing.'
      );
    }
    if (code === 'active_state_check_failed') {
      return L(
        '无法确认工作树绑定对话是否已空闲，为安全起见已阻止合入。请刷新后重试。',
        'Unable to verify whether bound conversations are idle; landing blocked safely.'
      );
    }
    if (code === 'race_launch_in_progress') {
      return L('另一组赛马串行拉起正在进行中，请等待完成。', 'Another serial race launch is already in progress.');
    }
    if (code === 'test_union_failed') {
      return L(
        `合并其余选手测试未通过，已完整原子回滚胜者与主仓：${res?.detail || ''}`.trim(),
        `Test-Union validation failed; winner and primary repo rolled back atomically: ${res?.detail || ''}`.trim()
      );
    }
    if (code === 'test_union_commit_failed') {
      return L('胜者工作树提交合并测试失败，已原子回滚胜者提交。', 'Failed to commit merged union tests on winner branch; rolled back atomically.');
    }
    if (code === 'race_land_in_progress') {
      return L('当前已有合入操作正在执行，请等待完成后再交叉测试。', 'Landing is in progress; retry cross-test after it finishes.');
    }
    if (code === 'unsafe_race_worktree_path') {
      return L('检测到赛马工作树路径越界，已拒绝执行以保护仓库安全。', 'Unsafe race worktree path blocked.');
    }
    return res?.detail ? `${code}: ${res.detail}` : code;
  }

  async function fetchRaceList({ selectFirst = false } = {}) {
    if (disposed || !state.params) return;
    const seq = ++listReqSeq;
    state.loadingList = true;
    render();
    try {
      const res = await callRpc('listRaces', { repoRoot: state.params.repoRoot || '' }, 12_000);
      if (disposed || seq !== listReqSeq || !state.open) return;
      state.races = res?.ok && Array.isArray(res.races) ? res.races : [];
      if (selectFirst && !state.activeRaceId && state.races.length > 0) {
        state.activeRaceId = state.races[0].raceId;
      }
      if (state.view === 'arena' && state.activeRaceId && (selectFirst || !state.activeStatus)) {
        state.loadingList = false;
        await fetchRaceStatus(state.activeRaceId, { force: true });
        return;
      }
    } catch {
      if (disposed || seq !== listReqSeq) return;
    } finally {
      if (!disposed && seq === listReqSeq) {
        state.loadingList = false;
        render();
      }
    }
  }

  async function fetchRaceStatus(raceId, { force = false, silent = false } = {}) {
    if (disposed || !raceId) return;
    const seq = ++reqSeq;
    if (!silent) {
      state.loadingStatus = true;
      state.statusError = '';
      render();
    }
    try {
      const res = await callRpc(
        'getRaceStatus',
        { raceId, repoRoot: state.params?.repoRoot || '', force },
        20_000
      );
      if (disposed || seq !== reqSeq || !state.open) return;
      if (!res || !res.ok) {
        state.statusError = formatErrorText(res);
      } else {
        state.activeStatus = res;
        state.activeRaceId = raceId;
        state.statusError = '';
        if (state.confirmWinnerId && !state.mergeLoserTestsTouched && !state.landing) {
          const selWinner = (res.contenders || []).find((c) => c.id === state.confirmWinnerId) || null;
          state.mergeLoserTests = selWinner ? shouldAutoPrecheckMergeLoserTests(res, selWinner) : false;
        }
        syncPolling();
      }
    } catch (err) {
      if (disposed || seq !== reqSeq || !state.open) return;
      state.statusError = String(err?.message || err || 'status_error');
    } finally {
      if (!disposed && seq === reqSeq) {
        state.loadingStatus = false;
        render();
      }
    }
  }

  async function handleStartRace() {
    if (state.launching || disposed) return;
    const prompt = state.formPrompt.trim();
    if (!prompt) {
      state.launchError = L('请输入要对比执行的任务说明。', 'Please enter a race task prompt.');
      render();
      return;
    }
    state.launching = true;
    state.launchError = '';
    state.manualModelWarnings = [];
    state.launchProgress = L('正在做只读基线快照并分叉独立工作树…', 'Snapshotting source read-only and forking isolated worktrees…');
    render();

    try {
      const contendersPayload = state.formContenders.slice(0, state.formCount).map((c) => ({
        id: c.id,
        label: c.label.trim() || `Contender ${c.id.toUpperCase()}`,
        modelHint: c.modelHint.trim(),
      }));

      const prepRes = await callRpc(
        'prepareForkAndRace',
        {
          repoRoot: state.params?.repoRoot || '',
          sourceWorktreePath: state.params?.sourceWorktreePath || state.params?.repoRoot || '',
          sourceCid: state.params?.sourceCid || '',
          prompt,
          slug: state.formSlug.trim(),
          includeDirty: state.formIncludeDirty,
          contenders: contendersPayload,
        },
        45_000
      );
      if (disposed) return;
      if (!prepRes || !prepRes.ok || !prepRes.race) {
        state.launchError = formatErrorText(prepRes);
        state.launching = false;
        state.launchProgress = '';
        render();
        return;
      }

      const race = prepRes.race;
      state.activeRaceId = race.raceId;
      try {
        state.params?.onRaceChanged?.();
      } catch {}

      const launcher = getSerialLauncher();
      if (typeof launcher === 'function') {
        state.launchProgress = L(
          `工作树已就绪，正在串行拉起 ${race.contenders.length} 路赛马对话（全程输入锁保护）…`,
          `Worktrees ready — serially launching ${race.contenders.length} contenders with input lock…`
        );
        render();

        const serialRes = await launcher({
          raceId: race.raceId,
          projectId: state.params?.projectId || '',
          repoRoot: race.repoRoot,
          contenders: race.contenders,
          bindContenderCid: (bindPayload) => callRpc('bindRaceContenderCid', bindPayload, 8000),
          onProgress: (ev) => {
            if (disposed) return;
            if (ev.phase === 'launching') {
              state.launchProgress = L(
                `正在串行拉起 ${ev.index + 1}/${ev.total}：${ev.label}${ev.modelHint ? ` (${ev.modelHint})` : ''}…`,
                `Launching ${ev.index + 1}/${ev.total}: ${ev.label}${ev.modelHint ? ` (${ev.modelHint})` : ''}…`
              );
            } else if (ev.phase === 'bound') {
              state.launchProgress = L(
                `已建话并绑定 ${ev.index + 1}/${ev.total}：${ev.label}…`,
                `Created & bound ${ev.index + 1}/${ev.total}: ${ev.label}…`
              );
            }
            render();
          },
        });
        if (disposed) return;
        if (Array.isArray(serialRes?.manualModelWarnings) && serialRes.manualModelWarnings.length > 0) {
          state.manualModelWarnings = serialRes.manualModelWarnings;
        }
        if (serialRes && !serialRes.ok) {
          const failedItem = (serialRes.results || []).find((r) => !r.ok);
          state.launchError = L(
            `工作树已分叉完成，但串行建话未全部成功（${failedItem?.error || serialRes.error || 'partial'}）。可在下方卡片复制简报手动发起。`,
            `Worktrees forked, but serial launch did not complete all contenders (${failedItem?.error || serialRes.error || 'partial'}). Copy briefs below if needed.`
          );
        }
      } else {
        state.launchError = L(
          '工作树已分叉就绪（未检测到桌面建话桥接，可点击卡片复制简报手动发起）。',
          'Worktrees forked (desktop launch bridge unavailable; copy briefs from cards to start manually).'
        );
      }

      state.view = 'arena';
      state.launching = false;
      state.launchProgress = '';
      await fetchRaceList({ selectFirst: false });
      await fetchRaceStatus(race.raceId, { force: true });
    } catch (err) {
      if (disposed) return;
      state.launchError = String(err?.message || err || 'launch_failed');
      state.launching = false;
      state.launchProgress = '';
      render();
    }
  }

  function shouldAutoPrecheckMergeLoserTests(st, winner) {
    const race = st?.race || st;
    const ct = race?.crossTestResult;
    if (!ct || !winner?.id) return false;
    const unionTests = Array.isArray(ct.unionCandidateTests) ? ct.unionCandidateTests : [];
    if (!unionTests.some((t) => t.fromContenderId !== winner.id)) return false;

    const matrix = Array.isArray(ct.matrix) ? ct.matrix : [];
    const winnerCells = matrix.filter((m) => m.implId === winner.id && m.status !== 'no_tests');
    if (winnerCells.length === 0 || winnerCells.some((m) => m.passed !== true)) return false;

    const ctHeads = ct.contenderHeadShas && typeof ct.contenderHeadShas === 'object' ? ct.contenderHeadShas : null;
    if (!ctHeads || !ctHeads[winner.id]) return false;
    const contenders = Array.isArray(st?.contenders) ? st.contenders : Array.isArray(race?.contenders) ? race.contenders : [];
    if (contenders.length === 0) return false;
    for (const c of contenders) {
      if (!c?.id || !c.headSha || !ctHeads[c.id] || ctHeads[c.id] !== c.headSha || Number(c.dirtyCount || 0) > 0) {
        return false;
      }
    }
    return true;
  }

  function openWinnerConfirm(contender) {
    const st = state.activeStatus;
    const race = st?.race;
    if (!contender || !race || race.status !== 'active') return;
    const recMode = contender.landEligibility?.recommendedMode === 'squash' ? 'squash' : 'merge';
    state.confirmWinnerId = contender.id;
    state.landMode = recMode;
    state.commitMessage = defaultCommitMsg(contender, race.baseBranch, recMode);
    state.pruneLosers = true;
    state.forcePruneLosers = false;
    state.mergeLoserTestsTouched = false;
    state.mergeLoserTests = shouldAutoPrecheckMergeLoserTests(st, contender);
    state.landError = '';
    state.landRecommendedMode = '';
    state.landSuccess = null;
    state.pruneWarning = null;
    render();
  }

  async function handleRunCrossTest() {
    const raceId = state.activeStatus?.race?.raceId || state.activeRaceId;
    if (!raceId || state.runningCrossTest || state.landing || state.pruning) return;
    const ctSeq = ++crossTestReqSeq;
    state.runningCrossTest = true;
    state.crossTestError = '';
    render();

    try {
      const res = await callRpc('runRaceCrossTest', { raceId }, 120_000);
      if (disposed || !state.open || ctSeq !== crossTestReqSeq) return;
      if ((state.activeStatus?.race?.raceId || state.activeRaceId) !== raceId) return;
      if (!res || !res.ok || !res.crossTest) {
        state.crossTestError = formatErrorText(res);
      } else {
        if (state.activeStatus?.race) {
          state.activeStatus.race.crossTestResult = res.crossTest;
        }
        await fetchRaceStatus(raceId, { force: true, silent: true });
      }
    } catch (err) {
      if (disposed || !state.open || ctSeq !== crossTestReqSeq) return;
      if ((state.activeStatus?.race?.raceId || state.activeRaceId) === raceId) {
        state.crossTestError = String(err?.message || err || 'crosstest_error');
      }
    } finally {
      if (!disposed && ctSeq === crossTestReqSeq) {
        state.runningCrossTest = false;
        render();
      }
    }
  }

  async function handleConfirmLandWinner(overrideMode = '') {
    const st = state.activeStatus;
    if (!st || !state.confirmWinnerId || state.landing) return;
    const winner = (st.contenders || []).find((c) => c.id === state.confirmWinnerId);
    if (!winner) return;

    const mode = overrideMode || state.landMode;
    if (overrideMode) {
      state.landMode = overrideMode;
      state.commitMessage = defaultCommitMsg(winner, st.race.baseBranch, overrideMode);
    }

    state.landing = true;
    state.landError = '';
    state.landRecommendedMode = '';
    render();

    try {
      const activeConversationCids = collectLiveActiveConversationCids();
      const res = await callRpc(
        'landRaceWinner',
        {
          raceId: st.race.raceId,
          winnerId: winner.id,
          mode,
          commitMessage: state.commitMessage.trim(),
          pruneLosers: state.pruneLosers,
          forcePruneLosers: state.forcePruneLosers,
          mergeLoserTests: state.mergeLoserTests,
          cid: winner.cid || '',
          expectedHeadSha: winner.headSha || '',
          ...(Array.isArray(activeConversationCids) ? { activeConversationCids } : {}),
        },
        130_000
      );
      if (disposed || !state.open) return;
      if (!res || !res.ok) {
        state.landError = formatErrorText(res);
        state.landRecommendedMode = String(res?.recommendedMode || '');
      } else {
        state.landSuccess = res;
        state.confirmWinnerId = '';
        try {
          state.params?.onRaceChanged?.();
        } catch {}
        try {
          window.dispatchEvent(new CustomEvent('agy:race-landed', { detail: res }));
        } catch {}
        await fetchRaceList({ selectFirst: false });
        await fetchRaceStatus(st.race.raceId, { force: true });
      }
    } catch (err) {
      if (disposed || !state.open) return;
      state.landError = String(err?.message || err || 'land_error');
    } finally {
      if (!disposed) {
        state.landing = false;
        render();
      }
    }
  }

  async function handlePruneRace({ force = false } = {}) {
    const raceId = state.activeStatus?.race?.raceId || state.activeRaceId;
    if (!raceId || state.pruning) return;
    state.pruning = true;
    state.pruneWarning = null;
    render();

    try {
      const res = await callRpc('pruneRace', { raceId, force }, 30_000);
      if (disposed || !state.open) return;
      if (!res || !res.ok) {
        state.pruneWarning = {
          error: formatErrorText(res),
          requiresForce: Boolean(res?.requiresForce),
          keptContenders: Array.isArray(res?.keptContenders) ? res.keptContenders : [],
        };
      } else {
        state.pruneWarning = null;
        state.confirmWinnerId = '';
        try {
          state.params?.onRaceChanged?.();
        } catch {}
        if (res.status === 'pruned') {
          state.activeRaceId = '';
          state.activeStatus = null;
          await fetchRaceList({ selectFirst: true });
          if (!state.activeRaceId) state.view = 'new';
        } else {
          await fetchRaceStatus(raceId, { force: true });
        }
      }
    } catch (err) {
      if (disposed || !state.open) return;
      state.pruneWarning = { error: String(err?.message || err || 'prune_failed'), requiresForce: false, keptContenders: [] };
    } finally {
      if (!disposed) {
        state.pruning = false;
        render();
      }
    }
  }

  function open(params = {}) {
    if (disposed) return;
    state.open = true;
    state.params = {
      projectId: String(params.projectId || '').trim(),
      projectName: String(params.projectName || '').trim(),
      repoRoot: String(params.repoRoot || params.dirPath || '').trim(),
      sourceWorktreePath: String(params.sourceWorktreePath || params.repoRoot || params.dirPath || '').trim(),
      sourceBranch: String(params.sourceBranch || '').trim(),
      sourceCid: String(params.sourceCid || '').trim(),
      onRaceChanged: typeof params.onRaceChanged === 'function' ? params.onRaceChanged : null,
    };
    const initPrompt = String(params.initialPrompt || '').trim();
    if (initPrompt) state.formPrompt = initPrompt;
    state.launchError = '';
    state.launchProgress = '';
    state.statusError = '';
    state.confirmWinnerId = '';
    state.landError = '';
    state.landRecommendedMode = '';
    state.landSuccess = null;
    state.pruneWarning = null;
    state.mergeLoserTests = false;
    state.mergeLoserTestsTouched = false;
    state.manualModelWarnings = [];
    state.crossTestError = '';
    state.runningCrossTest = false;
    crossTestReqSeq += 1;
    state.userEditedModels = false;
    state.quotaAdvice = null;
    if (params.raceId) state.activeRaceId = String(params.raceId).trim();

    refreshAvailableModels();
    ensureHost();

    if (params.view === 'new' || params.mode === 'new' || initPrompt) {
      state.view = 'new';
      fetchRaceList({ selectFirst: false });
      refreshQuotaAwareDefaults({ force: true });
    } else if (params.raceId) {
      state.view = 'arena';
      fetchRaceList({ selectFirst: false });
      fetchRaceStatus(String(params.raceId).trim(), { force: true });
    } else {
      state.view = 'arena';
      fetchRaceList({ selectFirst: true }).then(() => {
        if (!disposed && state.open && !state.activeRaceId && state.races.length === 0) {
          state.view = 'new';
          refreshQuotaAwareDefaults();
          render();
        }
      });
    }
    render();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    stopPolling();
    render();
  }

  function onKeyDown(ev) {
    if (!state.open || ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    if (state.confirmWinnerId && !state.landing) {
      state.confirmWinnerId = '';
      state.landError = '';
      render();
      return;
    }
    if (!state.launching && !state.landing) close();
  }

  function onOpenEvent(ev) {
    open(ev?.detail || {});
  }

  function renderLaunchForm() {
    const modelOpts = buildModelSelectOptions();
    const wrap = dom('div', { className: 'agy-race-form', 'data-agy-race-form': '1' });

    const sourceDesc = state.params?.sourceBranch
      ? `${state.params.projectName || state.params.repoRoot} (${state.params.sourceBranch})`
      : state.params?.projectName || state.params?.repoRoot || L('未指定仓库', 'No repository selected');

    wrap.appendChild(
      dom(
        'div',
        { className: 'agy-race-banner is-info' },
        dom('strong', { text: L('务实分叉赛马 · 零源工作区污染', 'Pragmatic Fork & Race · Zero Source Mutation') }),
        dom('div', {
          className: 'agy-race-sub',
          text: L(
            `源工作区：${sourceDesc}。将创建 2–3 个隔离兄弟工作树，并在单窗口内加输入锁串行拉起独立对话。`,
            `Source: ${sourceDesc}. Forks 2–3 isolated sibling worktrees and serially launches independent chats under an input lock.`
          ),
        })
      )
    );

    const quotaBanner = renderQuotaAdviceBanner(state.quotaAdvice);
    if (quotaBanner) wrap.appendChild(quotaBanner);

    wrap.appendChild(
      dom(
        'div',
        { className: 'agy-race-field' },
        dom('label', { className: 'agy-race-lbl', text: L('赛马任务 Prompt', 'Race Task Prompt') }),
        dom('textarea', {
          className: 'agy-race-textarea',
          'data-agy-race-prompt': '1',
          rows: '4',
          disabled: state.launching,
          value: state.formPrompt,
          placeholder: L(
            '描述你想让多路模型并行攻坚的明确目标与验收标准（例如：重构鉴权中间件并补全单测）…',
            'Describe the goal and verification criteria for contenders to compete on…'
          ),
          onInput: (ev) => {
            state.formPrompt = ev.target.value;
          },
        })
      )
    );

    const rowControls = dom(
      'div',
      { className: 'agy-race-form-row' },
      dom(
        'div',
        { className: 'agy-race-field is-grow' },
        dom('label', { className: 'agy-race-lbl', text: L('分支 Slug（可选，如 race/<slug>-a）', 'Branch Slug (optional, race/<slug>-a)') }),
        dom('input', {
          type: 'text',
          className: 'agy-race-input',
          'data-agy-race-slug': '1',
          disabled: state.launching,
          value: state.formSlug,
          maxlength: '40',
          placeholder: L('留空自动生成，如 auth-refactor', 'Auto-generated if empty'),
          onInput: (ev) => {
            state.formSlug = ev.target.value;
          },
        })
      ),
      dom(
        'div',
        { className: 'agy-race-field' },
        dom('label', { className: 'agy-race-lbl', text: L('参赛路数', 'Contenders') }),
        dom(
          'div',
          { className: 'agy-race-seg', role: 'radiogroup' },
          ...[2, 3].map((cnt) =>
            dom('button', {
              type: 'button',
              className: 'agy-race-seg-btn',
              role: 'radio',
              'aria-checked': state.formCount === cnt ? 'true' : 'false',
              disabled: state.launching,
              text: L(`${cnt} 路`, `${cnt}x`),
              onClick: () => {
                state.formCount = cnt;
                while (state.formContenders.length < cnt) {
                  const id = ['a', 'b', 'c'][state.formContenders.length] || `c${state.formContenders.length + 1}`;
                  state.formContenders.push({ id, label: L(`方案 ${id.toUpperCase()}`, `Contender ${id.toUpperCase()}`), modelHint: '' });
                }
                if (!state.userEditedModels) refreshQuotaAwareDefaults();
                render();
              },
            })
          )
        )
      )
    );
    wrap.appendChild(rowControls);

    const contendersBox = dom('div', { className: 'agy-race-contender-inputs' });
    for (let i = 0; i < state.formCount; i += 1) {
      const c = state.formContenders[i];
      const sel = dom(
        'select',
        {
          className: 'agy-race-select',
          'data-agy-race-model': c.id,
          disabled: state.launching,
          onChange: (ev) => {
            c.modelHint = ev.target.value;
            state.userEditedModels = true;
          },
        },
        ...modelOpts.map((o) =>
          dom('option', { value: o.value, text: o.text, selected: c.modelHint === o.value })
        )
      );
      contendersBox.appendChild(
        dom(
          'div',
          { className: 'agy-race-contender-row' },
          dom('span', { className: 'agy-race-badge', text: c.id.toUpperCase() }),
          dom('input', {
            type: 'text',
            className: 'agy-race-input',
            'data-agy-race-label': c.id,
            disabled: state.launching,
            value: c.label,
            placeholder: L(`方案 ${c.id.toUpperCase()}`, `Contender ${c.id.toUpperCase()}`),
            onInput: (ev) => {
              c.label = ev.target.value;
            },
          }),
          sel
        )
      );
    }
    wrap.appendChild(contendersBox);

    wrap.appendChild(
      dom(
        'label',
        { className: 'agy-race-check' },
        dom('input', {
          type: 'checkbox',
          checked: state.formIncludeDirty,
          disabled: state.launching,
          onChange: (ev) => {
            state.formIncludeDirty = Boolean(ev.target.checked);
          },
        }),
        dom('span', {
          text: L(
            '携带源工作区当前未提交改动（只读基线快照，自动跳过大文件/二进制/node_modules，绝不修改源工作区）',
            'Include uncommitted changes (read-only baseline snapshot; skips binaries/large/node_modules; source untouched)'
          ),
        })
      )
    );

    if (state.launchProgress) {
      wrap.appendChild(dom('div', { className: 'agy-race-banner is-info', text: state.launchProgress }));
    }
    if (state.launchError) {
      wrap.appendChild(dom('div', { className: 'agy-race-banner is-danger', text: state.launchError }));
    }

    wrap.appendChild(
      dom(
        'div',
        { className: 'agy-race-form-foot' },
        state.races.length > 0
          ? dom('button', {
              type: 'button',
              className: 'agy-race-btn',
              disabled: state.launching,
              text: L('返回竞技场', 'Back to Arena'),
              onClick: () => {
                state.view = 'arena';
                if (!state.activeRaceId && state.races[0]) state.activeRaceId = state.races[0].raceId;
                if (state.activeRaceId) fetchRaceStatus(state.activeRaceId, { force: true });
                else render();
              },
            })
          : null,
        dom('button', {
          type: 'button',
          className: 'agy-race-btn is-primary',
          'data-agy-race-start': '1',
          disabled: state.launching || !state.params?.repoRoot,
          text: state.launching
            ? L('正在分叉并串行建话…', 'Forking & Launching…')
            : L('启动分叉赛马', 'Start Fork & Race'),
          onClick: () => handleStartRace(),
        })
      )
    );

    return wrap;
  }

  function renderWinnerConfirmPanel(st) {
    const winner = (st.contenders || []).find((c) => c.id === state.confirmWinnerId);
    if (!winner) return null;
    const race = st.race;
    const isUnverified = winner.verificationState !== 'passed';
    const squashBlocked = Boolean(winner.landEligibility?.hasPreCommitMainGuard);
    const loserCount = (st.contenders || []).filter((c) => c.id !== winner.id && c.worktreeExists).length;

    return dom(
      'div',
      { className: 'agy-race-confirm', 'data-agy-race-confirm': '1' },
      dom('div', {
        className: 'agy-race-confirm-title',
        text: L(
          `确认合入胜者：${winner.id.toUpperCase()} · ${winner.label}`,
          `Confirm Land Winner: ${winner.id.toUpperCase()} · ${winner.label}`
        ),
      }),
      dom('div', {
        className: 'agy-race-confirm-meta',
        text: L(
          `目标：${winner.branch} → ${race.baseBranch} · ↑${winner.ahead} 提交 · ${winner.diffStat?.filesChanged || 0} 文件 (+${winner.diffStat?.added || 0} / -${winner.diffStat?.deleted || 0})`,
          `Target: ${winner.branch} → ${race.baseBranch} · ↑${winner.ahead} commits · ${winner.diffStat?.filesChanged || 0} files (+${winner.diffStat?.added || 0} / -${winner.diffStat?.deleted || 0})`
        ),
      }),
      isUnverified
        ? dom('div', {
            className: 'agy-race-banner is-warn',
            text: L(
              `提示：胜者验证状态为「${VERIFICATION_META[winner.verificationState]?.zh || winner.verificationState}」，请确认后合入。`,
              `Notice: winner verification state is "${VERIFICATION_META[winner.verificationState]?.en || winner.verificationState}".`
            ),
          })
        : null,
      dom(
        'div',
        { className: 'agy-race-seg', role: 'radiogroup' },
        dom('button', {
          type: 'button',
          className: 'agy-race-seg-btn',
          role: 'radio',
          'aria-checked': state.landMode === 'squash' ? 'true' : 'false',
          disabled: state.landing || squashBlocked,
          title: squashBlocked
            ? L('检测到主分支 pre-commit 守卫，已锁定 Merge (--no-ff)', 'Locked to Merge (--no-ff) due to protected-main pre-commit hook')
            : '',
          text: L('Squash 压缩合入', 'Squash & Merge'),
          onClick: () => {
            if (squashBlocked) return;
            state.landMode = 'squash';
            state.commitMessage = defaultCommitMsg(winner, race.baseBranch, 'squash');
            render();
          },
        }),
        dom('button', {
          type: 'button',
          className: 'agy-race-seg-btn',
          role: 'radio',
          'aria-checked': state.landMode === 'merge' ? 'true' : 'false',
          disabled: state.landing,
          text: L('Merge (--no-ff)', 'Merge (--no-ff)'),
          onClick: () => {
            state.landMode = 'merge';
            state.commitMessage = defaultCommitMsg(winner, race.baseBranch, 'merge');
            render();
          },
        })
      ),
      dom('input', {
        type: 'text',
        className: 'agy-race-input',
        value: state.commitMessage,
        disabled: state.landing,
        placeholder: L('输入合入提交说明…', 'Commit message…'),
        onInput: (ev) => {
          state.commitMessage = ev.target.value;
        },
      }),
      dom(
        'label',
        { className: 'agy-race-check' },
        dom('input', {
          type: 'checkbox',
          checked: state.pruneLosers,
          disabled: state.landing,
          onChange: (ev) => {
            state.pruneLosers = Boolean(ev.target.checked);
            if (!state.pruneLosers) state.forcePruneLosers = false;
            render();
          },
        }),
        dom('span', {
          text: L(
            `胜者合入成功后清理其余 ${loserCount} 个败者工作树与分支（合入失败则完整保留全部工作树，绝不 git push）`,
            `Prune ${loserCount} losing worktree(s) & branch(es) ONLY after winner lands cleanly (never runs git push)`
          ),
        })
      ),
      state.pruneLosers
        ? dom(
            'label',
            { className: 'agy-race-check' },
            dom('input', {
              type: 'checkbox',
              checked: state.forcePruneLosers,
              disabled: state.landing,
              onChange: (ev) => {
                state.forcePruneLosers = Boolean(ev.target.checked);
              },
            }),
            dom('span', {
              text: L('允许同时强制清理含未提交改动的败者工作树', 'Also force-prune losing worktrees with uncommitted edits'),
            })
          )
        : null,
      renderMergeLoserTestsCheckbox(
        {
          checked: state.mergeLoserTests,
          disabled: state.landing,
          candidateCount: (race.crossTestResult?.unionCandidateTests || []).filter((t) => t.fromContenderId !== winner.id).length,
        },
        (checked) => {
          state.mergeLoserTestsTouched = true;
          state.mergeLoserTests = checked;
        }
      ),
      state.landError
        ? dom(
            'div',
            { className: 'agy-race-banner is-danger' },
            dom('div', { text: state.landError }),
            state.landRecommendedMode === 'merge'
              ? dom('button', {
                  type: 'button',
                  className: 'agy-race-btn is-primary is-sm',
                  disabled: state.landing,
                  text: L('改用 Merge (--no-ff) 重试', 'Retry with Merge (--no-ff)'),
                  onClick: () => handleConfirmLandWinner('merge'),
                })
              : null
          )
        : null,
      dom(
        'div',
        { className: 'agy-race-confirm-acts' },
        dom('button', {
          type: 'button',
          className: 'agy-race-btn',
          disabled: state.landing,
          text: L('取消', 'Cancel'),
          onClick: () => {
            state.confirmWinnerId = '';
            state.landError = '';
            render();
          },
        }),
        dom('button', {
          type: 'button',
          className: 'agy-race-btn is-primary',
          'data-agy-race-land-exec': '1',
          disabled: state.landing,
          text: state.landing
            ? L('正在安全合入胜者…', 'Landing Winner…')
            : state.pruneLosers
              ? L('确认合入胜者并清理其余', 'Confirm Land Winner & Prune Losers')
              : L('仅合入胜者（保留其余）', 'Land Winner Only'),
          onClick: () => handleConfirmLandWinner(),
        })
      )
    );
  }

  function renderContenderCard(c, st) {
    const race = st.race;
    const isRecommended = st.summary?.recommendedWinnerId === c.id && race.status === 'active';
    const isWinner = race.status === 'landed' && race.winnerId === c.id;
    const vMeta = VERIFICATION_META[c.verificationState] || VERIFICATION_META.no_tests;
    const rMeta = RUNTIME_META[c.runtimeStatus] || RUNTIME_META.prepared;

    const rv = c.reviewVerdict || {};
    const rvLabel =
      rv.status === 'approved'
        ? L('审查通过', 'Approved')
        : rv.status === 'audited'
          ? L('已审查', 'Audited')
          : rv.status === 'pending'
            ? L('待审查', 'Pending')
            : rv.status === 'revised'
              ? L('需修订', 'Revise')
              : rv.status === 'hold'
                ? L('已拦截', 'Hold')
                : L('无印章', 'None');
    const rvTone =
      rv.status === 'approved' || rv.status === 'audited'
        ? 'ok'
        : rv.status === 'pending' || rv.status === 'revised'
          ? 'warn'
          : rv.status === 'hold'
            ? 'danger'
            : 'neutral';

    const canSelectWinner = Boolean(race.status === 'active' && c.worktreeExists && c.landEligibility?.canLand);
    const disabledReasons = (c.landEligibility?.reasons || [])
      .map((code) => (LAND_REASON_LABELS[code] ? L(LAND_REASON_LABELS[code][0], LAND_REASON_LABELS[code][1]) : code))
      .join('；');

    const costText = c.cost?.available
      ? `${fmtTokens(c.cost.self?.totalTokens)} (${c.cost.self?.sessionCacheRate || 0}% cache)`
      : '—';
    const testsText =
      c.commandStats && c.commandStats.testRuns > 0
        ? `${c.commandStats.passedTests || 0}/${c.commandStats.testRuns}`
        : '0';

    return dom(
      'div',
      {
        className: 'agy-race-card',
        'data-contender-id': c.id,
        'data-winner': isWinner ? 'true' : 'false',
        'data-recommended': isRecommended ? 'true' : 'false',
      },
      dom(
        'div',
        { className: 'agy-race-card-hdr' },
        dom(
          'div',
          { className: 'agy-race-card-title-row' },
          dom('span', { className: 'agy-race-badge', text: c.id.toUpperCase() }),
          dom('strong', { className: 'agy-race-card-name', text: c.label }),
          isWinner ? dom('span', { className: 'agy-race-pill', 'data-tone': 'ok', text: L('★ 胜者', '★ Winner') }) : null,
          isRecommended ? dom('span', { className: 'agy-race-pill', 'data-tone': 'info', text: L('推荐', 'Best') }) : null
        ),
        dom('span', { className: 'agy-race-pill is-xs', 'data-tone': rMeta.tone, text: L(rMeta.zh, rMeta.en) })
      ),
      dom(
        'div',
        { className: 'agy-race-card-meta' },
        dom('code', { className: 'agy-race-mono', text: c.branch }),
        c.headShortSha ? dom('code', { className: 'agy-race-mono', text: c.headShortSha }) : null,
        c.modelHint ? dom('span', { className: 'agy-race-model-tag', text: c.modelHint }) : null,
        dom('span', { className: 'agy-race-elapsed', text: fmtElapsed(c.elapsedMs) })
      ),
      dom(
        'div',
        { className: 'agy-race-verify-strip', 'data-tone': vMeta.tone, 'data-verification-state': c.verificationState },
        dom('span', { className: 'agy-race-pill', 'data-tone': vMeta.tone, text: `${vMeta.icon} ${L(vMeta.zh, vMeta.en)}` }),
        c.commandStats?.lastTestCommand
          ? dom('code', { className: 'agy-race-last-cmd', text: c.commandStats.lastTestCommand, title: c.commandStats.lastTestCommand })
          : null
      ),
      dom(
        'div',
        { className: 'agy-race-kpis' },
        dom(
          'div',
          { className: 'agy-race-kpi' },
          dom('span', { className: 'agy-race-kpi-lbl', text: L('差异', 'Diff') }),
          dom('strong', {
            className: 'agy-race-kpi-val',
            text: `+${c.diffStat?.added || 0} / -${c.diffStat?.deleted || 0} (${c.diffStat?.filesChanged || 0})`,
          })
        ),
        dom(
          'div',
          { className: 'agy-race-kpi' },
          dom('span', { className: 'agy-race-kpi-lbl', text: L('提交/脏', 'Git') }),
          dom('strong', {
            className: 'agy-race-kpi-val',
            text: c.dirtyCount > 0 ? L(`↑${c.ahead} · ${c.dirtyCount}脏`, `↑${c.ahead} · ${c.dirtyCount} dirty`) : `↑${c.ahead} · ${L('干净', 'Clean')}`,
          })
        ),
        dom(
          'div',
          { className: 'agy-race-kpi' },
          dom('span', { className: 'agy-race-kpi-lbl', text: L('审查印章', 'Review') }),
          dom('span', { className: 'agy-race-pill is-xs', 'data-tone': rvTone, text: rvLabel })
        ),
        dom(
          'div',
          { className: 'agy-race-kpi' },
          dom('span', { className: 'agy-race-kpi-lbl', text: L('开销 / 测试', 'Cost / Tests') }),
          dom('strong', { className: 'agy-race-kpi-val', text: `${costText} · ${testsText}` })
        )
      ),
      dom(
        'div',
        { className: 'agy-race-card-acts' },
        c.cid
          ? dom('button', {
              type: 'button',
              className: 'agy-race-btn is-sm',
              'data-agy-race-open-chat': c.id,
              text: L('跳转对话', 'Open Chat'),
              onClick: () => openChatByCid(c.cid),
            })
          : dom('button', {
              type: 'button',
              className: 'agy-race-btn is-sm',
              disabled: !c.briefPrompt,
              text: state.copiedContenderId === c.id ? L('✓ 已复制简报', '✓ Copied Brief') : L('复制简报', 'Copy Brief'),
              onClick: async () => {
                if (!c.briefPrompt) return;
                const ok = await copyText(c.briefPrompt);
                if (ok) {
                  state.copiedContenderId = c.id;
                  render();
                  window.setTimeout(() => {
                    if (!disposed && state.copiedContenderId === c.id) {
                      state.copiedContenderId = '';
                      if (state.open) render();
                    }
                  }, 1800);
                }
              },
            }),
        dom('button', {
          type: 'button',
          className: 'agy-race-btn is-sm',
          'data-agy-race-open-receipt': c.id,
          disabled: !c.worktreeExists,
          text: L('完整回执', 'Receipt'),
          onClick: () => openReceiptForContender(c, race),
        }),
        race.status === 'active'
          ? dom('button', {
              type: 'button',
              className: 'agy-race-btn is-sm is-primary',
              'data-agy-race-select-winner': c.id,
              disabled: !canSelectWinner || state.landing,
              title: !canSelectWinner && disabledReasons ? disabledReasons : '',
              text: L('选为胜者合入…', 'Land Winner…'),
              onClick: () => openWinnerConfirm(c),
            })
          : null
      ),
      !canSelectWinner && race.status === 'active' && disabledReasons
        ? dom('div', { className: 'agy-race-card-hint', text: disabledReasons })
        : null
    );
  }

  function renderArenaView() {
    const wrap = dom('div', { className: 'agy-race-arena', 'data-agy-race-arena': '1' });

    const bar = dom(
      'div',
      { className: 'agy-race-toolbar' },
      state.races.length > 0
        ? dom(
            'select',
            {
              className: 'agy-race-select is-grow',
              'data-agy-race-switcher': '1',
              onChange: (ev) => {
                const nextId = ev.target.value;
                state.confirmWinnerId = '';
                state.landSuccess = null;
                state.pruneWarning = null;
                state.runningCrossTest = false;
                state.crossTestError = '';
                state.mergeLoserTests = false;
                state.mergeLoserTestsTouched = false;
                crossTestReqSeq += 1;
                if (nextId) fetchRaceStatus(nextId, { force: true });
              },
            },
            ...state.races.map((r) =>
              dom('option', {
                value: r.raceId,
                selected: r.raceId === state.activeRaceId,
                text: `${r.slug} (${r.status === 'landed' ? L('已合入', 'Landed') : L('进行中', 'Active')} · ${Array.isArray(r.contenders) ? r.contenders.length : 0}x)`,
              })
            )
          )
        : dom('div', { className: 'agy-race-muted', text: L('暂无赛马记录', 'No races yet') }),
      dom('button', {
        type: 'button',
        className: 'agy-race-btn is-sm',
        disabled: state.loadingStatus || !state.activeRaceId,
        text: L('↻ 刷新对比', '↻ Refresh'),
        onClick: () => state.activeRaceId && fetchRaceStatus(state.activeRaceId, { force: true }),
      }),
      dom('button', {
        type: 'button',
        className: 'agy-race-btn is-sm',
        'data-agy-race-crosstest-btn': '1',
        disabled:
          state.runningCrossTest ||
          state.landing ||
          state.pruning ||
          !state.activeRaceId ||
          state.activeStatus?.race?.status !== 'active',
        text: state.runningCrossTest ? L('交叉测试中…', 'Cross-Testing…') : L('交叉测试 (K×K)', 'Cross-Test (K×K)'),
        onClick: () => handleRunCrossTest(),
      }),
      dom('button', {
        type: 'button',
        className: 'agy-race-btn is-sm',
        disabled: state.pruning || state.landing || !state.activeRaceId,
        'data-agy-race-prune': '1',
        text: state.pruning ? L('清理中…', 'Pruning…') : L('清理赛马', 'Prune'),
        onClick: () => handlePruneRace({ force: false }),
      }),
      dom('button', {
        type: 'button',
        className: 'agy-race-btn is-sm is-primary',
        text: L('+ 新建赛马', '+ New Race'),
        onClick: () => {
          state.view = 'new';
          stopPolling();
          if (!state.userEditedModels) refreshQuotaAwareDefaults();
          render();
        },
      })
    );
    wrap.appendChild(bar);

    if (state.manualModelWarnings.length > 0) {
      const items = state.manualModelWarnings.map((w) => `${w.label} → ${w.requested}`).join('；');
      wrap.appendChild(
        dom('div', {
          className: 'agy-race-banner is-warn',
          'data-agy-race-model-warn': '1',
          text: L(
            `提示：以下参赛者未能自动切换模型（已用当前模型安全启动，未影响原草稿），请在对应对话中手动选择模型：${items}`,
            `Note: auto model switch degraded safely for: ${items}. Select the target model manually in those chats.`
          ),
        })
      );
    }

    if (state.launchError) {
      wrap.appendChild(dom('div', { className: 'agy-race-banner is-warn', text: state.launchError }));
    }

    if (state.loadingStatus && !state.activeStatus) {
      wrap.appendChild(dom('div', { className: 'agy-race-empty', text: L('正在并发汇总各路参赛者确定性回执…', 'Collecting evidence receipts for all contenders…') }));
      return wrap;
    }

    if (state.statusError) {
      wrap.appendChild(dom('div', { className: 'agy-race-banner is-danger', text: state.statusError }));
      return wrap;
    }

    const st = state.activeStatus;
    if (!st || !st.race) {
      wrap.appendChild(
        dom(
          'div',
          { className: 'agy-race-empty' },
          dom('div', { text: L('当前项目暂无活跃的分叉赛马，点击「新建赛马」开始。', 'No active Fork & Race sessions for this repo.') }),
          dom('button', {
            type: 'button',
            className: 'agy-race-btn is-primary',
            text: L('发起首次分叉赛马', 'Start Your First Race'),
            onClick: () => {
              state.view = 'new';
              render();
            },
          })
        )
      );
      return wrap;
    }

    const race = st.race;

    if (race.baselineIncludesSourceWip && race.sourceIsPrimaryCheckout && race.status === 'active') {
      wrap.appendChild(
        dom('div', {
          className: 'agy-race-banner is-info',
          text: L(
            '基线快照已无损包含主工作区未提交改动；合入胜者前请先清理主工作区（否则将触发 main_worktree_dirty 保护）。',
            'Baseline snapshot includes primary checkout WIP; clean primary checkout before landing (otherwise main_worktree_dirty blocks landing).'
          ),
        })
      );
    }

    if (race.dirtySnapshot?.skippedFiles?.length > 0) {
      wrap.appendChild(
        dom('div', {
          className: 'agy-race-sub-note',
          text: L(
            `已按安全规则跳过 ${race.dirtySnapshot.skippedFiles.length} 个未追踪文件（二进制 / 超大文件 / 忽略目录）。`,
            `Skipped ${race.dirtySnapshot.skippedFiles.length} untracked file(s) by safety filter (binary / oversized / excluded dir).`
          ),
        })
      );
    }

    if (state.landSuccess?.ok) {
      const lr = state.landSuccess.landResult || {};
      const cleanedCnt = (state.landSuccess.losersCleaned || []).length;
      const keptList = state.landSuccess.losersKept || [];
      wrap.appendChild(
        dom(
          'div',
          { className: 'agy-race-banner is-ok', 'data-agy-race-landed': '1' },
          dom('strong', {
            text: L(
              `✓ 胜者已合入 ${lr.baseBranch || race.baseBranch} @ ${lr.landedShortSha || ''}（清理 ${cleanedCnt} 个败者，保留 ${keptList.length} 个）`,
              `✓ Winner landed into ${lr.baseBranch || race.baseBranch} @ ${lr.landedShortSha || ''} (${cleanedCnt} loser(s) pruned, ${keptList.length} kept)`
            ),
          }),
          keptList.length > 0
            ? dom('button', {
                type: 'button',
                className: 'agy-race-btn is-sm',
                disabled: state.pruning,
                text: L('强制清理残留败者工作树', 'Force Prune Remaining Losers'),
                onClick: () => handlePruneRace({ force: true }),
              })
            : null
        )
      );
    }

    if (state.pruneWarning) {
      const keptDesc = (state.pruneWarning.keptContenders || [])
        .map((k) => `${k.branch || k.contenderId} (${k.reason})`)
        .join('；');
      wrap.appendChild(
        dom(
          'div',
          { className: 'agy-race-banner is-warn', 'data-agy-race-prune-warn': '1' },
          dom('div', {
            text: keptDesc
              ? L(`已保护未合入或脏工作树：${keptDesc}`, `Protected dirty/unmerged worktrees: ${keptDesc}`)
              : state.pruneWarning.error,
          }),
          state.pruneWarning.requiresForce
            ? dom('button', {
                type: 'button',
                className: 'agy-race-btn is-sm is-danger',
                'data-agy-race-force-prune': '1',
                disabled: state.pruning,
                text: L('确认强制清理全部残留工作树', 'Force Prune Remaining Worktrees'),
                onClick: () => handlePruneRace({ force: true }),
              })
            : null
        )
      );
    }

    wrap.appendChild(
      dom(
        'div',
        { className: 'agy-race-prompt-box' },
        dom('span', { className: 'agy-race-prompt-lbl', text: L('赛马任务', 'Task') }),
        dom('span', { className: 'agy-race-prompt-txt', text: race.prompt })
      )
    );

    if (state.confirmWinnerId && race.status === 'active') {
      const confirmPanel = renderWinnerConfirmPanel(st);
      if (confirmPanel) wrap.appendChild(confirmPanel);
    }

    const crossTestPanel = renderCrossTestMatrixPanel({
      crossTest: race.crossTestResult || null,
      contenders: st.contenders || [],
      error: state.crossTestError,
      running: state.runningCrossTest,
    });
    if (crossTestPanel) wrap.appendChild(crossTestPanel);

    const contenders = Array.isArray(st.contenders) ? st.contenders : [];
    const grid = dom(
      'div',
      { className: 'agy-race-grid', 'data-cols': String(Math.min(3, Math.max(2, contenders.length))) },
      ...contenders.map((c) => renderContenderCard(c, st))
    );
    wrap.appendChild(grid);

    return wrap;
  }

  function render() {
    const el = ensureHost();
    if (!el) return;
    setAttr(el, 'data-open', state.open ? 'true' : 'false');
    if (!state.open) {
      el.textContent = '';
      clearBackdrop();
      return;
    }
    const prevBodyScroll = el.querySelector('.agy-race-body')?.scrollTop || 0;

    const dialog = dom(
      'div',
      {
        className: 'agy-race-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': L('工作树分叉赛马竞技场', 'Worktree Fork & Race Arena'),
        onClick: (ev) => ev.stopPropagation(),
      },
      dom(
        'div',
        { className: 'agy-race-hdr' },
        dom(
          'div',
          { className: 'agy-race-hdr-l' },
          dom('div', { className: 'agy-race-title', text: L('工作树分叉赛马 · Fork & Race Arena', 'Worktree Fork & Race Arena') }),
          dom('div', {
            className: 'agy-race-subtitle',
            text: state.params?.projectName || state.params?.repoRoot || '',
          })
        ),
        dom(
          'div',
          { className: 'agy-race-hdr-r' },
          dom(
            'div',
            { className: 'agy-race-tabs', role: 'tablist' },
            dom('button', {
              type: 'button',
              className: 'agy-race-tab',
              role: 'tab',
              'aria-selected': state.view === 'new' ? 'true' : 'false',
              disabled: state.launching || state.landing,
              text: L('发起赛马', 'New Race'),
              onClick: () => {
                state.view = 'new';
                stopPolling();
                if (!state.userEditedModels) refreshQuotaAwareDefaults();
                render();
              },
            }),
            dom('button', {
              type: 'button',
              className: 'agy-race-tab',
              role: 'tab',
              'aria-selected': state.view === 'arena' ? 'true' : 'false',
              disabled: state.launching || state.landing,
              text: L(`竞技场 (${state.races.length})`, `Arena (${state.races.length})`),
              onClick: () => {
                state.view = 'arena';
                if (!state.activeRaceId && state.races[0]) state.activeRaceId = state.races[0].raceId;
                if (state.activeRaceId) fetchRaceStatus(state.activeRaceId, { force: true });
                else render();
              },
            })
          ),
          dom('button', {
            type: 'button',
            className: 'agy-race-icon-btn',
            title: L('关闭', 'Close'),
            'aria-label': L('关闭', 'Close'),
            disabled: state.launching || state.landing,
            text: '✕',
            onClick: () => close(),
          })
        )
      ),
      dom('div', { className: 'agy-race-body' }, state.view === 'new' ? renderLaunchForm() : renderArenaView())
    );

    if (!backdropEl || backdropEl.parentElement !== el) {
      clearBackdrop();
      backdropEl = dom('div', { className: 'agy-race-backdrop' });
      backdropGuard = bindBackdropDismiss(backdropEl, {
        canClose: () => !state.launching && !state.landing,
        onClose: () => close(),
      });
      el.replaceChildren(backdropEl);
    }
    backdropEl.replaceChildren(dialog);
    if (prevBodyScroll > 0) {
      const nextBody = backdropEl.querySelector('.agy-race-body');
      if (nextBody) nextBody.scrollTop = prevBodyScroll;
    }
  }

  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('agy:open-fork-race', onOpenEvent);

  const openFn = (opts) => open(opts);
  const publicApi = { open, close, isOpen: () => state.open };
  if (typeof window !== 'undefined') {
    window.__agyOpenForkRace = openFn;
    window.__agyForkRace = publicApi;
  }

  return {
    topics: ['route'],
    write() {
      const zhNow = isZhUi();
      if (zhNow !== lastLangZh) {
        lastLangZh = zhNow;
        if (state.open) render();
      }
    },
    open,
    close,
    dispose() {
      disposed = true;
      stopPolling();
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('agy:open-fork-race', onOpenEvent);
      clearBackdrop();
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
      }
      if (typeof window !== 'undefined') {
        if (window.__agyOpenForkRace === openFn) window.__agyOpenForkRace = null;
        if (window.__agyForkRace === publicApi) window.__agyForkRace = null;
      }
    },
  };
}
