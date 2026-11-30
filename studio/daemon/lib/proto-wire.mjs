/**
 * Canonical Read-Only Protobuf Wire & Safe-Read Primitives (`studio/daemon/lib/proto-wire.mjs`).
 *
 * Shared by daemon SQLite decoders (`opus-gate-service`, `resume-detector`, `bg-task-status`).
 * Standalone plugin hooks (`maga-anchors`, `maga-opus-gate`) carry self-contained copies
 * verified byte-equivalent on golden buffers by `test/lts-consolidation.test.mjs`.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SAFE_CID_RE = /^[a-zA-Z0-9._-]{4,128}$/;

export function getSafeCid(raw) {
  const cid = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(cid) ? path.basename(cid) : '';
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readUtf8(val) {
  if (!(val instanceof Uint8Array)) return '';
  return Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('utf8');
}

/**
 * Decodes top-level protobuf wire fields into `Map<fieldNo, Array<number | Uint8Array>>`,
 * preserving repeated fields in wire order with strict bounds checks.
 */
export function parseProtoFields(buf) {
  const out = new Map();
  if (!buf) return out;
  const bytes = buf instanceof Uint8Array ? buf : Buffer.from(buf);
  const len = bytes.length;
  let pos = 0;

  const readVarint = () => {
    let result = 0;
    let shift = 0;
    while (pos < len) {
      const b = bytes[pos++];
      result += (b & 0x7f) * Math.pow(2, shift);
      if ((b & 0x80) === 0) return result;
      shift += 7;
      if (shift > 53) {
        while (pos < len && (bytes[pos++] & 0x80) !== 0) {}
        return result;
      }
    }
    return result;
  };

  while (pos < len) {
    const tag = readVarint();
    if (!tag) break;
    const fieldNo = Math.floor(tag / 8);
    const wireType = tag & 7;
    if (wireType === 0) {
      let arr = out.get(fieldNo);
      if (!arr) {
        arr = [];
        out.set(fieldNo, arr);
      }
      arr.push(readVarint());
    } else if (wireType === 1) {
      if (pos + 8 > len) break;
      pos += 8;
    } else if (wireType === 2) {
      const subLen = readVarint();
      if (subLen < 0 || pos + subLen > len) break;
      let arr = out.get(fieldNo);
      if (!arr) {
        arr = [];
        out.set(fieldNo, arr);
      }
      arr.push(bytes.subarray(pos, pos + subLen));
      pos += subLen;
    } else if (wireType === 5) {
      if (pos + 4 > len) break;
      pos += 4;
    } else {
      break;
    }
  }
  return out;
}

/**
 * Decodes top-level protobuf wire fields keeping the last occurrence per field number
 * (`Map<fieldNo, number | Uint8Array>`), matching standard scalar proto semantics.
 */
export function parseProtoFieldsLast(buf) {
  const out = new Map();
  for (const [fieldNo, vals] of parseProtoFields(buf).entries()) {
    if (vals.length > 0) out.set(fieldNo, vals[vals.length - 1]);
  }
  return out;
}
