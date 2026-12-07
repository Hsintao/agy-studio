/**
 * Pure Formatting, Main-Footer Capsule/Menu & Side-Panel Pill HTML Renderers for Subagents.
 */
import { setAttr } from '../../core/dom.mjs';
import { isZhUi, L } from '../../core/env.mjs';
import { computeLiveTaskState, getSubagentDisplayMeta, isSubagentChildActive } from './state.mjs';

const RING_C = 2 * Math.PI * 7;
const BOT_SVG =
  '<svg class="agy-sub-ico" width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 2.5V5M6.2 8.8h.01M9.8 8.8h.01M6.2 11h3.6"/></svg>';

export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function fmtTok(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 10e6 ? 0 : 1).replace(/\.0$/, '')}M`;
  return v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v));
}

export function fmtElapsed(ms) {
  const sec = Math.max(0, Math.floor(Number(ms || 0) / 1000)) || 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export const getSubagentLabel = (ch) => getSubagentDisplayMeta(ch).primary;

function commitPill(el, sig, attrs, title, html) {
  if (el.getAttribute('data-sig') === sig) return;
  setAttr(el, 'data-sig', sig);
  for (const [k, v] of attrs) setAttr(el, k, v);
  if (el.title !== title) el.title = title;
  el.innerHTML = html;
}

export function renderMainSubagentPill(
  pill,
  { relevant = [], active = [], unreadDone = [], historyCount = 0, auxOpen = false, activeTabId = '' } = {}
) {
  if (!pill || !relevant.length) return;
  const multi = relevant.length > 1;
  const alert = active.some((c) => c.needsAttention || c.stale);
  const run = active.some((c) => !c.bgRunning && !c.stale && (c.running || c.state === 'running'));
  const bg = active.some((c) => c.bgRunning || c.state === 'bg-running');
  const live = active.length > 0;
  const open = Boolean(auxOpen && activeTabId && relevant.some((c) => c.id === activeTabId));
  const subState = alert ? 'stale' : run ? 'running' : bg ? 'bg-running' : unreadDone.length ? 'done' : 'ended';
  const label = multi ? L('子代理', 'Subagents') : getSubagentDisplayMeta(relevant[0]).primary;
  const statusDesc = alert
    ? L('需关注', 'Needs attention')
    : run
      ? L('运行中', 'Working')
      : bg
        ? L('后台任务运行中', 'Background task running')
        : unreadDone.length
          ? L('刚完成', 'Completed')
          : L('分屏查看中', 'Viewing in split pane');
  const names = relevant.slice(0, 4).map((c) => getSubagentDisplayMeta(c).full).join(', ');
  const hint = multi ? L('点击选择子代理', 'Click to choose subagent') : open ? L('点击收起分屏', 'Click to close split pane') : L('点击打开分屏', 'Click to open split pane');
  const hist = historyCount > 0 && !multi ? ` · ${L('右键查看历史', 'Right-click for history')}` : '';
  const tip = `${L('子代理', 'Subagent')}: ${names} · ${statusDesc} · ${hint}${hist}`;
  const sig = `${isZhUi() ? 'zh' : 'en'}|${label}|${relevant.length}|${active.length}|${unreadDone.length}|${historyCount}|${subState}|${open ? 1 : 0}`;
  const html = `${live ? '<span class="agy-sub-live-dot" aria-hidden="true"></span>' : ''}${BOT_SVG}<span class="agy-sub-name">${esc(label)}</span>${multi ? `<span class="agy-sub-count">${relevant.length}</span>` : ''}`;
  commitPill(
    pill,
    sig,
    [
      ['data-agy-sub-state', subState],
      ['data-active', open ? 'true' : 'false'],
      ['data-has-count', multi ? '1' : '0'],
    ],
    tip,
    html
  );
}

export function buildSubagentMenuHtml({
  active = [],
  unreadDone = [],
  history = [],
  auxOpen = false,
  activeTabId = '',
  showHistory = false,
} = {}) {
  const row = (ch, allowDismiss = false) => {
    const meta = getSubagentDisplayMeta(ch);
    const cur = Boolean(auxOpen && ch.id === activeTabId);
    const act = isSubagentChildActive(ch);
    const dot = ch.killed ? 'is-killed' : ch.needsAttention || ch.stale ? 'is-alert' : ch.bgRunning ? 'is-bg' : act ? 'is-run' : 'is-ready';
    const st = ch.killed
      ? L('已终止', 'Cancelled')
      : ch.needsAttention
        ? L('待确认', 'Attention')
        : ch.stale
          ? (() => {
              const m = Math.max(1, Math.round(Number(ch.silentMs || 0) / 60_000));
              return L(`静默 ${m}m`, `Silent ${m}m`);
            })()
          : ch.bgRunning
            ? `${L('后台', 'BG')} ${fmtElapsed(ch.elapsedMs)}`
            : act
              ? L('运行中', 'Working')
              : L('已完成', 'Done');
    const tag = meta.tag ? `<span class="agy-sub-menu-tag">${esc(meta.tag)}</span>` : '';
    const disTxt = esc(L('移入历史', 'Dismiss'));
    const dis = allowDismiss && !act && !cur
      ? `<button type="button" class="agy-sub-menu-dismiss" data-agy-dismiss-sub="${esc(ch.id)}" title="${disTxt}" aria-label="${disTxt}">×</button>`
      : '';
    return `<div class="agy-sub-menu-item${cur ? ' is-active' : ''}"><button type="button" class="agy-sub-menu-row" data-agy-open-sub="${esc(ch.id)}" data-agy-sub-label="${esc(meta.primary)}" title="${esc(meta.full)}"><span class="agy-sub-menu-left"><span class="agy-sub-menu-dot ${dot}"></span><span class="agy-sub-menu-name">${esc(meta.primary)}</span>${tag}</span><span class="agy-sub-menu-meta">${esc(st)}${cur ? ' ✓' : ''}</span></button>${dis}</div>`;
  };

  const parts = [];
  if (active.length) parts.push(active.map((c) => row(c)).join(''));
  if (unreadDone.length) {
    if (active.length) parts.push(`<div class="agy-sub-menu-sep">${esc(L('刚完成', 'Just completed'))}</div>`);
    parts.push(unreadDone.map((c) => row(c, true)).join(''));
  }
  if (history.length) {
    parts.push(`<button type="button" class="agy-sub-menu-hist-toggle" data-agy-toggle-sub-history="1" aria-expanded="${showHistory ? 'true' : 'false'}">${showHistory ? '▾' : '▸'} ${esc(L(`历史会话 (${history.length})`, `History (${history.length})`))}</button>`);
    if (showHistory) parts.push(history.map((c) => row(c)).join(''));
  }

  const liveCnt = active.length + unreadDone.length;
  const hdr = `${L('子代理', 'Subagents')} · ${liveCnt > 0 ? liveCnt : history.length}`;
  const clr = unreadDone.length ? `<button type="button" class="agy-sub-menu-clear" data-agy-sub-clear-done="1">${esc(L('清空已完成', 'Clear done'))}</button>` : '';
  return `<div class="agy-sub-menu-hdr"><span>${esc(hdr)}</span>${clr}</div><div class="agy-sub-menu-list">${parts.join('')}</div>`;
}

export function renderSubagentMenu(el, opts) {
  if (el) el.innerHTML = buildSubagentMenuHtml(opts);
}

export function renderSubModelPill(el, data, { motionThemes, shortenModelName, shortenEffortBadge }) {
  const zh = isZhUi();
  const full = data.modelName || L('子代理', 'Subagent');
  const short = typeof shortenModelName === 'function' ? shortenModelName(full, zh) : full;
  let accent = '#7c5ce6';
  try {
    accent = motionThemes().dotColorFor(full) || accent;
  } catch {}
  if (el.style.getPropertyValue('--agy-model-accent') !== accent) el.style.setProperty('--agy-model-accent', accent);
  const rawEff = String(data.effort || '').trim();
  const eff = rawEff ? (typeof shortenEffortBadge === 'function' ? shortenEffortBadge(rawEff) : rawEff) : '';
  const sig = `${zh ? 'zh' : 'en'}|${full}|${short}|${eff}|${accent}`;
  const html = `<span class="agy-sub-mdot" aria-hidden="true"></span><span class="agy-sub-mname agy-sub-mname-full">${esc(full)}</span><span class="agy-sub-mname agy-sub-mname-short">${esc(short)}</span>${eff ? `<span class="agy-sub-effort">${esc(eff)}</span>` : ''}`;
  commitPill(el, sig, [['data-has-effort', eff ? '1' : '0']], `${full}${rawEff ? ` · ${rawEff}` : ''}`, html);
}

export function renderSubCtxPill(el, data) {
  const max = Number(data.maxContextTokens || 0);
  const used = Number(data.contextTokens || 0);
  const has = max > 0 || used > 0;
  const pct = has && Number.isFinite(data.pct) ? Math.max(0, Math.min(100, Math.round(data.pct))) : 0;
  const tier = has ? (pct < 60 ? 'cool' : pct >= 75 ? 'crit' : 'warn') : 'cool';
  const ratio = has ? `${fmtTok(used)} / ${fmtTok(max)}` : '';
  const pctTxt = has ? `${pct}%` : '';
  const dash = has ? Math.max(0, RING_C * (1 - pct / 100)) : RING_C;
  const sig = `${isZhUi() ? 'zh' : 'en'}|${has ? 1 : 0}|${ratio}|${pctTxt}|${tier}`;
  const tip = has ? `${L('子代理上下文', 'Subagent context')} ${ratio} (${pct}%)` : L('子代理暂无上下文消耗', 'No subagent context usage yet');
  const txt = has ? `<span class="agy-sub-ctx-txt agy-sub-ctx-full">${esc(ratio)}</span><span class="agy-sub-ctx-txt agy-sub-ctx-pct">${esc(pctTxt)}</span>` : '';
  const html = `<svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true"><circle class="agy-sub-ring-track" cx="10" cy="10" r="7" fill="none" stroke-width="2.15"/><circle class="agy-sub-ring-arc" cx="10" cy="10" r="7" fill="none" stroke-width="2.15" stroke-linecap="round" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${dash.toFixed(2)}" stroke-opacity="${has && pct > 0 ? '1' : '0'}"/></svg>${txt}`;
  commitPill(el, sig, [['data-agy-has-ratio', has ? 'true' : null], ['data-agy-ctx-tier', tier]], tip, html);
}

export function renderSubSpeedPill(el, data) {
  const tps = Number(data.tps);
  const hasTps = Number.isFinite(tps) && tps > 0;
  const llm = Boolean(data.llmRunning ?? data.running);
  const tier = !hasTps ? 'unknown' : tps >= 25 ? 'fast' : tps >= 10 ? 'mid' : 'slow';
  const motion = llm ? 'active' : 'idle';
  const ttft = Number.isFinite(data.ttft) ? `${data.isHold ? 'Hold' : 'TTFT'} ${data.ttft.toFixed(1)}s` : '';
  const tip = [hasTps ? `${Math.round(tps)} tok/s` : '', ttft].filter(Boolean).join(' · ') || (llm ? L('生成中…', 'Working…') : '');
  if (!tip) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const full = hasTps ? `${Math.round(tps)} tok/s` : llm ? L('生成中…', 'Working…') : '';
  const tight = hasTps ? `${Math.round(tps)}` : llm ? '…' : '';
  const parts = full
    ? `<span class="agy-sub-spd-num agy-sub-spd-full">${esc(full)}</span><span class="agy-sub-spd-num agy-sub-spd-tight">${esc(tight)}</span>${ttft ? `<span class="agy-sub-spd-sep">·</span><span class="agy-sub-spd-ttft">${esc(ttft)}</span>` : ''}`
    : ttft
      ? `<span class="agy-sub-spd-ttft">${esc(ttft)}</span>`
      : '';
  const sig = `${isZhUi() ? 'zh' : 'en'}|${full ? 1 : 0}|${full}|${tight}|${ttft}|${tier}|${motion}`;
  commitPill(
    el,
    sig,
    [
      ['data-has-spd-num', full ? '1' : '0'],
      ['data-agy-speed-tier', tier],
      ['data-agy-motion', motion],
    ],
    tip,
    `<span class="agy-sub-sdot" aria-hidden="true"></span>${parts ? `<span class="agy-sub-stxt">${parts}</span>` : ''}`
  );
}

export function renderSubTaskPill(el, data, { liveDeltaMs = 0 } = {}) {
  const count = Number(data?.activeBgCount || 0);
  if (!data || !(count > 0)) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const { primary, elapsedMs, silentMs, isStale } = computeLiveTaskState(data, liveDeltaMs);
  const taskState = isStale ? 'stale' : 'running';
  const timeStr = fmtElapsed(elapsedMs);
  const preview = String(primary?.detail || primary?.toolName || '').trim();
  const title = [
    ...(count > 1 ? [L(`${count} 个后台任务`, `${count} background tasks`)] : []),
    preview || (isStale ? L('后台任务静默中', 'Background task silent') : L('后台任务运行中', 'Background task running')),
    `${L('已运行', 'Elapsed')} ${timeStr}`,
    `${L('静默', 'Silent')} ${fmtElapsed(silentMs)}`,
  ].join(' · ');
  const cntHtml = count > 1 ? `<span class="agy-sub-task-cnt">${count}</span><span class="agy-sub-task-sep" aria-hidden="true">·</span>` : '';
  const sig = `${isZhUi() ? 'zh' : 'en'}|${taskState}|${count}|${timeStr}|${title}`;
  commitPill(
    el,
    sig,
    [['data-agy-task-state', taskState], ['data-has-task-cnt', count > 1 ? '1' : '0']],
    title,
    `<span class="agy-sub-task-ico" aria-hidden="true">${isStale ? '⚠' : '⏱'}</span>${cntHtml}<span class="agy-sub-task-time">${esc(timeStr)}</span>`
  );
}
