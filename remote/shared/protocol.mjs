export const PROTOCOL_VERSION = 'maga-remote/1';
export const MAX_MEDIA_ITEMS = 4;
export const MAX_MEDIA_B64_ITEM = 620_000;
export const MAX_MEDIA_B64_TOTAL = 1_400_000;
export const SILENT_RESUME_SENTINEL = '\u2063\u200B\u2063';
export const SILENT_RESUME_PROMPT =
  `${SILENT_RESUME_SENTINEL}Please resume from where the task was interrupted — ` +
  'quickly verify the current state and continue the remaining steps.';

function frozenSet(values) {
  const set = new Set(values);
  const reject = () => { throw new TypeError('Protocol sets are read-only'); };
  Object.defineProperties(set, {
    add: { value: reject },
    delete: { value: reject },
    clear: { value: reject },
  });
  return Object.freeze(set);
}

export const ALLOWED_MEDIA_MIMES = frozenSet(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const REMOTE_WRITE_ACTIONS = frozenSet([
  'convo.create',
  'convo.send',
  'convo.approve',
  'convo.cancel',
  'convo.resume',
  'convo.compact',
  'convo.annotate',
  'opus.dismiss',
  'models.select',
  'project.create',
  'file.prepareUpload',
]);

export function isSafeNonTurboPreset(preset) {
  if (typeof preset !== 'number' && (typeof preset !== 'string' || !/^\d+$/.test(preset.trim()))) return false;
  const value = Number(preset);
  return value === 1 || value === 2;
}

export function isTurboPreset(preset) {
  return !isSafeNonTurboPreset(preset);
}

const BASE64_RE = /^[A-Za-z0-9+/=]+$/;

export function validateMediaItems(rawMedia) {
  if (rawMedia === undefined || rawMedia === null) return { ok: true, items: [] };
  if (!Array.isArray(rawMedia)) return { ok: false, error: 'invalid_media' };
  if (rawMedia.length > MAX_MEDIA_ITEMS) return { ok: false, error: 'too_many_media_items' };
  let totalLength = 0;
  const items = [];
  for (const item of rawMedia) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'invalid_media_item' };
    const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
    if (!ALLOWED_MEDIA_MIMES.has(mimeType)) return { ok: false, error: 'unsupported_media_mime' };
    const dataBase64 = typeof item.dataBase64 === 'string' ? item.dataBase64.trim() : '';
    if (!dataBase64 || dataBase64.length > MAX_MEDIA_B64_ITEM || !BASE64_RE.test(dataBase64)) {
      return { ok: false, error: 'invalid_media_data' };
    }
    totalLength += dataBase64.length;
    if (totalLength > MAX_MEDIA_B64_TOTAL) return { ok: false, error: 'media_payload_too_large' };
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 128) : '';
    items.push({ name: name || 'remote-image.png', mimeType, dataBase64 });
  }
  return { ok: true, items };
}
