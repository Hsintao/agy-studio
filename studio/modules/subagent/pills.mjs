/**
 * Pure Formatting & Side-Panel Pill HTML Renderers for Subagent Side-Panel Composer.
 */
import { setAttr } from '../../core/dom.mjs';
import { isZhUi, L } from '../../core/env.mjs';

const RING_CIRC = 2 * Math.PI * 7;

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtTok(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 10e6 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(Math.round(v));
}

export function fmtElapsed(ms) {
  const totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000)) || 0;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function renderSubModelPill(el, data, { motionThemes, shortenModelName, shortenEffortBadge }) {
  const isZh = isZhUi();
  const langTag = isZh ? 'zh' : 'en';
  const fullName = data.modelName || L('子代理', 'Subagent');
  const shortName = typeof shortenModelName === 'function' ? shortenModelName(fullName, isZh) : fullName;
  let accent = '#7c5ce6';
  try {
    const c = motionThemes().dotColorFor(fullName);
    if (c) accent = c;
  } catch {}
  if (el.style.getPropertyValue('--agy-model-accent') !== accent) {
    el.style.setProperty('--agy-model-accent', accent);
  }
  const rawEffort = String(data.effort || '').trim();
  const effortText = rawEffort
    ? (typeof shortenEffortBadge === 'function' ? shortenEffortBadge(rawEffort) : rawEffort)
    : '';
  const hasEffort = Boolean(effortText);
  const effortHtml = hasEffort ? `<span class="agy-sub-effort">${esc(effortText)}</span>` : '';
  const sig = `${langTag}|${fullName}|${shortName}|${effortText}|${accent}`;
  if (el.getAttribute('data-sig') !== sig) {
    el.setAttribute('data-sig', sig);
    el.setAttribute('data-has-effort', hasEffort ? '1' : '0');
    el.title = `${fullName}${rawEffort ? ` · ${rawEffort}` : ''}`;
    el.innerHTML = `<span class="agy-sub-mdot" aria-hidden="true"></span><span class="agy-sub-mname agy-sub-mname-full">${esc(fullName)}</span><span class="agy-sub-mname agy-sub-mname-short">${esc(shortName)}</span>${effortHtml}`;
  }
}

export function renderSubCtxPill(el, data) {
  const langTag = isZhUi() ? 'zh' : 'en';
  const maxCtx = Number(data.maxContextTokens || 0);
  const usedCtx = Number(data.contextTokens || 0);
  const hasRatio = maxCtx > 0 || usedCtx > 0;
  const pct = hasRatio && Number.isFinite(data.pct) ? Math.max(0, Math.min(100, Math.round(data.pct))) : 0;
  const tier = hasRatio ? (pct < 60 ? 'cool' : pct >= 75 ? 'crit' : 'warn') : 'cool';
  const ratio = hasRatio ? `${fmtTok(usedCtx)} / ${fmtTok(maxCtx)}` : '';
  const pctText = hasRatio ? `${pct}%` : '';
  const dashOffset = hasRatio ? Math.max(0, RING_CIRC * (1 - pct / 100)) : RING_CIRC;
  const arcOpacity = hasRatio && pct > 0 ? '1' : '0';
  const sig = `${langTag}|${hasRatio ? 1 : 0}|${ratio}|${pctText}|${tier}`;
  if (el.getAttribute('data-sig') !== sig) {
    setAttr(el, 'data-sig', sig);
    setAttr(el, 'data-agy-has-ratio', hasRatio ? 'true' : null);
    setAttr(el, 'data-agy-ctx-tier', tier);
    el.title = hasRatio
      ? `${L('子代理上下文', 'Subagent context')} ${ratio} (${pct}%)`
      : L('子代理暂无上下文消耗', 'No subagent context usage yet');
    const textHtml = hasRatio
      ? `<span class="agy-sub-ctx-txt agy-sub-ctx-full">${esc(ratio)}</span><span class="agy-sub-ctx-txt agy-sub-ctx-pct">${esc(pctText)}</span>`
      : '';
    el.innerHTML = `<svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true"><circle class="agy-sub-ring-track" cx="10" cy="10" r="7" fill="none" stroke-width="2.15"/><circle class="agy-sub-ring-arc" cx="10" cy="10" r="7" fill="none" stroke-width="2.15" stroke-linecap="round" stroke-dasharray="${RING_CIRC.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}" stroke-opacity="${arcOpacity}"/></svg>${textHtml}`;
  }
}

