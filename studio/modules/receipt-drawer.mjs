/**
 * AGY Studio v2.0 — Desktop Evidence Receipt & Headless Worktree Landing Drawer (#agy-receipt-drawer)
 *
 * Invariants:
 * - Registered on single MagaKernel root observer (zero extra MutationObservers).
 * - Root host carries `data-maga-own="1"` and is whitelisted in `OWN_HOST_IDS`.
 * - Pure DOM construction (`createElement` + `textContent`, zero unsafe HTML injection).
 * - Bilingual EN/ZH i18n via `studio/core/env.mjs` `L()`.
 */
import { markOwn, setAttr } from '../core/dom.mjs';
import { isZhUi, L } from '../core/env.mjs';
import { collectLiveActiveConversationCids } from '../shared/live-conversations.mjs';
import { bindBackdropDismiss, defaultCommitMessage, dom, fmtRelTime } from '../shared/modal-kit.mjs';
import { fmtTokens } from './usage-card-core.mjs';

export const RECEIPT_DRAWER_ID = 'agy-receipt-drawer';

const VERIFICATION_META = {
  passed: { tone: 'ok', icon: '✓', zh: '已通过测试验证', en: 'Verified' },
  failed: { tone: 'danger', icon: '✕', zh: '测试失败', en: 'Tests Failed' },
  unverified_after_edit: { tone: 'warn', icon: '⚠', zh: '改后未复测', en: 'Unverified After Edit' },
  no_tests: { tone: 'neutral', icon: '○', zh: '未运行测试', en: 'No Test Runs' },
};

const LAND_REASON_LABELS = {
  not_linked_worktree: ['当前位于主工作区（仅隔离 Worktree 支持一键合入）', 'Primary checkout (only linked worktrees can be landed)'],
  detached_head: ['Worktree 处于游离 HEAD 状态', 'Worktree is in detached HEAD state'],
  protected_branch: ['受保护分支禁止直接合入', 'Protected branch cannot be landed'],
  same_branch: ['与主干分支相同', 'Same as base branch'],
  worktree_dirty: ['Worktree 存在未提交改动，请先提交或暂存', 'Worktree has uncommitted changes'],
  main_worktree_dirty: ['主工作区存在未提交改动，已阻止合入以保护主仓', 'Primary checkout is dirty; landing blocked'],
  nothing_to_land: ['当前分支相比主干暂无新提交', 'No commits ahead of base branch'],
  main_detached_head: ['主工作区处于游离 HEAD', 'Primary checkout is in detached HEAD'],
  git_status_failed: ['读取 Git 状态失败', 'Failed to read Git status'],
  main_git_status_failed: ['读取主仓 Git 状态失败', 'Failed to read primary checkout Git status'],
  no_git_repo: ['当前对话未绑定本地 Git 仓库', 'No Git repository bound'],
};

const WARNING_LABELS = {
  masked_test_exit_code: ['检测到管道或 || 掩码退出码，不计为通过', 'Masked test exit code (pipe / || / ;) — not counted as passed'],
  unpaired_test_step: ['部分步骤计数不匹配，已降级为未验证', 'Transcript step mismatch — degraded safely'],
  disk_mtime: ['提示：工作区脏文件磁盘时间戳晚于最近测试', 'Advisory: dirty file mtime is newer than last test'],
  shell_mutation_after_test: ['提示：测试后检测到 Shell 修改命令', 'Advisory: shell mutation command ran after last test'],
  tests_in_other_worktree_ignored: ['已忽略在其他工作树中运行的测试命令', 'Ignored test runs executed in another worktree'],
  test_still_running: ['存在仍在运行中的测试任务', 'A test command is still running'],
  anti_cheat_violations: ['检测到疑似测试弱化或删减断言（请核查上方防作弊告警）', 'Suspicious test weakening or assertion removals detected'],
};

const ANTI_CHEAT_LABELS = {
  readonly_test_modified: ['只读盲测文件被改动', 'Read-only test modified'],
  protected_governance_modified: ['受保护钩子/规则被改动', 'Protected governance modified'],
  test_skipped_or_only: ['新增 .skip/.only/.todo', 'Introduced .skip/.only/.todo'],
  test_timeout_inflated: ['异常拉高测试超时阈值', 'Test timeout inflated'],
  assertion_weakened: ['严格断言被弱化', 'Strict assertions weakened'],
  assertion_count_decreased: ['测试断言总数净减少', 'Total test assertions decreased'],
};

function normalizeModelKey(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  if (s.includes('opus')) return 'opus';
  if (s.includes('carbon')) return 'carbon';
  if (s.includes('neon')) return 'neon';
  if (s.includes('hydrogen')) return 'hydrogen';
  if (s.includes('sonnet')) return 'sonnet';
  return s.replace(/\s+/g, '');
}

