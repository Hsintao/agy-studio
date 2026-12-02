/**
 * AGY Studio v2.2 — Pure-DOM Subviews for Fork & Race Quota Advice & K×K Cross-Test Matrix
 *
 * Acyclic leaf imported by `studio/modules/fork-race.mjs`:
 * - Pure DOM construction via `studio/shared/modal-kit.mjs` (`dom`), zero unsafe HTML or inline styles.
 * - Zero short-circuit DOM child coercion patterns (strict ternary `? el : null`).
 * - Bilingual EN/ZH labels via `L()`.
 */
import { L } from '../core/env.mjs';
import { dom } from '../shared/modal-kit.mjs';

function fmtPct(val) {
  return Number.isFinite(val) ? `${Math.round(val * 10) / 10}%` : '?';
}

export function renderQuotaAdviceBanner(advice) {
  if (!advice || typeof advice !== 'object') return null;
  const protectedFlag = Boolean(advice.claudeProtected);
  const summary = advice.quotaSummary || {};
  const quotaDesc = advice.quotaUnknown
    ? L('未检测到配额缓存，已 fail-closed 保护 Claude 池（默认双 Gemini）。', 'Quota cache unavailable — fail-closed to dual Gemini defaults.')
    : protectedFlag
      ? L(
          `Claude 周余 ${fmtPct(summary.claudeWeeklyPct)}（5h ${fmtPct(summary.claudeFiveHourPct)}）· 已优先使用 Gemini 池（${fmtPct(summary.geminiWeeklyPct)}）`,
          `Claude weekly ${fmtPct(summary.claudeWeeklyPct)} (5h ${fmtPct(summary.claudeFiveHourPct)}) · prioritizing Gemini (${fmtPct(summary.geminiWeeklyPct)})`
        )
      : L(
          `双池充裕（Claude 周余 ${fmtPct(summary.claudeWeeklyPct)} · Gemini ${fmtPct(summary.geminiWeeklyPct)}），已推荐跨家族对照`,
          `Pools healthy (Claude ${fmtPct(summary.claudeWeeklyPct)} · Gemini ${fmtPct(summary.geminiWeeklyPct)}) · cross-family pairing enabled`
        );

  return dom(
    'div',
    {
      className: `agy-race-banner agy-race-quota-badge ${protectedFlag ? 'is-info' : 'is-ok'}`,
      'data-agy-race-quota-badge': '1',
      'data-protected': protectedFlag ? 'true' : 'false',
    },
    dom('strong', {
      text: protectedFlag
        ? L('配额感知配对 · Claude 池受保护', 'Quota-Aware Pairing · Claude Pool Protected')
        : L('配额感知配对 · 跨家族赛跑', 'Quota-Aware Pairing · Cross-Family'),
    }),
    dom('div', {
      className: 'agy-race-sub',
      text: `${quotaDesc} · ${L('各路选手默认锁定模型且关闭 Orchestrator 自动路由', 'Contenders stay pinned with Orchestrator auto-routing off')}`,
    })
  );
}

function formatMatrixCellText(cell) {
  if (!cell) return '—';
  if (cell.status === 'no_tests') return L('无测试', 'No Tests');
  const icon = cell.passed ? '✓' : '✕';
  return `${icon} ${cell.passCount || 0}/${(cell.passCount || 0) + (cell.failCount || 0)}`;
}