export function renderSubSpeedPill(el, data) {
  const langTag = isZhUi() ? 'zh' : 'en';
  const tps = Number(data.tps);
  const hasTps = Number.isFinite(tps) && tps > 0;
  const isLlmActive = Boolean(data.llmRunning ?? data.running);
  const tier = !hasTps ? 'unknown' : tps >= 25 ? 'fast' : tps >= 10 ? 'mid' : 'slow';
  const motion = isLlmActive ? 'active' : 'idle';
  const ttftText = Number.isFinite(data.ttft)
    ? `${data.isHold ? 'Hold' : 'TTFT'} ${data.ttft.toFixed(1)}s`
    : '';
  const fullTip = [hasTps ? `${Math.round(tps)} tok/s` : '', ttftText].filter(Boolean).join(' · ')
    || (isLlmActive ? L('生成中…', 'Working…') : '');

  if (!fullTip) {
    el.hidden = true;
    return;
  }
  el.hidden = false;

  const fullLabel = hasTps
    ? `${Math.round(tps)} tok/s`
    : isLlmActive
      ? L('生成中…', 'Working…')
      : '';
  const tightLabel = hasTps
    ? `${Math.round(tps)}`
    : isLlmActive
      ? '…'
      : '';
  const hasSpeedNum = Boolean(fullLabel);

  const parts = [];
  if (fullLabel) {
    parts.push(`<span class="agy-sub-spd-num agy-sub-spd-full">${esc(fullLabel)}</span>`);
    parts.push(`<span class="agy-sub-spd-num agy-sub-spd-tight">${esc(tightLabel)}</span>`);
    if (ttftText) {
      parts.push(`<span class="agy-sub-spd-sep">·</span><span class="agy-sub-spd-ttft">${esc(ttftText)}</span>`);
    }
  } else if (ttftText) {
    parts.push(`<span class="agy-sub-spd-ttft">${esc(ttftText)}</span>`);
  }

  const sig = `${langTag}|${hasSpeedNum ? 1 : 0}|${fullLabel}|${tightLabel}|${ttftText}|${tier}|${motion}`;
  if (el.getAttribute('data-sig') !== sig) {
    setAttr(el, 'data-sig', sig);
    setAttr(el, 'data-has-spd-num', hasSpeedNum ? '1' : '0');
    setAttr(el, 'data-agy-speed-tier', tier);
    setAttr(el, 'data-agy-motion', motion);
    el.title = fullTip;
    const txtHtml = parts.length ? `<span class="agy-sub-stxt">${parts.join('')}</span>` : '';
    el.innerHTML = `<span class="agy-sub-sdot" aria-hidden="true"></span>${txtHtml}`;
  }
}

export function renderSubTaskPill(el, data) {
  const count = Number(data?.activeBgCount || 0);
  if (!data || !(count > 0)) {
    el.hidden = true;
    return;
  }
  el.hidden = false;

  const langTag = isZhUi() ? 'zh' : 'en';
  const tasks = Array.isArray(data.bgTasks) ? data.bgTasks : [];
  const primary = tasks.find((t) => t?.isStale) || tasks[0] || null;
  const isStale = data.state === 'stale' || Boolean(primary?.isStale);
  const taskState = isStale ? 'stale' : 'running';
  const elapsedMs = Number(primary?.elapsedMs ?? data.elapsedMs ?? 0);
  const silentMs = Number(primary?.silentMs ?? data.silentMs ?? 0);
  const timeStr = fmtElapsed(elapsedMs);
  const silentStr = fmtElapsed(silentMs);
  const icon = isStale ? '⚠' : '⏱';
  const preview = String(primary?.detail || primary?.toolName || '').trim();
  const titleParts = [
    ...(count > 1 ? [L(`${count} 个后台任务`, `${count} background tasks`)] : []),
    preview || (isStale ? L('后台任务静默中', 'Background task silent') : L('后台任务运行中', 'Background task running')),
    `${L('已运行', 'Elapsed')} ${timeStr}`,
    `${L('静默', 'Silent')} ${silentStr}`,
  ];
  const title = titleParts.join(' · ');
  const cntHtml = count > 1
    ? `<span class="agy-sub-task-cnt">${count}</span><span class="agy-sub-task-sep" aria-hidden="true">·</span>`
    : '';
  const sig = `${langTag}|${taskState}|${count}|${timeStr}|${title}`;
  if (el.getAttribute('data-sig') !== sig) {
    setAttr(el, 'data-sig', sig);
    setAttr(el, 'data-agy-task-state', taskState);
    setAttr(el, 'data-has-task-cnt', count > 1 ? '1' : '0');
    el.title = title;
    el.innerHTML = `<span class="agy-sub-task-ico" aria-hidden="true">${icon}</span>${cntHtml}<span class="agy-sub-task-time">${esc(timeStr)}</span>`;
  }
}
