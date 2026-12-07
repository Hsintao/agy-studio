/**
 * AGY Studio Remote PWA — Adaptive Background Wallpaper & Contrast Calibration
 * Pure-DOM, zero inline style: strings (CSP style-src 'self' & img-src 'self' data: compliant).
 */
import { el } from './ui-helpers.mjs';

export const WALLPAPER_STORAGE_KEYS = Object.freeze({
  id: 'ui.wallpaper',
  tone: 'ui.wallpaperTone',
  opacity: 'ui.wallpaperOpacity',
  blur: 'ui.wallpaperBlur',
  radius: 'ui.cardRadius',
  surfaceAlpha: 'ui.surfaceAlpha',
  custom: 'ui.wallpaperCustom',
  projectGap: 'ui.projectGap',
});

export const VISUAL_THEME_PACKS = Object.freeze([
  { id: 'classic', name: '经典默认', desc: '原生液态玻璃', mode: 'auto', theme: 'auto', palette: 'default', wallpaper: 'none', opacity: 82, blur: 0, radius: 18, surfaceAlpha: 76 },
  { id: 'azure-breeze', name: '澄澈海风', desc: '浅色 · 青蓝雾感', mode: 'light', theme: 'light', palette: 'slate-cobalt', wallpaper: 'wp-04', opacity: 56, blur: 3, radius: 20, surfaceAlpha: 72 },
  { id: 'morning-moss', name: '晨光花房', desc: '浅色 · 松烟护眼', mode: 'light', theme: 'light', palette: 'moss-studio', wallpaper: 'wp-07', opacity: 60, blur: 4, radius: 20, surfaceAlpha: 74 },
  { id: 'sakura-warm', name: '樱雨黄昏', desc: '浅色 · 暖陶柔焦', mode: 'light', theme: 'light', palette: 'claude-warm', wallpaper: 'wp-02', opacity: 62, blur: 4, radius: 20, surfaceAlpha: 74 },
  { id: 'cozy-amber', name: '静谧书屋', desc: '深色 · 琥珀暖灯', mode: 'dark', theme: 'dark', palette: 'graphite-amber', wallpaper: 'wp-03', opacity: 76, blur: 0, radius: 18, surfaceAlpha: 74 },
  { id: 'cyber-iris', name: '星夜霓虹', desc: '深色 · 星岚赛博', mode: 'dark', theme: 'dark', palette: 'nebula-iris', wallpaper: 'wp-01', opacity: 74, blur: 0, radius: 18, surfaceAlpha: 72 },
  { id: 'starlight-mono', name: '银河列车', desc: '深色 · 极简深空', mode: 'dark', theme: 'dark', palette: 'monochrome', wallpaper: 'wp-09', opacity: 78, blur: 0, radius: 18, surfaceAlpha: 76 },
]);

export const BUILTIN_WALLPAPERS = Object.freeze([
  { id: 'wp-01', name: '星夜霓虹', src: '/wallpapers/wp-01.jpg', mode: 'dark' },
  { id: 'wp-02', name: '樱雨黄昏', src: '/wallpapers/wp-02.jpg', mode: 'both' },
  { id: 'wp-03', name: '静谧书屋', src: '/wallpapers/wp-03.jpg', mode: 'dark' },
  { id: 'wp-04', name: '澄澈海风', src: '/wallpapers/wp-04.jpg', mode: 'light' },
  { id: 'wp-05', name: '紫藤月影', src: '/wallpapers/wp-05.jpg', mode: 'dark' },
  { id: 'wp-06', name: '极光雪境', src: '/wallpapers/wp-06.jpg', mode: 'dark' },
  { id: 'wp-07', name: '晨光花房', src: '/wallpapers/wp-07.jpg', mode: 'light' },
  { id: 'wp-08', name: '绯红竹林', src: '/wallpapers/wp-08.jpg', mode: 'dark' },
  { id: 'wp-09', name: '银河列车', src: '/wallpapers/wp-09.jpg', mode: 'dark' },
  { id: 'wp-10', name: '琥珀咖啡馆', src: '/wallpapers/wp-10.jpg', mode: 'both' },
]);

