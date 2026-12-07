/**
 * AGY Studio Remote PWA — Adaptive Background Wallpaper & Contrast Calibration
 * Pure-DOM, zero inline style: strings (CSP style-src 'self' & img-src 'self' data: compliant).
 */
import { el } from './ui-helpers.mjs';

export const WALLPAPER_STORAGE_KEYS = Object.freeze({
  id: 'ui.wallpaper',
  tone: 'ui.wallpaperTone',
  custom: 'ui.wallpaperCustom',
});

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
  { id: 'vivid', label: '清透' },
  { id: 'balanced', label: '均衡' },
  { id: 'soft', label: '柔和护眼' },
]);

const SAFE_DATA_IMG_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const VALID_TONES = new Set(WALLPAPER_TONES.map((t) => t.id));
const BUILTIN_BY_ID = new Map(BUILTIN_WALLPAPERS.map((w) => [w.id, w]));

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

export function getWallpaperToneLabel(tone) {
  const norm = normalizeWallpaperTone(tone);
  return WALLPAPER_TONES.find((t) => t.id === norm)?.label || '均衡';
}

export function readInitialWallpaperPrefs() {
  const customUrl = sanitizeCustomWallpaperUrl(safeReadLs(WALLPAPER_STORAGE_KEYS.custom, ''));
  const id = normalizeWallpaperId(safeReadLs(WALLPAPER_STORAGE_KEYS.id, 'none'), customUrl);
  const tone = normalizeWallpaperTone(safeReadLs(WALLPAPER_STORAGE_KEYS.tone, 'balanced'));
  return { wallpaperId: id, wallpaperTone: tone, wallpaperCustomUrl: customUrl };
}

export function writeWallpaperPrefs({ id, tone, customUrl } = {}) {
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
  if (tone !== undefined) {
    ok = safeWriteLs(WALLPAPER_STORAGE_KEYS.tone, normalizeWallpaperTone(tone)) && ok;
  }
  return ok;
}

export function applyWallpaperPrefs({ id = 'none', tone = 'balanced', customUrl = '' } = {}) {
  const normTone = normalizeWallpaperTone(tone);
  const src = resolveWallpaperSrc(id, customUrl);
  const active = Boolean(src);
  if (typeof document === 'undefined') return { active, id: active ? id : 'none', tone: normTone, src };
  const root = document.documentElement;
  root.setAttribute('data-wallpaper', active ? 'on' : 'off');
  root.setAttribute('data-wp-tone', normTone);

  const body = document.body;
  if (!body) return { active, id: active ? id : 'none', tone: normTone, src };

  let layer = document.getElementById('rc-wp-layer');
  if (!active) {
    if (layer) layer.remove();
    return { active: false, id: 'none', tone: normTone, src: '' };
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
  return { active: true, id: normalizeWallpaperId(id, customUrl), tone: normTone, src };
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
  wallpaperCustomUrl = '',
  onSelectWallpaper = null,
  onSelectTone = null,
  onPickCustomFile = null,
} = {}) {
  const normId = normalizeWallpaperId(wallpaperId, wallpaperCustomUrl);
  const normTone = normalizeWallpaperTone(wallpaperTone);
  const customSafe = sanitizeCustomWallpaperUrl(wallpaperCustomUrl);
  const groups = [];

  if (onSelectTone) {
    const toneBlock = el(
      'div',
      { className: 'rc-more-seg-block' },
      el('div', { className: 'rc-more-row-title', text: '背景通透度与护眼遮罩' }),
      el(
        'div',
        { className: 'rc-theme-seg', role: 'radiogroup', 'aria-label': '背景通透度' },
        ...WALLPAPER_TONES.map((t) =>
          el('button', {
            type: 'button',
            className: 'rc-theme-seg-btn',
            role: 'radio',
            'aria-checked': normTone === t.id ? 'true' : 'false',
            'data-wp-tone-opt': t.id,
            text: t.label,
            onClick: (ev) => {
              ev?.stopPropagation?.();
              onSelectTone(t.id);
            },
          })
        )
      )
    );
    const toneNote = el('div', {
      className: 'rc-more-card-note',
      text:
        normId === 'none'
          ? '选择任意壁纸后自动启用：随深浅主题叠加自适应遮罩，并提升卡片磨砂对比度。'
          : '已启用自适应深浅遮罩与卡片对比度抬升；进入会话详情阅读长回复时会自动再略微加深。',
    });
    groups.push([toneBlock, toneNote]);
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