export function renderCrossTestMatrixPanel({ crossTest = null, contenders = [], error = '', running = false } = {}) {
  if (!running && !error && !crossTest) return null;

  const children = [];
  const labelMap = new Map();
  for (const c of Array.isArray(contenders) ? contenders : []) {
    if (c?.id) labelMap.set(c.id, `${c.id.toUpperCase()}`);
  }

  const divCount = Array.isArray(crossTest?.divergences) ? crossTest.divergences.length : 0;
  const headerTone = running ? 'info' : error || divCount > 0 ? 'warn' : 'ok';
  const headerStatus = running
    ? L('正在隔离执行 K×K 交叉验证…', 'Running isolated K×K cross-tests…')
    : error
      ? L(`交叉测试失败：${error}`, `Cross-test failed: ${error}`)
      : divCount > 0
        ? L(`发现 ${divCount} 处不对称失败（已穿透自测盲区）`, `${divCount} asymmetric divergence(s) detected`)
        : L('交叉测试全绿（无自测盲区）', 'All cross-test cells green (zero blindspots)');

  children.push(
    dom(
      'div',
      { className: 'agy-race-crosstest-hdr' },
      dom('strong', { text: L('K×K 对抗交叉验证矩阵', 'K×K Adversarial Cross-Test Matrix') }),
      dom('span', { className: 'agy-race-pill is-xs', 'data-tone': headerTone, text: headerStatus }),
      crossTest?.recommendedWinnerId
        ? dom('span', {
            className: 'agy-race-pill is-xs',
            'data-tone': 'info',
            text: L(
              `建议胜者：${String(crossTest.recommendedWinnerId).toUpperCase()}`,
              `Best: ${String(crossTest.recommendedWinnerId).toUpperCase()}`
            ),
          })
        : null
    )
  );

  if (crossTest && Array.isArray(crossTest.contenderIds) && crossTest.contenderIds.length >= 2) {
    const ids = crossTest.contenderIds;
    const divKeys = new Set(
      (crossTest.divergences || []).map((d) => `${d.implId}:${d.testOwnerId}`)
    );
    const cellMap = new Map(
      (crossTest.matrix || []).map((m) => [`${m.implId}:${m.testOwnerId}`, m])
    );

    const headRow = dom(
      'tr',
      null,
      dom('th', { className: 'agy-race-matrix-corner', text: L('实现 \\ 测试', 'Impl \\ Test') }),
      ...ids.map((ownerId) =>
        dom('th', { text: `${L('测试', 'Test')} ${labelMap.get(ownerId) || ownerId.toUpperCase()}` })
      )
    );

    const bodyRows = ids.map((implId) =>
      dom(
        'tr',
        null,
        dom('th', { text: `${L('实现', 'Impl')} ${labelMap.get(implId) || implId.toUpperCase()}` }),
        ...ids.map((ownerId) => {
          const cell = cellMap.get(`${implId}:${ownerId}`) || null;
          const isDiv = divKeys.has(`${implId}:${ownerId}`);
          const tone = !cell || cell.status === 'no_tests' ? 'neutral' : cell.passed ? 'ok' : 'danger';
          return dom(
            'td',
            {
              className: 'agy-race-matrix-cell',
              'data-cell-impl': implId,
              'data-cell-owner': ownerId,
              'data-cell-status': cell?.status || 'none',
              'data-tone': tone,
              'data-divergent': isDiv ? 'true' : 'false',
              title: cell?.failureExcerpt ? cell.failureExcerpt.slice(0, 240) : '',
            },
            dom('span', { text: formatMatrixCellText(cell) }),
            isDiv ? dom('span', { className: 'agy-race-div-tag', text: L('盲区', 'Gap') }) : null
          );
        })
      )
    );

    children.push(
      dom(
        'table',
        { className: 'agy-race-matrix-table' },
        dom('thead', null, headRow),
        dom('tbody', null, ...bodyRows)
      )
    );
  }

  return dom(
    'div',
    {
      className: 'agy-race-crosstest',
      'data-agy-race-crosstest': '1',
      'data-divergences': String(divCount),
    },
    ...children
  );
}

export function renderMergeLoserTestsCheckbox({ checked = false, disabled = false, candidateCount = 0 } = {}, onChange) {
  return dom(
    'label',
    { className: 'agy-race-check' },
    dom('input', {
      type: 'checkbox',
      'data-agy-race-merge-loser-tests': '1',
      checked: Boolean(checked),
      disabled: Boolean(disabled),
      onChange: (ev) => {
        if (typeof onChange === 'function') onChange(Boolean(ev.target.checked));
      },
    }),
    dom('span', {
      text: candidateCount > 0
        ? L(
            `合入前合并并全量验证其余选手的 ${candidateCount} 个测试文件（失败或冲突时原子回滚）`,
            `Merge & validate ${candidateCount} peer contender test file(s) before landing (atomic rollback on failure)`
          )
        : L(
            '合入前自动合并并验证其余选手的非空测试（失败时原子回滚）',
            'Merge & validate losing contenders’ non-empty tests before landing (atomic rollback on failure)'
          ),
    })
  );
}