export const WALLPAPER_TONES = Object.freeze([
  { id: 'vivid', label: '清透', opacity: 56 },
  { id: 'balanced', label: '均衡', opacity: 82 },
  { id: 'soft', label: '柔和护眼', opacity: 100 },
]);

export const DEFAULT_PROJECT_GAP_PX = 6;
export const DEFAULT_WALLPAPER_BLUR_PX = 0;
export const MIN_WALLPAPER_BLUR_PX = 0;
export const MAX_WALLPAPER_BLUR_PX = 16;
export const DEFAULT_CARD_RADIUS_PX = 18;
export const MIN_CARD_RADIUS_PX = 10;
export const MAX_CARD_RADIUS_PX = 26;
export const DEFAULT_SURFACE_ALPHA = 76;
export const MIN_SURFACE_ALPHA = 45;
export const MAX_SURFACE_ALPHA = 95;
export const MIN_WALLPAPER_OPACITY = 20;
export const MAX_WALLPAPER_OPACITY = 100;

const SAFE_DATA_IMG_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const VALID_TONES = new Set(WALLPAPER_TONES.map((t) => t.id));
const TONE_TO_OPACITY = new Map(WALLPAPER_TONES.map((t) => [t.id, t.opacity]));
const BUILTIN_BY_ID = new Map(BUILTIN_WALLPAPERS.map((w) => [w.id, w]));
const THEME_PACK_BY_ID = new Map(VISUAL_THEME_PACKS.map((p) => [p.id, p]));

export function getVisualThemePack(id) {
  return THEME_PACK_BY_ID.get(String(id || '').trim()) || null;
}

export function matchVisualThemePack({ themePref = 'auto', palettePref = 'default', wallpaperId = 'none' } = {}) {
  const wp = String(wallpaperId || 'none');
  const pal = String(palettePref || 'default');
  const th = String(themePref || 'auto');
  for (const pack of VISUAL_THEME_PACKS) {
    if (pack.wallpaper !== wp || pack.palette !== pal) continue;
    if (pack.id === 'classic' || pack.theme === th) return pack.id;
  }
  return '';
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (Number.isFinite(n) && val !== '' && val !== null && val !== undefined) {
    return Math.max(min, Math.min(max, Math.round(n)));
  }
  return fallback;
}

export function normalizeWallpaperBlurPx(val) {
  return clampInt(val, MIN_WALLPAPER_BLUR_PX, MAX_WALLPAPER_BLUR_PX, DEFAULT_WALLPAPER_BLUR_PX);
}

export function normalizeCardRadiusPx(val) {
  return clampInt(val, MIN_CARD_RADIUS_PX, MAX_CARD_RADIUS_PX, DEFAULT_CARD_RADIUS_PX);
}

export function normalizeSurfaceAlpha(val) {
  return clampInt(val, MIN_SURFACE_ALPHA, MAX_SURFACE_ALPHA, DEFAULT_SURFACE_ALPHA);
}

