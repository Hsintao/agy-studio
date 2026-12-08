import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function readJsonSafe(filePath, fallback = null, fsImpl = fs) {
  try {
    return filePath ? JSON.parse(fsImpl.readFileSync(filePath, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
}

const RETRY_SLEEP_BUF =
  typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

export function renameWithWinRetry(
  src,
  dst,
  { platform = process.platform, maxAttempts = 6, backoffMs = 20, renameFn = fs.renameSync, sleepFn = null } = {}
) {
  if (platform !== 'win32') {
    renameFn(src, dst);
    return;
  }
  const attempts = Math.max(1, Number(maxAttempts) || 1);
  for (let i = 0; i < attempts; i += 1) {
    try {
      renameFn(src, dst);
      return;
    } catch (err) {
      const code = err?.code;
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!retryable || i === attempts - 1) throw err;
      const delayMs = Math.min(200, Math.round(backoffMs * Math.pow(1.5, i)));
      if (typeof sleepFn === 'function') {
        sleepFn(delayMs);
      } else if (RETRY_SLEEP_BUF) {
        try {
          Atomics.wait(RETRY_SLEEP_BUF, 0, 0, delayMs);
        } catch {}
      }
    }
  }
}

export function writeAtomicUtf8(filePath, text, { mode } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode, flag: 'wx' });
    renameWithWinRetry(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

export function writeJsonAtomic(filePath, obj, opts) {
  writeAtomicUtf8(filePath, `${JSON.stringify(obj, null, 2)}\n`, opts);
}
