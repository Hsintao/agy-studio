/**
 * MAGA Remote Gateway — RFC 6455 Frame & RFC 7692 permessage-deflate Codec
 * Zero third-party dependencies (Node >= 22 built-ins only).
 */
import zlib from 'node:zlib';

const WS_DEFLATE_TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);
export const WS_DEFLATE_MIN_BYTES = 1024;

export function encodeWsFrame(opcode, payloadBuf = Buffer.alloc(0), rsv1 = false) {
  const len = payloadBuf.length;
  const firstByte = 0x80 | (rsv1 ? 0x40 : 0) | (opcode & 0x0f);
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = firstByte;
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return len > 0 ? Buffer.concat([header, payloadBuf]) : header;
}

export function deflateWsPayload(rawBuf) {
  try {
    let compressed = zlib.deflateRawSync(rawBuf, {
      level: 1,
      finishFlush: zlib.constants.Z_SYNC_FLUSH,
    });
    if (
      compressed.length >= 4 &&
      compressed[compressed.length - 4] === 0x00 &&
      compressed[compressed.length - 3] === 0x00 &&
      compressed[compressed.length - 2] === 0xff &&
      compressed[compressed.length - 1] === 0xff
    ) {
      compressed = compressed.subarray(0, compressed.length - 4);
    }
    if (compressed.length > 0 && compressed.length < rawBuf.length) {
      return compressed;
    }
  } catch {}
  return null;
}

export function inflateWsPayload(payloadBuf, maxOutputLength) {
  const withTail = Buffer.concat([payloadBuf, WS_DEFLATE_TAIL]);
  return zlib.inflateRawSync(withTail, {
    finishFlush: zlib.constants.Z_SYNC_FLUSH,
    maxOutputLength,
  });
}

export function clientOffersPerMessageDeflate(req) {
  const raw = String(req?.headers?.['sec-websocket-extensions'] || '');
  if (!raw) return false;
  return raw
    .split(',')
    .some((ext) => ext.trim().toLowerCase().startsWith('permessage-deflate'));
}

export function encodeClosePayload(code = 1000, reason = '') {
  const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(code, 0);
  if (reasonBuf.length > 0) reasonBuf.copy(buf, 2);
  return buf;
}

export function writeHttpRejection(socket, status, error) {
  const body = JSON.stringify({ ok: false, error });
  const text = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Bad Request';
  try {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\n` +
        'Content-Type: application/json; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n` +
        'Connection: close\r\n\r\n' +
        body
    );
  } catch {}
  try {
    socket.destroy();
  } catch {}
}