function safeReadLs(key, fallback = '') {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

function safeWriteLs(key, value) {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (!value) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

export function normalizeWallpaperTone(tone) {
  const t = String(tone || '').trim().toLowerCase();
  return VALID_TONES.has(t) ? t : 'balanced';
}

export function normalizeWallpaperOpacity(opacity, fallbackTone = 'balanced') {
  const n = Number(opacity);
  if (Number.isFinite(n) && opacity !== '' && opacity !== null && opacity !== undefined) {
    return Math.max(MIN_WALLPAPER_OPACITY, Math.min(MAX_WALLPAPER_OPACITY, Math.round(n)));
  }
  return TONE_TO_OPACITY.get(normalizeWallpaperTone(fallbackTone)) ?? 82;
}

export function matchWallpaperToneForOpacity(opacity) {
  const op = normalizeWallpaperOpacity(opacity);
  const hit = WALLPAPER_TONES.find((t) => t.opacity === op);
  return hit ? hit.id : '';
}

export function normalizeProjectGapPx(gap) {
  const n = Number(gap);
  if (Number.isFinite(n) && gap !== '' && gap !== null && gap !== undefined) {
    return Math.max(0, Math.min(20, Math.round(n)));
  }
  return DEFAULT_PROJECT_GAP_PX;
}

export function readInitialAppearanceTuning() {
  const rawGap = safeReadLs(WALLPAPER_STORAGE_KEYS.projectGap, '');
  const rawBlur = safeReadLs(WALLPAPER_STORAGE_KEYS.blur, '');
  const rawRadius = safeReadLs(WALLPAPER_STORAGE_KEYS.radius, '');
  const rawAlpha = safeReadLs(WALLPAPER_STORAGE_KEYS.surfaceAlpha, '');
  return {
    projectGapPx: normalizeProjectGapPx(rawGap === '' ? DEFAULT_PROJECT_GAP_PX : Number(rawGap)),
    wallpaperBlurPx: normalizeWallpaperBlurPx(rawBlur === '' ? DEFAULT_WALLPAPER_BLUR_PX : Number(rawBlur)),
    cardRadiusPx: normalizeCardRadiusPx(rawRadius === '' ? DEFAULT_CARD_RADIUS_PX : Number(rawRadius)),
    surfaceAlpha: normalizeSurfaceAlpha(rawAlpha === '' ? DEFAULT_SURFACE_ALPHA : Number(rawAlpha)),
  };
}

export function writeAppearanceTuning({ wallpaperBlurPx, cardRadiusPx, surfaceAlpha, projectGapPx } = {}) {
  if (wallpaperBlurPx !== undefined) safeWriteLs(WALLPAPER_STORAGE_KEYS.blur, String(normalizeWallpaperBlurPx(wallpaperBlurPx)));
  if (cardRadiusPx !== undefined) safeWriteLs(WALLPAPER_STORAGE_KEYS.radius, String(normalizeCardRadiusPx(cardRadiusPx)));
  if (surfaceAlpha !== undefined) safeWriteLs(WALLPAPER_STORAGE_KEYS.surfaceAlpha, String(normalizeSurfaceAlpha(surfaceAlpha)));
  if (projectGapPx !== undefined) safeWriteLs(WALLPAPER_STORAGE_KEYS.projectGap, String(normalizeProjectGapPx(projectGapPx)));
}

export function applyAppearanceTuning({ wallpaperBlurPx, cardRadiusPx, surfaceAlpha, projectGapPx } = {}) {
  const out = {};
  const style = typeof document !== 'undefined' ? document.documentElement?.style : null;
  if (wallpaperBlurPx !== undefined) {
    const b = normalizeWallpaperBlurPx(wallpaperBlurPx);
    out.wallpaperBlurPx = b;
    if (style) {
      style.setProperty('--wp-blur', `${b}px`);
      style.setProperty('--wp-scale', b > 0 ? '1.07' : '1');
    }
  }
  if (cardRadiusPx !== undefined) {
    const r = normalizeCardRadiusPx(cardRadiusPx);
    out.cardRadiusPx = r;
    if (style) style.setProperty('--rc-card-r', `${r}px`);
  }
  if (surfaceAlpha !== undefined) {
    const a = normalizeSurfaceAlpha(surfaceAlpha);
    out.surfaceAlpha = a;
    if (style) style.setProperty('--rc-glass-a', String(a / 100));
  }
  if (projectGapPx !== undefined) {
    const g = normalizeProjectGapPx(projectGapPx);
    out.projectGapPx = g;
    if (style) style.setProperty('--rc-proj-gap', `${g}px`);
  }
  return out;
}

export function readInitialProjectGap() {
  const raw = safeReadLs(WALLPAPER_STORAGE_KEYS.projectGap, '');
  return normalizeProjectGapPx(raw === '' ? DEFAULT_PROJECT_GAP_PX : Number(raw));
}

export function writeProjectGap(gap) {
  const norm = normalizeProjectGapPx(gap);
  safeWriteLs(WALLPAPER_STORAGE_KEYS.projectGap, String(norm));
  return norm;
}

export function applyProjectGapPref(gap) {
  const norm = normalizeProjectGapPx(gap);
  if (typeof document !== 'undefined' && document.documentElement?.style) {
    document.documentElement.style.setProperty('--rc-proj-gap', `${norm}px`);
  }
  return norm;
}

export function sanitizeCustomWallpaperUrl(url) {
  const s = String(url || '').trim();
  if (!s || s.length > 2_800_000) return '';
  return SAFE_DATA_IMG_RE.test(s) ? s : '';
}

export function normalizeWallpaperId(id, customUrl = '') {
  const v = String(id || '').trim();
  if (!v || v === 'none') return 'none';
  if (BUILTIN_BY_ID.has(v)) return v;
  if (v === 'custom' && sanitizeCustomWallpaperUrl(customUrl)) return 'custom';
  return 'none';
}

export function resolveWallpaperSrc(id, customUrl = '') {
  const normId = normalizeWallpaperId(id, customUrl);
  if (normId === 'none') return '';
  if (normId === 'custom') return sanitizeCustomWallpaperUrl(customUrl);
  return BUILTIN_BY_ID.get(normId)?.src || '';
}

export function getWallpaperSummaryLabel(id) {
  if (!id || id === 'none') return '默认背景';
  if (id === 'custom') return '自定义壁纸';
  return BUILTIN_BY_ID.get(id)?.name || '默认背景';
}

export function getWallpaperToneLabel(tone, opacity = undefined) {
  if (opacity !== undefined && opacity !== null) {
    const op = normalizeWallpaperOpacity(opacity, tone);
    const matched = matchWallpaperToneForOpacity(op);
    if (matched) return WALLPAPER_TONES.find((t) => t.id === matched)?.label || `${op}%`;
    return `自定义 ${op}%`;
  }
  const norm = normalizeWallpaperTone(tone);
  return WALLPAPER_TONES.find((t) => t.id === norm)?.label || '均衡';
}

export function readInitialWallpaperPrefs() {
  const customUrl = sanitizeCustomWallpaperUrl(safeReadLs(WALLPAPER_STORAGE_KEYS.custom, ''));
  const id = normalizeWallpaperId(safeReadLs(WALLPAPER_STORAGE_KEYS.id, 'none'), customUrl);
  const rawTone = safeReadLs(WALLPAPER_STORAGE_KEYS.tone, 'balanced');
  const rawOp = safeReadLs(WALLPAPER_STORAGE_KEYS.opacity, '');
  const opacity = normalizeWallpaperOpacity(rawOp === '' ? undefined : Number(rawOp), rawTone);
  const matchedTone = matchWallpaperToneForOpacity(opacity);
  return {
    wallpaperId: id,
    wallpaperTone: matchedTone || 'custom',
    wallpaperOpacity: opacity,
    wallpaperCustomUrl: customUrl,
  };
}

export function writeWallpaperPrefs({ id, tone, opacity, customUrl } = {}) {
  let ok = true;
  if (customUrl !== undefined) {
    const clean = sanitizeCustomWallpaperUrl(customUrl);
    if (customUrl && !clean) return false;
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.custom, clean) && ok;
  }
  if (id !== undefined) {
    const effectiveCustom = customUrl !== undefined ? customUrl : safeReadLs(WALLPAPER_STORAGE_KEYS.custom, '');
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.id, normalizeWallpaperId(id, effectiveCustom)) && ok;
  }
  if (opacity !== undefined) {
    const normOp = normalizeWallpaperOpacity(opacity, tone);
    const matched = matchWallpaperToneForOpacity(normOp);
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.opacity, String(normOp)) && ok;
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.tone, matched || 'custom') && ok;
  } else if (tone !== undefined) {
    const normTone = normalizeWallpaperTone(tone);
    const presetOp = TONE_TO_OPACITY.get(normTone) ?? 82;
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.tone, normTone) && ok;
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.opacity, String(presetOp)) && ok;
  }
  return ok;
}

