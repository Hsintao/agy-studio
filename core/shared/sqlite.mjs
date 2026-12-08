import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export let DatabaseSync;
try {
  ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite'));
} catch {}

export function inspectSqliteFiles(dbPath) {
  let stat;
  try {
    stat = statSync(dbPath, { throwIfNoEntry: false });
  } catch {
    return null;
  }
  if (!stat?.isFile()) return null;
  let hasSidecars = false;
  const stamp = [`${stat.mtimeMs}:${stat.size}`];
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      const sidecar = statSync(`${dbPath}${suffix}`, { throwIfNoEntry: false });
      if (sidecar) hasSidecars = true;
      stamp.push(sidecar ? `${sidecar.mtimeMs}:${sidecar.size}` : 'missing');
    } catch {
      hasSidecars = true;
      stamp.push('unreadable');
    }
  }
  return { hasSidecars, stamp: stamp.join('|') };
}

/**
 * Open a short-lived read-only DB for a synchronous callback.
 * With walTolerant disabled, refuse sidecars and propagate immutable-open errors.
 */
export function withReadOnlyDb(dbPath, fn, { timeoutMs = 150, walTolerant = true } = {}) {
  if (!DatabaseSync) throw new Error('sqlite_unavailable');
  const requestedTimeout = Number(timeoutMs);
  const timeout = Number.isFinite(requestedTimeout) ? Math.max(0, Math.trunc(requestedTimeout)) : 150;
  const options = { readOnly: true, timeout };
  const meta = inspectSqliteFiles(dbPath);
  let db;
  if (meta && !meta.hasSidecars) {
    const location = pathToFileURL(dbPath);
    location.searchParams.set('immutable', '1');
    try {
      db = new DatabaseSync(location, options);
    } catch (error) {
      if (!walTolerant) throw error;
    }
  } else if (!walTolerant && meta?.hasSidecars) {
    throw new Error('sqlite_sidecars_present');
  }
  try {
    if (!db) {
      db = new DatabaseSync(dbPath, options);
      db.exec(`PRAGMA busy_timeout = ${timeout}`);
    }
    return fn(db);
  } finally {
    if (db) db.close();
  }
}
