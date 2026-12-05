/**
 * Shared 6 curated theme palettes synced with AGY Remote + AGY Studio classic default.
 * Strictly color tokens only — zero layout or functional changes.
 */
export const DEFAULT_PALETTE_ID = 'default';

export const THEME_PALETTES = Object.freeze([
  {
    id: 'default',
    name: '默认经典',
    tagline: 'AGY Studio 原生暖橙',
    lightBg: '#ffffff',
    darkBg: '#0c0c0e',
    swatches: {
      light: { bg: '#ffffff', surface: '#f4f4f1', accent: '#d97757' },
      dark: { bg: '#0c0c0e', surface: '#1e2026', accent: '#e18463' },
    },
  },
  {
    id: 'monochrome',
    name: '极简素墨',
    tagline: '默认纯灰黑白',
    lightBg: '#ffffff',
    darkBg: '#121212',
    swatches: {
      light: { bg: '#ffffff', surface: '#f4f4f2', accent: '#141414' },
      dark: { bg: '#121212', surface: '#242423', accent: '#f5f5f4' },
    },
  },
  {
    id: 'claude-warm',
    name: '暖纸赤陶',
    tagline: '羊皮纸与赤陶墨',
    lightBg: '#faf9f5',
    darkBg: '#181614',
    swatches: {
      light: { bg: '#faf9f5', surface: '#efece5', accent: '#ae512c' },
      dark: { bg: '#181614', surface: '#2b2722', accent: '#e0825a' },
    },
  },
  {
    id: 'slate-cobalt',
    name: '北欧青蓝',
    tagline: '精密冷灰与钴蓝',
    lightBg: '#f8fafc',
    darkBg: '#0e131b',
    swatches: {
      light: { bg: '#f8fafc', surface: '#e8eef5', accent: '#2558d4' },
      dark: { bg: '#0e131b', surface: '#1d2736', accent: '#6ea1ff' },
    },
  },
  {
    id: 'moss-studio',
    name: '松烟苔绿',
    tagline: '沉静松烟护眼绿',
    lightBg: '#f7f9f7',
    darkBg: '#111714',
    swatches: {
      light: { bg: '#f7f9f7', surface: '#e5ece6', accent: '#256b4e' },
      dark: { bg: '#111714', surface: '#222e28', accent: '#63c296' },
    },
  },
  {
    id: 'nebula-iris',
    name: '星岚鸢尾',
    tagline: '淡雾黑曜与星紫',
    lightBg: '#faf9fc',
    darkBg: '#121118',
    swatches: {
      light: { bg: '#faf9fc', surface: '#eae6f3', accent: '#6046c7' },
      dark: { bg: '#121118', surface: '#252232', accent: '#a592ff' },
    },
  },
  {
    id: 'graphite-amber',
    name: '石墨琥珀',
    tagline: '工业石墨与黄铜',
    lightBg: '#fafafa',
    darkBg: '#131312',
    swatches: {
      light: { bg: '#fafafa', surface: '#ebeae4', accent: '#9a5b08' },
      dark: { bg: '#131312', surface: '#272623', accent: '#e2a84b' },
    },
  },
]);

const PALETTE_BY_ID = new Map(THEME_PALETTES.map((p) => [p.id, p]));

export function normalizePaletteId(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return PALETTE_BY_ID.has(clean) ? clean : DEFAULT_PALETTE_ID;
}

export function getPaletteMeta(raw) {
  return PALETTE_BY_ID.get(normalizePaletteId(raw)) || THEME_PALETTES[0];
}

export function getThemeColorForPalette(raw, isDark) {
  const meta = getPaletteMeta(raw);
  return isDark ? meta.darkBg : meta.lightBg;
}