export function applyWallpaperPrefs({ id = 'none', tone = 'balanced', opacity = undefined, customUrl = '' } = {}) {
  const normOp = normalizeWallpaperOpacity(opacity, tone);
  const matchedTone = matchWallpaperToneForOpacity(normOp);
  const effectiveTone = matchedTone || 'custom';
  const src = resolveWallpaperSrc(id, customUrl);
  const active = Boolean(src);
  if (typeof document === 'undefined') {
    return { active, id: active ? id : 'none', tone: effectiveTone, opacity: normOp, src };
  }
  const root = document.documentElement;
  root.setAttribute('data-wallpaper', active ? 'on' : 'off');
  root.setAttribute('data-wp-tone', effectiveTone);
  if (root.style) root.style.setProperty('--wp-op', String(normOp / 100));

  const body = document.body;
  if (!body) return { active, id: active ? id : 'none', tone: effectiveTone, opacity: normOp, src };

  let layer = document.getElementById('rc-wp-layer');
  if (!active) {
    if (layer) layer.remove();
    return { active: false, id: 'none', tone: effectiveTone, opacity: normOp, src: '' };
  }
  if (!layer) {
    layer = el(
      'div',
      { id: 'rc-wp-layer', className: 'rc-wp-layer', 'aria-hidden': 'true' },
      el('img', { className: 'rc-wp-img', alt: '' }),
      el('div', { className: 'rc-wp-scrim' })
    );
    body.insertBefore(layer, body.firstChild);
  }
  const img = layer.querySelector('.rc-wp-img');
  if (img && img.getAttribute('src') !== src) {
    img.setAttribute('src', src);
  }
  return { active: true, id: normalizeWallpaperId(id, customUrl), tone: effectiveTone, opacity: normOp, src };
}

