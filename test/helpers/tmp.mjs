import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function makeTempDir(prefix = 'agy-test-', t = null) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  if (t && typeof t.after === 'function') {
    t.after(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
  }
  return dir;
}