async function copyClipboardText(text) {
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
    ta.className = 'agy-rcpt-sr-copy';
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

export function createReceiptDrawerRuntime({ rpcCall } = {}) {
  let disposed = false;
  let hostEl = null;
  let backdropEl = null;
  let backdropGuard = null;
  let reqSeq = 0;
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
    loading: false,
    error: '',
    params: null,
    receipt: null,
    copyStatus: 'idle', // 'idle' | 'copying' | 'copied' | 'failed'
    confirmOpen: false,
    landMode: 'merge',
    commitMessage: '',
    deleteBranch: true,
    landing: false,
    landError: '',
    landErrorCode: '',
    landRecommendedMode: '',
    landResult: null,
  };

  const callRpc = (action, payload, timeoutMs = 15_000) => {
    const fn = typeof rpcCall === 'function' ? rpcCall : window.__agProjectCall;
    if (typeof fn !== 'function') {
      return Promise.resolve({ ok: false, error: 'daemon_rpc_unavailable' });
    }
    return Promise.resolve(fn(action, payload, timeoutMs));
  };

  function ensureHost() {
    if (hostEl && hostEl.isConnected) return hostEl;
    const existing = document.getElementById(RECEIPT_DRAWER_ID);
    if (existing) {
      hostEl = existing;
      markOwn(hostEl);
      return hostEl;
    }
    if (!document.body) return null;
    hostEl = document.createElement('div');
    hostEl.id = RECEIPT_DRAWER_ID;
    hostEl.setAttribute('data-ag-i18n-ignore', '1');
    hostEl.setAttribute('data-open', 'false');
    markOwn(hostEl);
    document.body.appendChild(hostEl);
    return hostEl;
  }

  function formatLandError(res) {
    const code = String(res?.error || 'land_failed');
    if (code === 'git_commit_blocked_by_hook') {
      return L(
        '仓库 pre-commit 钩子拦截了主分支 Squash 提交（已安全回滚主仓）。建议改用 Merge (--no-ff) 合入。',
        'Repository pre-commit hook blocked direct squash commit on main (safely rolled back). Use Merge (--no-ff) instead.'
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
        '该 Worktree 仍有对话或子代理正在运行中，已阻止合入。请等待任务结束后重试。',
        'A conversation or subagent is still running in this worktree; wait for completion before landing.'
      );
    }
    if (code === 'active_state_check_failed') {
      return L(
        '无法校验该 Worktree 绑定对话的运行状态，为防误合已中止。请刷新回执后重试。',
        'Unable to verify bound conversation status; landing aborted safely. Refresh receipt and retry.'
      );
    }
    if (code === 'worktree_dirty') return L('Worktree 存在未提交改动，已中止合入。', 'Worktree is dirty; landing aborted.');
    if (code === 'main_worktree_dirty') return L('主工作区存在未提交改动，已中止合入以保护主仓。', 'Primary checkout is dirty; landing aborted.');
    if (code === 'head_sha_mismatch') return L('分支 HEAD 在查看回执后已变化，请刷新回执后重试。', 'Branch HEAD changed since receipt loaded; refresh and retry.');
    if (code === 'git_too_old') return L('本机 Git 版本低于 2.38，不支持无副作用冲突预检。', 'Git >= 2.38 required for non-mutating conflict check.');
    if (code === 'git_index_locked') {
      return L(
        '检测到 .git/index.lock 存在：请先确认没有正在运行的 git 进程，再手动删除 .git/index.lock 后重试。',
        'Found .git/index.lock: confirm no git process is running, then remove .git/index.lock and retry.'
      );
    }
    if (code === 'git_timeout_check_index_lock') {
      return L(
        'Git 合入或钩子执行超时：请确认后台无残留 git/hook 进程后，检查并清理 .git/index.lock 再重试。',
        'Git merge or hook timed out: verify no git/hook process is still running, check/remove .git/index.lock, then retry.'
      );
    }
    if (code === 'land_postcondition_failed' && res?.landed && res?.landedShortSha) {
      return L(
        `注意：提交 ${res.landedShortSha} 已落盘，但主分支 HEAD 在合入期间发生并发变更，请核查 git log 后再决定后续清理。`,
        `Note: commit ${res.landedShortSha} landed, but main HEAD moved concurrently; verify git log before cleaning up.`
      );
    }
    if (code === 'repo_landing_busy') return L('该仓库正在执行另一项合入操作，请稍后再试。', 'Another landing operation is active for this repo.');
    return res?.detail ? `${code}: ${res.detail}` : code;
  }

  async function fetchReceipt({ force = false } = {}) {
    if (!state.params || disposed) return;
    const seq = ++reqSeq;
    state.loading = true;
    state.error = '';
    render();
    try {
      const res = await callRpc(
        'getEvidenceReceipt',
        {
          cid: state.params.cid || '',
          repoRoot: state.params.repoRoot || '',
          worktreePath: state.params.worktreePath || '',
          dirPath: state.params.dirPath || state.params.repoRoot || '',
          force,
        },
        15_000
      );
      if (disposed || seq !== reqSeq || !state.open) return;
      if (!res || !res.ok) {
        state.receipt = null;
        state.error = String(res?.error || L('读取交付回执失败', 'Failed to load evidence receipt'));
      } else {
        state.receipt = res;
        state.landMode = res.landEligibility?.recommendedMode === 'squash' ? 'squash' : 'merge';
        state.commitMessage = defaultCommitMessage(res, state.landMode);
        state.landError = '';
        state.landErrorCode = '';
        state.landRecommendedMode = '';
      }
    } catch (err) {
      if (disposed || seq !== reqSeq || !state.open) return;
      state.receipt = null;
      state.error = String(err?.message || err || 'receipt_error');
    } finally {
      if (!disposed && seq === reqSeq) {
        state.loading = false;
        render();
      }
    }
  }

  async function handleCopyMarkdown() {
    if (!state.params || state.copyStatus === 'copying') return;
    state.copyStatus = 'copying';
    render();
    try {
      const res = await callRpc(
        'exportReceiptMarkdown',
        {
          cid: state.params.cid || '',
          repoRoot: state.params.repoRoot || '',
          worktreePath: state.params.worktreePath || '',
          dirPath: state.params.dirPath || state.params.repoRoot || '',
          lang: isZhUi() ? 'zh' : 'en',
        },
        12_000
      );
      const md = res?.ok && typeof res.markdown === 'string' ? res.markdown : '';
      const copied = md ? await copyClipboardText(md) : false;
      state.copyStatus = copied ? 'copied' : 'failed';
    } catch {
      state.copyStatus = 'failed';
    }
    render();
    window.setTimeout(() => {
      if (!disposed && (state.copyStatus === 'copied' || state.copyStatus === 'failed')) {
        state.copyStatus = 'idle';
        if (state.open) render();
      }
    }, 2200);
  }

  async function handleConfirmLand(overrideMode = '') {
    const r = state.receipt;
    if (!r || !r.landEligibility?.canLand || state.landing) return;
    const mode = overrideMode || state.landMode;
    if (overrideMode) {
      state.landMode = overrideMode;
      if (!state.commitMessage.trim() || state.commitMessage.includes('squash-merge')) {
        state.commitMessage = defaultCommitMessage(r, overrideMode);
      }
    }
    state.landing = true;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    render();
    try {
      const activeConversationCids = collectLiveActiveConversationCids();
      const res = await callRpc(
        'landWorktreeFromReceipt',
        {
          repoRoot: r.repoRoot,
          worktreePath: r.worktreePath,
          branch: r.branch,
          mode,
          commitMessage: state.commitMessage.trim(),
          deleteBranch: state.deleteBranch,
          removeWorktree: state.deleteBranch,
          cid: r.cid || '',
          expectedHeadSha: r.headSha || '',
          ...(Array.isArray(activeConversationCids) ? { activeConversationCids } : {}),
        },
        130_000
      );
      if (disposed || !state.open) return;
      if (!res || !res.ok) {
        state.landError = formatLandError(res);
        state.landErrorCode = String(res?.error || '');
        state.landRecommendedMode = String(res?.recommendedMode || '');
      } else {
        state.landResult = res;
        state.confirmOpen = false;
        try {
          state.params?.onLanded?.(res);
        } catch {}
        try {
          window.dispatchEvent(new CustomEvent('agy:receipt-landed', { detail: res }));
        } catch {}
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

  function open(params = {}) {
    if (disposed) return;
    state.open = true;
    state.params = {
      cid: String(params.cid || params.cascadeId || '').trim(),
      repoRoot: String(params.repoRoot || params.dirPath || '').trim(),
      worktreePath: String(params.worktreePath || '').trim(),
      dirPath: String(params.dirPath || params.repoRoot || '').trim(),
      title: String(params.title || '').trim(),
      autoConfirmLand: Boolean(params.autoConfirmLand),
      onLanded: typeof params.onLanded === 'function' ? params.onLanded : null,
    };
    state.receipt = null;
    state.error = '';
    state.copyStatus = 'idle';
    state.confirmOpen = Boolean(params.autoConfirmLand);
    state.landing = false;
    state.landError = '';
    state.landErrorCode = '';
    state.landRecommendedMode = '';
    state.landResult = null;
    ensureHost();
    fetchReceipt({ force: true });
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.confirmOpen = false;
    render();
  }

  function onKeyDown(ev) {
    if (!state.open || ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    if (state.confirmOpen && !state.landing) {
      state.confirmOpen = false;
      render();
      return;
    }
    if (!state.landing) close();
  }

  function onOpenEvent(ev) {
    open(ev?.detail || {});
  }

  function renderConfirmationPanel(r) {
    const isUnverified = r.verificationState !== 'passed';
    const warnBanner = isUnverified
      ? dom('div', {
          className: 'agy-rcpt-confirm-warn',
          text: L(
            `注意：当前验证状态为「${VERIFICATION_META[r.verificationState]?.zh || r.verificationState}」，确认仍要直接合入主干吗？`,
            `Warning: verification state is "${VERIFICATION_META[r.verificationState]?.en || r.verificationState}". Confirm landing anyway?`
          ),
        })
      : null;

    const acFailed = Boolean(r.antiCheat?.available && r.antiCheat.passed === false);
    const antiCheatWarnBanner = acFailed
      ? dom('div', {
          className: 'agy-rcpt-confirm-warn is-danger',
          'data-agy-rcpt-confirm-anticheat': '1',
          text: L(
            '注意：测试防作弊检测到断言减少/弱化或跳过标记，请先核查上述异常后再确认合入。',
            'Warning: test anti-cheat flagged removed/weakened assertions or skipped tests; verify alerts before landing.'
          ),
        })
      : null;

    const diffLine = dom('div', {
      className: 'agy-rcpt-confirm-summary',
      text: L(
        `目标：${r.branch} → ${r.baseBranch} · ↑${r.ahead} 提交 · ${r.diffStat?.filesChanged || 0} 文件 (+${r.diffStat?.added || 0} / -${r.diffStat?.deleted || 0})`,
        `Target: ${r.branch} → ${r.baseBranch} · ↑${r.ahead} commits · ${r.diffStat?.filesChanged || 0} files (+${r.diffStat?.added || 0} / -${r.diffStat?.deleted || 0})`
      ),
    });

    const squashBlockedByGuard = Boolean(r.landEligibility?.hasPreCommitMainGuard);
    const modeSeg = dom(
      'div',
      { className: 'agy-rcpt-mode-seg', role: 'radiogroup', 'aria-label': L('合入方式', 'Merge mode') },
      dom('button', {
        type: 'button',
        className: 'agy-rcpt-mode-btn',
        role: 'radio',
        'aria-checked': state.landMode === 'squash' ? 'true' : 'false',
        disabled: state.landing || squashBlockedByGuard,
        title: squashBlockedByGuard
          ? L('仓库主分支 pre-commit 守卫禁止无 MERGE_HEAD 提交，已自动锁定为 Merge (--no-ff)', 'Disabled: protected-main pre-commit hook requires Merge (--no-ff)')
          : '',
        text: L('Squash 压缩合入', 'Squash & Merge'),
        onClick: () => {
          if (squashBlockedByGuard) return;
          state.landMode = 'squash';
          state.commitMessage = defaultCommitMessage(r, 'squash');
          render();
        },
      }),
      dom('button', {
        type: 'button',
        className: 'agy-rcpt-mode-btn',
        role: 'radio',
        'aria-checked': state.landMode === 'merge' ? 'true' : 'false',
        disabled: state.landing,
        text: L('Merge (--no-ff)', 'Merge (--no-ff)'),
        onClick: () => {
          state.landMode = 'merge';
          state.commitMessage = defaultCommitMessage(r, 'merge');
          render();
        },
      })
    );

    const hookHint = squashBlockedByGuard
      ? dom('div', {
          className: 'agy-rcpt-inline-note',
          text: L(
            '检测到仓库主分支 pre-commit 守卫，已自动选用 Merge (--no-ff) 以避免触发主仓脏改动与钩子拦截。',
            'Protected-main pre-commit hook detected — locked to Merge (--no-ff) to keep primary checkout untouched.'
          ),
        })
      : null;

    const msgInput = dom('input', {
      type: 'text',
      className: 'agy-rcpt-input',
      value: state.commitMessage,
      disabled: state.landing,
      placeholder: L('输入合入提交说明…', 'Commit message…'),
      onInput: (ev) => {
        state.commitMessage = ev.target.value;
      },
    });

    const cleanLabel = dom(
      'label',
      { className: 'agy-rcpt-check' },
      dom('input', {
        type: 'checkbox',
        checked: state.deleteBranch,
        disabled: state.landing,
        onChange: (ev) => {
          state.deleteBranch = Boolean(ev.target.checked);
        },
      }),
      dom('span', {
        text: L('合入后自动清理此 Worktree 并删除已合入分支（绝不执行 git push）', 'Clean up worktree & delete branch after landing (never runs git push)'),
      })
    );

    const errBox = state.landError
      ? dom(
          'div',
          { className: 'agy-rcpt-err-box' },
          dom('div', { text: state.landError }),
          state.landRecommendedMode === 'merge'
            ? dom('button', {
                type: 'button',
                className: 'agy-rcpt-btn is-primary is-sm',
                disabled: state.landing,
                text: L('改用 Merge (--no-ff) 合入', 'Retry with Merge (--no-ff)'),
                onClick: () => handleConfirmLand('merge'),
              })
            : null
        )
      : null;

    return dom(
      'div',
      { className: 'agy-rcpt-confirm-panel', 'data-agy-rcpt-confirm': '1' },
      dom('div', { className: 'agy-rcpt-confirm-title', text: L('确认无头合入主干', 'Confirm Headless Worktree Landing') }),
      diffLine,
      warnBanner,
      antiCheatWarnBanner,
      modeSeg,
      hookHint,
      msgInput,
      cleanLabel,
      errBox,
      dom(
        'div',
        { className: 'agy-rcpt-confirm-acts' },
        dom('button', {
          type: 'button',
          className: 'agy-rcpt-btn',
          disabled: state.landing,
          text: L('取消', 'Cancel'),
          onClick: () => {
            state.confirmOpen = false;
            state.landError = '';
            render();
          },
        }),
        dom('button', {
          type: 'button',
          className: 'agy-rcpt-btn is-primary',
          'data-agy-rcpt-land-exec': '1',
          disabled: state.landing,
          text: state.landing ? L('正在合入…', 'Landing…') : L('确认合入主干', 'Confirm Land'),
          onClick: () => handleConfirmLand(),
        })
      )
    );
  }

  function renderBody() {
    if (state.loading) {
      return dom('div', { className: 'agy-rcpt-empty', text: L('正在采集本地确定性交付证据…', 'Collecting deterministic delivery evidence…') });
    }
    if (state.error) {
      return dom(
        'div',
        { className: 'agy-rcpt-empty' },
        dom('div', { className: 'agy-rcpt-err-box', text: state.error }),
        dom('button', {
          type: 'button',
          className: 'agy-rcpt-btn',
          text: L('重试', 'Retry'),
          onClick: () => fetchReceipt({ force: true }),
        })
      );
    }
    const r = state.receipt;
    if (!r) return dom('div', { className: 'agy-rcpt-empty', text: L('暂无回执数据', 'No receipt available') });

    const body = dom('div', { className: 'agy-rcpt-body' });

    if (state.landResult?.ok) {
      const lr = state.landResult;
      body.appendChild(
        dom(
          'div',
          { className: 'agy-rcpt-success-banner', 'data-agy-rcpt-landed': '1' },
          dom('strong', {
            text: L(
              `✓ 已合入 ${lr.baseBranch} @ ${lr.landedShortSha} (${lr.mode})`,
              `✓ Landed into ${lr.baseBranch} @ ${lr.landedShortSha} (${lr.mode})`
            ),
          }),
          dom('div', {
            className: 'agy-rcpt-subtext',
            text: [
              lr.worktreeRemoved ? L('工作树已清理', 'Worktree removed') : L('工作树保留', 'Worktree kept'),
              lr.branchDeleted ? L('分支已删除', 'Branch deleted') : '',
              lr.cleanupWarning ? `(${lr.cleanupWarning})` : '',
            ]
              .filter(Boolean)
              .join(' · '),
          })
        )
      );
    }

    // Verification status card
    const vMeta = VERIFICATION_META[r.verificationState] || VERIFICATION_META.no_tests;
    const vSubtitle =
      r.verificationState === 'unverified_after_edit' && r.commandStats?.lastEditPath
        ? L(`最近编辑：${r.commandStats.lastEditPath}`, `Last edited: ${r.commandStats.lastEditPath}`)
        : r.commandStats?.lastTestCommand
          ? `${L('最近测试', 'Last test')}: ${r.commandStats.lastTestCommand}`
          : L('仅采信 transcript_full.jsonl 中实跑命令退出码', 'Strictly derived from executed run_command exit codes');

    const ac = r.antiCheat || null;
    const antiCheatPill = ac?.available
      ? ac.passed === false
        ? dom('span', {
            className: 'agy-rcpt-pill',
            'data-tone': 'danger',
            'data-agy-rcpt-anticheat': 'failed',
            text: L(
              `✕ 防作弊告警 (${Array.isArray(ac.violations) ? ac.violations.length : 0})`,
              `✕ Anti-Cheat Alert (${Array.isArray(ac.violations) ? ac.violations.length : 0})`
            ),
          })
        : Number(ac.testFilesTouched || 0) > 0
          ? dom('span', {
              className: 'agy-rcpt-pill',
              'data-tone': 'ok',
              'data-agy-rcpt-anticheat': 'passed',
              text: L(
                `✓ 防作弊通过 (+${ac.assertionsAdded || 0}/-${ac.assertionsRemoved || 0})`,
                `✓ Anti-Cheat OK (+${ac.assertionsAdded || 0}/-${ac.assertionsRemoved || 0})`
              ),
            })
          : null
      : null;

    body.appendChild(
      dom(
        'div',
        { className: 'agy-rcpt-verify-card', 'data-tone': vMeta.tone, 'data-verification-state': r.verificationState },
        dom(
          'div',
          { className: 'agy-rcpt-verify-row' },
          dom('span', { className: 'agy-rcpt-pill', 'data-tone': vMeta.tone, text: `${vMeta.icon} ${L(vMeta.zh, vMeta.en)}` }),
          antiCheatPill,
          dom('span', { className: 'agy-rcpt-pill', 'data-tone': 'neutral', text: `G${Number(r.compactionGen || 0)}` }),
          r.headShortSha ? dom('span', { className: 'agy-rcpt-mono-tag', text: r.headShortSha }) : null
        ),
        dom('div', { className: 'agy-rcpt-verify-sub', text: vSubtitle })
      )
    );

    if (ac?.available && ac.passed === false && Array.isArray(ac.violations) && ac.violations.length > 0) {
      const acWrap = dom('div', {
        className: 'agy-rcpt-anticheat-list',
        'data-agy-rcpt-anticheat-list': '1',
      });
      acWrap.appendChild(
        dom('div', {
          className: 'agy-rcpt-anticheat-hdr',
          text: L('测试防作弊异常明细：', 'Test anti-cheat alerts:'),
        })
      );
      for (const v of ac.violations.slice(0, 8)) {
        const pair = ANTI_CHEAT_LABELS[v.code];
        const codeLbl = pair ? L(pair[0], pair[1]) : String(v.code || 'alert');
        acWrap.appendChild(
          dom(
            'div',
            { className: 'agy-rcpt-anticheat-item' },
            dom('span', { className: 'agy-rcpt-pill is-xs', 'data-tone': 'danger', text: codeLbl }),
            v.file ? dom('code', { className: 'agy-rcpt-mono-tag', text: v.file }) : null,
            v.detail ? dom('span', { text: v.detail }) : null
          )
        );
      }
      body.appendChild(acWrap);
    }

    if (Array.isArray(r.warnings) && r.warnings.length > 0) {
      const warnWrap = dom('div', { className: 'agy-rcpt-warnings' });
      for (const w of r.warnings) {
        const pair = WARNING_LABELS[w];
        warnWrap.appendChild(
          dom('div', { className: 'agy-rcpt-warn-item', text: `• ${pair ? L(pair[0], pair[1]) : w}` })
        );
      }
      body.appendChild(warnWrap);
    }

    // KPI grid
    const rv = r.reviewVerdict || {};
    const rvTone =
      rv.status === 'approved' || rv.status === 'audited'
        ? rv.staleAfterEdit
          ? 'warn'
          : 'ok'
        : rv.status === 'pending' || rv.status === 'revised'
          ? 'warn'
          : rv.status === 'hold'
            ? 'danger'
            : 'neutral';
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

    const costVal = r.cost?.available
      ? `${fmtTokens(r.cost.self?.totalTokens)} (${r.cost.self?.sessionCacheRate || 0}% cache)`
      : '—';

    body.appendChild(
      dom(
        'div',
        { className: 'agy-rcpt-kpi-grid' },
        dom(
          'div',
          { className: 'agy-rcpt-kpi' },
          dom('span', { className: 'agy-rcpt-kpi-lbl', text: L('代码差异', 'Diff Stat') }),
          dom('strong', {
            className: 'agy-rcpt-kpi-val',
            text: `+${r.diffStat?.added || 0} / -${r.diffStat?.deleted || 0} (${r.diffStat?.filesChanged || 0})`,
          })
        ),
        dom(
          'div',
          { className: 'agy-rcpt-kpi' },
          dom('span', { className: 'agy-rcpt-kpi-lbl', text: L('工作区', 'Worktree') }),
          dom('strong', {
            className: 'agy-rcpt-kpi-val',
            text:
              r.dirtyCount > 0
                ? L(`${r.dirtyCount} 未提交 · ↑${r.ahead}`, `${r.dirtyCount} dirty · ↑${r.ahead}`)
                : L(`干净 · ↑${r.ahead} / ↓${r.behind}`, `Clean · ↑${r.ahead} / ↓${r.behind}`),
          })
        ),
        dom(
          'div',
          { className: 'agy-rcpt-kpi' },
          dom('span', { className: 'agy-rcpt-kpi-lbl', text: L('审查印章', 'Review Gate') }),
          dom('span', { className: 'agy-rcpt-pill', 'data-tone': rvTone, text: rvLabel })
        ),
        dom(
          'div',
          { className: 'agy-rcpt-kpi' },
          dom('span', { className: 'agy-rcpt-kpi-lbl', text: L('SQLite 开销', 'Token Cost') }),
          dom('strong', { className: 'agy-rcpt-kpi-val', text: costVal })
        )
      )
    );

    const rvHistory = Array.isArray(rv.history) ? rv.history : [];
    const execModel = String(r.executionModel || '').trim();
    const reviewerName = String(rv.reviewer || '').trim();
    if (execModel || reviewerName || rvHistory.length > 0) {
      const execKey = normalizeModelKey(execModel);
      const revKey = normalizeModelKey(reviewerName);
      const isCrossModel = Boolean(execKey && revKey && execKey !== revKey);
      body.appendChild(
        dom(
          'div',
          { className: 'agy-rcpt-provenance', 'data-agy-rcpt-provenance': '1' },
          dom('span', {
            className: 'agy-rcpt-prov-item',
            text: `${L('执行模型', 'Exec')}: ${execModel || '—'}`,
          }),
          dom('span', {
            className: 'agy-rcpt-prov-item',
            text: `${L('审查模型', 'Review')}: ${reviewerName || '—'}`,
          }),
          isCrossModel
            ? dom('span', {
                className: 'agy-rcpt-pill is-xs',
                'data-tone': 'ok',
                'data-agy-rcpt-cross-model': '1',
                text: L('跨模型互审 ✓', 'Cross-Model ✓'),
              })
            : null,
          rvHistory.length > 1
            ? dom('span', {
                className: 'agy-rcpt-pill is-xs',
                'data-tone': 'neutral',
                text: L(`${rvHistory.length} 轮审查`, `${rvHistory.length} reviews`),
              })
            : null
        )
      );
    }

    // Inline confirmation panel when triggered
    if (state.confirmOpen && !state.landResult?.ok) {
      body.appendChild(renderConfirmationPanel(r));
    }

    // Executed commands section
    const cmds = Array.isArray(r.commands) ? r.commands : [];
    body.appendChild(
      dom('div', {
        className: 'agy-rcpt-sec-hdr',
        text: L(
          `实跑命令 (${r.commandStats?.testRuns || 0} 测试 / ${r.commandStats?.total || 0} 总计)`,
          `Executed Commands (${r.commandStats?.testRuns || 0} tests / ${r.commandStats?.total || 0} total)`
        ),
      })
    );
    if (cmds.length === 0) {
      body.appendChild(dom('div', { className: 'agy-rcpt-muted', text: L('未在对话日志中记录到实跑命令。', 'No executed commands found in transcript.') }));
    } else {
      const cmdList = dom('div', { className: 'agy-rcpt-list' });
      for (const c of cmds.slice(-12).reverse()) {
        const tone = c.status === 'passed' ? 'ok' : c.status === 'failed' ? 'danger' : c.status === 'unverified' ? 'warn' : 'neutral';
        const rcText = c.exitCode === null || c.exitCode === undefined ? c.status : `rc=${c.exitCode}`;
        cmdList.appendChild(
          dom(
            'div',
            { className: 'agy-rcpt-cmd-row' },
            dom('span', { className: 'agy-rcpt-pill is-xs', 'data-tone': tone, text: rcText }),
            c.isTestCommand ? dom('span', { className: 'agy-rcpt-pill is-xs', 'data-tone': 'info', text: 'TEST' }) : null,
            dom('code', { className: 'agy-rcpt-cmd-text', text: c.command, title: c.command }),
            c.completedAt ? dom('span', { className: 'agy-rcpt-time', text: fmtRelTime(c.completedAt) }) : null
          )
        );
      }
      body.appendChild(cmdList);
    }

    // Changed files section
    const diffFiles = Array.isArray(r.diffStat?.files) ? r.diffStat.files : [];
    if (diffFiles.length > 0) {
      body.appendChild(
        dom('div', {
          className: 'agy-rcpt-sec-hdr',
          text: L(`变更文件 (${r.diffStat.filesChanged})`, `Changed Files (${r.diffStat.filesChanged})`),
        })
      );
      const fileList = dom('div', { className: 'agy-rcpt-list' });
      for (const f of diffFiles.slice(0, 15)) {
        fileList.appendChild(
          dom(
            'div',
            { className: 'agy-rcpt-file-row' },
            dom('span', { className: 'agy-rcpt-file-path', text: f.path, title: f.path }),
            dom('span', { className: 'agy-rcpt-file-stat', text: `+${f.added} -${f.deleted}` })
          )
        );
      }
      body.appendChild(fileList);
    }

    // Land eligibility explanation if disabled
    if (!r.landEligibility?.canLand && !state.landResult?.ok && Array.isArray(r.landEligibility?.reasons) && r.landEligibility.reasons.length > 0) {
      const reasonTexts = r.landEligibility.reasons.map((code) => {
        const pair = LAND_REASON_LABELS[code];
        return pair ? L(pair[0], pair[1]) : code;
      });
      body.appendChild(
        dom('div', {
          className: 'agy-rcpt-inline-note',
          text: `${L('当前不可一键合入：', 'One-click land unavailable: ')}${reasonTexts.join('；')}`,
        })
      );
    }

    return body;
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
    const prevBodyScroll = el.querySelector('.agy-rcpt-body')?.scrollTop || 0;

    const r = state.receipt;
    const branchLabel = r?.branch
      ? `${r.branch}${r.baseBranch ? ` → ${r.baseBranch}` : ''}`
      : state.params?.title || L('当前会话', 'Conversation');

    const copyLabel =
      state.copyStatus === 'copied'
        ? L('✓ 已复制 PR 回执', '✓ Copied Markdown')
        : state.copyStatus === 'copying'
          ? L('复制中…', 'Copying…')
          : state.copyStatus === 'failed'
            ? L('复制失败', 'Copy Failed')
            : L('复制 PR 回执', 'Copy PR Receipt');

    const canLand = Boolean(r?.landEligibility?.canLand && !state.landResult?.ok);

    const sheet = dom(
      'div',
      {
        className: 'agy-rcpt-sheet',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': L('确定性交付回执', 'Evidence Receipt'),
        onClick: (ev) => ev.stopPropagation(),
      },
      dom(
        'div',
        { className: 'agy-rcpt-hdr' },
        dom(
          'div',
          { className: 'agy-rcpt-hdr-l' },
          dom('div', { className: 'agy-rcpt-title', text: L('交付回执 · Evidence Receipt', 'Evidence Receipt') }),
          dom('div', { className: 'agy-rcpt-branch-sub', text: branchLabel })
        ),
        dom(
          'div',
          { className: 'agy-rcpt-hdr-r' },
          dom('button', {
            type: 'button',
            className: 'agy-rcpt-icon-btn',
            title: L('刷新回执', 'Refresh receipt'),
            'aria-label': L('刷新回执', 'Refresh receipt'),
            disabled: state.loading || state.landing,
            text: '↻',
            onClick: () => fetchReceipt({ force: true }),
          }),
          dom('button', {
            type: 'button',
            className: 'agy-rcpt-icon-btn',
            title: L('关闭', 'Close'),
            'aria-label': L('关闭', 'Close'),
            text: '✕',
            onClick: () => close(),
          })
        )
      ),
      renderBody(),
      dom(
        'div',
        { className: 'agy-rcpt-foot' },
        dom('button', {
          type: 'button',
          className: 'agy-rcpt-btn',
          'data-agy-rcpt-copy': '1',
          disabled: state.loading || !r,
          text: copyLabel,
          onClick: () => handleCopyMarkdown(),
        }),
        dom('button', {
          type: 'button',
          className: 'agy-rcpt-btn is-primary',
          'data-agy-rcpt-land-open': '1',
          disabled: !canLand || state.loading || state.landing,
          text: L(
            `一键合入 ${r?.baseBranch || 'main'}`,
            `Land to ${r?.baseBranch || 'main'}`
          ),
          onClick: () => {
            if (!canLand) return;
            state.confirmOpen = !state.confirmOpen;
            render();
          },
        })
      )
    );

    if (!backdropEl || backdropEl.parentElement !== el) {
      clearBackdrop();
      backdropEl = dom('div', { className: 'agy-rcpt-backdrop' });
      backdropGuard = bindBackdropDismiss(backdropEl, {
        canClose: () => !state.landing,
        onClose: () => close(),
      });
      el.replaceChildren(backdropEl);
    }
    backdropEl.replaceChildren(sheet);
    if (prevBodyScroll > 0) {
      const nextBody = backdropEl.querySelector('.agy-rcpt-body');
      if (nextBody) nextBody.scrollTop = prevBodyScroll;
    }
  }

  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('agy:open-receipt', onOpenEvent);

  const publicApi = { open, close, isOpen: () => state.open };
  if (typeof window !== 'undefined') {
    window.__agyReceiptDrawer = publicApi;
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
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('agy:open-receipt', onOpenEvent);
      clearBackdrop();
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
      }
      if (typeof window !== 'undefined' && window.__agyReceiptDrawer === publicApi) {
        window.__agyReceiptDrawer = null;
      }
    },
  };
}