export function compressCustomWallpaperFile(file, { maxEdge = 1080, quality = 0.8 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file || typeof FileReader === 'undefined') {
      reject(new Error('当前环境不支持读取本地图片'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl.startsWith('data:image/')) {
        reject(new Error('请选择有效的图片文件'));
        return;
      }
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        resolve(rawUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('图片解码失败'));
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width || 1;
          const h = img.naturalHeight || img.height || 1;
          const scale = Math.min(1, maxEdge / Math.max(w, h));
          const tw = Math.max(1, Math.round(w * scale));
          const th = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(rawUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, tw, th);
          const out = canvas.toDataURL('image/jpeg', quality);
          resolve(out);
        } catch {
          resolve(rawUrl);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export function buildWallpaperPickerGroups({
  wallpaperId = 'none',
  wallpaperTone = 'balanced',
  wallpaperOpacity = undefined,
  wallpaperBlurPx = DEFAULT_WALLPAPER_BLUR_PX,
  wallpaperCustomUrl = '',
  onSelectWallpaper = null,
  onSelectTone = null,
  onSelectOpacity = null,
  onSelectBlur = null,
  onPickCustomFile = null,
} = {}) {
  const normId = normalizeWallpaperId(wallpaperId, wallpaperCustomUrl);
  const normOp = normalizeWallpaperOpacity(wallpaperOpacity, wallpaperTone);
  const matchedTone = matchWallpaperToneForOpacity(normOp);
  const customSafe = sanitizeCustomWallpaperUrl(wallpaperCustomUrl);
  const groups = [];

  if (onSelectTone || onSelectOpacity || onSelectBlur) {
    const tuningItems = [];
    if (onSelectTone || onSelectOpacity) {
      const segBtns = WALLPAPER_TONES.map((t) =>
        el('button', {
          type: 'button',
          className: 'rc-theme-seg-btn',
          role: 'radio',
          'aria-checked': matchedTone === t.id ? 'true' : 'false',
          'data-wp-tone-opt': t.id,
          text: t.label,
          onClick: (ev) => {
            ev?.stopPropagation?.();
            if (onSelectTone) onSelectTone(t.id);
            else onSelectOpacity?.(t.opacity, { commit: true });
          },
        })
      );

      const valPill = el('span', { className: 'rc-range-val', text: `${normOp}%` });
      const slider = el('input', {
        type: 'range',
        className: 'rc-range',
        min: String(MIN_WALLPAPER_OPACITY),
        max: String(MAX_WALLPAPER_OPACITY),
        step: '1',
        value: String(normOp),
        'aria-label': '背景遮罩浓度',
        onClick: (ev) => ev?.stopPropagation?.(),
        onInput: (ev) => {
          ev?.stopPropagation?.();
          const nextOp = normalizeWallpaperOpacity(ev?.target?.value);
          const hit = matchWallpaperToneForOpacity(nextOp);
          valPill.textContent = `${nextOp}%`;
          for (const btn of segBtns) {
            btn.setAttribute('aria-checked', btn.getAttribute('data-wp-tone-opt') === hit ? 'true' : 'false');
          }
          onSelectOpacity?.(nextOp, { commit: false });
        },
        onChange: (ev) => {
          ev?.stopPropagation?.();
          const nextOp = normalizeWallpaperOpacity(ev?.target?.value);
          onSelectOpacity?.(nextOp, { commit: true });
        },
      });

      tuningItems.push(
        el(
          'div',
          { className: 'rc-more-seg-block' },
          el('div', { className: 'rc-range-head' }, el('span', { className: 'rc-more-row-title', text: '背景遮罩浓度' }), valPill),
          el('div', { className: 'rc-theme-seg', role: 'radiogroup', 'aria-label': '背景通透度预设' }, ...segBtns),
          el(
            'div',
            { className: 'rc-range-row' },
            el('span', { className: 'rc-range-end', text: '更清透' }),
            slider,
            el('span', { className: 'rc-range-end', text: '更护眼' })
          )
        )
      );
    }
    if (onSelectBlur) {
      tuningItems.push(
        buildRangeSliderBlock({
          title: '背景模糊度 (Blur)',
          ariaLabel: '背景模糊度',
          min: MIN_WALLPAPER_BLUR_PX,
          max: MAX_WALLPAPER_BLUR_PX,
          value: normalizeWallpaperBlurPx(wallpaperBlurPx),
          unit: 'px',
          lowLabel: '清晰',
          highLabel: '柔焦',
          normalize: normalizeWallpaperBlurPx,
          onSelect: onSelectBlur,
        })
      );
    }
    tuningItems.push(
      el('div', {
        className: 'rc-more-card-note',
        text: '模糊与遮罩仅作用于底层壁纸，确保前景文字与代码 100% 锐利清晰；浅色下建议开启 3–6px 柔焦。',
      })
    );
    groups.push(tuningItems);
  }

  const fileInput = onPickCustomFile
    ? el('input', {
        type: 'file',
        accept: 'image/*',
        className: 'rc-hidden',
        onChange: (ev) => {
          const f = ev?.target?.files?.[0];
          if (ev?.target) ev.target.value = '';
          if (f) onPickCustomFile(f);
        },
      })
    : null;

  const mkTile = ({ id, name, badge = '', isDefault = false, isUpload = false, src = '', onClick }) => {
    const selected = normId === id && !isUpload;
    return el(
      'button',
      {
        type: 'button',
        className: `rc-wp-tile${isDefault ? ' is-default' : ''}${isUpload ? ' is-upload' : ''}`,
        'data-wp-id': id,
        'aria-pressed': selected ? 'true' : 'false',
        onClick: (ev) => {
          ev?.stopPropagation?.();
          onClick?.();
        },
      },
      src
        ? el('img', { className: 'rc-wp-thumb', src, alt: name, loading: 'lazy' })
        : el('span', { className: 'rc-wp-placeholder', text: isUpload ? '+' : '✦', 'aria-hidden': 'true' }),
      badge ? el('span', { className: 'rc-wp-mode-tag', text: badge }) : null,
      selected ? el('span', { className: 'rc-wp-check', text: '✓', 'aria-hidden': 'true' }) : null,
      el('span', { className: 'rc-wp-label', text: name })
    );
  };

  const tiles = [
    mkTile({
      id: 'none',
      name: '默认背景',
      isDefault: true,
      onClick: () => onSelectWallpaper?.('none'),
    }),
  ];

  if (customSafe) {
    tiles.push(
      mkTile({
        id: 'custom',
        name: '我的壁纸',
        src: customSafe,
        onClick: () => onSelectWallpaper?.('custom'),
      })
    );
  }
  if (fileInput) {
    tiles.push(
      mkTile({
        id: 'upload',
        name: customSafe ? '更换相册图' : '相册上传',
        isUpload: true,
        onClick: () => fileInput.click(),
      })
    );
  }

  for (const wp of BUILTIN_WALLPAPERS) {
    const badge = wp.mode === 'light' ? '浅' : wp.mode === 'dark' ? '深' : '通';
    tiles.push(
      mkTile({
        id: wp.id,
        name: wp.name,
        badge,
        src: wp.src,
        onClick: () => onSelectWallpaper?.(wp.id),
      })
    );
  }

  const gridWrap = el('div', { className: 'rc-wp-grid-wrap' }, fileInput, el('div', { className: 'rc-wp-grid' }, ...tiles));
  groups.push([gridWrap]);
  return groups;
}

function buildRangeSliderBlock({
  title,
  ariaLabel,
  min,
  max,
  value,
  unit = '',
  lowLabel = '',
  highLabel = '',
  normalize,
  onSelect,
}) {
  if (!onSelect) return null;
  const cur = normalize(value);
  const valPill = el('span', { className: 'rc-range-val', text: `${cur}${unit}` });
  const slider = el('input', {
    type: 'range',
    className: 'rc-range',
    min: String(min),
    max: String(max),
    step: '1',
    value: String(cur),
    'aria-label': ariaLabel || title,
    onClick: (ev) => ev?.stopPropagation?.(),
    onInput: (ev) => {
      ev?.stopPropagation?.();
      const next = normalize(ev?.target?.value);
      valPill.textContent = `${next}${unit}`;
      onSelect(next, { commit: false });
    },
    onChange: (ev) => {
      ev?.stopPropagation?.();
      const next = normalize(ev?.target?.value);
      onSelect(next, { commit: true });
    },
  });
  return el(
    'div',
    { className: 'rc-more-seg-block' },
    el('div', { className: 'rc-range-head' }, el('span', { className: 'rc-more-row-title', text: title }), valPill),
    el(
      'div',
      { className: 'rc-range-row' },
      el('span', { className: 'rc-range-end', text: lowLabel }),
      slider,
      el('span', { className: 'rc-range-end', text: highLabel })
    )
  );
}

export function buildThemePackStrip({ activePackId = '', onApplyThemePack = null } = {}) {
  if (!onApplyThemePack) return null;
  const cards = VISUAL_THEME_PACKS.map((pack) => {
    const active = activePackId === pack.id;
    const wpSrc = pack.wallpaper && pack.wallpaper !== 'none' ? BUILTIN_BY_ID.get(pack.wallpaper)?.src || '' : '';
    const modeTag = pack.mode === 'light' ? '浅' : pack.mode === 'dark' ? '深' : '默认';
    return el(
      'button',
      {
        type: 'button',
        className: `rc-tp-card${pack.id === 'classic' ? ' is-classic' : ''}`,
        'data-theme-pack': pack.id,
        'aria-pressed': active ? 'true' : 'false',
        onClick: (ev) => {
          ev?.stopPropagation?.();
          onApplyThemePack(pack.id);
        },
      },
      wpSrc
        ? el('img', { className: 'rc-tp-bg', src: wpSrc, alt: pack.name, loading: 'lazy' })
        : el('span', { className: 'rc-tp-classic-orb', 'aria-hidden': 'true' }),
      el('span', { className: 'rc-tp-scrim', 'data-mode': pack.mode, 'aria-hidden': 'true' }),
      el('span', { className: 'rc-wp-mode-tag', text: modeTag }),
      active ? el('span', { className: 'rc-wp-check', text: '✓', 'aria-hidden': 'true' }) : null,
      el(
        'span',
        { className: 'rc-tp-meta' },
        el('span', { className: 'rc-tp-name', text: pack.name }),
        el('span', { className: 'rc-tp-desc', text: pack.desc })
      )
    );
  });
  return el(
    'div',
    { className: 'rc-more-seg-block' },
    el(
      'div',
      { className: 'rc-range-head' },
      el('span', { className: 'rc-more-row-title', text: '一键视觉主题' }),
      el('span', { className: 'rc-range-end', text: '联动外观·配色·壁纸' })
    ),
    el('div', { className: 'rc-tp-strip' }, ...cards)
  );
}

export function buildAppearanceTuningBlocks({
  cardRadiusPx = DEFAULT_CARD_RADIUS_PX,
  surfaceAlpha = DEFAULT_SURFACE_ALPHA,
  projectGapPx = DEFAULT_PROJECT_GAP_PX,
  onSelectCardRadius = null,
  onSelectSurfaceAlpha = null,
  onSelectProjectGap = null,
} = {}) {
  return [
    buildRangeSliderBlock({
      title: '卡片圆角',
      ariaLabel: '卡片圆角',
      min: MIN_CARD_RADIUS_PX,
      max: MAX_CARD_RADIUS_PX,
      value: cardRadiusPx,
      unit: 'px',
      lowLabel: '利落',
      highLabel: '圆润',
      normalize: normalizeCardRadiusPx,
      onSelect: onSelectCardRadius,
    }),
    buildRangeSliderBlock({
      title: '卡片通透度',
      ariaLabel: '卡片通透度',
      min: MIN_SURFACE_ALPHA,
      max: MAX_SURFACE_ALPHA,
      value: surfaceAlpha,
      unit: '%',
      lowLabel: '通透',
      highLabel: '磨砂',
      normalize: normalizeSurfaceAlpha,
      onSelect: onSelectSurfaceAlpha,
    }),
    buildRangeSliderBlock({
      title: '主页项目间距',
      ariaLabel: '项目卡片间距',
      min: 0,
      max: 20,
      value: projectGapPx,
      unit: 'px',
      lowLabel: '紧凑',
      highLabel: '宽松',
      normalize: normalizeProjectGapPx,
      onSelect: onSelectProjectGap,
    }),
  ].filter(Boolean);
}

export function buildProjectGapSliderBlock({ projectGapPx = DEFAULT_PROJECT_GAP_PX, onSelectProjectGap = null } = {}) {
  return buildRangeSliderBlock({
    title: '主页项目间距',
    ariaLabel: '项目卡片间距',
    min: 0,
    max: 20,
    value: projectGapPx,
    unit: 'px',
    lowLabel: '紧凑',
    highLabel: '宽松',
    normalize: normalizeProjectGapPx,
    onSelect: onSelectProjectGap,
  });
}
