/**
 * AGY Studio — Shared Pure-DOM Modal Helpers (`dom`, relative time, commit message defaults,
 * and drag-out-safe backdrop dismissal) used across Decision Inbox, Evidence Receipt Drawer,
 * and Fork & Race Arena.
 *
 * Invariants:
 * - Strictly Pure DOM construction (`createElement` + `textContent`, zero unsafe HTML or inline styles).
 * - Symmetric listener/timer cleanup on `dispose()`.
 */
import { L } from '../core/env.mjs';

export function dom(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') node.className = String(v);
    else if (k === 'text') node.textContent = String(v);
    else if (k === 'checked') node.checked = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'selected') node.selected = Boolean(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function fmtRelTime(tsMs) {
  const ts = Number(tsMs || 0);
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return L(`${diffSec}秒前`, `${diffSec}s ago`);
  if (diffSec < 3600) return L(`${Math.floor(diffSec / 60)}分钟前`, `${Math.floor(diffSec / 60)}m ago`);
  if (diffSec < 86400) return L(`${Math.floor(diffSec / 3600)}小时前`, `${Math.floor(diffSec / 3600)}h ago`);
  return L(`${Math.floor(diffSec / 86400)}天前`, `${Math.floor(diffSec / 86400)}d ago`);
}

export function defaultCommitMessage(info, mode, { squashPrefix = 'feat: squash-merge', fallbackBranch = '' } = {}) {
  const branch = info?.branch || fallbackBranch;
  if (!branch) return '';
  const base = info?.baseBranch || 'main';
  return mode === 'squash'
    ? `${squashPrefix} ${branch} into ${base}`
    : `Merge branch '${branch}' into ${base}`;
}

export function bindBackdropDismiss(backdropEl, { canClose, onClose, onPointerDown } = {}) {
  let pointerDownInside = false;
  let releaseTimer = 0;

  const clearReleaseTimer = () => {
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = 0;
    }
  };

  const reset = () => {
    clearReleaseTimer();
    pointerDownInside = false;
  };

  const onMousedown = (ev) => {
    if (ev && ev.button === 0) {
      clearReleaseTimer();
      pointerDownInside = ev.target !== backdropEl;
      if (typeof onPointerDown === 'function') onPointerDown(ev);
    }
  };

  const onClick = (ev) => {
    clearReleaseTimer();
    const startedInside = pointerDownInside;
    pointerDownInside = false;
    if (!startedInside && ev && ev.target === backdropEl && (typeof canClose !== 'function' || canClose())) {
      if (typeof onClose === 'function') onClose(ev);
    }
  };

  const onWinMouseup = () => {
    if (!pointerDownInside) return;
    clearReleaseTimer();
    releaseTimer = setTimeout(() => {
      releaseTimer = 0;
      pointerDownInside = false;
    }, 0);
  };

  const onWinBlur = () => {
    reset();
  };

  backdropEl.addEventListener('mousedown', onMousedown);
  backdropEl.addEventListener('click', onClick);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('mouseup', onWinMouseup, true);
    window.addEventListener('blur', onWinBlur);
  }

  return {
    reset,
    dispose() {
      reset();
      backdropEl.removeEventListener('mousedown', onMousedown);
      backdropEl.removeEventListener('click', onClick);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('mouseup', onWinMouseup, true);
        window.removeEventListener('blur', onWinBlur);
      }
    },
  };
}
