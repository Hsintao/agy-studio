import { createHash } from 'node:crypto';

export const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;

export function getSafeCid(raw) {
  const cid = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(cid) ? cid : '';
}

export function sha1Short(text, n = 12) {
  return createHash('sha1').update(String(text ?? '')).digest('hex').slice(0, n);
}
